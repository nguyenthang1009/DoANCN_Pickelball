// Bài thử tấn công: kênh trực tiếp, phiên đăng nhập bị lộ, dò tài khoản, dội thư, lấy tiền hoàn, xem trộm tài khoản khách, gói giả.
// Chạy trên CSDL vừa khởi tạo lại, máy chủ không cấu hình SMTP:
//   DB_NAME=pickleball_booking_e2e node scripts/attack-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
// Dùng thư viện socket của frontend, đúng bản trình duyệt đang chạy
const { io } = require(require.resolve('socket.io-client', { paths: [path.join(__dirname, '..', '..', 'frontend')] }));

const BASE = process.argv[2] || 'http://localhost:3000/api';
const HOST = BASE.replace(/\/api$/, '');
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const same = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `-> ${JSON.stringify(a)} khác ${JSON.stringify(b)}`);
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code} ${r.data?.error?.message ?? ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(p, { method = 'GET', body, token, raw, type } = {}) {
  const res = await fetch(`${BASE}${p}`, { method, headers: { 'Content-Type': type ?? 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: raw ?? (body && JSON.stringify(body)) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ảnh */ }
  return { status: res.status, data, headers: res.headers };
}
const login = async (identifier, password = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier, password } })).data?.token;
const ticketOf = async (token) => (await call('/auth/socket-ticket', { token })).data?.ticket;
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const alive = async () => { try { return (await fetch(`${BASE}/health`)).status === 200; } catch { return false; } };
const open = (ticket) => new Promise((resolve) => {
  const s = io(HOST, { transports: ['websocket'], reconnection: false, forceNew: true, auth: ticket ? { ticket } : {} });
  s.seen = [];
  s.onAny((event, data) => s.seen.push([event, data]));
  s.on('connect', () => resolve(s));
  s.on('connect_error', () => resolve(null));
});
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));
  const victim = (await call('/auth/register', { method: 'POST', body: { fullName: 'Khách Bị Nhắm', email: 'nan.nhan@mail.vn', phone: '0938222333', password: 'matkhau123' } })).data.token;
  let hour = 6;
  const paid = async (token) => {
    const start = `${String(hour).padStart(2, '0')}:00`;
    hour += 1;
    const b = (await call('/bookings', { method: 'POST', token, body: { courtId: 1, date: day(3), start, end: `${String(hour).padStart(2, '0')}:00` } })).data.booking;
    await call(`/payments/mock/${b.bookingCode}/pay`, { method: 'POST', token });
    return b.bookingCode;
  };

  console.log('\n--- Kênh cập nhật trực tiếp');
  let s = await open();
  for (const event of ['watch', 'watch-booking', 'watch-lighting', 'watch-requests', 'unwatch-booking', 'unwatch-lighting', 'unwatch-requests']) {
    for (const bad of [null, undefined, 1, 'x', [], {}, { venueId: { $ne: 1 }, date: [] }, '__proto__', -1, 1e308]) s.emit(event, bad);
  }
  await sleep(800);
  check('Tin sai định dạng từ người lạ không làm sập máy chủ', await alive());
  s = await open();
  for (let i = 0; i < 500; i++) s.emit('watch', { venueId: 1, date: day(i % 5) });
  await sleep(600);
  check('Dội tin dồn dập bị ngắt, máy chủ vẫn chạy', s.disconnected && await alive());
  s = await open();
  s.emit('watch', { venueId: 1, date: 'x'.repeat(20000) });
  await sleep(500);
  check('Tin quá lớn bị ngắt', s.disconnected && await alive());

  const code = await paid(victim);
  const stranger = await open();
  const thief = await open(await ticketOf(customer));
  const owner = await open(await ticketOf(victim));
  const asTicket = await open(victim); // dùng chính token đăng nhập của chủ đơn thay cho vé
  for (const x of [stranger, thief, owner, asTicket]) { x.emit('watch-booking', code); x.emit('watch-lighting', 1); x.emit('watch-requests', 1); }
  await sleep(600);
  await call(`/bookings/${code}/cancel`, { method: 'POST', token: victim, body: { refund: { method: 'TRANSFER', accountName: 'NAN NHAN', accountNo: '0123456789', bankBin: '970436' } } });
  await sleep(600);
  const got = (x) => x.seen.some(([e]) => e.startsWith('booking:'));
  same('Chỉ chủ đơn nhận tin của đơn; người lạ, khách khác thì không', [got(stranger), got(thief), got(owner)], [false, false, true]);
  check('Token đăng nhập không dùng thay vé kênh trực tiếp', !got(asTicket));
  const staffSocket = await open(await ticketOf(manager));
  staffSocket.emit('watch-lighting', 1); staffSocket.emit('watch-lighting', 2);
  await sleep(300);
  await call('/lighting/courts/1/sensor', { method: 'PUT', token: admin, body: { lux: 300 } });
  await sleep(700);
  const lit = (x) => x.seen.some(([e]) => e.startsWith('lighting:'));
  same('Tin đèn và người trên sân chỉ tới nhân sự của cơ sở', [lit(stranger), lit(thief), lit(staffSocket)], [false, false, true]);
  expectError('Vé kênh trực tiếp không dùng thay phiên đăng nhập', await call('/auth/me', { token: await ticketOf(customer) }), 401, 'INVALID_TOKEN');
  expectError('Chưa đăng nhập không xin được vé', await call('/auth/socket-ticket'), 401, 'UNAUTHENTICATED');
  for (const x of [stranger, thief, asTicket]) x.close();

  console.log('\n--- Token bị lộ');
  const stolen = await login('nan.nhan@mail.vn', 'matkhau123');
  await sleep(1100);
  check('Kẻ gian dùng token lộ khi chủ chưa đổi mật khẩu', (await call('/auth/me', { token: stolen })).status === 200);
  const changed = await call('/auth/change-password', { method: 'POST', token: victim, body: { currentPassword: 'matkhau123', newPassword: 'matkhau456' } });
  expectError('Chủ đổi mật khẩu: token lộ hết tác dụng ngay', await call('/auth/me', { token: stolen }), 401, 'TOKEN_EXPIRED');
  check('Token mới của chủ dùng được', (await call('/auth/me', { token: changed.data.token })).status === 200);
  await sleep(300);
  check('Kênh trực tiếp mở bằng phiên cũ bị ngắt', owner.disconnected);
  const alg = [Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: 1, role: 'ADMIN', iat: 9e9, exp: 9e9 })).toString('base64url'), ''].join('.');
  check('Token tự chế không chữ ký bị từ chối', (await call('/auth/me', { token: alg })).status === 401);
  check('Mốc hết hạn token không lộ ra ngoài', !JSON.stringify((await call('/auth/me', { token: changed.data.token })).data).includes('tokenValidAfter'));

  console.log('\n--- Dò tài khoản, dội thư');
  const time = async (email) => { const t = process.hrtime.bigint(); await call('/auth/login', { method: 'POST', body: { identifier: email, password: 'sai-mat-khau' } }); return Number(process.hrtime.bigint() - t) / 1e6; };
  await time('khoi.dong@mail.vn');
  const real = (await time('nan.nhan@mail.vn') + await time('nan.nhan@mail.vn')) / 2;
  const fake = (await time('khong.co.1@mail.vn') + await time('khong.co.2@mail.vn')) / 2;
  check('Thời gian trả lời không cho biết email nào có tài khoản', fake > real * 0.5, `có ${real.toFixed(0)}ms, không có ${fake.toFixed(0)}ms`);
  for (let i = 0; i < 12; i++) await login('staff.q7@pickleball.vn', `sai-${i}`);
  const variants = await Promise.all(['stàff.q7@pickleball.vn', 'śtaff.q7@pickleball.vn', 'staff.q7@pickleball.vn\u0000', 'ｓtaff.q7@pickleball.vn'].map((id) => login(id)));
  same('Đổi cách viết email không lách được giới hạn dò mật khẩu', variants, [undefined, undefined, undefined, undefined]);
  check('Viết hoa email vẫn đăng nhập được như thường', Boolean(await login('Customer1@Gmail.com')));
  for (const email of ['nàn.nhan@mail.vn', 'a@mail.vn,b@mail.vn', 'a@mail.vn;b@mail.vn', 'x,nan.nhan@mail.vn', '"a"<b@mail.vn>', 'a@mail.vn\r\nBcc: b@mail.vn', `${'a'.repeat(120)}@mail.vn`]) {
    const r = await call('/auth/register', { method: 'POST', body: { fullName: 'X', email, phone: '0938333444', password: 'matkhau123' } });
    check(`Email lắt léo bị từ chối: ${JSON.stringify(email).slice(0, 40)}`, r.status === 400);
  }
  const [[t1]] = await db.query("SELECT password_reset_token AS t FROM users WHERE email = 'nan.nhan@mail.vn'");
  await call('/auth/forgot-password', { method: 'POST', body: { email: 'nan.nhan@mail.vn' } });
  await sleep(500);
  const [[t2]] = await db.query("SELECT password_reset_token AS t FROM users WHERE email = 'nan.nhan@mail.vn'");
  await call('/auth/forgot-password', { method: 'POST', body: { email: 'nan.nhan@mail.vn' } });
  await sleep(500);
  const [[t3]] = await db.query("SELECT password_reset_token AS t FROM users WHERE email = 'nan.nhan@mail.vn'");
  check('Người khác bấm dồn dập không làm hỏng đường dẫn khách đang dùng', t1.t === null && t2.t && t2.t === t3.t);
  const [[vb]] = await db.query('SELECT id FROM bookings WHERE booking_code = ?', [code]);
  await db.query(`INSERT INTO email_outbox (to_email, template, booking_id, status) VALUES ${Array(30).fill("('nan.nhan@mail.vn', 'TICKET', ?, 'SENT')").join(',')}`, Array(30).fill(vb.id));
  const [[n1]] = await db.query("SELECT COUNT(*) AS n FROM email_outbox WHERE to_email = 'nan.nhan@mail.vn'");
  await paid(changed.data.token);
  const [[n2]] = await db.query("SELECT COUNT(*) AS n FROM email_outbox WHERE to_email = 'nan.nhan@mail.vn'");
  same('Quá số thư mỗi ngày thì không xếp thêm', Number(n2.n), Number(n1.n));

  console.log('\n--- Tiền hoàn và tài khoản của khách');
  const me = changed.data.token;
  await call(`/bookings/${code}/refund-qr`, { method: 'PUT', token: me, raw: PNG, type: 'image/png' });
  const html = Buffer.concat([PNG, Buffer.from('<script>alert(1)</script>')]);
  await call(`/bookings/${code}/refund-qr`, { method: 'PUT', token: me, raw: html, type: 'image/png' });
  const img = await call(`/bookings/${code}/refund-qr`, { token: manager });
  check('Ảnh cài mã độc: trình duyệt chỉ được vẽ ảnh', img.headers.get('content-type') === 'image/png' && img.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(img.headers.get('content-security-policy')));
  check('Khách khác thêm ký tự ẩn vào mã đơn cũng không xem được', (await call(`/bookings/${code}%00/refund-qr`, { token: customer })).status === 404);
  for (const p of ['..%2f..%2f.env', "' OR 1=1 -- "]) check(`Mã đơn lắt léo không lấy được ảnh: ${p}`, (await call(`/bookings/${p}/refund-qr`, { token: manager })).status === 404);
  expectError('Trả tiền mặt khi khách chọn chuyển khoản mà không ghi lý do: bị chặn', await call(`/bookings/${code}/refund`, { method: 'POST', token: manager, body: { method: 'CASH', note: '' } }), 400, 'REFUND_NOTE_REQUIRED');
  check('Ghi lý do thì được, nhưng Admin có cảnh báo', (await call(`/bookings/${code}/refund`, { method: 'POST', token: manager, body: { method: 'CASH', note: 'Khách đổi ý, nhận tại quầy' } })).status === 200);
  const alerts = (await call(`/admin/activity/alerts?from=${day(-1)}&to=${day(1)}`, { token: admin })).data.alerts;
  check('Cảnh báo mức cao: hoàn khác cách khách chọn', alerts.some((a) => a.rule === 'REFUND_SUSPECT' && a.severity === 'high' && a.bookingCode === code));
  const mine = await paid(me);
  await call(`/bookings/${mine}/cancel`, { method: 'POST', token: manager, body: { reason: 'Sự cố sân', reasonType: 'VENUE', acceptPolicy: true } });
  await call(`/bookings/${mine}/refund`, { method: 'POST', token: manager, body: { method: 'CASH', note: 'Đã trả khách' } });
  const again = (await call(`/admin/activity/alerts?from=${day(-1)}&to=${day(1)}`, { token: admin })).data.alerts;
  check('Quản lý tự hủy đơn khách trả chuyển khoản rồi tự trả tiền mặt: cảnh báo mức cao', again.some((a) => a.rule === 'REFUND_SUSPECT' && a.bookingCode === mine));
  const hist = (await call('/bookings/refunds/history', { token: admin })).data.bookings.find((b) => b.bookingCode === code);
  check('Hoàn xong: số tài khoản bị che, ảnh không xem lại được', hist.refund.accountNo === '••••••6789' && !hist.refund.hasQr && (await call(`/bookings/${code}/refund-qr`, { token: manager })).status === 404, JSON.stringify(hist.refund));
  const [[file]] = await db.query('SELECT qr_file FROM refund_requests WHERE booking_id = ?', [vb.id]);
  await db.query('UPDATE refund_requests SET handled_at = NOW() - INTERVAL 91 DAY WHERE booking_id = ?', [vb.id]);
  await require('../src/services/refund.service').purgeOld();
  const [[gone]] = await db.query('SELECT qr_file, account_no, account_name FROM refund_requests WHERE booking_id = ?', [vb.id]);
  check('Sau 90 ngày: xóa ảnh và thông tin tài khoản', gone.qr_file === null && gone.account_no === null && gone.account_name === null && !fs.existsSync(path.join(__dirname, '..', 'private-uploads', 'refund-qr', file.qr_file)));
  await db.query("UPDATE users SET venue_id = NULL WHERE id = 2");
  const blind = await Promise.all(['/bookings/refunds', '/bookings/refunds/history', '/legal/overview', '/payroll/periods', '/invoices', `/finance/overview?from=${day(-5)}&to=${day()}`, `/reports/revenue?from=${day(-5)}&to=${day()}`].map((p) => call(p, { token: manager })));
  same('Quản lý chưa gắn cơ sở không thấy dữ liệu toàn chuỗi', blind.map((r) => r.status), Array(7).fill(403));
  await db.query('UPDATE users SET venue_id = 1 WHERE id = 2');
  const late = await paid(me);
  await call(`/bookings/${late}/cancel`, { method: 'POST', token: me, body: {} });
  const folder = path.join(__dirname, '..', 'private-uploads', 'refund-qr');
  const before = fs.readdirSync(folder).length;
  let blocked = 0;
  for (let i = 0; i < 24; i++) if ((await call(`/bookings/${late}/refund-qr`, { method: 'PUT', token: me, raw: PNG, type: 'image/png' })).status === 429) blocked++;
  check('Gửi ảnh dồn dập bị chặn', blocked > 0);
  check('Chỉ giữ một ảnh mới nhất', fs.readdirSync(folder).length === before + 1);

  console.log('\n--- Gói quy định giả');
  let deep = '1';
  for (let i = 0; i < 20000; i++) deep = `[${deep}]`;
  const bomb = await call('/legal/packs', { method: 'POST', token: admin, raw: `{"pack":{"a":${deep}},"keyId":"x","signature":"${'A'.repeat(86)}=="}` });
  check('Gói lồng sâu không làm treo hay sập máy chủ', bomb.status === 400 && await alive(), `${bomb.status}`);
  const proto = await call('/legal/packs', { method: 'POST', token: admin, raw: '{"pack":{"__proto__":{"role":"ADMIN"}},"keyId":"x","signature":"x"}' });
  check('Gói chèn __proto__ bị từ chối', proto.status === 400 && {}.role === undefined);

  await require('../src/config/db').end();
  await db.end();
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
