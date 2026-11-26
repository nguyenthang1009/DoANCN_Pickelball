import { isEnglish } from './i18n';

// Tiền VND số nguyên: 270000 -> "270.000đ" (tiếng Anh: "270,000₫")
export const vnd = (n) => (isEnglish() ? `${Number(n || 0).toLocaleString('en-US')}₫` : `${Number(n || 0).toLocaleString('vi-VN')}đ`);
// Hóa đơn điện tử luôn ghi tiền theo kiểu Việt Nam dù khách chọn tiếng Anh
export const vndVi = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;

// Giá ô gọn trên ma trận: 90000 -> "90k"
export const shortPrice = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

// Ngày theo giờ Việt Nam, dạng YYYY-MM-DD
export const todayVN = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const LONG = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

export const weekdayShort = (date) => (isEnglish() ? SHORT_EN : SHORT)[dow(date)];
export const isWeekendDate = (date) => [0, 6].includes(dow(date));
// Ngày/tháng gọn trên dải chọn ngày: "02/12" (tiếng Anh "2 Dec")
export const dayMonth = (date) => (isEnglish() ? `${Number(date.slice(8, 10))} ${MONTH_EN[Number(date.slice(5, 7)) - 1]}` : `${date.slice(8, 10)}/${date.slice(5, 7)}`);
// "Thứ Ba, 01/12/2026" (tiếng Anh "Tuesday, 1 Dec 2026")
export const fullDate = (date) => (isEnglish() ? `${LONG_EN[dow(date)]}, ${dayMonth(date)} ${date.slice(0, 4)}` : `${LONG[dow(date)]}, ${dayMonth(date)}/${date.slice(0, 4)}`);

// Mốc thời gian từ API -> "02/11/2026 18:00" theo giờ Việt Nam.
// Cột TIMESTAMP được trả về dạng ISO UTC (có Z) nên cộng 7 giờ; chuỗi không có múi giờ coi là giờ Việt Nam.
export function dateTime(value) {
  if (!value) return '';
  let s = String(value);
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(s)) s = new Date(Date.parse(s) + 7 * 3600 * 1000).toISOString();
  s = s.replace('T', ' ');
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)} ${s.slice(11, 16)}`;
}

export const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Tên sân, tên cơ sở do Admin đặt bằng tiếng Việt. Tiếng Anh: dịch phần chung, giữ nguyên tên riêng và địa chỉ.
// "Sân 01 (Trong nhà)" -> "Court 01 (Indoor)"; "Cụm sân Pickleball Quận 7" -> "Pickleball Courts District 7"
export function courtName(name) {
  if (!name || !isEnglish()) return name;
  return name.replace(/^Sân\b/, 'Court').replace(/\(Trong nhà\)/, '(Indoor)').replace(/\(Ngoài trời\)/, '(Outdoor)');
}
export function venueName(name) {
  if (!name || !isEnglish()) return name;
  return name.replace(/^Cụm sân Pickleball\b/, 'Pickleball Courts').replace(/\bQuận (\d+)/, 'District $1');
}
