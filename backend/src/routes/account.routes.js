const express = require('express');
const account = require('../services/account.service');
const { verifyToken, can } = require('../middlewares/auth.middleware');
const { uploadLimiter } = require('../middlewares/security.middleware');

// Trang cá nhân của người đang đăng nhập: thông tin, ảnh đại diện, thống kê, sân yêu thích
const router = express.Router();
const send = (fn) => async (req, res) => res.json(await fn(req));
const imageBody = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' });

router.use(verifyToken);
router.get('/profile', can(), send((req) => account.profile(req.user)));
router.patch('/profile', can(), send(async (req) => ({ user: await account.updateProfile(req.user, req.body || {}) })));
router.put('/locale', can(), send(async (req) => ({ user: await account.setLocale(req.user, req.body?.locale) })));
router.put('/reminder', can(), send(async (req) => ({ user: await account.setReminder(req.user, req.body?.enabled) })));
router.put('/avatar', can(), uploadLimiter, imageBody, send(async (req) => ({ user: await account.setAvatar(req.user, req.body) })));
router.delete('/avatar', can(), send(async (req) => ({ user: await account.removeAvatar(req.user) })));
router.get('/favorites', can(), send(async (req) => ({ favorites: await account.favorites(req.user.id) })));
router.put('/favorites/:courtId', can(), send(async (req) => ({ favorites: await account.addFavorite(req.user, req.params.courtId) })));
router.delete('/favorites/:courtId', can(), send(async (req) => ({ favorites: await account.removeFavorite(req.user, req.params.courtId) })));

module.exports = router;
