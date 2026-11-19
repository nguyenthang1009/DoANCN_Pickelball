// Quầng sáng theo con trỏ cho các mục điều hướng: một trình nghe dùng chung cho cả trang,
// chỉ ghi vị trí chuột vào biến CSS --mx, --my của mục đang được rê (không render lại React)
const SELECTOR = '.nav-link, .staff-link, .staff-action, .nav-cta';

export function installGlassHover() {
  if (typeof window === 'undefined' || !window.matchMedia('(hover: hover)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let frame = 0;
  let last = null;
  document.addEventListener('pointermove', (e) => {
    last = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const el = last.target instanceof Element ? last.target.closest(SELECTOR) : null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${last.clientX - r.left}px`);
      el.style.setProperty('--my', `${last.clientY - r.top}px`);
    });
  }, { passive: true });
}
