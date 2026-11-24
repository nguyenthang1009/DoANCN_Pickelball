const { Router } = require('express');
const auth = require('../controllers/auth.controller');
const { verifyToken } = require('../middlewares/auth.middleware');
const { loginLimiter, authLimiter, resetLimiter } = require('../middlewares/security.middleware');

const router = Router();

router.post('/register', authLimiter, auth.register);
router.post('/login', loginLimiter, auth.login);
router.post('/refresh', authLimiter, auth.refresh);
router.post('/logout', auth.logout);
router.post('/forgot-password', authLimiter, resetLimiter, auth.forgotPassword);
router.post('/reset-password', authLimiter, auth.resetPassword);
// Hai route này không qua can() để tài khoản còn cờ đổi mật khẩu vẫn dùng được
router.get('/me', verifyToken, auth.me);
router.get('/socket-ticket', verifyToken, auth.socketTicket);
router.post('/change-password', authLimiter, verifyToken, auth.changePassword);

module.exports = router;
