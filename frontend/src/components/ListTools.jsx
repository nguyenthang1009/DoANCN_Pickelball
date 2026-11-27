import { useTranslation } from 'react-i18next';

// Ô tìm kiếm có biểu tượng kính lúp và nút xóa nhanh
export function SearchBox({ value, onChange, placeholder, className = '', label }) {
  const { t } = useTranslation();
  return (
    <label className={`search-box ${className}`}>
      <span className="sr-only">{label ?? placeholder}</span>
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" strokeLinecap="round" /></svg>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} maxLength={100} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-slate-400" />
      {value && <button type="button" onClick={() => onChange('')} className="search-clear" aria-label={t('Xóa tìm kiếm')}>×</button>}
    </label>
  );
}

// Nút lọc dạng viên thuốc, chọn một trong nhiều; nền xanh trượt theo nút đang chọn
export function FilterChips({ options, value, onChange, label }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`filter-chip ${value === v ? 'filter-chip-on' : ''}`}>{text}</button>
      ))}
    </div>
  );
}

// Dãy số trang: luôn có trang đầu, trang cuối, hai trang quanh trang đang xem; chỗ bị lược hiện "…"
function pageList(page, pages) {
  const set = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((p, i) => { if (i && p - sorted[i - 1] > 1) out.push(`gap-${p}`); out.push(p); });
  return out;
}

// Thanh chuyển trang: "Hiển thị 11–20 trên 57" + Trang trước / số trang / Trang sau
export function Pager({ data, page, onChange, loading = false }) {
  const { t } = useTranslation();
  if (!data || !data.total) return null;
  const { total, pageSize } = data;
  const pages = data.pages ?? Math.max(1, Math.ceil(total / pageSize));
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const go = (p) => { onChange(p); };
  return (
    <nav className="pager" aria-label={t('Chuyển trang')}>
      <p className="text-sm text-slate-600" aria-live="polite">
        {t('Hiển thị {{first}}–{{last}} trên {{total}}', { first, last, total })}
        {loading && <span className="pager-loading" aria-hidden="true" />}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" className="pager-btn" onClick={() => go(page - 1)} disabled={page <= 1} aria-label={t('Trang trước')}>‹ <span className="hidden sm:inline">{t('Trước')}</span></button>
          {pageList(page, pages).map((p) => (typeof p === 'string'
            ? <span key={p} className="px-1 text-slate-400" aria-hidden="true">…</span>
            : <button key={p} type="button" className={`pager-btn ${p === page ? 'pager-on' : ''}`} onClick={() => go(p)} aria-current={p === page ? 'page' : undefined} aria-label={t('Trang {{n}}', { n: p })}>{p}</button>))}
          <button type="button" className="pager-btn" onClick={() => go(page + 1)} disabled={page >= pages} aria-label={t('Trang sau')}><span className="hidden sm:inline">{t('Sau')}</span> ›</button>
        </div>
      )}
    </nav>
  );
}

// Không có kết quả: nói rõ là do bộ lọc, có nút xóa bộ lọc
export function EmptyResult({ filtered, onReset, children }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center text-slate-600">
      <svg viewBox="0 0 24 24" className="h-8 w-8 text-slate-300" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" strokeLinecap="round" /></svg>
      <p>{filtered ? t('Không tìm thấy kết quả phù hợp.') : children}</p>
      {filtered && <button type="button" onClick={onReset} className="text-sm font-semibold text-teal-700 hover:underline">{t('Xóa bộ lọc')}</button>}
    </div>
  );
}
