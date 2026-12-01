const { Router } = require('express');
const auth = require('../controllers/auth.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { loginLimiter, authLimiter, resetLimiter, mailIpLimiter } = require('../middlewares/security.middleware');

const router = Router();

router.post('/register', authLimiter, auth.register);
// Mã OTP xác thực email: giới hạn theo IP; xin gửi lại giới hạn thêm theo IP và theo email (không dội thư vào một hộp thư)
router.post('/verify-email', authLimiter, auth.verifyEmail);
router.post('/resend-code', authLimiter, mailIpLimiter, resetLimiter, auth.resendCode);
router.post('/login', loginLimiter, auth.login);
router.post('/refresh', authLimiter, auth.refresh);
router.post('/logout', auth.logout);
router.post('/forgot-password', authLimiter, mailIpLimiter, resetLimiter, auth.forgotPassword);
router.post('/reset-password', authLimiter, auth.resetPassword);
// Hai route này không qua can() để tài khoản còn cờ đổi mật khẩu vẫn dùng được
router.get('/me', verifyToken, auth.me);
router.get('/socket-ticket', verifyToken, auth.socketTicket);
router.post('/change-password', authLimiter, verifyToken, auth.changePassword);

module.exports = router;
