import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { StarDisplay } from './Stars';
import i18n from '../lib/i18n';
import { courtName, venueName } from '../lib/format';

const t = (k, o) => i18n.t(k, o);

function Avatar({ name, src }) {
  if (src) return <img src={src} alt="" className="h-10 w-10 rounded-full object-cover" loading="lazy" />;
  return <span className="flex h-10 w-10 items-center justify-center rounded-full bg-teal-700 font-semibold text-white" aria-hidden="true">{name.slice(0, 1)}</span>;
}

function ReviewCard({ r }) {
  return (
    <figure className="review-card flex w-[300px] shrink-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:w-[340px]">
      <StarDisplay value={r.rating} />
      <blockquote className="line-clamp-4 text-slate-700">“{r.comment}”</blockquote>
      <figcaption className="mt-auto flex items-center gap-3">
        <Avatar name={r.author} src={r.authorAvatar} />
        <span className="min-w-0">
          <span className="block font-semibold">{r.author}</span>
          <span className="block truncate text-xs text-slate-600">{courtName(r.courtName)?.replace(/\s*\(.*\)/, '')} · {venueName(r.venueName)}</span>
        </span>
      </figcaption>
      {r.reply && <p className="rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900"><b>{t('Cơ sở trả lời:')}</b> {r.reply}</p>}
    </figure>
  );
}

// Dải đánh giá tích cực chạy ngang liên tục; rê chuột hoặc chạm để dừng. Người dùng tắt hiệu ứng động thì hiện dạng cuộn tay
export default function ReviewSlider() {
  const [data, setData] = useState(null);
  useEffect(() => { api('/reviews/highlights').then(setData).catch(() => setData({ reviews: [] })); }, []);
  if (!data || data.reviews.length === 0) return null;
  const loop = data.reviews.length >= 3 ? [...data.reviews, ...data.reviews] : data.reviews;
  return (
    <div className="flex flex-col gap-6">
      {data.average !== null && (
        <p className="flex flex-wrap items-center gap-2 text-slate-700">
          <StarDisplay value={data.average} size={20} />
          <b className="text-xl">{data.average.toLocaleString(i18n.language === 'en' ? 'en-US' : 'vi-VN')}/5</b>
          <span className="text-slate-600">{t('từ {{n}} đánh giá của khách đã chơi', { n: data.total })}</span>
        </p>
      )}
      <div className={`review-track-wrap ${loop.length > data.reviews.length ? 'is-looping' : ''}`}>
        <div className="review-track flex gap-4 py-2" style={{ '--review-duration': `${data.reviews.length * 7}s` }}>
          {loop.map((r, i) => (
            // Bản sao để dải chạy liền mạch: ẩn với trình đọc màn hình để không đọc lặp
            <div key={`${r.id}-${i}`} aria-hidden={i >= data.reviews.length || undefined} className="flex"><ReviewCard r={r} /></div>
          ))}
        </div>
      </div>
    </div>
  );
}
