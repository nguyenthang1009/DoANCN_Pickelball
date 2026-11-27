// Chạy thử cấu hình triển khai thật trên máy mình: NODE_ENV=production, HTTPS, phục vụ bản build frontend.
// Tự tạo chứng chỉ tự ký cho localhost, tự bật tắt máy chủ. Cần build frontend trước và có lệnh openssl.
//   npm run build --prefix frontend
//   DB_NAME=pickleball_booking_e2e node scripts/production-test.js
require('dotenv').config({ quiet: true, path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, '..', 'frontend', 'dist');
const PORT = 8443;
const REDIRECT = 8480;
const ORIGIN = `https://localhost:${PORT}`;
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkb-tls-'));
const CERT = path.join(dir, 'cert.pem');
const KEY = path.join(dir, 'key.pem');
const conf = path.join(dir, 'san.cnf');
fs.writeFileSync(conf, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:TRUE\n');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', KEY, '-out', CERT, '-config', conf], { stdio: 'ignore' });

const ENV = {
  ...process.env, NODE_ENV: 'production', PORT: String(PORT), HTTP_REDIRECT_PORT: String(REDIRECT), TLS_CERT_FILE: CERT, TLS_KEY_FILE: KEY, FRONTEND_DIST: DIST,
  CORS_ORIGINS: ORIGIN, APP_URL: ORIGIN, PAYOS_CLIENT_ID: '', PAYOS_API_KEY: '', PAYOS_CHECKSUM_KEY: '', COOKIE_SECURE: '', SMTP_HOST: '', DEMO_PAYMENTS: '', ALLOW_DEFAULT_PASSWORDS: '', SKIP_EMAIL_VERIFY: '',
};
function start(extra = {}) {
  const child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: { ...ENV, ...extra } });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exit = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, exit, output: () => output };
}
// path gửi nguyên văn, không chuẩn hóa, để thử cả đường dẫn lắt léo
function request(p, { method = 'GET', body, headers = {}, port = PORT, plain = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = (plain ? http : https).request({ host: 'localhost', port, path: p, method, ca: plain ? undefined : fs.readFileSync(CERT), headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => { let data = null; try { data = JSON.parse(text); } catch { /* trang HTML */ } resolve({ status: res.statusCode, headers: res.headers, text, data }); });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

(async () => {
  console.log('\n--- Chặn cấu hình nguy hiểm khi khởi động');
  let s = start();
  check('Production còn thanh toán giả lập thì không chạy', (await s.exit) !== 0 && /DEMO_PAYMENTS/.test(s.output()));
  s = start({ DEMO_PAYMENTS: 'true', JWT_SECRET: 'ngan' });
  check('Khóa đăng nhập yếu thì không chạy', (await s.exit) !== 0 && /JWT_SECRET/.test(s.output()));
  s = start({ DEMO_PAYMENTS: 'true', TLS_KEY_FILE: '' });
  check('Thiếu khóa của chứng chỉ thì không chạy', (await s.exit) !== 0 && /TLS_KEY_FILE/.test(s.output()));
  s = start({ DEMO_PAYMENTS: 'true', SKIP_EMAIL_VERIFY: 'true' });
  check('Bỏ qua xác thực email (chỉ dành cho bài thử) thì không chạy', (await s.exit) !== 0 && /SKIP_EMAIL_VERIFY/.test(s.output()));

  s = start({ DEMO_PAYMENTS: 'true' });
  check('Nhân sự còn mật khẩu mẫu thì không chạy', (await s.exit) !== 0 && /mật khẩu mẫu: .*admin@pickleball\.vn/.test(s.output()), s.output());

  s = start({ DEMO_PAYMENTS: 'true', ALLOW_DEFAULT_PASSWORDS: 'true' });
  for (let i = 0; i < 60; i++) { try { await request('/api/health'); break; } catch { await sleep(250); } }
  try {
    check('Bật trình diễn có chủ ý thì chạy, có cảnh báo trong log', /CẢNH BÁO: DEMO_PAYMENTS/.test(s.output()), s.output());

    console.log('\n--- HTTPS và header bảo mật');
    const home = await request('/');
    check('Chứng chỉ được kiểm, trang chủ chạy qua HTTPS', home.status === 200 && home.text.includes('<div id="root">'));
    check('Có HSTS', /max-age=\d{7,}/.test(home.headers['strict-transport-security'] ?? ''));
    const csp = home.headers['content-security-policy'] ?? '';
    check('CSP chỉ cho chạy script của chính website', /script-src 'self'(;|$)/.test(csp) && !/script-src[^;]*unsafe/.test(csp), csp);
    check('Chỉ nối tới đúng website, không nối ra máy chủ khác', /connect-src 'self' wss:\/\/localhost:8443(;|$)/.test(csp) && !/\bwss?:(\s|;|$)/.test(csp) && !/ https:(\s|;)/.test(csp), csp);
    check('Trang khác không nhúng được website, thiết bị không cần thì tắt', /frame-ancestors 'none'/.test(csp) && home.headers['x-frame-options'] === 'DENY' && /microphone=\(\)/.test(home.headers['permissions-policy']));
    check('Chặn đoán kiểu file, không lộ công nghệ', home.headers['x-content-type-options'] === 'nosniff' && !home.headers['x-powered-by']);
    const redirect = await request('/dat-san?a=1', { port: REDIRECT, plain: true });
    check('Vào bằng http thì chuyển sang https, giữ đường dẫn', redirect.status === 308 && redirect.headers.location === `${ORIGIN}/dat-san?a=1`, redirect.headers.location);
    const evil = await request('/', { port: REDIRECT, plain: true, headers: { Host: 'evil.com' } });
    check('Header Host giả không chuyển người dùng sang trang khác', evil.headers.location === `${ORIGIN}/`, evil.headers.location);
    check('Đường dẫn //evil.com không chuyển ra ngoài', (await request('//evil.com/x', { port: REDIRECT, plain: true })).headers.location === `${ORIGIN}/`);

    console.log('\n--- Trang web và file tĩnh');
    check('Mở thẳng một trang con', (await request('/lich-dat')).text.includes('<div id="root">'));
    check('Trang chủ không bị lưu cứng trong trình duyệt', home.headers['cache-control'] === 'no-cache');
    const asset = home.text.match(/\/assets\/[^"]+\.js/)[0];
    const js = await request(asset);
    check('File có mã băm được lưu lâu dài', js.status === 200 && /immutable/.test(js.headers['cache-control']));
    check('File không tồn tại trả 404, không trả trang chủ', (await request('/assets/khong-co.js')).status === 404);
    const api = await request('/api/khong-co');
    check('API không tồn tại trả JSON 404', api.status === 404 && api.data?.error?.code === 'NOT_FOUND');
    for (const p of ['/../backend/.env', '/..%2f..%2fbackend%2f.env', '/assets/..%2f..%2f..%2fbackend%2f.env', '/uploads/site/..%2f..%2f.env', '/.env']) {
      const r = await request(p);
      check(`Không lấy được file bí mật qua ${p}`, !r.text.includes('JWT_SECRET') && !r.text.includes('DB_HOST'));
    }

    console.log('\n--- Phiên đăng nhập');
    const login = await request('/api/auth/login', { method: 'POST', body: { identifier: 'customer1@gmail.com', password: '12345678' }, headers: { Origin: ORIGIN } });
    const cookies = login.headers['set-cookie'] ?? [];
    check('Cookie chỉ đi qua HTTPS, JavaScript không đọc được, trang khác không gửi kèm', login.status === 200 && cookies.length === 2 && cookies.every((c) => /Secure/i.test(c) && /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c)), cookies.join(' | '));
    check('Token không nằm trong nội dung trả về', login.data?.user && !('token' in login.data));
    const jar = cookies.map((c) => c.split(';')[0]).join('; ');
    check('Dùng cookie gọi được API', (await request('/api/auth/me', { headers: { Cookie: jar } })).data?.user?.email === 'customer1@gmail.com');
    const attack = await request('/api/bookings', { method: 'POST', body: {}, headers: { Cookie: jar, Origin: 'https://trang-gia.vn' } });
    check('Trang giả gửi yêu cầu kèm cookie bị chặn', attack.status === 403 && attack.data.error.code === 'ORIGIN_NOT_ALLOWED');
    check('Trang giả không đọc được dữ liệu', (await request('/api/auth/me', { headers: { Origin: 'https://trang-gia.vn' } })).headers['access-control-allow-origin'] !== 'https://trang-gia.vn');

    console.log('\n--- Quên mật khẩu khi chưa có SMTP');
    const outbox = path.join(ROOT, 'outbox');
    const before = fs.existsSync(outbox) ? fs.readdirSync(outbox).length : 0;
    await request('/api/auth/forgot-password', { method: 'POST', body: { email: 'customer1@gmail.com' } });
    await sleep(800);
    check('Không ghi đường dẫn đặt lại mật khẩu ra đĩa', (fs.existsSync(outbox) ? fs.readdirSync(outbox).length : 0) === before);

    console.log('\n--- Cập nhật trực tiếp và lỗi');
    const io = await request('/socket.io/?EIO=4&transport=polling');
    check('Kênh cập nhật trực tiếp chạy qua HTTPS', io.status === 200 && io.text.includes('"sid"'));
    const bad = await request('/api/auth/login', { method: 'POST', body: { identifier: { $ne: 1 }, password: { $ne: 1 } } });
    check('Dữ liệu lạ không làm lộ chi tiết lỗi', bad.status < 500 && !/node_modules|at .*\.js/.test(bad.text), `${bad.status}`);
    let last;
    for (let i = 0; i < 12; i++) last = await request('/api/auth/login', { method: 'POST', body: { identifier: 'staff.q7@pickleball.vn', password: `sai${i}` } });
    check('Dò mật khẩu bị chặn', last.status === 429);
  } finally {
    s.child.kill();
    await s.exit;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
