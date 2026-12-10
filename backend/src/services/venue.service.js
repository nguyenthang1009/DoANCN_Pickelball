const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const { toMinutes, toTime, hhmm, assertHalfHour, nowInVietnam } = require('../utils/time');
const { assertRequired } = require('../utils/validators');
const priceRuleService = require('./priceRule.service');
const audit = require('./audit.service');

function toVenue(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    openTime: hhmm(row.open_time),
    closeTime: hhmm(row.close_time),
    managerId: row.manager_id,
    isActive: Boolean(row.is_active),
    deletedAt: row.deleted_at ?? null,
  };
}

// Cơ sở đã xóa vẫn còn trong CSDL để giữ hóa đơn, sổ sách; mặc định không hiện ở danh sách
async function list({ includeInactive = false, includeDeleted = false } = {}) {
  const where = [];
  if (!includeInactive) where.push('is_active = TRUE');
  if (!includeDeleted) where.push('deleted_at IS NULL');
  const [rows] = await pool.query(`SELECT * FROM venues ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`);
  return rows.map(toVenue);
}

async function getOrThrow(id, db = pool) {
  const [rows] = await db.query('SELECT * FROM venues WHERE id = ?', [id]);
  if (!rows[0]) throw new HttpError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy cơ sở');
  return toVenue(rows[0]);
}

// Khóa dòng cơ sở trước khi đọc đơn đặt: lượt đặt sân đang chạy dở phải xong trước (hoặc chờ sau) khi đổi giờ, tạm ngừng, xóa.
// Nhờ vậy không có đơn nào lọt vào giữa lúc kiểm tra và lúc lưu.
async function lockOrThrow(id, conn) {
  await conn.query('SELECT id FROM venues WHERE id = ? FOR UPDATE', [id]);
  const venue = await getOrThrow(id, conn);
  if (venue.deletedAt) throw new HttpError(409, 'VENUE_DELETED', `${venue.name} đã bị xóa, không sửa được nữa`);
  return venue;
}

// BR01: giờ mở/đóng là bội số 30 phút, giờ đóng sau giờ mở
function validateHours(openTime, closeTime) {
  const open = toMinutes(openTime, 'openTime');
  const close = toMinutes(closeTime, 'closeTime');
  assertHalfHour(open, 'openTime');
  assertHalfHour(close, 'closeTime');
  if (close <= open) throw new HttpError(400, 'VALIDATION_ERROR', 'Giờ đóng cửa phải sau giờ mở cửa');
  return { open, close };
}

function cleanText(value, field, max) {
  const s = String(value ?? '').trim();
  if (!s) throw new HttpError(400, 'VALIDATION_ERROR', `${field} không được để trống`);
  if (s.length > max) throw new HttpError(400, 'VALIDATION_ERROR', `${field} dài tối đa ${max} ký tự`);
  return s;
}

async function create({ name, address, openTime = '06:00', closeTime = '22:00' }, actor) {
  assertRequired({ name, address }, ['name', 'address']);
  const cleanName = cleanText(name, 'Tên cơ sở', 150);
  const cleanAddress = cleanText(address, 'Địa chỉ', 255);
  validateHours(openTime, closeTime);
  return withTransaction(async (conn) => {
    const [result] = await conn.query(
      'INSERT INTO venues (name, address, open_time, close_time) VALUES (?, ?, ?, ?)',
      [cleanName, cleanAddress, openTime, closeTime],
    );
    const venue = await getOrThrow(result.insertId, conn);
    await audit.log(conn, { actorId: actor.id, venueId: venue.id, actionType: 'CREATE_VENUE', entityType: 'VENUE', entityId: venue.id, newValues: venue });
    return venue;
  });
}

// Các ô đã đặt còn hiệu lực (đã trả tiền hoặc đang giữ chỗ chờ trả) từ một ngày trở đi.
// fromNow = true: bỏ các ô hôm nay đã chơi xong.
async function activeSlots(conn, venueId, { fromNow }) {
  const now = nowInVietnam();
  const [rows] = await conn.query(
    `SELECT b.booking_code, DATE_FORMAT(s.booking_date, '%Y-%m-%d') AS date, DATE_FORMAT(s.booking_date, '%d/%m') AS day,
            TIME_TO_SEC(s.start_time) / 60 AS start_min, TIME_TO_SEC(s.end_time) / 60 AS end_min
       FROM booking_slots s JOIN bookings b ON b.id = s.booking_id
      WHERE s.venue_id = ? AND s.slot_status IN ('HELD', 'CONFIRMED') AND b.payment_status IN ('PAID', 'PENDING_PAYMENT')
        AND (s.booking_date > ? OR (s.booking_date = ? ${fromNow ? 'AND s.end_time > ?' : ''}))
      ORDER BY s.booking_date, s.start_time`,
    fromNow ? [venueId, now.date, now.date, `${now.time}:00`] : [venueId, now.date, now.date],
  );
  return { rows, today: now.date };
}
const codesOf = (rows) => [...new Set(rows.map((r) => r.booking_code))];
const sample = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? '…' : ''}`;

async function update(id, patch, actor) {
  return withTransaction(async (conn) => {
    const old = await lockOrThrow(id, conn);
    const next = {
      name: patch.name !== undefined ? cleanText(patch.name, 'Tên cơ sở', 150) : old.name,
      address: patch.address !== undefined ? cleanText(patch.address, 'Địa chỉ', 255) : old.address,
      openTime: patch.openTime !== undefined ? patch.openTime : old.openTime,
      closeTime: patch.closeTime !== undefined ? patch.closeTime : old.closeTime,
      isActive: patch.isActive !== undefined ? Boolean(patch.isActive) : old.isActive,
      managerId: patch.managerId !== undefined ? patch.managerId : old.managerId,
    };
    const { open, close } = validateHours(next.openTime, next.closeTime);
    const hoursChanged = open !== toMinutes(old.openTime) || close !== toMinutes(old.closeTime);
    const addressChanged = next.address !== old.address;
    const pricesFitted = [];

    // Khách đã đặt phải được phục vụ đúng như lúc đặt
    const { rows: upcoming, today } = await activeSlots(conn, id, { fromNow: true });
    if (old.isActive && !next.isActive && upcoming.length) {
      const list = codesOf(upcoming);
      throw new HttpError(409, 'VENUE_HAS_BOOKINGS', `Còn ${list.length} đơn sắp tới (gần nhất ${list[0]} ngày ${upcoming[0].day}). Chuyển các sân sang bảo trì để hủy và hoàn tiền cho khách trước khi ngừng cơ sở`);
    }
    // Đổi địa chỉ khi còn khách đã đặt: khách có thể tới nhầm chỗ cũ
    if (addressChanged && upcoming.length) {
      const list = codesOf(upcoming);
      throw new HttpError(409, 'ADDRESS_HAS_BOOKINGS', `Còn ${list.length} đơn sắp tới đã gửi vé kèm địa chỉ cũ (${sample(list)}). Chỉ đổi địa chỉ khi không còn đơn nào chưa chơi để khách không tới nhầm chỗ`);
    }
    if (hoursChanged) {
      // Hôm nay còn khách chưa chơi xong thì không đổi giờ, kể cả khi giờ mới vẫn phủ được đơn đó:
      // lịch trực, đèn sân, giờ khách đã hẹn trong ngày đều đang chạy theo giờ cũ
      const todayRows = upcoming.filter((r) => r.date === today);
      if (todayRows.length) {
        const list = codesOf(todayRows);
        const last = todayRows.reduce((m, r) => Math.max(m, Number(r.end_min)), 0);
        const lastText = `${String(Math.floor(last / 60)).padStart(2, '0')}:${String(last % 60).padStart(2, '0')}`;
        throw new HttpError(409, 'TODAY_HAS_BOOKINGS', `Hôm nay còn ${list.length} đơn chưa chơi xong (${sample(list)}), đơn cuối kết thúc lúc ${lastText}. Đổi giờ sau giờ đó để không ảnh hưởng khách trong ngày`);
      }
      const outside = upcoming.filter((r) => Number(r.start_min) < open || Number(r.end_min) > close);
      if (outside.length) {
        const list = codesOf(outside);
        throw new HttpError(409, 'BOOKINGS_OUTSIDE_HOURS', `Giờ mới làm ${list.length} đơn đã đặt nằm ngoài giờ mở cửa (${sample(list)}). Đổi giờ sau khi các đơn này kết thúc`);
      }

      // Bảng giá từng sân co giãn theo giờ mới để vẫn phủ kín giờ mở cửa. Đơn đã đặt giữ giá đã chốt trong price_snapshot.
      const [courts] = await conn.query('SELECT id, name FROM courts WHERE venue_id = ?', [id]);
      for (const court of courts) {
        const rules = await priceRuleService.listByCourt(court.id, conn);
        if (!rules.length) continue;
        const fitted = priceRuleService.fitToHours(rules, open, close);
        const error = priceRuleService.coverageError(fitted, open, close);
        if (error) throw new HttpError(409, 'PRICE_RULES_MISMATCH', `Bảng giá ${court.name} đang lỗi (${error}). Sửa bảng giá sân này trước khi đổi giờ`);
        await conn.query('DELETE FROM price_rules WHERE court_id = ?', [court.id]);
        await conn.query(
          'INSERT INTO price_rules (court_id, day_type, start_time, end_time, price_per_hour, updated_by) VALUES ?',
          [fitted.map((r) => [court.id, r.dayType, toTime(r.start), toTime(r.end), r.pricePerHour, actor.id])],
        );
        pricesFitted.push(court.name);
      }
    }

    // US-A01: gán Manager cho cơ sở; UNIQUE(manager_id) đảm bảo một Manager chỉ quản lý một cơ sở
    if (next.managerId !== null && next.managerId !== old.managerId) {
      const [users] = await conn.query('SELECT id, role FROM users WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [next.managerId]);
      if (!users[0] || users[0].role !== 'MANAGER') throw new HttpError(400, 'VALIDATION_ERROR', 'managerId phải là tài khoản có vai trò MANAGER');
      await conn.query('UPDATE users SET venue_id = ? WHERE id = ?', [id, next.managerId]);
    }

    try {
      await conn.query(
        'UPDATE venues SET name = ?, address = ?, open_time = ?, close_time = ?, is_active = ?, manager_id = ? WHERE id = ?',
        [next.name, next.address, next.openTime, next.closeTime, next.isActive, next.managerId, id],
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'MANAGER_ALREADY_ASSIGNED', 'Manager này đang quản lý cơ sở khác');
      throw err;
    }
    const venue = await getOrThrow(id, conn);
    await audit.log(conn, { actorId: actor.id, venueId: id, actionType: 'UPDATE_VENUE', entityType: 'VENUE', entityId: id, oldValues: old, newValues: { ...venue, pricesFitted } });
    return Object.assign(venue, { pricesFitted });
  });
}

// Những việc còn dang dở với khách và nhân viên của cơ sở. Còn một mục là chưa cho xóa.
// Mỗi mục: { code, text } để giao diện hiện danh sách cần xử lý.
async function deleteBlockers(conn, venue) {
  const id = venue.id;
  const blockers = [];
  const add = (code, text) => blockers.push({ code, text });
  const count = async (sql, params) => Number((await conn.query(sql, params))[0][0].n);

  if (venue.isActive) add('VENUE_ACTIVE', 'Cơ sở đang hoạt động. Bấm “Tạm ngừng” trước, khách sẽ không đặt mới được nữa');

  // Mọi đơn còn hiệu lực từ hôm nay trở đi, kể cả đơn hôm nay đã chơi xong: khách có thể còn quay lại hỏi, gọi món, khiếu nại
  const { rows } = await activeSlots(conn, id, { fromNow: false });
  if (rows.length) {
    const list = codesOf(rows);
    add('HAS_BOOKINGS', `Còn ${list.length} đơn từ hôm nay trở đi (${sample(list)}). Chuyển các sân sang bảo trì để hủy và hoàn tiền, hoặc chờ qua ngày chơi cuối`);
  }
  const refunds = await count("SELECT COUNT(*) AS n FROM bookings WHERE venue_id = ? AND payment_status IN ('REFUND_PENDING', 'CONFLICT_REFUND_PENDING')", [id]);
  if (refunds) add('REFUND_PENDING', `Còn ${refunds} đơn chưa hoàn tiền cho khách. Hoàn xong ở mục “Hoàn tiền” rồi mới xóa`);
  // Khách vừa chuyển khoản nhưng ngân hàng chưa báo về (mạng chậm, cổng thanh toán trễ): tiền có thể về sau khi đã xóa
  const waiting = await count(
    "SELECT COUNT(*) AS n FROM bookings WHERE venue_id = ? AND payment_status = 'PENDING_PAYMENT' AND created_at > NOW() - INTERVAL 1 DAY", [id],
  );
  if (waiting) add('PAYMENT_WAITING', `Có ${waiting} lượt thanh toán trong 24 giờ qua chưa có kết quả từ ngân hàng. Chờ đủ 24 giờ để mọi khoản tiền về được đối chiếu`);
  const requests = await count("SELECT COUNT(*) AS n FROM service_requests WHERE venue_id = ? AND status = 'PENDING'", [id]);
  if (requests) add('SERVICE_PENDING', `Còn ${requests} yêu cầu gọi món chưa xử lý`);

  // Quyền lợi nhân viên: đang trong ca, ca đã xếp, lương chưa trả
  const onDuty = await count('SELECT COUNT(*) AS n FROM attendance_records WHERE venue_id = ? AND clock_out IS NULL', [id]);
  if (onDuty) add('STAFF_ON_DUTY', `Còn ${onDuty} người đang trong ca, chưa kết ca`);
  const shifts = await count('SELECT COUNT(*) AS n FROM shift_assignments WHERE venue_id = ? AND work_date >= ?', [id, nowInVietnam().date]);
  if (shifts) add('SHIFTS_AHEAD', `Còn ${shifts} ca trực đã xếp từ hôm nay trở đi. Gỡ lịch ca trước`);
  const [periods] = await conn.query("SELECT period_month FROM payroll_periods WHERE venue_id = ? AND status <> 'PAID' ORDER BY period_month", [id]);
  const [unpaid] = await conn.query(
    `SELECT DISTINCT DATE_FORMAT(a.clock_in, '%Y-%m') AS m FROM attendance_records a
      WHERE a.venue_id = ? AND NOT EXISTS (SELECT 1 FROM payroll_periods p WHERE p.venue_id = a.venue_id AND p.status = 'PAID' AND p.period_month = DATE_FORMAT(a.clock_in, '%Y-%m'))
      ORDER BY m`, [id],
  );
  const months = [...new Set([...periods.map((p) => p.period_month), ...unpaid.map((u) => u.m)])].sort();
  if (months.length) {
    const show = months.map((m) => `${m.slice(5)}/${m.slice(0, 4)}`);
    add('PAYROLL_UNPAID', `Lương tháng ${sample(show)} chưa chi trả xong cho nhân viên`);
  }
  const staff = await count("SELECT COUNT(*) AS n FROM users WHERE venue_id = ? AND is_active = TRUE AND role NOT IN ('MANAGER', 'ADMIN', 'CUSTOMER')", [id]);
  if (staff) add('STAFF_ASSIGNED', `Còn ${staff} tài khoản nhân viên đang thuộc cơ sở. Chuyển sang cơ sở khác hoặc khóa ở mục “Tài khoản”`);
  return blockers;
}

// Cơ sở đã từng phát sinh giao dịch, chấm công, đánh giá: phải giữ lại dữ liệu (Luật Kế toán: chứng từ lưu tối thiểu 10 năm)
async function hasHistory(conn, id) {
  const tables = ['bookings', 'invoices', 'service_orders', 'gl_entries', 'attendance_records', 'payroll_periods', 'reviews', 'service_requests', 'lighting_logs', 'shift_assignments'];
  const [[row]] = await conn.query(`SELECT ${tables.map((t) => `EXISTS(SELECT 1 FROM ${t} WHERE venue_id = ?)`).join(' OR ')} AS used`, tables.map(() => id));
  return Boolean(Number(row.used));
}

async function deleteCheck(id) {
  const venue = await getOrThrow(id);
  if (venue.deletedAt) throw new HttpError(409, 'VENUE_DELETED', `${venue.name} đã bị xóa`);
  const conn = await pool.getConnection();
  try {
    return { blockers: await deleteBlockers(conn, venue), keepsHistory: await hasHistory(conn, id) };
  } finally {
    conn.release();
  }
}

// Xóa cơ sở. Chưa từng có giao dịch: xóa hẳn cùng sân, bảng giá, thực đơn, mẫu ca.
// Đã có giao dịch: ẩn khỏi mọi danh sách nhưng giữ nguyên đơn, hóa đơn, sổ cái, lương để tra cứu và quyết toán.
async function remove(id, { confirmName } = {}, actor) {
  return withTransaction(async (conn) => {
    const venue = await lockOrThrow(id, conn);
    // Gõ lại đúng tên cơ sở: tránh bấm nhầm dòng
    if (String(confirmName ?? '').trim() !== venue.name) {
      throw new HttpError(400, 'CONFIRM_NAME_MISMATCH', 'Tên cơ sở nhập lại không khớp');
    }
    const blockers = await deleteBlockers(conn, venue);
    if (blockers.length) {
      throw new HttpError(409, 'VENUE_DELETE_BLOCKED', `Chưa xóa được ${venue.name}: ${blockers.map((b) => b.text).join('; ')}`, { blockers });
    }

    let mode = 'ARCHIVED';
    if (!(await hasHistory(conn, id))) {
      // Thử xóa hẳn; bảng nào còn tham chiếu mà bước kiểm tra chưa biết thì quay về điểm lưu và chuyển sang lưu trữ
      await conn.query('SAVEPOINT hard_delete');
      try {
        await conn.query('DELETE FROM shift_templates WHERE venue_id = ?', [id]);
        await conn.query('DELETE FROM services WHERE venue_id = ?', [id]);
        await conn.query('DELETE FROM courts WHERE venue_id = ?', [id]); // bảng giá, đèn, sân yêu thích xóa theo ON DELETE CASCADE
        await conn.query('DELETE FROM venues WHERE id = ?', [id]); // tài khoản thuộc cơ sở: venue_id về NULL theo khóa ngoại
        mode = 'DELETED';
      } catch (err) {
        if (!String(err.code).startsWith('ER_ROW_IS_REFERENCED')) throw err;
        await conn.query('ROLLBACK TO SAVEPOINT hard_delete');
      }
    }
    if (mode === 'ARCHIVED') {
      await conn.query('UPDATE users SET venue_id = NULL WHERE id = ?', [venue.managerId ?? 0]);
      await conn.query('UPDATE venues SET deleted_at = NOW(), is_active = FALSE, manager_id = NULL WHERE id = ?', [id]);
    }
    await audit.log(conn, { actorId: actor.id, venueId: mode === 'DELETED' ? null : id, actionType: 'DELETE_VENUE', entityType: 'VENUE', entityId: id, oldValues: venue, newValues: { mode } });
    return { mode, venue };
  });
}

// Khôi phục cơ sở đã lưu trữ do xóa nhầm: quay lại trạng thái tạm ngừng, Admin kiểm tra rồi mới mở lại
async function restore(id, actor) {
  return withTransaction(async (conn) => {
    await conn.query('SELECT id FROM venues WHERE id = ? FOR UPDATE', [id]);
    const venue = await getOrThrow(id, conn);
    if (!venue.deletedAt) throw new HttpError(409, 'VENUE_NOT_DELETED', `${venue.name} chưa bị xóa`);
    await conn.query('UPDATE venues SET deleted_at = NULL WHERE id = ?', [id]);
    const restored = await getOrThrow(id, conn);
    await audit.log(conn, { actorId: actor.id, venueId: id, actionType: 'RESTORE_VENUE', entityType: 'VENUE', entityId: id, oldValues: venue, newValues: restored });
    return restored;
  });
}

module.exports = { list, getOrThrow, create, update, deleteCheck, remove, restore };
