const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { isPhone } = require('../utils/validators');
const { nowInVietnam } = require('../utils/time');
const userService = require('./user.service');

// Trang cá nhân của thành viên: thông tin, ảnh đại diện, thống kê chơi, sân yêu thích
const AVATAR_DIR = path.join(__dirname, '..', '..', 'uploads', 'avatars');
const AVATAR_PREFIX = '/uploads/avatars/';

function removeAvatarFile(url) {
  if (typeof url !== 'string' || !url.startsWith(AVATAR_PREFIX)) return;
  fs.promises.unlink(path.join(AVATAR_DIR, path.basename(url))).catch(() => {});
}

// Thống kê của khách: chỉ tính đơn đã thanh toán; giờ chơi tính trên đơn đã nhận sân
async function stats(userId) {
  const [[sum]] = await pool.query(
    `SELECT COUNT(*) AS bookings,
            COALESCE(SUM(b.checkin_status = 'CHECKED_IN'), 0) AS played,
            COALESCE(SUM(b.total_amount), 0) AS spent
       FROM bookings b WHERE b.customer_id = ? AND b.payment_status = 'PAID'`,
    [userId],
  );
  const [[hours]] = await pool.query(
    `SELECT COUNT(*) / 2 AS hours FROM booking_slots s JOIN bookings b ON b.id = s.booking_id
      WHERE b.customer_id = ? AND b.checkin_status = 'CHECKED_IN'`,
    [userId],
  );
  const now = nowInVietnam();
  const [[upcoming]] = await pool.query(
    "SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND payment_status = 'PAID' AND checkin_status = 'PENDING' AND booking_date >= ?",
    [userId, now.date],
  );
  const [top] = await pool.query(
    `SELECT v.id, v.name, COUNT(*) AS n FROM bookings b JOIN venues v ON v.id = b.venue_id
      WHERE b.customer_id = ? AND b.payment_status = 'PAID' GROUP BY v.id, v.name ORDER BY n DESC LIMIT 1`,
    [userId],
  );
  // 12 tháng gần nhất, kể cả tháng chưa đặt (số 0) để biểu đồ liền mạch
  const [monthly] = await pool.query(
    `SELECT DATE_FORMAT(b.booking_date, '%Y-%m') AS month, COUNT(DISTINCT b.id) AS bookings, COUNT(s.id) / 2 AS hours
       FROM bookings b JOIN booking_slots s ON s.booking_id = b.id
      WHERE b.customer_id = ? AND b.payment_status = 'PAID' AND b.booking_date >= DATE_SUB(DATE_FORMAT(?, '%Y-%m-01'), INTERVAL 11 MONTH)
      GROUP BY month`,
    [userId, now.date],
  );
  const byMonth = new Map(monthly.map((m) => [m.month, m]));
  const months = [];
  const [y, m] = now.date.split('-').map(Number);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const key = d.toISOString().slice(0, 7);
    months.push({ month: key, bookings: Number(byMonth.get(key)?.bookings ?? 0), hours: Number(byMonth.get(key)?.hours ?? 0) });
  }
  return {
    bookings: Number(sum.bookings), played: Number(sum.played), spent: Number(sum.spent), hours: Number(hours.hours),
    upcoming: Number(upcoming.n), favoriteVenue: top[0] ? { id: top[0].id, name: top[0].name, bookings: Number(top[0].n) } : null, months,
  };
}

async function favorites(userId) {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.court_type, c.status, v.id AS venue_id, v.name AS venue_name, v.is_active
       FROM favorite_courts f JOIN courts c ON c.id = f.court_id JOIN venues v ON v.id = c.venue_id
      WHERE f.user_id = ? ORDER BY f.created_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ courtId: r.id, courtName: r.name, courtType: r.court_type, status: r.status, venueId: r.venue_id, venueName: r.venue_name, available: r.status === 'ACTIVE' && Boolean(r.is_active) }));
}

async function profile(user) {
  const me = await userService.findById(user.id);
  const isCustomer = me.role === 'CUSTOMER';
  return {
    user: me,
    stats: isCustomer ? await stats(me.id) : null,
    favorites: isCustomer ? await favorites(me.id) : [],
    pendingReviews: isCustomer ? await require('./review.service').pendingFor(me) : [],
  };
}

async function updateProfile(user, { fullName, phone }) {
  const name = fullName === undefined ? undefined : String(fullName).trim();
  if (name !== undefined && (name.length < 2 || name.length > 100)) throw new HttpError(400, 'VALIDATION_ERROR', 'Họ tên từ 2 đến 100 ký tự');
  if (phone !== undefined && !isPhone(phone)) throw new HttpError(400, 'VALIDATION_ERROR', 'Số điện thoại gồm 10 số, bắt đầu bằng 0');
  if (name === undefined && phone === undefined) throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa có thông tin nào để lưu');
  try {
    await pool.query('UPDATE users SET full_name = COALESCE(?, full_name), phone = COALESCE(?, phone) WHERE id = ? AND deleted_at IS NULL', [name ?? null, phone ?? null, user.id]);
  } catch (err) {
    userService.rethrowDuplicate(err);
  }
  return userService.findById(user.id);
}

// Ngôn ngữ của website và thư gửi khách
async function setLocale(user, locale) {
  if (!['vi', 'en'].includes(locale)) throw new HttpError(400, 'VALIDATION_ERROR', 'Ngôn ngữ phải là vi hoặc en');
  await pool.query('UPDATE users SET locale = ? WHERE id = ?', [locale, user.id]);
  return userService.findById(user.id);
}

// Bật, tắt thư nhắc lịch trước giờ chơi
async function setReminder(user, enabled) {
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'enabled phải là true hoặc false');
  await pool.query('UPDATE users SET booking_reminder = ? WHERE id = ?', [enabled, user.id]);
  return userService.findById(user.id);
}

async function setAvatar(user, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa có file ảnh');
  const ext = require('./site.service').detectImageType(buffer);
  if (!ext) throw new HttpError(415, 'UNSUPPORTED_IMAGE', 'Chỉ nhận ảnh JPG, PNG hoặc WebP');
  await fs.promises.mkdir(AVATAR_DIR, { recursive: true });
  const url = `${AVATAR_PREFIX}${crypto.randomBytes(12).toString('hex')}.${ext}`;
  await fs.promises.writeFile(path.join(AVATAR_DIR, path.basename(url)), buffer);
  const old = await userService.findById(user.id);
  await pool.query('UPDATE users SET avatar_url = ? WHERE id = ? AND deleted_at IS NULL', [url, user.id]);
  removeAvatarFile(old.avatarUrl);
  return userService.findById(user.id);
}

async function removeAvatar(user) {
  const old = await userService.findById(user.id);
  await pool.query('UPDATE users SET avatar_url = NULL WHERE id = ?', [user.id]);
  removeAvatarFile(old.avatarUrl);
  return userService.findById(user.id);
}

function assertCustomer(user) {
  if (user.role !== 'CUSTOMER') throw new HttpError(403, 'FORBIDDEN', 'Sân yêu thích dành cho tài khoản khách hàng');
}

async function addFavorite(user, courtId) {
  assertCustomer(user);
  const id = Number(courtId);
  const [rows] = await pool.query("SELECT id FROM courts WHERE id = ? AND status <> 'INACTIVE'", [id]);
  if (!rows[0]) throw new HttpError(404, 'COURT_NOT_FOUND', 'Không tìm thấy sân');
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM favorite_courts WHERE user_id = ?', [user.id]);
  if (n >= 20) throw new HttpError(409, 'TOO_MANY_FAVORITES', 'Chỉ lưu tối đa 20 sân yêu thích');
  await pool.query('INSERT IGNORE INTO favorite_courts (user_id, court_id) VALUES (?, ?)', [user.id, id]);
  return favorites(user.id);
}

async function removeFavorite(user, courtId) {
  assertCustomer(user);
  await pool.query('DELETE FROM favorite_courts WHERE user_id = ? AND court_id = ?', [user.id, Number(courtId)]);
  return favorites(user.id);
}

module.exports = { profile, updateProfile, setLocale, setReminder, setAvatar, removeAvatar, removeAvatarFile, favorites, addFavorite, removeFavorite, AVATAR_DIR };
