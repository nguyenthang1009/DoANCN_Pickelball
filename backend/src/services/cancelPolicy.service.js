const pool = require('../config/db');
const configService = require('./config.service');

// Chính sách hủy và hoàn tiền: cân bằng quyền lợi người đặt, người chờ đặt và doanh thu của cơ sở.
//  - Lỗi từ cơ sở (bảo trì, sự cố, cơ sở chủ động hủy): hoàn 100%.
//  - Đổi ý: hủy trong N phút sau khi thanh toán và còn đủ xa giờ chơi: hoàn 100% (giới hạn số lần trong 30 ngày để không lạm dụng giữ sân).
//  - Hủy sớm (trước giờ chơi >= ngưỡng hoàn đủ): hoàn 100%, sân kịp bán lại cho người khác.
//  - Hủy muộn (giữa hai ngưỡng): hoàn một phần tiền sân, phần còn lại là phí hủy bù cho giờ sân khó bán lại.
//  - Sát giờ (dưới ngưỡng hoàn một phần): không hoàn tiền sân nhưng vẫn cho hủy để trả sân cho người khác đặt.
//  - Đã tới giờ chơi, đã nhận sân, không đến: không hủy, không hoàn.
// Dịch vụ trả kèm đơn (nước, vợt chưa dùng) luôn hoàn đủ. Tiền hoàn làm tròn xuống tới nghìn đồng.
async function rules() {
  const [fullHours, partialHours, partialPercent, graceMinutes, graceMinHours, gracePer30Days] = await Promise.all([
    configService.getNumber('ONLINE_CANCEL_DEADLINE_HOURS', 24),
    configService.getNumber('CANCEL_PARTIAL_HOURS', 6),
    configService.getNumber('CANCEL_PARTIAL_PERCENT', 50),
    configService.getNumber('CANCEL_GRACE_MINUTES', 30),
    configService.getNumber('CANCEL_GRACE_MIN_HOURS', 2),
    configService.getNumber('CANCEL_GRACE_PER_30_DAYS', 2),
  ]);
  return { fullHours, partialHours, partialPercent, graceMinutes, graceMinHours, gracePer30Days };
}

const vnTimestamp = (date, time) => Date.parse(`${date}T${time}:00+07:00`);
const money = (n) => `${Number(n).toLocaleString('vi-VN')}đ`;

// booking: đối tượng đơn (toBooking). venueFault: cơ sở chủ động hủy. Trả về số tiền hoàn, phí hủy và lý do áp dụng.
async function quote(booking, { venueFault = false, db = pool, now = Date.now() } = {}) {
  const r = await rules();
  const court = Number(booking.totalCourtAmount);
  const services = Number(booking.totalServiceAmount);
  const total = court + services;
  const hoursLeft = (vnTimestamp(booking.bookingDate, booking.startTime) - now) / 3600000;
  const build = (policy, percent, title, detail) => {
    const courtRefund = Math.floor((court * percent) / 100 / 1000) * 1000;
    const refundAmount = Math.min(total, courtRefund + services);
    return { policy, percent, refundAmount, retainedAmount: total - refundAmount, total, hoursLeft: Math.round(hoursLeft * 10) / 10, title, detail, rules: r };
  };
  if (venueFault) return build('VENUE', 100, 'Cơ sở hủy: hoàn 100%', 'Hủy do phía cơ sở (bảo trì, sự cố, cơ sở chủ động hủy) luôn được hoàn đủ.');
  if (hoursLeft <= 0) return { ...build('STARTED', 0, 'Đã tới giờ chơi', 'Đơn đã tới giờ chơi nên không hủy, không hoàn tiền.'), cancellable: false };

  // Đổi ý ngay sau khi thanh toán: tính từ lúc phát hành hóa đơn bán (thời điểm thu tiền)
  const [[paid]] = await db.query("SELECT UNIX_TIMESTAMP(created_at) AS at FROM invoices WHERE booking_id = ? AND invoice_type = 'SALE'", [booking.id]);
  const minutesSincePaid = paid ? (now / 1000 - Number(paid.at)) / 60 : Infinity;
  let graceUsed = 0;
  if (booking.customerId) {
    const [[g]] = await db.query("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND cancel_policy = 'GRACE' AND cancelled_at >= NOW() - INTERVAL 30 DAY", [booking.customerId]);
    graceUsed = Number(g.n);
  }
  if (minutesSincePaid <= r.graceMinutes && hoursLeft >= r.graceMinHours && graceUsed < r.gracePer30Days) {
    return { ...build('GRACE', 100, `Đổi ý trong ${r.graceMinutes} phút: hoàn 100%`, `Hủy trong ${r.graceMinutes} phút sau khi thanh toán và còn ít nhất ${r.graceMinHours} giờ tới giờ chơi được hoàn đủ (tối đa ${r.gracePer30Days} lần trong 30 ngày).`), cancellable: true };
  }
  if (hoursLeft >= r.fullHours) {
    return { ...build('FULL', 100, `Hủy trước ${r.fullHours} giờ: hoàn 100%`, `Còn ${Math.floor(hoursLeft)} giờ tới giờ chơi, cơ sở kịp bán lại giờ sân nên hoàn đủ.`), cancellable: true };
  }
  if (hoursLeft >= r.partialHours) {
    const q = build('PARTIAL', r.partialPercent, `Hủy trước ${r.partialHours}–${r.fullHours} giờ: hoàn ${r.partialPercent}% tiền sân`, '');
    q.detail = `Còn ${Math.floor(hoursLeft)} giờ tới giờ chơi. Hoàn ${r.partialPercent}% tiền sân${services ? ' và toàn bộ tiền dịch vụ' : ''}, giữ lại ${money(q.retainedAmount)} phí hủy vì giờ sân sát giờ khó bán lại.`;
    return { ...q, cancellable: true };
  }
  const q = build('LATE', 0, `Hủy dưới ${r.partialHours} giờ: không hoàn tiền sân`, '');
  q.detail = `Còn dưới ${r.partialHours} giờ tới giờ chơi nên không hoàn tiền sân${services ? ' (vẫn hoàn tiền dịch vụ chưa dùng)' : ''}. Bạn vẫn hủy được để trả sân cho người khác đặt.`;
  return { ...q, cancellable: true };
}

// Tóm tắt chính sách cho giao diện (trang thanh toán, câu hỏi thường gặp)
async function summary() {
  const r = await rules();
  // code, params: giao diện tiếng Anh dựng lại câu từ mã và con số, không phải dịch câu tiếng Việt
  return [
    { code: 'GRACE', label: `Đổi ý trong ${r.graceMinutes} phút sau khi thanh toán (còn ít nhất ${r.graceMinHours} giờ tới giờ chơi)`, refund: 'Hoàn 100%' },
    { code: 'FULL', label: `Hủy trước giờ chơi từ ${r.fullHours} giờ trở lên`, refund: 'Hoàn 100%' },
    { code: 'PARTIAL', label: `Hủy trước giờ chơi từ ${r.partialHours} đến dưới ${r.fullHours} giờ`, refund: `Hoàn ${r.partialPercent}% tiền sân` },
    { code: 'LATE', label: `Hủy dưới ${r.partialHours} giờ trước giờ chơi`, refund: 'Không hoàn tiền sân, vẫn trả sân cho người khác' },
    { code: 'STARTED', label: 'Đã tới giờ chơi, đã nhận sân hoặc không đến', refund: 'Không hủy, không hoàn' },
    { code: 'VENUE', label: 'Cơ sở hủy (bảo trì, sự cố)', refund: 'Hoàn 100%, ưu tiên đổi sân khác' },
  ].map((item) => ({ ...item, params: r }));
}

module.exports = { rules, quote, summary };
