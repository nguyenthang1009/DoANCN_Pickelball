import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

// Nhắc trên trang Tổng quan khi có quy định mới sắp có hiệu lực mà người này chưa đọc
export default function LegalNotice() {
  const { can } = useAuth();
  const allowed = can('legal.manage') || can('payroll.manage');
  const [notice, setNotice] = useState(null);
  useEffect(() => { if (allowed) api('/legal/notice').then(setNotice).catch(() => {}); }, [allowed]);
  if (!notice?.items.length) return null;
  const item = notice.items.at(-1); // gói mới nhất
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-100 px-4 py-3 text-sm text-amber-700" role="status">
      <span>
        <b>Quy định mới từ {item.nextDate.split('-').reverse().join('/')}:</b> {item.title}.
        {notice.belowMin > 0 && ` ${notice.belowMin} người đang có lương dưới mức tối thiểu mới.`}
      </span>
      <Link to="/quan-tri/tham-so" className="font-semibold underline">Xem tác động</Link>
    </div>
  );
}
