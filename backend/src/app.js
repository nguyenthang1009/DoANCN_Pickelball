const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('path');
const { corsOrigins, trustProxy, web } = require('./config/env');
const routes = require('./routes');
const { UPLOAD_DIR } = require('./services/site.service');
const { apiLimiter, verifyOrigin } = require('./middlewares/security.middleware');
const { notFound, errorHandler } = require('./middlewares/error.middleware');

const app = express();

if (trustProxy) app.set('trust proxy', trustProxy);
// Trang web chỉ chạy script của chính mình; ảnh xem trước dùng blob; chỉ nối tới chính website (kể cả kênh trực tiếp) và phông chữ Google.
// Kênh trực tiếp ghi rõ địa chỉ: để ws: hay wss: chung chung thì mã độc gửi được dữ liệu ra máy chủ khác
const sockets = corsOrigins.map((o) => o.replace(/^http/, 'ws'));
app.use(helmet({
  contentSecurityPolicy: { directives: {
    'img-src': ["'self'", 'data:', 'blob:'], 'connect-src': ["'self'", ...sockets], 'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], 'font-src': ["'self'", 'https://fonts.gstatic.com'],
    'media-src': ["'self'", 'blob:'], 'frame-ancestors': ["'none'"],
  } },
  frameguard: { action: 'deny' }, // không cho trang khác nhúng website để lừa bấm nút
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
// Camera chỉ cho quét mã trên chính website, các thiết bị khác tắt hẳn
app.use((req, res, next) => { res.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()'); next(); });
app.use(cors({ origin: corsOrigins, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '100kb' }));
app.use('/uploads/site', express.static(UPLOAD_DIR, { maxAge: '7d', index: false, setHeaders: (res) => res.set('Cross-Origin-Resource-Policy', 'cross-origin') }));
app.use('/uploads/services', express.static(require('./services/serviceItem.service').IMAGE_DIR, { maxAge: '7d', index: false, setHeaders: (res) => res.set('Cross-Origin-Resource-Policy', 'cross-origin') }));
app.use('/uploads/avatars', express.static(require('./services/account.service').AVATAR_DIR, { maxAge: '7d', index: false, setHeaders: (res) => res.set('Cross-Origin-Resource-Policy', 'cross-origin') }));
app.use('/api', apiLimiter, verifyOrigin, routes);
// Production không cần Nginx: phục vụ bản build frontend, đường dẫn trang trả về index.html
if (web.dist) {
  const dist = path.resolve(web.dist);
  app.disable('x-powered-by');
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false, fallthrough: false }));
  app.use(express.static(dist, { index: false }));
  app.get(/^\/(?!api\/|uploads\/|socket\.io\/).*/, (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(dist, 'index.html')); });
}
app.use(notFound);
app.use(errorHandler);

module.exports = app;
