const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { hhmm, nowInVietnam } = require('../utils/time');
const { assertDate } = require('../utils/time');
const ledger = require('./ledger.service');
const legal = require('./legal.service');
const site = require('./site.service');
const { paging, meta, likeTerm, dateRange } = require('../utils/paging');

const CASH_ACCOUNT = { CASH: '1111', VIETQR: '1121' };
const COURT_REVENUE = '5113';
const SERVICE_REVENUE = '5111';
const VAT_PAYABLE = '33311';
const HELD_PAYABLE = '3388';

// Giá niêm yết đã gồm thuế: tách ngược ra tiền chưa thuế; phần thuế lấy theo hiệu để cộng lại luôn đúng bằng số khách trả
function splitVat(gross, rateBp) {
  const net = Math.round((gross * 10000) / (10000 + rateBp));
  return { net, vat: gross - net };
}

// Số liên tục theo năm. Dòng đếm bị khóa tới khi transaction kết thúc, rollback thì số được trả lại nên không có khoảng trống.
async function nextNumber(conn, year) {
  const series = `HD${year}`;
  const [res] = await conn.query('INSERT INTO invoice_sequences (series, last_no) VALUES (?, 1) ON DUPLICATE KEY UPDATE last_no = LAST_INSERT_ID(last_no + 1)', [series]);
  const seq = res.insertId || 1;
  return { series, seq, invoiceNo: `${series}-${String(seq).padStart(7, '0')}` };
}

async function insertInvoice(conn, header, lines, actorId) {
  const date = nowInVietnam().date;
  const number = await nextNumber(conn, date.slice(0, 4));
  const subtotal = lines.reduce((s, l) => s + l.net, 0);
  const vatAmount = lines.reduce((s, l) => s + l.vat, 0);
  const total = subtotal + vatAmount;
  const seller = await site.sellerInfo(conn);
  const [res] = await conn.query(
    `INSERT INTO invoices (invoice_no, series, seq, invoice_type, original_invoice_id, venue_id, booking_id, service_order_id, customer_id, buyer_name, buyer_phone,
                           payment_method, invoice_date, vat_rate_bp, subtotal, vat_amount, total, seller, issued_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [number.invoiceNo, number.series, number.seq, header.type, header.originalId ?? null, header.venueId, header.bookingId ?? null, header.serviceOrderId ?? null,
      header.customerId ?? null, header.buyerName, header.buyerPhone ?? null, header.paymentMethod, date, header.rateBp, subtotal, vatAmount, total, JSON.stringify(seller), actorId],
  );
  await conn.query(
    'INSERT INTO invoice_lines (invoice_id, description, quantity, unit, gross_amount, net_amount, vat_amount, revenue_account) VALUES ?',
    [lines.map((l) => [res.insertId, l.description, l.quantity, l.unit, l.gross, l.net, l.vat, l.account])],
  );

  // Nợ tiền, có doanh thu và thuế; hóa đơn điều chỉnh giảm ghi đảo chiều
  const revenue = new Map();
  for (const l of lines) revenue.set(l.account, (revenue.get(l.account) || 0) + l.net);
  const cash = CASH_ACCOUNT[header.paymentMethod];
  const sale = header.type === 'SALE';
  await ledger.post(conn, {
    date,
    venueId: header.venueId,
    sourceType: 'INVOICE',
    sourceId: res.insertId,
    memo: `${sale ? 'Bán hàng' : 'Điều chỉnh giảm'} ${number.invoiceNo}`,
    actorId,
    lines: sale
      ? [[cash, total, 0], ...[...revenue].map(([account, net]) => [account, 0, net]), [VAT_PAYABLE, 0, vatAmount]]
      : [[cash, 0, total], ...[...revenue].map(([account, net]) => [account, net, 0]), [VAT_PAYABLE, vatAmount, 0]],
  });
  return { id: res.insertId, invoiceNo: number.invoiceNo };
}

const ddmmyyyy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

async function serviceLines(conn, where, params, rateBp) {
  const [rows] = await conn.query(
    `SELECT s.name, s.unit, i.quantity, i.line_total FROM service_order_items i
       JOIN service_orders o ON o.id = i.service_order_id JOIN services s ON s.id = i.service_id
      WHERE ${where} ORDER BY i.id`,
    params,
  );
  return rows.map((r) => ({ description: r.name, quantity: r.quantity, unit: r.unit, gross: Number(r.line_total), ...splitVat(Number(r.line_total), rateBp), account: SERVICE_REVENUE }));
}

// Phát hành khi đơn chuyển sang đã thanh toán: tiền sân + dịch vụ bán kèm, trong cùng transaction với việc xác nhận đơn
async function issueForBooking(conn, bookingId, actorId) {
  const [existing] = await conn.query("SELECT id FROM invoices WHERE booking_id = ? AND invoice_type = 'SALE'", [bookingId]);
  if (existing[0]) return existing[0];
  const [rows] = await conn.query(
    `SELECT b.*, u.full_name AS customer_name, u.phone AS customer_phone FROM bookings b LEFT JOIN users u ON u.id = b.customer_id WHERE b.id = ?`,
    [bookingId],
  );
  const b = rows[0];
  const [slots] = await conn.query(
    `SELECT c.name, MIN(s.start_time) AS first_slot, MAX(s.end_time) AS last_slot, COUNT(*) AS n
       FROM booking_slots s JOIN courts c ON c.id = s.court_id WHERE s.booking_id = ? GROUP BY c.id, c.name`,
    [bookingId],
  );
  const rateBp = await legal.vatRateOn(nowInVietnam().date, conn);
  const court = slots[0];
  const extra = Number(b.extra_player_amount || 0);
  const rent = b.total_court_amount - extra;
  const lines = [{
    description: `Thuê ${court.name} ngày ${ddmmyyyy(b.booking_date)}, ${hhmm(court.first_slot)}–${hhmm(court.last_slot)}`,
    quantity: Number(court.n),
    unit: 'Ô 30 phút',
    gross: rent,
    ...splitVat(rent, rateBp),
    account: COURT_REVENUE,
  }];
  // Phụ thu người chơi thêm là tiền thuê sân, tách dòng để khách thấy rõ
  if (extra > 0) {
    lines.push({ description: `Phụ thu ${b.player_count} người chơi (giá sân gồm ít người hơn)`, quantity: 1, unit: 'Lượt', gross: extra, ...splitVat(extra, rateBp), account: COURT_REVENUE });
  }
  lines.push(...await serviceLines(conn, 'o.booking_id = ?', [bookingId], rateBp));
  return insertInvoice(conn, {
    type: 'SALE', venueId: b.venue_id, bookingId, customerId: b.customer_id, buyerName: b.customer_name || b.guest_name,
    buyerPhone: b.customer_phone || b.guest_phone, paymentMethod: b.payment_method, rateBp,
  }, lines, actorId);
}

// Bán lẻ tại quầy, không kèm đơn sân
// buyer: khách có tài khoản (món gọi từ điện thoại) thì hóa đơn ghi đúng tên, số điện thoại và hiện trong "Hóa đơn của tôi"
async function issueForServiceOrder(conn, order, actorId, buyer = null) {
  const rateBp = await legal.vatRateOn(nowInVietnam().date, conn);
  const lines = await serviceLines(conn, 'o.id = ?', [order.id], rateBp);
  return insertInvoice(conn, {
    type: 'SALE', venueId: order.venueId, serviceOrderId: order.id, customerId: buyer?.customerId ?? null, buyerName: buyer?.name || 'Khách lẻ',
    buyerPhone: buyer?.phone ?? null, paymentMethod: order.paymentMethod === 'VIETQR' ? 'VIETQR' : 'CASH', rateBp,
  }, lines, actorId);
}

// Hoàn tiền: phát hành hóa đơn điều chỉnh giảm toàn bộ, giữ đúng thuế suất của hóa đơn gốc
// amount: số tiền hoàn theo chính sách hủy (bỏ trống = hoàn đủ). Hoàn một phần thì dịch vụ hoàn đủ, tiền sân hoàn phần còn lại;
// phần giữ lại (phí hủy) vẫn nằm trong hóa đơn bán ban đầu nên vẫn là doanh thu
// payBy: trả khách bằng tiền mặt (CASH) hoặc chuyển khoản (VIETQR); bỏ trống thì theo cách khách đã trả
async function issueCredit(conn, booking, actorId, amount = null, payBy = null) {
  const [sale] = await conn.query("SELECT * FROM invoices WHERE booking_id = ? AND invoice_type = 'SALE'", [booking.id]);
  if (!sale[0]) {
    // Tiền về trễ khi ô đã có người: chưa từng bán nên chỉ trả lại khoản đang giữ hộ khách
    await ledger.post(conn, {
      date: nowInVietnam().date, venueId: booking.venueId, sourceType: 'HELD_REFUND', sourceId: booking.id, memo: `Trả lại tiền khách ${booking.bookingCode}`, actorId,
      lines: [[HELD_PAYABLE, booking.totalAmount, 0], [CASH_ACCOUNT[payBy ?? 'VIETQR'], 0, booking.totalAmount]],
    });
    return null;
  }
  const original = sale[0];
  const [lines] = await conn.query('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY id', [original.id]);
  const refund = amount === null || amount === undefined ? Number(original.total) : Number(amount);
  if (refund <= 0) return null;
  if (refund < Number(original.total)) {
    const serviceLines = lines.filter((l) => l.revenue_account === SERVICE_REVENUE);
    const courtLines = lines.filter((l) => l.revenue_account !== SERVICE_REVENUE);
    const serviceTotal = serviceLines.reduce((s, l) => s + Number(l.gross_amount), 0);
    const courtGross = courtLines.reduce((s, l) => s + Number(l.gross_amount), 0);
    const courtRefund = refund - serviceTotal;
    const partial = [
      ...(courtRefund > 0 ? [{
        description: `Hoàn ${Math.round((courtRefund / courtGross) * 100)}% tiền sân theo chính sách hủy (giữ lại ${(courtGross - courtRefund).toLocaleString('vi-VN')}đ phí hủy): ${courtLines[0].description}`.slice(0, 255),
        quantity: 1, unit: 'Lượt', gross: courtRefund, ...splitVat(courtRefund, original.vat_rate_bp), account: COURT_REVENUE,
      }] : []),
      ...serviceLines.map((l) => ({ description: `Hoàn: ${l.description}`, quantity: l.quantity, unit: l.unit, gross: l.gross_amount, net: l.net_amount, vat: l.vat_amount, account: l.revenue_account })),
    ];
    return insertInvoice(conn, {
      type: 'CREDIT', originalId: original.id, venueId: original.venue_id, bookingId: booking.id, customerId: original.customer_id, buyerName: original.buyer_name,
      buyerPhone: original.buyer_phone, paymentMethod: payBy ?? original.payment_method, rateBp: original.vat_rate_bp,
    }, partial, actorId);
  }
  return insertInvoice(conn, {
    type: 'CREDIT', originalId: original.id, venueId: original.venue_id, bookingId: booking.id, customerId: original.customer_id, buyerName: original.buyer_name,
    buyerPhone: original.buyer_phone, paymentMethod: payBy ?? original.payment_method, rateBp: original.vat_rate_bp,
  }, lines.map((l) => ({ description: `Hoàn: ${l.description}`, quantity: l.quantity, unit: l.unit, gross: l.gross_amount, net: l.net_amount, vat: l.vat_amount, account: l.revenue_account })), actorId);
}

// Tiền vào tài khoản nhưng không thành doanh thu (đơn đã mất ô): ghi nhận phải trả khách, chờ hoàn
async function postHeldReceipt(conn, { txnId, bookingCode, venueId, amount }) {
  await ledger.post(conn, {
    date: nowInVietnam().date, venueId, sourceType: 'HELD_RECEIPT', sourceId: txnId, memo: `Nhận tiền chờ hoàn ${bookingCode}`,
    lines: [['1121', amount, 0], [HELD_PAYABLE, 0, amount]],
  });
}

function toInvoice(row, lines) {
  return {
    invoiceNo: row.invoice_no, type: row.invoice_type, originalNo: row.original_no ?? null, venueId: row.venue_id, venueName: row.venue_name,
    bookingCode: row.booking_code ?? null, buyerName: row.buyer_name, buyerPhone: row.buyer_phone, paymentMethod: row.payment_method,
    invoiceDate: row.invoice_date, vatRateBp: row.vat_rate_bp, subtotal: row.subtotal, vatAmount: row.vat_amount, total: row.total, issuedBy: row.issuer_name ?? null, createdAt: row.created_at,
    seller: typeof row.seller === 'string' ? JSON.parse(row.seller) : row.seller,
    ...(lines && { lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, gross: l.gross_amount, net: l.net_amount, vat: l.vat_amount })) }),
  };
}

const INVOICE_SELECT = `
  SELECT i.*, v.name AS venue_name, b.booking_code, o.invoice_no AS original_no, u.full_name AS issuer_name
    FROM invoices i JOIN venues v ON v.id = i.venue_id LEFT JOIN bookings b ON b.id = i.booking_id
    LEFT JOIN invoices o ON o.id = i.original_invoice_id LEFT JOIN users u ON u.id = i.issued_by`;

// Hóa đơn của khách: tìm theo số hóa đơn, mã đơn; lọc loại, khoảng ngày; phân trang (?page=)
async function listMine(user, query = {}) {
  const pg = paging(query, { size: 10 });
  const where = ['i.customer_id = ?'];
  const params = [user.id];
  const term = likeTerm(query.q);
  if (term) { where.push('(i.invoice_no LIKE ? OR b.booking_code LIKE ?)'); params.push(term, term); }
  if (query.type === 'SALE' || query.type === 'CREDIT') { where.push('i.invoice_type = ?'); params.push(query.type); }
  const range = dateRange(query);
  if (range.from) { where.push('i.invoice_date >= ?'); params.push(range.from); }
  if (range.to) { where.push('i.invoice_date <= ?'); params.push(range.to); }
  const cond = `WHERE ${where.join(' AND ')}`;
  const [rows] = await pool.query(`${INVOICE_SELECT} ${cond} ORDER BY i.id DESC ${pg.enabled ? 'LIMIT ? OFFSET ?' : 'LIMIT 200'}`, pg.enabled ? [...params, pg.size, pg.offset] : params);
  const invoices = rows.map((r) => toInvoice(r));
  if (!pg.enabled) return { invoices };
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM invoices i LEFT JOIN bookings b ON b.id = i.booking_id ${cond}`, params);
  return { invoices, ...meta(n, pg) };
}

async function listForStaff(user, { venueId, from, to, type, q, method, ...rest } = {}) {
  const pg = paging(rest, { size: 20 });
  const today = nowInVietnam().date;
  const start = from || today;
  const end = to || today;
  assertDate(start, 'from');
  assertDate(end, 'to');
  if (user.role !== 'ADMIN' && !user.venueId) throw new HttpError(403, 'FORBIDDEN', 'Tài khoản chưa được gắn cơ sở');
  const scope = user.role === 'ADMIN' ? (venueId ? Number(venueId) : null) : user.venueId;
  const params = [start, end];
  let where = 'i.invoice_date BETWEEN ? AND ?';
  if (scope) { where += ' AND i.venue_id = ?'; params.push(scope); }
  if (type === 'SALE' || type === 'CREDIT') { where += ' AND i.invoice_type = ?'; params.push(type); }
  if (method === 'CASH' || method === 'VIETQR') { where += ' AND i.payment_method = ?'; params.push(method); }
  // Tìm theo số hóa đơn, mã đơn, tên hoặc số điện thoại người mua
  const term = likeTerm(q);
  if (term) { where += ' AND (i.invoice_no LIKE ? OR b.booking_code LIKE ? OR i.buyer_name LIKE ? OR i.buyer_phone LIKE ?)'; params.push(term, term, term, term); }
  const [rows] = await pool.query(`${INVOICE_SELECT} WHERE ${where} ORDER BY i.id DESC ${pg.enabled ? 'LIMIT ? OFFSET ?' : 'LIMIT 500'}`, pg.enabled ? [...params, pg.size, pg.offset] : params);
  const result = { from: start, to: end, invoices: rows.map((r) => toInvoice(r)) };
  if (!pg.enabled) return result;
  // Tổng của mọi hóa đơn khớp bộ lọc (không chỉ trang đang xem); hóa đơn điều chỉnh giảm tính âm
  const [[sum]] = await pool.query(
    `SELECT COALESCE(SUM(IF(i.invoice_type = 'CREDIT', -1, 1) * CAST(i.total AS SIGNED)), 0) AS total,
            COALESCE(SUM(IF(i.invoice_type = 'CREDIT', -1, 1) * CAST(i.subtotal AS SIGNED)), 0) AS subtotal,
            COALESCE(SUM(IF(i.invoice_type = 'CREDIT', -1, 1) * CAST(i.vat_amount AS SIGNED)), 0) AS vat
       FROM invoices i LEFT JOIN bookings b ON b.id = i.booking_id WHERE ${where}`,
    params,
  );
  result.totals = { total: Number(sum.total), subtotal: Number(sum.subtotal), vatAmount: Number(sum.vat) };
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM invoices i LEFT JOIN bookings b ON b.id = i.booking_id WHERE ${where}`, params);
  return { ...result, ...meta(n, pg) };
}

// Khách chỉ xem hóa đơn của mình, nhân sự chỉ xem hóa đơn cơ sở mình, Admin xem tất cả
async function getForUser(no, user) {
  const [rows] = await pool.query(`${INVOICE_SELECT} WHERE i.invoice_no = ?`, [no]);
  const row = rows[0];
  if (!row) throw new HttpError(404, 'INVOICE_NOT_FOUND', 'Không tìm thấy hóa đơn');
  const own = user.role === 'CUSTOMER' && user.permissions.includes('invoice.view_own') && row.customer_id === user.id;
  const staff = user.role !== 'CUSTOMER' && user.permissions.includes('invoice.view_venue') && (user.role === 'ADMIN' || row.venue_id === user.venueId);
  if (!own && !staff) throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền xem hóa đơn này');
  const [lines] = await pool.query('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY id', [row.id]);
  return toInvoice(row, lines);
}

module.exports = { splitVat, issueForBooking, issueForServiceOrder, issueCredit, postHeldReceipt, listMine, listForStaff, getForUser };
