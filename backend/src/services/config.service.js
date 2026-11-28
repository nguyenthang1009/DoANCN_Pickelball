const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const audit = require('./audit.service');

// NFR11: tham số vận hành đọc từ bảng system_configs, có giá trị dự phòng
async function getNumber(key, fallback) {
  const [rows] = await pool.query('SELECT config_value FROM system_configs WHERE config_key = ?', [key]);
  const value = rows[0] ? Number(rows[0].config_value) : NaN;
  return Number.isFinite(value) ? value : fallback;
}

// Tham số Admin được chỉnh trên giao diện: chỉ các khóa trong danh sách này, mỗi khóa có giới hạn hợp lệ
const EDITABLE = [
  { key: 'MAX_ADVANCE_BOOKING_DAYS', group: 'Đặt sân', label: 'Đặt trước tối đa', unit: 'ngày', min: 1, max: 60, step: 1 },
  { key: 'MIN_BOOKING_MINUTES', group: 'Đặt sân', label: 'Mỗi lượt tối thiểu', unit: 'phút', min: 30, max: 240, step: 30 },
  { key: 'MAX_BOOKING_MINUTES', group: 'Đặt sân', label: 'Mỗi lượt tối đa', unit: 'phút', min: 60, max: 480, step: 30 },
  { key: 'HOLD_DURATION_MINUTES', group: 'Đặt sân', label: 'Giữ chỗ chờ thanh toán', unit: 'phút', min: 5, max: 30, step: 1 },
  { key: 'ONLINE_CANCEL_DEADLINE_HOURS', group: 'Hủy và hoàn tiền', label: 'Hủy trước giờ chơi ít nhất (hoàn 100%)', unit: 'giờ', min: 1, max: 168, step: 1 },
  { key: 'CANCEL_PARTIAL_HOURS', group: 'Hủy và hoàn tiền', label: 'Hủy trước giờ chơi ít nhất (hoàn một phần)', unit: 'giờ', min: 0, max: 167, step: 1 },
  { key: 'CANCEL_PARTIAL_PERCENT', group: 'Hủy và hoàn tiền', label: 'Phần trăm tiền sân hoàn khi hủy muộn', unit: '%', min: 0, max: 100, step: 5 },
  { key: 'CANCEL_GRACE_MINUTES', group: 'Hủy và hoàn tiền', label: 'Đổi ý sau khi thanh toán (hoàn 100%) trong', unit: 'phút', min: 0, max: 120, step: 5 },
  { key: 'CANCEL_GRACE_MIN_HOURS', group: 'Hủy và hoàn tiền', label: 'Đổi ý chỉ khi còn tới giờ chơi ít nhất', unit: 'giờ', min: 0, max: 48, step: 1 },
  { key: 'CANCEL_GRACE_PER_30_DAYS', group: 'Hủy và hoàn tiền', label: 'Số lần đổi ý tối đa mỗi khách trong 30 ngày', unit: 'lần', min: 0, max: 10, step: 1 },
  { key: 'REMINDER_HOURS_BEFORE', group: 'Đặt sân', label: 'Gửi thư nhắc lịch trước giờ chơi (0 là tắt)', unit: 'giờ', min: 0, max: 24, step: 1 },
  { key: 'CHECKIN_EARLY_WINDOW_MINUTES', group: 'Đặt sân', label: 'Nhận sân sớm tối đa', unit: 'phút', min: 0, max: 60, step: 5 },
  { key: 'INCLUDED_PLAYERS', group: 'Người chơi', label: 'Số người đã gồm trong giá sân', unit: 'người', min: 1, max: 10, step: 1 },
  { key: 'MAX_PLAYERS_PER_COURT', group: 'Người chơi', label: 'Số người tối đa mỗi sân', unit: 'người', min: 1, max: 12, step: 1 },
  { key: 'EXTRA_PLAYER_FEE_PER_HOUR', group: 'Người chơi', label: 'Phụ thu mỗi người thêm', unit: 'đ/giờ', min: 0, max: 500000, step: 2000 },
  { key: 'CLOCK_IN_EARLY_MINUTES', group: 'Ca trực', label: 'Vào ca sớm tối đa', unit: 'phút', min: 0, max: 60, step: 1 },
  { key: 'LATE_GRACE_MINUTES', group: 'Ca trực', label: 'Trễ quá số phút này thì ghi đi trễ', unit: 'phút', min: 0, max: 30, step: 1 },
  { key: 'POS_BOOKINGS_PER_15_MIN', group: 'Chống gian lận', label: 'Đơn tại quầy tối đa mỗi nhân sự trong 15 phút', unit: 'đơn', min: 3, max: 200, step: 1 },
  { key: 'SALES_PER_15_MIN', group: 'Chống gian lận', label: 'Hóa đơn bán hàng tối đa mỗi nhân sự trong 15 phút', unit: 'hóa đơn', min: 5, max: 300, step: 1 },
  { key: 'MAX_PENDING_HOLDS', group: 'Chống gian lận', label: 'Chỗ giữ chưa thanh toán tối đa mỗi khách', unit: 'đơn', min: 1, max: 10, step: 1 },
  { key: 'MAX_PARALLEL_COURTS', group: 'Chống gian lận', label: 'Sân tối đa một khách giữ cùng giờ', unit: 'sân', min: 1, max: 10, step: 1 },
  { key: 'CASH_DIFF_ALERT', group: 'Chống gian lận', label: 'Cảnh báo khi tiền mặt kết ca lệch quá', unit: 'đ', min: 0, max: 1000000, step: 1000 },
];
const BY_KEY = new Map(EDITABLE.map((d) => [d.key, d]));

async function list() {
  const [rows] = await pool.query('SELECT config_key, config_value, description, updated_at FROM system_configs WHERE config_key IN (?)', [EDITABLE.map((d) => d.key)]);
  const byKey = new Map(rows.map((r) => [r.config_key, r]));
  return EDITABLE.map((d) => ({ ...d, value: byKey.has(d.key) ? Number(byKey.get(d.key).config_value) : null, description: byKey.get(d.key)?.description ?? '' }));
}

// changes: { KEY: number }. Kiểm tra từng khóa và các cặp ràng buộc (tối thiểu ≤ tối đa) trên giá trị sau khi đổi
async function update(changes, actor) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Chưa có tham số nào để lưu');
  }
  const current = new Map((await list()).map((c) => [c.key, c.value]));
  const next = new Map(current);
  for (const [key, raw] of Object.entries(changes)) {
    const def = BY_KEY.get(key);
    if (!def) throw new HttpError(400, 'VALIDATION_ERROR', `Không chỉnh được tham số ${key}`);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < def.min || value > def.max || (value - def.min) % def.step !== 0) {
      throw new HttpError(400, 'VALIDATION_ERROR', `${def.label}: từ ${def.min} đến ${def.max} ${def.unit}${def.step > 1 ? `, bước ${def.step}` : ''}`);
    }
    next.set(key, value);
  }
  if (next.get('MIN_BOOKING_MINUTES') > next.get('MAX_BOOKING_MINUTES')) throw new HttpError(400, 'VALIDATION_ERROR', 'Thời lượng tối thiểu không được lớn hơn tối đa');
  if (next.get('CANCEL_PARTIAL_HOURS') >= next.get('ONLINE_CANCEL_DEADLINE_HOURS')) throw new HttpError(400, 'VALIDATION_ERROR', 'Mốc hoàn một phần phải nhỏ hơn mốc hoàn 100%');
  if (next.get('INCLUDED_PLAYERS') > next.get('MAX_PLAYERS_PER_COURT')) throw new HttpError(400, 'VALIDATION_ERROR', 'Số người gồm trong giá không được lớn hơn số người tối đa');

  const changed = [...next].filter(([k, v]) => current.get(k) !== v);
  if (!changed.length) return list();
  await withTransaction(async (conn) => {
    for (const [key, value] of changed) {
      const def = BY_KEY.get(key);
      await conn.query(
        `INSERT INTO system_configs (config_key, config_value, description, updated_by) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE config_value = VALUES(config_value), updated_by = VALUES(updated_by)`,
        [key, String(value), def.label, actor.id],
      );
    }
    await audit.log(conn, {
      actorId: actor.id, venueId: null, actionType: 'UPDATE_CONFIG', entityType: 'SYSTEM_CONFIG', entityId: 0,
      oldValues: Object.fromEntries(changed.map(([k]) => [k, current.get(k)])), newValues: Object.fromEntries(changed),
    });
  });
  return list();
}

module.exports = { getNumber, list, update };
