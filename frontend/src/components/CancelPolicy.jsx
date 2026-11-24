// Bảng chính sách hủy và hoàn tiền: hiện ở trang thanh toán (đọc trước khi trả tiền) và vé
export default function CancelPolicy({ items, compact = false }) {
  if (!items?.length) return null;
  return (
    <details className="group rounded-lg border border-slate-200 bg-white text-sm" open={!compact}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-semibold">
        Chính sách hủy và hoàn tiền
        <span className="text-teal-700 transition group-open:rotate-45" aria-hidden="true">+</span>
      </summary>
      <ul className="divide-y divide-slate-100 border-t border-slate-200">
        {items.map((r) => (
          <li key={r.label} className="flex items-start justify-between gap-3 px-3 py-2">
            <span className="text-slate-600">{r.label}</span>
            <span className={`shrink-0 text-right font-semibold ${r.refund.startsWith('Hoàn 100%') ? 'text-green-700' : r.refund.startsWith('Hoàn') ? 'text-amber-700' : 'text-red-700'}`}>{r.refund}</span>
          </li>
        ))}
      </ul>
      <p className="border-t border-slate-200 px-3 py-2 text-xs text-slate-500">Tiền dịch vụ chưa dùng luôn được hoàn đủ. Tiền hoàn làm tròn xuống tới nghìn đồng. Khi được hoàn, bạn chọn nhận chuyển khoản (gửi kèm mã QR nhận tiền) hoặc tiền mặt tại cơ sở.</p>
    </details>
  );
}
