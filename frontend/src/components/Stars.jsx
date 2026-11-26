import { useState } from 'react';
import i18n, { msg } from '../lib/i18n';

const STAR = 'M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z';
const LABELS = ['', msg('Rất tệ'), msg('Chưa tốt'), msg('Bình thường'), msg('Tốt'), msg('Tuyệt vời')];
const t = (k, o) => i18n.t(k, o);

// Hiển thị số sao (có nửa sao khi điểm trung bình lẻ)
export function StarDisplay({ value, size = 16, className = '' }) {
  const v = Number(value) || 0;
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} role="img" aria-label={t('{{n}} trên 5 sao', { n: v.toLocaleString(i18n.language === 'en' ? 'en-US' : 'vi-VN') })}>
      {[1, 2, 3, 4, 5].map((i) => {
        const fill = Math.max(0, Math.min(1, v - i + 1));
        return (
          <svg key={i} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
            <defs><linearGradient id={`s${i}-${fill}`}><stop offset={`${fill * 100}%`} stopColor="#f59e0b" /><stop offset={`${fill * 100}%`} stopColor="#cbd5e1" /></linearGradient></defs>
            <path d={STAR} fill={`url(#s${i}-${fill})`} />
          </svg>
        );
      })}
    </span>
  );
}

// Chọn số sao: bấm hoặc dùng phím mũi tên; rê chuột để xem trước
export function StarInput({ value, onChange, label, size = 32, optional = false }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value || 0;
  return (
    <div className="flex flex-col gap-1">
      {label && <span className="text-sm font-medium text-slate-700">{label}{optional && <span className="font-normal text-slate-500"> ({t('không bắt buộc')})</span>}</span>}
      <div className="flex items-center gap-2">
        <div role="radiogroup" aria-label={label || t('Số sao')} className="flex" onMouseLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map((i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={value === i}
              aria-label={t('{{n}} sao, {{label}}', { n: i, label: t(LABELS[i]) })}
              onMouseEnter={() => setHover(i)}
              onClick={() => onChange(optional && value === i ? null : i)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); onChange(Math.min(5, (value || 0) + 1)); }
                if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); onChange(Math.max(1, (value || 1) - 1)); }
              }}
              className="star-btn rounded p-0.5"
            >
              <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
                <path d={STAR} fill={i <= shown ? '#f59e0b' : '#e2e8f0'} stroke={i <= shown ? '#d97706' : '#cbd5e1'} strokeWidth="0.8" />
              </svg>
            </button>
          ))}
        </div>
        <span className="min-w-20 text-sm text-slate-600">{shown ? t(LABELS[shown]) : ''}</span>
      </div>
    </div>
  );
}
