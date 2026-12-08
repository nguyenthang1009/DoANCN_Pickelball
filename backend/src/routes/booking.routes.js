const { Router, raw } = require('express');
const bookings = require('../controllers/booking.controller');
const payments = require('../controllers/payment.controller');
const { verifyToken, can } = require('../middlewares/auth.middleware');
const { onDuty } = require('../middlewares/duty.middleware');
const { uploadLimiter } = require('../middlewares/security.middleware');
const refunds = require('../services/refund.service');

const router = Router();
router.use(verifyToken);

// Khách đặt online; Lễ tân/Quản lý/Admin đặt tại quầy cho khách vãng lai (quyền từng loại và phạm vi cơ sở kiểm tra trong service)
router.post('/', can(), bookings.create);
router.get('/my', can('booking.view_own'), bookings.mine);
// Buổi đang chơi, buổi sắp tới: nút gọi món luôn có trên các trang của khách khi đang chơi
router.get('/my/playing', can('service.order_online'), async (req, res) => res.json(await require('../services/serviceRequest.service').current(req.user)));
router.get('/refunds', can('booking.refund'), bookings.refunds);
router.get('/refunds/history', can('booking.refund'), bookings.refundHistory);
router.get('/:code', can(), bookings.get);
// Xem trước số tiền hoàn trước khi hủy (chính sách hủy theo mốc thời gian)
router.get('/:code/cancel-quote', can(), async (req, res) => res.json(await require('../services/booking.service').cancelQuote(req.params.code, req.user)));
router.post('/:code/cancel', can(), bookings.cancel);
router.post('/:code/refund', can('booking.refund'), bookings.refund);
// Khách chọn cách nhận tiền hoàn và gửi ảnh mã QR; quản lý xem ảnh, yêu cầu gửi lại
const qrBody = raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' });
router.put('/:code/refund-info', can('booking.cancel_own'), async (req, res) => res.json({ refund: await refunds.submit(req.params.code, req.user, req.body || {}) }));
router.put('/:code/refund-qr', can('booking.cancel_own'), uploadLimiter, qrBody, async (req, res) => res.json({ refund: await refunds.setQr(req.params.code, req.user, req.body) }));
router.get('/:code/refund-qr', can('booking.cancel_own', 'booking.refund'), async (req, res) => {
  const file = await refunds.qrFile(req.params.code, req.user);
  // Ảnh của người lạ: trình duyệt chỉ được vẽ ảnh, không chạy gì khác
  res.set({ 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.sendFile(file);
});
router.post('/:code/refund-fix', can('booking.refund'), async (req, res) => res.json({ refund: await refunds.requestFix(req.params.code, req.user, req.body?.reason) }));
// BR17: đổi khách sang sân khác cùng cơ sở trước khi khóa sân
router.post('/:code/move', can('booking.move'), bookings.move);
// Tuần 8: link VietQR cho đơn đang giữ chỗ; lễ tân xác nhận nhận sân
router.post('/:code/payment-link', can(), onDuty, payments.createLink);
router.post('/:code/check-in', can('checkin.perform'), onDuty, payments.checkIn);
// Khách đang chơi gọi nước, thuê vợt từ điện thoại
const requests = require('../services/serviceRequest.service');
router.get('/:code/menu', can('service.order_online'), async (req, res) => res.json(await requests.menu(req.user, req.params.code)));
router.get('/:code/requests', can('service.order_online'), async (req, res) => res.json({ requests: await requests.listForBooking(req.user, req.params.code) }));
router.post('/:code/requests', can('service.order_online'), async (req, res) => res.status(201).json({ request: await requests.create(req.user, req.params.code, req.body || {}) }));

module.exports = router;
