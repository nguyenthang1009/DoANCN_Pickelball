const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { corsOrigins, jwt: jwtConfig } = require('./config/env');

let io = null;
const room = (venueId, date) => `slots:${venueId}:${date}`;
const bookingRoom = (code) => `booking:${code}`;
const lightingRoom = (venueId) => `lighting:${venueId}`;
const requestRoom = (venueId) => `requests:${venueId}`;
const userRoom = (userId) => `user:${userId}`;

const MAX_ROOMS = 20; // một màn hình không cần theo dõi nhiều hơn
const MAX_EVENTS = 60; // tin mỗi 10 giây của một kết nối
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^PKB-\d{6}-[0-9A-F]{4}$/;
const isId = (v) => Number.isInteger(v) && v > 0;

// Vé vào kênh cập nhật trực tiếp: sống 60 giây, ký bằng khóa riêng nên không dùng thay phiên đăng nhập được và ngược lại.
// Cookie phiên chỉ gửi tới /api nên kênh socket không dựa vào cookie: trang giả mở socket cũng không có vé.
const ticketSecret = `${jwtConfig.secret}:socket`;
const signTicket = (userId) => jwt.sign({ sub: userId }, ticketSecret, { expiresIn: '60s' });
async function userOf(ticket) {
  if (typeof ticket !== 'string' || ticket.length > 1000) return null;
  try {
    const { sub } = jwt.verify(ticket, ticketSecret, { algorithms: ['HS256'] });
    const user = await require('./services/user.service').findById(sub);
    return user?.isActive && !user.mustChangePassword ? user : null;
  } catch { return null; }
}

// Mỗi màn hình ma trận theo dõi đúng một cơ sở + một ngày; khi ô đổi trạng thái, server báo cho phòng đó tải lại
function init(httpServer) {
  io = new Server(httpServer, { cors: { origin: corsOrigins, credentials: true }, maxHttpBufferSize: 10000 });
  io.use(async (socket, next) => {
    socket.data.user = await userOf(socket.handshake.auth?.ticket); // khách vãng lai vẫn xem được lịch trống
    next();
  });
  io.on('connection', (socket) => {
    const { user } = socket.data;
    if (user) socket.join(userRoom(user.id));
    let events = 0;
    const reset = setInterval(() => { events = 0; }, 10000);
    socket.on('disconnect', () => clearInterval(reset));
    // Dữ liệu gửi lên là của người lạ: sai kiểu thì bỏ qua, lỗi trong lúc xử lý không được làm sập máy chủ
    const on = (event, handler) => socket.on(event, (...args) => {
      if (++events > MAX_EVENTS) { socket.disconnect(true); return; }
      Promise.resolve().then(() => handler(args[0])).catch((err) => console.error(`Socket ${event} lỗi:`, err.message));
    });
    const join = (name) => { if (socket.rooms.size < MAX_ROOMS) socket.join(name); };
    const staffOf = (venueId, permission) => isId(venueId) && user?.permissions.includes(permission) && (user.role === 'ADMIN' || user.venueId === venueId);

    on('watch', (body) => {
      for (const r of socket.rooms) if (r.startsWith('slots:')) socket.leave(r);
      if (isId(body?.venueId) && DATE.test(body?.date)) join(room(body.venueId, body.date));
    });
    // Chỉ chủ đơn và nhân sự của cơ sở nhận tin của đơn đó
    on('watch-booking', async (code) => {
      if (!user || typeof code !== 'string' || !CODE.test(code)) return;
      const bookings = require('./services/booking.service');
      try { bookings.assertCanView(await bookings.findByCode(code), user); } catch { return; }
      join(bookingRoom(code));
    });
    on('unwatch-booking', (code) => { if (typeof code === 'string') socket.leave(bookingRoom(code)); });
    // Đèn và cảnh báo có người trên sân, đơn gọi món: chỉ nhân sự có quyền của đúng cơ sở
    on('watch-lighting', (venueId) => { if (staffOf(venueId, 'lighting.view')) join(lightingRoom(venueId)); });
    on('unwatch-lighting', (venueId) => { if (isId(venueId)) socket.leave(lightingRoom(venueId)); });
    on('watch-requests', (venueId) => { if (staffOf(venueId, 'pos.sell')) join(requestRoom(venueId)); });
    on('unwatch-requests', (venueId) => { if (isId(venueId)) socket.leave(requestRoom(venueId)); });
  });
  return io;
}

function emitSlotsChanged(venueId, date, reason) {
  if (io) io.to(room(venueId, date)).emit('slots:changed', { venueId, date, reason });
}

// Báo cho trang thanh toán của đúng một đơn (đã thanh toán, hết hạn...)
function emitBookingChanged(bookingCode, status) {
  if (io) io.to(bookingRoom(bookingCode)).emit(bookingRoom(bookingCode), { bookingCode, status });
}

function emitLightingChanged(venueId) {
  if (io) io.to(lightingRoom(venueId)).emit('lighting:changed', { venueId });
}

// Có người trên sân khi không có đơn: báo cho lễ tân của cơ sở
function emitLightingAlert(venueId, alert) {
  if (io) io.to(lightingRoom(venueId)).emit('lighting:alert', { venueId, ...alert });
}

// Đơn gọi món đổi trạng thái: báo màn lễ tân của cơ sở và màn vé của đúng khách
function emitRequestsChanged(venueId, bookingCode, status) {
  if (!io) return;
  io.to(requestRoom(venueId)).emit('requests:changed', { venueId, status });
  io.to(bookingRoom(bookingCode)).emit(bookingRoom(bookingCode), { bookingCode, status: `REQUEST_${status}` });
}

// Đổi mật khẩu, khóa tài khoản, đổi vai trò: ngắt mọi kết nối cũ để quyền cũ không còn tác dụng
function disconnectUser(userId) {
  if (io) io.in(userRoom(userId)).disconnectSockets(true);
}

module.exports = { init, signTicket, disconnectUser, emitSlotsChanged, emitBookingChanged, emitLightingChanged, emitLightingAlert, emitRequestsChanged };
