const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { jwt: jwtConfig, session, bcryptRounds } = require('../config/env');
const HttpError = require('../utils/httpError');
const { isEmail, isPhone, assertPassword, assertRequired } = require('../utils/validators');
const { findById, rethrowDuplicate, logAudit, INTERNAL_ROLES } = require('./user.service');
const sessionService = require('./session.service');
const mailService = require('./mail.service');

const decoyHash = bcrypt.hash(crypto.randomBytes(16).toString('hex'), bcryptRounds);

function signToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, venueId: user.venueId },
    jwtConfig.secret,
    { expiresIn: `${session.accessMinutes}m` },
  );
}

// US-C01: khách tự đăng ký, luôn nhận vai trò CUSTOMER
async function register({ fullName, email, phone, password, locale }) {
  assertRequired({ fullName, email, phone, password }, ['fullName', 'email', 'phone', 'password']);
  if (!isEmail(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'Email không hợp lệ');
  if (!isPhone(phone)) throw new HttpError(400, 'VALIDATION_ERROR', 'Số điện thoại phải gồm 10 chữ số, bắt đầu bằng 0');
  assertPassword(password);

  const hash = await bcrypt.hash(password, bcryptRounds);
  try {
    const [result] = await pool.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, locale) VALUES (?, ?, ?, ?, 'CUSTOMER', ?)`,
      [fullName.trim(), email.trim().toLowerCase(), phone, hash, locale === 'en' ? 'en' : 'vi'],
    );
    const user = await findById(result.insertId);
    return { token: signToken(user), user };
  } catch (err) {
    return rethrowDuplicate(err);
  }
}

// Đăng nhập bằng email hoặc số điện thoại
async function login({ identifier, password, ip }) {
  assertRequired({ identifier, password }, ['identifier', 'password']);
  const key = String(identifier).trim().toLowerCase();
  const [rows] = await pool.query(
    'SELECT id, full_name, email, phone, role, venue_id, is_active, must_change_password, created_at, password_hash FROM users WHERE email = ? OR phone = ? LIMIT 1',
    [key, key],
  );
  // MySQL so chuỗi không phân biệt dấu và bỏ qua ký tự rỗng: "stàff@" khớp "staff@". Phải trùng đúng từng ký tự,
  // nếu không kẻ dò mật khẩu đổi cách viết email là lách được giới hạn số lần sai.
  const row = rows.find((r) => r.email.toLowerCase() === key || r.phone === key);
  // Cùng một thông báo cho sai tài khoản và sai mật khẩu để không lộ tài khoản nào tồn tại.
  // Tài khoản không có cũng tính băm như thật: thời gian trả lời không cho biết email nào đã đăng ký.
  const match = await bcrypt.compare(String(password), row ? row.password_hash : await decoyHash);
  if (!row || !match) {
    // Tài khoản nội bộ bị nhập sai: ghi lại để Admin thấy dấu hiệu dò mật khẩu
    if (row && INTERNAL_ROLES.includes(row.role)) await logAudit(pool, { actorId: null, venueId: row.venue_id, actionType: 'LOGIN_FAILED', entityType: 'USER', entityId: row.id, newValues: { ip: ip ?? null } });
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Sai tài khoản hoặc mật khẩu');
  }
  // G7, US-A03: tài khoản bị khóa không được đăng nhập
  if (!row.is_active) throw new HttpError(403, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khóa');

  const user = await findById(row.id);
  if (INTERNAL_ROLES.includes(row.role)) await logAudit(pool, { actorId: row.id, venueId: row.venue_id, actionType: 'LOGIN', entityType: 'USER', entityId: row.id, newValues: { ip: ip ?? null } });
  return { token: signToken(user), user };
}

// US-S10: đổi mật khẩu, đồng thời gỡ cờ bắt đổi mật khẩu lần đầu
async function changePassword(userId, { currentPassword, newPassword }) {
  assertRequired({ currentPassword, newPassword }, ['currentPassword', 'newPassword']);
  assertPassword(newPassword, 'newPassword');
  if (currentPassword === newPassword) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Mật khẩu mới phải khác mật khẩu hiện tại');
  }

  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!rows[0] || !(await bcrypt.compare(String(currentPassword), rows[0].password_hash))) {
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Mật khẩu hiện tại không đúng');
  }

  const hash = await bcrypt.hash(newPassword, bcryptRounds);
  await pool.query(
    'UPDATE users SET password_hash = ?, must_change_password = FALSE, password_reset_token = NULL, password_reset_expires = NULL WHERE id = ?',
    [hash, userId],
  );
  await sessionService.revokeAllForUser(userId); // đăng xuất các thiết bị khác
  const user = await findById(userId);
  if (mailService.deliverable(user.email)) mailService.sendPasswordChanged({ full_name: user.fullName, email: user.email, locale: user.locale }).catch((err) => console.error('Gửi thư lỗi:', err.message));
  return { token: signToken(user), user };
}

const RESET_MINUTES = 30;
const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

// US-C03: khách quên mật khẩu. Trả lời giống nhau dù email có tài khoản hay không, và không chờ gửi thư,
// để người ngoài không dò được email nào đã đăng ký. CSDL chỉ giữ mã băm của đường dẫn.
async function requestReset(email) {
  if (!isEmail(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'Email không hợp lệ');
  const work = async () => {
    const [[user]] = await pool.query('SELECT id, full_name, email, role, is_active, locale FROM users WHERE email = ?', [email.trim().toLowerCase()]);
    if (!user || !user.is_active || user.email.toLowerCase() !== email.trim().toLowerCase()) return; // trùng đúng từng ký tự
    if (user.role !== 'CUSTOMER') { await mailService.sendStaffReset(user); return; } // nhân sự do Admin cấp lại, có ghi nhật ký
    if (!mailService.canSendSecrets) { console.error('Chưa cấu hình SMTP nên không gửi được đường dẫn đặt lại mật khẩu'); return; } // không ghi đường dẫn ra đĩa ở production
    const token = crypto.randomBytes(32).toString('base64url');
    // Vừa gửi chưa tới một phút thì không cấp lại: người khác bấm dồn dập không làm hỏng đường dẫn khách đang dùng
    const [res] = await pool.query(
      'UPDATE users SET password_reset_token = ?, password_reset_expires = NOW() + INTERVAL ? MINUTE WHERE id = ? AND (password_reset_expires IS NULL OR password_reset_expires < NOW() + INTERVAL ? MINUTE)',
      [tokenHash(token), RESET_MINUTES, user.id, RESET_MINUTES - 1],
    );
    if (res.affectedRows) await mailService.sendReset(user, token);
  };
  work().catch((err) => console.error('Gửi thư đặt lại mật khẩu lỗi:', err.message));
  return { sent: true, message: `Nếu email này có tài khoản, đường dẫn đặt lại mật khẩu đã được gửi, dùng được trong ${RESET_MINUTES} phút.` };
}

// Đặt mật khẩu mới bằng đường dẫn trong thư: dùng một lần, hết hạn là bỏ, đăng xuất mọi thiết bị
async function resetWithToken({ token, newPassword }) {
  assertPassword(newPassword, 'newPassword');
  const invalid = () => new HttpError(400, 'RESET_LINK_INVALID', 'Đường dẫn không đúng hoặc đã hết hạn. Hãy yêu cầu gửi lại');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
  const [[user]] = await pool.query("SELECT id, full_name, email, locale FROM users WHERE password_reset_token = ? AND password_reset_expires > NOW() AND is_active = TRUE AND role = 'CUSTOMER'", [tokenHash(token)]);
  if (!user) throw invalid();
  const hash = await bcrypt.hash(newPassword, bcryptRounds);
  // Điều kiện nằm trong câu UPDATE: hai yêu cầu cùng dùng một đường dẫn thì chỉ một yêu cầu thành công
  const [res] = await pool.query('UPDATE users SET password_hash = ?, must_change_password = FALSE, password_reset_token = NULL, password_reset_expires = NULL WHERE id = ? AND password_reset_token = ? AND password_reset_expires > NOW()', [hash, user.id, tokenHash(token)]);
  if (!res.affectedRows) throw invalid();
  await sessionService.revokeAllForUser(user.id);
  mailService.sendPasswordChanged(user).catch((err) => console.error('Gửi thư lỗi:', err.message));
  return { reset: true };
}

module.exports = { register, login, changePassword, requestReset, resetWithToken, signToken };
