import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

// Tải một danh sách có phân trang và bộ lọc. params: bộ lọc hiện tại (đổi bộ lọc thì tự về trang 1).
// Giữ dữ liệu cũ trong lúc tải trang mới để bảng không nhấp nháy; câu trả lời đến chậm của lần tìm cũ bị bỏ qua.
export function usePaged(path, params, { enabled = true } = {}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const key = JSON.stringify(params);
  const lastKey = useRef(key);

  // Bộ lọc đổi: về trang 1
  useEffect(() => { if (lastKey.current !== key) { lastKey.current = key; setPage(1); } }, [key]);

  const load = useCallback(() => {
    if (!enabled) return;
    const id = ++seq.current;
    const query = new URLSearchParams({ page: String(page) });
    for (const [k, v] of Object.entries(JSON.parse(key))) if (v !== '' && v !== null && v !== undefined) query.set(k, String(v));
    setLoading(true); setError('');
    api(`${path}?${query}`)
      .then((d) => { if (id === seq.current) { setData(d); if (d.pages && page > d.pages) setPage(d.pages); } })
      .catch((e) => { if (id === seq.current) setError(e.message); })
      .finally(() => { if (id === seq.current) setLoading(false); });
  }, [path, key, page, enabled]);

  useEffect(() => { load(); }, [load]);
  return { data, error, loading, page, setPage, reload: load };
}

// Giá trị gõ vào ô tìm kiếm, chậm lại một nhịp để không gọi máy chủ theo từng phím
export function useDebounced(value, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setV(value), ms); return () => clearTimeout(timer); }, [value, ms]);
  return v;
}
