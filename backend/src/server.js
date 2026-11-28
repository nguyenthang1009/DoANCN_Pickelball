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
const refundService = require('./services/refund.service');
const bcrypt = require('bcryptjs');
const { applySchemaPatches } = require('./config/schemaPatches');
const { port, host, db, jobIntervalSeconds, isProduction, payos, web, appUrl, allowDefaultPasswords } = require('./config/env');

// Lỗi sót ở một chỗ không được kéo sập cả website; ghi lại để sửa
process.on('unhandledRejection', (err) => console.error('Lỗi chưa xử lý:', err));

// Tài khoản nhân sự còn mật khẩu mẫu là ai đọc README cũng đăng nhập được
async function assertNoDefaultPasswords() {
  const [rows] = await pool.query("SELECT email, password_hash FROM users WHERE role <> 'CUSTOMER' AND is_active = TRUE");
  const weak = [];
  for (const r of rows) if (await bcrypt.compare('12345678', r.password_hash)) weak.push(r.email);
  if (!weak.length) return;
  if (!allowDefaultPasswords) throw new Error(`Tài khoản nhân sự còn mật khẩu mẫu: ${weak.join(', ')}. Đổi mật khẩu hoặc khóa trước khi chạy production (chỉ để thử thì đặt ALLOW_DEFAULT_PASSWORDS=true)`);
  console.warn(`CẢNH BÁO: còn mật khẩu mẫu ở ${weak.join(', ')}. Không mở website ra Internet.`);
}

async function start() {
  await pool.query('SELECT 1'); // dừng sớm nếu không kết nối được MySQL
  await applySchemaPatches(); // CSDL tạo từ bản cũ: thêm cột mới còn thiếu
  if (isProduction) await assertNoDefaultPasswords();
  await legalPackService.syncQuietly(); // gói quy định pháp luật đi kèm bản cập nhật tự áp dụng
  const tls = web.certFile ? { cert: fs.readFileSync(web.certFile), key: fs.readFileSync(web.keyFile), minVersion: 'TLSv1.2' } : null;
  const server = tls ? https.createServer(tls, app) : http.createServer(app);
  realtime.init(server); // Socket.io: đổi màu ô ngay trên mọi màn hình

  // Job nền: hết hạn giữ chỗ 10 phút (BR08) và đánh dấu không đến (BR12)
  // và tự kết thúc ca trực đã hết giờ mà nhân viên quên ra ca
  const tick = () => Promise.all([bookingService.runHousekeeping(), sessionService.purgeExpired(), require('./services/shift.service').autoClockOut(), legalPackService.syncQuietly(), mailService.flush(), refundService.purgeOld(), require('./services/reminder.service').queueReminders()]).catch((err) => console.error('Housekeeping lỗi:', err.message));
  setInterval(tick, jobIntervalSeconds * 1000).unref();
  tick();

  // Vòng điều khiển đèn: trạng thái đặt sân đổi theo giờ nên phải đánh giá lại định kỳ
  const lightingSeconds = await configService.getNumber('LIGHTING_INTERVAL_SECONDS', 10);
  const lightingTick = () => lightingService.tick().catch((err) => console.error('Điều khiển đèn lỗi:', err.message));
  setInterval(lightingTick, lightingSeconds * 1000).unref();
  lightingTick();

  server.listen(port, host, () => {
    console.log(`API đang chạy tại ${tls ? 'https' : 'http'}://localhost:${port}/api (CSDL ${db.database})`);
    console.log(mailService.mode === 'SMTP' ? 'Thư gửi khách: qua SMTP' : isProduction ? 'Thư gửi khách: tắt' : mailService.sandbox ? `Thư gửi khách: CSDL thử nghiệm nên không gửi thư thật, ghi vào ${mailService.OUTBOX_DIR}` : `Thư gửi khách: chưa cấu hình SMTP, ghi vào ${mailService.OUTBOX_DIR}`);
    if (isProduction && mailService.mode !== 'SMTP') console.warn('CẢNH BÁO: chưa cấu hình SMTP, khách không nhận được vé và không tự đặt lại mật khẩu được.');
    if (isProduction && payos.mode === 'mock') console.warn('CẢNH BÁO: DEMO_PAYMENTS đang bật, đơn thành đã thanh toán mà không thu tiền thật. Không dùng cho kinh doanh.');
  });
  // Truy cập bằng http thì chuyển sang https
  if (tls && web.redirectPort) {
    http.createServer((req, res) => {
      // Đích lấy từ APP_URL, không tin header Host: không dùng website làm bàn đạp chuyển người dùng sang trang khác
      res.writeHead(308, { Location: appUrl + (/^\/(?!\/)/.test(req.url) ? req.url : '/') });
      res.end();
    }).listen(web.redirectPort);
  }
}

start().catch((err) => {
  console.error('Không khởi động được server:', err.message);
  process.exit(1);
});
