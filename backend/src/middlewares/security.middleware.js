const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { corsOrigins, rateLimit: limits } = require('../config/env');
const HttpError = require('../utils/httpError');
const { ACCESS_COOKIE, REFRESH_COOKIE } = require('../utils/cookies');

const WINDOW_15_MIN = 15 * 60 * 1000;

function limiter({ windowMs, limit, message, ...options }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message } }),
    ...options,
  });
}

// Giới hạn chung theo IP. Webhook PayOS không tính vì đã xác thực bằng chữ ký HMAC.
// Số đo cảm biến có giới hạn riêng: thiết bị cùng mạng với quầy không được làm lễ tân bị chặn.
const apiLimiter = limiter({
  windowMs: 60 * 1000,
  limit: limits.api,
  message: 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút',
  skip: (req) => req.path === '/payments/payos/webhook' || (req.method === 'POST' && req.path === '/lighting/readings'),
});

const deviceLimiter = limiter({
  windowMs: 60 * 1000,
  limit: limits.device,
  message: 'Thiết bị gửi số đo quá dày',
});

// Chống dò mật khẩu: chỉ đếm lần đăng nhập sai, theo cặp IP + tài khoản
const loginLimiter = limiter({
  windowMs: WINDOW_15_MIN,
  limit: limits.login,
  message: 'Đăng nhập sai quá nhiều lần, vui lòng thử lại sau 15 phút',
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.identifier ?? '').trim().toLowerCase()}`,
});

// Đăng ký, làm mới phiên, đổi mật khẩu
const authLimiter = limiter({
  windowMs: WINDOW_15_MIN,
  limit: limits.auth,
  message: 'Bạn thao tác quá nhiều lần, vui lòng thử lại sau 15 phút',
});

// Quên mật khẩu: không cho gửi dồn thư vào hộp thư của một người
const resetLimiter = limiter({
  windowMs: WINDOW_15_MIN,
  limit: limits.reset,
  message: 'Bạn đã yêu cầu nhiều lần, vui lòng thử lại sau 15 phút',
  keyGenerator: (req) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, 150),
});

// Cũng các yêu cầu gửi thư đó, đếm theo IP: chặn một máy đổi email liên tục để gửi thư tới hàng loạt người,
// làm cạn hạn mức gửi thư của website và làm chậm máy chủ
const mailIpLimiter = limiter({
  windowMs: WINDOW_15_MIN,
  limit: limits.resetIp,
  message: 'Bạn đã yêu cầu nhiều lần, vui lòng thử lại sau 15 phút',
});

// Gửi ảnh: mỗi file tới 5 MB, không cho một tài khoản làm đầy ổ đĩa và băng thông
const uploadLimiter = limiter({
  windowMs: WINDOW_15_MIN,
  limit: limits.upload,
  message: 'Bạn gửi ảnh quá nhiều lần, vui lòng thử lại sau 15 phút',
  keyGenerator: (req) => `user:${req.user.id}`,
});

// Đổi cảnh đèn: bấm liên tục làm đèn chớp tắt và đầy nhật ký, mỗi tài khoản tối đa 30 lần trong 10 phút
const lightingLimiter = limiter({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  message: 'Bạn đổi đèn quá nhiều lần, vui lòng thử lại sau ít phút',
  keyGenerator: (req) => `user:${req.user.id}`,
});

// Chống CSRF lớp thứ hai (lớp đầu là cookie SameSite): request ghi dữ liệu kèm cookie phiên phải đến từ nguồn được phép
function verifyOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const hasSession = req.cookies?.[ACCESS_COOKIE] || req.cookies?.[REFRESH_COOKIE];
  const origin = req.get('Origin');
  if (hasSession && origin && !corsOrigins.includes(origin)) {
    throw new HttpError(403, 'ORIGIN_NOT_ALLOWED', 'Nguồn gửi yêu cầu không được phép');
  }
  return next();
}

module.exports = { apiLimiter, deviceLimiter, loginLimiter, authLimiter, resetLimiter, mailIpLimiter, uploadLimiter, lightingLimiter, verifyOrigin };
