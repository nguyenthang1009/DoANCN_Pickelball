import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

// Ô nhập mã 6 số: gõ tự sang ô sau, xóa lùi về ô trước, dán cả mã một lần. Điện thoại mở bàn phím số và gợi ý mã từ thư/tin nhắn.
export default function OtpInput({ value, onChange, onComplete, disabled = false, error = false }) {
  const { t } = useTranslation();
  const refs = useRef([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? '');
  useEffect(() => { refs.current[0]?.focus(); }, []);

  function setAt(i, d) {
    const next = digits.slice();
    next[i] = d;
    const code = next.join('').slice(0, 6);
    onChange(code);
    if (code.length === 6 && !code.includes(' ') && next.every(Boolean)) onComplete?.(next.join(''));
  }
  function fill(text, from = 0) {
    const nums = text.replace(/\D/g, '').slice(0, 6 - from).split('');
    if (!nums.length) return;
    const next = digits.slice();
    nums.forEach((n, k) => { next[from + k] = n; });
    onChange(next.join(''));
    refs.current[Math.min(5, from + nums.length)]?.focus();
    if (next.every(Boolean)) onComplete?.(next.join(''));
  }

  return (
    <div className={`otp-row ${error ? 'otp-error' : ''}`} role="group" aria-label={t('Mã xác thực 6 số')}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          value={d}
          disabled={disabled}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={6}
          aria-label={t('Chữ số {{n}}', { n: i + 1 })}
          className={`otp-box ${d ? 'otp-filled' : ''}`}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, '');
            if (v.length > 1) { fill(v, i); return; }
            setAt(i, v);
            if (v && i < 5) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !d && i > 0) { refs.current[i - 1]?.focus(); setAt(i - 1, ''); e.preventDefault(); }
            if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
            if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
          }}
          onPaste={(e) => { e.preventDefault(); fill(e.clipboardData.getData('text'), i); }}
          onFocus={(e) => e.target.select()}
        />
      ))}
    </div>
  );
}
