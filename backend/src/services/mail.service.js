const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const pool = require('../config/db');
const { mail, appUrl, isProduction } = require('../config/env');
const { nowInVietnam } = require('../utils/time');

// Thư gửi khách. Thư theo đơn được xếp hàng trong CSDL cùng transaction với nghiệp vụ: nghiệp vụ lỗi thì không có thư,
// gửi lỗi thì tự thử lại, không làm chậm thao tác của khách. Thư chứa đường dẫn đặt lại mật khẩu thì gửi ngay, không lưu CSDL.
// Chưa cấu hình SMTP: ghi thư ra thư mục outbox để xem khi phát triển.
const OUTBOX_DIR = path.join(__dirname, '..', '..', 'outbox');
const RETRY_MINUTES = [1, 5, 15, 60, 240];
const MAX_PER_DAY = 30; // thư theo đơn cho một địa chỉ

const transport = mail.host
  ? nodemailer.createTransport({ host: mail.host, port: mail.port, secure: mail.port === 465, requireTLS: mail.requireTls, auth: mail.user ? { user: mail.user, pass: mail.password } : undefined, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 })
  : null;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const dmy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const METHOD = { TRANSFER: 'chuyển khoản', CASH: 'tiền mặt tại cơ sở' };

function layout({ heading, lead, rows = [], button, note, image }) {
  const table = rows.length ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin:16px 0">${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>` : '';
  return `<!doctype html><html lang="vi"><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" style="max-width:520px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0f766e;color:#fff;padding:18px 24px;font-size:18px;font-weight:700">Pickleball Booking</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.6"><h1 style="margin:0 0 8px;font-size:20px">${esc(heading)}</h1><p style="margin:0">${esc(lead)}</p>${table}
${image ? '<p style="text-align:center;margin:16px 0"><img src="cid:qr" alt="Mã QR nhận sân" width="200" height="200"></p>' : ''}
${button ? `<p style="text-align:center;margin:20px 0"><a href="${esc(button.href)}" style="background:#0f766e;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;display:inline-block">${esc(button.label)}</a></p>` : ''}
${note ? `<p style="margin:0;font-size:13px;color:#475569">${esc(note)}</p>` : ''}</td></tr>
<tr><td style="padding:16px 24px;background:#f8fafc;font-size:12px;color:#64748b">Thư tự động, vui lòng không trả lời. Bạn nhận thư này vì có tài khoản tại Pickleball Booking.</td></tr>
</table></td></tr></table></body></html>`;
}

const plain = ({ heading, lead, rows = [], button, note }) => [heading, '', lead, ...rows.map(([k, v]) => `${k}: ${v}`), ...(button ? ['', `${button.label}: ${button.href}`] : []), ...(note ? ['', note] : [])].join('\n');

// Thư theo đơn: đọc lại đơn lúc gửi nên luôn đúng trạng thái mới nhất; đơn đổi trạng thái thì thư cũ không còn đúng sẽ bỏ qua
async function bookingMail(template, bookingId) {
  const bookings = require('./booking.service');
  const refunds = require('./refund.service');
  const [[row]] = await pool.query('SELECT booking_code FROM bookings WHERE id = ?', [bookingId]);
  if (!row) return null;
  const [b] = await refunds.attach([await bookings.findByCode(row.booking_code)]);
  const when = [['Cơ sở', b.venueName], ['Sân', b.courtName], ['Ngày', dmy(b.bookingDate)], ['Giờ', `${b.startTime} đến ${b.endTime}`], ['Mã đơn', b.bookingCode]];
  const myBookings = { href: `${appUrl}/lich-dat`, label: 'Xem lịch đặt của tôi' };
  if (template === 'TICKET') {
    if (b.paymentStatus !== 'PAID' || b.checkinStatus !== 'PENDING') return null;
    return {
      subject: `Vé đặt sân ${b.bookingCode}: ${dmy(b.bookingDate)} lúc ${b.startTime}`,
      body: { heading: 'Đặt sân thành công', lead: `Chào ${b.customerName}, cơ sở đã nhận ${vnd(b.totalAmount)}. Đưa mã QR dưới đây cho lễ tân khi đến sân.`, rows: [...when, ['Số người chơi', b.playerCount], ['Đã thanh toán', vnd(b.totalAmount)]], image: true, button: { href: `${appUrl}/ve/${b.bookingCode}`, label: 'Mở vé' }, note: 'Không gửi mã QR này cho người lạ: ai có mã cũng nhận được sân của bạn. Hủy càng sớm được hoàn càng nhiều, xem ở Lịch đặt của tôi.' },
      attachments: [{ filename: `ve-${b.bookingCode}.png`, content: await QRCode.toBuffer(b.qrPayload, { width: 400, margin: 2 }), cid: 'qr' }],
    };
  }
  if (template === 'CANCELLED') {
    const refund = b.paymentStatus === 'REFUND_PENDING';
    return {
      subject: `Đã hủy đơn ${b.bookingCode}`,
      body: { heading: 'Đơn đặt sân đã hủy', lead: refund ? `Chào ${b.customerName}, bạn được hoàn ${vnd(b.refundAmount)}.${b.refund?.ready ? ` Cơ sở sẽ trả bằng ${METHOD[b.refund.method]}.` : ' Hãy chọn cách nhận tiền để cơ sở hoàn cho bạn.'}` : `Chào ${b.customerName}, đơn đã hủy và không có tiền hoàn theo chính sách hủy.`, rows: [...when, ['Lý do', b.cancelReason ?? 'Không ghi'], ['Đã thanh toán', vnd(b.totalAmount)], ['Được hoàn', vnd(b.refundAmount ?? 0)], ...(b.retainedAmount ? [['Phí hủy', vnd(b.retainedAmount)]] : [])], button: refund && !b.refund?.ready ? { ...myBookings, label: 'Chọn cách nhận tiền' } : myBookings },
    };
  }
  if (template === 'REFUND_FIX') {
    if (!b.refund?.fixReason) return null;
    return { subject: `Cần bạn gửi lại thông tin nhận tiền, đơn ${b.bookingCode}`, body: { heading: 'Nhờ bạn gửi lại thông tin nhận tiền', lead: `Chào ${b.customerName}, cơ sở chưa hoàn được ${vnd(b.refundAmount)} cho bạn.`, rows: [['Cơ sở nhắn', b.refund.fixReason], ['Mã đơn', b.bookingCode]], button: { ...myBookings, label: 'Gửi lại thông tin' } } };
  }
  if (template === 'REFUNDED') {
    if (b.paymentStatus !== 'REFUNDED') return null;
    return { subject: `Đã hoàn ${vnd(b.refundAmount)} cho đơn ${b.bookingCode}`, body: { heading: 'Cơ sở đã hoàn tiền', lead: `Chào ${b.customerName}, cơ sở ghi nhận đã trả bạn ${vnd(b.refundAmount)}${b.refund?.paidMethod ? ` bằng ${METHOD[b.refund.paidMethod]}` : ''}.`, rows: [['Mã đơn', b.bookingCode], ['Số tiền', vnd(b.refundAmount)], ['Ghi chú', b.refundNote ?? ''], ...(b.refund?.paidMethod === 'TRANSFER' ? [['Nội dung chuyển khoản', b.refund.memo]] : [])], button: myBookings, note: 'Nếu bạn chưa nhận được tiền, hãy gọi cho cơ sở và đọc mã đơn.' } };
  }
  return null;
}

async function deliver(to, { subject, body, attachments = [] }, name) {
  // Địa chỉ dạng đối tượng: thư viện không tách chuỗi thành nhiều người nhận
  const message = { from: mail.from, to: { name: '', address: to }, subject, text: plain(body), html: layout(body), attachments };
  if (transport) { await transport.sendMail(message); return 'SMTP'; }
  if (isProduction) throw new Error('Chưa cấu hình SMTP');
  await fs.promises.mkdir(OUTBOX_DIR, { recursive: true });
  let html = message.html;
  for (const a of attachments) if (a.cid) html = html.replace(`cid:${a.cid}`, `data:image/png;base64,${a.content.toString('base64')}`);
  const file = path.join(OUTBOX_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}.html`);
  await fs.promises.writeFile(file, `<!-- Tới: ${esc(to)} | ${esc(subject)} -->\n${html}`);
  return 'FILE';
}

// Địa chỉ ví dụ không có hộp thư thật: không gửi ra ngoài
const deliverable = (email) => typeof email === 'string' && email.includes('@') && !/@example\.(com|org|net)$/i.test(email);

// Xếp thư theo đơn vào hàng đợi, gọi trong transaction của nghiệp vụ. Khách vãng lai không có email thì bỏ qua.
async function enqueueForBooking(conn, bookingId, template) {
  const [[u]] = await conn.query('SELECT u.email FROM bookings b JOIN users u ON u.id = b.customer_id WHERE b.id = ?', [bookingId]);
  if (!u || !deliverable(u.email)) return;
  // Email chưa xác minh: người đăng ký bằng địa chỉ của người khác không dội được thư vào hộp thư của họ
  const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM email_outbox WHERE to_email = ? AND created_at > NOW() - INTERVAL 1 DAY', [u.email]);
  if (Number(n) >= MAX_PER_DAY) return;
  await conn.query('INSERT INTO email_outbox (to_email, template, booking_id) VALUES (?, ?, ?)', [u.email, template, bookingId]);
}

let running = false;
async function flush() {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    // Tiến trình chết giữa chừng: thư kẹt ở SENDING quá 5 phút thì gửi lại
    await pool.query("UPDATE email_outbox SET status = 'PENDING' WHERE status = 'SENDING' AND updated_at < NOW() - INTERVAL 5 MINUTE");
    const [due] = await pool.query("SELECT id, to_email, template, booking_id, attempts FROM email_outbox WHERE status = 'PENDING' AND next_try_at <= NOW() ORDER BY id LIMIT 20");
    for (const m of due) {
      const [claim] = await pool.query("UPDATE email_outbox SET status = 'SENDING' WHERE id = ? AND status = 'PENDING'", [m.id]);
      if (!claim.affectedRows) continue;
      try {
        const content = await bookingMail(m.template, m.booking_id);
        if (content) await deliver(m.to_email, content, m.template.toLowerCase());
        await pool.query("UPDATE email_outbox SET status = ?, sent_at = NOW(), last_error = NULL WHERE id = ?", [content ? 'SENT' : 'SKIPPED', m.id]);
        sent++;
      } catch (err) {
        const wait = RETRY_MINUTES[m.attempts];
        await pool.query(
          `UPDATE email_outbox SET status = ?, attempts = attempts + 1, last_error = ?, next_try_at = NOW() + INTERVAL ${wait ?? 0} MINUTE WHERE id = ?`,
          [wait ? 'PENDING' : 'FAILED', String(err.message).slice(0, 255), m.id],
        );
      }
    }
  } finally { running = false; }
  return sent;
}

// Gửi ngay sau khi nghiệp vụ xong, không bắt khách chờ
const flushSoon = () => setImmediate(() => flush().catch((err) => console.error('Gửi thư lỗi:', err.message)));

const hhmmNow = () => { const n = nowInVietnam(); return `${n.time} ngày ${dmy(n.date)}`; };

const sendReset = (user, token) => deliver(user.email, {
  subject: 'Đặt lại mật khẩu Pickleball Booking',
  body: { heading: 'Đặt lại mật khẩu', lead: `Chào ${user.full_name}, bấm nút dưới để đặt mật khẩu mới. Đường dẫn dùng được một lần trong 30 phút.`, button: { href: `${appUrl}/dat-lai-mat-khau#${token}`, label: 'Đặt mật khẩu mới' }, note: 'Nếu bạn không yêu cầu, hãy bỏ qua thư này. Mật khẩu cũ vẫn dùng được.' },
}, 'reset');
const sendStaffReset = (user) => deliver(user.email, {
  subject: 'Yêu cầu đặt lại mật khẩu',
  body: { heading: 'Tài khoản nhân sự', lead: `Chào ${user.full_name}, tài khoản nhân sự do quản trị viên đặt lại mật khẩu. Hãy liên hệ quản trị viên để được cấp mật khẩu mới.`, note: 'Nếu bạn không yêu cầu, hãy báo quản trị viên.' },
}, 'staff-reset');
const sendPasswordChanged = (user) => deliver(user.email, {
  subject: 'Mật khẩu của bạn vừa được đổi',
  body: { heading: 'Mật khẩu đã đổi', lead: `Chào ${user.full_name}, mật khẩu tài khoản của bạn được đổi lúc ${hhmmNow()}. Các thiết bị đang đăng nhập đã bị đăng xuất.`, note: 'Nếu không phải bạn, hãy dùng "Quên mật khẩu" ở trang đăng nhập ngay.' },
}, 'password-changed');

module.exports = { enqueueForBooking, flush, flushSoon, sendReset, sendStaffReset, sendPasswordChanged, deliverable, OUTBOX_DIR, canSendSecrets: Boolean(transport) || !isProduction, mode: transport ? 'SMTP' : 'FILE' };
