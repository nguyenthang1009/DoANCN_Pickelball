require('dotenv').config({ quiet: true });
const crypto = require('crypto');

// Khóa ký phiên đăng nhập: ai biết khóa này là tự tạo được phiên Admin. Repo công khai nên chặn chuỗi mẫu và chuỗi ngắn.
const JWT_SAMPLE = 'doi-chuoi-nay-thanh-chuoi-ngau-nhien-dai';
const GENERATE_HINT = 'Tạo khóa bằng lệnh: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))" rồi dán vào backend/.env';
if (!process.env.JWT_SECRET) {
  throw new Error(`Thiếu JWT_SECRET trong backend/.env. ${GENERATE_HINT}`);
}
if (process.env.JWT_SECRET === JWT_SAMPLE || process.env.JWT_SECRET.length < 32) {
  throw new Error(`JWT_SECRET phải là chuỗi ngẫu nhiên từ 32 ký tự, không dùng chuỗi mẫu. ${GENERATE_HINT}`);
}

const isProduction = process.env.NODE_ENV === 'production';
const listOf = (value) => value.split(',').map((s) => s.trim()).filter(Boolean);

const config = {
  isProduction,
  port: Number(process.env.PORT) || 3000,
  // Đứng sau Nginx, Caddy cùng máy thì đặt 127.0.0.1: người ngoài không vào thẳng cổng này để giả địa chỉ IP
  host: process.env.HOST || undefined,
  // Chỉ các địa chỉ frontend này được gọi API kèm cookie đăng nhập
  corsOrigins: listOf(process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173'),
  // Số proxy đứng trước server (Nginx = 1), để lấy đúng IP thật khi giới hạn tần suất
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'pickleball_booking',
  },
  jwt: { secret: process.env.JWT_SECRET },
  session: {
    accessMinutes: Number(process.env.ACCESS_TOKEN_MINUTES) || 15,
    refreshDays: Number(process.env.REFRESH_TOKEN_DAYS) || 7,
    // Cookie Secure chỉ gửi qua HTTPS, bật khi triển khai thật
    cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction,
  },
  rateLimit: {
    api: Number(process.env.API_RATE_LIMIT) || 600, // mỗi phút, theo IP
    login: Number(process.env.LOGIN_RATE_LIMIT) || 10, // lần sai trong 15 phút, theo IP + tài khoản
    auth: Number(process.env.AUTH_RATE_LIMIT) || 60, // trong 15 phút, theo IP
    reset: Number(process.env.RESET_RATE_LIMIT) || 3, // yêu cầu quên mật khẩu, gửi lại mã OTP trong 15 phút, theo email
    resetIp: Number(process.env.RESET_IP_RATE_LIMIT) || 20, // các yêu cầu gửi thư đó trong 15 phút, theo IP (dù đổi email)
    resetMailPerMinute: Number(process.env.RESET_MAIL_PER_MINUTE) || 20, // thư đặt lại mật khẩu mỗi phút, cả hệ thống
    upload: Number(process.env.UPLOAD_RATE_LIMIT) || 20, // ảnh mỗi 15 phút, theo tài khoản
    device: Number(process.env.DEVICE_RATE_LIMIT) || 600, // số đo cảm biến mỗi phút, theo IP
  },
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS) || 10,
  // BR13: khóa ký mã QR check-in; mặc định suy ra từ JWT_SECRET nếu không đặt riêng
  qrSecret: process.env.QR_SECRET || `${process.env.JWT_SECRET}:qr`,
  // Thư gửi khách: đủ SMTP_HOST thì gửi thật, trống thì ghi ra thư mục outbox để xem khi phát triển
  mail: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || 'Pickleball Booking <no-reply@pickleball.local>',
    requireTls: process.env.SMTP_REQUIRE_TLS ? process.env.SMTP_REQUIRE_TLS === 'true' : isProduction, // không gửi mật khẩu SMTP qua đường không mã hóa
  },
  // Địa chỉ website trong thư: lấy từ cấu hình, không lấy từ header Host để không bị chèn đường dẫn giả
  appUrl: (process.env.APP_URL || listOf(process.env.CORS_ORIGINS || 'http://localhost:5173')[0]).replace(/\/+$/, ''),
  // Chạy production không cần Nginx: phục vụ luôn bản build frontend và HTTPS
  web: {
    dist: process.env.FRONTEND_DIST || '',
    certFile: process.env.TLS_CERT_FILE || '',
    keyFile: process.env.TLS_KEY_FILE || '',
    redirectPort: Number(process.env.HTTP_REDIRECT_PORT) || 0,
  },
  jobIntervalSeconds: Number(process.env.JOB_INTERVAL_SECONDS) || 30,
  // Cổng PayOS: đủ 3 khóa thì gọi API thật, thiếu thì chạy chế độ mock (giả lập webhook ký đúng chuẩn)
  payos: {
    clientId: process.env.PAYOS_CLIENT_ID || '',
    apiKey: process.env.PAYOS_API_KEY || '',
    // Chế độ mock không có khóa thật: sinh khóa ngẫu nhiên mỗi lần chạy để không ai giả được webhook từ bên ngoài
    checksumKey: process.env.PAYOS_CHECKSUM_KEY || crypto.randomBytes(32).toString('hex'),
    baseUrl: process.env.PAYOS_BASE_URL || 'https://api-merchant.payos.vn',
    returnUrl: process.env.PAYOS_RETURN_URL || 'http://localhost:5173',
    get mode() { return this.clientId && this.apiKey && process.env.PAYOS_CHECKSUM_KEY ? 'payos' : 'mock'; },
  },
};

// Chế độ mock cho mọi tài khoản bấm "đã thanh toán" mà không trả tiền: production mặc định không cho chạy.
// Website trình diễn muốn giữ giả lập thì phải bật DEMO_PAYMENTS=true một cách có chủ ý.
config.demoPayments = process.env.DEMO_PAYMENTS === 'true';
if (isProduction && config.payos.mode === 'mock' && !config.demoPayments) {
  throw new Error('NODE_ENV=production cần đủ PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY. Website chỉ để trình diễn thì đặt DEMO_PAYMENTS=true: khi đó khách bấm nút là đơn thành đã thanh toán, không thu tiền thật');
}
// Mật khẩu mẫu 12345678 của tài khoản nhân sự nằm công khai trong README
config.allowDefaultPasswords = process.env.ALLOW_DEFAULT_PASSWORDS === 'true';
if (isProduction && Boolean(config.web.certFile) !== Boolean(config.web.keyFile)) throw new Error('Cần đủ cả TLS_CERT_FILE và TLS_KEY_FILE');
// Chỉ cho bài kiểm thử tự động: đăng ký không cần mã OTP, nhận mọi đuôi email. Production không bao giờ được bật.
config.skipEmailVerify = process.env.SKIP_EMAIL_VERIFY === 'true';
if (isProduction && config.skipEmailVerify) throw new Error('SKIP_EMAIL_VERIFY chỉ dùng khi chạy kiểm thử, không bật ở production');

module.exports = config;
