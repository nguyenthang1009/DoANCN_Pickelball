const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { paging, meta, likeTerm } = require('../utils/paging');
const withTransaction = require('../utils/transaction');
const { nowInVietnam } = require('../utils/time');
const audit = require('./audit.service');

// Đánh giá sau buổi chơi: chỉ khách đã nhận sân và đã chơi xong, mỗi đơn một lần, trong 30 ngày.
// Quản lý trả lời và tạm ẩn (chờ Admin xem lại); chỉ Admin ẩn hẳn, khôi phục và khóa quyền đánh giá của tài khoản.
const REVIEW_WINDOW_DAYS = 30;
const STATUSES = ['VISIBLE', 'PENDING_REVIEW', 'HIDDEN'];

// Tên công khai rút gọn để bảo vệ thông tin cá nhân: "Phạm Khách Hàng" -> "Hàng P."
function publicName(full) {
  const parts = String(full || '').trim().split(/\s+/);
  if (parts.length < 2) return parts[0] || 'Khách';
  return `${parts.at(-1)} ${parts[0][0]}.`;
}

function toReview(r, { internal = false } = {}) {
  return {
    id: r.id, bookingCode: r.booking_code, venueId: r.venue_id, venueName: r.venue_name, courtId: r.court_id, courtName: r.court_name,
    rating: r.rating, courtRating: r.court_rating, serviceRating: r.service_rating, comment: r.comment,
    author: internal ? r.customer_name : r.customer_deleted_at ? 'Khách ẩn danh' : publicName(r.customer_name), authorAvatar: r.avatar_url ?? null,
    reply: r.reply, repliedAt: r.replied_at, createdAt: r.created_at, playedOn: r.booking_date,
    ...(internal && {
      customerId: r.customer_id, customerPhone: r.customer_phone, customerCanReview: Boolean(r.can_review), customerDeleted: Boolean(r.customer_deleted_at), status: r.status,
      moderationReason: r.moderation_reason, moderatedBy: r.moderator_name ?? null, moderatedAt: r.moderated_at, repliedBy: r.replier_name ?? null,
    }),
  };
}

const REVIEW_SELECT = `
  SELECT r.*, b.booking_code, DATE_FORMAT(b.booking_date, '%Y-%m-%d') AS booking_date, v.name AS venue_name, c.name AS court_name,
         u.full_name AS customer_name, IF(u.deleted_at IS NULL, u.phone, NULL) AS customer_phone, u.deleted_at AS customer_deleted_at, u.avatar_url, u.can_review, m.full_name AS moderator_name, rp.full_name AS replier_name
    FROM reviews r JOIN bookings b ON b.id = r.booking_id JOIN venues v ON v.id = r.venue_id JOIN courts c ON c.id = r.court_id
    JOIN users u ON u.id = r.customer_id LEFT JOIN users m ON m.id = r.moderated_by LEFT JOIN users rp ON rp.id = r.replied_by`;

// Đơn đủ điều kiện đánh giá: của khách, đã nhận sân, đã hết giờ chơi, chưa đánh giá, trong 30 ngày
const ELIGIBLE = `
  SELECT b.id, b.booking_code, b.venue_id, DATE_FORMAT(b.booking_date, '%Y-%m-%d') AS booking_date, b.review_skipped, v.name AS venue_name,
         MIN(s.court_id) AS court_id, MIN(c.name) AS court_name, TIME_FORMAT(MIN(s.start_time), '%H:%i') AS start_time, TIME_FORMAT(MAX(s.end_time), '%H:%i') AS end_time
    FROM bookings b JOIN booking_slots s ON s.booking_id = b.id JOIN courts c ON c.id = s.court_id JOIN venues v ON v.id = b.venue_id
    LEFT JOIN reviews r ON r.booking_id = b.id
   WHERE b.customer_id = ? AND b.checkin_status = 'CHECKED_IN' AND r.id IS NULL AND b.booking_date >= DATE_SUB(?, INTERVAL ${REVIEW_WINDOW_DAYS} DAY)`;
const ended = (row, now) => row.booking_date < now.date || (row.booking_date === now.date && row.end_time <= now.time);

async function pendingFor(user, { includeSkipped = false } = {}) {
  if (user.role !== 'CUSTOMER' || user.canReview === false) return [];
  const now = nowInVietnam();
  const [rows] = await pool.query(`${ELIGIBLE} GROUP BY b.id ORDER BY b.booking_date DESC, start_time DESC`, [user.id, now.date]);
  return rows.filter((r) => ended(r, now) && (includeSkipped || !r.review_skipped)).slice(0, 10).map((r) => ({
    bookingCode: r.booking_code, venueName: r.venue_name, courtName: r.court_name, date: r.booking_date, startTime: r.start_time, endTime: r.end_time, skipped: Boolean(r.review_skipped),
  }));
}

async function eligibleBooking(conn, user, code) {
  const now = nowInVietnam();
  const [rows] = await conn.query(`${ELIGIBLE} AND b.booking_code = ? GROUP BY b.id`, [user.id, now.date, String(code || '')]);
  const row = rows[0];
  if (!row || !ended(row, now)) {
    const [[exists]] = await conn.query('SELECT COUNT(*) AS n FROM reviews r JOIN bookings b ON b.id = r.booking_id WHERE b.booking_code = ? AND r.customer_id = ?', [String(code || ''), user.id]);
    if (exists.n) throw new HttpError(409, 'ALREADY_REVIEWED', 'Bạn đã đánh giá buổi chơi này');
    throw new HttpError(409, 'NOT_REVIEWABLE', `Chỉ đánh giá được buổi chơi đã nhận sân, đã kết thúc và trong vòng ${REVIEW_WINDOW_DAYS} ngày`);
  }
  return row;
}

const stars = (v, label, optional) => {
  if (optional && (v === undefined || v === null || v === '')) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new HttpError(400, 'VALIDATION_ERROR', `${label} từ 1 đến 5 sao`);
  return n;
};

// Chặn quảng cáo, lừa đảo: không nhận đường link, số điện thoại trong nội dung đánh giá
function cleanComment(text) {
  if (text === undefined || text === null) return null;
  const c = String(text).replace(/\s+/g, ' ').trim();
  if (!c) return null;
  if (c.length > 500) throw new HttpError(400, 'VALIDATION_ERROR', 'Nhận xét tối đa 500 ký tự');
  if (/(https?:\/\/|www\.|\.(com|vn|net|xyz)\b)/i.test(c)) throw new HttpError(400, 'VALIDATION_ERROR', 'Nhận xét không được chứa đường link');
  if (/(\d[\s.-]?){9,}/.test(c)) throw new HttpError(400, 'VALIDATION_ERROR', 'Nhận xét không được chứa số điện thoại');
  return c;
}

async function create(user, body) {
  if (!user.canReview) throw new HttpError(403, 'REVIEW_LOCKED', 'Tài khoản của bạn đang bị khóa quyền đánh giá do vi phạm tiêu chuẩn cộng đồng');
  const rating = stars(body.rating, 'Đánh giá chung');
  const courtRating = stars(body.courtRating, 'Chất lượng sân', true);
  const serviceRating = stars(body.serviceRating, 'Phục vụ', true);
  const comment = cleanComment(body.comment);
  const id = await withTransaction(async (conn) => {
    const b = await eligibleBooking(conn, user, body.bookingCode);
    try {
      const [res] = await conn.query(
        'INSERT INTO reviews (booking_id, venue_id, court_id, customer_id, rating, court_rating, service_rating, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [b.id, b.venue_id, b.court_id, user.id, rating, courtRating, serviceRating, comment],
      );
      return res.insertId;
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'ALREADY_REVIEWED', 'Bạn đã đánh giá buổi chơi này');
      throw err;
    }
  });
  return getOne(id, { internal: false });
}

async function skip(user, code) {
  const [res] = await pool.query(
    "UPDATE bookings SET review_skipped = TRUE WHERE booking_code = ? AND customer_id = ? AND checkin_status = 'CHECKED_IN'",
    [String(code || ''), user.id],
  );
  if (!res.affectedRows) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy buổi chơi');
  return { skipped: true };
}

async function getOne(id, opts) {
  const [rows] = await pool.query(`${REVIEW_SELECT} WHERE r.id = ?`, [id]);
  if (!rows[0]) throw new HttpError(404, 'REVIEW_NOT_FOUND', 'Không tìm thấy đánh giá');
  return toReview(rows[0], opts);
}

// Đánh giá của khách: tìm theo nội dung, tên sân, cơ sở; lọc số sao; phân trang (?page=)
async function mine(user, query = {}) {
  const pg = paging(query, { size: 5 });
  const where = ['r.customer_id = ?'];
  const params = [user.id];
  const term = likeTerm(query.q);
  if (term) { where.push('(r.comment LIKE ? OR c.name LIKE ? OR v.name LIKE ? OR b.booking_code LIKE ?)'); params.push(term, term, term, term); }
  if (Number(query.rating) >= 1 && Number(query.rating) <= 5) { where.push('r.rating = ?'); params.push(Number(query.rating)); }
  const cond = `WHERE ${where.join(' AND ')}`;
  const [rows] = await pool.query(`${REVIEW_SELECT} ${cond} ORDER BY r.created_at DESC ${pg.enabled ? 'LIMIT ? OFFSET ?' : ''}`, pg.enabled ? [...params, pg.size, pg.offset] : params);
  // Khách thấy đánh giá của mình kể cả khi bị ẩn, kèm trạng thái để biết vì sao không hiện công khai
  const reviews = rows.map((r) => ({ ...toReview(r), status: r.status }));
  if (!pg.enabled) return { reviews };
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM reviews r JOIN bookings b ON b.id = r.booking_id JOIN venues v ON v.id = r.venue_id JOIN courts c ON c.id = r.court_id ${cond}`, params);
  return { reviews, ...meta(n, pg) };
}

// Trang chủ: đánh giá 4 và 5 sao có nhận xét, xen kẽ hai 5 sao rồi một 4 sao để mức nào cũng được hiện.
// Nhận xét đủ ý (từ 10 ký tự) đứng trước, sau đó mới nhất trước. Số lượt theo từng mức sao tính trên mọi đánh giá công khai.
async function highlights() {
  const top = async (rating) => (await pool.query(
    `${REVIEW_SELECT} WHERE r.status = 'VISIBLE' AND r.rating = ? AND CHAR_LENGTH(TRIM(r.comment)) > 0 AND v.is_active = TRUE ORDER BY CHAR_LENGTH(r.comment) >= 10 DESC, r.created_at DESC, r.id DESC LIMIT 12`,
    [rating],
  ))[0];
  const [five, four] = await Promise.all([top(5), top(4)]);
  const rows = [];
  while (rows.length < 12 && (five.length || four.length)) rows.push(...five.splice(0, 2), ...four.splice(0, 1));
  const [[sum]] = await pool.query("SELECT COUNT(*) AS n, ROUND(AVG(rating), 1) AS avg, SUM(rating = 5) AS s5, SUM(rating = 4) AS s4, SUM(rating = 3) AS s3, SUM(rating = 2) AS s2, SUM(rating = 1) AS s1 FROM reviews WHERE status = 'VISIBLE'");
  return {
    reviews: rows.slice(0, 12).map((r) => toReview(r)), total: Number(sum.n), average: sum.avg === null ? null : Number(sum.avg),
    distribution: [5, 4, 3, 2, 1].map((s) => ({ stars: s, count: Number(sum[`s${s}`] ?? 0) })),
  };
}

async function venueSummary(venueId) {
  const [[sum]] = await pool.query(
    `SELECT COUNT(*) AS n, ROUND(AVG(rating), 1) AS avg, ROUND(AVG(court_rating), 1) AS court_avg, ROUND(AVG(service_rating), 1) AS service_avg,
            SUM(rating = 5) AS s5, SUM(rating = 4) AS s4, SUM(rating = 3) AS s3, SUM(rating = 2) AS s2, SUM(rating = 1) AS s1
       FROM reviews WHERE venue_id = ? AND status = 'VISIBLE'`,
    [venueId],
  );
  const [rows] = await pool.query(`${REVIEW_SELECT} WHERE r.venue_id = ? AND r.status = 'VISIBLE' ORDER BY r.created_at DESC LIMIT 20`, [venueId]);
  return {
    venueId, total: Number(sum.n), average: sum.avg === null ? null : Number(sum.avg),
    courtAverage: sum.court_avg === null ? null : Number(sum.court_avg), serviceAverage: sum.service_avg === null ? null : Number(sum.service_avg),
    distribution: [5, 4, 3, 2, 1].map((s) => ({ stars: s, count: Number(sum[`s${s}`] ?? 0) })), reviews: rows.map((r) => toReview(r)),
  };
}

// Quản lý chỉ thấy đánh giá cơ sở mình; Admin thấy tất cả hoặc lọc theo cơ sở
function scopeOf(user, venueId) {
  if (user.role === 'ADMIN') return venueId ? Number(venueId) : null;
  return user.venueId;
}

async function manageList(user, { venueId, status, rating, page = 1, q } = {}) {
  const where = [];
  const params = [];
  const scope = scopeOf(user, venueId);
  if (scope) { where.push('r.venue_id = ?'); params.push(scope); }
  if (status) {
    if (!STATUSES.includes(status)) throw new HttpError(400, 'VALIDATION_ERROR', 'Trạng thái không hợp lệ');
    where.push('r.status = ?'); params.push(status);
  }
  if (rating) { where.push('r.rating = ?'); params.push(Number(rating)); }
  // Tìm theo nội dung, tên khách, số điện thoại, mã đơn
  const term = likeTerm(q);
  if (term) { where.push('(r.comment LIKE ? OR u.full_name LIKE ? OR u.phone LIKE ? OR b.booking_code LIKE ?)'); params.push(term, term, term, term); }
  const size = 20;
  const p = Math.max(1, Number(page) || 1);
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM reviews r JOIN bookings b ON b.id = r.booking_id JOIN users u ON u.id = r.customer_id ${cond}`, params);
  const [rows] = await pool.query(`${REVIEW_SELECT} ${cond} ORDER BY r.status = 'PENDING_REVIEW' DESC, r.created_at DESC LIMIT ? OFFSET ?`, [...params, size, (p - 1) * size]);
  const [[counts]] = await pool.query(
    `SELECT SUM(status = 'VISIBLE') AS visible, SUM(status = 'PENDING_REVIEW') AS pending, SUM(status = 'HIDDEN') AS hidden FROM reviews r ${scope ? 'WHERE r.venue_id = ?' : ''}`,
    scope ? [scope] : [],
  );
  return {
    items: rows.map((r) => toReview(r, { internal: true })), total: Number(total), page: p, pageSize: size,
    counts: { visible: Number(counts.visible ?? 0), pending: Number(counts.pending ?? 0), hidden: Number(counts.hidden ?? 0) },
  };
}

async function lockReview(conn, user, id) {
  const [rows] = await conn.query('SELECT * FROM reviews WHERE id = ? FOR UPDATE', [Number(id)]);
  const r = rows[0];
  if (!r) throw new HttpError(404, 'REVIEW_NOT_FOUND', 'Không tìm thấy đánh giá');
  if (user.role !== 'ADMIN' && r.venue_id !== user.venueId) throw new HttpError(403, 'FORBIDDEN', 'Đánh giá này không thuộc cơ sở của bạn');
  return r;
}

async function reply(user, id, { reply: text }) {
  const content = text === undefined || text === null ? '' : String(text).trim();
  if (content.length > 500) throw new HttpError(400, 'VALIDATION_ERROR', 'Trả lời tối đa 500 ký tự');
  await withTransaction(async (conn) => {
    const r = await lockReview(conn, user, id);
    await conn.query('UPDATE reviews SET reply = ?, replied_by = ?, replied_at = ? WHERE id = ?', content ? [content, user.id, new Date(), r.id] : [null, null, null, r.id]);
    await audit.log(conn, { actorId: user.id, venueId: r.venue_id, actionType: content ? 'REVIEW_REPLY' : 'REVIEW_REPLY_REMOVE', entityType: 'REVIEW', entityId: r.id, oldValues: { reply: r.reply }, newValues: { reply: content || null } });
  });
  return getOne(id, { internal: true });
}

// Quản lý: tạm ẩn chờ Admin xem lại. Admin: ẩn hẳn. Cả hai bắt buộc ghi lý do
async function hide(user, id, { reason }) {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 5 || why.length > 255) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi lý do ẩn (5 đến 255 ký tự)');
  const admin = user.permissions.includes('review.moderate');
  await withTransaction(async (conn) => {
    const r = await lockReview(conn, user, id);
    if (r.status === 'HIDDEN') throw new HttpError(409, 'ALREADY_HIDDEN', 'Đánh giá đã bị ẩn');
    if (!admin && r.status === 'PENDING_REVIEW') throw new HttpError(409, 'ALREADY_HIDDEN', 'Đánh giá đang tạm ẩn chờ Admin xem lại');
    const next = admin ? 'HIDDEN' : 'PENDING_REVIEW';
    await conn.query('UPDATE reviews SET status = ?, moderation_reason = ?, moderated_by = ?, moderated_at = NOW() WHERE id = ?', [next, why, user.id, r.id]);
    await audit.log(conn, { actorId: user.id, venueId: r.venue_id, actionType: admin ? 'REVIEW_HIDE' : 'REVIEW_HIDE_TEMP', entityType: 'REVIEW', entityId: r.id, oldValues: { status: r.status }, newValues: { status: next }, reason: why });
  });
  return getOne(id, { internal: true });
}

// Quản lý chỉ gỡ được lệnh tạm ẩn (nhầm lẫn); đánh giá Admin đã ẩn hẳn thì chỉ Admin khôi phục
async function restore(user, id) {
  const admin = user.permissions.includes('review.moderate');
  await withTransaction(async (conn) => {
    const r = await lockReview(conn, user, id);
    if (r.status === 'VISIBLE') throw new HttpError(409, 'ALREADY_VISIBLE', 'Đánh giá đang hiển thị');
    if (!admin && r.status === 'HIDDEN') throw new HttpError(403, 'FORBIDDEN', 'Đánh giá đã bị Admin ẩn, chỉ Admin khôi phục được');
    await conn.query("UPDATE reviews SET status = 'VISIBLE', moderation_reason = NULL, moderated_by = ?, moderated_at = NOW() WHERE id = ?", [user.id, r.id]);
    await audit.log(conn, { actorId: user.id, venueId: r.venue_id, actionType: 'REVIEW_RESTORE', entityType: 'REVIEW', entityId: r.id, oldValues: { status: r.status }, newValues: { status: 'VISIBLE' } });
  });
  return getOne(id, { internal: true });
}

// Admin khóa / mở quyền đánh giá của một khách; khóa thì ẩn luôn các đánh giá đang hiện nếu chọn
async function setReviewRight(admin, userId, { canReview, reason, hideAll = false }) {
  if (typeof canReview !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'canReview phải là true hoặc false');
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!canReview && (why.length < 5 || why.length > 255)) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi lý do khóa (5 đến 255 ký tự)');
  return withTransaction(async (conn) => {
    const [users] = await conn.query('SELECT id, role, full_name, can_review FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [Number(userId)]);
    const u = users[0];
    if (!u || u.role !== 'CUSTOMER') throw new HttpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản khách hàng');
    await conn.query('UPDATE users SET can_review = ? WHERE id = ?', [canReview, u.id]);
    let hidden = 0;
    if (!canReview && hideAll) {
      const [res] = await conn.query("UPDATE reviews SET status = 'HIDDEN', moderation_reason = ?, moderated_by = ?, moderated_at = NOW() WHERE customer_id = ? AND status <> 'HIDDEN'", [why, admin.id, u.id]);
      hidden = res.affectedRows;
    }
    await audit.log(conn, { actorId: admin.id, venueId: null, actionType: canReview ? 'UNLOCK_REVIEW_RIGHT' : 'LOCK_REVIEW_RIGHT', entityType: 'USER', entityId: u.id, oldValues: { canReview: Boolean(u.can_review) }, newValues: { canReview, hiddenReviews: hidden }, reason: why || null });
    return { userId: u.id, canReview, hiddenReviews: hidden };
  });
}

module.exports = { pendingFor, create, skip, mine, highlights, venueSummary, manageList, reply, hide, restore, setReviewRight, publicName };
