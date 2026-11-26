import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

// Đồng hồ giữ chỗ: đếm ngược từ số giây server trả về (không phụ thuộc giờ máy khách).
// total: tổng thời gian giữ chỗ, có thì vẽ thêm thanh thời gian co dần, chuyển đỏ ở phút cuối.
export default function Countdown({ seconds, total, onEnd }) {
  const { t } = useTranslation();
  const [left, setLeft] = useState(seconds);
  useEffect(() => { setLeft(seconds); }, [seconds]);
  useEffect(() => {
    if (left <= 0) { onEnd?.(); return undefined; }
    const timer = setTimeout(() => setLeft((x) => x - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, onEnd]);
  const safe = Math.max(left, 0);
  const m = String(Math.floor(safe / 60)).padStart(2, '0');
  const s = String(safe % 60).padStart(2, '0');
  const urgent = safe <= 60;
  return (
    <div className={`countdown ${urgent ? 'countdown-urgent' : ''}`} role="timer" aria-label={t('Giữ chỗ còn {{m}} phút {{s}} giây', { m, s })}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm">{t('Giữ chỗ còn')}</span>
        <span className="text-2xl font-bold tabular-nums">{m}:{s}</span>
      </div>
      {total > 0 && (
        <div className="countdown-track" aria-hidden="true">
          <span className="countdown-bar" style={{ transform: `scaleX(${Math.min(1, safe / total)})` }} />
        </div>
      )}
    </div>
  );
}
