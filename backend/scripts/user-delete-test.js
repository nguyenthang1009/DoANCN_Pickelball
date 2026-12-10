// Kiểm tra Admin xóa vĩnh viễn tài khoản: tài khoản chưa dùng thì xóa hẳn, tài khoản đã có chứng từ thì xóa thông tin cá nhân
// và giữ nguyên đơn, hóa đơn, sổ cái, lương, nhật ký. Còn việc dang dở (đơn, hoàn tiền, ca, lương) thì bị chặn.
// Gồm cả thao tác cùng lúc: khách đặt sân đúng lúc bị xóa, hai Admin xóa hoặc khóa nhau.
// Chạy trên CSDL thử, server bật SKIP_EMAIL_VERIFY=true và không cấu hình SMTP:
//   DB_NAME=pickleball_booking_e2e node scripts/user-delete-test.js http://localhost:3999/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');

const BASE = process.argv[2] || 'http://localhost:3000/api';
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name}`, typeof detail === 'string' ? detail : JSON.stringify(detail)); }
}
async function call(p, { method = 'GET', body, token } = {}) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const code = (r) => r.data?.error?.code;
const tryLogin = (identifier, password = '12345678') => call('/auth/login', { method: 'POST', body: { identifier, password } });
const blockers = (r) => (r.data?.blockers || r.data?.error?.details?.blockers || []).map((b) => b.code);
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

const stamp = String(Date.now()).slice(-6);
let seq = 0;
const PASSWORD = 'matkhau123';
async function customer(over = {}) {
  seq++;
  const info = { fullName: `Khách Xóa ${seq}`, email: `xoa${stamp}${seq}@gmail.com`, phone: `036${stamp.slice(-5)}${String(seq).padStart(2, '0')}`, ...over };
  const r = await call('/auth/register', { method: 'POST', body: { ...info, password: PASSWORD } });
  if (!r.data?.token) throw new Error(`Không tạo được khách (server cần SKIP_EMAIL_VERIFY=true): ${JSON.stringify(r.data)}`);
  return { ...info, id: r.data.user.id, token: r.data.token };
}

(async () => {
  if (!/_(e2e|demo|test)$/.test(process.env.DB_NAME || '')) throw new Error('Chỉ chạy trên CSDL thử (DB_NAME kết thúc bằng _e2e)');
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const one = async (sql, params) => (await db.query(sql, params))[0][0];
  const row = (id) => one('SELECT * FROM users WHERE id = ?', [id]);
  const admin = (await tryLogin('admin@pickleball.vn')).data;
  const A = admin.token;
  const [[court]] = await db.query("SELECT c.id, c.venue_id FROM courts c JOIN venues v ON v.id = c.venue_id WHERE c.status = 'ACTIVE' AND v.is_active ORDER BY c.id LIMIT 1");
  const venueId = court.venue_id;
  const staff = async (role = 'STAFF', extra = {}) => {
    seq++;
    const info = { fullName: `Nhân Sự Xóa ${seq}`, email: `nsxoa${stamp}${seq}@pickleball.vn`, phone: `037${stamp.slice(-5)}${String(seq).padStart(2, '0')}`, role, ...(role !== 'ADMIN' && { venueId }), ...extra };
    const r = await call('/admin/users', { method: 'POST', token: A, body: info });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return { ...info, id: r.data.user.id, password: r.data.tempPassword };
  };
  // Đăng nhập lần đầu: bỏ cờ đổi mật khẩu để dùng được chức năng
  const tokenOf = async (u) => { await db.query('UPDATE users SET must_change_password = FALSE WHERE id = ?', [u.id]); return (await tryLogin(u.email, u.password)).data.token; };
  const checkOf = (id, token = A) => call(`/admin/users/${id}/delete-check`, { token });
  const del = (u, token = A, confirmEmail = u.email) => call(`/admin/users/${u.id}`, { method: 'DELETE', token, body: { confirmEmail } });
  // Ghi thẳng một đơn để dựng tình huống
  const addBooking = async (customerId, { date = day(-3), status = 'PAID', createdBy = customerId, checkin = 'CHECKED_IN', guest = null } = {}) => {
    const c = `XT-${stamp}-${++seq}`;
    const [r] = await db.query('INSERT INTO bookings (booking_code, venue_id, booking_date, customer_id, created_by, guest_name, guest_phone, total_court_amount, payment_status, checkin_status) VALUES (?, ?, ?, ?, ?, ?, ?, 100000, ?, ?)',
      [c, venueId, date, customerId, createdBy, guest?.name ?? null, guest?.phone ?? null, status, checkin]);
    return { id: r.insertId, code: c };
  };

  console.log('\n— Quyền và xác nhận');
  const fresh = await staff();
  const c0 = await customer();
  const manager = (await tryLogin('manager.q7@pickleball.vn')).data.token;
  check('Khách không gọi được API xóa', (await del(fresh, c0.token)).status === 403);
  check('Quản lý không xóa được tài khoản', (await del(fresh, manager)).status === 403 && (await checkOf(fresh.id, manager)).status === 403);
  check('Chưa đăng nhập bị từ chối', (await del(fresh, null)).status === 401);
  check('Không gõ lại email thì không xóa', code(await del(fresh, A, '')) === 'CONFIRM_EMAIL_MISMATCH');
  check('Gõ sai email thì không xóa', code(await del(fresh, A, 'nham@pickleball.vn')) === 'CONFIRM_EMAIL_MISMATCH' && Boolean(await row(fresh.id)));
  check('Admin không tự xóa mình', code(await del(admin.user)) === 'CANNOT_DELETE_SELF' && code(await checkOf(admin.user.id)) === 'CANNOT_DELETE_SELF');
  check('Tài khoản không tồn tại báo 404', code(await del({ id: 99999999, email: 'x@y.vn' })) === 'USER_NOT_FOUND');

  console.log('\n— Tài khoản chưa phát sinh gì: xóa hẳn');
  let r = await checkOf(fresh.id);
  check('Nhân sự vừa tạo nhầm: không vướng gì, không có lịch sử', r.status === 200 && !r.data.blockers.length && r.data.keepsHistory === false, r.data);
  r = await del(fresh);
  check('Xóa hẳn khỏi bảng users', r.status === 200 && r.data.mode === 'DELETED' && !(await row(fresh.id)), r.data);
  check('Mật khẩu tạm không đăng nhập được nữa', code(await tryLogin(fresh.email, fresh.password)) === 'INVALID_CREDENTIALS');
  const again = await staff('STAFF', { email: fresh.email, phone: fresh.phone });
  check('Tạo lại được bằng đúng email, số điện thoại cũ', again.id !== fresh.id);
  const log = await one("SELECT * FROM audit_logs WHERE action_type = 'DELETE_USER' AND entity_id = ?", [fresh.id]);
  check('Có nhật ký ai xóa, email và số điện thoại được che', log?.actor_id === admin.user.id && !JSON.stringify(log.old_values).includes(fresh.email) && !JSON.stringify(log.old_values).includes(fresh.phone));
  const act = await call('/admin/activity?action=DELETE_USER', { token: A });
  check('Trang nhật ký hiện đúng tên người đã bị xóa', act.data.items.some((i) => i.entityLabel === fresh.fullName), act.data);
  await db.query('INSERT INTO favorite_courts (user_id, court_id) VALUES (?, ?)', [c0.id, court.id]);
  r = await del(c0);
  check('Khách chưa đặt sân: xóa hẳn, sân yêu thích và phiên đăng nhập xóa theo', r.data.mode === 'DELETED' && !(await one('SELECT 1 FROM favorite_courts WHERE user_id = ?', [c0.id])) && !(await one('SELECT 1 FROM refresh_tokens WHERE user_id = ?', [c0.id])));
  check('Token cũ của khách hết dùng được', (await call('/auth/me', { token: c0.token })).status === 401);

  console.log('\n— Khách còn việc dang dở: chặn');
  const c1 = await customer();
  const slotStart = ['06:00', '07:00'];
  let online;
  for (let d = 5; d < 12 && !online; d++) {
    const b = await call('/bookings', { method: 'POST', token: c1.token, body: { courtId: court.id, date: day(d), start: slotStart[0], end: slotStart[1] } });
    if (b.status === 201) online = b.data.booking;
  }
  if (!online) throw new Error('Không đặt được sân để thử');
  check('Đang giữ chỗ chờ thanh toán', blockers(await checkOf(c1.id)).includes('PAYMENT_WAITING'));
  await call(`/bookings/${online.bookingCode}/payment-link`, { method: 'POST', token: c1.token, body: {} });
  await db.query("UPDATE bookings SET payment_status = 'EXPIRED' WHERE id = ?", [online.id]);
  check('Đơn hết hạn nhưng tiền có thể còn về trễ', blockers(await checkOf(c1.id)).includes('PAYMENT_WAITING'));
  await db.query("UPDATE bookings SET payment_status = 'PENDING_PAYMENT' WHERE id = ?", [online.id]);
  await call(`/payments/mock/${online.bookingCode}/pay`, { method: 'POST', token: c1.token, body: {} });
  r = await del(c1);
  check('Đã thanh toán, chưa chơi', r.status === 409 && code(r) === 'USER_DELETE_BLOCKED' && blockers(r).includes('HAS_BOOKINGS'), r.data);
  check('Bị chặn thì tài khoản còn nguyên, vẫn dùng được', (await call('/auth/me', { token: c1.token })).status === 200);
  await db.query("UPDATE bookings SET payment_status = 'REFUND_PENDING' WHERE id = ?", [online.id]);
  check('Chưa hoàn tiền', blockers(await del(c1)).join() === 'REFUND_PENDING');
  await db.query("UPDATE bookings SET payment_status = 'PAID', booking_date = ?, checkin_status = 'CHECKED_IN' WHERE id = ?", [day(-2), online.id]);
  await db.query('UPDATE booking_slots SET booking_date = ? WHERE booking_id = ?', [day(-400 - seq), online.id]);
  const [req] = await db.query("INSERT INTO service_requests (booking_id, venue_id, court_id, customer_id, total_amount) VALUES (?, ?, ?, ?, 10000)", [online.id, venueId, court.id, c1.id]);
  check('Còn món đã gọi chưa giao', blockers(await del(c1)).join() === 'SERVICE_PENDING');
  await db.query("UPDATE service_requests SET status = 'DELIVERED' WHERE id = ?", [req.insertId]);

  console.log('\n— Khách đã có hóa đơn: xóa thông tin cá nhân, giữ chứng từ');
  const invoice = await one('SELECT * FROM invoices WHERE booking_id = ?', [online.id]);
  check('Có hóa đơn thật để kiểm tra', invoice?.customer_id === c1.id && invoice.buyer_name === c1.fullName);
  await db.query("INSERT INTO reviews (booking_id, venue_id, court_id, customer_id, rating, comment) VALUES (?, ?, ?, ?, 5, 'Sân đẹp, phục vụ tốt, sẽ quay lại chơi tiếp')", [online.id, venueId, court.id, c1.id]);
  const pos = await addBooking(c1.id, { createdBy: admin.user.id, guest: { name: c1.fullName, phone: c1.phone } });
  await db.query('INSERT INTO favorite_courts (user_id, court_id) VALUES (?, ?)', [c1.id, court.id]);
  await db.query("INSERT INTO email_outbox (to_email, template, booking_id, next_try_at) VALUES (?, 'REMINDER', ?, NOW() + INTERVAL 1 DAY)", [c1.email, online.id]);
  const gl = await one('SELECT COUNT(*) AS n, SUM(debit) AS d, SUM(credit) AS c FROM gl_lines', []);
  r = await checkOf(c1.id);
  check('Kiểm tra trước báo sẽ giữ chứng từ', !r.data.blockers.length && r.data.keepsHistory === true, r.data);
  r = await del(c1, A, c1.email.toUpperCase());
  check('Xóa được (gõ email không phân biệt hoa thường)', r.status === 200 && r.data.mode === 'ANONYMIZED', r.data);
  const gone = await row(c1.id);
  const text = JSON.stringify(gone);
  check('Không còn họ tên, email, số điện thoại, mật khẩu trong bảng users', ![c1.fullName, c1.email, c1.phone, '$2'].some((v) => text.includes(v)) && gone.deleted_at && !gone.is_active, text);
  const after = await one('SELECT * FROM invoices WHERE id = ?', [invoice.id]);
  check('Hóa đơn giữ nguyên từng trường', JSON.stringify(after) === JSON.stringify(invoice));
  const gl2 = await one('SELECT COUNT(*) AS n, SUM(debit) AS d, SUM(credit) AS c FROM gl_lines', []);
  check('Sổ cái không đổi', JSON.stringify(gl) === JSON.stringify(gl2));
  const posRow = await one('SELECT customer_id, guest_name, guest_phone FROM bookings WHERE id = ?', [pos.id]);
  check('Đơn còn liên kết, tên và số lễ tân nhập đã xóa', posRow.customer_id === c1.id && !posRow.guest_name && !posRow.guest_phone);
  const mail = await one("SELECT COUNT(*) AS n, (SELECT status FROM email_outbox WHERE booking_id = ? AND template = 'REMINDER' LIMIT 1) AS s FROM email_outbox WHERE to_email = ?", [online.id, c1.email]);
  check('Không còn thư nào chờ gửi tới khách đã xóa', Number(mail.n) === 0 && mail.s === 'SKIPPED', mail);
  check('Phiên và sân yêu thích đã xóa, token cũ hết dùng được', !(await one('SELECT 1 FROM refresh_tokens WHERE user_id = ?', [c1.id])) && !(await one('SELECT 1 FROM favorite_courts WHERE user_id = ?', [c1.id])) && (await call('/auth/me', { token: c1.token })).status === 401);
  check('Không đăng nhập được bằng email cũ lẫn email thay thế', code(await tryLogin(c1.email, PASSWORD)) === 'INVALID_CREDENTIALS' && code(await tryLogin(gone.email, PASSWORD)) === 'INVALID_CREDENTIALS');
  const pub = await call(`/reviews/venues/${venueId}`);
  check('Đánh giá công khai hiện “Khách ẩn danh”', JSON.stringify(pub.data).includes('Khách ẩn danh') && !JSON.stringify(pub.data).includes('deleted-'), pub.data);
  const view = await call(`/bookings/${online.bookingCode}`, { token: A });
  check('Xem lại đơn cũ không lộ địa chỉ thay thế', view.status === 200 && view.data.booking.customerName === 'Khách đã xóa tài khoản' && !view.data.booking.customerPhone, view.data);
  const list = await call(`/admin/users?page=1&size=15&q=deleted-${c1.id}`, { token: A });
  check('Không còn trong danh sách tài khoản', list.data.users.length === 0 && list.data.total === 0, list.data);
  check('Không mở khóa, không xóa lại được', code(await call(`/admin/users/${c1.id}`, { method: 'PATCH', token: A, body: { isActive: true } })) === 'USER_NOT_FOUND' && code(await del({ id: c1.id, email: gone.email })) === 'USER_NOT_FOUND');
  const c1b = await customer({ email: c1.email, phone: c1.phone });
  const mine = await call('/bookings/my', { token: c1b.token });
  check('Đăng ký lại bằng email cũ là tài khoản mới, không thấy đơn cũ', c1b.id !== c1.id && mine.status === 200 && !JSON.stringify(mine.data).includes(online.bookingCode), mine.data);

  console.log('\n— Nhân sự');
  const s1 = await staff();
  const s1Token = await tokenOf(s1);
  const [tpl] = await db.query("INSERT INTO shift_templates (venue_id, name, start_time, end_time) VALUES (?, ?, '08:00', '12:00')", [venueId, `Ca xóa ${stamp}`]);
  const addShift = async (d) => (await db.query('INSERT INTO shift_assignments (venue_id, user_id, template_id, work_date, starts_at, ends_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [venueId, s1.id, tpl.insertId, d, `${d} 08:00:00`, `${d} 12:00:00`, admin.user.id]))[0].insertId;
  const future = await addShift(day(2));
  check('Còn ca đã xếp', blockers(await del(s1)).join() === 'SHIFTS_AHEAD');
  await db.query('DELETE FROM shift_assignments WHERE id = ?', [future]);
  const month = '2024-03';
  const [att] = await db.query("INSERT INTO attendance_records (venue_id, user_id, clock_in) VALUES (?, ?, '2024-03-05 08:00:00')", [venueId, s1.id]);
  check('Đang trong ca, lương chưa trả', blockers(await del(s1)).sort().join() === 'ON_DUTY,PAYROLL_UNPAID');
  await db.query("UPDATE attendance_records SET clock_out = '2024-03-05 12:00:00' WHERE id = ?", [att.insertId]);
  const [ct] = await db.query("INSERT INTO employee_contracts (user_id, position, base_salary, insured_salary, effective_from) VALUES (?, 'Lễ tân', 6000000, 6000000, '2024-01-01')", [s1.id]);
  await db.query('DELETE FROM payroll_periods WHERE venue_id = ? AND period_month = ? AND id NOT IN (SELECT period_id FROM payslips)', [venueId, month]);
  const [per] = await db.query("INSERT INTO payroll_periods (venue_id, period_month, standard_days, status, created_by) VALUES (?, ?, 26, 'APPROVED', ?)", [venueId, month, admin.user.id]);
  await db.query('INSERT INTO payslips (period_id, user_id, contract_id) VALUES (?, ?, ?)', [per.insertId, s1.id, ct.insertId]);
  check('Lương đã duyệt nhưng chưa chi vẫn chặn', blockers(await del(s1)).join() === 'PAYROLL_UNPAID');
  await db.query("UPDATE payroll_periods SET status = 'PAID' WHERE id = ?", [per.insertId]);
  await db.query("INSERT INTO roles (code, name, base_role) VALUES (?, ?, 'STAFF')", [`XOA_${stamp}`, `Vai trò xóa ${stamp}`]);
  const role = await one('SELECT id FROM roles WHERE name = ?', [`Vai trò xóa ${stamp}`]);
  await db.query('UPDATE users SET custom_role_id = ? WHERE id = ?', [role.id, s1.id]);
  r = await del(s1);
  const s1Row = await row(s1.id);
  check('Trả lương xong thì xóa được; giữ họ tên cho phiếu lương, xóa email, số điện thoại', r.data.mode === 'ANONYMIZED' && s1Row.full_name === s1.fullName && !JSON.stringify(s1Row).includes(s1.email) && !JSON.stringify(s1Row).includes(s1.phone), r.data);
  const slip = await one('SELECT u.full_name FROM payslips p JOIN users u ON u.id = p.user_id WHERE p.period_id = ? AND p.user_id = ?', [per.insertId, s1.id]);
  check('Phiếu lương cũ còn nguyên, hợp đồng đã đóng', slip?.full_name === s1.fullName && Boolean((await one('SELECT effective_to FROM employee_contracts WHERE id = ?', [ct.insertId])).effective_to));
  check('Nhân sự bị đăng xuất ngay', (await call('/auth/me', { token: s1Token })).status === 401);
  check('Nhật ký đăng nhập cũ vẫn biết là ai', Boolean(await one("SELECT 1 FROM audit_logs WHERE actor_id = ? AND action_type = 'LOGIN'", [s1.id])));
  check('Vai trò tự tạo không bị người đã xóa giữ lại', (await call(`/admin/roles/${role.id}`, { method: 'DELETE', token: A })).status < 300);
  const people = await call(`/venues/${venueId}/staff`, { token: A });
  check('Không còn trong danh sách nhân sự của cơ sở', !JSON.stringify(people.data).includes(s1.fullName));

  const m1 = await staff('MANAGER');
  const old = await one('SELECT manager_id FROM venues WHERE id = ?', [venueId]);
  await db.query('UPDATE venues SET manager_id = ? WHERE id = ?', [m1.id, venueId]);
  check('Đang quản lý cơ sở thì phải đổi quản lý trước', blockers(await del(m1)).join() === 'MANAGER_ASSIGNED');
  await db.query('UPDATE venues SET manager_id = ? WHERE id = ?', [old.manager_id, venueId]);
  check('Đổi quản lý xong thì xóa được', (await del(m1)).data.mode === 'DELETED');

  console.log('\n— Mọi khóa ngoại trỏ tới users');
  const [refs] = await db.query("SELECT table_name AS t, column_name AS c FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name = 'users'");
  const orphans = [];
  for (const { t, c } of refs) {
    const o = await one('SELECT COUNT(*) AS n FROM ?? x LEFT JOIN users u ON u.id = x.?? WHERE x.?? IS NOT NULL AND u.id IS NULL', [t, c, c]);
    if (Number(o.n)) orphans.push(`${t}.${c}`);
  }
  check(`${refs.length} khóa ngoại, không có dòng nào mất chủ`, refs.length > 40 && !orphans.length, orphans.join());
  const c2 = await customer();
  await addBooking(null, { createdBy: admin.user.id });
  const helped = await addBooking(null, { createdBy: admin.user.id, status: 'CANCELLED' });
  await db.query('UPDATE bookings SET cancelled_by = ? WHERE id = ?', [c2.id, helped.id]);
  check('Chỉ dính một cột phụ (người hủy đơn) cũng được coi là lịch sử, không bị mất dấu', (await del(c2)).data.mode === 'ANONYMIZED' && (await one('SELECT cancelled_by FROM bookings WHERE id = ?', [helped.id])).cancelled_by === c2.id);

  console.log('\n— Thao tác cùng lúc');
  let bad = 0;
  const modes = new Set();
  for (let i = 0; i < 12; i++) {
    const c = await customer();
    if (i % 4 >= 2) await addBooking(c.id); // một nửa đã có lịch sử nên đi nhánh giữ chứng từ
    const start = 8 + i;
    // Lượt chẵn đặt trước, lượt lẻ xóa trước, lệch nhau vài mili giây để hai thao tác chồng lên nhau
    const [bk, dl] = await Promise.all([
      wait(i % 2 ? 4 + i : 0).then(() => call('/bookings', { method: 'POST', token: c.token, body: { courtId: court.id, date: day(13), start: `${String(start).padStart(2, '0')}:00`, end: `${String(start + 1).padStart(2, '0')}:00` } })),
      wait(i % 2 ? 0 : i * 3).then(() => del(c)),
    ]);
    modes.add(dl.status === 200 ? 'xóa trước' : 'đặt trước');
    const u = await row(c.id);
    const b = await one("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND payment_status = 'PENDING_PAYMENT'", [c.id]);
    // Hoặc đặt được và chưa bị xóa, hoặc bị xóa và không có đơn mới. Không có trường hợp lỗi máy chủ
    const ok = bk.status < 500 && dl.status < 500 && (dl.status === 200 ? (!u || u.deleted_at) && Number(b.n) === 0 : Boolean(u) && !u.deleted_at);
    if (!ok) { bad++; console.log('   ', bk.status, code(bk), dl.status, code(dl), b.n); }
  }
  check(`Đặt sân đúng lúc bị xóa, 12 lượt: không có đơn gắn vào tài khoản đã xóa (${[...modes].join(', ')})`, bad === 0 && modes.size === 2);

  const alive = async () => Number((await one("SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN' AND is_active = TRUE AND deleted_at IS NULL", [])).n);
  let both = 0;
  for (let i = 0; i < 5; i++) {
    const [x, y] = [await staff('ADMIN'), await staff('ADMIN')];
    const [tx, ty] = [await tokenOf(x), await tokenOf(y)];
    const [r1, r2] = await Promise.all([del(y, tx), i % 2 ? del(x, ty) : call(`/admin/users/${x.id}`, { method: 'PATCH', token: ty, body: { isActive: false } })]);
    if (r1.status === 200 && r2.status === 200) both++;
    if (r1.status >= 500 || r2.status >= 500) both += 100;
    for (const u of [x, y]) if ((await row(u.id))?.deleted_at === null) await del(u);
  }
  check('Hai Admin xóa hoặc khóa nhau cùng lúc: chỉ một người thành công', both === 0 && (await alive()) >= 1, `${both}`);
  const twice = await customer();
  const rs = await Promise.all([del(twice), del(twice), del(twice)]);
  check('Bấm xóa ba lần liền: một lần xóa, các lần sau báo không tìm thấy', rs.filter((x) => x.status === 200).length === 1 && rs.filter((x) => x.status === 404).length === 2, rs.map((x) => x.status));

  // Dọn những tài khoản thử còn lại
  await del(again); await del(c1b);
  await db.end();
  console.log(`\nKết quả: ${passed} đạt, ${failed} lỗi`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
