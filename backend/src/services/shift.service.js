const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const fieldLabel = require('../utils/fieldLabel');
const withTransaction = require('../utils/transaction');
const { assertDate, toMinutes, toTime, hhmm } = require('../utils/time');
const audit = require('./audit.service');
const configService = require('./config.service');

const DT = (col) => `DATE_FORMAT(${col}, '%Y-%m-%d %H:%i:%s')`;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
// Được vào ca sớm tối đa bao nhiêu phút trước giờ bắt đầu, và trễ quá bao nhiêu phút thì ghi đi trễ (đọc từ system_configs)
const earlyMinutes = () => configService.getNumber('CLOCK_IN_EARLY_MINUTES', 15);
const lateGraceMinutes = () => configService.getNumber('LATE_GRACE_MINUTES', 5);
const MAX_SHIFT_MINUTES = 12 * 60; // Tổng giờ làm một ngày không quá 12 giờ (Điều 107 BLLĐ 2019), cùng giới hạn với hợp đồng trả theo ca
const MIN_SHIFT_MINUTES = 60;
const DEADLOCK_RETRY = { retries: 3 };

// Giờ Việt Nam hiện tại dạng 'YYYY-MM-DD HH:MM:SS', không phụ thuộc múi giờ máy chủ
const nowVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const addMinutes = (datetime, minutes) => new Date(Date.parse(`${datetime.replace(' ', 'T')}Z`) + minutes * 60000).toISOString().slice(0, 19).replace('T', ' ');
const dayText = (date) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
// Độ dài ca theo phút; giờ kết thúc nhỏ hơn giờ bắt đầu là ca qua nửa đêm
const shiftLength = (start, end) => (toMinutes(end) - toMinutes(start) + 1440) % 1440;
const minutesBetween = (a, b) => Math.round((Date.parse(`${b.replace(' ', 'T')}Z`) - Date.parse(`${a.replace(' ', 'T')}Z`)) / 60000);
const normalizeDateTime = (value, field) => {
  if (typeof value !== 'string' || !DATETIME_RE.test(value.trim())) throw new HttpError(400, 'VALIDATION_ERROR', `${fieldLabel(field)} chưa đúng ngày giờ`);
  const v = value.trim();
  assertDate(v.slice(0, 10), field);
  return v.length === 16 ? `${v}:00` : v;
};

const scopeVenue = (user, venueId) => {
  const id = user.role === 'ADMIN' ? Number(venueId) : user.venueId;
  if (!id) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn cơ sở');
  return id;
};
const assertVenue = (user, venueId) => {
  if (user.role !== 'ADMIN' && user.venueId !== venueId) throw new HttpError(403, 'FORBIDDEN', 'Bạn chỉ được thao tác trên cơ sở của mình');
};

async function staffOf(userId, db = pool) {
  const [rows] = await db.query("SELECT id, full_name, role, venue_id, is_active FROM users WHERE id = ? AND role IN ('MANAGER', 'STAFF')", [userId]);
  if (!rows[0] || !rows[0].is_active || !rows[0].venue_id) throw new HttpError(404, 'USER_NOT_FOUND', 'Không tìm thấy nhân sự đang làm việc');
  return rows[0];
}

// Khóa dòng nhân sự để ghi ca, chấm công lần lượt; vừa bị Admin khóa hay xóa thì dừng, không ghi thêm ca cho người đã nghỉ
async function lockStaff(conn, userId) {
  const [[row]] = await conn.query('SELECT is_active FROM users WHERE id = ? FOR UPDATE', [userId]);
  if (!row?.is_active) throw new HttpError(404, 'USER_NOT_FOUND', 'Không tìm thấy nhân sự đang làm việc');
}

// Bảng lương tháng đó đã duyệt thì chấm công tháng đó bị khóa, sửa sẽ lệch với số đã ghi sổ
async function assertMonthOpen(db, venueId, datetime) {
  const [rows] = await db.query("SELECT status FROM payroll_periods WHERE venue_id = ? AND period_month = ? AND status <> 'DRAFT'", [venueId, datetime.slice(0, 7)]);
  if (rows[0]) throw new HttpError(409, 'PAYROLL_LOCKED', `Bảng lương tháng ${datetime.slice(0, 7)} đã duyệt, không sửa chấm công được`);
}

// ---------- Mẫu ca ----------
// Ca đã xếp giữ riêng tên và giờ của nó (shift_name, starts_at, ends_at), nên sửa hay xóa mẫu ca không làm đổi lịch sử chấm công và lương.
// Thứ tự khóa luôn là mẫu ca -> nhân sự (theo id) -> ca đã xếp, giống khi xếp ca và vào ca, để các thao tác cùng lúc phải chờ nhau.
const toTemplate = (r) => ({
  id: r.id, venueId: r.venue_id, name: r.name, start: hhmm(r.start_time), end: hhmm(r.end_time), staffNeeded: r.staff_needed,
  active: Boolean(r.is_active), overnight: r.end_time <= r.start_time, upcoming: Number(r.upcoming ?? 0),
});

async function listTemplates(user, venueId) {
  const venue = scopeVenue(user, venueId);
  const [rows] = await pool.query(
    `SELECT t.*, (SELECT COUNT(*) FROM shift_assignments a WHERE a.template_id = t.id AND a.ends_at > ?) AS upcoming
       FROM shift_templates t WHERE t.venue_id = ? ORDER BY t.is_active DESC, t.start_time, t.id`,
    [nowVN(), venue],
  );
  return rows.map(toTemplate);
}

// Quy tắc vào ca đang áp dụng, để màn cấu hình ca hiện cùng chỗ
const clockRules = async () => ({ earlyMinutes: await earlyMinutes(), lateGraceMinutes: await lateGraceMinutes() });

async function loadTemplate(user, id, db, lock = '') {
  const [rows] = await db.query(`SELECT * FROM shift_templates WHERE id = ? ${lock}`, [id]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Mẫu ca không còn tồn tại, có thể vừa bị xóa');
  assertVenue(user, rows[0].venue_id);
  return toTemplate(rows[0]);
}

// Kiểm tra dữ liệu nhập. Trường không gửi lên thì giữ giá trị cũ (old), tạo mới thì dùng mặc định.
function readTemplate(body, old) {
  const name = body.name === undefined && old ? old.name : body.name;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 50) throw new HttpError(400, 'VALIDATION_ERROR', 'Tên ca từ 1 đến 50 ký tự');
  const start = toTime(toMinutes(body.start === undefined && old ? old.start : body.start, 'start'));
  const end = toTime(toMinutes(body.end === undefined && old ? old.end : body.end, 'end'));
  if (start === end) throw new HttpError(400, 'VALIDATION_ERROR', 'Giờ bắt đầu và kết thúc phải khác nhau');
  const length = shiftLength(start, end);
  const timeChanged = !old || old.start !== start || old.end !== end;
  if (timeChanged && (length < MIN_SHIFT_MINUTES || length > MAX_SHIFT_MINUTES)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Một ca dài từ 1 đến 12 giờ. Cần trực lâu hơn thì chia thành nhiều ca');
  }
  const staffNeeded = body.staffNeeded === undefined || body.staffNeeded === null ? old?.staffNeeded ?? 2 : Number(body.staffNeeded);
  if (!Number.isInteger(staffNeeded) || staffNeeded < 1 || staffNeeded > 20) throw new HttpError(400, 'VALIDATION_ERROR', 'Số người cần cho ca từ 1 đến 20');
  const active = body.active === undefined ? old?.active ?? true : body.active;
  if (typeof active !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'Trạng thái mẫu ca chưa hợp lệ');
  return { name: name.trim(), start, end, staffNeeded, active, length, timeChanged };
}

// Các ca chưa kết thúc của một mẫu, chia hai nhóm:
//   running: đã tới giờ được vào ca hoặc đã có chấm công, không bao giờ bị đổi giờ hay gỡ
//   upcoming: chưa mở cửa vào ca, đổi giờ hoặc gỡ được
async function unfinishedShifts(db, templateId, now, early, lock = '') {
  const [rows] = await db.query(
    `SELECT a.id, a.user_id, u.full_name, a.work_date, ${DT('a.starts_at')} AS starts_at, ${DT('a.ends_at')} AS ends_at, r.id AS record_id
       FROM shift_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN attendance_records r ON r.assignment_id = a.id
      WHERE a.template_id = ? AND a.ends_at > ? ORDER BY a.starts_at, a.id ${lock}`,
    [templateId, now],
  );
  const opensBefore = addMinutes(now, early);
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  const isRunning = (r) => r.record_id !== null || r.starts_at <= opensBefore;
  return { running: unique.filter(isRunning), upcoming: unique.filter((r) => !isRunning(r)) };
}

// Khóa mọi người có ca chưa kết thúc của mẫu, rồi đọc lại bằng khóa để thấy đúng số liệu mới nhất
async function lockUnfinished(conn, templateId, now, early) {
  const [people] = await conn.query('SELECT DISTINCT user_id FROM shift_assignments WHERE template_id = ? AND ends_at > ?', [templateId, now]);
  if (people.length) await conn.query('SELECT id FROM users WHERE id IN (?) ORDER BY id FOR UPDATE', [people.map((p) => p.user_id)]);
  return unfinishedShifts(conn, templateId, now, early, 'FOR UPDATE OF a FOR SHARE OF r');
}

// Đổi giờ thì ca nào dời được, ca nào phải giữ, người nào bị trùng với ca khác
async function planMove(db, { running, upcoming }, next, now, early, lock = '') {
  const opensBefore = addMinutes(now, early);
  const target = upcoming.map((a) => {
    const startsAt = `${a.work_date} ${next.start}:00`;
    return { ...a, newStart: startsAt, newEnd: addMinutes(startsAt, next.length) };
  });
  // Giờ mới rơi vào lúc đã qua (VD: ca tối nay đổi thành ca sáng): giữ giờ cũ, không biến nhân viên thành đi trễ hay vắng
  const moved = target.filter((a) => a.newStart > opensBefore);
  const kept = [...running, ...target.filter((a) => a.newStart <= opensBefore)];
  const conflicts = [];
  if (moved.length) {
    const [all] = await db.query(
      `SELECT a.id, a.user_id, COALESCE(a.shift_name, '') AS shift_name, ${DT('a.starts_at')} AS starts_at, ${DT('a.ends_at')} AS ends_at
         FROM shift_assignments a WHERE a.user_id IN (?) AND a.ends_at > ? ${lock}`,
      [[...new Set(moved.map((a) => a.user_id))], now],
    );
    const movedById = new Map(moved.map((a) => [a.id, a]));
    for (const a of moved) {
      for (const o of all) {
        if (o.user_id !== a.user_id || o.id === a.id) continue;
        const other = movedById.get(o.id);
        if (other && other.id < a.id) continue; // cặp này đã xét
        const [from, to] = other ? [other.newStart, other.newEnd] : [o.starts_at, o.ends_at];
        if (from < a.newEnd && to > a.newStart) conflicts.push({ userId: a.user_id, fullName: a.full_name, workDate: a.work_date, otherShift: o.shift_name, otherStart: from, otherEnd: to });
      }
    }
  }
  return { moved, kept, conflicts };
}

const toShiftRef = (a) => ({ id: a.id, userId: a.user_id, fullName: a.full_name, workDate: a.work_date, startsAt: a.starts_at, endsAt: a.ends_at });

// Xem trước ảnh hưởng khi sửa giờ (gửi start, end) hoặc xóa mẫu ca. Chỉ đọc, lúc lưu hệ thống kiểm tra lại từ đầu.
async function templateImpact(user, id, { start, end }) {
  const old = await loadTemplate(user, id, pool);
  const now = nowVN();
  const early = await earlyMinutes();
  const shifts = await unfinishedShifts(pool, id, now, early);
  const next = readTemplate({ start, end }, old);
  const plan = next.timeChanged ? await planMove(pool, shifts, next, now, early) : { moved: [], kept: [], conflicts: [] };
  const [[used]] = await pool.query('SELECT COUNT(*) AS n FROM shift_assignments WHERE template_id = ? AND ends_at <= ?', [id, now]);
  return {
    running: shifts.running.map(toShiftRef), upcoming: shifts.upcoming.map(toShiftRef), finished: Number(used.n),
    moved: plan.moved.length, kept: plan.kept.length, conflicts: plan.conflicts,
  };
}

const duplicateName = (err) => (err.code === 'ER_DUP_ENTRY' ? new HttpError(409, 'DUPLICATE_NAME', 'Cơ sở đã có ca trùng tên') : err);

async function createTemplate(user, body) {
  const venueId = scopeVenue(user, body.venueId);
  const next = readTemplate(body);
  await withTransaction(async (conn) => {
    const [[venue]] = await conn.query('SELECT deleted_at FROM venues WHERE id = ? FOR SHARE', [venueId]);
    if (!venue || venue.deleted_at) throw new HttpError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy cơ sở');
    const [res] = await conn.query(
      'INSERT INTO shift_templates (venue_id, name, start_time, end_time, staff_needed, is_active) VALUES (?, ?, ?, ?, ?, ?)',
      [venueId, next.name, next.start, next.end, next.staffNeeded, next.active],
    ).catch((err) => { throw duplicateName(err); });
    await audit.log(conn, { actorId: user.id, venueId, actionType: 'CREATE_SHIFT_TEMPLATE', entityType: 'SHIFT_TEMPLATE', entityId: res.insertId, newValues: snapshot(next) });
  });
  return { templates: await listTemplates(user, venueId) };
}

const snapshot = ({ name, start, end, staffNeeded, active }) => ({ name, start, end, staffNeeded, active });

// Sửa mẫu ca. applyTo: 'NEW' (mặc định) chỉ áp dụng giờ mới cho lần xếp sau; 'UPCOMING' dời cả các ca đã xếp chưa tới giờ vào ca.
// base: giá trị người sửa đang nhìn thấy; người khác vừa sửa xong thì báo để tải lại, không ghi đè lên nhau.
async function updateTemplate(user, id, body) {
  const applyTo = body.applyTo ?? 'NEW';
  if (!['NEW', 'UPCOMING'].includes(applyTo)) throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa chọn cách áp dụng giờ mới');
  const early = await earlyMinutes();
  const result = await withTransaction(async (conn) => {
    const old = await loadTemplate(user, id, conn, 'FOR UPDATE');
    if (body.base && Object.entries(snapshot(old)).some(([k, v]) => body.base[k] !== undefined && body.base[k] !== v)) {
      throw new HttpError(409, 'SHIFT_TEMPLATE_CHANGED', `${old.name} vừa được người khác sửa. Đã tải lại số liệu mới, kiểm tra rồi sửa tiếp`);
    }
    const next = readTemplate(body, old);
    const now = nowVN();
    const { venueId } = old;

    // Giảm số người cần thì các ngày đã xếp dư người phải được gỡ bớt trước
    if (next.staffNeeded < old.staffNeeded) {
      const [over] = await conn.query(
        `SELECT work_date, COUNT(*) AS n FROM shift_assignments WHERE template_id = ? AND ends_at > ?
          GROUP BY work_date HAVING COUNT(*) > ? ORDER BY work_date LIMIT 1`,
        [id, now, next.staffNeeded],
      );
      if (over[0]) throw new HttpError(409, 'SHIFT_OVER_CAPACITY', `Ngày ${dayText(over[0].work_date)} đã xếp ${over[0].n} người cho ca này, gỡ bớt trước khi giảm xuống ${next.staffNeeded} người`);
    }

    let plan = { moved: [], kept: [] };
    if (next.timeChanged && applyTo === 'UPCOMING') {
      plan = await planMove(conn, await lockUnfinished(conn, id, now, early), next, now, early, 'FOR SHARE');
      if (plan.conflicts.length) {
        const c = plan.conflicts[0];
        const more = plan.conflicts.length > 1 ? ` và ${plan.conflicts.length - 1} trường hợp khác` : '';
        throw new HttpError(409, 'SHIFT_OVERLAP', `Giờ mới làm ${c.fullName} trùng với ${c.otherShift || 'ca khác'} ${c.otherStart.slice(11, 16)}–${c.otherEnd.slice(11, 16)} ngày ${dayText(c.otherStart)}${more}. Chưa thay đổi gì`, { conflicts: plan.conflicts });
      }
      if (plan.moved.length) {
        await conn.query(
          'UPDATE shift_assignments SET starts_at = TIMESTAMP(work_date, ?), ends_at = TIMESTAMP(work_date, ?) + INTERVAL ? MINUTE WHERE id IN (?)',
          [next.start, next.start, next.length, plan.moved.map((a) => a.id)],
        );
      }
    }
    await conn.query('UPDATE shift_templates SET name = ?, start_time = ?, end_time = ?, staff_needed = ?, is_active = ? WHERE id = ?', [next.name, next.start, next.end, next.staffNeeded, next.active, id])
      .catch((err) => { throw duplicateName(err); });
    // Đổi tên: ca chưa kết thúc hiện tên mới, ca đã qua giữ tên lúc làm
    if (next.name !== old.name) await conn.query('UPDATE shift_assignments SET shift_name = ? WHERE template_id = ? AND ends_at > ?', [next.name, id, now]);
    await audit.log(conn, {
      actorId: user.id, venueId, actionType: 'SAVE_SHIFT_TEMPLATE', entityType: 'SHIFT_TEMPLATE', entityId: id,
      oldValues: snapshot(old), newValues: { ...snapshot(next), ...(plan.moved.length && { movedShifts: plan.moved.length }) },
    });
    return { venueId, moved: plan.moved.length, kept: plan.kept.length };
  }, DEADLOCK_RETRY);
  return { templates: await listTemplates(user, result.venueId), moved: result.moved, kept: result.kept };
}

// Xóa hẳn mẫu ca. Ca đang diễn ra thì chưa xóa được. Còn ca sắp tới thì phải xác nhận gỡ đúng số ca đã thấy (removeUpcoming).
// Ca đã làm, chấm công và lương cũ giữ nguyên vì đã lưu riêng tên và giờ ca.
async function deleteTemplate(user, id, { removeUpcoming } = {}) {
  const early = await earlyMinutes();
  const venueId = await withTransaction(async (conn) => {
    const old = await loadTemplate(user, id, conn, 'FOR UPDATE');
    const now = nowVN();
    const { running, upcoming } = await lockUnfinished(conn, id, now, early);
    if (running.length) {
      const ends = running.map((a) => a.ends_at).sort().at(-1);
      throw new HttpError(409, 'SHIFT_TEMPLATE_RUNNING', `${old.name} đang diễn ra (${[...new Set(running.map((a) => a.full_name))].join(', ')}). Xóa được sau ${ends.slice(11, 16)} ngày ${dayText(ends)}, hoặc chọn Ngừng dùng ngay bây giờ`);
    }
    if (upcoming.length && Number(removeUpcoming) !== upcoming.length) {
      throw new HttpError(409, 'SHIFT_TEMPLATE_IN_USE', removeUpcoming === undefined
        ? `${old.name} còn ${upcoming.length} lượt đã xếp sắp tới. Xác nhận gỡ các lượt này, hoặc chọn Ngừng dùng để giữ lịch`
        : `Lịch của ${old.name} vừa thay đổi, hiện còn ${upcoming.length} lượt sắp tới. Kiểm tra lại rồi xóa`, { upcoming: upcoming.length });
    }
    if (upcoming.length) await conn.query('DELETE FROM shift_assignments WHERE id IN (?)', [upcoming.map((a) => a.id)]);
    await conn.query('DELETE FROM shift_templates WHERE id = ?', [id]); // ca đã làm: template_id về NULL theo khóa ngoại
    await audit.log(conn, {
      actorId: user.id, venueId: old.venueId, actionType: 'DELETE_SHIFT_TEMPLATE', entityType: 'SHIFT_TEMPLATE', entityId: id, oldValues: snapshot(old),
      ...(upcoming.length && { newValues: { removedShifts: upcoming.map((a) => `${a.full_name} ${dayText(a.work_date)}`) } }),
    });
    return old.venueId;
  }, DEADLOCK_RETRY);
  return { templates: await listTemplates(user, venueId) };
}

// ---------- Lịch ca ----------
function assertRange(from, to) {
  assertDate(from, 'from');
  assertDate(to, 'to');
  if (to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > 62) throw new HttpError(400, 'VALIDATION_ERROR', 'Khoảng ngày tối đa 62 ngày');
}

const toAssignment = (r) => ({
  id: r.id, userId: r.user_id, fullName: r.full_name, templateId: r.template_id, shiftName: r.shift_name, workDate: r.work_date,
  startsAt: r.starts_at, endsAt: r.ends_at, clockIn: r.clock_in ?? null, clockOut: r.clock_out ?? null,
});

const ASSIGNMENT_SELECT = `
  SELECT a.id, a.user_id, u.full_name, a.template_id, COALESCE(a.shift_name, t.name) AS shift_name, a.work_date, ${DT('a.starts_at')} AS starts_at, ${DT('a.ends_at')} AS ends_at,
         ${DT('MIN(r.clock_in)')} AS clock_in, ${DT('MAX(r.clock_out)')} AS clock_out
    FROM shift_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN shift_templates t ON t.id = a.template_id
    LEFT JOIN attendance_records r ON r.assignment_id = a.id`;

async function schedule(user, { venueId, from, to }) {
  const venue = scopeVenue(user, venueId);
  assertRange(from, to);
  const [staff] = await pool.query("SELECT id, full_name, role FROM users WHERE venue_id = ? AND role IN ('MANAGER', 'STAFF') AND is_active = TRUE ORDER BY role, id", [venue]);
  const [rows] = await pool.query(`${ASSIGNMENT_SELECT} WHERE a.venue_id = ? AND a.work_date BETWEEN ? AND ? GROUP BY a.id ORDER BY a.work_date, a.starts_at`, [venue, from, to]);
  return { venueId: venue, staff: staff.map((s) => ({ userId: s.id, fullName: s.full_name, role: s.role })), templates: await listTemplates(user, venue), assignments: rows.map(toAssignment) };
}

async function assign(user, { userId, workDate, templateId }) {
  assertDate(workDate, 'workDate');
  const person = await staffOf(Number(userId));
  assertVenue(user, person.venue_id);
  return withTransaction(async (conn) => {
    // Khóa đúng mẫu ca trước rồi mới tới người: hai người xếp cùng một ca cùng lúc phải chờ nhau, nên không bao giờ vượt số người cần.
    // Giờ ca, số người, trạng thái đều đọc dưới khóa: Admin đang sửa, ngừng dùng hay xóa mẫu ca thì lượt xếp chờ xong rồi dùng số mới.
    // Luôn khóa theo thứ tự mẫu ca -> người để không tạo vòng chờ (deadlock).
    const [[row]] = await conn.query('SELECT * FROM shift_templates WHERE id = ? AND venue_id = ? FOR UPDATE', [Number(templateId), person.venue_id]);
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mẫu ca của cơ sở này');
    if (!row.is_active) throw new HttpError(409, 'SHIFT_TEMPLATE_INACTIVE', `${row.name} đã ngừng dùng, chọn ca khác`);
    const t = toTemplate(row);
    const startsAt = `${workDate} ${t.start}:00`;
    const endsAt = addMinutes(startsAt, shiftLength(t.start, t.end));
    const [taken] = await conn.query(
      'SELECT u.full_name FROM shift_assignments a JOIN users u ON u.id = a.user_id WHERE a.template_id = ? AND a.work_date = ?',
      [t.id, workDate],
    );
    if (taken.length >= t.staffNeeded) {
      throw new HttpError(409, 'SHIFT_FULL', `${t.name} ngày ${dayText(workDate)} đã đủ ${t.staffNeeded} người (${taken.map((r) => r.full_name).join(', ')})`);
    }
    await lockStaff(conn, person.id); // xếp ca cho cùng một người lần lượt
    // Đọc bằng khóa để thấy cả ca vừa được người khác xếp (hoặc dời giờ) trong lúc chờ
    const [overlap] = await conn.query('SELECT id FROM shift_assignments WHERE user_id = ? AND starts_at < ? AND ends_at > ? FOR SHARE', [person.id, endsAt, startsAt]);
    if (overlap[0]) throw new HttpError(409, 'SHIFT_OVERLAP', `${person.full_name} đã có ca trùng giờ`);
    const [res] = await conn.query(
      'INSERT INTO shift_assignments (venue_id, user_id, template_id, shift_name, work_date, starts_at, ends_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [person.venue_id, person.id, t.id, t.name, workDate, startsAt, endsAt, user.id],
    ).catch((err) => { throw err.code === 'ER_DUP_ENTRY' ? new HttpError(409, 'SHIFT_OVERLAP', `${person.full_name} đã được xếp ${t.name} ngày này`) : err; });
    await audit.log(conn, { actorId: user.id, venueId: person.venue_id, actionType: 'ASSIGN_SHIFT', entityType: 'SHIFT', entityId: res.insertId, newValues: { userId: person.id, workDate, shift: t.name } });
    return { id: res.insertId };
  }, DEADLOCK_RETRY);
}

async function unassign(user, id) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM shift_assignments WHERE id = ? FOR UPDATE', [id]);
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy ca');
    assertVenue(user, rows[0].venue_id);
    const [used] = await conn.query('SELECT id FROM attendance_records WHERE assignment_id = ? LIMIT 1', [id]);
    if (used[0]) throw new HttpError(409, 'SHIFT_HAS_ATTENDANCE', 'Ca đã có chấm công, không xóa được');
    await conn.query('DELETE FROM shift_assignments WHERE id = ?', [id]);
    await audit.log(conn, { actorId: user.id, venueId: rows[0].venue_id, actionType: 'UNASSIGN_SHIFT', entityType: 'SHIFT', entityId: id, oldValues: { userId: rows[0].user_id, workDate: rows[0].work_date } });
    return { ok: true };
  });
}

// ---------- Vào ca, ra ca ----------
// Giờ được tính công: tự chấm theo ca thì tính từ giờ bắt đầu ca (vào sớm không tính) tới lúc ra ca (không quá giờ hết ca).
// Quản lý ghi bù hoặc sửa thì tính đúng giờ đã ghi, vì đó là phần làm thêm đã được duyệt kèm lý do.
const countedStart = (r) => (r.source === 'SELF' && r.starts_at && r.clock_in < r.starts_at ? r.starts_at : r.clock_in);
const toRecord = (r) => ({
  id: r.id, userId: r.user_id, fullName: r.full_name, assignmentId: r.assignment_id, shiftName: r.shift_name ?? null,
  shiftStart: r.starts_at ?? null, shiftEnd: r.ends_at ?? null,
  clockIn: r.clock_in, clockOut: r.clock_out, minutes: r.clock_out ? Math.max(0, minutesBetween(countedStart(r), r.clock_out)) : null,
  lateMinutes: r.source === 'SELF' && r.starts_at ? Math.max(0, minutesBetween(r.starts_at, r.clock_in)) : 0,
  autoClosed: Boolean(r.auto_closed), source: r.source, note: r.note,
  cashExpected: r.cash_expected ?? null, cashCounted: r.cash_counted ?? null,
  cashDiff: r.cash_expected === null || r.cash_expected === undefined || r.cash_counted === null || r.cash_counted === undefined ? null : r.cash_counted - r.cash_expected,
});
const RECORD_SELECT = `
  SELECT r.id, r.user_id, u.full_name, r.assignment_id, COALESCE(a.shift_name, t.name) AS shift_name, ${DT('r.clock_in')} AS clock_in, ${DT('r.clock_out')} AS clock_out,
         ${DT('a.starts_at')} AS starts_at, ${DT('a.ends_at')} AS ends_at, r.source, r.auto_closed, r.note, r.cash_expected, r.cash_counted
    FROM attendance_records r JOIN users u ON u.id = r.user_id
    LEFT JOIN shift_assignments a ON a.id = r.assignment_id LEFT JOIN shift_templates t ON t.id = a.template_id`;

async function openRecord(userId, db = pool) {
  const [rows] = await db.query(`${RECORD_SELECT} WHERE r.user_id = ? AND r.clock_out IS NULL`, [userId]);
  return rows[0] ? toRecord(rows[0]) : null;
}

// Đang trong ca hợp lệ: có lượt chưa ra ca, gắn với ca được phân công tại đúng cơ sở, và ca chưa hết giờ.
// Kiểm tra cả giờ hết ca, không chờ tác vụ nền tự kết thúc ca.
async function activeDuty(user, db = pool) {
  const [rows] = await db.query(
    `SELECT r.id, ${DT('a.ends_at')} AS ends_at, COALESCE(a.shift_name, t.name) AS shift_name FROM attendance_records r
       JOIN shift_assignments a ON a.id = r.assignment_id LEFT JOIN shift_templates t ON t.id = a.template_id
      WHERE r.user_id = ? AND r.venue_id = ? AND r.clock_out IS NULL AND a.ends_at > ?`,
    [user.id, user.venueId ?? 0, nowVN()],
  );
  return rows[0] ?? null;
}

async function assertOnDuty(user) {
  if (user.role === 'ADMIN') throw new HttpError(403, 'ADMIN_NO_FRONTLINE', 'Tài khoản quản trị không đặt sân, bán hàng hay check-in. Việc này do nhân sự cơ sở làm trong ca trực.');
  if (!(await activeDuty(user))) {
    throw new HttpError(403, 'NOT_ON_DUTY', 'Bạn chưa vào ca trực nên chưa thao tác được. Vào trang Chấm công để vào ca theo lịch đã được phân công.');
  }
}

// Ca sắp tới gần nhất chưa chấm công, để báo cho nhân viên khi chưa vào ca được
async function nextShift(userId, now, db = pool) {
  const [rows] = await db.query(
    `SELECT COALESCE(a.shift_name, t.name) AS name, ${DT('a.starts_at')} AS starts_at, ${DT('a.ends_at')} AS ends_at FROM shift_assignments a
       LEFT JOIN shift_templates t ON t.id = a.template_id LEFT JOIN attendance_records r ON r.assignment_id = a.id
      WHERE a.user_id = ? AND a.ends_at > ? AND r.id IS NULL ORDER BY a.starts_at LIMIT 1`,
    [userId, now],
  );
  return rows[0] ?? null;
}

async function clockIn(user) {
  if (!user.venueId) throw new HttpError(409, 'NO_VENUE', 'Tài khoản chưa được gán cơ sở');
  const now = nowVN();
  const early = await earlyMinutes();
  try {
    await withTransaction(async (conn) => {
      await lockStaff(conn, user.id);
      if (await openRecord(user.id, conn)) throw new HttpError(409, 'ALREADY_CLOCKED_IN', 'Bạn đang trong ca, cần ra ca trước');
      // Chỉ vào ca theo lịch được phân công tại đúng cơ sở của mình, trong khung giờ ca (cho phép sớm vài phút).
      // Không có ca thì không vào được: tránh làm thay người khác hay tự ý vào ca để tính lương.
      const [shifts] = await conn.query(
        `SELECT a.id, ${DT('a.starts_at')} AS starts_at, COALESCE(a.shift_name, t.name) AS name FROM shift_assignments a LEFT JOIN shift_templates t ON t.id = a.template_id
           LEFT JOIN attendance_records r ON r.assignment_id = a.id
          WHERE a.user_id = ? AND a.venue_id = ? AND a.starts_at <= ? AND a.ends_at > ? AND r.id IS NULL ORDER BY a.starts_at LIMIT 1`,
        [user.id, user.venueId, addMinutes(now, early), now],
      );
      if (!shifts[0]) {
        const next = await nextShift(user.id, now, conn);
        throw new HttpError(409, 'NO_ASSIGNED_SHIFT', next
          ? `Chưa tới giờ vào ca. Ca tới của bạn: ${next.name} ${next.starts_at.slice(8, 10)}/${next.starts_at.slice(5, 7)} lúc ${next.starts_at.slice(11, 16)}, được vào sớm tối đa ${early} phút.`
          : 'Bạn không có ca nào được phân công lúc này. Liên hệ quản lý để được xếp ca.');
      }
      const late = minutesBetween(shifts[0].starts_at, now);
      const [res] = await conn.query('INSERT INTO attendance_records (venue_id, user_id, assignment_id, clock_in, source) VALUES (?, ?, ?, ?, ?)', [user.venueId, user.id, shifts[0].id, now, 'SELF']);
      await audit.log(conn, {
        actorId: user.id, venueId: user.venueId, actionType: 'CLOCK_IN', entityType: 'ATTENDANCE', entityId: res.insertId,
        newValues: { shift: shifts[0].name, shiftStart: shifts[0].starts_at, clockIn: now, lateMinutes: late > 0 ? late : 0 },
      });
    });
  } catch (err) {
    // Bấm hai lần cùng lúc: ràng buộc một lượt đang mở chặn lượt thứ hai
    if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'ALREADY_CLOCKED_IN', 'Bạn đang trong ca, cần ra ca trước');
    throw err;
  }
  return myStatus(user);
}

// Tiền mặt người này thu trong lượt chấm công: đơn tại quầy trả tiền mặt (đã gồm dịch vụ bán kèm) và hóa đơn bán lẻ tiền mặt
const vnEpoch = (dt) => Math.floor(Date.parse(`${dt.replace(' ', 'T')}+07:00`) / 1000);
async function cashCollected(db, userId, from, to) {
  const [[b]] = await db.query(
    "SELECT COALESCE(SUM(total_amount), 0) AS n FROM bookings WHERE created_by = ? AND booking_source = 'POS' AND payment_method = 'CASH' AND UNIX_TIMESTAMP(created_at) BETWEEN ? AND ?",
    [userId, vnEpoch(from), vnEpoch(to)],
  );
  const [[o]] = await db.query(
    "SELECT COALESCE(SUM(total_service_amount), 0) AS n FROM service_orders WHERE sold_by = ? AND booking_id IS NULL AND payment_method = 'CASH' AND UNIX_TIMESTAMP(created_at) BETWEEN ? AND ?",
    [userId, vnEpoch(from), vnEpoch(to)],
  );
  // Tiền mặt đã trả lại khách trong lượt này lấy từ tiền vừa thu nên phải trừ; trả nhiều hơn thu thì phần dư lấy từ quỹ cơ sở, người trực không phải bù
  const [[r]] = await db.query(
    "SELECT COALESCE(SUM(COALESCE(b.refund_amount, b.total_amount)), 0) AS n FROM refund_requests r JOIN bookings b ON b.id = r.booking_id WHERE r.handled_by = ? AND r.paid_method = 'CASH' AND UNIX_TIMESTAMP(r.handled_at) BETWEEN ? AND ?",
    [userId, vnEpoch(from), vnEpoch(to)],
  );
  return Math.max(0, Number(b.n) + Number(o.n) - Number(r.n));
}

// Kết ca: nhân viên tự đếm tiền mặt đang giữ (đếm mù), hệ thống so với số đã ghi nhận. Đơn ảo nhập khống sẽ làm lệch tiền
async function clockOut(user, body = {}) {
  const now = nowVN();
  const counted = body.cashCounted === undefined || body.cashCounted === null || body.cashCounted === '' ? null : Number(body.cashCounted);
  if (counted !== null && !(Number.isInteger(counted) && counted >= 0 && counted <= 1e9)) throw new HttpError(400, 'VALIDATION_ERROR', 'Số tiền đếm được phải là số nguyên không âm');
  let cash = null;
  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT r.id, r.venue_id, ${DT('r.clock_in')} AS clock_in, ${DT('a.ends_at')} AS ends_at FROM attendance_records r
         LEFT JOIN shift_assignments a ON a.id = r.assignment_id WHERE r.user_id = ? AND r.clock_out IS NULL FOR UPDATE`,
      [user.id],
    );
    if (!rows[0]) throw new HttpError(409, 'NOT_CLOCKED_IN', 'Bạn chưa vào ca');
    // Ra ca muộn hơn giờ hết ca không được tính thêm: làm thêm phải được quản lý ghi nhận kèm lý do
    if (now <= rows[0].clock_in) throw new HttpError(409, 'TOO_SOON', 'Vừa vào ca, hãy thử lại sau ít giây');
    // Ca bị dời giờ sau khi đã vào ca thì đóng lượt ngay sau giờ vào (không tính công), không để kẹt lượt mở
    const capped = rows[0].ends_at && rows[0].ends_at < now ? rows[0].ends_at : now;
    const out = capped > rows[0].clock_in ? capped : addMinutes(rows[0].clock_in, 1 / 60);
    const expected = await cashCollected(conn, user.id, rows[0].clock_in, now);
    await conn.query('UPDATE attendance_records SET clock_out = ?, cash_expected = ?, cash_counted = ? WHERE id = ?', [out, expected, counted, rows[0].id]);
    cash = { expected, counted, diff: counted === null ? null : counted - expected };
    await audit.log(conn, { actorId: user.id, venueId: rows[0].venue_id, actionType: 'CLOCK_OUT', entityType: 'ATTENDANCE', entityId: rows[0].id, newValues: { clockOut: out, cashExpected: expected, cashCounted: counted } });
  });
  return { ...(await myStatus(user)), cash };
}

// Tác vụ nền: hết giờ ca mà chưa ra ca thì tự kết thúc đúng tại giờ hết ca, để không tính lương sai
async function autoClockOut() {
  const now = nowVN();
  const [rows] = await pool.query(
    `SELECT r.id, r.user_id, r.venue_id, ${DT('GREATEST(a.ends_at, r.clock_in + INTERVAL 1 SECOND)')} AS ends_at FROM attendance_records r
       JOIN shift_assignments a ON a.id = r.assignment_id WHERE r.clock_out IS NULL AND a.ends_at <= ?`,
    [now],
  );
  for (const r of rows) {
    const [[rec]] = await pool.query(`SELECT ${DT('clock_in')} AS clock_in FROM attendance_records WHERE id = ?`, [r.id]);
    const expected = rec ? await cashCollected(pool, r.user_id, rec.clock_in, r.ends_at) : null;
    const [res] = await pool.query("UPDATE attendance_records SET clock_out = ?, auto_closed = TRUE, cash_expected = ?, note = 'Hệ thống tự kết thúc khi hết giờ ca' WHERE id = ? AND clock_out IS NULL", [r.ends_at, expected, r.id]);
    if (res.affectedRows) await audit.log(pool, { actorId: null, venueId: r.venue_id, actionType: 'AUTO_CLOCK_OUT', entityType: 'ATTENDANCE', entityId: r.id, newValues: { userId: r.user_id, clockOut: r.ends_at } });
  }
  return rows.length;
}

// Trạng thái của chính mình: lượt đang mở, lịch ca 7 ngày tới, tổng giờ trong tháng
async function myStatus(user) {
  const now = nowVN();
  const today = now.slice(0, 10);
  const weekEnd = addMinutes(`${today} 00:00:00`, 7 * 1440).slice(0, 10);
  const [shifts] = await pool.query(`${ASSIGNMENT_SELECT} WHERE a.user_id = ? AND a.work_date BETWEEN ? AND ? GROUP BY a.id ORDER BY a.starts_at`, [user.id, today, weekEnd]);
  const [records] = await pool.query(`${RECORD_SELECT} WHERE r.user_id = ? AND r.clock_in >= ? ORDER BY r.clock_in DESC`, [user.id, `${today.slice(0, 7)}-01 00:00:00`]);
  const list = records.map(toRecord);
  const duty = await activeDuty(user);
  return {
    now, open: list.find((r) => !r.clockOut) ?? null, onDuty: Boolean(duty), dutyEndsAt: duty?.ends_at ?? null,
    nextShift: duty ? null : await nextShift(user.id, now), earlyMinutes: await earlyMinutes(), lateGraceMinutes: await lateGraceMinutes(),
    shifts: shifts.map(toAssignment), records: list, monthMinutes: list.reduce((s, r) => s + (r.minutes ?? 0), 0),
  };
}

// Ai đang trong ca: lượt chưa ra ca của cơ sở
async function onDuty(user, venueId) {
  const venue = scopeVenue(user, venueId);
  const [rows] = await pool.query(`${RECORD_SELECT} WHERE r.venue_id = ? AND r.clock_out IS NULL ORDER BY r.clock_in`, [venue]);
  const now = nowVN();
  return rows.map((r) => ({ ...toRecord(r), minutes: minutesBetween(r.clock_in, now) }));
}

// ---------- Quản lý sửa chấm công ----------
async function listAttendance(user, { venueId, month }) {
  const venue = scopeVenue(user, venueId);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa chọn tháng hợp lệ');
  const [rows] = await pool.query(`${RECORD_SELECT} WHERE r.venue_id = ? AND r.clock_in >= ? AND r.clock_in < DATE_ADD(?, INTERVAL 1 MONTH) ORDER BY r.clock_in DESC`, [venue, `${month}-01`, `${month}-01`]);
  return rows.map(toRecord);
}

async function writeRecord(conn, user, person, { clockIn, clockOut }, excludeId) {
  if (clockOut && clockOut <= clockIn) throw new HttpError(400, 'VALIDATION_ERROR', 'Giờ ra phải sau giờ vào');
  if (clockOut && minutesBetween(clockIn, clockOut) > 24 * 60) throw new HttpError(400, 'VALIDATION_ERROR', 'Một lượt chấm công không quá 24 giờ');
  if (clockIn > nowVN() || (clockOut && clockOut > nowVN())) throw new HttpError(400, 'VALIDATION_ERROR', 'Không ghi giờ trong tương lai');
  await assertMonthOpen(conn, person.venue_id, clockIn);
  const [overlap] = await conn.query(
    'SELECT id FROM attendance_records WHERE user_id = ? AND id <> ? AND clock_in < ? AND COALESCE(clock_out, ?) > ?',
    [person.id, excludeId ?? 0, clockOut ?? '9999-12-31 00:00:00', '9999-12-31 00:00:00', clockIn],
  );
  if (overlap[0]) throw new HttpError(409, 'ATTENDANCE_OVERLAP', 'Trùng giờ với lượt chấm công khác');
}

// Quản lý ghi bù lượt quên chấm. Không tự ghi cho mình vì ảnh hưởng trực tiếp tới lương của mình.
async function addAttendance(user, body) {
  const person = await staffOf(Number(body.userId));
  assertVenue(user, person.venue_id);
  if (person.id === user.id) throw new HttpError(409, 'CANNOT_EDIT_OWN_ATTENDANCE', 'Không được tự sửa chấm công của mình');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!note) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi lý do');
  const clockIn = normalizeDateTime(body.clockIn, 'clockIn');
  const clockOut = normalizeDateTime(body.clockOut, 'clockOut');
  // Tìm ca ứng với giờ vào: ít nhất 15 phút trước giờ ca, hoặc theo mức vào sớm đang đặt nếu lớn hơn
  const early = Math.max(15, await earlyMinutes());
  return withTransaction(async (conn) => {
    await lockStaff(conn, person.id);
    await writeRecord(conn, user, person, { clockIn, clockOut });
    const [shifts] = await conn.query('SELECT id FROM shift_assignments WHERE user_id = ? AND starts_at <= ? AND ends_at > ? LIMIT 1', [person.id, addMinutes(clockIn, early), clockIn]);
    const [res] = await conn.query(
      'INSERT INTO attendance_records (venue_id, user_id, assignment_id, clock_in, clock_out, source, note, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [person.venue_id, person.id, shifts[0]?.id ?? null, clockIn, clockOut, 'MANAGER', note, user.id],
    );
    await audit.log(conn, { actorId: user.id, venueId: person.venue_id, actionType: 'ADD_ATTENDANCE', entityType: 'ATTENDANCE', entityId: res.insertId, newValues: { userId: person.id, clockIn, clockOut }, reason: note });
    return { id: res.insertId };
  });
}

async function updateAttendance(user, id, body) {
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!note) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi lý do');
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(`SELECT id, user_id, venue_id, ${DT('clock_in')} AS clock_in, ${DT('clock_out')} AS clock_out FROM attendance_records WHERE id = ? FOR UPDATE`, [id]);
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy lượt chấm công');
    const old = rows[0];
    assertVenue(user, old.venue_id);
    if (old.user_id === user.id) throw new HttpError(409, 'CANNOT_EDIT_OWN_ATTENDANCE', 'Không được tự sửa chấm công của mình');
    const person = await staffOf(old.user_id, conn);
    const clockIn = body.clockIn === undefined ? old.clock_in : normalizeDateTime(body.clockIn, 'clockIn');
    const clockOut = body.clockOut === undefined ? old.clock_out : body.clockOut === null ? null : normalizeDateTime(body.clockOut, 'clockOut');
    await assertMonthOpen(conn, old.venue_id, old.clock_in);
    await writeRecord(conn, user, person, { clockIn, clockOut }, id);
    await conn.query("UPDATE attendance_records SET clock_in = ?, clock_out = ?, note = ?, source = 'MANAGER', updated_by = ? WHERE id = ?", [clockIn, clockOut, note, user.id, id]);
    await audit.log(conn, { actorId: user.id, venueId: old.venue_id, actionType: 'EDIT_ATTENDANCE', entityType: 'ATTENDANCE', entityId: id, oldValues: { clockIn: old.clock_in, clockOut: old.clock_out }, newValues: { clockIn, clockOut }, reason: note });
    return { ok: true };
  });
}

// ---------- Ngày lễ ----------
async function listHolidays(year) {
  const y = Number(year) || Number(nowVN().slice(0, 4));
  const [rows] = await pool.query("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name, legal_ref, source, choice_key FROM public_holidays WHERE YEAR(holiday_date) = ? ORDER BY holiday_date", [y]);
  return rows.map((r) => ({ date: r.date, name: r.name, legalRef: r.legal_ref, source: r.source, choiceKey: r.choice_key }));
}

async function addHoliday(user, { date, name, legalRef }) {
  assertDate(date, 'date');
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần tên ngày lễ');
  if (typeof legalRef !== 'string' || !legalRef.trim()) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần ghi căn cứ pháp lý');
  try {
    await pool.query('INSERT INTO public_holidays (holiday_date, name, legal_ref, updated_by) VALUES (?, ?, ?, ?)', [date, name.trim(), legalRef.trim(), user.id]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'HOLIDAY_EXISTS', 'Ngày này đã là ngày lễ');
    throw err;
  }
  await audit.log(pool, { actorId: user.id, actionType: 'ADD_HOLIDAY', entityType: 'HOLIDAY', entityId: 0, newValues: { date, name: name.trim() }, reason: legalRef.trim() });
  return { holidays: await listHolidays(date.slice(0, 4)) };
}

async function removeHoliday(user, date) {
  assertDate(date, 'date');
  const [res] = await pool.query("DELETE FROM public_holidays WHERE holiday_date = ? AND source = 'MANUAL'", [date]);
  if (!res.affectedRows) {
    const [[found]] = await pool.query('SELECT holiday_date FROM public_holidays WHERE holiday_date = ?', [date]);
    if (found) throw new HttpError(409, 'LEGAL_HOLIDAY', 'Đây là ngày lễ luật định theo gói quy định, không bỏ được. Ngày được chọn phương án thì đổi ở mục lịch nghỉ lễ');
    throw new HttpError(404, 'NOT_FOUND', 'Không có ngày lễ này');
  }
  await audit.log(pool, { actorId: user.id, actionType: 'REMOVE_HOLIDAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { date } });
  return { holidays: await listHolidays(date.slice(0, 4)) };
}

// Ngày lễ quanh một tháng (lấy thêm 7 ngày trước để xét nghỉ bù của lễ cuối tháng trước)
async function holidaysAround(month, db = pool) {
  const [rows] = await db.query(
    "SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name FROM public_holidays WHERE holiday_date >= DATE_SUB(?, INTERVAL 7 DAY) AND holiday_date < DATE_ADD(?, INTERVAL 1 MONTH)",
    [`${month}-01`, `${month}-01`],
  );
  return new Map(rows.map((r) => [r.date, r.name]));
}

// Các lượt đã ra ca của một người bắt đầu trong tháng, kèm độ dài ca theo lịch
async function closedRecords(userId, month, db = pool) {
  const [rows] = await db.query(
    `SELECT ${DT('r.clock_in')} AS clock_in, ${DT('r.clock_out')} AS clock_out, ${DT('a.starts_at')} AS starts_at, r.source,
            TIMESTAMPDIFF(MINUTE, a.starts_at, a.ends_at) AS shift_minutes
       FROM attendance_records r LEFT JOIN shift_assignments a ON a.id = r.assignment_id
      WHERE r.user_id = ? AND r.clock_out IS NOT NULL AND r.clock_in >= ? AND r.clock_in < DATE_ADD(?, INTERVAL 1 MONTH)`,
    [userId, `${month}-01`, `${month}-01`],
  );
  const [[{ open }]] = await db.query('SELECT COUNT(*) AS open FROM attendance_records WHERE user_id = ? AND clock_out IS NULL AND clock_in < DATE_ADD(?, INTERVAL 1 MONTH)', [userId, `${month}-01`]);
  return { records: rows.map((r) => ({ clockIn: countedStart(r), clockOut: r.clock_out, shiftMinutes: r.shift_minutes })), open: Number(open) };
}

module.exports = {
  listTemplates, clockRules, templateImpact, createTemplate, updateTemplate, deleteTemplate, schedule, assign, unassign, clockIn, clockOut, myStatus, onDuty, assertOnDuty, autoClockOut,
  listAttendance, addAttendance, updateAttendance, listHolidays, addHoliday, removeHoliday, holidaysAround, closedRecords, nowVN,
};
