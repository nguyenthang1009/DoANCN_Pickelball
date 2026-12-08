// Kiểm tra đăng ký bằng Gmail và xác thực email bằng mã OTP.
// Máy chủ phải chạy KHÔNG bật SKIP_EMAIL_VERIFY, thư ghi ra backend/outbox (không SMTP, hoặc CSDL tên *_e2e), trên CSDL thử:
//   DB_NAME=pickleball_booking_e2e node scripts/email-verify-test.js http://localhost:3999/api
// Script đọc mã trong thư ở outbox và sửa trực tiếp hạn mã trong CSDL để thử mã hết hạn.
require('dotenv').config({ quiet: true, path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const BASE = process.argv[2] || 'http://localhost:3000/api';
const OUTBOX = path.join(__dirname, '..', 'outbox');
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(p, { method = 'GET', body } = {}) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null), cookies: res.headers.getSetCookie?.() ?? [] };
}
// Mã mới nhất trong thư gửi tới email (thư ghi ra outbox có dòng "Tới: …" ở đầu)
function lastCode(email) {
  const files = fs.existsSync(OUTBOX) ? fs.readdirSync(OUTBOX).filter((f) => f.endsWith('-verify.html')).sort().reverse() : [];
  for (const f of files) {
    const html = fs.readFileSync(path.join(OUTBOX, f), 'utf8');
    if (!html.startsWith(`<!-- Tới: ${email} `)) continue;
    const m = html.match(/>(\d{3}) (\d{3})</);
    if (m) return { code: m[1] + m[2], file: f, html };
  }
  return null;
}
const countMails = (email) => (fs.existsSync(OUTBOX) ? fs.readdirSync(OUTBOX).filter((f) => f.endsWith('-verify.html') && fs.readFileSync(path.join(OUTBOX, f), 'utf8').startsWith(`<!-- Tới: ${email} `)).length : 0);

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME });
  const stamp = String(Date.now()).slice(-7);
  const email = `nguoi.choi${stamp}@gmail.com`;
  const form = { fullName: 'Người Chơi Thử', email, phone: `038${stamp}`, password: 'matkhau123' };

  console.log('\n--- Chỉ nhận Gmail');
  for (const [mail, why] of [[`khach${stamp}@yahoo.com`, 'đuôi khác'], [`khach${stamp}@gmail.com.vn`, 'giả đuôi'], [`khach+${stamp}@gmail.com`, 'dấu +']]) {
    const r = await call('/auth/register', { method: 'POST', body: { ...form, email: mail, phone: `037${stamp}` } });
    check(`Không nhận email ${why}`, r.status === 400 && r.data?.error?.code === 'EMAIL_DOMAIN', `${r.status} ${r.data?.error?.code}`);
  }

  console.log('\n--- Đăng ký xong chưa đăng nhập, phải nhập mã');
  const reg = await call('/auth/register', { method: 'POST', body: { ...form, locale: 'en' } });
  check('Đăng ký trả thông tin xác thực, không có phiên', reg.status === 201 && reg.data?.verification?.email === email && !reg.data.token && !reg.data.user && reg.cookies.length === 0, JSON.stringify(reg.data));
  await sleep(300);
  const first = lastCode(email);
  check('Thư chứa mã 6 số, theo ngôn ngữ khách chọn', Boolean(first) && /lang="en"/.test(first.html) && /verification code/i.test(first.html), first?.file);
  const [[row]] = await db.query('SELECT code_hash, email_verified_at FROM email_verifications v JOIN users u ON u.id = v.user_id WHERE u.email = ?', [email]);
  check('CSDL chỉ lưu mã đã băm', row && row.code_hash.length === 64 && !row.code_hash.includes(first?.code) && row.email_verified_at === null);
  const dot = await call('/auth/register', { method: 'POST', body: { ...form, email: email.replace('nguoi.choi', 'nguoichoi'), phone: `036${stamp}` } });
  check('Cùng hộp thư Gmail (khác dấu chấm) không lập được tài khoản thứ hai', dot.status === 409 && dot.data?.error?.code === 'DUPLICATE_ACCOUNT', `${dot.status}`);

  const login = await call('/auth/login', { method: 'POST', body: { identifier: email, password: 'matkhau123' } });
  check('Đăng nhập khi chưa xác thực: bị chặn, kèm email để nhập mã', login.status === 403 && login.data?.error?.code === 'EMAIL_NOT_VERIFIED' && login.data.error.details?.verification?.email === email && login.cookies.length === 0, JSON.stringify(login.data));
  check('Đăng nhập lại ngay không gửi thêm thư (chờ 60 giây)', countMails(email) === 1, String(countMails(email)));
  const badPass = await call('/auth/login', { method: 'POST', body: { identifier: email, password: 'sai-mat-khau' } });
  check('Sai mật khẩu vẫn báo sai tài khoản như thường, không lộ trạng thái xác thực', badPass.status === 401 && badPass.data?.error?.code === 'INVALID_CREDENTIALS');

  console.log('\n--- Nhập mã');
  const wrongCode = first.code === '000000' ? '111111' : '000000';
  const w1 = await call('/auth/verify-email', { method: 'POST', body: { email, code: wrongCode } });
  check('Mã sai: báo còn bao nhiêu lần thử', w1.status === 400 && w1.data?.error?.code === 'OTP_INVALID' && w1.data.error.details?.attemptsLeft === 4, JSON.stringify(w1.data));
  const fmt = await call('/auth/verify-email', { method: 'POST', body: { email, code: '12a456' } });
  check('Mã sai định dạng bị từ chối, không tính lượt', fmt.status === 400 && fmt.data?.error?.code === 'OTP_INVALID' && fmt.data.error.details === undefined);
  const resendSoon = await call('/auth/resend-code', { method: 'POST', body: { email } });
  check('Xin gửi lại trong 60 giây: trả lời bình thường nhưng không gửi thư', resendSoon.status === 200 && countMails(email) === 1);
  const ok = await call('/auth/verify-email', { method: 'POST', body: { email, code: first.code } });
  check('Mã đúng: mở phiên đăng nhập, cookie bảo mật', ok.status === 200 && ok.data?.user?.email === email && ok.cookies.some((c) => /HttpOnly/i.test(c)), `${ok.status}`);
  const [[after]] = await db.query('SELECT u.email_verified_at, (SELECT COUNT(*) FROM email_verifications v WHERE v.user_id = u.id) AS left_codes FROM users u WHERE u.email = ?', [email]);
  check('Đánh dấu đã xác thực, xóa mã', after.email_verified_at !== null && Number(after.left_codes) === 0);
  const again = await call('/auth/verify-email', { method: 'POST', body: { email, code: first.code } });
  check('Dùng lại mã cũ bị từ chối', again.status === 400 && again.data?.error?.code === 'OTP_EXPIRED');
  const seedLogin = await call('/auth/verify-email', { method: 'POST', body: { email: 'customer1@gmail.com', code: '123456' } });
  check('Không dùng mã để vào tài khoản đã xác thực của người khác', seedLogin.status === 400 && !seedLogin.data?.user);
  const normal = await call('/auth/login', { method: 'POST', body: { identifier: email, password: 'matkhau123' } });
  check('Đã xác thực: đăng nhập bằng mật khẩu như thường', normal.status === 200);

  console.log('\n--- Đoán mã, mã hết hạn, dò email');
  const email2 = `doan.ma${stamp}@gmail.com`;
  await call('/auth/register', { method: 'POST', body: { ...form, email: email2, phone: `035${stamp}` } });
  await sleep(300);
  const code2 = lastCode(email2).code;
  for (let i = 0; i < 5; i++) await call('/auth/verify-email', { method: 'POST', body: { email: email2, code: String((Number(code2) + 1 + i) % 1000000).padStart(6, '0') } });
  const locked = await call('/auth/verify-email', { method: 'POST', body: { email: email2, code: code2 } });
  check('Sai 5 lần: mã bị hủy, kể cả nhập đúng sau đó', locked.status === 400 && locked.data?.error?.code === 'OTP_EXPIRED');
  await db.query('UPDATE email_verifications v JOIN users u ON u.id = v.user_id SET v.sent_at = NOW() - INTERVAL 2 MINUTE WHERE u.email = ?', [email2]);
  await call('/auth/resend-code', { method: 'POST', body: { email: email2 } });
  await sleep(300);
  const code3 = lastCode(email2).code;
  check('Qua 60 giây thì gửi được mã mới', countMails(email2) === 2);
  await db.query('UPDATE email_verifications v JOIN users u ON u.id = v.user_id SET v.expires_at = NOW() - INTERVAL 1 SECOND WHERE u.email = ?', [email2]);
  const expired = await call('/auth/verify-email', { method: 'POST', body: { email: email2, code: code3 } });
  check('Mã quá 10 phút bị từ chối', expired.status === 400 && expired.data?.error?.code === 'OTP_EXPIRED');
  const unknown = await call('/auth/resend-code', { method: 'POST', body: { email: `khong.ai${stamp}@gmail.com` } });
  const known = await call('/auth/resend-code', { method: 'POST', body: { email: 'customer1@gmail.com' } });
  check('Xin gửi lại trả lời giống nhau dù email có tài khoản hay không', unknown.status === known.status && JSON.stringify(Object.keys(unknown.data)) === JSON.stringify(Object.keys(known.data)) && unknown.data.sent === known.data.sent);
  const strange = await call('/auth/verify-email', { method: 'POST', body: { email: { $ne: '' }, code: ['123456'] } });
  check('Dữ liệu lạ không gây lỗi máy chủ', strange.status === 400);

  console.log('\n--- Lấy lại tài khoản bị người khác đăng ký trước');
  const [[u2]] = await db.query('SELECT id FROM users WHERE email = ?', [email2]);
  // Đường dẫn đặt lại mật khẩu đến đúng hộp thư: đổi mật khẩu xong coi như đã xác thực
  const forgot = await call('/auth/forgot-password', { method: 'POST', body: { email: email2 } });
  await sleep(500);
  const resetFile = fs.readdirSync(OUTBOX).filter((f) => f.endsWith('-reset.html')).sort().reverse().map((f) => fs.readFileSync(path.join(OUTBOX, f), 'utf8')).find((h) => h.startsWith(`<!-- Tới: ${email2} `));
  const token = resetFile?.match(/dat-lai-mat-khau#([A-Za-z0-9_-]{43})/)?.[1];
  const reset = token && await call('/auth/reset-password', { method: 'POST', body: { token, newPassword: 'matkhaumoi1' } });
  const [[v2]] = await db.query('SELECT email_verified_at FROM users WHERE id = ?', [u2.id]);
  check('Đặt lại mật khẩu qua thư thì tài khoản được xác thực', forgot.status === 200 && reset?.status === 200 && v2.email_verified_at !== null, `${forgot.status} ${reset?.status}`);

  await db.end();
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
