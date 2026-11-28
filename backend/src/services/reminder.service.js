const pool = require('../config/db');
const withTransaction = require('../utils/transaction');
const { nowInVietnam } = require('../utils/time');
const configService = require('./config.service');
const mailService = require('./mail.service');

// Mốc giờ Việt Nam dạng 'YYYY-MM-DD HH:MM:SS', cộng thêm số giờ
const vnStamp = (hours = 0) => new Date(Date.now() + (7 + hours) * 3600e3).toISOString().slice(0, 19).replace('T', ' ');

// Job nền: xếp thư nhắc lịch cho đơn đã thanh toán, sắp tới giờ chơi trong REMINDER_HOURS_BEFORE giờ.
// - Mỗi đơn nhắc đúng một lần: đánh dấu reminded_at và xếp thư trong cùng transaction, điều kiện reminded_at IS NULL
//   nên hai lượt job chạy chồng nhau cũng không gửi hai thư.
// - Bỏ qua đơn vừa đặt trong một giờ qua (khách vừa nhận vé), khách tắt nhắc lịch, khách vãng lai không có tài khoản.
// - Thư đọc lại đơn lúc gửi: khách hủy hay đã nhận sân trước khi thư đi thì thư bị bỏ qua.
async function queueReminders() {
  const hours = await configService.getNumber('REMINDER_HOURS_BEFORE', 2);
  if (!(hours > 0)) return 0;
  const today = nowInVietnam().date;
  const tomorrow = vnStamp(24).slice(0, 10);
  const [rows] = await pool.query(
    `SELECT b.id
       FROM bookings b
       JOIN users u ON u.id = b.customer_id
       JOIN (SELECT booking_id, MIN(start_time) AS start_time FROM booking_slots
              WHERE slot_status = 'CONFIRMED' AND booking_date IN (?, ?) GROUP BY booking_id) s ON s.booking_id = b.id
      WHERE b.payment_status = 'PAID' AND b.checkin_status = 'PENDING' AND b.reminded_at IS NULL
        AND u.booking_reminder = TRUE AND u.is_active = TRUE
        AND TIMESTAMP(b.booking_date, s.start_time) > ? AND TIMESTAMP(b.booking_date, s.start_time) <= ?
        AND b.created_at <= NOW() - INTERVAL 1 HOUR
      ORDER BY b.booking_date, s.start_time
      LIMIT 50`,
    [today, tomorrow, vnStamp(0), vnStamp(hours)],
  );
  let queued = 0;
  for (const { id } of rows) {
    await withTransaction(async (conn) => {
      const [res] = await conn.query('UPDATE bookings SET reminded_at = NOW() WHERE id = ? AND reminded_at IS NULL', [id]);
      if (!res.affectedRows) return;
      await mailService.enqueueForBooking(conn, id, 'REMINDER');
      queued++;
    });
  }
  if (queued) mailService.flushSoon();
  return queued;
}

module.exports = { queueReminders };
