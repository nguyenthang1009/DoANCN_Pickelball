import { useEffect } from 'react';

// Màn hẹp: mỗi dòng của bảng hiện thành một thẻ, mỗi ô có nhãn là tên cột (CSS ở index.css, mục "Bảng trên điện thoại").
// Hook này chép tên cột vào data-label của từng ô, kể cả bảng tải dữ liệu sau. Bảng muốn giữ nguyên dạng lưới thì thêm class table-keep.
function label(root) {
  for (const table of root.querySelectorAll('table:not(.table-keep)')) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) continue;
    table.classList.add('table-stack');
    for (const row of table.querySelectorAll('tbody tr')) {
      [...row.children].forEach((cell, i) => {
        const text = heads[i] ?? '';
        if (cell.dataset.label !== text) cell.dataset.label = text;
      });
    }
  }
}

export function useResponsiveTables(ref, key) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    label(root);
    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; label(root); });
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ref, key]);
}
