const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const { assertDate, nowInVietnam } = require('../utils/time');
const audit = require('./audit.service');
const mailService = require('./mail.service');

// Cách khách nhận lại tiền: chuyển khoản (gửi ảnh mã QR nhận tiền) hoặc tiền mặt tại cơ sở.
// Ảnh QR là thông tin tài khoản cá nhân: lưu ngoài thư mục công khai, chỉ chủ đơn và người xử lý hoàn tiền xem được.
const QR_DIR = path.join(__dirname, '..', '..', 'private-uploads', 'refund-qr');
const METHODS = ['TRANSFER', 'CASH'];
const OPEN = ['REFUND_PENDING', 'CONFLICT_REFUND_PENDING'];

// Nội dung chuyển khoản: không dấu, không ký tự lạ để mọi ngân hàng đều nhận
const transferMemo = (code) => `Hoan tien ${code.replace(/[^A-Za-z0-9]/g, '')}`;

const optionalText = (value, max, message) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) throw new HttpError(400, 'VALIDATION_ERROR', message);
  return value.trim() || null;
};

function parseInfo(body) {
  if (!METHODS.includes(body?.method)) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn nhận tiền bằng chuyển khoản hoặc tiền mặt');
  const transfer = body.method === 'TRANSFER';
  const accountNo = transfer ? optionalText(body.accountNo, 25, 'Số tài khoản tối đa 25 ký tự') : null;
  if (accountNo && !/^[0-9A-Za-z]{4,25}$/.test(accountNo)) throw new HttpError(400, 'VALIDATION_ERROR', 'Số tài khoản chỉ gồm chữ và số');
  const bankBin = transfer ? optionalText(body.bankBin, 6, 'Mã ngân hàng không hợp lệ') : null;
  if (bankBin && !/^\d{6}$/.test(bankBin)) throw new HttpError(400, 'VALIDATION_ERROR', 'Mã ngân hàng không hợp lệ');
  return {
    method: body.method, accountNo, bankBin,
    accountName: transfer ? optionalText(body.accountName, 100, 'Tên chủ tài khoản tối đa 100 ký tự') : null,
    note: optionalText(body.note, 200, 'Lời nhắn tối đa 200 ký tự'),
  };
}

// Ghi lựa chọn của khách. Gọi trong transaction đang giữ khóa đơn.
async function saveInfo(conn, bookingId, info) {
  await conn.query(
    `INSERT INTO refund_requests (booking_id, method, account_name, account_no, bank_bin, note) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE method = VALUES(method), account_name = VALUES(account_name), account_no = VALUES(account_no), bank_bin = VALUES(bank_bin), note = VALUES(note), fix_reason = NULL`,
    [bookingId, info.method, info.accountName, info.accountNo, info.bankBin, info.note],
  );
}

async function lockOwn(conn, code, user) {
  const [[row]] = await conn.query('SELECT id, customer_id, venue_id, payment_status FROM bookings WHERE booking_code = ? FOR UPDATE', [code]);
  if (!row || row.customer_id !== user.id) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đơn đặt sân');
  if (!OPEN.includes(row.payment_status)) throw new HttpError(409, 'NOT_REFUNDABLE', 'Đơn không ở trạng thái chờ hoàn tiền');
  return row;
}

async function rowOf(code) {
  const [[row]] = await pool.query(
    `SELECT b.id, b.booking_code, b.customer_id, b.venue_id, b.payment_status, r.method, r.account_name, r.account_no, r.bank_bin, r.note, r.qr_file, r.fix_reason,
            r.paid_method, r.handled_at, h.full_name AS handler
       FROM bookings b LEFT JOIN refund_requests r ON r.booking_id = b.id LEFT JOIN users h ON h.id = r.handled_by WHERE b.booking_code = ?`,
    [code],
  );
  return row;
}

function assertAccess(row, user) {
  if (row) {
    if (user.role === 'CUSTOMER' && row.customer_id === user.id) return;
    if (user.permissions.includes('booking.refund') && (user.role === 'ADMIN' || user.venueId === row.venue_id)) return;
  }
  throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đơn đặt sân');
}

// Hoàn xong thì chỉ còn cần đối chiếu: che số tài khoản, không cho xem lại ảnh
const mask = (no) => (no ? `${'•'.repeat(Math.max(0, no.length - 4))}${no.slice(-4)}` : null);
const toDetail = (r) => ({
  method: r.method ?? null, accountName: r.account_name ?? null, accountNo: r.paid_method ? mask(r.account_no) : r.account_no ?? null, bankBin: r.bank_bin ?? null, note: r.note ?? null,
  hasQr: Boolean(r.qr_file) && !r.paid_method, fixReason: r.fix_reason ?? null, memo: transferMemo(r.booking_code),
  ready: r.method === 'CASH' || (r.method === 'TRANSFER' && Boolean(r.qr_file || r.account_no)),
  paidMethod: r.paid_method ?? null, handler: r.handler ?? null,
});

async function detailOf(code, user) {
  const row = await rowOf(code);
  assertAccess(row, user);
  return toDetail(row);
}

// Khách chọn hoặc đổi cách nhận tiền khi cơ sở chưa hoàn
async function submit(code, user, body) {
  const info = parseInfo(body);
  await withTransaction(async (conn) => {
    const row = await lockOwn(conn, code, user);
    await saveInfo(conn, row.id, info);
  });
  return detailOf(code, user);
}

async function setQr(code, user, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa có ảnh mã QR');
  const ext = require('./site.service').detectImageType(buffer);
  if (!ext) throw new HttpError(415, 'UNSUPPORTED_IMAGE', 'Chỉ nhận ảnh JPG, PNG hoặc WebP');
  const file = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  // Kiểm tra quyền và trạng thái rồi mới ghi file; transaction lỗi thì xóa file vừa ghi
  const save = () => withTransaction(async (conn) => {
    const row = await lockOwn(conn, code, user);
    const [[current]] = await conn.query('SELECT qr_file FROM refund_requests WHERE booking_id = ?', [row.id]);
    await conn.query("INSERT INTO refund_requests (booking_id, method, qr_file) VALUES (?, 'TRANSFER', ?) ON DUPLICATE KEY UPDATE qr_file = VALUES(qr_file), fix_reason = NULL", [row.id, file]);
    await fs.promises.mkdir(QR_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(QR_DIR, file), buffer);
    return current?.qr_file ?? null;
  });
  let old;
  try { old = await save(); } catch (err) {
    await fs.promises.unlink(path.join(QR_DIR, file)).catch(() => {});
    throw err;
  }
  if (old) fs.promises.unlink(path.join(QR_DIR, path.basename(old))).catch(() => {});
  return detailOf(code, user);
}

async function qrFile(code, user) {
  const row = await rowOf(code);
  assertAccess(row, user);
  if (!row.qr_file || row.paid_method) throw new HttpError(404, 'NOT_FOUND', 'Không có ảnh mã QR');
  return path.join(QR_DIR, path.basename(row.qr_file));
}

// Quản lý báo khách gửi lại thông tin: ảnh mờ, sai mã QR
async function requestFix(code, user, reason) {
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 200) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi rõ khách phải gửi lại gì (tối đa 200 ký tự)');
  const row = await rowOf(code);
  assertAccess(row, user);
  if (!row.customer_id) throw new HttpError(409, 'GUEST_BOOKING', 'Khách vãng lai không có tài khoản, hãy gọi điện cho khách');
  await withTransaction(async (conn) => {
    const [[locked]] = await conn.query('SELECT payment_status FROM bookings WHERE id = ? FOR UPDATE', [row.id]);
    if (!OPEN.includes(locked.payment_status)) throw new HttpError(409, 'NOT_REFUNDABLE', 'Đơn không ở trạng thái chờ hoàn tiền');
    await conn.query('INSERT INTO refund_requests (booking_id, fix_reason) VALUES (?, ?) ON DUPLICATE KEY UPDATE fix_reason = VALUES(fix_reason)', [row.id, reason.trim()]);
    await audit.log(conn, { actorId: user.id, venueId: row.venue_id, actionType: 'REFUND_FIX', entityType: 'BOOKING', entityId: row.id, reason: reason.trim() });
    await mailService.enqueueForBooking(conn, row.id, 'REFUND_FIX');
  });
  mailService.flushSoon();
  return detailOf(code, user);
}

// Ghi cách đã trả tiền. Gọi trong transaction xác nhận hoàn tiền.
async function markPaid(conn, bookingId, method, userId) {
  await conn.query(
    `INSERT INTO refund_requests (booking_id, method, paid_method, handled_by, handled_at) VALUES (?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE paid_method = VALUES(paid_method), handled_by = VALUES(handled_by), handled_at = VALUES(handled_at), fix_reason = NULL`,
    [bookingId, method, method, userId],
  );
}

// Gắn thông tin nhận tiền vào danh sách đơn (danh sách hoàn tiền, đơn của khách)
async function attach(bookings) {
  const ids = bookings.filter((b) => b.refundAmount !== null).map((b) => b.id);
  if (!ids.length) return bookings;
  const [rows] = await pool.query(
    'SELECT b.booking_code, r.*, h.full_name AS handler FROM bookings b LEFT JOIN refund_requests r ON r.booking_id = b.id LEFT JOIN users h ON h.id = r.handled_by WHERE b.id IN (?)',
    [ids],
  );
  const byCode = new Map(rows.map((r) => [r.booking_code, toDetail(r)]));
  return bookings.map((b) => (byCode.has(b.bookingCode) ? { ...b, refund: byCode.get(b.bookingCode) } : b));
}

// Thông tin tài khoản của khách chỉ giữ trong thời gian có thể khiếu nại, sau đó xóa ảnh và số tài khoản
const KEEP_DAYS = 90;
async function purgeOld() {
  const [rows] = await pool.query(`SELECT booking_id, qr_file FROM refund_requests WHERE handled_at < NOW() - INTERVAL ${KEEP_DAYS} DAY AND (qr_file IS NOT NULL OR account_no IS NOT NULL OR account_name IS NOT NULL) LIMIT 100`);
  for (const r of rows) {
    await pool.query('UPDATE refund_requests SET qr_file = NULL, account_no = NULL, account_name = NULL, bank_bin = NULL WHERE booking_id = ?', [r.booking_id]);
    if (r.qr_file) await fs.promises.unlink(path.join(QR_DIR, path.basename(r.qr_file))).catch(() => {});
  }
  return rows.length;
}

function historyRange({ from, to } = {}) {
  const end = to || nowInVietnam().date;
  const start = from || new Date(Date.parse(`${end}T00:00:00Z`) - 29 * 86400000).toISOString().slice(0, 10);
  assertDate(start, 'from');
  assertDate(end, 'to');
  if (end < start) throw new HttpError(400, 'VALIDATION_ERROR', 'Ngày kết thúc phải sau ngày bắt đầu');
  return { fromUnix: Date.parse(`${start}T00:00:00+07:00`) / 1000, toUnix: Date.parse(`${end}T23:59:59+07:00`) / 1000, from: start, to: end };
}

module.exports = { METHODS, parseInfo, saveInfo, submit, setQr, detailOf, qrFile, requestFix, markPaid, attach, purgeOld, historyRange, transferMemo };
