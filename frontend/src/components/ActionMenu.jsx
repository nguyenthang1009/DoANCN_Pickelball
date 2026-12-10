import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Menu thao tác của một dòng trong bảng: gom các nút phụ để cột thao tác không bị ép.
// Menu đặt cố định theo vị trí nút nên không bị khung cuộn của bảng cắt mất. Đóng khi bấm ra ngoài hoặc nhấn Esc.
export default function ActionMenu({ label = 'Thao tác', children }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const button = useRef(null);
  const menu = useRef(null);

  // Đặt menu ngay dưới nút; gần đáy màn hình thì mở lên trên
  const place = () => {
    if (!button.current) return;
    const r = button.current.getBoundingClientRect();
    const height = menu.current?.offsetHeight ?? 0;
    const top = r.bottom + 6 + height > window.innerHeight ? r.top - 6 - height : r.bottom + 6;
    setPos({ top, right: Math.max(8, window.innerWidth - r.right) });
  };
  useLayoutEffect(() => { if (open) place(); }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!button.current?.contains(e.target) && !menu.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    // Cuộn trang hay cuộn bảng thì menu đi theo nút
    const follow = () => place();
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg px-3 py-1 text-sm font-semibold text-slate-700 transition hover:bg-teal-50 hover:text-teal-800"
      >
        {label}
        <svg viewBox="0 0 20 20" className={`h-4 w-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true"><path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {/* Gắn thẳng vào body: không bị khung cuộn của bảng cắt, không lệch vì khung trang đang có hiệu ứng transform */}
      {open && createPortal(
        <div
          ref={menu}
          role="menu"
          className="menu-pop fixed z-50 flex min-w-48 flex-col rounded-xl border border-slate-200 bg-white p-1 text-left shadow-xl"
          style={pos ? { top: pos.top, right: pos.right } : { visibility: 'hidden' }}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}

// Một mục trong menu: nút hoặc liên kết (as={Link})
export function MenuItem({ as: Tag = 'button', danger = false, className = '', ...props }) {
  return <Tag role="menuitem" type={Tag === 'button' ? 'button' : undefined} className={`rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${danger ? 'text-red-700 hover:bg-red-50 hover:text-red-800' : 'text-slate-700 hover:bg-teal-50 hover:text-teal-800'} ${className}`} {...props} />;
}
