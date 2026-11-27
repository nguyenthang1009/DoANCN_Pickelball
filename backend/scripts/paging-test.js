// Kiểm tra tìm kiếm, lọc, phân trang của các danh sách dài: lịch đặt, hóa đơn, đánh giá của khách; tài khoản, hóa đơn cơ sở,
// lịch sử hoàn tiền của nhân sự. Cũng thử ký tự đặc biệt trong ô tìm kiếm và quyền xem dữ liệu của người khác.
// Chạy trên CSDL thử, server bật SKIP_EMAIL_VERIFY=true:
//   DB_NAME=pickleball_booking_e2e node scripts/paging-test.js http://localhost:3999/api
const BASE = process.argv[2] || 'http://localhost:3000/api';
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
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

(async () => {
  const stamp = String(Date.now()).slice(-7);
  const reg = await call('/auth/register', { method: 'POST', body: { fullName: 'Khách Nhiều Đơn', email: `nhieu${stamp}@gmail.com`, phone: `034${stamp}`, password: 'matkhau123' } });
  const me = reg.data.token;
  check('Tạo khách thử (server chạy chế độ kiểm thử)', Boolean(me), JSON.stringify(reg.data));
  const other = await login('customer1@gmail.com');

  // 12 đơn: 9 giữ chỗ trên 3 ngày, đủ để có nhiều trang; 3 đơn trả tiền
  const codes = [];
  for (const [i, d] of [3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6].entries()) {
    const start = `${String(6 + (i % 3) * 2).padStart(2, '0')}:00`;
    const end = `${String(7 + (i % 3) * 2).padStart(2, '0')}:00`;
    const r = await call('/bookings', { method: 'POST', token: me, body: { courtId: 1 + (i % 4 === 3 ? 0 : i % 3), date: day(d), start, end } });
    if (r.status === 201) codes.push(r.data.booking.bookingCode);
    if (r.status === 409 && r.data?.error?.code === 'TOO_MANY_HOLDS') {
      // Mỗi khách giữ tối đa 3 đơn chưa trả: trả tiền đơn mới nhất rồi đặt tiếp
      await call(`/bookings/${codes.at(-1)}/payment-link`, { method: 'POST', token: me, body: {} });
      await call(`/payments/mock/${codes.at(-1)}/pay`, { method: 'POST', token: me, body: {} });
      const again = await call('/bookings', { method: 'POST', token: me, body: { courtId: 1 + (i % 3), date: day(d), start, end } });
      if (again.status === 201) codes.push(again.data.booking.bookingCode);
    }
  }
  check('Đã có đủ đơn để phân trang', codes.length >= 10, String(codes.length));

  console.log('\n--- Lịch đặt của khách');
  const p1 = await call('/bookings/my?page=1&size=5', { token: me });
  const p2 = await call('/bookings/my?page=2&size=5', { token: me });
  check('Trang 1 có 5 đơn, kèm tổng số và số trang', p1.data.bookings.length === 5 && p1.data.total === codes.length && p1.data.pages === Math.ceil(codes.length / 5), JSON.stringify({ n: p1.data.bookings.length, total: p1.data.total, pages: p1.data.pages }));
  check('Trang 2 khác trang 1, không trùng đơn', p2.data.bookings.length > 0 && !p2.data.bookings.some((b) => p1.data.bookings.some((x) => x.bookingCode === b.bookingCode)));
  const all = await call('/bookings/my', { token: me });
  check('Không gửi page: trả cả danh sách như trước', all.data.bookings.length === codes.length && all.data.total === undefined);
  const byCode = await call(`/bookings/my?page=1&q=${encodeURIComponent(codes[0].slice(-4))}`, { token: me });
  check('Tìm theo mã đơn', byCode.data.bookings.some((b) => b.bookingCode === codes[0]) && byCode.data.total >= 1);
  const byCourt = await call(`/bookings/my?page=1&size=50&q=${encodeURIComponent('Sân 02')}`, { token: me });
  check('Tìm theo tên sân', byCourt.data.total > 0 && byCourt.data.bookings.every((b) => b.courtName.startsWith('Sân 02')));
  const pending = await call('/bookings/my?page=1&size=50&status=pending', { token: me });
  const paid = await call('/bookings/my?page=1&size=50&status=upcoming', { token: me });
  check('Lọc chờ thanh toán / sắp chơi', pending.data.bookings.every((b) => b.paymentStatus === 'PENDING_PAYMENT') && paid.data.bookings.every((b) => b.paymentStatus === 'PAID') && pending.data.total + paid.data.total === codes.length, `${pending.data.total}+${paid.data.total}`);
  const range = await call(`/bookings/my?page=1&size=50&from=${day(4)}&to=${day(4)}`, { token: me });
  check('Lọc theo ngày chơi', range.data.total > 0 && range.data.bookings.every((b) => b.bookingDate === day(4)));
  const wild = await call(`/bookings/my?page=1&q=${encodeURIComponent('%')}`, { token: me });
  const wild2 = await call(`/bookings/my?page=1&q=${encodeURIComponent('_')}`, { token: me });
  check('Ký tự % và _ được tìm đúng nghĩa đen, không khớp tất cả', wild.data.total === 0 && wild2.data.total === 0, `${wild.data.total}/${wild2.data.total}`);
  const inject = await call(`/bookings/my?page=1&q=${encodeURIComponent("' OR 1=1 -- ")}`, { token: me });
  check('Chuỗi tấn công SQL không lộ dữ liệu', inject.status === 200 && inject.data.total === 0);
  const theirs = await call(`/bookings/my?page=1&size=50&q=${encodeURIComponent(codes[0])}`, { token: other });
  check('Khách khác tìm mã đơn của mình cũng không thấy', theirs.data.total === 0);
  const big = await call('/bookings/my?page=1&size=100000', { token: me });
  const bad = await call('/bookings/my?page=-5&size=abc', { token: me });
  check('Cỡ trang bị giới hạn, số trang lạ không gây lỗi', big.data.pageSize === 50 && bad.status === 200 && bad.data.page === 1);
  const badDate = await call('/bookings/my?page=1&from=hom-qua', { token: me });
  check('Ngày sai định dạng: báo lỗi rõ', badDate.status === 400);

  console.log('\n--- Hóa đơn của khách');
  const inv = await call('/invoices/my?page=1&size=2', { token: me });
  check('Hóa đơn có phân trang', inv.data.invoices.length <= 2 && inv.data.total >= 2 && inv.data.pages >= 1, JSON.stringify({ n: inv.data.invoices.length, total: inv.data.total }));
  const invQ = await call(`/invoices/my?page=1&q=${encodeURIComponent(inv.data.invoices[0].invoiceNo)}`, { token: me });
  check('Tìm theo số hóa đơn', invQ.data.total === 1);
  const invType = await call('/invoices/my?page=1&type=CREDIT', { token: me });
  check('Lọc hóa đơn điều chỉnh giảm', invType.data.total === 0);

  console.log('\n--- Nhân sự');
  const admin = await login('admin@pickleball.vn');
  const manager = await login('manager.q7@pickleball.vn');
  const users = await call(`/admin/users?page=1&size=5&q=${encodeURIComponent('Khách Nhiều')}`, { token: admin });
  check('Admin tìm tài khoản theo tên', users.data.total >= 1 && users.data.users.every((u) => /Khách Nhiều/.test(u.fullName)));
  const usersOld = await call('/admin/users?role=MANAGER', { token: admin });
  check('Chỗ gọi cũ (không page) vẫn nhận mảng tài khoản', Array.isArray(usersOld.data.users) && usersOld.data.total === undefined);
  const locked = await call('/admin/users?page=1&active=false', { token: admin });
  check('Lọc tài khoản đã khóa', locked.data.users.every((u) => !u.isActive));
  const venueInv = await call(`/invoices?page=1&size=3&from=${day(-1)}&to=${day(1)}`, { token: manager });
  check('Hóa đơn cơ sở có phân trang và tổng tiền cả khoảng ngày', venueInv.data.invoices.length <= 3 && typeof venueInv.data.totals?.total === 'number' && venueInv.data.total >= venueInv.data.invoices.length, JSON.stringify(venueInv.data.totals));
  const venueQ = await call(`/invoices?page=1&from=${day(-1)}&to=${day(1)}&q=${encodeURIComponent('Khách Nhiều')}`, { token: manager });
  check('Quản lý tìm hóa đơn theo tên khách', venueQ.data.total >= 1 && venueQ.data.invoices.every((i) => /Khách Nhiều/.test(i.buyerName)));
  const staffQ = await call(`/invoices?page=1&from=${day(-1)}&to=${day(1)}&venueId=2`, { token: manager });
  check('Quản lý Quận 7 không xem được hóa đơn cơ sở khác qua bộ lọc', staffQ.data.invoices.every((i) => i.venueId === 1));
  const hist = await call('/bookings/refunds/history?page=1&size=5', { token: manager });
  check('Lịch sử hoàn tiền có phân trang', hist.status === 200 && hist.data.pages >= 1 && typeof hist.data.totals.all === 'number');
  const rev = await call(`/reviews/manage?page=1&q=${encodeURIComponent('%')}`, { token: manager });
  check('Tìm đánh giá: ký tự % không khớp tất cả', rev.status === 200 && rev.data.total === 0);
  const cust = await call('/admin/users?page=1', { token: me });
  check('Khách không gọi được danh sách tài khoản', cust.status === 403);

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
