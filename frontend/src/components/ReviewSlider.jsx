import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { StarDisplay } from './Stars';
import i18n from '../lib/i18n';
import { courtName, venueName } from '../lib/format';

const t = (k, o) => i18n.t(k, o);
const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const HOLD_MS = 3800; // giữ nguyên câu đã gõ xong để đọc
const FADE_MS = 450;

function Avatar({ name, src, size = 'h-11 w-11' }) {
  if (src) return <img src={src} alt="" className={`${size} rounded-full object-cover ring-2 ring-white`} loading="lazy" />;
  return <span className={`${size} flex shrink-0 items-center justify-center rounded-full bg-teal-700 font-semibold text-white ring-2 ring-white`} aria-hidden="true">{name.slice(0, 1)}</span>;
}

// Đánh giá của khách: một thẻ nổi lơ lửng, lời nhận xét hiện dần như đang gõ phím, đọc xong thẻ mờ đi và chuyển sang
// đánh giá kế tiếp. Rê chuột, chạm vào thẻ hoặc chuyển tab khác thì dừng. Bấm ảnh đại diện bên dưới để xem đánh giá đó.
// Người dùng tắt hiệu ứng động: hiện đủ câu ngay, tự chuyển chậm hơn, thẻ không trôi.
export default function ReviewSlider() {
  const [data, setData] = useState(null);
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState(0);
  const [phase, setPhase] = useState('typing'); // typing → hold → fade → (đánh giá sau)
  const [paused, setPaused] = useState(false);
  const still = useRef(prefersReducedMotion());

  useEffect(() => { api('/reviews/highlights').then(setData).catch(() => setData({ reviews: [] })); }, []);
  // Tab bị ẩn thì không chạy chữ tốn pin
  useEffect(() => {
    const onVisibility = () => setPaused(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const reviews = data?.reviews ?? [];
  // Sang một đánh giá: đặt lại cả chữ đã gõ và giai đoạn cùng lúc để không lỡ nhịp hẹn giờ cũ
  const go = (i) => { setIndex(i); setTyped(still.current ? Infinity : 0); setPhase(still.current ? 'hold' : 'typing'); };
  const review = reviews[index];
  const text = review?.comment ?? '';

  useEffect(() => {
    if (!review || paused) return undefined;
    if (still.current) {
      if (phase !== 'hold') { setTyped(text.length); setPhase('hold'); return undefined; }
      if (reviews.length < 2) return undefined;
      const timer = setTimeout(() => go((index + 1) % reviews.length), 7000);
      return () => clearTimeout(timer);
    }
    let timer;
    if (phase === 'typing') {
      // Câu dài gõ nhanh hơn để mỗi câu chỉ mất khoảng 1,5 đến 3 giây
      const step = Math.max(14, Math.min(42, 2600 / Math.max(text.length, 1)));
      timer = typed < text.length ? setTimeout(() => setTyped((n) => n + 1), step) : setTimeout(() => setPhase('hold'), 0);
    } else if (phase === 'hold') {
      if (reviews.length < 2) return undefined;
      timer = setTimeout(() => setPhase('fade'), HOLD_MS);
    } else if (phase === 'fade') {
      timer = setTimeout(() => go((index + 1) % reviews.length), FADE_MS);
    }
    return () => clearTimeout(timer);
  }, [review, text, typed, phase, paused, reviews.length, index]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data || reviews.length === 0) return null;
  const shownText = text.slice(0, typed);
  const lang = i18n.language === 'en' ? 'en-US' : 'vi-VN';
  return (
    <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div
        className="review-stage"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(document.hidden)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(document.hidden)}
        onTouchStart={() => setPaused((p) => !p)}
      >
        <span className="review-glow" aria-hidden="true" />
        <figure key={review.id} className={`review-float ${phase === 'fade' ? 'review-leave' : 'review-enter'}`} tabIndex={0}>
          <span className="review-quote-mark" aria-hidden="true">“</span>
          <StarDisplay value={review.rating} size={18} />
          {/* Trình đọc màn hình nghe cả câu một lần, không nghe từng chữ đang gõ */}
          <blockquote className="mt-3 min-h-[5.5rem] text-lg leading-relaxed text-slate-800 lg:text-xl">
            <span className="sr-only">{text}</span>
            <span aria-hidden="true">{shownText}<span className={`type-caret ${phase === 'typing' ? '' : 'type-caret-idle'}`} /></span>
          </blockquote>
          <figcaption className="mt-5 flex items-center gap-3 border-t border-slate-100 pt-4">
            <Avatar name={review.author} src={review.authorAvatar} />
            <span className="min-w-0">
              <span className="block font-semibold">{t(review.author)}</span>
              <span className="block truncate text-xs text-slate-600">{courtName(review.courtName)?.replace(/\s*\(.*\)/, '')} · {venueName(review.venueName)}</span>
            </span>
          </figcaption>
          {review.reply && phase !== 'typing' && <p className="review-reply mt-3 rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900"><b>{t('Cơ sở trả lời:')}</b> {review.reply}</p>}
        </figure>
        {paused && reviews.length > 1 && <span className="review-paused">{t('Đang tạm dừng')}</span>}
      </div>

      <div className="flex flex-col gap-5">
        {data.average !== null && (
          <div>
            <p className="flex items-baseline gap-2"><b className="text-5xl font-black italic text-teal-700">{data.average.toLocaleString(lang)}</b><span className="text-slate-500">/5</span></p>
            <StarDisplay value={data.average} size={22} />
            <p className="mt-1 text-sm text-slate-600">{t('từ {{n}} đánh giá của khách đã chơi', { n: data.total })}</p>
          </div>
        )}
        {reviews.length > 1 && (
          <div>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label={t('Chọn đánh giá')}>
              {reviews.map((r, i) => (
                <button
                  key={r.id}
                  type="button"
                  role="tab"
                  aria-selected={i === index}
                  aria-label={t('Đánh giá của {{name}}', { name: t(r.author) })}
                  onClick={() => go(i)}
                  className={`review-dot ${i === index ? 'review-dot-on' : ''}`}
                >
                  <Avatar name={r.author} src={r.authorAvatar} size="h-9 w-9" />
                  {i === index && <span className="review-dot-progress" style={{ animationDuration: `${HOLD_MS + 2600}ms`, animationPlayState: paused ? 'paused' : 'running' }} />}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">{t('Đánh giá {{n}}/{{total}} · rê chuột vào thẻ để dừng', { n: index + 1, total: reviews.length })}</p>
          </div>
        )}
      </div>
    </div>
  );
}
