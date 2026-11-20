// Kiểm thử chính sách hủy và hoàn tiền theo mốc thời gian: đổi ý trong 30 phút, hủy sớm hoàn đủ, hủy muộn hoàn một phần,
// sát giờ không hoàn nhưng trả sân, cơ sở hủy hoàn đủ; hóa đơn điều chỉnh giảm đúng số hoàn; phí hủy vẫn là doanh thu; đối soát khớp.
// Chạy trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/refund-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');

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
const vnDate = (d = 0) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));
  const cfg = (changes) => call('/admin/configs', { method: 'PUT', token: admin, body: { changes } });
  const date = vnDate(3);
  let hour = 6;
  // Đơn đã thanh toán, mỗi lần một khung giờ mới trên Sân 01 ngày +3
  const paid = async (token = customer) => {
    const start = `${String(hour).padStart(2, '0')}:00`;
    const end = `${String(hour + 1).padStart(2, '0')}:00`;
    hour += 1;
    const r = await call('/bookings', { method: 'POST', token, body: { courtId: 1, date, start, end } });
    if (r.status !== 201) throw new Error(`Không tạo được đơn: ${JSON.stringify(r.data)}`);
    await call(`/payments/mock/${r.data.booking.bookingCode}/pay`, { method: 'POST', token });
    return (await call(`/bookings/${r.data.booking.bookingCode}`, { token })).data.booking;
  };

  console.log('\n--- Chính sách công khai');
  const limits = (await call(`/venues/1/availability?date=${date}`)).data.limits;
  check('Màn đặt sân có bảng chính sách hủy 6 mức', Array.isArray(limits.cancelPolicy) && limits.cancelPolicy.length === 6, JSON.stringify(limits.cancelPolicy));
  const first = await paid();
  check('Trang thanh toán, vé có bảng chính sách', (await call(`/bookings/${first.bookingCode}`, { token: customer })).data.booking.cancelPolicySummary?.length === 6);

  console.log('\n--- Đổi ý ngay sau khi thanh toán');
  let q = (await call(`/bookings/${first.bookingCode}/cancel-quote`, { token: customer })).data.customer;
  check('Vừa thanh toán: đổi ý hoàn 100%', q.policy === 'GRACE' && q.refundAmount === first.totalAmount, JSON.stringify(q));
  check('Danh sách đơn hiện số tiền hoàn nếu hủy ngay', (await call('/bookings/my', { token: customer })).data.bookings.find((b) => b.bookingCode === first.bookingCode).cancelQuote.percent === 100);
  let r = await call(`/bookings/${first.bookingCode}/cancel`, { method: 'POST', token: customer, body: {} });
  check('Hủy đổi ý: chờ hoàn đủ, không cần xác nhận phí', r.status === 200 && r.data.booking.paymentStatus === 'REFUND_PENDING' && r.data.booking.refundAmount === first.totalAmount && r.data.booking.cancelPolicy === 'GRACE', JSON.stringify(r.data).slice(0, 200));
  const second = await paid();
  await call(`/bookings/${second.bookingCode}/cancel`, { method: 'POST', token: customer, body: {} });
  const third = await paid();
  q = (await call(`/bookings/${third.bookingCode}/cancel-quote`, { token: customer })).data.customer;
  check('Đổi ý lần thứ ba trong 30 ngày: không còn ưu đãi đổi ý, áp dụng mốc thời gian (vẫn hoàn đủ vì còn hơn 24 giờ)', q.policy === 'FULL' && q.percent === 100, JSON.stringify(q));

  console.log('\n--- Hủy muộn: hoàn một phần');
  // Hóa đơn không sửa được nên không lùi giờ thanh toán: tắt thời gian đổi ý để thử các mốc còn lại
  await cfg({ ONLINE_CANCEL_DEADLINE_HOURS: 168, CANCEL_PARTIAL_HOURS: 24, CANCEL_GRACE_MINUTES: 0 });
  const late = await paid();
  q = (await call(`/bookings/${late.bookingCode}/cancel-quote`, { token: customer })).data.customer;
  const expectRefund = Math.floor((late.totalCourtAmount * 0.5) / 1000) * 1000;
  check('Còn dưới mốc hoàn đủ: hoàn 50% tiền sân', q.policy === 'PARTIAL' && q.refundAmount === expectRefund && q.retainedAmount === late.totalAmount - expectRefund, JSON.stringify(q));
  expectError('Chưa xác nhận phí hủy thì chưa hủy', await call(`/bookings/${late.bookingCode}/cancel`, { method: 'POST', token: customer, body: {} }), 409, 'CANCEL_FEE_CONFIRM');
  r = await call(`/bookings/${late.bookingCode}/cancel`, { method: 'POST', token: customer, body: { acceptPolicy: true } });
  check('Xác nhận rồi hủy: chờ hoàn 50%, phí hủy giữ lại', r.data.booking.paymentStatus === 'REFUND_PENDING' && r.data.booking.refundAmount === expectRefund && r.data.booking.retainedAmount === late.totalAmount - expectRefund);
  const avail = (await call(`/venues/1/availability?date=${date}`)).data.courts.find((c) => c.id === 1).slots.find((s) => s.start === late.startTime);
  check('Sân được trả lại cho người khác đặt', avail.state === 'FREE');
  const refunds = (await call('/bookings/refunds', { token: manager })).data.bookings;
  check('Quản lý thấy đúng số tiền phải hoàn', refunds.find((b) => b.bookingCode === late.bookingCode)?.refundAmount === expectRefund);
  await call(`/bookings/${late.bookingCode}/refund`, { method: 'POST', token: manager, body: { note: 'Chuyển khoản lại' } });
  const [[credit]] = await db.query("SELECT i.total FROM invoices i WHERE i.booking_id = ? AND i.invoice_type = 'CREDIT'", [late.id]);
  check('Hóa đơn điều chỉnh giảm đúng số tiền hoàn (không hoàn cả phí hủy)', credit && credit.total === expectRefund, JSON.stringify(credit));

  console.log('\n--- Sát giờ: không hoàn tiền sân nhưng vẫn trả sân');
  await cfg({ CANCEL_PARTIAL_HOURS: 160 });
  const close = await paid();
  q = (await call(`/bookings/${close.bookingCode}/cancel-quote`, { token: customer })).data.customer;
  check('Dưới mốc hoàn một phần: không hoàn', q.policy === 'LATE' && q.refundAmount === 0 && q.retainedAmount === close.totalAmount, JSON.stringify(q));
  r = await call(`/bookings/${close.bookingCode}/cancel`, { method: 'POST', token: customer, body: { acceptPolicy: true } });
  check('Hủy được, không chờ hoàn tiền, sân trả lại', r.data.booking.paymentStatus === 'CANCELLED' && r.data.booking.retainedAmount === close.totalAmount && r.data.booking.slots.every((s) => s.status === 'CANCELLED'));
  const [[noCredit]] = await db.query("SELECT COUNT(*) AS n FROM invoices WHERE booking_id = ? AND invoice_type = 'CREDIT'", [close.id]);
  check('Không lập hóa đơn điều chỉnh giảm', noCredit.n === 0);
  const rev = (await call(`/reports/revenue?from=${date}&to=${date}&venueId=1`, { token: admin })).data;
  const day = rev.daily.find((d) => d.date === date);
  const expectCourt = (await db.query("SELECT COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN total_court_amount ELSE retained_amount END), 0) AS n FROM bookings WHERE venue_id = 1 AND booking_date = ?", [date]))[0][0].n;
  check('Phí hủy giữ lại vẫn tính vào doanh thu tiền sân của ngày chơi', day.court === Number(expectCourt) && Number(expectCourt) >= close.totalAmount, `${day.court} vs ${expectCourt}`);

  console.log('\n--- Cơ sở hủy, nhân sự hủy');
  const v1 = await paid();
  q = (await call(`/bookings/${v1.bookingCode}/cancel-quote`, { token: manager })).data;
  check('Nhân sự thấy hai phương án: khách yêu cầu và lỗi cơ sở', q.customer.policy === 'LATE' && q.venue.policy === 'VENUE' && q.venue.refundAmount === v1.totalAmount);
  expectError('Nguyên nhân sai bị từ chối', await call(`/bookings/${v1.bookingCode}/cancel`, { method: 'POST', token: manager, body: { reason: 'Thử', reasonType: 'OTHER' } }), 400, 'VALIDATION_ERROR');
  expectError('Khách yêu cầu: nhân sự cũng phải xác nhận phí hủy', await call(`/bookings/${v1.bookingCode}/cancel`, { method: 'POST', token: manager, body: { reason: 'Khách gọi điện hủy', reasonType: 'CUSTOMER' } }), 409, 'CANCEL_FEE_CONFIRM');
  r = await call(`/bookings/${v1.bookingCode}/cancel`, { method: 'POST', token: manager, body: { reason: 'Mất điện khu sân 1', reasonType: 'VENUE' } });
  check('Lỗi từ cơ sở: hoàn 100%', r.data.booking.paymentStatus === 'REFUND_PENDING' && r.data.booking.refundAmount === v1.totalAmount && r.data.booking.cancelPolicy === 'VENUE');
  for (let i = 0; i < 2; i++) {
    const b = await paid();
    await call(`/bookings/${b.bookingCode}/cancel`, { method: 'POST', token: manager, body: { reason: 'Sự cố đèn', reasonType: 'VENUE' } });
  }
  const alerts = (await call(`/admin/activity/alerts?from=${vnDate(-1)}&to=${vnDate(1)}`, { token: admin })).data.alerts;
  check('Hủy hoàn đủ do "lỗi cơ sở" 3 lần: cảnh báo cho Admin', alerts.some((a) => a.rule === 'VENUE_FAULT_REFUNDS' && a.detail.includes('Trần Quản Lý Q7')), JSON.stringify(alerts.map((a) => a.rule)));

  console.log('\n--- Tham số và đối soát');
  expectError('Mốc hoàn một phần không được lớn hơn mốc hoàn đủ', await cfg({ CANCEL_PARTIAL_HOURS: 170 }), 400, 'VALIDATION_ERROR');
  await cfg({ ONLINE_CANCEL_DEADLINE_HOURS: 24, CANCEL_PARTIAL_HOURS: 6, CANCEL_GRACE_MINUTES: 30 });
  const rec = (await call('/finance/reconciliation', { token: admin })).data;
  check('Đối soát 12 phép so chéo vẫn khớp sau khi hoàn một phần', rec.allOk === true, JSON.stringify(rec.checks.filter((c) => !c.ok)));

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
