const { Router } = require('express');
const legal = require('../services/legal.service');
const packs = require('../services/legalPack.service');
const overview = require('../services/legalOverview.service');
const { verifyToken, can } = require('../middlewares/auth.middleware');

const send = (fn) => async (req, res) => res.json(await fn(req));
const router = Router();
router.use(verifyToken);

// Chủ doanh nghiệp, quản lý: xem quy định đang áp dụng, thay đổi sắp tới và tác động
router.get('/overview', can('legal.manage', 'payroll.manage', 'payroll.approve'), send((req) => overview.overview(req.user)));
router.get('/notice', can('legal.manage', 'payroll.manage', 'payroll.approve'), send((req) => overview.notice(req.user)));
router.post('/packs/:code/ack', can('legal.manage', 'payroll.manage', 'payroll.approve'), send((req) => overview.ack(req.params.code, req.user)));
router.put('/choices/:key', can('legal.manage'), send(async (req) => ({ choices: await packs.choose(req.params.key, req.body?.option, req.user) })));

// Chế độ nâng cao: nhận gói riêng, chỉnh tay có lý do, về số chuẩn
router.post('/packs', can('legal.manage'), send((req) => packs.apply(req.body, { source: 'UPLOAD', actor: req.user, dryRun: req.query.preview === '1' })));
router.post('/overrides', can('legal.manage'), send((req) => legal.setOverride(req.body || {}, req.user)));
router.post('/overrides/:code/reset', can('legal.manage'), send((req) => legal.resetOverride(req.params.code, req.user)));

module.exports = router;
