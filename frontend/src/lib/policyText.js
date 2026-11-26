import { isEnglish } from './i18n';
import { vnd } from './format';

// Chính sách hủy do máy chủ tính (mốc giờ, phần trăm lấy từ cài đặt) và trả về câu tiếng Việt.
// Khách chọn tiếng Anh: dựng lại câu từ mã chính sách và các con số, không dịch máy câu tiếng Việt.

// Mức hoàn của từng dòng chính sách, dùng để tô màu: đủ, một phần, không hoàn
export const policyTone = (item) => {
  const code = item.code;
  if (code) return ['GRACE', 'FULL', 'VENUE'].includes(code) ? 'full' : code === 'PARTIAL' ? 'part' : 'none';
  return item.refund.startsWith('Hoàn 100%') ? 'full' : item.refund.startsWith('Hoàn') ? 'part' : 'none';
};

// Một dòng trong bảng chính sách: { label, refund }
export function summaryLine(item) {
  if (!isEnglish() || !item.code || !item.params) return item;
  const r = item.params;
  const lines = {
    GRACE: [`Change of mind within ${r.graceMinutes} minutes of paying (at least ${r.graceMinHours} hours before play)`, 'Full refund'],
    FULL: [`Cancel ${r.fullHours} hours or more before play`, 'Full refund'],
    PARTIAL: [`Cancel ${r.partialHours} to under ${r.fullHours} hours before play`, `${r.partialPercent}% of court fee back`],
    LATE: [`Cancel less than ${r.partialHours} hours before play`, 'No court fee back, court released to others'],
    STARTED: ['Play time started, checked in or no-show', 'No cancellation, no refund'],
    VENUE: ['Venue cancels (maintenance, incident)', 'Full refund or a court move'],
  }[item.code];
  return lines ? { ...item, label: lines[0], refund: lines[1] } : item;
}

// Tiêu đề và giải thích số tiền hoàn khi hủy một đơn. q: kết quả /cancel-quote; services: tiền dịch vụ của đơn
export function quoteText(q, services = 0) {
  if (!isEnglish() || !q?.rules) return { title: q?.title ?? '', detail: q?.detail ?? '' };
  const r = q.rules;
  const hours = Math.floor(q.hoursLeft ?? 0);
  switch (q.policy) {
    case 'GRACE': return { title: `${r.graceMinutes}-minute change of mind: full refund`, detail: `Cancelling within ${r.graceMinutes} minutes of paying and at least ${r.graceMinHours} hours before play gets a full refund (up to ${r.gracePer30Days} times in 30 days).` };
    case 'FULL': return { title: `Cancel ${r.fullHours}+ hours ahead: full refund`, detail: `${hours} hours until play, so the venue can still re-book the court and you get your money back in full.` };
    case 'PARTIAL': return { title: `Cancel ${r.partialHours}–${r.fullHours} hours ahead: ${r.partialPercent}% of court fee back`, detail: `${hours} hours until play. You get ${r.partialPercent}% of the court fee back${services ? ' plus all service charges' : ''}. ${vnd(q.retainedAmount)} is kept as a cancellation fee because the court is hard to re-book this late.` };
    case 'LATE': return { title: `Cancel under ${r.partialHours} hours ahead: no court fee back`, detail: `Less than ${r.partialHours} hours until play, so the court fee is not refunded${services ? ' (unused services are still refunded)' : ''}. You can still cancel to release the court for other players.` };
    case 'VENUE': return { title: 'Venue cancellation: full refund', detail: 'Cancellations caused by the venue (maintenance, incidents) are always refunded in full.' };
    case 'STARTED': return { title: 'Play time has started', detail: 'Play time has started, so this booking cannot be cancelled or refunded.' };
    default: return { title: q.title ?? '', detail: q.detail ?? '' };
  }
}

// Nhãn ngắn cho thẻ đơn: "hủy trước 6–24 giờ"
export const quoteShort = (q, services) => quoteText(q, services).title.split(':')[0].toLowerCase();
