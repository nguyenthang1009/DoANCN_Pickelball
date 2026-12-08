const { Router } = require('express');
const requests = require('../services/serviceRequest.service');
const { verifyToken, can } = require('../middlewares/auth.middleware');
const { onDuty } = require('../middlewares/duty.middleware');

// Đơn gọi món khi đang chơi: khách hủy khi chưa giao; lễ tân đang trong ca giao và thu tiền, hoặc từ chối
const router = Router();
const send = (fn) => async (req, res) => res.json(await fn(req));
router.use(verifyToken);
router.post('/:id/cancel', can('service.order_online'), send(async (req) => ({ request: await requests.cancel(req.user, req.params.id) })));
router.post('/:id/deliver', can('pos.sell'), onDuty, send(async (req) => ({ request: await requests.deliver(req.user, req.params.id, req.body || {}) })));
router.post('/:id/reject', can('pos.sell'), onDuty, send(async (req) => ({ request: await requests.reject(req.user, req.params.id, req.body || {}) })));

module.exports = router;
