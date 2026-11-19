const { Router } = require('express');
const reviews = require('../services/review.service');
const { verifyToken, can } = require('../middlewares/auth.middleware');

const router = Router();
const send = (fn) => async (req, res) => res.json(await fn(req));

// Công khai: đánh giá tích cực cho trang chủ, tổng hợp đánh giá của một cơ sở
router.get('/highlights', send(() => reviews.highlights()));
router.get('/venues/:venueId', send((req) => reviews.venueSummary(Number(req.params.venueId))));

// Khách: đánh giá hoặc bỏ qua sau buổi chơi
router.get('/pending', verifyToken, can('review.write'), send(async (req) => ({ pending: await reviews.pendingFor(req.user, { includeSkipped: req.query.all === '1' }) })));
router.get('/mine', verifyToken, can('review.write'), send(async (req) => ({ reviews: await reviews.mine(req.user) })));
router.post('/', verifyToken, can('review.write'), async (req, res) => res.status(201).json({ review: await reviews.create(req.user, req.body || {}) }));
router.post('/skip/:code', verifyToken, can('review.write'), send((req) => reviews.skip(req.user, req.params.code)));

// Quản lý cơ sở: xem, trả lời, tạm ẩn. Admin: ẩn hẳn, khôi phục, khóa quyền đánh giá
router.get('/manage', verifyToken, can('review.manage'), send((req) => reviews.manageList(req.user, req.query)));
router.patch('/:id/reply', verifyToken, can('review.manage'), send(async (req) => ({ review: await reviews.reply(req.user, req.params.id, req.body || {}) })));
router.post('/:id/hide', verifyToken, can('review.manage'), send(async (req) => ({ review: await reviews.hide(req.user, req.params.id, req.body || {}) })));
router.post('/:id/restore', verifyToken, can('review.manage'), send(async (req) => ({ review: await reviews.restore(req.user, req.params.id) })));
router.patch('/users/:userId/right', verifyToken, can('review.moderate'), send((req) => reviews.setReviewRight(req.user, req.params.userId, req.body || {})));

module.exports = router;
