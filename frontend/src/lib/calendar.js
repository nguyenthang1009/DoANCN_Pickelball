import i18n from './i18n';
import { courtName, todayVN, venueName } from './format';

// Giờ chơi lưu theo giờ Việt Nam (UTC+7): đổi sang mốc UTC để lịch điện thoại tự hiển thị đúng múi giờ của máy
function utcStamp(date, hhmm) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, h - 7, mi)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const place = (b) => [venueName(b.venueName), b.venueAddress].filter(Boolean).join(', ');
const title = (b) => `Pickleball · ${courtName(b.courtName)}`;
const details = (b) => [
  i18n.t('Mã đơn: {{code}}', { code: b.bookingCode }),
  i18n.t('Đưa mã QR trên vé cho lễ tân khi đến sân.'),
  `${window.location.origin}/ve/${b.bookingCode}`,
].join('\n');

// Mở Google Maps tới cơ sở, không cần khóa API
export const mapsUrl = (b) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place(b))}`;

// Thêm vào Google Calendar qua đường dẫn mẫu sự kiện
export function googleCalendarUrl(b) {
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: title(b),
    dates: `${utcStamp(b.bookingDate, b.startTime)}/${utcStamp(b.bookingDate, b.endTime)}`,
    location: place(b),
    details: details(b),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

// Tệp .ics cho lịch iPhone, Outlook: kèm lời nhắc 1 giờ trước giờ chơi
const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
export function downloadIcs(b) {
  const now = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pickleball Booking//VI', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${b.bookingCode}@pickleball-booking`,
    `DTSTAMP:${now}`,
    `DTSTART:${utcStamp(b.bookingDate, b.startTime)}`,
    `DTEND:${utcStamp(b.bookingDate, b.endTime)}`,
    `SUMMARY:${icsText(title(b))}`,
    `LOCATION:${icsText(place(b))}`,
    `DESCRIPTION:${icsText(details(b))}`,
    'BEGIN:VALARM', 'TRIGGER:-PT1H', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title(b))}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `pickleball-${b.bookingCode}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Đặt lại: cùng sân, cùng giờ, cùng thứ ở tuần kế tiếp còn kịp đặt (sau ngày của đơn cũ và chưa qua giờ)
export function rebookDate(b) {
  const nowVN = new Date(Date.now() + 7 * 3600e3);
  const today = todayVN();
  const nowTime = nowVN.toISOString().slice(11, 16);
  let d = new Date(`${b.bookingDate}T00:00:00Z`);
  for (let i = 0; i < 60; i++) {
    d = new Date(d.getTime() + 7 * 86400e3);
    const s = d.toISOString().slice(0, 10);
    if (s > today || (s === today && b.startTime > nowTime)) return s;
  }
  return today;
}

export const rebookLink = (b) => {
  const q = new URLSearchParams({ venue: b.venueId, date: rebookDate(b), court: b.courtId, start: b.startTime, end: b.endTime, players: b.playerCount });
  return `/dat-san?${q}`;
};
