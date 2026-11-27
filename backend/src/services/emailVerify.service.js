const crypto = require('crypto');
const pool = require('../config/db');
const { jwt: jwtConfig, skipEmailVerify } = require('../config/env');
const HttpError = require('../utils/httpError');
const mailService = require('./mail.service');

// Xác thực email khách bằng mã 6 số gửi qua thư: bảo đảm email đăng ký là hộp thư thật của người đăng ký.
// - Mã chỉ lưu dạng băm HMAC, so sánh thời gian cố định; sống 10 phút; sai 5 lần thì mã hủy, phải xin mã mới.
// - Gửi lại sau 60 giây, tối đa 5 mã mỗi giờ cho một tài khoản: không dùng website để dội thư vào hộp thư người khác.
// - Xin gửi lại trả lời giống nhau dù email có tài khoản hay không, đã xác thực hay chưa: không dò được email nào đã đăng ký.
const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 60;
const MAX_PER_HOUR = 5;

const hashCode = (userId, code) => crypto.createHmac('sha256', jwtConfig.secret).update(`otp:${userId}:${code}`).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Tạo và gửi mã mới nếu đã qua thời gian chờ; trả về số giây phải chờ trước lần gửi kế tiếp
async function issue(user) {
  const [[row]] = await pool.query(
    `SELECT TIMESTAMPDIFF(SECOND, sent_at, NOW()) AS since, send_count, TIMESTAMPDIFF(SECOND, window_started_at, NOW()) AS window_age
       FROM email_verifications WHERE user_id = ?`,
    [user.id],
  );
  if (row && row.since < RESEND_SECONDS) return RESEND_SECONDS - row.since;
  const freshWindow = !row || row.window_age >= 3600;
  if (!freshWindow && row.send_count >= MAX_PER_HOUR) return Math.max(RESEND_SECONDS, 3600 - row.window_age);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await pool.query(
    `INSERT INTO email_verifications (user_id, code_hash, expires_at, attempts, sent_at, send_count, window_started_at)
     VALUES (?, ?, NOW() + INTERVAL ? MINUTE, 0, NOW(), 1, NOW())
     ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at), attempts = 0, sent_at = NOW(),
       send_count = IF(?, 1, send_count + 1), window_started_at = IF(?, NOW(), window_started_at)`,
    [user.id, hashCode(user.id, code), CODE_MINUTES, freshWindow, freshWindow],
  );
  await mailService.sendVerifyCode(user, code, CODE_MINUTES);
  return RESEND_SECONDS;
}

// Tài khoản khách chưa xác thực theo email, trùng đúng từng ký tự như khi đăng nhập
async function findPending(email) {
  if (typeof email !== 'string') return null;
  const key = email.trim().toLowerCase();
  const [[user]] = await pool.query("SELECT id, full_name, email, locale, is_active, email_verified_at FROM users WHERE email = ? AND role = 'CUSTOMER'", [key]);
  if (!user || user.email.toLowerCase() !== key) return null;
  return user;
}

const info = (email, resendIn = RESEND_SECONDS) => ({ email, codeMinutes: CODE_MINUTES, resendIn });

// Vừa đăng ký hoặc đăng nhập khi chưa xác thực: gửi mã (nếu đã qua thời gian chờ)
async function start(user) {
  if (!mailService.canSendSecrets) throw new HttpError(503, 'MAIL_UNAVAILABLE', 'Chưa gửi được mã xác thực. Vui lòng thử lại sau');
  return info(user.email, await issue(user));
}

// Xin gửi lại mã: trả lời giống nhau trong mọi trường hợp
async function resend(email) {
  const user = await findPending(email);
  if (user && user.is_active && !user.email_verified_at && mailService.canSendSecrets) {
    await issue(user).catch((err) => console.error('Gửi mã xác thực lỗi:', err.message));
  }
  return { sent: true, ...info(typeof email === 'string' ? email.trim().toLowerCase() : '') };
}

// Nhập mã: đúng thì đánh dấu đã xác thực, xóa mã. Hai yêu cầu đúng cùng lúc chỉ một yêu cầu được đánh dấu.
async function verify(email, code) {
  const wrong = (left) => new HttpError(400, 'OTP_INVALID', left > 0 ? `Mã chưa đúng, bạn còn ${left} lần thử` : 'Mã đã hết lượt thử. Hãy bấm gửi lại mã mới', { attemptsLeft: left });
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) throw new HttpError(400, 'OTP_INVALID', 'Mã gồm 6 chữ số');
  const user = await findPending(email);
  if (!user || !user.is_active) throw new HttpError(400, 'OTP_EXPIRED', 'Mã đã hết hạn hoặc không đúng. Hãy bấm gửi lại mã mới');
  // Đã xác thực rồi thì đăng nhập bằng mật khẩu như thường; không cho dùng mã để vào tài khoản đã xác thực
  if (user.email_verified_at) throw new HttpError(400, 'OTP_EXPIRED', 'Mã đã hết hạn hoặc không đúng. Hãy bấm gửi lại mã mới');
  const [[row]] = await pool.query('SELECT code_hash, attempts, expires_at > NOW() AS live FROM email_verifications WHERE user_id = ?', [user.id]);
  if (!row || !row.live || row.attempts >= MAX_ATTEMPTS) throw new HttpError(400, 'OTP_EXPIRED', 'Mã đã hết hạn. Hãy bấm gửi lại mã mới');
  if (!sameHash(row.code_hash, hashCode(user.id, code.trim()))) {
    await pool.query('UPDATE email_verifications SET attempts = attempts + 1 WHERE user_id = ?', [user.id]);
    throw wrong(MAX_ATTEMPTS - row.attempts - 1);
  }
  await pool.query('UPDATE users SET email_verified_at = NOW() WHERE id = ? AND email_verified_at IS NULL', [user.id]);
  await pool.query('DELETE FROM email_verifications WHERE user_id = ?', [user.id]);
  return user.id;
}

// Chỉ nhận Gmail: thư xác thực tới được, khó tạo hàng loạt hộp thư ảo. Gmail bỏ qua dấu chấm và phần sau dấu +,
// nên a.b@gmail.com và ab@gmail.com là một hộp thư: không cho một người lập nhiều tài khoản để hưởng ưu đãi đổi ý nhiều lần.
const ALLOWED_DOMAIN = 'gmail.com';
function checkEmailRule(email) {
  if (skipEmailVerify) return; // chạy kiểm thử tự động, không bao giờ bật ở production
  const [local, domain] = email.trim().toLowerCase().split('@');
  if (domain !== ALLOWED_DOMAIN) throw new HttpError(400, 'EMAIL_DOMAIN', 'Chỉ nhận địa chỉ Gmail (đuôi @gmail.com)');
  if (local.includes('+')) throw new HttpError(400, 'EMAIL_DOMAIN', 'Địa chỉ Gmail không được chứa dấu +');
}
const gmailCanonical = (email) => email.trim().toLowerCase().split('@')[0].replace(/\./g, '');

async function assertNotDuplicateGmail(email) {
  if (skipEmailVerify) return;
  const [[dup]] = await pool.query(
    "SELECT id FROM users WHERE email LIKE '%@gmail.com' AND REPLACE(SUBSTRING_INDEX(email, '@', 1), '.', '') = ? LIMIT 1",
    [gmailCanonical(email)],
  );
  if (dup) throw new HttpError(409, 'DUPLICATE_ACCOUNT', 'Email đã được đăng ký');
}

module.exports = { start, resend, verify, checkEmailRule, assertNotDuplicateGmail, CODE_MINUTES, RESEND_SECONDS };
