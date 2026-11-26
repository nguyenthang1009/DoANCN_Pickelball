// Bảng chính sách hủy và hoàn tiền: hiện ở trang thanh toán (đọc trước khi trả tiền) và vé.
// compact: thu gọn thành một dòng, bấm mới mở ra (mở, đóng có hiệu ứng trượt).
const tone = (refund) => (refund.startsWith('Hoàn 100%') ? 'policy-pill-full' : refund.startsWith('Hoàn') ? 'policy-pill-part' : 'policy-pill-none');

export default function CancelPolicy({ items, compact = false }) {
  if (!items?.length) return null;
  return (
    <details className="smooth-details group rounded-xl border border-slate-200 bg-white text-sm" open={!compact}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 transition-colors hover:bg-slate-50">
        <span className="min-w-0">
          <span className="block font-semibold">Chính sách hủy và hoàn tiền</span>
          <span className="block text-xs text-slate-500 group-open:hidden">Bấm để xem số tiền được hoàn theo thời điểm hủy</span>
        </span>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700 transition-transform duration-300 group-open:rotate-45" aria-hidden="true">+</span>
      </summary>
      <div className="border-t border-slate-200">
        <ul className="divide-y divide-slate-100">
          {items.map((r) => (
            <li key={r.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5">
              <span className="text-slate-600">{r.label}</span>
              <span className={`policy-pill ${tone(r.refund)}`}>{r.refund}</span>
            </li>
          ))}
        </ul>
        <p className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs leading-relaxed text-slate-500">Tiền dịch vụ chưa dùng luôn được hoàn đủ. Tiền hoàn làm tròn xuống tới nghìn đồng. Khi được hoàn, bạn chọn nhận chuyển khoản (gửi kèm mã QR nhận tiền) hoặc tiền mặt tại cơ sở.</p>
      </div>
    </details>
  );
}
