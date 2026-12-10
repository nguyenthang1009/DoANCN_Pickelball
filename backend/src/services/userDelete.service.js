const crypto = require('crypto');
const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const { nowInVietnam } = require('../utils/time');
const userService = require('./user.service');

// Admin xóa vĩnh viễn tài khoản. Không khôi phục được, email và số điện thoại dùng đăng ký lại được ngay.
// - Chưa phát sinh gì (tạo nhầm, khách chưa đặt sân): xóa hẳn dòng trong bảng users.
// - Đã có đơn, hóa đơn, sổ cái, lương, nhật ký: chứng từ phải giữ nguyên (Luật Kế toán) nên giữ lại dòng trống để các bảng
//   đó không mất liên kết, còn thông tin cá nhân và khả năng đăng nhập bị xóa.

// Bảng chỉ phục vụ riêng tài khoản, xóa theo được. Mọi bảng khác trỏ tới users đều coi là lịch sử phải giữ.
const DISPOSABLE = ['email_verifications', 'refresh_tokens', 'favorite_courts'];
const DELETED_CUSTOMER_NAME = 'Khách đã xóa tài khoản';

const sample = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ` và ${list.length - 3} mục khác` : '');
const maskEmail = (email) => email.replace(/^(.{2}).*(@.*)$/, '$1***$2');
const maskPhone = (phone) => `${phone.slice(0, 3)}****${phone.slice(-3)}`;

// Những việc còn dang dở của tài khoản. Còn một mục là chưa cho xóa. Mỗi mục: { code, text }
async function blockersOf(conn, user) {
  const { id } = user;
  const today = nowInVietnam().date;
  const blockers = [];
  const add = (code, text) => blockers.push({ code, text });
  const count = async (sql, params) => Number((await conn.query(sql, params))[0][0].n);

  // Khách: đơn chưa chơi xong, tiền chưa hoàn, tiền có thể còn đang về
  const [ahead] = await conn.query("SELECT booking_code FROM bookings WHERE customer_id = ? AND payment_status = 'PAID' AND booking_date >= ? ORDER BY booking_date", [id, today]);
  if (ahead.length) add('HAS_BOOKINGS', `Còn ${ahead.length} đơn đã thanh toán từ hôm nay trở đi (${sample(ahead.map((b) => b.booking_code))}). Hủy và hoàn tiền, hoặc chờ qua ngày chơi`);
  const [refunds] = await conn.query("SELECT booking_code FROM bookings WHERE customer_id = ? AND payment_status IN ('REFUND_PENDING', 'CONFLICT_REFUND_PENDING')", [id]);
  if (refunds.length) add('REFUND_PENDING', `Còn ${refunds.length} đơn chưa hoàn tiền cho khách (${sample(refunds.map((b) => b.booking_code))}). Hoàn xong ở mục “Hoàn tiền” rồi mới xóa`);
  // Đơn hết hạn hay đã hủy vẫn có thể nhận tiền về trễ từ ngân hàng: lúc đó phải còn khách để hoàn
  const waiting = await count(
    `SELECT COUNT(*) AS n FROM bookings b WHERE b.customer_id = ? AND ((b.payment_status = 'PENDING_PAYMENT' AND b.created_at > NOW() - INTERVAL 1 DAY)
        OR (b.payment_status IN ('EXPIRED', 'CANCELLED') AND EXISTS (SELECT 1 FROM payment_transactions p WHERE p.booking_id = b.id AND p.transaction_status = 'PENDING' AND p.created_at > NOW() - INTERVAL 1 DAY)))`,
    [id],
  );
  if (waiting) add('PAYMENT_WAITING', `Có ${waiting} lượt thanh toán trong 24 giờ qua chưa có kết quả từ ngân hàng. Chờ đủ 24 giờ để tiền về trễ còn hoàn được cho khách`);
  const requests = await count("SELECT COUNT(*) AS n FROM service_requests WHERE customer_id = ? AND status = 'PENDING'", [id]);
  if (requests) add('SERVICE_PENDING', `Còn ${requests} yêu cầu gọi món chưa xử lý`);

  // Nhân sự: đang quản lý cơ sở, đang trong ca, ca đã xếp, lương chưa trả
  const [venues] = await conn.query('SELECT name FROM venues WHERE manager_id = ?', [id]);
  if (venues.length) add('MANAGER_ASSIGNED', `Đang là quản lý của ${venues[0].name}. Gán người khác hoặc bỏ quản lý ở mục “Cụm sân” trước`);
  if (await count('SELECT COUNT(*) AS n FROM attendance_records WHERE user_id = ? AND clock_out IS NULL', [id])) add('ON_DUTY', 'Đang trong ca, chưa ra ca');
  const shifts = await count('SELECT COUNT(*) AS n FROM shift_assignments WHERE user_id = ? AND work_date >= ?', [id, today]);
  if (shifts) add('SHIFTS_AHEAD', `Còn ${shifts} ca trực đã xếp từ hôm nay trở đi. Gỡ lịch ca, hoặc chờ qua ngày nếu ca hôm nay đã chấm công`);
  const [months] = await conn.query(
    `SELECT DISTINCT m FROM (
        SELECT p.period_month AS m FROM payslips s JOIN payroll_periods p ON p.id = s.period_id WHERE s.user_id = ? AND p.status <> 'PAID'
        UNION ALL
        SELECT DATE_FORMAT(a.clock_in, '%Y-%m') FROM attendance_records a
         WHERE a.user_id = ? AND NOT EXISTS (SELECT 1 FROM payroll_periods p WHERE p.venue_id = a.venue_id AND p.status = 'PAID' AND p.period_month = DATE_FORMAT(a.clock_in, '%Y-%m'))
      ) t ORDER BY m`,
    [id, id],
  );
  if (months.length) {
    add('PAYROLL_UNPAID', `Lương tháng ${sample(months.map(({ m }) => `${m.slice(5)}/${m.slice(0, 4)}`))} chưa chi trả xong${user.isActive ? '' : '. Tài khoản đang khóa nên chưa vào bảng lương mới: mở khóa, lập và chi trả lương rồi xóa'}`);
  }
  return blockers;
}

// Đọc thẳng các khóa ngoại trỏ tới users: sau này thêm bảng mới cũng tự được tính, không phải nhớ sửa danh sách ở đây
async function hasHistory(conn, id) {
  const [refs] = await conn.query(
    `SELECT table_name AS t, column_name AS c FROM information_schema.key_column_usage
      WHERE table_schema = DATABASE() AND referenced_table_schema = DATABASE() AND referenced_table_name = 'users' AND table_name NOT IN (?)`,
    [DISPOSABLE],
  );
  const [[row]] = await conn.query(`SELECT ${refs.map(() => 'EXISTS(SELECT 1 FROM ?? WHERE ?? = ?)').join(' OR ')} AS used`, refs.flatMap((r) => [r.t, r.c, id]));
  return Boolean(Number(row.used));
}

async function targetOf(id, actor) {
  if (id === actor.id) throw new HttpError(409, 'CANNOT_DELETE_SELF', 'Không thể tự xóa tài khoản của mình');
  const user = await userService.findById(id);
  if (!user) throw new HttpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  return user;
}

async function deleteCheck(id, actor) {
  const user = await targetOf(id, actor);
  const conn = await pool.getConnection();
  try {
    return { blockers: await blockersOf(conn, user), keepsHistory: await hasHistory(conn, id) };
  } finally {
    conn.release();
  }
}

// Giữ dòng, xóa thông tin cá nhân. Nhân sự giữ họ tên vì phiếu lương, sổ thu và nhật ký cần biết ai đã làm.
async function anonymize(conn, user) {
  const { id } = user;
  const isCustomer = user.role === 'CUSTOMER';
  const email = `deleted-${id}@deleted.invalid`;
  for (const table of DISPOSABLE) await conn.query('DELETE FROM ?? WHERE user_id = ?', [table, id]);
  await conn.query("UPDATE email_outbox SET to_email = ?, status = IF(status IN ('PENDING', 'SENDING'), 'SKIPPED', status) WHERE to_email = ?", [email, user.email]);
  // Tên, số điện thoại lễ tân nhập khi đặt hộ tại quầy; hóa đơn đã phát hành giữ người mua như lúc xuất
  if (isCustomer) await conn.query('UPDATE bookings SET guest_name = NULL, guest_phone = NULL WHERE customer_id = ?', [id]);
  const today = nowInVietnam().date;
  await conn.query('UPDATE employee_contracts SET effective_to = GREATEST(effective_from, ?) WHERE user_id = ? AND effective_to IS NULL', [today, id]);
  await conn.query(
    `UPDATE users SET full_name = ?, email = ?, phone = ?, password_hash = ?, is_active = FALSE, must_change_password = FALSE, custom_role_id = NULL, venue_id = NULL,
            avatar_url = NULL, can_review = FALSE, booking_reminder = FALSE, light_pref = NULL, email_verified_at = NULL, password_reset_token = NULL, password_reset_expires = NULL,
            token_valid_after = ?, deleted_at = NOW() WHERE id = ?`,
    // Chuỗi không phải mã băm bcrypt nên không mật khẩu nào khớp
    [isCustomer ? DELETED_CUSTOMER_NAME : user.fullName, email, `deleted-${id}`, `!${crypto.randomBytes(16).toString('hex')}`, Math.floor(Date.now() / 1000), id],
  );
}

async function remove(id, { confirmEmail } = {}, actor) {
  const { user, mode } = await withTransaction(async (conn) => {
    // Khóa cả người xóa lẫn người bị xóa trước khi đọc: hai Admin xóa nhau cùng lúc thì người sau bị từ chối, luôn còn Admin.
    // Đơn, ca, hóa đơn mới của tài khoản này cũng phải chờ vì khóa ngoại cần đọc dòng đang khóa.
    const [locked] = await conn.query('SELECT id, is_active FROM users WHERE id IN (?, ?) AND deleted_at IS NULL ORDER BY id FOR UPDATE', [id, actor.id]);
    if (!locked.find((u) => u.id === actor.id)?.is_active) throw new HttpError(403, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khóa');
    const target = await targetOf(id, actor);
    // Gõ lại đúng email: tránh bấm nhầm dòng
    if (String(confirmEmail ?? '').trim().toLowerCase() !== target.email.toLowerCase()) throw new HttpError(400, 'CONFIRM_EMAIL_MISMATCH', 'Email nhập lại không khớp');
    const blockers = await blockersOf(conn, target);
    if (blockers.length) throw new HttpError(409, 'USER_DELETE_BLOCKED', `Chưa xóa được ${target.fullName}: ${blockers.map((b) => b.text).join('; ')}`, { blockers });

    await conn.query('UPDATE court_lighting SET scene_actor = NULL WHERE scene_actor = ?', [id]);
    const keep = await hasHistory(conn, id);
    if (keep) await anonymize(conn, target);
    else await conn.query('DELETE FROM users WHERE id = ?', [id]); // phiên đăng nhập, mã OTP, sân yêu thích xóa theo ON DELETE CASCADE
    const result = keep ? 'ANONYMIZED' : 'DELETED';
    await userService.logAudit(conn, {
      actorId: actor.id, venueId: target.venueId, actionType: 'DELETE_USER', entityType: 'USER', entityId: id,
      oldValues: { fullName: target.fullName, email: maskEmail(target.email), phone: maskPhone(target.phone), role: target.role }, newValues: { mode: result },
    });
    return { user: target, mode: result };
  }, { retries: 3 });

  require('../realtime').disconnectUser(id);
  require('./account.service').removeAvatarFile(user.avatarUrl);
  return { mode, user: { id, fullName: user.fullName } };
}

module.exports = { deleteCheck, remove };
