// Kiểm thử chống dữ liệu giả và thao tác dồn dập: số điện thoại bịa, giới hạn tần suất của nhân sự, giữ chỗ dồn,
// giữ nhiều sân cùng giờ, kết ca đếm tiền mặt (đếm mù), cảnh báo lệch tiền; gọi món từ tài khoản khách và hóa đơn đúng tên.
// Chạy trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/integrity-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');
const { putOnDuty } = require('./lib/duty');

const BASE = process.argv[2] || 'http://localhost:3000/api';
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code} ${r.data?.error?.message ?? ''}`);
async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (identifier, password = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier, password } })).data?.token;
const vnNow = () => new Date(Date.now() + 7 * 3600e3);
const vnDate = (d = 0) => new Date(vnNow().getTime() + d * 86400e3).toISOString().slice(0, 10);
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, staff, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'staff.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));
  const stamp = String(Date.now() % 1e7).padStart(7, '0');
  const customer2 = (await call('/auth/register', { method: 'POST', body: { fullName: 'Khách Giữ Chỗ', email: `hold${stamp}@test.vn`, phone: `07${stamp}1`, password: 'matkhau123' } })).data.token;
  const cfg = (changes) => call('/admin/configs', { method: 'PUT', token: admin, body: { changes } });
  await putOnDuty(BASE, { assignerToken: manager, userId: 3, userToken: staff });
  const pos = (court, start, end, phone, extra = {}) => call('/bookings', { method: 'POST', token: staff, body: { courtId: court, date: vnDate(4), start, end, guestName: 'Khách quầy', guestPhone: phone, paymentMethod: 'CASH', ...extra } });

  console.log('\n--- Số điện thoại bịa');
  expectError('Dãy 0123456789 bị chặn', await pos(1, '06:00', '07:00', '0123456789'), 400, 'SUSPICIOUS_PHONE');
  expectError('Tám số giống nhau bị chặn', await pos(1, '06:00', '07:00', '0999999999'), 400, 'SUSPICIOUS_PHONE');
  expectError('Đầu số không phải di động bị chặn', await pos(1, '06:00', '07:00', '0112345678'), 400, 'SUSPICIOUS_PHONE');
  const real = await pos(1, '06:00', '07:00', '0912345678');
  check('Số thật vẫn đặt được', real.status === 201, JSON.stringify(real.data).slice(0, 150));

  console.log('\n--- Một khách giữ nhiều sân cùng giờ');
  check('Cùng số điện thoại giữ sân thứ hai cùng giờ: được (nhóm đông)', (await pos(2, '06:00', '07:00', '0912345678')).status === 201);
  expectError('Sân thứ ba cùng giờ bị chặn', await pos(3, '06:30', '07:30', '0912345678'), 409, 'PARALLEL_LIMIT');
  check('Khác giờ thì được', (await pos(3, '07:00', '08:00', '0912345678')).status === 201);

  console.log('\n--- Khách giữ chỗ dồn');
  const holds = [];
  for (const [court, s] of [[1, '09:00'], [2, '11:00'], [3, '13:00']]) holds.push(await call('/bookings', { method: 'POST', token: customer2, body: { courtId: court, date: vnDate(5), start: s, end: hm(Number(s.slice(0, 2)) * 60 + 60) } }));
  check('Giữ 3 chỗ chưa thanh toán', holds.every((h) => h.status === 201), JSON.stringify(holds.map((h) => h.status)));
  expectError('Chỗ thứ tư bị chặn', await call('/bookings', { method: 'POST', token: customer2, body: { courtId: 1, date: vnDate(5), start: '19:00', end: '20:00' } }), 409, 'TOO_MANY_HOLDS');
  await call(`/bookings/${holds[0].data.booking.bookingCode}/cancel`, { method: 'POST', token: customer2, body: {} });
  check('Hủy bớt một chỗ thì giữ tiếp được', (await call('/bookings', { method: 'POST', token: customer2, body: { courtId: 1, date: vnDate(5), start: '17:00', end: '18:00' } })).status === 201);

  console.log('\n--- Nhân sự tạo đơn, hóa đơn dồn dập');
  await cfg({ POS_BOOKINGS_PER_15_MIN: 5, SALES_PER_15_MIN: 5 });
  const made = (await db.query("SELECT COUNT(*) AS n FROM bookings WHERE created_by = 3 AND booking_source = 'POS' AND created_at >= NOW() - INTERVAL 15 MINUTE"))[0][0].n;
  check('Đã có 3 đơn tại quầy trong 15 phút', Number(made) === 3, `-> ${made}`);
  check('Đơn thứ tư, thứ năm vẫn được', (await pos(1, '10:00', '11:00', '0912000444')).status === 201 && (await pos(1, '11:00', '12:00', '0912000555')).status === 201);
  expectError('Đơn thứ sáu bị chặn', await pos(1, '12:00', '13:00', '0912000666'), 429, 'POS_RATE_LIMIT');
  const sale = { items: [{ serviceId: 2, quantity: 1 }], paymentMethod: 'CASH' };
  const sales = [];
  for (let i = 0; i < 5; i++) sales.push((await call('/venues/1/service-orders', { method: 'POST', token: staff, body: sale })).status);
  check('Năm hóa đơn bán hàng được', sales.every((s) => s === 201), JSON.stringify(sales));
  expectError('Hóa đơn thứ sáu bị chặn', await call('/venues/1/service-orders', { method: 'POST', token: staff, body: sale }), 429, 'POS_RATE_LIMIT');
  const [[limited]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'POS_RATE_LIMITED' AND actor_id = 3");
  check('Lần bị chặn có ghi nhật ký', limited.n === 2);
  await cfg({ POS_BOOKINGS_PER_15_MIN: 20, SALES_PER_15_MIN: 40 });

  console.log('\n--- Gọi món từ tài khoản khách');
  expectError('Nhân sự không dùng API buổi đang chơi', await call('/bookings/my/playing', { token: staff }), 403, 'FORBIDDEN');
  const before = (await call('/bookings/my/playing', { token: customer })).data;
  check('Chưa nhận sân thì không có buổi đang chơi', before.playing === null);
  const startMin = Math.floor((vnNow().getUTCHours() * 60 + vnNow().getUTCMinutes()) / 30) * 30;
  if (startMin + 60 >= 24 * 60) {
    console.log('Bỏ qua phần buổi đang chơi vì gần nửa đêm');
  } else {
    const b = (await call('/bookings', { method: 'POST', token: customer, body: { courtId: 2, date: vnDate(6), start: '08:00', end: '09:00' } })).data.booking;
    await call(`/payments/mock/${b.bookingCode}/pay`, { method: 'POST', token: customer });
    const [slots] = await db.query('SELECT id FROM booking_slots WHERE booking_id = ? ORDER BY start_time', [b.id]);
    await db.query("UPDATE bookings SET booking_date = ?, checkin_status = 'CHECKED_IN', checked_in_at = NOW() WHERE id = ?", [vnDate(0), b.id]);
    for (const [k, s] of slots.entries()) await db.query('UPDATE booking_slots SET booking_date = ?, start_time = ?, end_time = ? WHERE id = ?', [vnDate(0), `${hm(startMin + k * 30)}:00`, `${hm(startMin + k * 30 + 30)}:00`, s.id]);
    const now = (await call('/bookings/my/playing', { token: customer })).data;
    check('Đã nhận sân: biết ngay buổi đang chơi, không cần mở vé', now.playing?.bookingCode === b.bookingCode && now.playing.endTime === hm(startMin + 60), JSON.stringify(now));
    const req = await call(`/bookings/${b.bookingCode}/requests`, { method: 'POST', token: customer, body: { items: [{ serviceId: 1, quantity: 1 }] } });
    check('Số đơn chờ giao hiện trên nút gọi món', (await call('/bookings/my/playing', { token: customer })).data.playing.pendingRequests === 1);
    // Lễ tân vẫn đang trong ca (phần kết ca chạy sau)
    const d = await call(`/service-requests/${req.data.request.id}/deliver`, { method: 'POST', token: staff, body: { paymentMethod: 'CASH' } });
    check('Giao món', d.status === 200, JSON.stringify(d.data).slice(0, 150));
    const mine = (await call('/invoices/my', { token: customer })).data.invoices;
    const [[inv]] = await db.query('SELECT i.invoice_no, i.buyer_name, i.buyer_phone, i.customer_id FROM invoices i JOIN service_requests q ON q.service_order_id = i.service_order_id WHERE q.id = ?', [req.data.request.id]);
    check('Hóa đơn món gọi ghi đúng tên, số điện thoại khách', inv.buyer_name === 'Phạm Khách Hàng' && inv.buyer_phone === '0909123456' && inv.customer_id === 4, JSON.stringify(inv));
    check('Hóa đơn hiện trong "Hóa đơn của tôi"', mine.some((i) => i.invoiceNo === inv.invoice_no), JSON.stringify(mine.map((i) => i.invoiceNo)));
  }

  console.log('\n--- Kết ca đếm tiền mặt');
  const [[cash]] = await db.query(`SELECT (SELECT COALESCE(SUM(total_amount), 0) FROM bookings WHERE created_by = 3 AND booking_source = 'POS' AND payment_method = 'CASH')
      + (SELECT COALESCE(SUM(total_service_amount), 0) FROM service_orders WHERE sold_by = 3 AND booking_id IS NULL AND payment_method = 'CASH') AS n`);
  await sleep(1100);
  expectError('Số đếm âm bị từ chối', await call('/shifts/me/clock-out', { method: 'POST', token: staff, body: { cashCounted: -1 } }), 400, 'VALIDATION_ERROR');
  const out = await call('/shifts/me/clock-out', { method: 'POST', token: staff, body: { cashCounted: Number(cash.n) - 50000 } });
  check('Ra ca trả về tiền hệ thống ghi nhận và số lệch', out.status === 200 && out.data.cash.expected === Number(cash.n) && out.data.cash.diff === -50000, JSON.stringify(out.data.cash));
  const [[rec]] = await db.query('SELECT cash_expected, cash_counted FROM attendance_records WHERE user_id = 3 ORDER BY id DESC LIMIT 1');
  check('Lưu số hệ thống và số đếm vào chấm công', rec.cash_expected === Number(cash.n) && rec.cash_counted === Number(cash.n) - 50000);
  const records = (await call(`/shifts/attendance?month=${vnDate(0).slice(0, 7)}`, { token: manager })).data.records;
  check('Quản lý thấy lệch tiền trong bảng chấm công', records.some((r) => r.userId === 3 && r.cashDiff === -50000), JSON.stringify(records.map((r) => [r.userId, r.cashDiff])));
  // Quản lý bán tiền mặt rồi ra ca không nhập số đếm
  await putOnDuty(BASE, { assignerToken: admin, userId: 2, userToken: manager, venueId: 1 });
  await call('/venues/1/service-orders', { method: 'POST', token: manager, body: sale });
  await sleep(1100);
  check('Ra ca không nhập số vẫn được (ghi nhận để cảnh báo)', (await call('/shifts/me/clock-out', { method: 'POST', token: manager })).status === 200);
  const alerts = (await call(`/admin/activity/alerts?from=${vnDate(-1)}&to=${vnDate(1)}`, { token: admin })).data.alerts;
  check('Cảnh báo cao: thiếu tiền mặt khi kết ca', alerts.some((a) => a.rule === 'CASH_MISMATCH' && a.severity === 'high' && a.detail.includes('Lê Lễ Tân Q7')), JSON.stringify(alerts.map((a) => a.rule)));
  check('Cảnh báo: ra ca không đếm tiền', alerts.some((a) => a.rule === 'CASH_NOT_COUNTED' && a.detail.includes('Trần Quản Lý Q7')));
  check('Cảnh báo cao: tạo đơn dồn dập', alerts.some((a) => a.rule === 'POS_BURST' && a.severity === 'high'));
  const cfgList = (await call('/admin/configs', { token: admin })).data.configs;
  check('Admin chỉnh được các ngưỡng chống gian lận', ['POS_BOOKINGS_PER_15_MIN', 'SALES_PER_15_MIN', 'MAX_PENDING_HOLDS', 'MAX_PARALLEL_COURTS', 'CASH_DIFF_ALERT'].every((k) => cfgList.some((c) => c.key === k && c.group === 'Chống gian lận')));

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
