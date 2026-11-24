const fs = require('fs');
const http = require('http');
const https = require('https');
const app = require('./app');
const pool = require('./config/db');
const realtime = require('./realtime');
const bookingService = require('./services/booking.service');
const sessionService = require('./services/session.service');
const lightingService = require('./services/lighting.service');
const configService = require('./services/config.service');
const legalPackService = require('./services/legalPack.service');
const mailService = require('./services/mail.service');
const { port, db, jobIntervalSeconds, isProduction, payos, web } = require('./config/env');

async function start() {
  await pool.query('SELECT 1'); // dừng sớm nếu không kết nối được MySQL
  await legalPackService.syncQuietly(); // gói quy định pháp luật đi kèm bản cập nhật tự áp dụng
  const tls = web.certFile ? { cert: fs.readFileSync(web.certFile), key: fs.readFileSync(web.keyFile), minVersion: 'TLSv1.2' } : null;
  const server = tls ? https.createServer(tls, app) : http.createServer(app);
  realtime.init(server); // Socket.io: đổi màu ô ngay trên mọi màn hình

  // Job nền: hết hạn giữ chỗ 10 phút (BR08) và đánh dấu không đến (BR12)
  // và tự kết thúc ca trực đã hết giờ mà nhân viên quên ra ca
  const tick = () => Promise.all([bookingService.runHousekeeping(), sessionService.purgeExpired(), require('./services/shift.service').autoClockOut(), legalPackService.syncQuietly(), mailService.flush()]).catch((err) => console.error('Housekeeping lỗi:', err.message));
  setInterval(tick, jobIntervalSeconds * 1000).unref();
  tick();

  // Vòng điều khiển đèn: trạng thái đặt sân đổi theo giờ nên phải đánh giá lại định kỳ
  const lightingSeconds = await configService.getNumber('LIGHTING_INTERVAL_SECONDS', 10);
  const lightingTick = () => lightingService.tick().catch((err) => console.error('Điều khiển đèn lỗi:', err.message));
  setInterval(lightingTick, lightingSeconds * 1000).unref();
  lightingTick();

  server.listen(port, () => {
    console.log(`API đang chạy tại ${tls ? 'https' : 'http'}://localhost:${port}/api (CSDL ${db.database})`);
    console.log(mailService.mode === 'SMTP' ? 'Thư gửi khách: qua SMTP' : `Thư gửi khách: chưa cấu hình SMTP, ghi vào ${mailService.OUTBOX_DIR}`);
    if (isProduction && payos.mode === 'mock') console.warn('CẢNH BÁO: DEMO_PAYMENTS đang bật, đơn thành đã thanh toán mà không thu tiền thật. Không dùng cho kinh doanh.');
  });
  // Truy cập bằng http thì chuyển sang https
  if (tls && web.redirectPort) {
    http.createServer((req, res) => {
      const host = String(req.headers.host || 'localhost').replace(/:\d+$/, '').replace(/[^A-Za-z0-9.-]/g, '');
      res.writeHead(308, { Location: `https://${host}${port === 443 ? '' : `:${port}`}${req.url}` });
      res.end();
    }).listen(web.redirectPort);
  }
}

start().catch((err) => {
  console.error('Không khởi động được server:', err.message);
  process.exit(1);
});
