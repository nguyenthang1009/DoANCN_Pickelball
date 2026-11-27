const { isProduction } = require('../config/env');
const authService = require('../services/auth.service');
const sessionService = require('../services/session.service');
const userService = require('../services/user.service');
const HttpError = require('../utils/httpError');
const { signTicket } = require('../realtime');
const { REFRESH_COOKIE, setSessionCookies, clearSessionCookies } = require('../utils/cookies');

// Mở phiên: token nằm trong cookie httpOnly. Ngoài production vẫn trả thêm trong JSON cho Postman và script kiểm thử.
async function startSession(res, { token, user }, status = 200) {
  setSessionCookies(res, token, await sessionService.create(user.id));
  res.status(status).json(isProduction ? { user } : { token, user });
}

// Đăng ký xong chưa có phiên: trả thông tin để giao diện hiện ô nhập mã OTP
async function register(req, res) {
  const result = await authService.register(req.body || {});
  if (result.verification) { res.status(201).json({ verification: result.verification }); return; }
  await startSession(res, result, 201);
}

async function verifyEmail(req, res) {
  await startSession(res, await authService.verifyEmail(req.body || {}));
}

async function resendCode(req, res) {
  res.json(await require('../services/emailVerify.service').resend(req.body?.email));
}

async function login(req, res) {
  await startSession(res, await authService.login({ ...(req.body || {}), ip: req.ip }));
}

// Đổi refresh token cũ lấy cặp token mới; tài khoản bị khóa không làm mới được phiên
async function refresh(req, res) {
  try {
    const { userId, refreshToken } = await sessionService.rotate(req.cookies?.[REFRESH_COOKIE]);
    const user = await userService.findById(userId);
    if (!user || !user.isActive) throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại');
    setSessionCookies(res, authService.signToken(user), refreshToken);
    res.json({ user });
  } catch (err) {
    clearSessionCookies(res);
    throw err;
  }
}

async function logout(req, res) {
  await sessionService.revoke(req.cookies?.[REFRESH_COOKIE]);
  clearSessionCookies(res);
  res.json({ loggedOut: true });
}

async function me(req, res) {
  res.json({ user: req.user });
}

async function changePassword(req, res) {
  await startSession(res, await authService.changePassword(req.user.id, req.body || {}));
}

// Vé ngắn hạn để mở kênh cập nhật trực tiếp
async function socketTicket(req, res) {
  res.json({ ticket: signTicket(req.user.id) });
}

async function forgotPassword(req, res) {
  res.json(await authService.requestReset(req.body?.email));
}

async function resetPassword(req, res) {
  const done = await authService.resetWithToken(req.body || {});
  clearSessionCookies(res);
  res.json(done);
}

module.exports = { socketTicket, forgotPassword, resetPassword, register, verifyEmail, resendCode, login, refresh, logout, me, changePassword };
