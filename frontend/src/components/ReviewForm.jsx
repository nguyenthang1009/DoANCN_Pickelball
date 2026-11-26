import { useState } from 'react';
import { api } from '../lib/api';
import { useFeedback } from '../lib/feedback';
import { useTranslation } from 'react-i18next';
import { courtName, dayMonth, venueName } from '../lib/format';
import { StarInput } from './Stars';
import { Button } from './ui';

// Đánh giá một buổi chơi: sao chung bắt buộc; sao cho sân, phục vụ và nhận xét không bắt buộc. Có nút bỏ qua.
export default function ReviewForm({ item, onDone, compact = false }) {
  const { notify } = useFeedback();
  const { t } = useTranslation();
  const [rating, setRating] = useState(0);
  const [courtRating, setCourtRating] = useState(null);
  const [serviceRating, setServiceRating] = useState(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(!compact);

  async function submit() {
    setBusy(true);
    try {
      await api('/reviews', { method: 'POST', body: { bookingCode: item.bookingCode, rating, courtRating, serviceRating, comment: comment.trim() || undefined } });
      notify.success(rating >= 4 ? t('Cảm ơn bạn! Hẹn gặp lại trên sân nhé') : t('Cảm ơn góp ý của bạn, cơ sở sẽ cải thiện'));
      onDone?.('reviewed');
    } catch (e) { notify.error(e.message); } finally { setBusy(false); }
  }

  async function skip() {
    setBusy(true);
    try { await api(`/reviews/skip/${item.bookingCode}`, { method: 'POST' }); onDone?.('skipped'); } catch (e) { notify.error(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="font-semibold">{t('Buổi chơi {{court}} · {{start}}–{{end}} ngày {{date}}', { court: courtName(item.courtName)?.replace(/\s*\(.*\)/, ''), start: item.startTime, end: item.endTime, date: dayMonth(item.date) })}</p>
        <p className="text-xs text-slate-600">{venueName(item.venueName)}</p>
      </div>
      <StarInput label={t('Bạn thấy buổi chơi thế nào?')} value={rating} onChange={setRating} />
      {rating > 0 && !more && <button type="button" className="self-start text-sm font-semibold text-teal-700" onClick={() => setMore(true)}>+ {t('Thêm nhận xét')}</button>}
      {more && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <StarInput label={t('Chất lượng sân')} value={courtRating} onChange={setCourtRating} size={22} optional />
            <StarInput label={t('Phục vụ, dịch vụ')} value={serviceRating} onChange={setServiceRating} size={22} optional />
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('Nhận xét')} <span className="font-normal text-slate-500">({t('không bắt buộc')})</span></span>
            <textarea value={comment} onChange={(e) => setComment(e.target.value.slice(0, 500))} rows={3} placeholder={t('Mặt sân, ánh sáng, nhân viên, nước uống…')} className="rounded-lg border border-slate-200 px-3 py-2" />
            <span className="self-end text-xs text-slate-500">{comment.length}/500</span>
          </label>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={submit} loading={busy} disabled={!rating}>{t('Gửi đánh giá')}</Button>
        {!item.skipped && <Button kind="ghost" onClick={skip} disabled={busy}>{t('Bỏ qua')}</Button>}
      </div>
    </div>
  );
}
