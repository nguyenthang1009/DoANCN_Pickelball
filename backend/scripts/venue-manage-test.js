// Kiểm tra sửa và xóa cụm sân của Admin: mọi trường hợp có thể làm thiệt khách hoặc nhân viên đều phải bị chặn.
// Gồm: đơn hôm nay chưa chơi xong, đơn nằm ngoài giờ mới, đổi địa chỉ khi khách đã có vé, hoàn tiền dở, thanh toán chưa về,
// nhân viên còn thuộc cơ sở, lương chưa trả; đặt sân chen đúng lúc đổi giờ hoặc tạm ngừng; xóa hẳn và lưu trữ, khôi phục.
// Chạy trên CSDL thử, server bật SKIP_EMAIL_VERIFY=true và không cấu hình SMTP:
//   DB_NAME=pickleball_booking_e2e node scripts/venue-manage-test.js http://localhost:3999/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');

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
const code = (r) => r.data?.error?.code;
const login = async (id, pw = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier: id, password: pw } })).data.token;
const vnNow = () => new Date(Date.now() + 7 * 3600e3);
const day = (n) => new Date(vnNow().getTime() + n * 86400e3).toISOString().slice(0, 10);
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const stamp = String(Date.now()).slice(-6);
let seq = 0;
async function customer() {
  seq++;
  const r = await call('/auth/register', { method: 'POST', body: { fullName: `Khách Cơ Sở ${seq}`, email: `coso${stamp}${seq}@gmail.com`, phone: `035${stamp.slice(-5)}${String(seq).padStart(2, '0')}`, password: 'matkhau123' } });
  if (!r.data?.token) throw new Error(`Không tạo được khách (server cần SKIP_EMAIL_VERIFY=true): ${JSON.stringify(r.data)}`);
  return r.data.token;
}
const RULES = (open, mid, close) => ['WEEKDAY', 'WEEKEND'].flatMap((dayType) => [
  { dayType, startTime: open, endTime: mid, pricePerHour: 100000 },
  { dayType, startTime: mid, endTime: close, pricePerHour: 150000 },
]);
async function makeVenue(admin, name, courts = 1) {
  const v = (await call('/venues', { method: 'POST', token: admin, body: { name, address: '1 Đường Thử, TP.HCM', openTime: '06:00', closeTime: '23:00' } })).data.venue;
  const ids = [];
  for (let i = 1; i <= courts; i++) {
    const c = await call(`/venues/${v.id}/courts`, { method: 'POST', token: admin, body: { name: `Sân T${i}`, courtType: 'OUTDOOR' } });
    const id = c.data.court.id;
    const p = await call(`/courts/${id}/price-rules`, { method: 'PUT', token: admin, body: { rules: RULES('06:00', '17:00', '23:00') } });
    if (p.status !== 200) throw new Error(`Không đặt được bảng giá: ${JSON.stringify(p.data)}`);
    ids.push(id);
  }
  return { venue: v, courts: ids };
}
const book = (token, courtId, date, start, end) => call('/bookings', { method: 'POST', token, body: { courtId, date, start, end } });
const pay = async (token, bookingCode) => {
  await call(`/bookings/${bookingCode}/payment-link`, { method: 'POST', token, body: {} });
  return call(`/payments/mock/${bookingCode}/pay`, { method: 'POST', token, body: {} });
};
const blockerCodes = (r) => (r.data?.blockers || r.data?.error?.details?.blockers || []).map((b) => b.code);

(async () => {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  if (!/_(e2e|demo|test)$/.test(process.env.DB_NAME || '')) throw new Error('Chỉ chạy trên CSDL thử (DB_NAME kết thúc bằng _e2e)');
  const admin = await login('admin@pickleball.vn');
  const manager = await login('manager.q7@pickleball.vn');

  console.log('--- Quyền');
  check('Quản lý cơ sở không xóa được cụm sân', (await call('/venues/1', { method: 'DELETE', token: manager, body: { confirmName: 'x' } })).status === 403);
  check('Quản lý cơ sở không xem được kiểm tra xóa', (await call('/venues/1/delete-check', { token: manager })).status === 403);
  check('Chưa đăng nhập không xóa được', (await call('/venues/1', { method: 'DELETE', body: {} })).status === 401);

  console.log('\n--- Sửa khi chưa có đơn');
  const { venue: V, courts: [C1, C2, C3, C4] } = await makeVenue(admin, `Cơ sở thử sửa ${stamp}`, 4);
  let r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { name: `  Cơ sở thử đổi tên ${stamp} `, address: '2 Đường Mới, TP.HCM' } });
  check('Đổi tên và địa chỉ khi chưa có đơn', r.status === 200 && r.data.venue.name === `Cơ sở thử đổi tên ${stamp}` && r.data.venue.address === '2 Đường Mới, TP.HCM', JSON.stringify(r.data));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { name: '   ' } });
  check('Tên rỗng bị từ chối', r.status === 400);
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { address: 'x'.repeat(300) } });
  check('Địa chỉ quá dài bị từ chối', r.status === 400);
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { openTime: '22:00', closeTime: '21:00' } });
  check('Giờ đóng trước giờ mở bị từ chối', r.status === 400);

  console.log('\n--- Đổi giờ thì bảng giá co giãn theo');
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { openTime: '05:00', closeTime: '23:30' } });
  let rules = (await call(`/courts/${C1}/price-rules`)).data.rules.filter((x) => x.dayType === 'WEEKDAY');
  check('Mở rộng giờ: được lưu, báo bảng giá đã co giãn', r.status === 200 && r.data.venue.pricesFitted?.length === 4, JSON.stringify(r.data));
  check('Khung đầu kéo về 05:00, khung cuối kéo tới 23:30, giữ giá', rules[0].startTime === '05:00' && rules[0].pricePerHour === 100000 && rules.at(-1).endTime === '23:30' && rules.at(-1).pricePerHour === 150000, JSON.stringify(rules));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { openTime: '07:00', closeTime: '16:00' } });
  rules = (await call(`/courts/${C1}/price-rules`)).data.rules.filter((x) => x.dayType === 'WEEKDAY');
  check('Thu hẹp giờ: bỏ khung ngoài giờ, khung còn lại phủ kín 07:00–16:00', r.status === 200 && rules.length === 1 && rules[0].startTime === '07:00' && rules[0].endTime === '16:00', JSON.stringify(rules));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { openTime: '06:00', closeTime: '23:00' } });
  rules = (await call(`/courts/${C1}/price-rules`)).data.rules;
  check('Mở lại giờ cũ: bảng giá vẫn liền mạch', r.status === 200 && rules.filter((x) => x.dayType === 'WEEKEND').at(-1).endTime === '23:00');
  // Đặt lại giá hai khung như ban đầu cho các phần sau
  for (const c of [C1, C2, C3, C4]) await call(`/courts/${c}/price-rules`, { method: 'PUT', token: admin, body: { rules: RULES('06:00', '17:00', '23:00') } });

  console.log('\n--- Đặt sân chen đúng lúc đổi giờ (5 vòng)');
  let hoursWon = 0;
  let bookingsWon = 0;
  let leaked = 0;
  for (let round = 1; round <= 5; round++) {
    const date = day(round + 1);
    const tokens = await Promise.all([C1, C2, C3, C4].map(() => customer()));
    const results = await Promise.all([
      ...[C1, C2, C3, C4].map((c, i) => book(tokens[i], c, date, '22:00', '23:00')),
      call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '22:00' } }),
    ]);
    const patch = results.at(-1);
    const made = results.slice(0, -1).map((x, i) => [x, tokens[i]]).filter(([x]) => x.status === 201);
    const [[{ n }]] = await db.query(
      `SELECT COUNT(*) AS n FROM booking_slots s JOIN venues v ON v.id = s.venue_id
        WHERE s.venue_id = ? AND s.slot_status IN ('HELD', 'CONFIRMED') AND s.end_time > v.close_time`, [V.id],
    );
    leaked += Number(n);
    if (patch.status === 200) hoursWon++; else bookingsWon++;
    const losers = results.slice(0, -1).filter((x) => x.status !== 201).map(code);
    if (patch.status === 200 && made.length) console.log(`      vòng ${round}: lọt ${made.length} đơn sau khi đổi giờ`);
    if (losers.some((c) => !['VENUE_HOURS_CHANGED', 'OUTSIDE_HOURS', 'VALIDATION_ERROR', 'INVALID_SLOT'].includes(c))) console.log(`      vòng ${round}: mã lỗi khác ${losers.join(',')}`);
    // Dọn để vòng sau bắt đầu như nhau
    for (const [x, t] of made) await call(`/bookings/${x.data.booking.bookingCode}/cancel`, { method: 'POST', token: t, body: { acceptPolicy: true } });
    if (patch.status === 200) await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '23:00' } });
    else if (code(patch) !== 'BOOKINGS_OUTSIDE_HOURS') console.log(`      vòng ${round}: đổi giờ lỗi lạ ${patch.status} ${JSON.stringify(patch.data)}`);
  }
  check(`Không đơn nào nằm ngoài giờ mở cửa sau 5 vòng tranh chấp (đổi giờ thắng ${hoursWon}, khách thắng ${bookingsWon})`, leaked === 0, `lọt ${leaked}`);

  console.log('\n--- Tạm ngừng chen đúng lúc khách đặt (3 vòng)');
  let pauseLeak = 0;
  for (let round = 1; round <= 3; round++) {
    const date = day(round + 7);
    const tokens = await Promise.all([C1, C2, C3].map(() => customer()));
    const results = await Promise.all([
      ...[C1, C2, C3].map((c, i) => book(tokens[i], c, date, '08:00', '09:00')),
      call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { isActive: false } }),
    ]);
    const paused = results.at(-1).status === 200;
    const made = results.slice(0, -1).map((x, i) => [x, tokens[i]]).filter(([x]) => x.status === 201);
    if (paused && made.length) pauseLeak += made.length;
    for (const [x, t] of made) await call(`/bookings/${x.data.booking.bookingCode}/cancel`, { method: 'POST', token: t, body: { acceptPolicy: true } });
    if (paused) await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { isActive: true } });
  }
  check('Không có đơn nào lọt vào cơ sở đã tạm ngừng', pauseLeak === 0, `lọt ${pauseLeak}`);

  console.log('\n--- Có khách đã đặt');
  const k1 = await customer();
  const b1 = await book(k1, C1, day(2), '20:00', '21:00');
  await pay(k1, b1.data.booking.bookingCode);
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '20:00' } });
  check('Giờ mới làm đơn đã trả tiền nằm ngoài giờ: bị chặn', r.status === 409 && code(r) === 'BOOKINGS_OUTSIDE_HOURS', JSON.stringify(r.data));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { openTime: '21:30' } });
  check('Đổi giờ mở cửa muộn hơn đơn đã đặt: bị chặn', r.status === 409 && code(r) === 'BOOKINGS_OUTSIDE_HOURS');
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { address: '99 Chỗ Khác, TP.HCM' } });
  check('Đổi địa chỉ khi khách đã có vé: bị chặn', r.status === 409 && code(r) === 'ADDRESS_HAS_BOOKINGS');
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { address: '2 Đường Mới, TP.HCM' } });
  check('Gửi lại đúng địa chỉ cũ: không tính là đổi', r.status === 200);
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { name: `Cơ sở thử ${stamp}` } });
  check('Đổi tên vẫn được khi có đơn', r.status === 200);
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '23:30' } });
  check('Mở rộng giờ vẫn được khi đơn tương lai còn nằm trong giờ', r.status === 200);
  const priced = (await call(`/bookings/${b1.data.booking.bookingCode}`, { token: k1 })).data.booking;
  check('Đơn đã đặt giữ nguyên giá', Number(priced.totalAmount) === Number(b1.data.booking.totalAmount));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { isActive: false } });
  check('Tạm ngừng khi còn đơn sắp tới: bị chặn', r.status === 409 && code(r) === 'VENUE_HAS_BOOKINGS');
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Kiểm tra xóa liệt kê: đang hoạt động, còn đơn', ['VENUE_ACTIVE', 'HAS_BOOKINGS'].every((c) => blockerCodes(r).includes(c)), JSON.stringify(blockerCodes(r)));
  r = await call(`/venues/${V.id}`, { method: 'DELETE', token: admin, body: { confirmName: `Cơ sở thử ${stamp}` } });
  check('Xóa khi còn đơn: bị chặn, trả danh sách việc cần xử lý', r.status === 409 && code(r) === 'VENUE_DELETE_BLOCKED' && blockerCodes(r).includes('HAS_BOOKINGS'));

  console.log('\n--- Hôm nay còn khách chưa chơi xong');
  const nowMin = vnNow().getUTCHours() * 60 + vnNow().getUTCMinutes();
  const todayStart = Math.ceil((nowMin + 1) / 30) * 30;
  if (todayStart + 60 <= 23 * 60) {
    const k2 = await customer();
    const t = await book(k2, C2, day(0), hm(todayStart), hm(todayStart + 60));
    r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '23:00' } });
    check('Đổi giờ khi hôm nay còn đơn chưa chơi xong: bị chặn dù giờ mới vẫn phủ đơn', t.status === 201 && r.status === 409 && code(r) === 'TODAY_HAS_BOOKINGS', `${t.status} ${JSON.stringify(r.data)}`);
    await call(`/bookings/${t.data.booking.bookingCode}/cancel`, { method: 'POST', token: k2, body: { acceptPolicy: true } });
    r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { closeTime: '23:00' } });
    check('Khách hủy đơn hôm nay: đổi giờ được', r.status === 200, JSON.stringify(r.data));
  } else {
    console.log('BỎ QUA đơn hôm nay: đã quá muộn trong ngày để đặt thử');
  }

  console.log('\n--- Xử lý từng việc dang dở trước khi xóa');
  // Khách hủy đơn đã trả tiền: chờ hoàn tiền
  await call(`/bookings/${b1.data.booking.bookingCode}/cancel`, { method: 'POST', token: k1, body: { acceptPolicy: true, refund: { method: 'TRANSFER', accountName: 'KHACH THU', accountNo: '0123456789', bankBin: '970436' } } });
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { isActive: false } });
  check('Hết đơn sắp tới: tạm ngừng được', r.status === 200, JSON.stringify(r.data));
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Còn đơn chờ hoàn tiền: chưa cho xóa', blockerCodes(r).includes('REFUND_PENDING') && !blockerCodes(r).includes('VENUE_ACTIVE'), JSON.stringify(blockerCodes(r)));
  // Quản lý đã chuyển tiền cho khách (giả lập bước của quản lý cơ sở)
  await db.query("UPDATE bookings SET payment_status = 'REFUNDED', refunded_at = NOW() WHERE booking_code = ?", [b1.data.booking.bookingCode]);

  // Thanh toán chưa có kết quả: đơn giữ chỗ đã hết ô nhưng ngân hàng chưa báo về
  const [[pend]] = await db.query("SELECT id FROM bookings WHERE venue_id = ? AND payment_status = 'CANCELLED' LIMIT 1", [V.id]);
  await db.query("UPDATE bookings SET payment_status = 'PENDING_PAYMENT', created_at = NOW() WHERE id = ?", [pend.id]);
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Khoản thanh toán trong 24 giờ chưa có kết quả: chưa cho xóa', blockerCodes(r).includes('PAYMENT_WAITING'), JSON.stringify(blockerCodes(r)));
  await db.query("UPDATE bookings SET payment_status = 'CANCELLED', created_at = NOW() - INTERVAL 2 DAY WHERE id = ?", [pend.id]);

  // Nhân viên: tài khoản còn thuộc cơ sở, đang trong ca, lương tháng trước chưa trả
  const staff = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Lễ Tân Thử', email: `letan${stamp}@pickleball.vn`, phone: `036${stamp}9`.slice(0, 10), role: 'STAFF', venueId: V.id } });
  const staffId = staff.data?.user?.id;
  check('Tạo lễ tân cho cơ sở thử', Boolean(staffId), JSON.stringify(staff.data));
  await db.query('INSERT INTO attendance_records (venue_id, user_id, clock_in) VALUES (?, ?, NOW() - INTERVAL 40 DAY - INTERVAL 2 HOUR)', [V.id, staffId]);
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Nhân viên đang trong ca, còn tài khoản thuộc cơ sở, lương chưa trả: đều được liệt kê', ['STAFF_ON_DUTY', 'STAFF_ASSIGNED', 'PAYROLL_UNPAID'].every((c) => blockerCodes(r).includes(c)), JSON.stringify(blockerCodes(r)));
  await db.query('UPDATE attendance_records SET clock_out = clock_in + INTERVAL 2 HOUR WHERE venue_id = ? AND user_id = ?', [V.id, staffId]);
  const [[att]] = await db.query("SELECT DATE_FORMAT(clock_in, '%Y-%m') AS m FROM attendance_records WHERE venue_id = ? LIMIT 1", [V.id]);
  await db.query("INSERT INTO payroll_periods (venue_id, period_month, standard_days, status, created_by) VALUES (?, ?, 26, 'APPROVED', 1)", [V.id, att.m]);
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Bảng lương mới duyệt, chưa chi: vẫn chặn', blockerCodes(r).includes('PAYROLL_UNPAID') && !blockerCodes(r).includes('STAFF_ON_DUTY'));
  await db.query("UPDATE payroll_periods SET status = 'PAID', paid_at = NOW() WHERE venue_id = ?", [V.id]);
  await call(`/admin/users/${staffId}`, { method: 'PATCH', token: admin, body: { isActive: false } });
  r = await call(`/venues/${V.id}/delete-check`, { token: admin });
  check('Xử lý xong mọi việc: không còn mục chặn, báo sẽ giữ lịch sử', r.status === 200 && r.data.blockers.length === 0 && r.data.keepsHistory === true, JSON.stringify(r.data));

  console.log('\n--- Xóa cơ sở đã có giao dịch: lưu trữ');
  r = await call(`/venues/${V.id}`, { method: 'DELETE', token: admin, body: { confirmName: 'Cơ sở khác' } });
  check('Gõ sai tên cơ sở: không xóa', r.status === 400 && code(r) === 'CONFIRM_NAME_MISMATCH');
  // Gán quản lý trước khi xóa để kiểm tra quản lý được gỡ ra
  const mgr = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Quản Lý Thử', email: `quanly${stamp}@pickleball.vn`, phone: `037${stamp}8`.slice(0, 10), role: 'MANAGER', venueId: V.id } });
  await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { managerId: mgr.data.user.id } });
  r = await call(`/venues/${V.id}`, { method: 'DELETE', token: admin, body: { confirmName: `Cơ sở thử ${stamp}` } });
  check('Xóa thành công ở dạng lưu trữ', r.status === 200 && r.data.mode === 'ARCHIVED', JSON.stringify(r.data));
  const [[vrow]] = await db.query('SELECT is_active, deleted_at, manager_id FROM venues WHERE id = ?', [V.id]);
  const [[mrow]] = await db.query('SELECT venue_id FROM users WHERE id = ?', [mgr.data.user.id]);
  check('Cơ sở ẩn, gỡ quản lý khỏi cơ sở', vrow.deleted_at && !vrow.is_active && vrow.manager_id === null && mrow.venue_id === null);
  const [[kept]] = await db.query('SELECT (SELECT COUNT(*) FROM bookings WHERE venue_id = ?) AS b, (SELECT COUNT(*) FROM invoices WHERE venue_id = ?) AS i, (SELECT COUNT(*) FROM courts WHERE venue_id = ?) AS c', [V.id, V.id, V.id]);
  check('Đơn, hóa đơn, sân vẫn còn trong CSDL', kept.b > 0 && kept.i > 0 && kept.c === 4, JSON.stringify(kept));
  const adminList = (await call('/admin/venues', { token: admin })).data.venues;
  const withDeleted = (await call('/admin/venues?includeDeleted=true', { token: admin })).data.venues;
  const publicList = (await call('/venues')).data.venues;
  check('Danh sách quản trị và trang khách không còn cơ sở đã xóa', !adminList.some((v) => v.id === V.id) && !publicList.some((v) => v.id === V.id) && withDeleted.some((v) => v.id === V.id && v.deletedAt));
  const k3 = await customer();
  r = await book(k3, C3, day(3), '09:00', '10:00');
  check('Không đặt được sân của cơ sở đã xóa', r.status >= 400 && r.status < 500, `${r.status} ${code(r)}`);
  const mine = (await call('/bookings/my', { token: k1 })).data.bookings;
  check('Khách vẫn xem được đơn cũ tại cơ sở đã xóa', mine.some((b) => b.bookingCode === b1.data.booking.bookingCode && b.venueName));
  r = await call(`/venues/${V.id}`, { method: 'PATCH', token: admin, body: { name: 'Sửa sau khi xóa' } });
  check('Không sửa được cơ sở đã xóa', r.status === 409 && code(r) === 'VENUE_DELETED');
  r = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Lễ Tân Muộn', email: `muon${stamp}@pickleball.vn`, phone: `038${stamp}7`.slice(0, 10), role: 'STAFF', venueId: V.id } });
  check('Không gán nhân viên mới vào cơ sở đã xóa', r.status === 404);

  console.log('\n--- Khôi phục');
  r = await call(`/venues/${V.id}/restore`, { method: 'POST', token: admin });
  check('Khôi phục: quay lại ở trạng thái tạm ngừng', r.status === 200 && r.data.venue.deletedAt === null && r.data.venue.isActive === false);
  r = await call(`/venues/${V.id}/restore`, { method: 'POST', token: admin });
  check('Khôi phục lần hai: báo chưa bị xóa', r.status === 409);
  r = await call(`/venues/${V.id}`, { method: 'DELETE', token: admin, body: { confirmName: `Cơ sở thử ${stamp}` } });
  check('Xóa lại được', r.status === 200 && r.data.mode === 'ARCHIVED');

  console.log('\n--- Xóa hẳn cơ sở chưa từng có giao dịch');
  const { venue: W, courts: [W1] } = await makeVenue(admin, `Cơ sở tạo nhầm ${stamp}`, 1);
  r = await call(`/venues/${W.id}`, { method: 'DELETE', token: admin, body: { confirmName: W.name } });
  check('Đang hoạt động: phải tạm ngừng trước', r.status === 409 && blockerCodes(r).includes('VENUE_ACTIVE'));
  await call(`/venues/${W.id}`, { method: 'PATCH', token: admin, body: { isActive: false } });
  r = await call(`/venues/${W.id}/delete-check`, { token: admin });
  check('Kiểm tra: không chặn, báo xóa hẳn', r.data.blockers.length === 0 && r.data.keepsHistory === false);
  r = await call(`/venues/${W.id}`, { method: 'DELETE', token: admin, body: { confirmName: W.name } });
  check('Xóa hẳn cơ sở, sân, bảng giá', r.status === 200 && r.data.mode === 'DELETED', JSON.stringify(r.data));
  check('Cơ sở và sân không còn', (await call(`/venues/${W.id}`)).status === 404 && (await call(`/courts/${W1}`)).status === 404);
  const [[log]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'DELETE_VENUE' AND entity_id = ?", [W.id]);
  check('Nhật ký hoạt động ghi lại việc xóa', Number(log.n) === 1);

  await db.end();
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
