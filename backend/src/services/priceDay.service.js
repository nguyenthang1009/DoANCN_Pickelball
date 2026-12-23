const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { assertDate, isWeekend, nowInVietnam } = require('../utils/time');
const withTransaction = require('../utils/transaction');
const audit = require('./audit.service');

// Ngày tính giá lễ (bằng giá cuối tuần, BR05). Ngày lễ luật định lấy từ gói quy định, không phải nhập lại.
// Admin thêm ngày riêng (giải đấu, sự kiện) hoặc cho một ngày lễ tính giá thường, hoặc xóa hẳn khỏi danh sách.
// Chỉ ảnh hưởng giá sân: lương ngày lễ của nhân viên luôn theo public_holidays. Đơn đã đặt giữ giá đã chốt.
async function holidayOn(date, db = pool) {
  const [own] = await db.query('SELECT name, is_holiday FROM holidays WHERE holiday_date = ?', [date]);
  if (own[0]) return own[0].is_holiday ? own[0].name : null;
  const [legal] = await db.query("SELECT name FROM public_holidays WHERE holiday_date = ? AND source = 'PACK'", [date]);
  return legal[0]?.name ?? null;
}

// Từ hôm nay: days là ngày lễ luật định và ngày Admin đặt riêng; removed là ngày lễ luật định Admin đã xóa, khôi phục được
async function upcoming() {
  const today = nowInVietnam().date;
  const [legal] = await pool.query("SELECT holiday_date AS date, name FROM public_holidays WHERE source = 'PACK' AND holiday_date >= ?", [today]);
  const [own] = await pool.query('SELECT holiday_date AS date, name, is_holiday, is_hidden FROM holidays WHERE holiday_date >= ?', [today]);
  const days = new Map(legal.map((h) => [h.date, { date: h.date, name: h.name, legal: true, own: false, holidayPrice: true }]));
  const removed = [];
  for (const h of own) {
    if (h.is_hidden) {
      if (days.delete(h.date)) removed.push({ date: h.date, name: h.name });
      continue;
    }
    days.set(h.date, { date: h.date, name: h.name, legal: days.has(h.date), own: true, holidayPrice: Boolean(h.is_holiday) });
  }
  const byDate = (a, b) => a.date.localeCompare(b.date);
  return { days: [...days.values()].sort(byDate).map((d) => ({ ...d, weekend: isWeekend(d.date) })), removed: removed.sort(byDate) };
}

async function save({ date, name, holidayPrice }, actor) {
  assertDate(date, 'date');
  if (date < nowInVietnam().date) throw new HttpError(400, 'VALIDATION_ERROR', 'Chỉ đặt được cho ngày từ hôm nay trở đi');
  if (typeof holidayPrice !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn tính giá lễ hay giá thường');
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 150) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần tên ngày, tối đa 150 ký tự');
  if (!holidayPrice && isWeekend(date)) throw new HttpError(409, 'WEEKEND_PRICE', 'Thứ Bảy, Chủ Nhật luôn tính giá cuối tuần');
  const before = await holidayOn(date);
  await pool.query(
    'INSERT INTO holidays (holiday_date, name, is_holiday, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), is_holiday = VALUES(is_holiday), is_hidden = FALSE, created_by = VALUES(created_by)',
    [date, name.trim(), holidayPrice, actor.id],
  );
  await audit.log(pool, { actorId: actor.id, actionType: 'SAVE_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { holidayPrice: before !== null }, newValues: { date, name: name.trim(), holidayPrice } });
  return upcoming();
}

// Sửa một ngày trong danh sách. Ngày Admin tự thêm: đổi được tên và ngày. Ngày lễ luật định: đổi được tên hiển thị và cách tính giá,
// không đổi được ngày; bản gốc trong public_holidays (dùng tính lương) không bị đụng tới.
async function edit(oldDate, body, actor) {
  const today = nowInVietnam().date;
  const date = body.date ?? oldDate;
  assertDate(oldDate, 'date');
  assertDate(date, 'date');
  if (oldDate < today || date < today) throw new HttpError(400, 'VALIDATION_ERROR', 'Chỉ sửa được ngày từ hôm nay trở đi');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 150) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần tên ngày, tối đa 150 ký tự');
  if (body.holidayPrice !== undefined && typeof body.holidayPrice !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn tính giá lễ hay giá thường');
  await withTransaction(async (conn) => {
    const load = async (d) => {
      const [[own]] = await conn.query('SELECT name, is_holiday, is_hidden FROM holidays WHERE holiday_date = ? FOR UPDATE', [d]);
      const [[legal]] = await conn.query("SELECT name FROM public_holidays WHERE holiday_date = ? AND source = 'PACK'", [d]);
      return { own, legal, listed: own ? !own.is_hidden : Boolean(legal) };
    };
    const old = await load(oldDate);
    if (!old.listed) throw new HttpError(404, 'NOT_FOUND', 'Ngày này không còn trong danh sách, có thể vừa bị xóa');
    const oldPrice = old.own ? Boolean(old.own.is_holiday) : true;
    const holidayPrice = body.holidayPrice ?? oldPrice;
    if (!holidayPrice && isWeekend(date)) throw new HttpError(409, 'WEEKEND_PRICE', 'Thứ Bảy, Chủ Nhật luôn tính giá cuối tuần');
    if (date !== oldDate) {
      if (old.legal) throw new HttpError(409, 'LEGAL_HOLIDAY', 'Ngày lễ của nhà nước không đổi ngày được, chỉ đổi tên và cách tính giá');
      const target = await load(date);
      if (target.listed) throw new HttpError(409, 'PRICE_DAY_EXISTS', `Ngày này đã có trong danh sách: ${target.own?.name ?? target.legal.name}`);
      if (target.own) await conn.query('DELETE FROM holidays WHERE holiday_date = ?', [date]); // ngày lễ đã xóa trước đó, nay dùng lại
      await conn.query('UPDATE holidays SET holiday_date = ?, name = ?, is_holiday = ? WHERE holiday_date = ?', [date, name, holidayPrice, oldDate]);
    } else if (old.legal && name === old.legal.name && holidayPrice) {
      await conn.query('DELETE FROM holidays WHERE holiday_date = ?', [date]); // giống hệt bản gốc thì không cần giữ phần đặt riêng
    } else {
      await conn.query(
        'INSERT INTO holidays (holiday_date, name, is_holiday, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), is_holiday = VALUES(is_holiday)',
        [date, name, holidayPrice, actor.id],
      );
    }
    await audit.log(conn, {
      actorId: actor.id, actionType: 'EDIT_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0,
      oldValues: { date: oldDate, name: old.own?.name ?? old.legal.name, holidayPrice: oldPrice }, newValues: { date, name, holidayPrice },
    });
  }, { retries: 3 }).catch((err) => {
    // Người khác vừa thêm đúng ngày đó
    throw err.code === 'ER_DUP_ENTRY' ? new HttpError(409, 'PRICE_DAY_EXISTS', 'Ngày này đã có trong danh sách') : err;
  });
  return upcoming();
}

// Xóa một ngày lễ luật định khỏi bảng giá: hết giá lễ, không hiện nữa. Gói quy định cập nhật lại cũng không tự thêm về.
async function hide(date, actor) {
  assertDate(date, 'date');
  if (date < nowInVietnam().date) throw new HttpError(400, 'VALIDATION_ERROR', 'Chỉ xóa được ngày từ hôm nay trở đi');
  const [[legal]] = await pool.query("SELECT name FROM public_holidays WHERE holiday_date = ? AND source = 'PACK'", [date]);
  if (!legal) throw new HttpError(404, 'NOT_FOUND', 'Không có ngày lễ này');
  const before = await holidayOn(date);
  await pool.query(
    'INSERT INTO holidays (holiday_date, name, is_holiday, is_hidden, created_by) VALUES (?, ?, FALSE, TRUE, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), is_holiday = FALSE, is_hidden = TRUE, created_by = VALUES(created_by)',
    [date, legal.name, actor.id],
  );
  await audit.log(pool, { actorId: actor.id, actionType: 'HIDE_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { date, name: legal.name, holidayPrice: before !== null } });
  return upcoming();
}

// Bỏ phần Admin đặt riêng: ngày sự kiện thì mất hẳn, ngày lễ luật định (đã xóa hoặc đã đổi giá) thì về lại giá lễ
async function remove(date, actor) {
  assertDate(date, 'date');
  const [res] = await pool.query('DELETE FROM holidays WHERE holiday_date = ? AND holiday_date >= ?', [date, nowInVietnam().date]);
  if (!res.affectedRows) throw new HttpError(404, 'NOT_FOUND', 'Không có ngày đặt riêng này');
  await audit.log(pool, { actorId: actor.id, actionType: 'REMOVE_PRICE_DAY', entityType: 'HOLIDAY', entityId: 0, oldValues: { date } });
  return upcoming();
}

module.exports = { holidayOn, upcoming, save, edit, hide, remove };
