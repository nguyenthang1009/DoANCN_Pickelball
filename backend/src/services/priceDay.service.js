const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { assertDate, isWeekend, nowInVietnam } = require('../utils/time');
const audit = require('./audit.service');

// Ngày tính giá lễ (bằng giá cuối tuần, BR05). Ngày lễ luật định lấy từ gói quy định, không phải nhập lại.
// Admin thêm ngày riêng (giải đấu, sự kiện) hoặc cho một ngày lễ tính giá thường. Đơn đã đặt giữ giá đã chốt.
async function holidayOn(date, db = pool) {
  const [own] = await db.query('SELECT name, is_holiday FROM holidays WHERE holiday_date = ?', [date]);
  if (own[0]) return own[0].is_holiday ? own[0].name : null;
  const [legal] = await db.query("SELECT name FROM public_holidays WHERE holiday_date = ? AND source = 'PACK'", [date]);
  return legal[0]?.name ?? null;
}

// Danh sách từ hôm nay: ngày lễ luật định và ngày Admin đặt riêng
async function upcoming() {
  const today = nowInVietnam().date;
  const [legal] = await pool.query("SELECT holiday_date AS date, name FROM public_holidays WHERE source = 'PACK' AND holiday_date >= ?", [today]);
  const [own] = await pool.query('SELECT holiday_date AS date, name, is_holiday FROM holidays WHERE holiday_date >= ?', [today]);
  const days = new Map(legal.map((h) => [h.date, { date: h.date, name: h.name, legal: true, own: false, holidayPrice: true }]));
  for (const h of own) days.set(h.date, { date: h.date, name: h.name, legal: days.has(h.date), own: true, holidayPrice: Boolean(h.is_holiday) });
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ ...d, weekend: isWeekend(d.date) }));
}

async function save({ date, name, holidayPrice }, actor) {
  assertDate(date, 'date');
  if (date < nowInVietnam().date) throw new HttpError(400, 'VALIDATION_ERROR', 'Chỉ đặt được cho ngày từ hôm nay trở đi');
  if (typeof holidayPrice !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn tính giá lễ hay giá thường');
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 150) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần tên ngày, tối đa 150 ký tự');
  if (!holidayPrice && isWeekend(date)) throw new HttpError(409, 'WEEKEND_PRICE', 'Thứ Bảy, Chủ Nhật luôn tính giá cuối tuần');
  const before = await holidayOn(date);
  await pool.query(
    'INSERT INTO holidays (holiday_date, name, is_holiday, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), is_holiday = VALUES(is_holiday), created_by = VALUES(created_by)',
    [date, name.trim(), holidayPrice, actor.id],
  );
  await audit.log(pool, { actorId: actor.id, actionType: 'SAVE_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { holidayPrice: before !== null }, newValues: { date, name: name.trim(), holidayPrice } });
  return upcoming();
}

async function remove(date, actor) {
  assertDate(date, 'date');
  const [res] = await pool.query('DELETE FROM holidays WHERE holiday_date = ? AND holiday_date >= ?', [date, nowInVietnam().date]);
  if (!res.affectedRows) throw new HttpError(404, 'NOT_FOUND', 'Không có ngày đặt riêng này');
  await audit.log(pool, { actorId: actor.id, actionType: 'REMOVE_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { date } });
  return upcoming();
}

module.exports = { holidayOn, upcoming, save, remove };
