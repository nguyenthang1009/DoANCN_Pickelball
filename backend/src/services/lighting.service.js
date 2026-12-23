const crypto = require('crypto');
const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { toMinutes, nowInVietnam, assertDate } = require('../utils/time');
const fuzzy = require('../utils/fuzzy');
const yeelight = require('../utils/yeelight');
const realtime = require('../realtime');
const audit = require('./audit.service');
const configService = require('./config.service');

// Mức hoạt động suy ra từ hệ thống khi chưa có cảm biến: khách đã nhận sân thì coi như đang chơi
const ACTIVITY_FROM_CHECKIN = 7;
const SENSOR_STALE_MS = 2 * 60 * 1000;
// Cảnh là mong muốn của người trên sân, không phải một mức % cố định: cảnh thay cho mức hoạt động đưa vào bộ mờ,
// nên trời còn sáng thì đèn vẫn tự bật ít đi
const SCENES = ['PLAY', 'REST', 'OFF'];
const SCENE_ACTIVITY = { PLAY: 8, REST: 2.5 };
const END_NOTICE_FACTOR = 0.6; // Sắp hết giờ: đèn dịu còn 60% để khách biết mà không phải tắt đột ngột
const STAFF_SCENE_MINUTES = { min: 5, max: 240, default: 60 };

// Trạng thái đặt sân của một sân tại một thời điểm, chỉ tính đơn đã thanh toán
function resolveState(court, slots, minute, earlyMinutes) {
  if (court.status !== 'ACTIVE') return { state: 'MAINTENANCE', booking: null };
  const mine = slots.filter((s) => s.court_id === court.id);
  const current = mine.find((s) => toMinutes(s.start_time) <= minute && minute < toMinutes(s.end_time));
  if (current) return { state: 'ACTIVE', booking: current };
  const next = mine.find((s) => toMinutes(s.start_time) > minute && toMinutes(s.start_time) - minute <= earlyMinutes);
  if (next) return { state: 'PREPARING', booking: next };
  return { state: 'IDLE', booking: null };
}

async function loadVenue(venueId, at) {
  await pool.query('INSERT IGNORE INTO court_lighting (court_id) SELECT id FROM courts WHERE venue_id = ?', [venueId]);
  const [courts] = await pool.query(
    `SELECT c.id, c.name, c.status, c.court_type, c.venue_id, l.*, TIMESTAMPDIFF(SECOND, l.sensor_at, NOW()) AS sensor_age,
            TIMESTAMPDIFF(SECOND, NOW(), l.scene_until) AS scene_left
       FROM courts c JOIN court_lighting l ON l.court_id = c.id
      WHERE c.venue_id = ? AND c.status <> 'INACTIVE' ORDER BY c.name`,
    [venueId],
  );
  const [slots] = await pool.query(
    `SELECT s.court_id, s.start_time, s.end_time, b.booking_code, b.checkin_status, COALESCE(u.full_name, b.guest_name) AS customer, u.light_pref
       FROM booking_slots s JOIN bookings b ON b.id = s.booking_id LEFT JOIN users u ON u.id = b.customer_id
      WHERE s.venue_id = ? AND s.booking_date = ? AND s.slot_status = 'CONFIRMED' AND b.payment_status = 'PAID'
      ORDER BY s.start_time`,
    [venueId, at.date],
  );
  return { courts, slots };
}

function toView(c, result, extra) {
  const { bookingInfo, sensorFresh, scene, control, endingSoon, ruleSet, activitySource } = extra;
  // Câu giải thích ngắn cho người không cần biết logic mờ: luật kích hoạt mạnh nhất
  const top = result.fired.reduce((best, r) => (!best || r.strength > best.strength ? r : best), null);
  return {
    courtId: c.id, courtName: c.name, courtType: c.court_type, courtStatus: c.status,
    state: result.state, booking: bookingInfo, ruleSet,
    inputs: { lux: result.lux, activity: result.activity, luxSource: c.lux === null ? 'DEFAULT' : c.sensor_source, activitySource, sensorAt: c.sensor_at, sensorFresh },
    mode: c.mode, manualLevel: c.manual_level, manualLimited: Boolean(result.manualLimited), level: result.finalLevel, fuzzyLevel: result.level, centroid: result.centroid, warning: result.warning,
    scene, control, endingSoon, why: top?.note ?? null,
    memberships: result.memberships, fired: result.fired, curve: result.curve.filter((_, i) => i % 4 === 0),
    bulb: c.bulb_ip ? { ip: c.bulb_ip, id: c.bulb_id, ...yeelight.status(c.bulb_ip) } : null,
  };
}

// Cảnh còn hiệu lực của một sân. Cảnh của khách chỉ dùng khi đúng đơn đó đang chơi: khách sau không bao giờ
// nhận lại lựa chọn của khách trước, kể cả khi hạn ghi sai. Sân bảo trì bỏ qua mọi cảnh.
function liveScene(c, state, booking) {
  if (!c.scene || !(Number(c.scene_left) > 0) || state === 'MAINTENANCE') return null;
  if (c.scene_by === 'CUSTOMER' && !(state === 'ACTIVE' && booking?.booking_code === c.scene_booking)) return null;
  return { scene: c.scene, by: c.scene_by, minutesLeft: Math.ceil(Number(c.scene_left) / 60) };
}

// Phút kết thúc của chuỗi khung giờ liền nhau trên một sân tính từ khung đang chơi.
// sameBooking: chỉ nối khung của cùng đơn (hạn cảnh của khách); không thì nối mọi đơn (đèn còn cần sáng tiếp).
function runEnd(mine, slot, sameBooking) {
  let end = toMinutes(slot.end_time);
  for (let next; (next = mine.find((s) => toMinutes(s.start_time) === end && (!sameBooking || s.booking_code === slot.booking_code)));) end = toMinutes(next.end_time);
  return end;
}

// Vòng điều khiển và thao tác trên màn hình có thể cùng tính lại một cơ sở. Chạy song song thì cả hai cùng thấy
// trạng thái cũ, cùng gửi lệnh xuống đèn và ghi nhật ký trùng, nên mỗi cơ sở chỉ cho một lần tính chạy tại một thời điểm.
const venueQueues = new Map();
function evaluateVenue(venueId, options = {}) {
  if (options.at) return evaluateNow(venueId, options);
  const run = (venueQueues.get(venueId) || Promise.resolve()).then(() => evaluateNow(venueId, options));
  venueQueues.set(venueId, run.catch(() => {}));
  return run;
}

// Tính lại toàn bộ sân của một cơ sở. Có thay đổi thì lưu, ghi nhật ký, đẩy xuống đèn và báo realtime.
// at: thời điểm giả định, chỉ dùng cho kiểm thử; khi đó không lưu gì.
// notify: vừa có thao tác ghi (số đo, chế độ, đèn) nên báo màn hình tải lại dù độ sáng không đổi.
// Chỉ đọc thì không báo khi không có gì đổi: màn hình nhận báo sẽ đọc lại, nếu đọc cũng báo thì thành vòng lặp vô hạn.
async function evaluateNow(venueId, { at, notify = false } = {}) {
  const dryRun = Boolean(at);
  const when = at || nowInVietnam();
  const minute = toMinutes(when.time);
  const earlyMinutes = await configService.getNumber('CHECKIN_EARLY_WINDOW_MINUTES', 30);
  const endNotice = await configService.getNumber('LIGHTING_END_NOTICE_MINUTES', 5);
  const { courts, slots } = await loadVenue(venueId, when);
  const views = [];
  let anyChanged = false;
  for (const c of courts) {
    const { state, booking } = resolveState(c, slots, minute, earlyMinutes);
    const mine = slots.filter((s) => s.court_id === c.id);
    // Thời điểm giả định (kiểm thử) chỉ xem bộ tự động: cảnh người dùng chọn thuộc về hiện tại
    const scene = dryRun ? null : liveScene(c, state, booking);
    if (!dryRun && c.scene && !scene) {
      await pool.query('UPDATE court_lighting SET scene = NULL, scene_by = NULL, scene_booking = NULL, scene_actor = NULL, scene_until = NULL WHERE court_id = ?', [c.id]);
      anyChanged = true; // hết hạn: màn hình phải biết đèn đã về tự động
    }
    const sensorFresh = c.sensor_age !== null && c.sensor_age * 1000 < SENSOR_STALE_MS;
    // Chưa có số đo ánh sáng thì coi như trời tối để không bao giờ để khách chơi trong bóng tối
    const lux = c.lux ?? 0;
    // Không có cảm biến hoạt động: khách đã nhận sân thì coi là đang chơi, theo cảnh khách hay chọn nếu có
    const fromCheckin = booking?.checkin_status === 'CHECKED_IN' && state === 'ACTIVE' ? (SCENE_ACTIVITY[booking.light_pref] ?? ACTIVITY_FROM_CHECKIN) : 0;
    const sensed = c.activity === null ? fromCheckin : Number(c.activity);
    const off = { lux, activity: sensed, memberships: null, fired: [], centroid: 0, level: 0, warning: false, curve: [] };

    // Thứ tự ưu tiên: an toàn (bảo trì) > lễ tân > khách > quản lý giữ cố định > tự động
    let result;
    let control;
    let ruleSet = state;
    let activitySource = c.activity === null ? 'CHECKIN' : c.sensor_source;
    if (state === 'MAINTENANCE') {
      result = { ...off, state };
      control = 'SAFETY';
    } else if (scene) {
      control = scene.by;
      activitySource = 'SCENE';
      // Lễ tân bật cho khách vãng lai trên sân chưa có đơn: tính như sân đang có khách, không báo người lạ
      ruleSet = 'ACTIVE';
      result = scene.scene === 'OFF' ? { ...off, state, activity: 0 } : { ...fuzzy.infer('ACTIVE', lux, SCENE_ACTIVITY[scene.scene]), state };
    } else {
      result = fuzzy.infer(state, lux, sensed);
      control = c.mode === 'MANUAL' ? 'MANUAL' : 'AUTO';
    }
    // Quản lý giữ cố định: đang có khách chơi thì chỉ được sáng hơn, không tắt hay giảm dưới mức Fuzzy tính
    const manual = control === 'MANUAL';
    result.manualLimited = manual && state === 'ACTIVE' && c.manual_level < result.level;
    result.finalLevel = manual ? (result.manualLimited ? result.level : c.manual_level) : result.level;
    // Sắp hết giờ và không có ai chơi nối tiếp: dịu đèn để báo trước, như các sân thật
    const endingSoon = Boolean(state === 'ACTIVE' && booking && endNotice > 0 && result.finalLevel > 0 && scene?.scene !== 'OFF'
      && runEnd(mine, booking, false) - minute <= endNotice);
    if (endingSoon) result.finalLevel = Math.round(result.finalLevel * END_NOTICE_FACTOR);

    const bookingInfo = booking ? { code: booking.booking_code, customer: booking.customer, start: booking.start_time.slice(0, 5), end: booking.end_time.slice(0, 5), checkedIn: booking.checkin_status === 'CHECKED_IN' } : null;
    const view = toView(c, result, { bookingInfo, sensorFresh, scene, control, endingSoon, ruleSet, activitySource });

    const changed = c.state !== state || c.level !== view.level || Boolean(c.warning) !== view.warning;
    if (!dryRun && changed) {
      anyChanged = true;
      await pool.query('UPDATE court_lighting SET state = ?, level = ?, warning = ? WHERE court_id = ?', [state, view.level, view.warning, c.id]);
      await pool.query(
        'INSERT INTO lighting_logs (court_id, venue_id, state, lux, activity, level, warning, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [c.id, venueId, state, lux, result.activity, view.level, view.warning, c.mode],
      );
      if (view.warning && !c.warning) realtime.emitLightingAlert(venueId, { courtId: c.id, courtName: c.name, message: `${c.name}: có người trên sân nhưng không có đơn đặt` });
      // Khách đang chơi thấy ngay đèn đổi (lễ tân bật tắt, sắp hết giờ) trên vé của mình
      if (state === 'ACTIVE' && booking) realtime.emitBookingChanged(booking.booking_code, 'LIGHTING');
    }
    if (!dryRun && c.bulb_ip) view.bulb = { ip: c.bulb_ip, id: c.bulb_id, ...await yeelight.apply(c.bulb_ip, { level: view.level, warning: view.warning }) };
    views.push(view);
  }
  if (!dryRun && (anyChanged || notify)) realtime.emitLightingChanged(venueId);
  return { venueId, at: when, courts: views };
}

// Vòng điều khiển: đánh giá lại mọi cơ sở định kỳ (trạng thái đặt sân đổi theo giờ)
const BULB_SYNC_MS = 5 * 60 * 1000;
let lastBulbSync = 0;
async function tick() {
  const [venues] = await pool.query('SELECT id FROM venues WHERE is_active = TRUE');
  for (const v of venues) await evaluateVenue(v.id);
  // 5 phút một lần dò lại đèn: theo kịp khi router đổi IP của bóng
  if (Date.now() - lastBulbSync >= BULB_SYNC_MS) {
    lastBulbSync = Date.now();
    await syncBulbs().catch((err) => console.error('Dò lại đèn lỗi:', err.message));
  }
}

const scopeVenue = (user, venueId) => {
  const id = user.role === 'ADMIN' ? Number(venueId) : user.venueId;
  if (!id) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn cơ sở');
  return id;
};

async function courtForUser(courtId, user) {
  const [rows] = await pool.query('SELECT id, venue_id, name FROM courts WHERE id = ?', [courtId]);
  if (!rows[0]) throw new HttpError(404, 'COURT_NOT_FOUND', 'Không tìm thấy sân');
  if (user && user.role !== 'ADMIN' && user.venueId !== rows[0].venue_id) throw new HttpError(403, 'FORBIDDEN', 'Bạn chỉ được thao tác trên cơ sở của mình');
  await pool.query('INSERT IGNORE INTO court_lighting (court_id) VALUES (?)', [courtId]);
  return rows[0];
}

const isNullOr = (v, check) => v === null || check(v);
function assertReading({ lux, activity }) {
  if (lux !== undefined && !isNullOr(lux, (x) => Number.isFinite(x) && x >= 0 && x <= 100000)) throw new HttpError(400, 'VALIDATION_ERROR', 'lux phải là số không âm');
  if (activity !== undefined && !isNullOr(activity, (x) => Number.isFinite(x) && x >= 0 && x <= 10)) throw new HttpError(400, 'VALIDATION_ERROR', 'activity phải từ 0 đến 10');
}

async function saveReading(court, { lux, activity }, source) {
  assertReading({ lux, activity });
  const sets = ['sensor_source = ?', 'sensor_at = NOW()'];
  const params = [source];
  if (lux !== undefined) { sets.push('lux = ?'); params.push(lux === null ? null : Math.round(lux)); }
  if (activity !== undefined) { sets.push('activity = ?'); params.push(activity === null ? null : Math.round(activity * 10) / 10); }
  await pool.query(`UPDATE court_lighting SET ${sets.join(', ')} WHERE court_id = ?`, [...params, court.id]);
  return evaluateVenue(court.venue_id, { notify: true });
}

// Màn mô phỏng: quản lý kéo thanh trượt thay cho cảm biến thật
async function simulate(courtId, body, user) {
  return saveReading(await courtForUser(courtId, user), body, 'SIMULATOR');
}

// Thiết bị IoT (ESP32, script giả lập) gửi số đo bằng khóa thiết bị riêng, không dùng tài khoản người
async function deviceReading(deviceKey, body) {
  const expected = process.env.IOT_DEVICE_KEY || '';
  const a = Buffer.from(String(deviceKey || ''));
  const b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'INVALID_DEVICE_KEY', 'Khóa thiết bị không hợp lệ');
  const court = await courtForUser(Number(body.courtId), null);
  const result = await saveReading(court, { lux: body.lux, activity: body.activity }, 'DEVICE');
  return result.courts.find((c) => c.courtId === court.id);
}

async function setMode(courtId, { mode, manualLevel }, user) {
  const court = await courtForUser(courtId, user);
  if (!['AUTO', 'MANUAL'].includes(mode)) throw new HttpError(400, 'VALIDATION_ERROR', 'mode phải là AUTO hoặc MANUAL');
  if (mode === 'MANUAL' && !(Number.isInteger(manualLevel) && manualLevel >= 0 && manualLevel <= 100)) throw new HttpError(400, 'VALIDATION_ERROR', 'Độ sáng thủ công từ 0 đến 100');
  await pool.query('UPDATE court_lighting SET mode = ?, manual_level = ? WHERE court_id = ?', [mode, mode === 'MANUAL' ? manualLevel : null, court.id]);
  await audit.log(pool, { actorId: user.id, venueId: court.venue_id, actionType: 'LIGHTING_MODE', entityType: 'COURT', entityId: court.id, newValues: { mode, manualLevel } });
  return evaluateVenue(court.venue_id, { notify: true });
}

const BULB_ERRORS = {
  BULB_UNREACHABLE: (ip) => `Không kết nối được thiết bị ở ${ip} (cổng 55443). Kiểm tra đèn đang bật, đã bật LAN Control trong app Yeelight và dùng chung mạng với máy chủ.`,
  NOT_A_BULB: (ip) => `Thiết bị ở ${ip} không phải đèn Yeelight: nó không trả lời đúng giao thức đèn. Có thể đó là máy in, camera hay điện thoại. Bấm "Tìm đèn trong mạng" để chọn đúng đèn.`,
  BULB_BUSY: () => 'Đèn đang tạm từ chối lệnh vì nhận quá nhiều lệnh trong một phút. Chờ khoảng 1 phút rồi lưu lại.',
};

async function setBulb(courtId, { ip }, user) {
  const court = await courtForUser(courtId, user);
  if (ip !== null && !(typeof ip === 'string' && yeelight.isLanAddress(ip.trim()))) throw new HttpError(400, 'VALIDATION_ERROR', 'Địa chỉ đèn phải là IPv4 trong mạng nội bộ, VD 192.168.1.50');
  const [[old]] = await pool.query('SELECT bulb_ip, bulb_id FROM court_lighting WHERE court_id = ?', [court.id]);
  // Một bóng chỉ điều khiển một sân: hai sân cùng gửi lệnh khác nhau làm đèn tắt bật liên tục và bị khóa lệnh
  const address = ip === null ? null : ip.trim();
  let bulbId = null;
  if (address !== null) {
    const [taken] = await pool.query('SELECT c.name FROM court_lighting l JOIN courts c ON c.id = l.court_id WHERE l.bulb_ip = ? AND l.court_id <> ?', [address, court.id]);
    if (taken[0]) throw new HttpError(409, 'BULB_IN_USE', `Đèn ${address} đang gán cho ${taken[0].name}. Gỡ đèn ở sân đó trước.`);
    // Chỉ lưu khi thiết bị ở địa chỉ đó thật sự là đèn: hỏi trạng thái và kiểm tra câu trả lời đúng dạng đèn
    try {
      await yeelight.identify(address);
    } catch (err) {
      throw new HttpError(400, err.code, (BULB_ERRORS[err.code] || BULB_ERRORS.BULB_UNREACHABLE)(address));
    }
    // Mã cố định của bóng chỉ có trong câu trả lời lúc tìm đèn: chọn từ danh sách tìm thấy thì đã có sẵn
    bulbId = yeelight.seenAt(address)?.id ?? (await yeelight.discover(1500)).find((b) => b.ip === address)?.id ?? null;
    if (bulbId) {
      const [same] = await pool.query('SELECT c.name FROM court_lighting l JOIN courts c ON c.id = l.court_id WHERE l.bulb_id = ? AND l.court_id <> ?', [bulbId, court.id]);
      if (same[0]) throw new HttpError(409, 'BULB_IN_USE', `Bóng đèn này (mã ${bulbId}) đang gán cho ${same[0].name}. Gỡ đèn ở sân đó trước.`);
    }
  }
  if (old.bulb_ip) yeelight.forget(old.bulb_ip);
  if (address) yeelight.forget(address); // địa chỉ từng bị chặn vì thuộc thiết bị khác: gán lại thì bỏ chặn
  try {
    await pool.query('UPDATE court_lighting SET bulb_ip = ?, bulb_id = ? WHERE court_id = ?', [address, bulbId, court.id]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'BULB_IN_USE', `Đèn ${address} vừa được gán cho sân khác`);
    throw err;
  }
  await audit.log(pool, { actorId: user.id, venueId: court.venue_id, actionType: 'LIGHTING_BULB', entityType: 'COURT', entityId: court.id, oldValues: { ip: old.bulb_ip, id: old.bulb_id }, newValues: { ip: address, id: bulbId } });
  return evaluateVenue(court.venue_id, { notify: true });
}

// Router cấp lại IP (DHCP) khi đèn tắt lâu: IP cũ có thể về tay thiết bị khác, còn bóng nhận IP mới.
// Đối chiếu mã cố định của bóng với kết quả tìm đèn:
// - thấy đúng bóng ở IP mới (chưa sân nào dùng): tự đổi địa chỉ, ghi nhật ký;
// - IP cũ giờ là một bóng khác: ngừng gửi lệnh tới IP đó để không bật nhầm đèn, báo cần gán lại;
// - sân gán bằng IP tay chưa có mã: học mã khi thấy bóng ở đúng IP.
// found: kết quả tìm đèn có sẵn (nút Tìm đèn, kiểm thử); không có thì tự tìm.
async function syncBulbs({ found } = {}) {
  const [rows] = await pool.query('SELECT l.court_id, l.bulb_ip, l.bulb_id, c.name, c.venue_id FROM court_lighting l JOIN courts c ON c.id = l.court_id WHERE l.bulb_ip IS NOT NULL');
  const report = { moved: [], conflicts: [], learned: [] };
  if (!rows.length) return report;
  const list = found ?? await yeelight.discover();
  const venues = new Set();
  for (const r of rows) {
    const atIp = list.find((b) => b.ip === r.bulb_ip);
    if (!r.bulb_id) {
      if (atIp?.id && !rows.some((x) => x.bulb_id === atIp.id)) {
        await pool.query('UPDATE court_lighting SET bulb_id = ? WHERE court_id = ?', [atIp.id, r.court_id]);
        report.learned.push({ courtId: r.court_id, ip: r.bulb_ip, id: atIp.id });
      }
      continue;
    }
    const mine = list.find((b) => b.id === r.bulb_id);
    if (mine && mine.ip !== r.bulb_ip && !rows.some((x) => x.bulb_ip === mine.ip)) {
      await pool.query('UPDATE court_lighting SET bulb_ip = ? WHERE court_id = ?', [mine.ip, r.court_id]);
      yeelight.forget(r.bulb_ip);
      await audit.log(pool, { actorId: null, venueId: r.venue_id, actionType: 'LIGHTING_BULB_MOVED', entityType: 'COURT', entityId: r.court_id, oldValues: { ip: r.bulb_ip }, newValues: { ip: mine.ip, id: r.bulb_id } });
      report.moved.push({ courtId: r.court_id, from: r.bulb_ip, to: mine.ip });
      venues.add(r.venue_id);
    } else if (atIp && atIp.id && atIp.id !== r.bulb_id) {
      yeelight.block(r.bulb_ip, `Địa chỉ ${r.bulb_ip} giờ là một bóng đèn khác (mã ${atIp.id}), không phải bóng đã gán cho ${r.name}. Đã ngừng gửi lệnh; bấm "Tìm đèn trong mạng" để gán lại.`);
      report.conflicts.push({ courtId: r.court_id, ip: r.bulb_ip, expected: r.bulb_id, found: atIp.id });
      venues.add(r.venue_id);
    } else if (atIp?.id === r.bulb_id) {
      yeelight.unblock(r.bulb_ip);
    }
  }
  for (const v of venues) await evaluateVenue(v, { notify: true });
  return report;
}

// Tìm đèn Yeelight trong mạng nội bộ (đèn phải bật LAN Control), kèm sân đang gán từng đèn
async function discoverBulbs(user, venueId) {
  const venue = scopeVenue(user, venueId);
  const found = (await yeelight.discover()).filter((b) => yeelight.isLanAddress(b.ip));
  await syncBulbs({ found }); // tiện thể nhận ra bóng đã đổi IP
  const [assigned] = await pool.query('SELECT l.bulb_ip, c.name, c.venue_id FROM court_lighting l JOIN courts c ON c.id = l.court_id WHERE l.bulb_ip IS NOT NULL');
  return found.map((b) => {
    const court = assigned.find((a) => a.bulb_ip === b.ip);
    return { ...b, assignedTo: court ? (court.venue_id === venue ? court.name : 'cơ sở khác') : null };
  });
}

// Điện năng: cộng dồn độ sáng theo thời gian từ nhật ký thay đổi, so với cách cũ là bật 100% suốt giờ có khách.
// Cách cũ chỉ có giờ chơi nên phần tiết kiệm cũng chỉ so trong giờ chơi. Điện ngoài giờ chơi (đèn dẫn đường, lễ tân bật,
// cảnh báo có người) trả riêng ở outsideKwh: gộp vào thì vừa tới giờ chơi đã ra số âm, bỏ đi thì giấu mất điện đã dùng.
async function energy(user, { venueId, from, to } = {}) {
  const venue = scopeVenue(user, venueId);
  const today = nowInVietnam().date;
  const start = from || today;
  const end = to || today;
  assertDate(start, 'from');
  assertDate(end, 'to');
  const watts = await configService.getNumber('COURT_LIGHT_WATTS', 1600);
  const rangeStart = Date.parse(`${start}T00:00:00+07:00`);
  const rangeEnd = Math.min(Date.parse(`${end}T23:59:59+07:00`) + 1000, Date.now());
  const [logs] = await pool.query(
    `SELECT l.court_id, l.state, l.level, UNIX_TIMESTAMP(l.created_at) * 1000 AS ts FROM lighting_logs l
      WHERE l.venue_id = ? AND l.created_at < FROM_UNIXTIME(? / 1000)
        AND (l.created_at >= FROM_UNIXTIME(? / 1000) OR l.id IN (
          SELECT MAX(x.id) FROM lighting_logs x WHERE x.venue_id = ? AND x.created_at < FROM_UNIXTIME(? / 1000) GROUP BY x.court_id))
      ORDER BY l.court_id, l.created_at, l.id`,
    [venue, rangeEnd, rangeStart, venue, rangeStart],
  );
  let play = 0;
  let outside = 0;
  let baseline = 0;
  let litHours = 0;
  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    const next = logs[i + 1]?.court_id === log.court_id ? Number(logs[i + 1].ts) : rangeEnd;
    const hours = Math.max(0, Math.min(next, rangeEnd) - Math.max(Number(log.ts), rangeStart)) / 3600000;
    const used = (log.level / 100) * hours;
    if (log.state === 'ACTIVE') {
      play += used;
      baseline += hours;
    } else outside += used;
    if (log.level > 0) litHours += hours;
  }
  const kwh = (fullHours) => Math.round(fullHours * watts) / 1000; // chính xác tới 1 Wh
  return {
    venueId: venue, from: start, to: end, watts,
    actualKwh: kwh(play + outside), playKwh: kwh(play), outsideKwh: kwh(outside), baselineKwh: kwh(baseline), savedKwh: kwh(baseline - play),
    // Chưa có giờ chơi nào thì chưa có gì để so, không phải tiết kiệm 0%
    savedPercent: baseline > 0 ? Math.round((1 - play / baseline) * 1000) / 10 : null, litHours: Math.round(litHours * 100) / 100,
  };
}

const model = () => ({ variables: fuzzy.VARIABLES, rules: fuzzy.RULES, offThreshold: fuzzy.OFF_THRESHOLD });

async function policyOf(venueId) {
  const [[row]] = await pool.query('SELECT light_customer_control FROM venues WHERE id = ?', [venueId]);
  return { customerControl: Boolean(row?.light_customer_control ?? true) };
}

async function list(user, venueId) {
  const venue = scopeVenue(user, venueId);
  const view = await evaluateVenue(venue);
  return { ...view, policy: await policyOf(venue) };
}

const clearScene = (courtId, onlyBy) => pool.query(
  `UPDATE court_lighting SET scene = NULL, scene_by = NULL, scene_booking = NULL, scene_actor = NULL, scene_until = NULL WHERE court_id = ?${onlyBy ? ' AND scene_by = ?' : ''}`,
  onlyBy ? [courtId, onlyBy] : [courtId],
);
function assertScene(scene) {
  if (![...SCENES, 'AUTO'].includes(scene)) throw new HttpError(400, 'VALIDATION_ERROR', 'Cảnh đèn phải là PLAY, REST, OFF hoặc AUTO');
}

// Lễ tân trong ca (hoặc quản lý) bật tắt nhanh theo cảnh, có thời hạn: hết giờ đèn tự về tự động.
// Dùng cho khách vãng lai không có tài khoản, dọn sân, tắt đèn khi có người vào sân không đặt.
async function setStaffScene(courtId, { scene, minutes }, user) {
  const court = await courtForUser(courtId, user);
  assertScene(scene);
  const [[info]] = await pool.query('SELECT status FROM courts WHERE id = ?', [court.id]);
  if (info.status !== 'ACTIVE' && scene !== 'AUTO') throw new HttpError(409, 'COURT_NOT_ACTIVE', `${court.name} đang bảo trì hoặc ngừng hoạt động nên đèn luôn tắt`);
  let span = null;
  if (scene === 'AUTO') {
    await clearScene(court.id);
  } else {
    span = minutes === undefined ? STAFF_SCENE_MINUTES.default : minutes;
    if (!(Number.isInteger(span) && span >= STAFF_SCENE_MINUTES.min && span <= STAFF_SCENE_MINUTES.max)) {
      throw new HttpError(400, 'VALIDATION_ERROR', `Thời gian giữ cảnh từ ${STAFF_SCENE_MINUTES.min} đến ${STAFF_SCENE_MINUTES.max} phút`);
    }
    await pool.query(
      "UPDATE court_lighting SET scene = ?, scene_by = 'STAFF', scene_booking = NULL, scene_actor = ?, scene_until = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE court_id = ?",
      [scene, user.id, span, court.id],
    );
  }
  await audit.log(pool, { actorId: user.id, venueId: court.venue_id, actionType: 'LIGHTING_SCENE', entityType: 'COURT', entityId: court.id, newValues: { scene, minutes: span, by: 'STAFF' } });
  const view = await evaluateVenue(court.venue_id, { notify: true });
  const booking = view.courts.find((c) => c.courtId === court.id)?.booking;
  if (booking) realtime.emitBookingChanged(booking.code, 'LIGHTING');
  return { ...view, policy: await policyOf(court.venue_id) };
}

// Quản lý đặt chính sách cho cơ sở thay vì đứng ở sảnh chỉnh đèn
async function setPolicy(user, { venueId, customerControl }) {
  const venue = scopeVenue(user, venueId);
  if (typeof customerControl !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'customerControl phải là true hoặc false');
  const old = await policyOf(venue);
  await pool.query('UPDATE venues SET light_customer_control = ? WHERE id = ?', [customerControl, venue]);
  // Tắt quyền của khách thì bỏ ngay các cảnh khách đang giữ
  if (!customerControl) await pool.query("UPDATE court_lighting l JOIN courts c ON c.id = l.court_id SET l.scene = NULL, l.scene_by = NULL, l.scene_booking = NULL, l.scene_actor = NULL, l.scene_until = NULL WHERE c.venue_id = ? AND l.scene_by = 'CUSTOMER'", [venue]);
  await audit.log(pool, { actorId: user.id, venueId: venue, actionType: 'LIGHTING_POLICY', entityType: 'VENUE', entityId: venue, oldValues: old, newValues: { customerControl } });
  const view = await evaluateVenue(venue, { notify: true });
  return { ...view, policy: await policyOf(venue) };
}

// ---------- Khách tự điều khiển đèn sân của mình ----------

// Đơn của chính khách và các sân đang trong giờ chơi của đơn đó. Đơn của người khác trả như không tồn tại.
async function customerBooking(user, code) {
  const [rows] = await pool.query(
    `SELECT b.id, b.booking_code, b.venue_id, b.payment_status, b.checkin_status, DATE_FORMAT(b.booking_date, '%Y-%m-%d') AS booking_date, v.light_customer_control
       FROM bookings b JOIN venues v ON v.id = b.venue_id WHERE b.booking_code = ? AND b.customer_id = ?`,
    [String(code || ''), user.id],
  );
  if (!rows[0]) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Không tìm thấy đơn đặt sân');
  const b = rows[0];
  const now = nowInVietnam();
  const minute = toMinutes(now.time);
  const [slots] = await pool.query(
    `SELECT s.court_id, c.name AS court_name, s.start_time, s.end_time, b.booking_code FROM booking_slots s JOIN courts c ON c.id = s.court_id JOIN bookings b ON b.id = s.booking_id
      WHERE s.booking_id = ? AND s.slot_status = 'CONFIRMED' ORDER BY s.court_id, s.start_time`,
    [b.id],
  );
  const current = b.booking_date === now.date ? slots.filter((s) => toMinutes(s.start_time) <= minute && minute < toMinutes(s.end_time)) : [];
  const courts = current.map((s) => ({ courtId: s.court_id, courtName: s.court_name, endMinute: runEnd(slots.filter((x) => x.court_id === s.court_id), s, true) }));
  let blocked = null;
  if (b.payment_status !== 'PAID' || b.checkin_status !== 'CHECKED_IN') blocked = { code: 'NOT_CHECKED_IN', message: 'Đèn sân mở cho bạn điều khiển sau khi lễ tân xác nhận nhận sân' };
  else if (!courts.length) blocked = { code: 'NOT_PLAYING_NOW', message: 'Chỉ điều khiển được đèn trong giờ chơi của đơn' };
  else if (!b.light_customer_control) blocked = { code: 'LIGHT_CONTROL_DISABLED', message: 'Cơ sở đang để lễ tân điều chỉnh đèn. Cần đổi cảnh, bạn báo lễ tân giúp nhé' };
  return { booking: b, courts, minute, blocked };
}

// Chỉ trả đúng các sân của khách, không lộ tên khách hay đơn của sân khác
async function myLights(user, code) {
  const { booking, courts, minute, blocked } = await customerBooking(user, code);
  if (!courts.length) return { bookingCode: booking.booking_code, canControl: false, blocked, courts: [] };
  const view = await evaluateVenue(booking.venue_id);
  const [[pref]] = await pool.query('SELECT light_pref FROM users WHERE id = ?', [user.id]);
  return {
    bookingCode: booking.booking_code, canControl: !blocked, blocked, preference: pref?.light_pref ?? null,
    courts: courts.map((own) => {
      const c = view.courts.find((x) => x.courtId === own.courtId);
      return {
        courtId: own.courtId, courtName: own.courtName, minutesLeft: own.endMinute - minute, level: c?.level ?? 0,
        scene: c?.scene ? { scene: c.scene.scene, by: c.scene.by, minutesLeft: c.scene.minutesLeft } : null,
        endingSoon: Boolean(c?.endingSoon), lux: c?.inputs.lux ?? null, luxSource: c?.inputs.luxSource ?? null, why: c?.why ?? null,
      };
    }),
  };
}

// Khách chọn cảnh cho các sân đang chơi của đơn. Hạn là hết giờ đơn trên sân đó; lễ tân đang giữ cảnh thì nhường lễ tân.
async function setMyScene(user, code, { scene }) {
  assertScene(scene);
  const { booking, courts, minute, blocked } = await customerBooking(user, code);
  if (blocked) throw new HttpError(blocked.code === 'LIGHT_CONTROL_DISABLED' ? 403 : 409, blocked.code, blocked.message);
  const ids = courts.map((c) => c.courtId);
  const [held] = await pool.query(
    `SELECT c.name, CEIL(TIMESTAMPDIFF(SECOND, NOW(), l.scene_until) / 60) AS left_min FROM court_lighting l JOIN courts c ON c.id = l.court_id
      WHERE l.court_id IN (?) AND l.scene_by = 'STAFF' AND l.scene_until > NOW()`,
    [ids],
  );
  if (held[0]) throw new HttpError(409, 'STAFF_OVERRIDE', `Lễ tân đang điều chỉnh đèn ${held[0].name}, còn khoảng ${held[0].left_min} phút. Bạn báo lễ tân nếu cần đổi.`);
  await pool.query('INSERT IGNORE INTO court_lighting (court_id) VALUES ?', [ids.map((id) => [id])]);
  for (const c of courts) {
    if (scene === 'AUTO') await clearScene(c.courtId, 'CUSTOMER');
    else {
      await pool.query(
        "UPDATE court_lighting SET scene = ?, scene_by = 'CUSTOMER', scene_booking = ?, scene_actor = ?, scene_until = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE court_id = ?",
        [scene, booking.booking_code, user.id, c.endMinute - minute, c.courtId],
      );
    }
  }
  // Ghi nhớ sở thích: lần sau nhận sân đèn tự theo cảnh khách hay chọn
  if (scene === 'PLAY' || scene === 'REST') await pool.query('UPDATE users SET light_pref = ? WHERE id = ?', [scene, user.id]);
  await audit.log(pool, { actorId: user.id, venueId: booking.venue_id, actionType: 'LIGHTING_SCENE', entityType: 'BOOKING', entityId: booking.id, newValues: { scene, courts: ids, by: 'CUSTOMER' } });
  await evaluateVenue(booking.venue_id, { notify: true });
  realtime.emitBookingChanged(booking.booking_code, 'LIGHTING');
  return myLights(user, code);
}

module.exports = {
  resolveState, evaluateVenue, tick, list, simulate, deviceReading, setMode, setBulb, energy, model, discoverBulbs,
  setStaffScene, setPolicy, myLights, setMyScene, syncBulbs,
};
