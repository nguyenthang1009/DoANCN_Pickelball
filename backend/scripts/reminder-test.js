// Kiểm tra thư nhắc lịch trước giờ chơi, nút tắt nhắc lịch, địa chỉ cơ sở trên vé.
// Job nền của server tự xếp thư mỗi JOB_INTERVAL_SECONDS (mặc định 30 giây), bài thử chờ tối đa 50 giây mỗi lượt.
// Chạy trên CSDL thử, server bật SKIP_EMAIL_VERIFY=true và không cấu hình SMTP (thư ghi ra backend/outbox):
//   DB_NAME=pickleball_booking_e2e node scripts/reminder-test.js http://localhost:3999/api
require('dotenv').config({ quiet: true });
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
async function call(p, { method = 'GET', body, token } = {}) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (id, pw = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier: id, password: pw } })).data.token;
const vn = (hours = 0) => new Date(Date.now() + (7 + hours) * 3600e3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);
let seq = 0;
async function customer(locale) {
  seq++;
  const r = await call('/auth/register', { method: 'POST', body: { fullName: `Khách Nhắc ${seq}`, email: `nhac${stamp}${seq}@gmail.com`, phone: `039${stamp}${String(seq).padStart(2, '0')}`, password: 'matkhau123', ...(locale && { locale }) } });
  if (!r.data?.token) throw new Error(`Không tạo được khách (server cần SKIP_EMAIL_VERIFY=true): ${JSON.stringify(r.data)}`);
  if (locale) await call('/account/locale', { method: 'PUT', token: r.data.token, body: { locale } });
  return r.data.token;
}

(async () => {
  if (!/_(e2e|demo|test)$/.test(process.env.DB_NAME || '')) throw new Error('Chỉ chạy trên CSDL thử (DB_NAME kết thúc bằng _e2e)');
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const admin = await login('admin@pickleball.vn');

  // Khung trống 1 tiếng, bắt đầu sau ít nhất 40 phút và trong vòng 20 giờ tới (hôm nay hoặc ngày mai)
  const free = [];
  for (const date of [vn().toISOString().slice(0, 10), vn(24).toISOString().slice(0, 10)]) {
    const { data } = await call(`/venues/1/availability?date=${date}`);
    for (const c of data.courts.filter((x) => x.status === 'ACTIVE')) {
      for (let i = 0; i + 1 < c.slots.length; i += 2) {
        const [a, b] = [c.slots[i], c.slots[i + 1]];
        const at = new Date(`${date}T${a.start}:00Z`).getTime();
        if (a.state === 'FREE' && b.state === 'FREE' && at > vn(0.7).getTime() && at <= vn(20).getTime()) free.push({ courtId: c.id, date, start: a.start, end: b.end });
      }
    }
  }
  check('Có đủ khung trống trong 20 giờ tới để thử', free.length >= 7, String(free.length));
  const slot = () => free.splice(Math.floor(free.length / 2), 1)[0];
  const bookPaid = async (token, backdate = true) => {
    const s = slot();
    const r = await call('/bookings', { method: 'POST', token, body: s });
    const code = r.data.booking.bookingCode;
    await call(`/bookings/${code}/payment-link`, { method: 'POST', token, body: {} });
    await call(`/payments/mock/${code}/pay`, { method: 'POST', token, body: {} });
    if (backdate) await db.query('UPDATE bookings SET created_at = NOW() - INTERVAL 2 HOUR WHERE booking_code = ?', [code]);
    return code;
  };
  const reminders = async (code) => Number((await db.query("SELECT COUNT(*) AS n FROM email_outbox o JOIN bookings b ON b.id = o.booking_id WHERE b.booking_code = ? AND o.template = 'REMINDER'", [code]))[0][0].n);

  console.log('--- Cài đặt');
  let r = await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { REMINDER_HOURS_BEFORE: 25 } } });
  check('Nhắc trước quá 24 giờ bị từ chối', r.status === 400);
  r = await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { REMINDER_HOURS_BEFORE: 21 } } });
  check('Admin đặt nhắc trước 21 giờ (để thử được ngay)', r.status === 200, JSON.stringify(r.data).slice(0, 200));

  const kOn = await customer();
  const kOff = await customer();
  const kNew = await customer();
  const kCancel = await customer();
  const kHold = await customer();
  const kEn = await customer('en');
  r = await call('/account/reminder', { method: 'PUT', token: kOff, body: { enabled: 'không' } });
  check('Giá trị bật/tắt không hợp lệ bị từ chối', r.status === 400);
  r = await call('/account/reminder', { method: 'PUT', token: kOff, body: { enabled: false } });
  check('Khách tắt nhắc lịch', r.status === 200 && r.data.user.bookingReminder === false);
  const prof = await call('/account/profile', { token: kOn });
  check('Mặc định bật nhắc lịch', prof.data.user.bookingReminder === true);
  check('Chưa đăng nhập không đổi được cài đặt', (await call('/account/reminder', { method: 'PUT', body: { enabled: false } })).status === 401);

  const cOn = await bookPaid(kOn);
  const cOff = await bookPaid(kOff);
  const cNew = await bookPaid(kNew, false);
  const cCancel = await bookPaid(kCancel);
  const cEn = await bookPaid(kEn);
  const hold = await call('/bookings', { method: 'POST', token: kHold, body: slot() });
  await db.query('UPDATE bookings SET created_at = NOW() - INTERVAL 2 HOUR WHERE booking_code = ?', [hold.data.booking.bookingCode]);
  await call(`/bookings/${cCancel}/cancel`, { method: 'POST', token: kCancel, body: { acceptPolicy: true, refund: { method: 'CASH' } } });

  const ticket = (await call(`/bookings/${cOn}`, { token: kOn })).data.booking;
  check('Vé có địa chỉ cơ sở để chỉ đường', typeof ticket.venueAddress === 'string' && ticket.venueAddress.length > 5);

  console.log('\n--- Chờ job nền xếp thư nhắc');
  for (let i = 0; i < 25 && !(await reminders(cOn) && await reminders(cEn)); i++) await sleep(2000);
  check('Đơn đã trả tiền, sắp tới giờ: có đúng 1 thư nhắc', await reminders(cOn) === 1);
  const [[mark]] = await db.query('SELECT reminded_at FROM bookings WHERE booking_code = ?', [cOn]);
  check('Đơn được đánh dấu đã nhắc', Boolean(mark.reminded_at));
  check('Khách tắt nhắc lịch: không có thư', await reminders(cOff) === 0);
  check('Đơn vừa đặt dưới 1 giờ: chưa nhắc (khách vừa nhận vé)', await reminders(cNew) === 0);
  check('Đơn đã hủy: không nhắc', await reminders(cCancel) === 0);
  check('Giữ chỗ chưa trả tiền: không nhắc', await reminders(hold.data.booking.bookingCode) === 0);

  // Thư ghi ra outbox: đúng ngôn ngữ, có QR, có nút chỉ đường
  for (let i = 0; i < 10; i++) {
    const [[s]] = await db.query("SELECT COUNT(*) AS n FROM email_outbox o JOIN bookings b ON b.id = o.booking_id WHERE b.booking_code IN (?, ?) AND o.template = 'REMINDER' AND o.status = 'SENT'", [cOn, cEn]);
    if (Number(s.n) === 2) break;
    await sleep(1500);
  }
  const files = fs.readdirSync(OUTBOX).filter((f) => f.endsWith('-reminder.html')).map((f) => fs.readFileSync(path.join(OUTBOX, f), 'utf8'));
  const vi = files.find((h) => h.includes(cOn));
  const en = files.find((h) => h.includes(cEn));
  check('Thư nhắc tiếng Việt: tiêu đề, mã QR, nút chỉ đường', vi && vi.includes('Nhắc lịch:') && vi.includes('data:image/png;base64') && vi.includes('https://www.google.com/maps/search/') && vi.includes('Chỉ đường'));
  check('Khách chọn tiếng Anh nhận thư tiếng Anh', en && en.includes('Reminder:') && en.includes('Get directions'));

  console.log('\n--- Chờ thêm một lượt job: không gửi trùng');
  await sleep(35000);
  check('Sau lượt job tiếp theo vẫn chỉ 1 thư', await reminders(cOn) === 1);
  check('Đơn vừa đặt dưới 1 giờ: lượt job sau vẫn chưa nhắc', await reminders(cNew) === 0);

  console.log('\n--- Tắt nhắc lịch toàn hệ thống');
  await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { REMINDER_HOURS_BEFORE: 0 } } });
  const kLate = await customer();
  const cLate = await bookPaid(kLate);
  await sleep(35000);
  check('Admin đặt 0 giờ: không gửi thư nhắc', await reminders(cLate) === 0);
  await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { REMINDER_HOURS_BEFORE: 2 } } });

  await db.end();
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
