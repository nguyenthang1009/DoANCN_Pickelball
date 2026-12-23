// Kiểm thử cấu hình ca (thêm, sửa, ngừng dùng, xóa mẫu ca) và xung đột với lịch đã xếp, chấm công đang mở.
// Chạy trên CSDL thử vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/shift-template-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const mysql = require('mysql2/promise');

const BASE = process.argv[2] || 'http://localhost:3000/api';
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const same = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), `-> ${JSON.stringify(actual)}, cần ${JSON.stringify(expected)}`);
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (identifier) => (await call('/auth/login', { method: 'POST', body: { identifier, password: '12345678' } })).data.token;
const vn = (offsetMinutes = 0) => new Date(Date.now() + 7 * 3600e3 + offsetMinutes * 60e3).toISOString();
const day = (n) => vn(n * 1440).slice(0, 10);
const hour = (h) => `${String((h + 24) % 24).padStart(2, '0')}:00`;

(async () => {
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: process.env.DB_PORT || 3306, user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, dateStrings: true });
  const [admin, manager, staff] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'staff.q7@pickleball.vn'].map(login));
  const create = (body, token = admin) => call('/shifts/templates', { method: 'POST', token, body: { venueId: 1, ...body } });
  const make = async (body) => {
    const r = await create(body);
    if (r.status !== 200) throw new Error(`Không tạo được mẫu ca: ${JSON.stringify(r.data)}`);
    return r.data.templates.find((t) => t.name === body.name);
  };
  const edit = (id, body, token = admin) => call(`/shifts/templates/${id}`, { method: 'PUT', token, body });
  const remove = (id, body = {}, token = admin) => call(`/shifts/templates/${id}`, { method: 'DELETE', token, body });
  const impact = (id, q = '', token = admin) => call(`/shifts/templates/${id}/impact${q}`, { token });
  const assign = (userId, workDate, templateId, token = admin) => call('/shifts/schedule', { method: 'POST', token, body: { userId, workDate, templateId } });
  const list = async () => (await call('/shifts/templates?venueId=1', { token: admin })).data.templates;
  const shiftsOf = async (templateId) => (await db.query('SELECT user_id, work_date, shift_name, starts_at, ends_at FROM shift_assignments WHERE template_id = ? ORDER BY starts_at, user_id', [templateId]))[0];

  console.log('\n--- Thêm mẫu ca');
  const early = await make({ name: 'Ca sớm', start: '05:00', end: '09:00', staffNeeded: 2 });
  same('Admin thêm mẫu ca cho cơ sở', [early.start, early.end, early.staffNeeded, early.active, early.upcoming], ['05:00', '09:00', 2, true, 0]);
  expectError('Trùng tên bị chặn', await create({ name: 'Ca sớm', start: '06:00', end: '10:00' }), 409, 'DUPLICATE_NAME');
  expectError('Ca 13 giờ bị từ chối', await create({ name: 'Ca dài', start: '06:00', end: '19:00' }), 400, 'VALIDATION_ERROR');
  expectError('Ca 30 phút bị từ chối', await create({ name: 'Ca ngắn', start: '06:00', end: '06:30' }), 400, 'VALIDATION_ERROR');
  expectError('Giờ bắt đầu trùng giờ kết thúc bị từ chối', await create({ name: 'Ca rỗng', start: '06:00', end: '06:00' }), 400, 'VALIDATION_ERROR');
  expectError('Giờ không hợp lệ bị từ chối', await create({ name: 'Ca lạ', start: '25:00', end: '06:00' }), 400, 'VALIDATION_ERROR');
  expectError('Cơ sở không tồn tại', await create({ venueId: 9999, name: 'Ca lạc', start: '06:00', end: '10:00' }), 404, 'VENUE_NOT_FOUND');
  expectError('Lễ tân không thêm được mẫu ca', await create({ name: 'Ca lậu', start: '06:00', end: '10:00' }, staff), 403, 'FORBIDDEN');
  const other = (await call('/shifts/templates?venueId=2', { token: admin })).data.templates[0];
  expectError('Quản lý không sửa được mẫu ca của cơ sở khác', await edit(other.id, { name: 'x' }, manager), 403, 'FORBIDDEN');
  expectError('Quản lý không xóa được mẫu ca của cơ sở khác', await remove(other.id, {}, manager), 403, 'FORBIDDEN');
  expectError('Quản lý không xem được ảnh hưởng của cơ sở khác', await impact(other.id, '', manager), 403, 'FORBIDDEN');

  console.log('\n--- Sửa: giờ mới chỉ cho lượt xếp sau, hoặc dời cả lịch sắp tới');
  check('Xếp hai người ngày +5', (await assign(3, day(5), early.id)).status === 200 && (await assign(2, day(5), early.id)).status === 200);
  const kept = await edit(early.id, { start: '06:00', end: '10:00' });
  same('Mặc định không dời lịch đã xếp', [kept.data.moved, (await shiftsOf(early.id)).map((s) => s.starts_at.slice(11, 16))], [0, ['05:00', '05:00']]);
  same('Chỉ gửi giờ thì giữ nguyên tên, số người, trạng thái', (({ name, staffNeeded, active }) => [name, staffNeeded, active])(kept.data.templates.find((t) => t.id === early.id)), ['Ca sớm', 2, true]);
  const see = await impact(early.id, '?start=07:00&end=11:00');
  same('Xem trước: 2 lượt dời được, không trùng', [see.data.moved, see.data.conflicts.length, see.data.running.length], [2, 0, 0]);
  const moved = await edit(early.id, { start: '07:00', end: '11:00', applyTo: 'UPCOMING' });
  same('Dời cả 2 lượt sang giờ mới', [moved.data.moved, (await shiftsOf(early.id)).map((s) => `${s.starts_at.slice(11, 16)}-${s.ends_at.slice(11, 16)}`)], [2, ['07:00-11:00', '07:00-11:00']]);
  await edit(early.id, { start: '22:00', end: '05:00', applyTo: 'UPCOMING' });
  same('Dời thành ca qua đêm: giờ hết ca sang ngày sau', (await shiftsOf(early.id)).map((s) => s.ends_at), [`${day(6)} 05:00:00`, `${day(6)} 05:00:00`]);
  await edit(early.id, { start: '07:00', end: '11:00', applyTo: 'UPCOMING' });
  expectError('Cách áp dụng lạ bị từ chối', await edit(early.id, { start: '08:00', applyTo: 'ALL' }), 400, 'VALIDATION_ERROR');
  await edit(early.id, { name: 'Ca đầu ngày' });
  same('Đổi tên: lịch sắp tới hiện tên mới', (await shiftsOf(early.id)).map((s) => s.shift_name), ['Ca đầu ngày', 'Ca đầu ngày']);
  expectError('Đổi sang tên đã có bị chặn', await edit(early.id, { name: 'Ca sáng' }), 409, 'DUPLICATE_NAME');
  expectError('Giảm số người thấp hơn số đã xếp bị chặn', await edit(early.id, { staffNeeded: 1 }), 409, 'SHIFT_OVER_CAPACITY');

  console.log('\n--- Sửa giờ làm trùng ca khác: không đổi gì');
  const late = await make({ name: 'Ca trưa', start: '11:00', end: '15:00' });
  check('Xếp ca liền sau cho lễ tân', (await assign(3, day(5), late.id)).status === 200);
  const clash = await impact(early.id, '?start=08:00&end=12:00');
  same('Xem trước báo đúng người và ca bị trùng', clash.data.conflicts.map((c) => [c.userId, c.otherShift]), [[3, 'Ca trưa']]);
  expectError('Lưu bị chặn', await edit(early.id, { start: '08:00', end: '12:00', applyTo: 'UPCOMING' }), 409, 'SHIFT_OVERLAP');
  same('Mẫu ca và lịch giữ nguyên', [(await list()).find((t) => t.id === early.id).start, (await shiftsOf(early.id)).map((s) => s.starts_at.slice(11, 16))], ['07:00', ['07:00', '07:00']]);

  console.log('\n--- Hai người cùng sửa');
  const seen = (({ name, start, end, staffNeeded, active }) => ({ name, start, end, staffNeeded, active }))((await list()).find((t) => t.id === late.id));
  const both = await Promise.all([edit(late.id, { staffNeeded: 3, base: seen }), edit(late.id, { staffNeeded: 5, base: seen }, manager)]);
  same('Đúng một người lưu được, người kia được báo tải lại', [both.filter((r) => r.status === 200).length, both.filter((r) => r.data?.error?.code === 'SHIFT_TEMPLATE_CHANGED').length], [1, 1]);

  console.log('\n--- Ngừng dùng');
  await edit(late.id, { active: false });
  expectError('Mẫu ca ngừng dùng không xếp thêm được', await assign(2, day(6), late.id), 409, 'SHIFT_TEMPLATE_INACTIVE');
  same('Lịch đã xếp vẫn giữ', (await shiftsOf(late.id)).length, 1);
  await edit(late.id, { name: 'Ca trưa 2' });
  same('Sửa tên không tự bật lại ca đã ngừng', (await list()).find((t) => t.id === late.id).active, false);
  await edit(late.id, { active: true });

  console.log('\n--- Ca đang diễn ra, đã vào ca');
  const now = Number(vn().slice(11, 13));
  const live = await make({ name: 'Ca đang chạy', start: hour(now), end: hour(now + 4), staffNeeded: 3 });
  check('Xếp ca hôm nay và ngày +3', (await assign(3, day(0), live.id)).status === 200 && (await assign(3, day(3), live.id)).status === 200);
  check('Lễ tân vào ca', (await call('/shifts/me/clock-in', { method: 'POST', token: staff })).status === 200);
  const before = (await call('/shifts/me', { token: staff })).data;
  const shifted = await edit(live.id, { start: hour(now + 1), end: hour(now + 5), applyTo: 'UPCOMING' });
  same('Dời ca ngày +3, giữ ca đang làm', [shifted.data.moved, shifted.data.kept], [1, 1]);
  const after = (await call('/shifts/me', { token: staff })).data;
  same('Lễ tân vẫn trong ca, giờ hết ca và giờ vào không đổi', [after.onDuty, after.dutyEndsAt, after.open.clockIn, after.open.lateMinutes], [true, before.dutyEndsAt, before.open.clockIn, before.open.lateMinutes]);
  expectError('Không xóa được mẫu ca đang có người làm', await remove(live.id, { removeUpcoming: 1 }), 409, 'SHIFT_TEMPLATE_RUNNING');
  await edit(live.id, { active: false });
  same('Ngừng dùng khi đang chạy: lễ tân vẫn trong ca', (await call('/shifts/me', { token: staff })).data.onDuty, true);
  // Ca hôm nay chưa tới giờ mà đổi sang giờ đã qua: giữ giờ cũ để nhân viên không bị vắng oan
  if (now < 22 && now > 0) {
    const tonight = await make({ name: 'Ca tối nay', start: hour(now + 2), end: hour(now + 3) });
    check('Xếp quản lý ca lát nữa', (await assign(2, day(0), tonight.id)).status === 200);
    const past = await edit(tonight.id, { start: '00:00', end: '01:00', applyTo: 'UPCOMING' });
    same('Giờ mới đã qua thì ca hôm nay giữ giờ cũ', [past.data.moved, past.data.kept, (await shiftsOf(tonight.id))[0].starts_at.slice(11, 16)], [0, 1, hour(now + 2)]);
  }

  console.log('\n--- Xóa mẫu ca');
  const draft = await make({ name: 'Ca nháp', start: '12:00', end: '16:00' });
  check('Mẫu ca chưa xếp ai: xóa được ngay', (await remove(draft.id)).status === 200 && !(await list()).some((t) => t.id === draft.id));
  expectError('Xóa lần hai báo không còn', await remove(draft.id), 404, 'NOT_FOUND');
  expectError('Còn lịch sắp tới: phải xác nhận', await remove(early.id), 409, 'SHIFT_TEMPLATE_IN_USE');
  expectError('Số lượt xác nhận khác thực tế: báo kiểm tra lại', await remove(early.id, { removeUpcoming: 1 }), 409, 'SHIFT_TEMPLATE_IN_USE');
  // Một lượt đã làm trong quá khứ kèm chấm công
  const [old] = await db.query("INSERT INTO shift_assignments (venue_id, user_id, template_id, shift_name, work_date, starts_at, ends_at, created_by) VALUES (1, 3, ?, 'Ca đầu ngày', ?, ?, ?, 2)", [early.id, day(-2), `${day(-2)} 07:00:00`, `${day(-2)} 11:00:00`]);
  await db.query("INSERT INTO attendance_records (venue_id, user_id, assignment_id, clock_in, clock_out, source) VALUES (1, 3, ?, ?, ?, 'SELF')", [old.insertId, `${day(-2)} 06:55:00`, `${day(-2)} 11:00:00`]);
  check('Xác nhận đúng 2 lượt: xóa mẫu ca và gỡ lịch', (await remove(early.id, { removeUpcoming: 2 })).status === 200);
  const [[left]] = await db.query('SELECT COUNT(*) AS n FROM shift_assignments WHERE shift_name = ? AND work_date >= ?', ['Ca đầu ngày', day(0)]);
  same('Không còn lượt sắp tới của ca đã xóa', left.n, 0);
  const history = (await call(`/shifts/attendance?month=${day(-2).slice(0, 7)}`, { token: manager })).data.records.find((r) => r.assignmentId === old.insertId);
  same('Chấm công cũ giữ tên ca và 240 phút công', [history?.shiftName, history?.minutes], ['Ca đầu ngày', 240]);
  check('Tạo lại mẫu ca cùng tên được', (await create({ name: 'Ca đầu ngày', start: '05:00', end: '09:00' })).status === 200);

  console.log('\n--- Thao tác cùng lúc');
  const x = await make({ name: 'Ca chồng A', start: '12:00', end: '16:00', staffNeeded: 5 });
  const y = await make({ name: 'Ca chồng B', start: '14:00', end: '18:00', staffNeeded: 5 });
  let doubles = 0;
  let errors = 0;
  for (let d = 10; d < 25; d++) {
    const r = await Promise.all([assign(3, day(d), x.id), assign(3, day(d), y.id, manager)]);
    if (r.filter((v) => v.status === 200).length !== 1) doubles++;
    errors += r.filter((v) => v.status >= 500).length;
  }
  same('15 lần xếp một người vào hai ca chồng giờ cùng lúc: luôn chỉ một lượt vào', [doubles, errors], [0, 0]);

  let mixed = 0;
  errors = 0;
  for (let k = 0; k < 10; k++) {
    const t = await make({ name: `Ca đua ${k}`, start: '19:00', end: '20:00', staffNeeded: 5 });
    const r = await Promise.all([assign(3, day(30 + k), t.id), edit(t.id, { start: '20:00', end: '21:00', applyTo: 'UPCOMING' }), assign(2, day(30 + k), t.id, manager)]);
    errors += r.filter((v) => v.status >= 500).length;
    if ((await shiftsOf(t.id)).some((s) => s.starts_at.slice(11, 16) !== '20:00')) mixed++;
  }
  same('10 lần vừa xếp vừa đổi giờ: mọi lượt đều theo giờ mới', [mixed, errors], [0, 0]);

  let orphan = 0;
  errors = 0;
  for (let k = 0; k < 10; k++) {
    const t = await make({ name: `Ca xóa đua ${k}`, start: '21:00', end: '22:00', staffNeeded: 5 });
    const r = await Promise.all([assign(3, day(40 + k), t.id), remove(t.id), assign(2, day(40 + k), t.id, manager)]);
    errors += r.filter((v) => v.status >= 500).length;
    const deleted = r[1].status === 200;
    const [[n]] = await db.query('SELECT COUNT(*) AS n FROM shift_assignments WHERE shift_name = ?', [t.name]);
    if (deleted && n.n > 0) orphan++;
  }
  same('10 lần vừa xếp vừa xóa: không có lượt nào mồ côi', [orphan, errors], [0, 0]);

  // Vào ca đúng lúc Admin đổi giờ: hoặc vào được theo giờ cũ và ca đó giữ nguyên, hoặc giờ đổi trước; không bao giờ lệch giữa hai bên
  await call('/shifts/me/clock-out', { method: 'POST', token: staff });
  const [[open]] = await db.query('SELECT COUNT(*) AS n FROM attendance_records WHERE user_id = 3 AND clock_out IS NULL');
  same('Lễ tân đã ra ca', open.n, 0);
  let broken = 0;
  errors = 0;
  for (let k = 0; k < 8; k++) {
    const t = await make({ name: `Ca vào đua ${k}`, start: '03:00', end: '04:00' });
    await db.query('DELETE FROM shift_assignments WHERE user_id = 2 AND work_date BETWEEN ? AND ?', [day(-1), day(1)]);
    // Lượt có giờ vào ca vừa mở, đặt thẳng trong CSDL để không phụ thuộc giờ chạy bài thử
    const [a] = await db.query('INSERT INTO shift_assignments (venue_id, user_id, template_id, shift_name, work_date, starts_at, ends_at, created_by) VALUES (1, 2, ?, ?, ?, ?, ?, 1)', [t.id, t.name, day(0), vn(10).slice(0, 19).replace('T', ' '), vn(70).slice(0, 19).replace('T', ' ')]);
    const [[orig]] = await db.query('SELECT starts_at FROM shift_assignments WHERE id = ?', [a.insertId]);
    const r = await Promise.all([call('/shifts/me/clock-in', { method: 'POST', token: manager }), edit(t.id, { start: '04:00', end: '05:00', applyTo: 'UPCOMING' }), remove(t.id, { removeUpcoming: 1 })]);
    errors += r.filter((v) => v.status >= 500).length;
    const [[row]] = await db.query('SELECT a.starts_at, r.id AS rec FROM shift_assignments a LEFT JOIN attendance_records r ON r.assignment_id = a.id WHERE a.id = ?', [a.insertId]);
    if (r[0].status !== 200 || !row?.rec || row.starts_at !== orig.starts_at) broken++;
    await db.query('DELETE FROM attendance_records WHERE assignment_id = ?', [a.insertId]);
    await db.query('DELETE FROM shift_assignments WHERE id = ?', [a.insertId]);
  }
  same('8 lần vào ca đúng lúc Admin sửa, xóa mẫu: lượt chấm công luôn còn ca và đúng giờ', [broken, errors], [0, 0]);

  console.log('\n--- Nhật ký');
  const [logs] = await db.query("SELECT action_type, new_values FROM audit_logs WHERE entity_type = 'SHIFT_TEMPLATE'");
  check('Ghi đủ thêm, sửa, xóa mẫu ca', ['CREATE_SHIFT_TEMPLATE', 'SAVE_SHIFT_TEMPLATE', 'DELETE_SHIFT_TEMPLATE'].every((a) => logs.some((l) => l.action_type === a)));

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
