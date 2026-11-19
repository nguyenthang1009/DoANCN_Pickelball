import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import ReviewForm from './ReviewForm';

const KEY = 'pkb:review-later';
const laterList = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch { return []; } };
const remember = (code) => { try { sessionStorage.setItem(KEY, JSON.stringify([...laterList(), code])); } catch { /* chế độ riêng tư: chỉ ẩn trong lần xem này */ } };

// Sau buổi chơi, khách thấy một thẻ nhỏ góc màn hình mời đánh giá. "Để sau" chỉ ẩn trong phiên này; "Bỏ qua" thì không nhắc lại
export default function ReviewPrompt() {
  const { user, can } = useAuth();
  const { pathname } = useLocation();
  const [item, setItem] = useState(null);
  const enabled = Boolean(user && user.role === 'CUSTOMER' && can('review.write') && user.canReview !== false);
  const hidden = pathname.startsWith('/thanh-toan') || pathname.startsWith('/tai-khoan');

  useEffect(() => {
    if (!enabled) return;
    api('/reviews/pending').then((d) => setItem(d.pending.find((p) => !laterList().includes(p.bookingCode)) ?? null)).catch(() => {});
  }, [enabled]);

  if (!enabled || !item || hidden) return null;
  const close = () => { remember(item.bookingCode); setItem(null); };
  return (
    <aside className="review-prompt fixed bottom-4 right-4 z-30 w-[min(380px,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-4 shadow-xl" aria-label="Mời đánh giá buổi chơi">
      <div className="mb-2 flex items-start justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-700">Đánh giá buổi chơi</p>
        <button type="button" onClick={close} className="text-sm text-slate-500 hover:text-slate-900" aria-label="Để sau">Để sau</button>
      </div>
      <ReviewForm key={item.bookingCode} item={item} compact onDone={() => setItem(null)} />
    </aside>
  );
}
