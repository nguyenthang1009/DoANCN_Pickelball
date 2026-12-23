// Kiểm thử chăm sóc khách: giá ngày lễ, hoàn tiền bằng chuyển khoản kèm mã QR hoặc tiền mặt, thư gửi khách, quên mật khẩu.
// Máy chủ phải chạy không cấu hình SMTP (thư ghi vào backend/outbox). Chạy trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/customer-care-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const mysql = require('mysql2/promise');
const { putOnDuty } = require('./lib/duty');

const BASE = process.argv[2] || 'http://localhost:3000/api';
const OUTBOX = path.join(__dirname, '..', 'outbox');
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const same = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `-> ${JSON.stringify(a)} khác ${JSON.stringify(b)}`);
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code} ${r.data?.error?.message ?? ''}`);
async function call(p, { method = 'GET', body, token, raw, type } = {}) {
  const res = await fetch(`${BASE}${p}`, { method, headers: { 'Content-Type': type ?? 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: raw ?? (body && JSON.stringify(body)) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ảnh */ }
  return { status: res.status, data, type: res.headers.get('content-type'), cache: res.headers.get('cache-control') };
}
const login = async (identifier, password = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier, password } })).data?.token;
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
// Thư mới nhất theo loại kể từ lúc bắt đầu chạy
const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
async function letter(kind, contains = '', wait = 6000) {
  for (let t = 0; t < wait; t += 200) {
    const files = fs.existsSync(OUTBOX) ? fs.readdirSync(OUTBOX).filter((f) => f >= startedAt && f.endsWith(`-${kind}.html`)).sort().reverse() : [];
    for (const f of files) { const html = fs.readFileSync(path.join(OUTBOX, f), 'utf8'); if (html.includes(contains)) return html; }
    await sleep(200);
  }
  return null;
}

// Máy chủ SMTP giả: nhận thư để kiểm tra nội dung, hoặc từ chối để thử gửi lại
function fakeSmtp({ reject = false } = {}) {
  const messages = [];
  const server = net.createServer((s) => {
    let data = false; let body = '';
    s.write('220 thu nghiem\r\n');
    s.on('error', () => {});
    s.on('data', (chunk) => {
      const text = chunk.toString('latin1');
      if (data) { body += text; if (body.endsWith('\r\n.\r\n')) { messages.push(body); data = false; body = ''; s.write('250 ok\r\n'); } return; }
      for (const line of text.split('\r\n').filter(Boolean)) {
        if (/^EHLO/i.test(line)) s.write('250 thu-nghiem\r\n');
        else if (/^RCPT/i.test(line)) s.write(reject ? '550 tu choi\r\n' : '250 ok\r\n');
        else if (/^DATA/i.test(line)) { data = true; s.write('354 gui di\r\n'); } else if (/^QUIT/i.test(line)) { s.write('221 tam biet\r\n'); s.end(); } else s.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, messages, close: () => server.close() })));
}
function freshMail(port) {
  process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(port); process.env.SMTP_REQUIRE_TLS = 'false'; process.env.MAIL_FROM = 'Pickleball <a@b.vn>';
  for (const key of Object.keys(require.cache)) if (/backend[\\/]src[\\/]/.test(key) && !/config[\\/]db\.js$/.test(key)) delete require.cache[key];
  return require('../src/services/mail.service');
}

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));
  const reg = await call('/auth/register', { method: 'POST', body: { fullName: 'Khách <b>Thử</b>', email: 'khach.thu@mail.vn', phone: '0938111222', password: 'matkhau123' } });
  const other = reg.data.token;
  const quote = async (date) => (await call(`/venues/1/availability?date=${date}`)).data;

  console.log('\n--- Giá ngày lễ');
  same('30/04/2027 (thứ Sáu) tính giá lễ theo gói quy định, không ai phải nhập', [(await quote('2027-04-30')).dayType, (await quote('2027-04-30')).holiday], ['WEEKEND', 'Ngày Chiến thắng']);
  same('Tết 2027 tính giá lễ', (await quote('2027-02-04')).holiday, 'Tết Âm lịch');
  const days = (await call('/admin/price-days', { token: admin })).data.days;
  check('Admin thấy danh sách ngày lễ sắp tới', days.some((d) => d.date === '2027-04-30' && d.legal && d.holidayPrice));
  expectError('Quản lý không sửa được ngày giá lễ', await call('/admin/price-days', { method: 'PUT', token: manager, body: { date: '2027-04-30', name: 'x', holidayPrice: false } }), 403, 'FORBIDDEN');
  const setDay = (body) => call('/admin/price-days', { method: 'PUT', token: admin, body });
  check('Admin cho ngày lễ tính giá thường', (await setDay({ date: '2027-04-30', name: 'Ngày Chiến thắng', holidayPrice: false })).status === 200);
  same('Áp dụng ngay', [(await quote('2027-04-30')).dayType, (await quote('2027-04-30')).holiday], ['WEEKDAY', null]);
  check('Trả về giá lễ', (await call('/admin/price-days/2027-04-30', { method: 'DELETE', token: admin })).status === 200 && (await quote('2027-04-30')).dayType === 'WEEKEND');
  const hide = (date, token = admin) => call(`/admin/price-days/${date}/hide`, { method: 'POST', token });
  expectError('Quản lý không xóa được ngày giá lễ', await hide('2027-04-30', manager), 403, 'FORBIDDEN');
  const hidden = await hide('2027-04-30');
  same('Admin xóa ngày lễ: rời danh sách, sang nhóm đã xóa', [hidden.status, hidden.data.days?.some((d) => d.date === '2027-04-30'), hidden.data.removed?.map((d) => d.date)], [200, false, ['2027-04-30']]);
  same('Ngày đã xóa tính giá thường', [(await quote('2027-04-30')).dayType, (await quote('2027-04-30')).holiday], ['WEEKDAY', null]);
  const [[legalDay]] = await db.query("SELECT COUNT(*) AS n FROM public_holidays WHERE holiday_date = '2027-04-30'");
  same('Vẫn là ngày lễ khi tính lương', legalDay.n, 1);
  await hide('2027-05-01');
  same('Xóa ngày lễ rơi vào thứ Bảy: vẫn giá cuối tuần', [(await quote('2027-05-01')).dayType, (await quote('2027-05-01')).holiday], ['WEEKEND', null]);
  await setDay({ date: '2027-05-01', name: 'Giải 1/5', holidayPrice: true });
  same('Thêm lại ngày đã xóa thì hiện lại', (await call('/admin/price-days', { token: admin })).data.days.find((d) => d.date === '2027-05-01')?.name, 'Giải 1/5');
  const back = await call('/admin/price-days/2027-04-30', { method: 'DELETE', token: admin });
  same('Khôi phục: về giá lễ, hết trong nhóm đã xóa', [back.data.removed?.length, (await quote('2027-04-30')).holiday], [0, 'Ngày Chiến thắng']);
  expectError('Không xóa được ngày không phải ngày lễ', await hide('2027-06-16'), 404, 'NOT_FOUND');
  expectError('Không xóa được ngày đã qua', await hide('2026-09-02'), 400, 'VALIDATION_ERROR');
  let wed = 20; while (new Date(`${day(wed)}T00:00:00Z`).getUTCDay() !== 3) wed++;
  await setDay({ date: day(wed), name: 'Giải đấu mở rộng', holidayPrice: true });
  same('Ngày sự kiện Admin thêm được tính giá lễ', (await quote(day(wed))).holiday, 'Giải đấu mở rộng');
  const editDay = (date, body, token = admin) => call(`/admin/price-days/${date}`, { method: 'PATCH', token, body });
  const listed = async (date) => (await call('/admin/price-days', { token: admin })).data.days.find((d) => d.date === date);
  expectError('Quản lý không sửa được một ngày', await editDay(day(wed), { name: 'x' }, manager), 403, 'FORBIDDEN');
  await editDay(day(wed), { name: 'Giải mùa xuân', date: day(wed + 1) });
  same('Đổi tên và dời ngày sự kiện: ngày cũ về giá thường, ngày mới giá lễ', [(await quote(day(wed))).holiday, (await quote(day(wed + 1))).holiday], [null, 'Giải mùa xuân']);
  expectError('Không dời sang ngày đã có trong danh sách', await editDay(day(wed + 1), { name: 'Giải mùa xuân', date: '2027-04-30' }), 409, 'PRICE_DAY_EXISTS');
  same('Bị chặn thì ngày cũ còn nguyên', (await listed(day(wed + 1)))?.name, 'Giải mùa xuân');
  expectError('Ngày lễ nhà nước không đổi ngày được', await editDay('2027-04-30', { name: 'x', date: '2027-04-29' }), 409, 'LEGAL_HOLIDAY');
  await editDay('2027-04-30', { name: 'Lễ 30/4', holidayPrice: false });
  same('Sửa tên và giá ngày lễ nhà nước', [(await listed('2027-04-30')).name, (await quote('2027-04-30')).dayType], ['Lễ 30/4', 'WEEKDAY']);
  await editDay('2027-04-30', { name: 'Lễ 30/4', holidayPrice: true });
  same('Bật lại giá lễ vẫn giữ tên đã sửa', (await quote('2027-04-30')).holiday, 'Lễ 30/4');
  const [[payrollDay]] = await db.query("SELECT name FROM public_holidays WHERE holiday_date = '2027-04-30'");
  same('Tên ngày lễ dùng tính lương không đổi', payrollDay.name, 'Ngày Chiến thắng');
  await editDay('2027-04-30', { name: 'Ngày Chiến thắng', holidayPrice: true });
  same('Sửa về như gốc thì hết phần đặt riêng', (await listed('2027-04-30')).own, false);
  expectError('Ngày lễ cuối tuần không hạ xuống giá thường', await editDay('2027-02-06', { name: 'Tết', holidayPrice: false }), 409, 'WEEKEND_PRICE');
  expectError('Tên trống bị từ chối', await editDay('2027-04-30', { name: ' ' }), 400, 'VALIDATION_ERROR');
  expectError('Sửa ngày không có trong danh sách', await editDay('2027-06-16', { name: 'x' }), 404, 'NOT_FOUND');
  await setDay({ date: day(wed + 8), name: 'Giải A', holidayPrice: true });
  const rush = await Promise.all([editDay(day(wed + 1), { name: 'Giải X', date: day(wed + 9) }), editDay(day(wed + 8), { name: 'Giải Y', date: day(wed + 9) })]);
  same('Hai người cùng dời hai ngày về một ngày: chỉ một người được', rush.map((r) => r.status).sort(), [200, 409]);
  expectError('Không đặt cho ngày đã qua', await setDay({ date: day(-1), name: 'x', holidayPrice: true }), 400, 'VALIDATION_ERROR');
  let sat = 1; while (new Date(`${day(sat)}T00:00:00Z`).getUTCDay() !== 6) sat++;
  expectError('Cuối tuần không hạ xuống giá thường', await setDay({ date: day(sat), name: 'x', holidayPrice: false }), 409, 'WEEKEND_PRICE');
  await call('/shifts/holidays', { method: 'POST', token: admin, body: { date: day(wed + 7), name: 'Ngày thành lập', legalRef: 'Nội quy' } });
  same('Ngày nghỉ riêng của công ty không làm tăng giá sân', (await quote(day(wed + 7))).holiday, null);

  console.log('\n--- Vé qua email');
  let hour = 6;
  const paid = async (token) => {
    const start = `${String(hour).padStart(2, '0')}:00`;
    hour += 1;
    const r = await call('/bookings', { method: 'POST', token, body: { courtId: 1, date: day(3), start, end: `${String(hour).padStart(2, '0')}:00` } });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    await call(`/payments/mock/${r.data.booking.bookingCode}/pay`, { method: 'POST', token });
    return r.data.booking.bookingCode;
  };
  const first = await paid(other);
  const ticket = await letter('ticket', first);
  check('Thanh toán xong có thư vé đúng mã đơn, kèm mã QR', Boolean(ticket) && ticket.includes('data:image/png;base64') && ticket.includes(`/ve/${first}`));
  check('Tên khách có ký tự lạ được làm sạch trong thư', Boolean(ticket) && !ticket.includes('<b>Thử</b>') && ticket.includes('&lt;b&gt;Thử'));
  await call(`/bookings/${first}/cancel`, { method: 'POST', token: other, body: { refund: { method: 'PAYPAL' } } }).then((r) => expectError('Cách nhận tiền lạ bị từ chối, đơn chưa hủy', r, 400, 'VALIDATION_ERROR'));
  same('Đơn vẫn còn', (await call(`/bookings/${first}`, { token: other })).data.booking.paymentStatus, 'PAID');

  console.log('\n--- Hoàn tiền: chuyển khoản kèm mã QR');
  let r = await call(`/bookings/${first}/cancel`, { method: 'POST', token: other, body: { refund: { method: 'TRANSFER', accountName: 'KHACH THU', accountNo: '0123456789', bankBin: '970436', note: 'Chuyển buổi tối' } } });
  same('Hủy kèm cách nhận tiền', r.data.booking.paymentStatus, 'REFUND_PENDING');
  const cancelMail = await letter('cancelled', first);
  check('Thư báo hủy ghi số tiền được hoàn', Boolean(cancelMail) && cancelMail.includes('Được hoàn'));
  const qr = (token, raw = PNG, type = 'image/png', code = first) => call(`/bookings/${code}/refund-qr`, { method: 'PUT', token, raw, type });
  expectError('Khách khác không gửi mã QR vào đơn này', await qr(customer), 404, 'BOOKING_NOT_FOUND');
  expectError('File không phải ảnh bị từ chối', await qr(other, Buffer.from('<svg onload=alert(1)>'), 'image/png'), 415, 'UNSUPPORTED_IMAGE');
  r = await qr(other);
  check('Chủ đơn gửi ảnh mã QR', r.status === 200 && r.data.refund.hasQr && r.data.refund.ready, JSON.stringify(r.data));
  const img = await call(`/bookings/${first}/refund-qr`, { token: manager });
  check('Quản lý xem được ảnh, trình duyệt không lưu lại', img.status === 200 && img.type === 'image/png' && img.cache.includes('no-store'));
  check('Admin xem được ảnh', (await call(`/bookings/${first}/refund-qr`, { token: admin })).status === 200);
  expectError('Khách khác không xem được', await call(`/bookings/${first}/refund-qr`, { token: customer }), 404, 'BOOKING_NOT_FOUND');
  const staff = await login('staff.q7@pickleball.vn');
  expectError('Lễ tân không xem được tài khoản khách', await call(`/bookings/${first}/refund-qr`, { token: staff }), 403, 'FORBIDDEN');
  expectError('Chưa đăng nhập thì không xem được', await call(`/bookings/${first}/refund-qr`), 401, 'UNAUTHENTICATED');
  const inDay = (await call(`/venues/1/bookings?date=${day(3)}`, { token: staff })).data.bookings.find((b) => b.bookingCode === first);
  check('Danh sách trong ngày của lễ tân không có số tài khoản', inDay.refund && !('accountNo' in inDay.refund), JSON.stringify(inDay.refund));
  const waiting = (await call('/bookings/refunds', { token: manager })).data.bookings.find((b) => b.bookingCode === first);
  same('Quản lý thấy cách nhận, tài khoản, lời nhắn, nội dung chuyển khoản', [waiting.refund.method, waiting.refund.accountNo, waiting.refund.bankBin, waiting.refund.note, waiting.refund.memo], ['TRANSFER', '0123456789', '970436', 'Chuyển buổi tối', `Hoan tien ${first.replace(/-/g, '')}`]);
  expectError('Nhờ gửi lại phải ghi lý do', await call(`/bookings/${first}/refund-fix`, { method: 'POST', token: manager, body: { reason: ' ' } }), 400, 'VALIDATION_ERROR');
  check('Quản lý nhờ khách gửi lại ảnh', (await call(`/bookings/${first}/refund-fix`, { method: 'POST', token: manager, body: { reason: 'Ảnh bị mờ' } })).status === 200);
  check('Khách nhận thư và thấy lời nhắn', Boolean(await letter('refund_fix', 'Ảnh bị mờ')) && (await call('/bookings/my', { token: other })).data.bookings.find((b) => b.bookingCode === first).refund.fixReason === 'Ảnh bị mờ');
  await qr(other);
  same('Gửi lại xong thì hết lời nhắc', (await call('/bookings/my', { token: other })).data.bookings.find((b) => b.bookingCode === first).refund.fixReason, null);
  const [files] = await db.query('SELECT qr_file FROM refund_requests');
  const folder = path.join(__dirname, '..', 'private-uploads', 'refund-qr');
  check('Ảnh cũ được xóa, ảnh mới nằm ngoài thư mục công khai', fs.existsSync(path.join(folder, files[0].qr_file)) && (await fetch(BASE.replace('/api', `/uploads/refund-qr/${files[0].qr_file}`))).status === 404);
  const [a, b] = await Promise.all([1, 2].map(() => call(`/bookings/${first}/refund`, { method: 'POST', token: manager, body: { note: 'FT2026 thử', method: 'TRANSFER' } })));
  same('Hai lần bấm xác nhận cùng lúc: chỉ hoàn một lần', [a.status, b.status].sort(), [200, 409]);
  check('Khách nhận thư đã hoàn tiền', Boolean(await letter('refunded', first)));
  expectError('Đã hoàn thì không đổi cách nhận được nữa', await call(`/bookings/${first}/refund-info`, { method: 'PUT', token: other, body: { method: 'CASH' } }), 409, 'NOT_REFUNDABLE');

  console.log('\n--- Hoàn tiền mặt, sổ sách, kết ca');
  await putOnDuty(BASE, { assignerToken: admin, userId: 2, userToken: manager, venueId: 1 });
  const sold = await call('/bookings', { method: 'POST', token: manager, body: { courtId: 2, date: day(4), start: '18:00', end: '19:00', guestName: 'Khách quầy', guestPhone: '0912345999', paymentMethod: 'CASH' } });
  const second = await paid(other);
  await call(`/bookings/${second}/cancel`, { method: 'POST', token: other, body: {} });
  same('Chưa chọn cách nhận thì hiện là chưa sẵn sàng', (await call('/bookings/my', { token: other })).data.bookings.find((x) => x.bookingCode === second).refund.ready, false);
  r = await call(`/bookings/${second}/refund-info`, { method: 'PUT', token: other, body: { method: 'CASH', note: 'Chiều ghé', accountNo: '999999' } });
  same('Chọn sau: tiền mặt, không giữ số tài khoản thừa', [r.data.refund.method, r.data.refund.accountNo, r.data.refund.ready], ['CASH', null, true]);
  await sleep(1100);
  r = await call(`/bookings/${second}/refund`, { method: 'POST', token: manager, body: { note: 'Khách ký nhận' } });
  same('Không chọn lại thì trả theo cách khách chọn', [r.data.booking.paymentStatus], ['REFUNDED']);
  const [[credit]] = await db.query("SELECT i.payment_method, i.total FROM invoices i JOIN bookings b ON b.id = i.booking_id WHERE b.booking_code = ? AND i.invoice_type = 'CREDIT'", [second]);
  const [[line]] = await db.query("SELECT SUM(l.credit) AS n FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id JOIN invoices i ON i.id = e.source_id AND e.source_type = 'INVOICE' JOIN bookings b ON b.id = i.booking_id WHERE b.booking_code = ? AND i.invoice_type = 'CREDIT' AND l.account_code = '1111'", [second]);
  same('Khách trả chuyển khoản, hoàn tiền mặt: sổ quỹ tiền mặt giảm đúng số', [credit.payment_method, Number(line.n)], ['CASH', Number(credit.total)]);
  const rec = (await call('/finance/reconciliation', { token: admin })).data;
  check('Đối soát 12 phép vẫn khớp', rec.allOk === true, JSON.stringify(rec.checks.filter((c) => !c.ok)));
  await sleep(1100);
  r = await call('/shifts/me/clock-out', { method: 'POST', token: manager, body: { cashCounted: 0 } });
  same('Kết ca: bán 180.000đ tiền mặt, trả lại 120.000đ thì phải có 60.000đ', [sold.status, r.data.cash?.expected], [201, Number(sold.data.booking.totalAmount) - Number(credit.total)]);
  const hist = (await call('/bookings/refunds/history', { token: admin })).data;
  same('Admin xem lịch sử: đủ hai đơn, đúng cách trả và người xử lý', hist.bookings.map((x) => [x.bookingCode, x.refund.paidMethod, x.refund.handler]).sort(), [[first, 'TRANSFER', 'Trần Quản Lý Q7'], [second, 'CASH', 'Trần Quản Lý Q7']].sort());
  same('Tổng theo cách trả', [hist.totals.transfer > 0, hist.totals.cash > 0, hist.totals.all === hist.totals.transfer + hist.totals.cash], [true, true, true]);
  expectError('Khách không xem được lịch sử hoàn tiền', await call('/bookings/refunds/history', { token: other }), 403, 'FORBIDDEN');
  const log = (await call('/admin/activity?action=CONFIRM_REFUND', { token: admin })).data.items;
  check('Nhật ký hoạt động ghi số tiền và cách trả', log.some((x) => x.newValues.method === 'CASH' && x.newValues.refundAmount > 0));

  console.log('\n--- Quên mật khẩu');
  const forgot = (email) => call('/auth/forgot-password', { method: 'POST', body: { email } });
  const reset = (token, newPassword) => call('/auth/reset-password', { method: 'POST', body: { token, newPassword } });
  const known = await forgot('khach.thu@mail.vn');
  const unknown = await forgot('khong.co@mail.vn');
  same('Email có hay không có tài khoản: trả lời y hệt', [known.status, known.data], [unknown.status, unknown.data]);
  const mail = await letter('reset');
  const token = mail?.match(/dat-lai-mat-khau#([A-Za-z0-9_-]{43})/)?.[1];
  check('Thư có đường dẫn dùng một lần', Boolean(token));
  const [[u]] = await db.query("SELECT password_reset_token AS t, TIMESTAMPDIFF(MINUTE, NOW(), password_reset_expires) AS m FROM users WHERE email = 'khach.thu@mail.vn'");
  check('CSDL chỉ giữ mã băm, hạn 10 phút', u.t === crypto.createHash('sha256').update(token).digest('hex') && u.m >= 8 && u.m <= 10, `còn ${u.m} phút`);
  expectError('Mã đoán mò', await reset('A'.repeat(43), 'matkhaumoi1'), 400, 'RESET_LINK_INVALID');
  expectError('Mật khẩu mới quá ngắn', await reset(token, '123'), 400, 'VALIDATION_ERROR');
  const both = await Promise.all([reset(token, 'matkhaumoi1'), reset(token, 'matkhaumoi2')]);
  same('Dùng một đường dẫn hai lần cùng lúc: một lần thành công', both.map((x) => x.status).sort(), [200, 400]);
  const newPass = both[0].status === 200 ? 'matkhaumoi1' : 'matkhaumoi2';
  check('Đăng nhập bằng mật khẩu mới được, mật khẩu cũ thì không', Boolean(await login('khach.thu@mail.vn', newPass)) && !(await login('khach.thu@mail.vn', 'matkhau123')));
  expectError('Đường dẫn đã dùng hết tác dụng', await reset(token, 'matkhaumoi3'), 400, 'RESET_LINK_INVALID');
  check('Có thư báo mật khẩu vừa đổi', Boolean(await letter('password-changed')));
  const [[live]] = await db.query("SELECT COUNT(*) AS n FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = 'khach.thu@mail.vn' AND t.revoked_at IS NULL AND t.created_at < NOW() - INTERVAL 1 SECOND").catch(() => [[{ n: 0 }]]);
  check('Thiết bị cũ bị đăng xuất', Number(live.n) <= 1, `còn ${live.n}`);
  await forgot('khach.thu@mail.vn');
  await sleep(600);
  await db.query("UPDATE users SET password_reset_expires = NOW() - INTERVAL 1 MINUTE WHERE email = 'khach.thu@mail.vn'");
  const late = (await letter('reset')).match(/#([A-Za-z0-9_-]{43})/)[1];
  expectError('Đường dẫn quá hạn', await reset(late, 'matkhaumoi4'), 400, 'RESET_LINK_INVALID');
  await forgot('staff.q7@pickleball.vn');
  check('Nhân sự được hướng dẫn liên hệ quản trị viên, không có đường dẫn', Boolean(await letter('staff-reset')) && (await db.query("SELECT password_reset_token AS t FROM users WHERE id = 3"))[0][0].t === null);
  await forgot('khach.thu@mail.vn');
  check('Yêu cầu dồn dập cho một email bị chặn', (await forgot('khach.thu@mail.vn')).status === 429);
  expectError('Email sai định dạng', await forgot('abc'), 400, 'VALIDATION_ERROR');
  // Một máy đổi email liên tục để dội thư: giới hạn theo IP chặn lại (mặc định 20 yêu cầu trong 15 phút)
  let spam;
  for (let i = 0; i < 25; i++) { spam = await forgot(`dong.loat.${i}@mail.vn`); if (spam.status === 429) break; }
  expectError('Đổi email liên tục từ một máy bị chặn', spam, 429, 'RATE_LIMITED');
  check('Gửi lại mã OTP từ máy đó cũng bị chặn', (await call('/auth/resend-code', { method: 'POST', body: { email: 'mot.nguoi.khac@gmail.com' } })).status === 429);
  const { createBudget } = require('../src/utils/budget');
  const budget = createBudget(3, 60000);
  const taken = [0, 1, 2, 3].map(() => budget.take(1000));
  budget.refund();
  same('Hạn mức thư cả hệ thống: hết suất thì không gửi, trả suất khi không gửi, qua một phút có suất mới', [taken, budget.take(1000), budget.take(1000), budget.take(61001)], [[true, true, true, false], true, false, true]);

  console.log('\n--- Gửi qua SMTP và thử lại');
  const ok = await fakeSmtp();
  let m = freshMail(ok.port);
  await m.sendPasswordChanged({ full_name: 'Khách', email: 'a@mail.vn' });
  check('Có SMTP thì thư đi qua SMTP', ok.messages.length === 1 && /To: a@mail\.vn/.test(ok.messages[0]) && /Content-Type: multipart\/alternative/.test(ok.messages[0]));
  ok.close();
  const bad = await fakeSmtp({ reject: true });
  m = freshMail(bad.port);
  const third = await paid(other.length ? await login('khach.thu@mail.vn', newPass) : other);
  await letter('ticket', third);
  const [[bk]] = await db.query('SELECT id FROM bookings WHERE booking_code = ?', [third]);
  await db.query("DELETE FROM email_outbox WHERE booking_id = ?", [bk.id]);
  await db.query("INSERT INTO email_outbox (to_email, template, booking_id) VALUES ('a@mail.vn', 'TICKET', ?)", [bk.id]);
  await m.flush();
  const [[row]] = await db.query('SELECT status, attempts, last_error, next_try_at > NOW() AS later FROM email_outbox WHERE booking_id = ?', [bk.id]);
  same('Gửi lỗi thì xếp lại để thử sau, không mất thư', [row.status, row.attempts, Number(row.later), Boolean(row.last_error)], ['PENDING', 1, 1, true]);
  await db.query("UPDATE email_outbox SET attempts = 5, next_try_at = NOW() WHERE booking_id = ?", [bk.id]);
  await m.flush();
  same('Quá số lần thử thì dừng và ghi lỗi', (await db.query('SELECT status FROM email_outbox WHERE booking_id = ?', [bk.id]))[0][0].status, 'FAILED');
  bad.close();
  check('Không gửi tới địa chỉ ví dụ', m.deliverable('a@mail.vn') && !m.deliverable('a@example.com'));
  await require('../src/config/db').end();

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
