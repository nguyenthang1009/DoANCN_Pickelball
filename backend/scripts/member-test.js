// Kiểm thử xung đột đồng thời (xếp ca đủ người, vào ca, đặt sân, giao món), số người chơi và phụ thu, tham số vận hành,
// trang cá nhân, sân yêu thích, đánh giá và kiểm duyệt, gọi món khi đang chơi.
// Chạy trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/member-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');
const { putOnDuty } = require('./lib/duty');

const BASE = process.argv[2] || 'http://localhost:3000/api';
const ORIGIN = BASE.replace(/\/api$/, '');
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code} ${r.data?.error?.message ?? ''}`);
async function call(path, { method = 'GET', body, token, raw, type } = {}) {
  const headers = { ...(token && { Authorization: `Bearer ${token}` }), ...(raw ? { 'Content-Type': type } : body ? { 'Content-Type': 'application/json' } : {}) };
  const res = await fetch(`${BASE}${path}`, { method, headers, body: raw ?? (body && JSON.stringify(body)) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (identifier, password = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier, password } })).data?.token;
const vnNow = () => new Date(Date.now() + 7 * 3600e3);
const vnDate = (offsetDays = 0) => new Date(vnNow().getTime() + offsetDays * 86400e3).toISOString().slice(0, 10);
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, staff, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'staff.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));
  const stamp = Date.now() % 1e6;
  const reg = await call('/auth/register', { method: 'POST', body: { fullName: 'Khách Thứ Hai', email: `member${stamp}@test.vn`, phone: `08${String(stamp).padStart(8, '0')}`, password: 'matkhau123' } });
  const customer2 = reg.data.token;
  // Dời một đơn đã thanh toán về khung giờ mong muốn (giả lập đã chơi xong hoặc đang chơi)
  const moveBooking = async (code, date, startMin, checkedIn = true) => {
    const [slots] = await db.query('SELECT id FROM booking_slots WHERE booking_id = (SELECT id FROM bookings WHERE booking_code = ?) ORDER BY start_time', [code]);
    await db.query(`UPDATE bookings SET booking_date = ?${checkedIn ? ", checkin_status = 'CHECKED_IN', checked_in_at = NOW()" : ''} WHERE booking_code = ?`, [date, code]);
    for (const [k, s] of slots.entries()) await db.query('UPDATE booking_slots SET booking_date = ?, start_time = ?, end_time = ? WHERE id = ?', [date, hm(startMin + k * 30), hm(startMin + k * 30 + 30), s.id]);
  };
  const paidBooking = async (token, body) => {
    const r = await call('/bookings', { method: 'POST', token, body });
    if (r.status !== 201) throw new Error(`Không tạo được đơn: ${JSON.stringify(r.data)}`);
    await call(`/payments/mock/${r.data.booking.bookingCode}/pay`, { method: 'POST', token });
    return r.data.booking;
  };

  console.log('\n--- Xếp ca đủ người: hai người cùng xếp một lúc');
  const tpl = await call('/shifts/templates', { method: 'POST', token: admin, body: { name: 'Ca một người', start: '05:00', end: '06:00', staffNeeded: 1, venueId: 1 } });
  check('Tạo mẫu ca cần 1 người', tpl.status === 200 && tpl.data.templates.find((t) => t.name === 'Ca một người')?.staffNeeded === 1, JSON.stringify(tpl.data).slice(0, 200));
  const oneId = tpl.data.templates.find((t) => t.name === 'Ca một người').id;
  const day = vnDate(2);
  const race = await Promise.all([
    call('/shifts/schedule', { method: 'POST', token: manager, body: { userId: 3, workDate: day, templateId: oneId } }),
    call('/shifts/schedule', { method: 'POST', token: admin, body: { userId: 2, workDate: day, templateId: oneId } }),
  ]);
  const ok = race.filter((r) => r.status === 200).length;
  check('Hai người xếp cùng lúc vào ca 1 người: đúng 1 thành công', ok === 1 && race.some((r) => r.data?.error?.code === 'SHIFT_FULL'), JSON.stringify(race.map((r) => r.data)));
  const [[cnt]] = await db.query('SELECT COUNT(*) AS n FROM shift_assignments WHERE template_id = ? AND work_date = ?', [oneId, day]);
  check('CSDL chỉ có 1 người trong ca', cnt.n === 1);
  const raise = await call(`/shifts/templates/${oneId}`, { method: 'PUT', token: admin, body: { name: 'Ca một người', start: '05:00', end: '06:00', staffNeeded: 2 } });
  check('Tăng số người cần lên 2 thì xếp thêm được', raise.status === 200 && (await call('/shifts/schedule', { method: 'POST', token: admin, body: { userId: race[0].status === 200 ? 2 : 3, workDate: day, templateId: oneId } })).status === 200);
  expectError('Giảm số người cần thấp hơn số đã xếp bị chặn', await call(`/shifts/templates/${oneId}`, { method: 'PUT', token: admin, body: { name: 'Ca một người', start: '05:00', end: '06:00', staffNeeded: 1 } }), 409, 'SHIFT_OVER_CAPACITY');
  expectError('Số người cần ngoài 1-20 bị từ chối', await call('/shifts/templates', { method: 'POST', token: manager, body: { name: 'Ca sai', start: '07:00', end: '08:00', staffNeeded: 0 } }), 400, 'VALIDATION_ERROR');

  console.log('\n--- Vào ca cùng lúc: chỉ người được xếp mới vào được');
  const hour = vnNow().getUTCHours();
  const live = await call('/shifts/templates', { method: 'POST', token: admin, body: { name: 'Ca trực một mình', start: hm(hour * 60).slice(0, 5), end: hm(((hour + 3) % 24) * 60).slice(0, 5), staffNeeded: 1, venueId: 1 } });
  const liveId = live.data.templates.find((t) => t.name === 'Ca trực một mình').id;
  await call('/shifts/schedule', { method: 'POST', token: manager, body: { userId: 3, workDate: vnDate(0), templateId: liveId } });
  expectError('Ca trực một mình đã đủ người thì không xếp thêm quản lý', await call('/shifts/schedule', { method: 'POST', token: admin, body: { userId: 2, workDate: vnDate(0), templateId: liveId } }), 409, 'SHIFT_FULL');
  const punch = await Promise.all([call('/shifts/me/clock-in', { method: 'POST', token: staff }), call('/shifts/me/clock-in', { method: 'POST', token: manager })]);
  check('Lễ tân (được xếp) vào ca được', punch[0].status === 200, JSON.stringify(punch[0].data).slice(0, 150));
  check('Quản lý (không được xếp) bấm cùng lúc bị chặn', punch[1].data?.error?.code === 'NO_ASSIGNED_SHIFT', JSON.stringify(punch[1].data));

  console.log('\n--- Đặt sân cùng lúc: khách online và lễ tân tại quầy');
  const slotBody = { courtId: 2, date: vnDate(4), start: '06:00', end: '07:00' };
  const both = await Promise.all([
    call('/bookings', { method: 'POST', token: customer, body: slotBody }),
    call('/bookings', { method: 'POST', token: staff, body: { ...slotBody, guestName: 'Khách quầy', guestPhone: '0912000999', paymentMethod: 'CASH' } }),
    call('/bookings', { method: 'POST', token: customer2, body: slotBody }),
  ]);
  check('Ba người bấm cùng một ô: đúng 1 thành công, còn lại báo đã có người', both.filter((r) => r.status === 201).length === 1 && both.filter((r) => r.data?.error?.code === 'SLOT_TAKEN').length === 2, JSON.stringify(both.map((r) => r.status)));

  console.log('\n--- Số người chơi và phụ thu');
  const four = await paidBooking(customer, { courtId: 1, date: vnDate(5), start: '08:00', end: '10:00' });
  check('Mặc định 4 người, không phụ thu', four.playerCount === 4 && four.extraPlayerAmount === 0);
  const six = await call('/bookings', { method: 'POST', token: customer, body: { courtId: 1, date: vnDate(5), start: '10:00', end: '12:00', playerCount: 6 } });
  check('6 người chơi 2 giờ: phụ thu 2 × 20.000 × 2 = 80.000đ', six.data.booking.extraPlayerAmount === 80000 && six.data.booking.totalCourtAmount === six.data.booking.courtRentAmount + 80000, JSON.stringify(six.data.booking).slice(0, 300));
  expectError('7 người bị từ chối', await call('/bookings', { method: 'POST', token: customer, body: { courtId: 1, date: vnDate(5), start: '14:00', end: '15:00', playerCount: 7 } }), 400, 'INVALID_PLAYER_COUNT');
  await call(`/payments/mock/${six.data.booking.bookingCode}/pay`, { method: 'POST', token: customer });
  const [lines] = await db.query('SELECT l.description, l.gross_amount FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN bookings b ON b.id = i.booking_id WHERE b.booking_code = ?', [six.data.booking.bookingCode]);
  check('Hóa đơn tách dòng phụ thu, tổng khớp tiền khách trả', lines.some((l) => l.description.startsWith('Phụ thu') && l.gross_amount === 80000) && lines.reduce((s, l) => s + l.gross_amount, 0) === six.data.booking.totalAmount, JSON.stringify(lines));
  const posSix = await call('/bookings', { method: 'POST', token: staff, body: { courtId: 1, date: vnDate(5), start: '15:00', end: '16:00', playerCount: 5, guestName: 'Nhóm năm người', guestPhone: '0912333444', paymentMethod: 'CASH' } });
  check('Tại quầy: 5 người 1 giờ phụ thu 20.000đ', posSix.status === 201 && posSix.data.booking.extraPlayerAmount === 20000, JSON.stringify(posSix.data).slice(0, 200));

  console.log('\n--- Tham số vận hành');
  expectError('Quản lý không chỉnh tham số vận hành', await call('/admin/configs', { method: 'PUT', token: manager, body: { changes: { EXTRA_PLAYER_FEE_PER_HOUR: 30000 } } }), 403, 'FORBIDDEN');
  expectError('Phụ thu lẻ bước bị từ chối', await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { EXTRA_PLAYER_FEE_PER_HOUR: 25001 } } }), 400, 'VALIDATION_ERROR');
  expectError('Số người gồm trong giá lớn hơn tối đa bị từ chối', await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { INCLUDED_PLAYERS: 8 } } }), 400, 'VALIDATION_ERROR');
  expectError('Khóa lạ không chỉnh được', await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { JWT_SECRET: 1 } } }), 400, 'VALIDATION_ERROR');
  const cfg = await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { EXTRA_PLAYER_FEE_PER_HOUR: 30000 } } });
  check('Admin đổi phụ thu thành 30.000đ', cfg.status === 200 && cfg.data.configs.find((c) => c.key === 'EXTRA_PLAYER_FEE_PER_HOUR').value === 30000);
  const avail = await call(`/venues/1/availability?date=${vnDate(1)}`);
  check('Màn đặt sân nhận ngay phụ thu mới', avail.data.limits.extraPlayerFeePerHour === 30000 && avail.data.limits.maxPlayers === 6);
  const [[logCfg]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'UPDATE_CONFIG'");
  check('Đổi tham số có ghi nhật ký', logCfg.n === 1);
  await call('/admin/configs', { method: 'PUT', token: admin, body: { changes: { EXTRA_PLAYER_FEE_PER_HOUR: 20000 } } });

  console.log('\n--- Trang cá nhân, sân yêu thích');
  const prof = await call('/account/profile', { token: customer });
  check('Trang cá nhân có thống kê 12 tháng', prof.status === 200 && prof.data.stats.months.length === 12 && prof.data.stats.bookings >= 2, JSON.stringify(prof.data.stats).slice(0, 200));
  expectError('Số điện thoại sai bị từ chối', await call('/account/profile', { method: 'PATCH', token: customer, body: { phone: '123' } }), 400, 'VALIDATION_ERROR');
  expectError('Số điện thoại trùng người khác bị từ chối', await call('/account/profile', { method: 'PATCH', token: customer, body: { phone: '0901000003' } }), 409, 'DUPLICATE_ACCOUNT');
  check('Đổi họ tên', (await call('/account/profile', { method: 'PATCH', token: customer, body: { fullName: 'Phạm Khách Hàng' } })).data.user.fullName === 'Phạm Khách Hàng');
  expectError('Ảnh giả bị từ chối', await call('/account/avatar', { method: 'PUT', token: customer, raw: Buffer.from('<svg onload=alert(1)>'), type: 'image/png' }), 415, 'UNSUPPORTED_IMAGE');
  const av = await call('/account/avatar', { method: 'PUT', token: customer, raw: PNG, type: 'image/png' });
  check('Đổi ảnh đại diện', av.status === 200 && av.data.user.avatarUrl?.startsWith('/uploads/avatars/'));
  check('Ảnh đại diện mở được', (await fetch(`${ORIGIN}${av.data.user.avatarUrl}`)).status === 200);
  check('Gỡ ảnh đại diện', (await call('/account/avatar', { method: 'DELETE', token: customer })).data.user.avatarUrl === null);
  const fav = await call('/account/favorites/2', { method: 'PUT', token: customer });
  check('Lưu sân yêu thích', fav.status === 200 && fav.data.favorites.some((f) => f.courtId === 2));
  check('Lưu lại lần nữa không bị trùng', (await call('/account/favorites/2', { method: 'PUT', token: customer })).data.favorites.filter((f) => f.courtId === 2).length === 1);
  expectError('Sân không tồn tại', await call('/account/favorites/999', { method: 'PUT', token: customer }), 404, 'COURT_NOT_FOUND');
  expectError('Nhân sự không dùng sân yêu thích', await call('/account/favorites/2', { method: 'PUT', token: staff }), 403, 'FORBIDDEN');
  check('Bỏ sân yêu thích', (await call('/account/favorites/2', { method: 'DELETE', token: customer })).data.favorites.length === 0);

  console.log('\n--- Đánh giá sau buổi chơi');
  const played = await paidBooking(customer, { courtId: 1, date: vnDate(6), start: '08:00', end: '09:00' });
  const notYet = await paidBooking(customer, { courtId: 1, date: vnDate(6), start: '09:00', end: '10:00' });
  const skipped = await paidBooking(customer, { courtId: 1, date: vnDate(6), start: '10:00', end: '11:00' });
  await moveBooking(played.bookingCode, vnDate(-1), 8 * 60);
  await moveBooking(skipped.bookingCode, vnDate(-1), 10 * 60);
  const pending = await call('/reviews/pending', { token: customer });
  check('Buổi đã chơi xong hiện trong danh sách chờ đánh giá', pending.data.pending.some((p) => p.bookingCode === played.bookingCode) && !pending.data.pending.some((p) => p.bookingCode === notYet.bookingCode));
  expectError('Buổi chưa chơi không đánh giá được', await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: notYet.bookingCode, rating: 5 } }), 409, 'NOT_REVIEWABLE');
  expectError('Nhận xét có đường link bị từ chối', await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: played.bookingCode, rating: 5, comment: 'Vào www.quangcao.com nhé' } }), 400, 'VALIDATION_ERROR');
  expectError('Sao ngoài 1-5 bị từ chối', await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: played.bookingCode, rating: 6 } }), 400, 'VALIDATION_ERROR');
  expectError('Khách khác không đánh giá hộ được', await call('/reviews', { method: 'POST', token: customer2, body: { bookingCode: played.bookingCode, rating: 1 } }), 409, 'NOT_REVIEWABLE');
  const created = await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: played.bookingCode, rating: 5, courtRating: 5, serviceRating: 4, comment: 'Sân đẹp, đèn sáng, lễ tân nhiệt tình' } });
  check('Khách đánh giá 5 sao', created.status === 201 && created.data.review.author === 'Hàng P.', JSON.stringify(created.data).slice(0, 200));
  expectError('Đánh giá lần hai cùng buổi bị chặn', await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: played.bookingCode, rating: 4 } }), 409, 'ALREADY_REVIEWED');
  check('Bỏ qua buổi khác', (await call(`/reviews/skip/${skipped.bookingCode}`, { method: 'POST', token: customer })).status === 200);
  check('Bỏ qua thì không nhắc nữa', !(await call('/reviews/pending', { token: customer })).data.pending.some((p) => p.bookingCode === skipped.bookingCode));
  const hl = await call('/reviews/highlights');
  check('Trang chủ hiện đánh giá tích cực, ẩn tên đầy đủ', hl.data.reviews.some((r) => r.id === created.data.review.id && r.author === 'Hàng P.' && r.customerPhone === undefined));
  const dist = hl.data.distribution;
  check('Trang chủ kèm số lượt theo từng mức sao', dist.map((d) => d.stars).join() === '5,4,3,2,1' && dist.reduce((n, d) => n + d.count, 0) === hl.data.total, JSON.stringify(dist));
  await db.query("UPDATE reviews SET rating = 4, comment = 'Ổn' WHERE id = ?", [created.data.review.id]);
  check('Đánh giá 4 sao nhận xét ngắn vẫn hiện ở trang chủ', (await call('/reviews/highlights')).data.reviews.some((r) => r.id === created.data.review.id && r.rating === 4));
  await db.query("UPDATE reviews SET rating = 3 WHERE id = ?", [created.data.review.id]);
  check('Đánh giá 3 sao không hiện ở trang chủ', !(await call('/reviews/highlights')).data.reviews.some((r) => r.id === created.data.review.id));
  await db.query('UPDATE reviews SET rating = 5, comment = ? WHERE id = ?', [created.data.review.comment, created.data.review.id]);
  const rid = created.data.review.id;
  expectError('Lễ tân không quản lý đánh giá', await call('/reviews/manage', { token: staff }), 403, 'FORBIDDEN');
  const rep = await call(`/reviews/${rid}/reply`, { method: 'PATCH', token: manager, body: { reply: 'Cảm ơn bạn, hẹn gặp lại!' } });
  check('Quản lý trả lời công khai', rep.status === 200 && rep.data.review.reply === 'Cảm ơn bạn, hẹn gặp lại!');
  expectError('Ẩn phải có lý do', await call(`/reviews/${rid}/hide`, { method: 'POST', token: manager, body: { reason: '' } }), 400, 'VALIDATION_ERROR');
  const temp = await call(`/reviews/${rid}/hide`, { method: 'POST', token: manager, body: { reason: 'Kiểm tra nghi spam' } });
  check('Quản lý chỉ tạm ẩn (chờ Admin)', temp.data.review.status === 'PENDING_REVIEW');
  check('Đánh giá tạm ẩn không còn trên trang chủ', !(await call('/reviews/highlights')).data.reviews.some((r) => r.id === rid));
  check('Quản lý gỡ được lệnh tạm ẩn của mình', (await call(`/reviews/${rid}/restore`, { method: 'POST', token: manager })).data.review.status === 'VISIBLE');
  check('Admin ẩn hẳn', (await call(`/reviews/${rid}/hide`, { method: 'POST', token: admin, body: { reason: 'Vi phạm tiêu chuẩn' } })).data.review.status === 'HIDDEN');
  expectError('Quản lý không hiện lại đánh giá Admin đã ẩn', await call(`/reviews/${rid}/restore`, { method: 'POST', token: manager }), 403, 'FORBIDDEN');
  check('Admin hiện lại', (await call(`/reviews/${rid}/restore`, { method: 'POST', token: admin })).data.review.status === 'VISIBLE');
  expectError('Quản lý không khóa quyền đánh giá', await call('/reviews/users/4/right', { method: 'PATCH', token: manager, body: { canReview: false, reason: 'Thử khóa' } }), 403, 'FORBIDDEN');
  const lock = await call('/reviews/users/4/right', { method: 'PATCH', token: admin, body: { canReview: false, reason: 'Nhiều lần vi phạm', hideAll: true } });
  check('Admin khóa quyền đánh giá, ẩn luôn đánh giá đang hiện', lock.status === 200 && lock.data.hiddenReviews === 1);
  await moveBooking(notYet.bookingCode, vnDate(-1), 9 * 60);
  expectError('Tài khoản bị khóa không đánh giá được', await call('/reviews', { method: 'POST', token: customer, body: { bookingCode: notYet.bookingCode, rating: 5 } }), 403, 'REVIEW_LOCKED');
  check('Admin mở lại quyền', (await call('/reviews/users/4/right', { method: 'PATCH', token: admin, body: { canReview: true } })).data.canReview === true);
  const summary = await call('/reviews/venues/1');
  check('Tổng hợp đánh giá cơ sở chỉ tính đánh giá đang hiện', summary.status === 200 && summary.data.total === 0);
  const [[auditReview]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type IN ('REVIEW_REPLY','REVIEW_HIDE_TEMP','REVIEW_HIDE','REVIEW_RESTORE','LOCK_REVIEW_RIGHT','UNLOCK_REVIEW_RIGHT')");
  check('Mọi thao tác kiểm duyệt có nhật ký (trả lời, tạm ẩn, gỡ, ẩn, hiện lại, khóa, mở)', auditReview.n === 7, `-> ${auditReview.n}`);

  console.log('\n--- Gọi món khi đang chơi');
  const playing = await paidBooking(customer, { courtId: 3, date: vnDate(7), start: '08:00', end: '09:00' });
  const nowMin = vnNow().getUTCHours() * 60 + vnNow().getUTCMinutes();
  const startMin = Math.floor(nowMin / 30) * 30;
  if (startMin + 60 >= 24 * 60) {
    console.log('Bỏ qua phần gọi món vì gần nửa đêm');
  } else {
    expectError('Chưa nhận sân thì chưa gọi món được', await call(`/bookings/${playing.bookingCode}/requests`, { method: 'POST', token: customer, body: { items: [{ serviceId: 1, quantity: 1 }] } }), 409, 'NOT_PLAYING');
    await moveBooking(playing.bookingCode, vnDate(0), startMin);
    const menu = await call(`/bookings/${playing.bookingCode}/menu`, { token: customer });
    check('Đang chơi: thấy thực đơn và được gọi', menu.data.canOrder === true && menu.data.items.length > 0);
    expectError('Khách khác không gọi món trên đơn này', await call(`/bookings/${playing.bookingCode}/requests`, { method: 'POST', token: customer2, body: { items: [{ serviceId: 1, quantity: 1 }] } }), 404, 'BOOKING_NOT_FOUND');
    expectError('Món của cơ sở khác bị từ chối', await call(`/bookings/${playing.bookingCode}/requests`, { method: 'POST', token: customer, body: { items: [{ serviceId: 5, quantity: 1 }] } }), 400, 'VALIDATION_ERROR');
    const r1 = await call(`/bookings/${playing.bookingCode}/requests`, { method: 'POST', token: customer, body: { items: [{ serviceId: 1, quantity: 2 }, { serviceId: 3, quantity: 1 }], note: 'Nước lạnh' } });
    check('Gửi đơn gọi món', r1.status === 201 && r1.data.request.status === 'PENDING' && r1.data.request.items.length === 2, JSON.stringify(r1.data).slice(0, 200));
    const burst = await Promise.all([1, 2, 3].map(() => call(`/bookings/${playing.bookingCode}/requests`, { method: 'POST', token: customer, body: { items: [{ serviceId: 2, quantity: 1 }] } })));
    check('Bấm gửi dồn dập: tối đa 3 đơn chờ, đơn thừa bị chặn', burst.filter((r) => r.status === 201).length === 2 && burst.some((r) => r.data?.error?.code === 'TOO_MANY_PENDING'), JSON.stringify(burst.map((r) => r.status)));
    const venueList = await call('/venues/1/service-requests', { token: staff });
    check('Lễ tân thấy đơn chờ giao', venueList.data.requests.filter((r) => r.status === 'PENDING').length === 3);
    // Lễ tân đang trong ca (từ phần vào ca ở trên); quản lý chưa vào ca
    expectError('Quản lý chưa vào ca không giao được', await call(`/service-requests/${r1.data.request.id}/deliver`, { method: 'POST', token: manager, body: { paymentMethod: 'CASH' } }), 403, 'NOT_ON_DUTY');
    await putOnDuty(BASE, { assignerToken: admin, userId: 2, userToken: manager, venueId: 1 });
    const two = await Promise.all([
      call(`/service-requests/${r1.data.request.id}/deliver`, { method: 'POST', token: staff, body: { paymentMethod: 'CASH' } }),
      call(`/service-requests/${r1.data.request.id}/deliver`, { method: 'POST', token: manager, body: { paymentMethod: 'VIETQR' } }),
    ]);
    check('Hai người cùng bấm giao một đơn: chỉ 1 lần ghi tiền', two.filter((r) => r.status === 200).length === 1 && two.some((r) => r.data?.error?.code === 'REQUEST_HANDLED'), JSON.stringify(two.map((r) => r.data?.error?.code ?? r.status)));
    const [[order]] = await db.query('SELECT o.total_service_amount, (SELECT COUNT(*) FROM invoices i WHERE i.service_order_id = o.id) AS inv FROM service_requests q JOIN service_orders o ON o.id = q.service_order_id WHERE q.id = ?', [r1.data.request.id]);
    check('Giao xong thành hóa đơn bán hàng đúng tiền', order && order.total_service_amount === r1.data.request.totalAmount && order.inv === 1, JSON.stringify(order));
    expectError('Khách không hủy được đơn đã giao', await call(`/service-requests/${r1.data.request.id}/cancel`, { method: 'POST', token: customer }), 409, 'REQUEST_HANDLED');
    const pend = (await call(`/bookings/${playing.bookingCode}/requests`, { token: customer })).data.requests.filter((r) => r.status === 'PENDING');
    expectError('Từ chối phải có lý do', await call(`/service-requests/${pend[0].id}/reject`, { method: 'POST', token: staff, body: {} }), 400, 'VALIDATION_ERROR');
    check('Lễ tân từ chối kèm lý do', (await call(`/service-requests/${pend[0].id}/reject`, { method: 'POST', token: staff, body: { reason: 'Hết hàng' } })).data.request.status === 'REJECTED');
    check('Khách hủy đơn chưa giao', (await call(`/service-requests/${pend[1].id}/cancel`, { method: 'POST', token: customer })).data.request.status === 'CANCELLED');
    expectError('Khách không dùng được API giao món', await call(`/service-requests/${pend[1].id}/deliver`, { method: 'POST', token: customer, body: { paymentMethod: 'CASH' } }), 403, 'FORBIDDEN');
    const [[acts]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type IN ('DELIVER_ONLINE_ORDER', 'REJECT_ONLINE_ORDER')");
    check('Giao, từ chối món có nhật ký', acts.n === 2);
  }

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
