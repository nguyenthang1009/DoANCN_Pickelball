const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const { nowInVietnam, toMinutes } = require('../utils/time');
const realtime = require('../realtime');
const audit = require('./audit.service');
const serviceOrderService = require('./serviceOrder.service');
const invoiceService = require('./invoice.service');

// Khách đang chơi gọi nước, thuê thêm vợt từ điện thoại. Đơn gọi chưa phải doanh thu:
// lễ tân đang trong ca giao ra sân, thu tiền (tiền mặt hoặc QR) rồi mới thành hóa đơn bán hàng như bán tại quầy.
const MAX_PENDING = 3;
const MAX_LINES = 10;

async function bookingOf(user, code, conn = pool) {
  const [rows] = await conn.query(
    `SELECT b.id, b.booking_code, b.venue_id, b.customer_id, b.payment_status, b.checkin_status, DATE_FORMAT(b.booking_date, '%Y-%m-%d') AS booking_date,
            MIN(s.court_id) AS court_id, MIN(c.name) AS court_name, TIME_FORMAT(MIN(s.start_time), '%H:%i') AS start_time, TIME_FORMAT(MAX(s.end_time), '%H:%i') AS end_time
       FROM bookings b JOIN booking_slots s ON s.booking_id = b.id JOIN courts c ON c.id = s.court_id
      WHERE b.booking_code = ? GROUP BY b.id`,
    [String(code || '')],
  );
  const b = rows[0];
  if (!b || b.customer_id !== user.id) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đơn đặt sân');
  return b;
}

// Gọi món được khi đã nhận sân và chưa hết giờ chơi
function playingNow(b) {
  const now = nowInVietnam();
  return b.payment_status === 'PAID' && b.checkin_status === 'CHECKED_IN' && b.booking_date === now.date && toMinutes(now.time) < toMinutes(b.end_time);
}

async function menu(user, code) {
  const b = await bookingOf(user, code);
  const [rows] = await pool.query("SELECT id, name, category, unit, unit_price, image_url FROM services WHERE venue_id = ? AND is_active = TRUE ORDER BY category, name", [b.venue_id]);
  return {
    canOrder: playingNow(b), courtName: b.court_name, endTime: b.end_time,
    items: rows.map((r) => ({ id: r.id, name: r.name, category: r.category, unit: r.unit, unitPrice: r.unit_price, imageUrl: r.image_url })),
  };
}

const ITEM_SELECT = `
  SELECT i.request_id, i.service_id, i.quantity, i.unit_price, s.name, s.unit, s.image_url, s.category
    FROM service_request_items i JOIN services s ON s.id = i.service_id WHERE i.request_id IN (?)`;

async function hydrate(rows) {
  if (!rows.length) return [];
  const [items] = await pool.query(ITEM_SELECT, [rows.map((r) => r.id)]);
  return rows.map((r) => ({
    id: r.id, bookingCode: r.booking_code, venueId: r.venue_id, courtId: r.court_id, courtName: r.court_name, customerName: r.customer_name, customerPhone: r.customer_phone,
    status: r.status, note: r.note, totalAmount: r.total_amount, rejectReason: r.reject_reason, handledBy: r.handler_name ?? null,
    handledAt: r.handled_at, createdAt: r.created_at, endTime: r.end_time ?? null,
    items: items.filter((i) => i.request_id === r.id).map((i) => ({ serviceId: i.service_id, name: i.name, unit: i.unit, category: i.category, quantity: i.quantity, unitPrice: i.unit_price, imageUrl: i.image_url })),
  }));
}

const REQUEST_SELECT = `
  SELECT q.*, b.booking_code, c.name AS court_name, u.full_name AS customer_name, IF(u.deleted_at IS NULL, u.phone, NULL) AS customer_phone, h.full_name AS handler_name,
         (SELECT TIME_FORMAT(MAX(s.end_time), '%H:%i') FROM booking_slots s WHERE s.booking_id = q.booking_id) AS end_time
    FROM service_requests q JOIN bookings b ON b.id = q.booking_id JOIN courts c ON c.id = q.court_id
    JOIN users u ON u.id = q.customer_id LEFT JOIN users h ON h.id = q.handled_by`;

async function create(user, code, { items, note }) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_LINES) throw new HttpError(400, 'VALIDATION_ERROR', `Chọn từ 1 đến ${MAX_LINES} món`);
  const merged = new Map();
  for (const it of items) {
    const id = Number(it.serviceId);
    const qty = Number(it.quantity);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1) throw new HttpError(400, 'VALIDATION_ERROR', 'Mỗi món cần số lượng từ 1');
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  if ([...merged.values()].some((q) => q > 20)) throw new HttpError(400, 'VALIDATION_ERROR', 'Mỗi món tối đa 20');
  const text = note === undefined || note === null ? null : String(note).trim().slice(0, 200) || null;

  const result = await withTransaction(async (conn) => {
    // Khóa đơn đặt sân là câu lệnh ĐẦU TIÊN của transaction: InnoDB chụp ảnh dữ liệu ở lần đọc thường đầu tiên,
    // nên khóa trước rồi mới đọc thì phép đếm đơn chờ thấy cả đơn người khác vừa gửi xong (bấm dồn dập không lọt quá giới hạn)
    await conn.query('SELECT id FROM bookings WHERE booking_code = ? FOR UPDATE', [String(code || '')]);
    const b = await bookingOf(user, code, conn);
    if (!playingNow(b)) throw new HttpError(409, 'NOT_PLAYING', 'Chỉ gọi món được khi đã nhận sân và còn trong giờ chơi');
    const [[{ pending }]] = await conn.query("SELECT COUNT(*) AS pending FROM service_requests WHERE booking_id = ? AND status = 'PENDING'", [b.id]);
    if (pending >= MAX_PENDING) throw new HttpError(409, 'TOO_MANY_PENDING', `Bạn đang có ${pending} đơn chờ giao, vui lòng đợi lễ tân giao xong`);
    const [services] = await conn.query('SELECT id, venue_id, name, unit_price, is_active FROM services WHERE id IN (?)', [[...merged.keys()]]);
    const byId = new Map(services.map((s) => [s.id, s]));
    for (const id of merged.keys()) {
      const s = byId.get(id);
      if (!s || s.venue_id !== b.venue_id) throw new HttpError(400, 'VALIDATION_ERROR', 'Món không thuộc cơ sở này');
      if (!s.is_active) throw new HttpError(409, 'SERVICE_INACTIVE', `${s.name} đã ngừng bán`);
    }
    const lines = [...merged].map(([id, qty]) => [id, qty, byId.get(id).unit_price]);
    const total = lines.reduce((sum, [, qty, price]) => sum + qty * price, 0);
    const [res] = await conn.query(
      'INSERT INTO service_requests (booking_id, venue_id, court_id, customer_id, note, total_amount) VALUES (?, ?, ?, ?, ?, ?)',
      [b.id, b.venue_id, b.court_id, user.id, text, total],
    );
    await conn.query('INSERT INTO service_request_items (request_id, service_id, quantity, unit_price) VALUES ?', [lines.map((l) => [res.insertId, ...l])]);
    return { id: res.insertId, venueId: b.venue_id, bookingCode: b.booking_code };
  });
  realtime.emitRequestsChanged(result.venueId, result.bookingCode, 'PENDING');
  return getOne(result.id);
}

async function getOne(id) {
  const [rows] = await pool.query(`${REQUEST_SELECT} WHERE q.id = ?`, [id]);
  if (!rows[0]) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn gọi món');
  return (await hydrate(rows))[0];
}

async function listForBooking(user, code) {
  const b = await bookingOf(user, code);
  const [rows] = await pool.query(`${REQUEST_SELECT} WHERE q.booking_id = ? ORDER BY q.created_at DESC`, [b.id]);
  return hydrate(rows);
}

async function cancel(user, id) {
  const r = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT q.*, b.booking_code FROM service_requests q JOIN bookings b ON b.id = q.booking_id WHERE q.id = ? FOR UPDATE', [Number(id)]);
    const q = rows[0];
    if (!q || q.customer_id !== user.id) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn gọi món');
    if (q.status !== 'PENDING') throw new HttpError(409, 'REQUEST_HANDLED', 'Lễ tân đã xử lý đơn này, không hủy được');
    await conn.query("UPDATE service_requests SET status = 'CANCELLED', handled_at = NOW() WHERE id = ?", [q.id]);
    return q;
  });
  realtime.emitRequestsChanged(r.venue_id, r.booking_code, 'CANCELLED');
  return getOne(r.id);
}

// Lễ tân: đơn chờ giao của cơ sở, kèm đơn đã xử lý hôm nay để đối chiếu
async function listVenue(user, venueId) {
  const now = nowInVietnam();
  const [rows] = await pool.query(
    `${REQUEST_SELECT} WHERE q.venue_id = ? AND (q.status = 'PENDING' OR DATE(q.created_at) = ?)
      ORDER BY q.status = 'PENDING' DESC, q.created_at ${'ASC'} LIMIT 100`,
    [Number(venueId), now.date],
  );
  return hydrate(rows);
}

async function lockForStaff(conn, user, id) {
  const [rows] = await conn.query('SELECT q.*, b.booking_code FROM service_requests q JOIN bookings b ON b.id = q.booking_id WHERE q.id = ? FOR UPDATE', [Number(id)]);
  const q = rows[0];
  if (!q) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn gọi món');
  if (user.role !== 'ADMIN' && q.venue_id !== user.venueId) throw new HttpError(403, 'FORBIDDEN', 'Đơn này không thuộc cơ sở của bạn');
  // Hai lễ tân cùng bấm giao một đơn: khóa dòng ở trên làm người sau phải chờ, rồi thấy đơn đã xử lý
  if (q.status !== 'PENDING') throw new HttpError(409, 'REQUEST_HANDLED', 'Đơn đã được xử lý');
  return q;
}

// Giao ra sân và thu tiền: tạo hóa đơn bán hàng theo giá hiện tại, người bán là lễ tân giao món
async function deliver(user, id, { paymentMethod }) {
  const method = paymentMethod === 'VIETQR' ? 'VIETQR' : paymentMethod === 'CASH' ? 'CASH' : null;
  if (!method) throw new HttpError(400, 'VALIDATION_ERROR', 'Chọn hình thức thu tiền: tiền mặt hoặc chuyển khoản');
  const q = await withTransaction(async (conn) => {
    const req = await lockForStaff(conn, user, id);
    await serviceOrderService.assertSalesRate(user);
    const [items] = await conn.query('SELECT service_id, quantity FROM service_request_items WHERE request_id = ?', [req.id]);
    const [[buyer]] = await conn.query('SELECT id, full_name, phone FROM users WHERE id = ?', [req.customer_id]);
    const order = await serviceOrderService.createOrder(conn, { venueId: req.venue_id, soldBy: user.id, paymentMethod: method, items: items.map((i) => ({ serviceId: i.service_id, quantity: i.quantity })) });
    const invoice = await invoiceService.issueForServiceOrder(conn, order, user.id, { customerId: buyer.id, name: buyer.full_name, phone: buyer.phone });
    await conn.query("UPDATE service_requests SET status = 'DELIVERED', handled_by = ?, handled_at = NOW(), service_order_id = ? WHERE id = ?", [user.id, order.id, req.id]);
    await audit.log(conn, { actorId: user.id, venueId: req.venue_id, actionType: 'DELIVER_ONLINE_ORDER', entityType: 'BOOKING', entityId: req.booking_id, newValues: { requestId: req.id, serviceOrderId: order.id, total: order.totalServiceAmount, paymentMethod: method, invoiceNo: invoice.invoiceNo } });
    return req;
  });
  realtime.emitRequestsChanged(q.venue_id, q.booking_code, 'DELIVERED');
  return getOne(q.id);
}

async function reject(user, id, { reason }) {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 3 || why.length > 255) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi lý do từ chối (VD: hết hàng)');
  const q = await withTransaction(async (conn) => {
    const req = await lockForStaff(conn, user, id);
    await conn.query("UPDATE service_requests SET status = 'REJECTED', handled_by = ?, handled_at = NOW(), reject_reason = ? WHERE id = ?", [user.id, why, req.id]);
    await audit.log(conn, { actorId: user.id, venueId: req.venue_id, actionType: 'REJECT_ONLINE_ORDER', entityType: 'BOOKING', entityId: req.booking_id, newValues: { requestId: req.id }, reason: why });
    return req;
  });
  realtime.emitRequestsChanged(q.venue_id, q.booking_code, 'REJECTED');
  return getOne(q.id);
}

// Buổi khách đang chơi (đã nhận sân, còn trong giờ) và buổi sắp tới gần nhất: nút "Gọi món" trên mọi trang của khách dựa vào đây
async function current(user) {
  const now = nowInVietnam();
  const [rows] = await pool.query(
    `SELECT b.booking_code, b.checkin_status, v.name AS venue_name, MIN(c.name) AS court_name, DATE_FORMAT(b.booking_date, '%Y-%m-%d') AS booking_date,
            TIME_FORMAT(MIN(s.start_time), '%H:%i') AS start_time, TIME_FORMAT(MAX(s.end_time), '%H:%i') AS end_time,
            (SELECT COUNT(*) FROM service_requests q WHERE q.booking_id = b.id AND q.status = 'PENDING') AS pending
       FROM bookings b JOIN booking_slots s ON s.booking_id = b.id JOIN courts c ON c.id = s.court_id JOIN venues v ON v.id = b.venue_id
      WHERE b.customer_id = ? AND b.payment_status = 'PAID' AND b.booking_date >= ? AND b.checkin_status IN ('PENDING', 'CHECKED_IN')
      GROUP BY b.id HAVING booking_date > ? OR end_time > ? ORDER BY booking_date, start_time LIMIT 5`,
    [user.id, now.date, now.date, now.time],
  );
  const view = (r) => r && { bookingCode: r.booking_code, venueName: r.venue_name, courtName: r.court_name, date: r.booking_date, startTime: r.start_time, endTime: r.end_time, pendingRequests: Number(r.pending) };
  const playing = rows.find((r) => r.checkin_status === 'CHECKED_IN' && r.booking_date === now.date);
  return { playing: view(playing) ?? null, next: view(rows.find((r) => r !== playing && r.checkin_status === 'PENDING')) ?? null };
}

module.exports = { menu, create, listForBooking, cancel, listVenue, deliver, reject, current };
