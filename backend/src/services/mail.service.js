const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const pool = require('../config/db');
const { mail, appUrl, isProduction, db } = require('../config/env');
const { nowInVietnam } = require('../utils/time');

// Thư gửi khách. Thư theo đơn được xếp hàng trong CSDL cùng transaction với nghiệp vụ: nghiệp vụ lỗi thì không có thư,
// gửi lỗi thì tự thử lại, không làm chậm thao tác của khách. Thư chứa đường dẫn đặt lại mật khẩu thì gửi ngay, không lưu CSDL.
// Chưa cấu hình SMTP: ghi thư ra thư mục outbox để xem khi phát triển.
const OUTBOX_DIR = path.join(__dirname, '..', '..', 'outbox');
const RETRY_MINUTES = [1, 5, 15, 60, 240];
const MAX_PER_DAY = 30; // thư theo đơn cho một địa chỉ

// CSDL thử nghiệm, trình diễn (tên kết thúc bằng _e2e, _demo, _test) chứa email mẫu như customer1@gmail.com có thể là hộp thư
// của người lạ: dù đã cấu hình SMTP cũng chỉ ghi thư ra thư mục outbox, không gửi ra ngoài.
// Ngoại lệ: máy chủ thư nằm ngay trên máy này (máy chủ giả của bài thử, hộp thư thử như MailHog) không gửi ra Internet được.
const sandboxDb = /_(e2e|demo|test)$/i.test(db.database);
const localSmtp = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/i.test(mail.host);
const transport = mail.host && (!sandboxDb || localSmtp)
  ? nodemailer.createTransport({ host: mail.host, port: mail.port, secure: mail.port === 465, requireTLS: mail.requireTls, auth: mail.user ? { user: mail.user, pass: mail.password } : undefined, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 })
  : null;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const vnd = (n, lang = 'vi') => (lang === 'en' ? `${Number(n || 0).toLocaleString('en-US')}₫` : `${Number(n || 0).toLocaleString('vi-VN')}đ`);
const dmy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const METHOD = { vi: { TRANSFER: 'chuyển khoản', CASH: 'tiền mặt tại cơ sở' }, en: { TRANSFER: 'bank transfer', CASH: 'cash at the venue' } };
// Thư gửi khách theo ngôn ngữ khách chọn (users.locale). Tên sân, tên cơ sở, địa chỉ giữ nguyên như Admin đặt.
const FOOTER = {
  vi: 'Thư tự động, vui lòng không trả lời. Bạn nhận thư này vì có tài khoản tại Pickleball Booking.',
  en: 'This is an automated email, please do not reply. You are receiving it because you have an account at Pickleball Booking.',
};
const courtEn = (name) => String(name ?? '').replace(/^Sân\b/, 'Court').replace(/\(Trong nhà\)/, '(Indoor)').replace(/\(Ngoài trời\)/, '(Outdoor)');
const venueEn = (name) => String(name ?? '').replace(/^Cụm sân Pickleball\b/, 'Pickleball Courts').replace(/\bQuận (\d+)/, 'District $1');
// Lý do hủy hệ thống tự ghi; lý do nhân sự tự gõ thì giữ nguyên
const REASON_EN = { 'Khách tự hủy': 'Cancelled by you', 'Quản lý hủy': 'Cancelled by the venue' };

// Mở Google Maps tới địa chỉ cơ sở, không cần khóa API
const mapsUrl = (b) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([b.venueName, b.venueAddress].filter(Boolean).join(', '))}`;

const buttonHtml = (b, primary) => `<a href="${esc(b.href)}" style="background:${primary ? '#0f766e' : '#fff'};color:${primary ? '#fff' : '#0f766e'};border:1px solid #0f766e;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block;margin:4px">${esc(b.label)}</a>`;

function layout({ heading, lead, rows = [], button, buttons, note, image, lang = 'vi' }) {
  const all = buttons ?? (button ? [button] : []);
  const table = rows.length ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin:16px 0">${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>` : '';
  return `<!doctype html><html lang="${lang === 'en' ? 'en' : 'vi'}"><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" style="max-width:520px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0f766e;color:#fff;padding:18px 24px;font-size:18px;font-weight:700">Pickleball Booking</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.6"><h1 style="margin:0 0 8px;font-size:20px">${esc(heading)}</h1><p style="margin:0">${esc(lead)}</p>${table}
${image ? `<p style="text-align:center;margin:16px 0"><img src="cid:qr" alt="${lang === 'en' ? 'Check-in QR code' : 'Mã QR nhận sân'}" width="200" height="200"></p>` : ''}
${all.length ? `<p style="text-align:center;margin:20px 0">${all.map((x, i) => buttonHtml(x, i === 0)).join(' ')}</p>` : ''}
${note ? `<p style="margin:0;font-size:13px;color:#475569">${esc(note)}</p>` : ''}</td></tr>
<tr><td style="padding:16px 24px;background:#f8fafc;font-size:12px;color:#64748b">${FOOTER[lang] ?? FOOTER.vi}</td></tr>
</table></td></tr></table></body></html>`;
}

const plain = ({ heading, lead, rows = [], button, buttons, note }) => [heading, '', lead, ...rows.map(([k, v]) => `${k}: ${v}`), ...(buttons ?? (button ? [button] : [])).flatMap((x, i) => [...(i ? [] : ['']), `${x.label}: ${x.href}`]), ...(note ? ['', note] : [])].join('\n');

// Thư theo đơn: đọc lại đơn lúc gửi nên luôn đúng trạng thái mới nhất; đơn đổi trạng thái thì thư cũ không còn đúng sẽ bỏ qua.
// Ngôn ngữ đọc lúc gửi: khách đổi ngôn ngữ trước khi thư đi thì thư theo ngôn ngữ mới.
async function bookingMail(template, bookingId) {
  const bookings = require('./booking.service');
  const refunds = require('./refund.service');
  const [[row]] = await pool.query('SELECT b.booking_code, u.locale FROM bookings b LEFT JOIN users u ON u.id = b.customer_id WHERE b.id = ?', [bookingId]);
  if (!row) return null;
  const [b] = await refunds.attach([await bookings.findByCode(row.booking_code)]);
  return row.locale === 'en' ? bookingMailEn(template, b) : bookingMailVi(template, b);
}

// Thư nhắc chỉ còn đúng khi đơn đã trả tiền, chưa nhận sân và chưa tới giờ chơi
function stillAhead(b) {
  const now = nowInVietnam();
  return b.paymentStatus === 'PAID' && b.checkinStatus === 'PENDING' && `${b.bookingDate} ${b.startTime}` > `${now.date} ${now.time}`;
}

async function ticketQr(b) {
  return [{ filename: `ve-${b.bookingCode}.png`, content: await QRCode.toBuffer(b.qrPayload, { width: 400, margin: 2 }), cid: 'qr' }];
}

async function bookingMailVi(template, b) {
  const money = (n) => vnd(n);
  const when = [['Cơ sở', b.venueName], ['Sân', b.courtName], ['Ngày', dmy(b.bookingDate)], ['Giờ', `${b.startTime} đến ${b.endTime}`], ['Mã đơn', b.bookingCode]];
  const myBookings = { href: `${appUrl}/lich-dat`, label: 'Xem lịch đặt của tôi' };
  const method = METHOD.vi;
  if (template === 'TICKET') {
    if (b.paymentStatus !== 'PAID' || b.checkinStatus !== 'PENDING') return null;
    return {
      subject: `Vé đặt sân ${b.bookingCode}: ${dmy(b.bookingDate)} lúc ${b.startTime}`,
      body: { heading: 'Đặt sân thành công', lead: `Chào ${b.customerName}, cơ sở đã nhận ${money(b.totalAmount)}. Đưa mã QR dưới đây cho lễ tân khi đến sân.`, rows: [...when, ['Số người chơi', b.playerCount], ['Đã thanh toán', money(b.totalAmount)]], image: true, button: { href: `${appUrl}/ve/${b.bookingCode}`, label: 'Mở vé' }, note: 'Không gửi mã QR này cho người lạ: ai có mã cũng nhận được sân của bạn. Hủy càng sớm được hoàn càng nhiều, xem ở Lịch đặt của tôi.' },
      attachments: await ticketQr(b),
    };
  }
  if (template === 'REMINDER') {
    if (!stillAhead(b)) return null;
    return {
      subject: `Nhắc lịch: ${b.courtName} lúc ${b.startTime} ${b.bookingDate === nowInVietnam().date ? 'hôm nay' : `ngày ${dmy(b.bookingDate)}`}`,
      body: { heading: 'Sắp tới giờ chơi của bạn', lead: `Chào ${b.customerName}, bạn có lịch chơi lúc ${b.startTime}. Đưa mã QR dưới đây cho lễ tân khi đến sân.`, rows: [...when, ['Địa chỉ', b.venueAddress ?? ''], ['Số người chơi', b.playerCount]], image: true, buttons: [{ href: `${appUrl}/ve/${b.bookingCode}`, label: 'Mở vé' }, { href: mapsUrl(b), label: 'Chỉ đường' }], note: 'Không muốn nhận thư nhắc lịch nữa? Tắt ở mục Tài khoản của tôi.' },
      attachments: await ticketQr(b),
    };
  }
  if (template === 'CANCELLED') {
    const refund = b.paymentStatus === 'REFUND_PENDING';
    return {
      subject: `Đã hủy đơn ${b.bookingCode}`,
      body: { heading: 'Đơn đặt sân đã hủy', lead: refund ? `Chào ${b.customerName}, bạn được hoàn ${money(b.refundAmount)}.${b.refund?.ready ? ` Cơ sở sẽ trả bằng ${method[b.refund.method]}.` : ' Hãy chọn cách nhận tiền để cơ sở hoàn cho bạn.'}` : `Chào ${b.customerName}, đơn đã hủy và không có tiền hoàn theo chính sách hủy.`, rows: [...when, ['Lý do', b.cancelReason ?? 'Không ghi'], ['Đã thanh toán', money(b.totalAmount)], ['Được hoàn', money(b.refundAmount ?? 0)], ...(b.retainedAmount ? [['Phí hủy', money(b.retainedAmount)]] : [])], button: refund && !b.refund?.ready ? { ...myBookings, label: 'Chọn cách nhận tiền' } : myBookings },
    };
  }
  if (template === 'REFUND_FIX') {
    if (!b.refund?.fixReason) return null;
    return { subject: `Cần bạn gửi lại thông tin nhận tiền, đơn ${b.bookingCode}`, body: { heading: 'Nhờ bạn gửi lại thông tin nhận tiền', lead: `Chào ${b.customerName}, cơ sở chưa hoàn được ${money(b.refundAmount)} cho bạn.`, rows: [['Cơ sở nhắn', b.refund.fixReason], ['Mã đơn', b.bookingCode]], button: { ...myBookings, label: 'Gửi lại thông tin' } } };
  }
  if (template === 'REFUNDED') {
    if (b.paymentStatus !== 'REFUNDED') return null;
    return { subject: `Đã hoàn ${money(b.refundAmount)} cho đơn ${b.bookingCode}`, body: { heading: 'Cơ sở đã hoàn tiền', lead: `Chào ${b.customerName}, cơ sở ghi nhận đã trả bạn ${money(b.refundAmount)}${b.refund?.paidMethod ? ` bằng ${method[b.refund.paidMethod]}` : ''}.`, rows: [['Mã đơn', b.bookingCode], ['Số tiền', money(b.refundAmount)], ['Ghi chú', b.refundNote ?? ''], ...(b.refund?.paidMethod === 'TRANSFER' ? [['Nội dung chuyển khoản', b.refund.memo]] : [])], button: myBookings, note: 'Nếu bạn chưa nhận được tiền, hãy gọi cho cơ sở và đọc mã đơn.' } };
  }
  return null;
}

// Bản tiếng Anh: cùng nội dung, cách viết của website đặt chỗ quốc tế. Lý do, ghi chú do nhân sự gõ giữ nguyên.
async function bookingMailEn(template, b) {
  const money = (n) => vnd(n, 'en');
  const when = [['Venue', venueEn(b.venueName)], ['Court', courtEn(b.courtName)], ['Date', dmy(b.bookingDate)], ['Time', `${b.startTime} to ${b.endTime}`], ['Booking code', b.bookingCode]];
  const myBookings = { href: `${appUrl}/lich-dat`, label: 'View my bookings' };
  const method = METHOD.en;
  const lang = 'en';
  if (template === 'TICKET') {
    if (b.paymentStatus !== 'PAID' || b.checkinStatus !== 'PENDING') return null;
    return {
      subject: `Your court booking ${b.bookingCode}: ${dmy(b.bookingDate)} at ${b.startTime}`,
      body: { lang, heading: 'Your court is booked', lead: `Hi ${b.customerName}, we have received ${money(b.totalAmount)}. Show the QR code below at the front desk when you arrive.`, rows: [...when, ['Players', b.playerCount], ['Paid', money(b.totalAmount)]], image: true, button: { href: `${appUrl}/ve/${b.bookingCode}`, label: 'Open ticket' }, note: 'Do not share this QR code: anyone with it can check in to your court. The earlier you cancel, the more you get back. See My bookings for details.' },
      attachments: await ticketQr(b),
    };
  }
  if (template === 'REMINDER') {
    if (!stillAhead(b)) return null;
    return {
      subject: `Reminder: ${courtEn(b.courtName)} at ${b.startTime} ${b.bookingDate === nowInVietnam().date ? 'today' : `on ${dmy(b.bookingDate)}`}`,
      body: { lang, heading: 'Your game is coming up', lead: `Hi ${b.customerName}, you are booked to play at ${b.startTime}. Show the QR code below at the front desk when you arrive.`, rows: [...when, ['Address', b.venueAddress ?? ''], ['Players', b.playerCount]], image: true, buttons: [{ href: `${appUrl}/ve/${b.bookingCode}`, label: 'Open ticket' }, { href: mapsUrl(b), label: 'Get directions' }], note: 'Do not want these reminders? Turn them off in My account.' },
      attachments: await ticketQr(b),
    };
  }
  if (template === 'CANCELLED') {
    const refund = b.paymentStatus === 'REFUND_PENDING';
    return {
      subject: `Booking ${b.bookingCode} cancelled`,
      body: { lang, heading: 'Your booking has been cancelled', lead: refund ? `Hi ${b.customerName}, you will get ${money(b.refundAmount)} back.${b.refund?.ready ? ` The venue will pay you by ${method[b.refund.method]}.` : ' Please choose how you would like to receive your refund.'}` : `Hi ${b.customerName}, your booking has been cancelled. Under the cancellation policy there is no refund.`, rows: [...when, ['Reason', REASON_EN[b.cancelReason] ?? b.cancelReason ?? 'Not given'], ['Paid', money(b.totalAmount)], ['Refund', money(b.refundAmount ?? 0)], ...(b.retainedAmount ? [['Cancellation fee', money(b.retainedAmount)]] : [])], button: refund && !b.refund?.ready ? { ...myBookings, label: 'Choose refund method' } : myBookings },
    };
  }
  if (template === 'REFUND_FIX') {
    if (!b.refund?.fixReason) return null;
    return { subject: `Please resend your refund details, booking ${b.bookingCode}`, body: { lang, heading: 'Please resend your refund details', lead: `Hi ${b.customerName}, the venue could not refund ${money(b.refundAmount)} to you yet.`, rows: [['Message from the venue', b.refund.fixReason], ['Booking code', b.bookingCode]], button: { ...myBookings, label: 'Resend details' } } };
  }
  if (template === 'REFUNDED') {
    if (b.paymentStatus !== 'REFUNDED') return null;
    return { subject: `${money(b.refundAmount)} refunded for booking ${b.bookingCode}`, body: { lang, heading: 'Your refund has been paid', lead: `Hi ${b.customerName}, the venue has paid you ${money(b.refundAmount)}${b.refund?.paidMethod ? ` by ${method[b.refund.paidMethod]}` : ''}.`, rows: [['Booking code', b.bookingCode], ['Amount', money(b.refundAmount)], ['Note', b.refundNote ?? ''], ...(b.refund?.paidMethod === 'TRANSFER' ? [['Transfer reference', b.refund.memo]] : [])], button: myBookings, note: 'If you have not received the money, please call the venue and quote your booking code.' } };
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

const hhmmNow = (lang = 'vi') => { const n = nowInVietnam(); return lang === 'en' ? `${n.time} on ${dmy(n.date)}` : `${n.time} ngày ${dmy(n.date)}`; };

const sendReset = (user, token, minutes) => deliver(user.email, user.locale === 'en' ? {
  subject: 'Reset your Pickleball Booking password',
  body: { lang: 'en', heading: 'Reset your password', lead: `Hi ${user.full_name}, tap the button below to set a new password. The link works once, for ${minutes} minutes.`, button: { href: `${appUrl}/dat-lai-mat-khau#${token}`, label: 'Set a new password' }, note: 'If you did not ask for this, you can ignore this email. Your current password still works.' },
} : {
  subject: 'Đặt lại mật khẩu Pickleball Booking',
  body: { heading: 'Đặt lại mật khẩu', lead: `Chào ${user.full_name}, bấm nút dưới để đặt mật khẩu mới. Đường dẫn dùng được một lần trong ${minutes} phút.`, button: { href: `${appUrl}/dat-lai-mat-khau#${token}`, label: 'Đặt mật khẩu mới' }, note: 'Nếu bạn không yêu cầu, hãy bỏ qua thư này. Mật khẩu cũ vẫn dùng được.' },
}, 'reset');
// Mã OTP xác thực email: gửi ngay, không lưu thư trong CSDL. Mã nằm trong thân thư, không để ở tiêu đề (tiêu đề hiện trên màn hình khóa)
function sendVerifyCode(user, code, minutes) {
  const name = user.full_name ?? user.fullName;
  const big = `${code.slice(0, 3)} ${code.slice(3)}`;
  return deliver(user.email, user.locale === 'en' ? {
    subject: 'Your Pickleball Booking verification code',
    body: { lang: 'en', heading: 'Verify your email', lead: `Hi ${name}, enter this code on the website to finish creating your account. It works for ${minutes} minutes.`, rows: [['Verification code', big]], note: 'Never share this code with anyone, including people who say they are from the venue. If you did not sign up, ignore this email.' },
  } : {
    subject: 'Mã xác thực tài khoản Pickleball Booking',
    body: { heading: 'Xác thực email của bạn', lead: `Chào ${name}, nhập mã dưới đây trên website để hoàn tất tạo tài khoản. Mã dùng được trong ${minutes} phút.`, rows: [['Mã xác thực', big]], note: 'Không đưa mã này cho bất kỳ ai, kể cả người xưng là nhân viên cơ sở. Nếu bạn không đăng ký, hãy bỏ qua thư này.' },
  }, 'verify');
}

const sendStaffReset = (user) => deliver(user.email, {
  subject: 'Yêu cầu đặt lại mật khẩu',
  body: { heading: 'Tài khoản nhân sự', lead: `Chào ${user.full_name}, tài khoản nhân sự do quản trị viên đặt lại mật khẩu. Hãy liên hệ quản trị viên để được cấp mật khẩu mới.`, note: 'Nếu bạn không yêu cầu, hãy báo quản trị viên.' },
}, 'staff-reset');
const sendPasswordChanged = (user) => deliver(user.email, user.locale === 'en' ? {
  subject: 'Your password was just changed',
  body: { lang: 'en', heading: 'Password changed', lead: `Hi ${user.full_name}, your account password was changed at ${hhmmNow('en')} (Vietnam time). All signed-in devices have been signed out.`, note: 'If this was not you, use "Forgot password" on the sign-in page right away.' },
} : {
  subject: 'Mật khẩu của bạn vừa được đổi',
  body: { heading: 'Mật khẩu đã đổi', lead: `Chào ${user.full_name}, mật khẩu tài khoản của bạn được đổi lúc ${hhmmNow()}. Các thiết bị đang đăng nhập đã bị đăng xuất.`, note: 'Nếu không phải bạn, hãy dùng "Quên mật khẩu" ở trang đăng nhập ngay.' },
}, 'password-changed');

module.exports = { enqueueForBooking, flush, flushSoon, sendReset, sendVerifyCode, sendStaffReset, sendPasswordChanged, deliverable, OUTBOX_DIR, canSendSecrets: Boolean(transport) || !isProduction, mode: transport ? 'SMTP' : 'FILE', sandbox: Boolean(mail.host && sandboxDb && !localSmtp) };
