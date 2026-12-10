import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useDebounced } from '../../lib/usePaged';
import { Pager, SearchBox } from '../../components/ListTools';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { dayMonth } from '../../lib/format';
import { useVenueScope } from '../../lib/useVenueScope';
import PageHeader from '../../components/PageHeader';
import { StarDisplay } from '../../components/Stars';
import { Alert, Badge, Button, Card, Select, Spinner } from '../../components/ui';

const STATUS = { VISIBLE: ['green', 'Đang hiển thị'], PENDING_REVIEW: ['amber', 'Tạm ẩn, chờ Admin'], HIDDEN: ['slate', 'Đã ẩn'] };
const TABS = [['', 'Tất cả'], ['PENDING_REVIEW', 'Chờ Admin xem lại'], ['VISIBLE', 'Đang hiển thị'], ['HIDDEN', 'Đã ẩn']];

function ReplyBox({ review, onSaved }) {
  const { notify } = useFeedback();
  const [text, setText] = useState(review.reply ?? '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api(`/reviews/${review.id}/reply`, { method: 'PATCH', body: { reply: text } }); notify.success(text.trim() ? 'Đã đăng trả lời' : 'Đã gỡ trả lời'); setOpen(false); onSaved(); } catch (e) { notify.error(e.message); } finally { setBusy(false); }
  }
  if (!open) return <button type="button" className="self-start text-sm font-semibold text-teal-700" onClick={() => setOpen(true)}>{review.reply ? 'Sửa trả lời' : 'Trả lời công khai'}</button>;
  return (
    <div className="flex flex-col gap-2">
      <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, 500))} rows={2} className="rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Cảm ơn bạn đã ghé sân…" aria-label="Nội dung trả lời" />
      <div className="flex gap-2"><Button className="px-3 py-1 text-sm" loading={busy} onClick={save}>Đăng</Button><Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => setOpen(false)}>Hủy</Button></div>
    </div>
  );
}

// Đánh giá của khách: Quản lý xem, trả lời, tạm ẩn chờ Admin; Admin ẩn hẳn, khôi phục, khóa quyền đánh giá của tài khoản vi phạm
export default function Reviews() {
  const scope = useVenueScope();
  const { can } = useAuth();
  const { notify, confirm } = useFeedback();
  const admin = can('review.moderate');
  const [status, setStatus] = useState(admin ? 'PENDING_REVIEW' : '');
  const [rating, setRating] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  useEffect(() => { setPage(1); }, [q]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    if (!scope.venueId && !scope.isAdmin) return;
    const query = new URLSearchParams({ page: String(page), ...(status && { status }), ...(rating && { rating }), ...(q && { q }), ...(scope.venueId && { venueId: String(scope.venueId) }) });
    api(`/reviews/manage?${query}`).then(setData).catch((e) => setError(e.message));
  }, [scope.venueId, scope.isAdmin, status, rating, page, q]);
  useEffect(() => { load(); }, [load]);

  async function hide(r) {
    const reason = await confirm({
      title: admin ? 'Ẩn đánh giá này?' : 'Tạm ẩn đánh giá?',
      message: admin ? 'Đánh giá không còn hiện công khai. Có thể khôi phục sau.' : 'Đánh giá tạm ẩn và chuyển cho Admin xem lại. Chỉ dùng khi có dấu hiệu vi phạm (lời lẽ xúc phạm, quảng cáo, thông tin sai sự thật), không dùng để ẩn góp ý chê.',
      tone: 'warning', confirmText: admin ? 'Ẩn đánh giá' : 'Tạm ẩn', cancelText: 'Quay lại',
      input: { label: 'Lý do', placeholder: 'VD: Lời lẽ xúc phạm nhân viên' },
    });
    if (!reason) return;
    try { await api(`/reviews/${r.id}/hide`, { method: 'POST', body: { reason } }); notify.success(admin ? 'Đã ẩn đánh giá' : 'Đã tạm ẩn, chờ Admin xem lại'); load(); } catch (e) { notify.error(e.message); }
  }

  async function restore(r) {
    if (!(await confirm({ title: 'Hiện lại đánh giá?', message: 'Đánh giá sẽ hiện công khai trở lại.', confirmText: 'Hiện lại' }))) return;
    try { await api(`/reviews/${r.id}/restore`, { method: 'POST' }); notify.success('Đã hiện lại đánh giá'); load(); } catch (e) { notify.error(e.message); }
  }

  async function lockUser(r) {
    const reason = await confirm({
      title: `Khóa quyền đánh giá của ${r.author}?`,
      message: 'Tài khoản vẫn đặt sân bình thường nhưng không viết được đánh giá mới. Mọi đánh giá đang hiện của tài khoản này cũng bị ẩn.',
      tone: 'danger', confirmText: 'Khóa quyền đánh giá', cancelText: 'Quay lại',
      input: { label: 'Lý do', placeholder: 'VD: Nhiều lần đăng nội dung xúc phạm' },
    });
    if (!reason) return;
    try { const d = await api(`/reviews/users/${r.customerId}/right`, { method: 'PATCH', body: { canReview: false, reason, hideAll: true } }); notify.success(`Đã khóa quyền đánh giá, ẩn ${d.hiddenReviews} đánh giá`); load(); } catch (e) { notify.error(e.message); }
  }

  async function unlockUser(r) {
    if (!(await confirm({ title: `Mở lại quyền đánh giá cho ${r.author}?`, message: 'Các đánh giá đã ẩn vẫn giữ nguyên, Admin hiện lại từng cái nếu cần.', confirmText: 'Mở quyền' }))) return;
    try { await api(`/reviews/users/${r.customerId}/right`, { method: 'PATCH', body: { canReview: true } }); notify.success('Đã mở lại quyền đánh giá'); load(); } catch (e) { notify.error(e.message); }
  }

  return (
    <div>
      <PageHeader title="Đánh giá của khách" subtitle={data ? `${data.counts.visible} đang hiển thị · ${data.counts.pending} chờ xem lại · ${data.counts.hidden} đã ẩn` : ''} scope={scope} />
      <Alert>{error}</Alert>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Lọc trạng thái">
          {TABS.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={status === v} onClick={() => { setStatus(v); setPage(1); }} className={`rounded-full px-4 py-1.5 text-sm font-semibold ${status === v ? 'bg-teal-700 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'}`}>
              {label}{v === 'PENDING_REVIEW' && data?.counts.pending ? ` · ${data.counts.pending}` : ''}
            </button>
          ))}
        </div>
        <Select label="Số sao" value={rating} onChange={(e) => { setRating(e.target.value); setPage(1); }}>
          <option value="">Tất cả</option>
          {[5, 4, 3, 2, 1].map((s) => <option key={s} value={s}>{s} sao</option>)}
        </Select>
        <SearchBox value={search} onChange={setSearch} placeholder="Tìm nội dung, tên khách, số điện thoại, mã đơn" className="w-full sm:w-96" />
      </div>
      {!data ? <Spinner /> : data.items.length === 0 ? <Card className="py-10 text-center text-slate-600">Không có đánh giá nào.</Card> : (
        <div className="flex flex-col gap-3">
          {data.items.map((r) => (
            <Card key={r.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2"><StarDisplay value={r.rating} /><b>{r.author}</b>{!r.customerCanReview && !r.customerDeleted && <Badge tone="red">Đã khóa quyền đánh giá</Badge>}</div>
                  <p className="text-xs text-slate-600">{r.courtName?.replace(/\s*\(.*\)/, '')} · {r.venueName} · chơi ngày {dayMonth(r.playedOn)} · đơn {r.bookingCode}{admin && r.customerPhone ? ` · ${r.customerPhone}` : ''}</p>
                </div>
                <Badge tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Badge>
              </div>
              {(r.courtRating || r.serviceRating) && (
                <p className="flex flex-wrap gap-4 text-xs text-slate-600">
                  {r.courtRating && <span>Sân <StarDisplay value={r.courtRating} size={12} /></span>}
                  {r.serviceRating && <span>Phục vụ <StarDisplay value={r.serviceRating} size={12} /></span>}
                </p>
              )}
              {r.comment ? <p>{r.comment}</p> : <p className="text-sm italic text-slate-500">Không có nhận xét</p>}
              {r.moderationReason && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Lý do ẩn: {r.moderationReason}{r.moderatedBy ? ` · ${r.moderatedBy}` : ''}</p>}
              {r.reply && <p className="rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-900"><b>Cơ sở trả lời{r.repliedBy ? ` (${r.repliedBy})` : ''}:</b> {r.reply}</p>}
              <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2">
                <ReplyBox key={`${r.id}-${r.reply}`} review={r} onSaved={load} />
                <span className="ml-auto flex flex-wrap gap-2">
                  {r.status === 'VISIBLE' && <Button kind="ghost" className="px-3 py-1 text-sm text-red-700" onClick={() => hide(r)}>{admin ? 'Ẩn' : 'Tạm ẩn'}</Button>}
                  {r.status === 'PENDING_REVIEW' && admin && <Button kind="secondary" className="px-3 py-1 text-sm" onClick={() => hide(r)}>Xác nhận ẩn</Button>}
                  {(r.status === 'PENDING_REVIEW' || (r.status === 'HIDDEN' && admin)) && <Button kind="secondary" className="px-3 py-1 text-sm" onClick={() => restore(r)}>Hiện lại</Button>}
                  {admin && !r.customerDeleted && (r.customerCanReview
                    ? <Button kind="ghost" className="px-3 py-1 text-sm text-red-700" onClick={() => lockUser(r)}>Khóa quyền đánh giá</Button>
                    : <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => unlockUser(r)}>Mở quyền đánh giá</Button>)}
                </span>
              </div>
            </Card>
          ))}
          <Pager data={data} page={page} onChange={(p) => { setPage(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
        </div>
      )}
    </div>
  );
}
