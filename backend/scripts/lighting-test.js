// Kiểm thử chiếu sáng thông minh: bộ suy luận mờ (số tính tay), trạng thái theo lịch đặt, phân quyền, khóa thiết bị,
// giao thức đèn Yeelight (đèn giả lập trên 127.0.0.1:55443), ước tính điện năng.
// Chạy khi server đang chạy với IOT_DEVICE_KEY, trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e IOT_DEVICE_KEY=khoa-thu node scripts/lighting-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const net = require('net');
const mysql = require('mysql2/promise');
const { putOnDuty } = require('./lib/duty');
const { infer, RULES } = require('../src/utils/fuzzy');
const lighting = require('../src/services/lighting.service');

const BASE = process.argv[2] || 'http://localhost:3000/api';
const DEVICE_KEY = process.env.IOT_DEVICE_KEY;
let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const near = (name, actual, expected, tolerance = 0.01) => check(name, Math.abs(actual - expected) <= tolerance, `-> ${actual}, cần ${expected}`);
const same = (name, actual, expected) => check(name, actual === expected, `-> ${JSON.stringify(actual)}, cần ${JSON.stringify(expected)}`);
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (identifier) => (await call('/auth/login', { method: 'POST', body: { identifier, password: '12345678' } })).data.token;
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

function testEngine() {
  console.log('\n--- Bộ suy luận mờ (số tính tay)');
  near('Tối + khách chưa tới: tam giác 10-25-40, trọng tâm 25', infer('ACTIVE', 20, 0).centroid, 25);
  near('Tối + nghỉ giữa hiệp: trọng tâm 50', infer('ACTIVE', 20, 2.5).centroid, 50);
  near('Tối + thi đấu: hình thang 80-95-100, trọng tâm 93', infer('ACTIVE', 20, 8).centroid, 93, 1e-9);
  near('Chạng vạng + thi đấu: bù sáng 60', infer('ACTIVE', 250, 8).centroid, 60);
  same('Đủ sáng tự nhiên thì tắt (dưới ngưỡng 5%)', infer('ACTIVE', 700, 8).level, 0);
  same('Sắp tới giờ, trời tối: dẫn đường 25%', infer('PREPARING', 20, 0).level, 25);
  same('Không có đơn, sân trống: tắt', infer('IDLE', 20, 0).level, 0);
  const intruder = infer('IDLE', 20, 8);
  check('Không có đơn mà có người: sáng mờ 15% và cảnh báo', intruder.level === 15 && intruder.warning);
  check('Không có đơn, sân trống: không cảnh báo', !infer('IDLE', 20, 0).warning);

  // Lux 125: Tối 0,25 và Chạng vạng 0,1667 cùng kích hoạt, kết quả phải nằm giữa hai mức
  const mixed = infer('ACTIVE', 125, 8);
  near('Hai luật cùng kích hoạt: độ thuộc Tối = 0,25', mixed.memberships.lux.TOI, 0.25);
  near('Hai luật cùng kích hoạt: độ thuộc Chạng vạng = 1/6', mixed.memberships.lux.CHANG_VANG, 1 / 6, 1e-9);
  check('Kết quả nằm giữa bù sáng và tối đa', mixed.centroid > 60 && mixed.centroid < 93, `-> ${mixed.centroid}`);

  let gaps = 0;
  for (const state of Object.keys(RULES)) for (let lux = 0; lux <= 1000; lux += 5) for (let a = 0; a <= 10.001; a += 0.1) if (!infer(state, lux, a).fired.length) gaps++;
  same('Mọi điểm trên lưới đều có luật áp dụng (không có lỗ hổng)', gaps, 0);

  let rising = 0;
  let prev = infer('ACTIVE', 0, 8).centroid;
  for (let lux = 5; lux <= 1000; lux += 5) { const c = infer('ACTIVE', lux, 8).centroid; if (c > prev + 1e-9) rising++; prev = c; }
  same('Khi thi đấu, trời càng sáng thì đèn không bao giờ sáng hơn', rising, 0);
  let falling = 0;
  prev = infer('ACTIVE', 20, 0).centroid;
  for (let a = 0.1; a <= 10.001; a += 0.1) { const c = infer('ACTIVE', 20, a).centroid; if (c < prev - 1e-9) falling++; prev = c; }
  same('Trời tối, hoạt động càng nhiều thì đèn không bao giờ tối đi', falling, 0);
  same('Giá trị ngoài miền được kẹp lại', infer('ACTIVE', -50, 99).level, infer('ACTIVE', 0, 10).level);
}

async function testStates(db, tokens) {
  console.log('\n--- Trạng thái theo lịch đặt sân');
  const date = day(1);
  const pos = await call('/bookings', { method: 'POST', token: tokens.staff, body: { courtId: 1, date, start: '08:00', end: '09:00', guestName: 'Khách đèn', guestPhone: '0912000444', paymentMethod: 'CASH' } });
  check('Tạo đơn đã thanh toán để thử', pos.status === 201, JSON.stringify(pos.data));
  await db.query('UPDATE court_lighting SET lux = NULL, activity = NULL WHERE court_id = 1');
  const at = async (time) => (await lighting.evaluateVenue(1, { at: { date, time } })).courts.find((c) => c.courtId === 1);
  same('07:00 chưa tới cửa sổ check-in: không có đơn', (await at('07:00')).state, 'IDLE');
  same('07:40 trong 30 phút trước giờ chơi: chuẩn bị', (await at('07:40')).state, 'PREPARING');
  const active = await at('08:15');
  same('08:15 trong giờ đơn đã thanh toán: đang có khách', active.state, 'ACTIVE');
  same('Đúng đơn của khung giờ', active.booking?.code, pos.data.booking.bookingCode);
  same('Chưa có cảm biến, khách chưa nhận sân: dẫn đường 25%', active.level, 25);
  await db.query("UPDATE bookings SET checkin_status = 'CHECKED_IN' WHERE booking_code = ?", [pos.data.booking.bookingCode]);
  const playing = await at('08:15');
  check('Khách đã check-in thì coi là đang chơi: sáng tối đa', playing.level === 93 && playing.inputs.activitySource === 'CHECKIN', JSON.stringify(playing.inputs));
  const ending = await at('08:57');
  check('Còn 3 phút hết giờ, không ai chơi nối tiếp: đèn dịu còn 60% để báo khách', ending.endingSoon === true && ending.level === Math.round(93 * 0.6), `-> ${ending.level} ${ending.endingSoon}`);
  same('Còn 10 phút: chưa dịu đèn', (await at('08:50')).level, 93);
  same('09:00 hết giờ: không còn đơn', (await at('09:00')).state, 'IDLE');
  same('Sân bảo trì luôn tắt', (await lighting.evaluateVenue(1, { at: { date, time: '08:15' } })).courts.find((c) => c.courtId === 4).state, 'MAINTENANCE');
  same('Đơn chưa thanh toán không bật đèn', lighting.resolveState({ id: 9, status: 'ACTIVE' }, [], 500, 30).state, 'IDLE');
}

async function testApi(tokens) {
  console.log('\n--- Phân quyền và dữ liệu cảm biến');
  const { customer, staff, manager, admin } = tokens;
  expectError('Khách không xem được đèn', await call('/lighting?venueId=1', { token: customer }), 403, 'FORBIDDEN');
  check('Lễ tân xem được đèn cơ sở mình', (await call('/lighting', { token: staff })).status === 200);
  expectError('Lễ tân không chỉnh được cảm biến', await call('/lighting/courts/2/sensor', { method: 'PUT', token: staff, body: { lux: 10 } }), 403, 'FORBIDDEN');
  expectError('Quản lý không chỉnh được sân cơ sở khác', await call('/lighting/courts/5/sensor', { method: 'PUT', token: manager, body: { lux: 10 } }), 403, 'FORBIDDEN');
  expectError('Mức hoạt động ngoài 0-10 bị từ chối', await call('/lighting/courts/2/sensor', { method: 'PUT', token: manager, body: { activity: 11 } }), 400, 'VALIDATION_ERROR');
  expectError('Địa chỉ đèn ngoài mạng nội bộ bị từ chối', await call('/lighting/courts/2/bulb', { method: 'PUT', token: manager, body: { ip: '8.8.8.8' } }), 400, 'VALIDATION_ERROR');
  expectError('Địa chỉ không có thiết bị nào: không lưu', await call('/lighting/courts/2/bulb', { method: 'PUT', token: manager, body: { ip: '127.0.0.2' } }), 400, 'BULB_UNREACHABLE');

  const sim = await call('/lighting/courts/2/sensor', { method: 'PUT', token: manager, body: { lux: 250, activity: 8 } });
  const court2 = sim.data.courts.find((c) => c.courtId === 2);
  check('Mô phỏng cảm biến cập nhật đầu vào', court2.inputs.lux === 250 && court2.inputs.activity === 8 && court2.inputs.luxSource === 'SIMULATOR');
  check('Trả về luật đã kích hoạt để giải thích', court2.fired.length > 0 && court2.curve.length > 0);

  const reading = (key, body) => call('/lighting/readings', { method: 'POST', headers: key ? { 'X-Device-Key': key } : {}, body });
  expectError('Thiết bị không có khóa bị từ chối', await reading(null, { courtId: 2, lux: 10 }), 401, 'INVALID_DEVICE_KEY');
  expectError('Thiết bị sai khóa bị từ chối', await reading('sai-khoa', { courtId: 2, lux: 10 }), 401, 'INVALID_DEVICE_KEY');
  const device = await reading(DEVICE_KEY, { courtId: 2, lux: 30, activity: 2.5 });
  check('Thiết bị đúng khóa gửi được số đo', device.status === 200 && device.data.court.inputs.luxSource === 'DEVICE', JSON.stringify(device.data));

  const manual = await call('/lighting/courts/2/mode', { method: 'PUT', token: manager, body: { mode: 'MANUAL', manualLevel: 70 } });
  check('Chế độ thủ công ghi đè kết quả mờ', manual.data.courts.find((c) => c.courtId === 2).level === 70);
  await call('/lighting/courts/2/mode', { method: 'PUT', token: manager, body: { mode: 'AUTO' } });
  const adminView = await call('/lighting?venueId=2', { token: admin });
  check('Admin xem được cơ sở khác', adminView.status === 200 && adminView.data.courts.length === 3);
}

// Màn hình nhận báo "đèn đã đổi" thì đọc lại danh sách. Đọc mà cũng báo thì thành vòng lặp vô hạn,
// vượt giới hạn tần suất và người dùng bị đẩy ra trang đăng nhập.
async function testRealtimeLoop(tokens) {
  console.log('\n--- Không tạo vòng lặp tải lại, số đo cảm biến không ăn vào giới hạn của người dùng');
  const { manager } = tokens;
  let io;
  try {
    io = require(require.resolve('socket.io-client', { paths: [require('path').join(__dirname, '../../frontend/node_modules')] }));
  } catch {
    console.log('BỎ QUA  cần socket.io-client trong frontend/node_modules');
  }
  if (io) {
    const { ticket } = (await call('/auth/socket-ticket', { token: manager })).data; // kênh đèn chỉ cho nhân sự của cơ sở
    const socket = io(BASE.replace(/\/api$/, ''), { transports: ['websocket'], auth: { ticket } });
    await new Promise((resolve) => socket.on('connect', resolve));
    let events = 0;
    socket.on('lighting:changed', () => { events++; });
    socket.emit('watch-lighting', 1);
    await sleep(300);
    events = 0;
    await call('/lighting', { token: manager });
    await call('/lighting', { token: manager });
    await sleep(500);
    same('Đọc danh sách đèn không phát sự kiện thay đổi', events, 0);
    await call('/lighting/courts/2/sensor', { method: 'PUT', token: manager, body: { lux: 31 } });
    await sleep(500);
    same('Gửi số đo phát đúng một sự kiện', events, 1);
    socket.close();
  }

  const remaining = (res) => Number(/r=(\d+)/.exec(res.headers.get('ratelimit') || '')?.[1]);
  const get = () => fetch(`${BASE}/lighting`, { headers: { Authorization: `Bearer ${manager}` } });
  const before = remaining(await get());
  for (let i = 0; i < 5; i++) {
    await fetch(`${BASE}/lighting/readings`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': DEVICE_KEY }, body: JSON.stringify({ courtId: 2, lux: 40 + i }) });
  }
  const after = remaining(await get());
  check('Số đo cảm biến không trừ vào giới hạn của người dùng', Number.isFinite(before) && before - after <= 1, `-> còn ${before} rồi ${after}`);
}

async function testBulb(db, tokens) {
  console.log('\n--- Giao thức đèn Yeelight (đèn giả lập)');
  const received = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\r\n');
      buffer = lines.pop();
      for (const line of lines) {
        const cmd = JSON.parse(line);
        if (cmd.method === 'get_prop') { socket.write(`${JSON.stringify({ id: cmd.id, result: ['on', '50', 'Den thu'] })}\r\n`); continue; }
        received.push(cmd);
        socket.write(`${JSON.stringify({ id: cmd.id, result: ['ok'] })}\r\n`);
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(55443, '127.0.0.1', resolve); });
  // Thiết bị khác trong mạng mở cùng cổng: "máy in" trả văn bản lạ, thiết bị khác trả JSON nhưng không đúng dạng đèn
  const printer = net.createServer((socket) => socket.on('data', () => socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')));
  const gadget = net.createServer((socket) => socket.on('data', (chunk) => { const cmd = JSON.parse(chunk.toString().split('\r\n')[0]); socket.write(`${JSON.stringify({ id: cmd.id, result: ['ok'] })}\r\n`); }));
  await new Promise((resolve) => printer.listen(55443, '127.0.0.3', resolve));
  await new Promise((resolve) => gadget.listen(55443, '127.0.0.4', resolve));
  const { manager } = tokens;
  const assign = (court, ip) => call(`/lighting/courts/${court}/bulb`, { method: 'PUT', token: manager, body: { ip } });
  expectError('Máy in (trả lời sai giao thức) không gán được làm đèn', await assign(2, '127.0.0.3'), 400, 'NOT_A_BULB');
  expectError('Thiết bị trả JSON nhưng không đúng dạng đèn: không gán được', await assign(2, '127.0.0.4'), 400, 'NOT_A_BULB');
  check('Máy chủ vẫn chạy sau khi gặp thiết bị lạ', (await call('/lighting', { token: manager })).status === 200);
  printer.close(); gadget.close();
  check('Đèn thật (trả đúng trạng thái bật/tắt, độ sáng) gán được', (await assign(2, '127.0.0.1')).status === 200);
  // Một bóng gán cho hai sân thì hai sân gửi lệnh ngược nhau, đèn tắt bật liên tục
  expectError('Một đèn không gán được cho hai sân', await assign(3, '127.0.0.1'), 409, 'BULB_IN_USE');
  await assign(2, null);
  const sensor = (body) => call('/lighting/courts/2/sensor', { method: 'PUT', token: manager, body });
  await sensor({ lux: 20, activity: 0 });
  await call('/lighting/courts/2/bulb', { method: 'PUT', token: manager, body: { ip: '127.0.0.1' } });
  await sleep(300);
  received.length = 0;
  const alert = await sensor({ lux: 20, activity: 8 });
  await sleep(300);
  const methods = received.map((c) => c.method);
  same('Có người khi không có đơn: bật, chỉnh độ sáng, nháy', methods.join(','), 'set_power,set_bright,start_cf');
  same('Độ sáng gửi xuống đèn đúng kết quả mờ', received.find((c) => c.method === 'set_bright')?.params[0], 15);
  check('Đèn báo trực tuyến', alert.data.courts.find((c) => c.courtId === 2).bulb?.online === true);
  received.length = 0;
  await sensor({ lux: 20, activity: 8 });
  same('Kết quả không đổi thì không gửi lại (tiết kiệm hạn mức lệnh)', received.length, 0);
  await sleep(2100);
  await sensor({ lux: 20, activity: 0 });
  await sleep(300);
  same('Sân trống trở lại: tắt hẳn đèn', received.map((c) => `${c.method}:${c.params[0]}`).join(','), 'set_power:off');
  server.close();
  await sleep(2100);
  const offline = await call('/lighting/courts/2/sensor', { method: 'PUT', token: manager, body: { lux: 20, activity: 8 } });
  check('Đèn đã gán mà tắt nguồn: báo ngoại tuyến, hệ thống vẫn chạy', offline.status === 200 && offline.data.courts.find((c) => c.courtId === 2).bulb?.online === false);

  console.log('\n--- Router đổi IP của đèn');
  const bulbOf = async (court) => (await call('/lighting', { token: manager })).data.courts.find((c) => c.courtId === court).bulb;
  const learned = await lighting.syncBulbs({ found: [{ ip: '127.0.0.1', id: '0xAAA' }] });
  check('Gán bằng IP tay: thấy bóng ở đúng IP thì học mã bóng', learned.learned.length === 1 && (await bulbOf(2)).id === '0xAAA');
  const moved = await lighting.syncBulbs({ found: [{ ip: '127.0.0.5', id: '0xAAA' }] });
  check('Bóng nhận IP mới: tự đổi địa chỉ theo mã bóng', moved.moved.length === 1 && (await bulbOf(2)).ip === '127.0.0.5', JSON.stringify(moved));
  const [[movedLog]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'LIGHTING_BULB_MOVED'");
  check('Đổi địa chỉ tự động có ghi nhật ký', Number(movedLog.n) === 1);
  const conflict = await lighting.syncBulbs({ found: [{ ip: '127.0.0.5', id: '0xBBB' }] });
  const yeelight = require('../src/utils/yeelight');
  check('IP cũ giờ là bóng khác: phát hiện và ngừng gửi lệnh', conflict.conflicts.length === 1 && yeelight.status('127.0.0.5').blocked === true);
  same('Địa chỉ vẫn giữ nguyên chờ quản lý gán lại', (await bulbOf(2)).ip, '127.0.0.5');
  check('Không thấy bóng nào: giữ nguyên, không đoán', (await lighting.syncBulbs({ found: [] })).moved.length === 0 && (await bulbOf(2)).ip === '127.0.0.5');
  await assign(2, null);
}

// Đèn thông minh: khách tự chọn cảnh sân mình, lễ tân trong ca bật tắt có thời hạn, quản lý đặt chính sách
async function testScenes(db, tokens) {
  console.log('\n--- Khách và lễ tân điều khiển đèn theo cảnh');
  const { customer, staff, manager, admin } = tokens;
  const now = new Date(Date.now() + 7 * 3600e3);
  const today = now.toISOString().slice(0, 10);
  const startMin = Math.floor((now.getUTCHours() * 60 + now.getUTCMinutes()) / 30) * 30;
  if (startMin + 60 > 24 * 60) { console.log('BỎ QUA  gần nửa đêm, không tạo được đơn đang diễn ra'); return; }
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
  // Đơn của khách 1 đang diễn ra trên Sân 02, đã thanh toán và nhận sân
  const code = `PKB-DEN-${Date.now().toString(36).slice(-5).toUpperCase()}`;
  const [b] = await db.query(
    "INSERT INTO bookings (booking_code, venue_id, booking_date, booking_source, customer_id, created_by, payment_status, checkin_status, payment_method) VALUES (?, 1, ?, 'POS', 4, 3, 'PAID', 'CHECKED_IN', 'CASH')",
    [code, today],
  );
  await db.query(
    "INSERT INTO booking_slots (booking_id, venue_id, court_id, booking_date, start_time, end_time, price_snapshot, slot_status) VALUES (?, 1, 2, ?, ?, ?, 0, 'CONFIRMED'), (?, 1, 2, ?, ?, ?, 0, 'CONFIRMED')",
    [b.insertId, today, hhmm(startMin), hhmm(startMin + 30), b.insertId, today, hhmm(startMin + 30), hhmm(startMin + 60)],
  );
  await db.query('UPDATE court_lighting SET lux = NULL, activity = NULL, sensor_source = NULL, scene = NULL, scene_by = NULL, scene_until = NULL WHERE court_id IN (2, 3)');
  await db.query('UPDATE users SET light_pref = NULL WHERE id = 4');
  await db.query("UPDATE system_configs SET config_value = '0' WHERE config_key = 'LIGHTING_END_NOTICE_MINUTES'"); // giờ chạy thử bất kỳ, không để dịu đèn làm lệch số

  const mine = await call(`/lighting/my/${code}`, { token: customer });
  check('Khách thấy đèn sân đang chơi và được điều khiển', mine.status === 200 && mine.data.canControl && mine.data.courts.length === 1 && mine.data.courts[0].courtId === 2, JSON.stringify(mine.data));
  same('Trời tối, khách đã nhận sân: tự động sáng tối đa', mine.data.courts[0].level, 93);
  check('Khách không thấy tên khách, đơn của sân khác', !JSON.stringify(mine.data).includes('Khách đèn'));
  const scene = (body, token = customer) => call(`/lighting/my/${code}/scene`, { method: 'PUT', token, body });
  const rest = await scene({ scene: 'REST' });
  check('Khách chọn Khởi động / nghỉ: đèn dịu còn 50%', rest.status === 200 && rest.data.courts[0].level === 50 && rest.data.courts[0].scene?.by === 'CUSTOMER', JSON.stringify(rest.data));
  const [[pref]] = await db.query('SELECT light_pref FROM users WHERE id = 4');
  same('Ghi nhớ cảnh khách hay chọn', pref.light_pref, 'REST');
  const list = (await call('/lighting', { token: manager })).data.courts.find((c) => c.courtId === 2);
  check('Màn quản lý thấy khách đang chọn cảnh', list.control === 'CUSTOMER' && list.scene.scene === 'REST' && list.inputs.activitySource === 'SCENE');
  same('Khách tắt đèn khi về sớm', (await scene({ scene: 'OFF' })).data.courts[0].level, 0);
  same('Khách bật lại cảnh Thi đấu', (await scene({ scene: 'PLAY' })).data.courts[0].level, 93);
  await db.query("UPDATE court_lighting SET lux = 250, sensor_source = 'SIMULATOR', sensor_at = NOW() WHERE court_id = 2");
  same('Cảnh Thi đấu lúc chạng vạng: đèn tự chỉ bù thêm 60%, không bật hết', (await call(`/lighting/my/${code}`, { token: customer })).data.courts[0].level, 60);
  await db.query('UPDATE court_lighting SET lux = NULL, sensor_source = NULL WHERE court_id = 2');
  check('Về tự động thì bỏ cảnh của khách', (await scene({ scene: 'AUTO' })).data.courts[0].scene === null);
  await db.query("UPDATE users SET light_pref = 'REST' WHERE id = 4");
  same('Lần sau không chọn gì: đèn tự theo cảnh khách hay chọn (nghỉ 50%)', (await call(`/lighting/my/${code}`, { token: customer })).data.courts[0].level, 50);
  await db.query('UPDATE users SET light_pref = NULL WHERE id = 4');
  expectError('Cảnh không hợp lệ bị từ chối', await scene({ scene: 'DISCO' }), 400, 'VALIDATION_ERROR');

  // Người khác: đơn của khách 1 coi như không tồn tại
  await db.query("INSERT IGNORE INTO users (full_name, email, phone, password_hash, role, email_verified_at) SELECT 'Khách khác', 'khach.khac@example.test', '0909000777', password_hash, 'CUSTOMER', NOW() FROM users WHERE id = 4");
  const other = await login('khach.khac@example.test');
  expectError('Khách khác không xem được đèn đơn này', await call(`/lighting/my/${code}`, { token: other }), 404, 'BOOKING_NOT_FOUND');
  expectError('Khách khác không đổi được đèn đơn này', await scene({ scene: 'OFF' }, other), 404, 'BOOKING_NOT_FOUND');
  expectError('Khách không dùng được nút của lễ tân', await call('/lighting/courts/2/scene', { method: 'PUT', token: customer, body: { scene: 'OFF', minutes: 15 } }), 403, 'FORBIDDEN');

  await db.query("UPDATE bookings SET checkin_status = 'PENDING' WHERE id = ?", [b.insertId]);
  const pending = await call(`/lighting/my/${code}`, { token: customer });
  check('Chưa nhận sân: xem được nhưng chưa điều khiển được', pending.data.canControl === false && pending.data.blocked?.code === 'NOT_CHECKED_IN');
  expectError('Chưa nhận sân: đổi đèn bị chặn', await scene({ scene: 'OFF' }), 409, 'NOT_CHECKED_IN');
  await db.query("UPDATE bookings SET checkin_status = 'CHECKED_IN' WHERE id = ?", [b.insertId]);
  await db.query("UPDATE booking_slots SET start_time = ADDTIME(start_time, '02:00:00'), end_time = ADDTIME(end_time, '02:00:00') WHERE booking_id = ? AND ADDTIME(end_time, '02:00:00') <= '24:00:00'", [b.insertId]);
  const [[moved]] = await db.query('SELECT COUNT(*) AS n FROM booking_slots WHERE booking_id = ? AND start_time > ?', [b.insertId, hhmm(startMin + 60)]);
  if (Number(moved.n) === 2) {
    expectError('Ngoài giờ chơi: đổi đèn bị chặn', await scene({ scene: 'OFF' }), 409, 'NOT_PLAYING_NOW');
    await db.query("UPDATE booking_slots SET start_time = SUBTIME(start_time, '02:00:00'), end_time = SUBTIME(end_time, '02:00:00') WHERE booking_id = ?", [b.insertId]);
  }

  // Cảnh của khách không theo sang đơn khác dù hạn còn
  await scene({ scene: 'OFF' });
  await db.query("UPDATE court_lighting SET scene_booking = 'PKB-KHAC' WHERE court_id = 2");
  const carried = (await call('/lighting', { token: manager })).data.courts.find((c) => c.courtId === 2);
  check('Cảnh của khách trước không áp cho đơn khác, tự xóa', carried.scene === null && carried.level === 93);

  // Chính sách của quản lý
  expectError('Lễ tân không đổi được chính sách', await call('/lighting/policy', { method: 'PUT', token: staff, body: { customerControl: false } }), 403, 'FORBIDDEN');
  await scene({ scene: 'REST' });
  const off = await call('/lighting/policy', { method: 'PUT', token: manager, body: { customerControl: false } });
  check('Quản lý tắt quyền của khách: bỏ luôn cảnh khách đang giữ', off.status === 200 && off.data.policy.customerControl === false && off.data.courts.find((c) => c.courtId === 2).scene === null);
  expectError('Cơ sở không cho khách điều khiển: đổi đèn bị chặn', await scene({ scene: 'OFF' }), 403, 'LIGHT_CONTROL_DISABLED');
  await call('/lighting/policy', { method: 'PUT', token: manager, body: { customerControl: true } });

  // Lễ tân trong ca
  await call('/lighting/courts/3/sensor', { method: 'PUT', token: manager, body: { lux: 20, activity: 8 } });
  check('Sân 03 có người mà chưa có đơn: cảnh báo', (await call('/lighting', { token: staff })).data.courts.find((c) => c.courtId === 3).warning);
  const walkIn = await call('/lighting/courts/3/scene', { method: 'PUT', token: staff, body: { scene: 'PLAY', minutes: 30 } });
  const c3 = walkIn.data.courts?.find((c) => c.courtId === 3);
  check('Lễ tân bật cho khách vãng lai: sáng như sân có khách, hết cảnh báo', walkIn.status === 200 && c3.level === 93 && !c3.warning && c3.control === 'STAFF' && c3.scene.minutesLeft === 30, JSON.stringify(walkIn.data).slice(0, 300));
  await call('/lighting/courts/2/scene', { method: 'PUT', token: staff, body: { scene: 'REST', minutes: 15 } });
  expectError('Lễ tân đang giữ cảnh thì khách nhường lễ tân', await scene({ scene: 'PLAY' }), 409, 'STAFF_OVERRIDE');
  check('Khách thấy lễ tân đang điều chỉnh', (await call(`/lighting/my/${code}`, { token: customer })).data.courts[0].scene?.by === 'STAFF');
  check('Lễ tân trả sân về tự động', (await call('/lighting/courts/2/scene', { method: 'PUT', token: staff, body: { scene: 'AUTO' } })).data.courts.find((c) => c.courtId === 2).scene === null);
  expectError('Thời gian giữ cảnh quá dài bị từ chối', await call('/lighting/courts/3/scene', { method: 'PUT', token: staff, body: { scene: 'PLAY', minutes: 500 } }), 400, 'VALIDATION_ERROR');
  expectError('Sân bảo trì không bật được', await call('/lighting/courts/4/scene', { method: 'PUT', token: staff, body: { scene: 'PLAY', minutes: 30 } }), 409, 'COURT_NOT_ACTIVE');
  expectError('Lễ tân không chỉnh được sân cơ sở khác', await call('/lighting/courts/5/scene', { method: 'PUT', token: staff, body: { scene: 'PLAY', minutes: 30 } }), 403, 'FORBIDDEN');
  check('Admin (có quyền điều khiển) chỉnh được không cần vào ca', (await call('/lighting/courts/5/scene', { method: 'PUT', token: admin, body: { scene: 'AUTO' } })).status === 200);
  await db.query("INSERT IGNORE INTO users (full_name, email, phone, password_hash, role, venue_id, email_verified_at) SELECT 'Lễ tân chưa vào ca', 'letan.ngoaica@example.test', '0909000778', password_hash, 'STAFF', 1, NOW() FROM users WHERE id = 3");
  const offDuty = await login('letan.ngoaica@example.test');
  expectError('Lễ tân chưa vào ca không bật tắt được', await call('/lighting/courts/3/scene', { method: 'PUT', token: offDuty, body: { scene: 'OFF', minutes: 15 } }), 403, 'NOT_ON_DUTY');

  // Hết hạn: tự về tự động, không ai phải nhớ tắt
  await db.query('UPDATE court_lighting SET scene_until = DATE_SUB(NOW(), INTERVAL 1 SECOND) WHERE court_id = 3');
  const expired = (await call('/lighting', { token: staff })).data.courts.find((c) => c.courtId === 3);
  check('Hết hạn cảnh của lễ tân: về tự động, cảnh báo lại', expired.scene === null && expired.control === 'AUTO' && expired.warning);
  const [[row]] = await db.query('SELECT scene, scene_until FROM court_lighting WHERE court_id = 3');
  check('Cảnh hết hạn được xóa khỏi CSDL', row.scene === null && row.scene_until === null);
  const [[logged]] = await db.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'LIGHTING_SCENE'");
  check('Mỗi lần đổi cảnh đều ghi nhật ký', Number(logged.n) >= 8, `-> ${logged.n}`);
  await call('/lighting/courts/3/sensor', { method: 'PUT', token: manager, body: { lux: 20, activity: 0 } });

  // Bấm liên tục bị giới hạn
  let limited = null;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await scene({ scene: i % 2 ? 'PLAY' : 'REST' });
    if (r.status === 429) limited = i;
  }
  check('Bấm đổi đèn liên tục bị giới hạn (30 lần / 10 phút)', limited !== null && limited <= 30, `-> ${limited}`);
  await db.query("UPDATE system_configs SET config_value = '5' WHERE config_key = 'LIGHTING_END_NOTICE_MINUTES'");
  await db.query('UPDATE court_lighting SET scene = NULL, scene_by = NULL, scene_booking = NULL, scene_until = NULL WHERE court_id IN (2, 3)');
}

async function testEnergy(db, tokens) {
  console.log('\n--- Ước tính điện năng (số tính tay)');
  const date = day(-1);
  const at = (hhmm) => Date.parse(`${date}T${hhmm}:00+07:00`) / 1000;
  // Sân 05 hôm qua: 18-19h sáng 100%, 19-20h sáng 50%, sau 20h tắt. Cách cũ: bật 100% suốt 2 giờ có khách.
  await db.query(
    `INSERT INTO lighting_logs (court_id, venue_id, state, lux, activity, level, warning, mode, created_at) VALUES
     (5, 2, 'ACTIVE', 0, 8, 100, FALSE, 'AUTO', FROM_UNIXTIME(?)), (5, 2, 'ACTIVE', 0, 2.5, 50, FALSE, 'AUTO', FROM_UNIXTIME(?)), (5, 2, 'IDLE', 0, 0, 0, FALSE, 'AUTO', FROM_UNIXTIME(?))`,
    [at('18:00'), at('19:00'), at('20:00')],
  );
  const e = (await call(`/lighting/energy?venueId=2&from=${date}&to=${date}`, { token: tokens.admin })).data;
  same('Điện thực tế: (1 giờ × 100% + 1 giờ × 50%) × 1,6 kW = 2,4 kWh', e.actualKwh, 2.4);
  same('Cách cũ: 2 giờ × 1,6 kW = 3,2 kWh', e.baselineKwh, 3.2);
  same('Tiết kiệm 0,8 kWh', e.savedKwh, 0.8);
  same('Tiết kiệm 25%', e.savedPercent, 25);
  same('Đèn sáng 2 giờ', e.litHours, 2);

  // Hôm kia: dẫn đường 25% lúc 17:30-18:00 (200 Wh), khách chơi 18:00-18:05 ở mức 93%. Trước đây ra tiết kiệm -143%.
  const early = day(-2);
  const then = (hhmm) => Date.parse(`${early}T${hhmm}:00+07:00`) / 1000;
  const energyOf = async (d) => (await call(`/lighting/energy?venueId=2&from=${d}&to=${d}`, { token: tokens.admin })).data;
  await db.query(
    `INSERT INTO lighting_logs (court_id, venue_id, state, lux, activity, level, warning, mode, created_at) VALUES
     (5, 2, 'PREPARING', 0, 0, 25, FALSE, 'AUTO', FROM_UNIXTIME(?)), (5, 2, 'ACTIVE', 0, 8, 93, FALSE, 'AUTO', FROM_UNIXTIME(?)), (5, 2, 'IDLE', 0, 0, 0, FALSE, 'AUTO', FROM_UNIXTIME(?))`,
    [then('17:30'), then('18:00'), then('18:05')],
  );
  const s = await energyOf(early);
  same('Vừa vào chơi 5 phút: tiết kiệm 7%, không ra số âm vì đèn dẫn đường', s.savedPercent, 7);
  check('Điện trong giờ chơi 124 Wh so với bật 100% là 133 Wh', s.playKwh === 0.124 && s.baselineKwh === 0.133 && s.savedKwh === 0.009, JSON.stringify(s));
  check('Đèn dẫn đường 200 Wh báo riêng và vẫn nằm trong tổng đã dùng', s.outsideKwh === 0.2 && s.actualKwh === 0.324, JSON.stringify(s));
  const empty = await energyOf(day(-3));
  check('Ngày không có giờ chơi: chưa có tỷ lệ, không báo 0%', empty.savedPercent === null && empty.baselineKwh === 0, JSON.stringify(empty));
  const own = (await call(`/lighting/energy?venueId=2&from=${date}&to=${date}`, { token: tokens.manager })).data;
  same('Quản lý luôn chỉ xem điện cơ sở của mình, bỏ qua venueId khác', own.venueId, 1);
}

(async () => {
  if (!DEVICE_KEY) throw new Error('Cần đặt IOT_DEVICE_KEY giống server');
  const db = await mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME });
  testEngine();
  const tokens = {
    customer: await login('customer1@gmail.com'), staff: await login('staff.q7@pickleball.vn'),
    manager: await login('manager.q7@pickleball.vn'), admin: await login('admin@pickleball.vn'),
  };
  await putOnDuty(BASE, { assignerToken: tokens.manager, userId: 3, userToken: tokens.staff });
  await testStates(db, tokens);
  await testApi(tokens);
  await testRealtimeLoop(tokens);
  await testBulb(db, tokens);
  await testScenes(db, tokens);
  await testEnergy(db, tokens);
  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await db.end();
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
