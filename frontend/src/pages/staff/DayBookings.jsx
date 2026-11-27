import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { todayVN, vnd } from '../../lib/format';
import { useSlotsWatch } from '../../lib/socket';
import { useVenueScope } from '../../lib/useVenueScope';
import PageHeader from '../../components/PageHeader';
import { FilterChips, SearchBox } from '../../components/ListTools';
import { Alert, Button, Card, CheckinBadge, Input, Modal, PaymentBadge, Spinner } from '../../components/ui';

// Danh sách đơn trong ngày của cơ sở; Manager/Admin hủy được đơn (chuyển chờ hoàn tiền)
export default function DayBookings() {
  const { can } = useAuth();
  const { notify, confirm } = useFeedback();
  const scope = useVenueScope();
  const [date, setDate] = useState(todayVN());
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (scope.venueId) api(`/venues/${scope.venueId}/bookings?date=${date}`).then((d) => setList(d.bookings)).catch((e) => setError(e.message));
  }, [scope.venueId, date]);
  useEffect(() => { load(); }, [load]);
  useSlotsWatch(scope.venueId, date, load);

  // Tìm nhanh trong ngày theo tên, số điện thoại, mã đơn, sân; lọc theo tình trạng (danh sách một ngày nên lọc ngay trên máy)
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const shown = useMemo(() => {
    const key = search.trim().toLowerCase();
    return (list ?? []).filter((b) => {
      if (key && ![b.customerName, b.customerPhone, b.bookingCode, b.courtName].some((v) => String(v ?? '').toLowerCase().includes(key))) return false;
      if (state === 'paid') return b.paymentStatus === 'PAID';
      if (state === 'pending') return b.paymentStatus === 'PENDING_PAYMENT';
      if (state === 'arrived') return b.checkinStatus === 'CHECKED_IN';
      if (state === 'waiting') return b.paymentStatus === 'PAID' && b.checkinStatus === 'PENDING';
      if (state === 'cancelled') return !['PAID', 'PENDING_PAYMENT'].includes(b.paymentStatus);
      return true;
    });
  }, [list, search, state]);

  const [cancelling, setCancelling] = useState(null);

  async function cancel(b) {
    const paid = b.paymentStatus === 'PAID';
    // Đơn đã thanh toán: mở hộp chọn nguyên nhân, hiện số tiền hoàn theo từng nguyên nhân
    if (paid) {
      try { setCancelling({ booking: b, quote: await api(`/bookings/${b.bookingCode}/cancel-quote`) }); } catch (e) { notify.error(e.message); load(); }
      return;
    }
    const answer = await confirm({
      title: paid ? 'Hủy đơn đã thanh toán?' : 'Hủy giữ chỗ?',
      message: paid ? 'Đơn chuyển sang chờ hoàn tiền. Thao tác này không hoàn tác được.' : 'Ô lịch sẽ mở lại ngay.',
      details: [['Mã đơn', b.bookingCode], ['Khách', b.customerName], ['Số tiền', vnd(b.totalAmount)]],
      tone: 'danger',
      confirmText: 'Hủy đơn',
      cancelText: 'Giữ lại',
      input: paid ? { label: 'Lý do hủy', placeholder: 'VD: Khách báo bận đột xuất' } : undefined,
    });
    if (!answer) return;
    try {
      await api(`/bookings/${b.bookingCode}/cancel`, { method: 'POST', body: { reason: paid ? answer : 'Hủy giữ chỗ tại quầy' } });
      notify.success(`Đã hủy đơn ${b.bookingCode}`);
      load();
    } catch (e) { notify.error(e.message); }
  }

  const canCancel = can('booking.cancel');
  // Đơn đã thanh toán mà đã tới giờ chơi thì không hủy: khách có thể đang ở trên sân
  const started = (b) => Date.parse(`${date}T${b.startTime}:00+07:00`) <= Date.now();
  return (
    <div>
      <PageHeader title="Đơn trong ngày" subtitle={list ? `${list.length} đơn` : ''} scope={scope}>
        <Input label="Ngày" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Tìm tên khách, số điện thoại, mã đơn, sân" className="w-full sm:w-80" />
        <FilterChips options={[['', 'Tất cả'], ['waiting', 'Chờ nhận sân'], ['arrived', 'Đã nhận sân'], ['pending', 'Chờ thanh toán'], ['cancelled', 'Đã hủy, hoàn']]} value={state} onChange={setState} label="Lọc tình trạng đơn" />
      </div>
      <Alert>{error}</Alert>
      <Card className="overflow-x-auto p-0">
        {!list ? <Spinner /> : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-600"><tr>{['Mã đơn', 'Khách', 'Sân · giờ', 'Nguồn', 'Tổng', 'Thanh toán', 'Nhận sân', ''].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-600">{list.length ? 'Không có đơn nào khớp tìm kiếm.' : 'Chưa có đơn nào.'}</td></tr>}
              {shown.map((b) => (
                <tr key={b.bookingCode} className="border-t border-slate-200">
                  <td className="px-4 py-3 font-medium">{b.bookingCode}</td>
                  <td className="px-4 py-3">{b.customerName}<div className="text-xs text-slate-600">{b.customerPhone}</div></td>
                  <td className="px-4 py-3">{b.courtName?.replace(/\s*\(.*\)/, '')} · {b.startTime}–{b.endTime}</td>
                  <td className="px-4 py-3">{b.source === 'POS' ? 'Tại quầy' : 'Trên web'}</td>
                  <td className="px-4 py-3">{vnd(b.totalAmount)}</td>
                  <td className="px-4 py-3"><PaymentBadge status={b.paymentStatus} />{b.refundAmount !== null && <div className="mt-1 text-xs text-slate-600">{b.paymentStatus === 'REFUNDED' ? `Đã hoàn ${vnd(b.refundAmount)}${b.refund?.paidMethod ? (b.refund.paidMethod === 'CASH' ? ' tiền mặt' : ' chuyển khoản') : ''}${b.refund?.handler ? `, ${b.refund.handler}` : ''}` : `Phải hoàn ${vnd(b.refundAmount)}`}</div>}</td>
                  <td className="px-4 py-3">{b.paymentStatus === 'PAID' ? <CheckinBadge status={b.checkinStatus} /> : '—'}</td>
                  <td className="px-4 py-3 text-right">
                    {canCancel && (b.paymentStatus === 'PENDING_PAYMENT' || (b.paymentStatus === 'PAID' && b.checkinStatus === 'PENDING')) && (
                      b.paymentStatus === 'PAID' && started(b)
                        ? <span className="text-xs text-slate-500" title="Đơn đã tới giờ chơi nên không hủy được">Đã tới giờ chơi</span>
                        : <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => cancel(b)}>Hủy</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {cancelling && <CancelDialog {...cancelling} onClose={() => setCancelling(null)} onDone={(msg) => { setCancelling(null); notify.success(msg); load(); }} />}
    </div>
  );
}

// Nhân sự hủy đơn đã thanh toán: chọn khách yêu cầu (áp dụng chính sách hủy như khách tự hủy) hoặc lỗi từ cơ sở (hoàn 100%).
// Chọn "lỗi từ cơ sở" được ghi nhật ký; hủy hoàn đủ kiểu này nhiều lần sẽ hiện cảnh báo cho Admin
function CancelDialog({ booking, quote, onClose, onDone }) {
  const { notify } = useFeedback();
  const [type, setType] = useState('CUSTOMER');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const q = type === 'VENUE' ? quote.venue : quote.customer;
  async function submit() {
    setBusy(true);
    try {
      const { booking: b } = await api(`/bookings/${booking.bookingCode}/cancel`, { method: 'POST', body: { reason: reason.trim(), reasonType: type, acceptPolicy: true } });
      onDone(b.paymentStatus === 'REFUND_PENDING' ? `Đã hủy ${b.bookingCode}, chờ hoàn ${vnd(b.refundAmount)}` : `Đã hủy ${b.bookingCode}, không hoàn tiền sân`);
    } catch (e) { notify.error(e.message); setBusy(false); }
  }
  const option = (value, title, data) => (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${type === value ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
      <input type="radio" name="reasonType" value={value} checked={type === value} onChange={() => setType(value)} className="mt-1" />
      <span className="flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-slate-600">{data.title}</span>
      </span>
      <span className="shrink-0 text-right"><span className="block font-semibold">{vnd(data.refundAmount)}</span><span className="text-xs text-slate-500">hoàn lại</span></span>
    </label>
  );
  return (
    <Modal
      title={`Hủy đơn ${booking.bookingCode}`}
      onClose={onClose}
      footer={(<><Button kind="ghost" onClick={onClose}>Giữ lại</Button><Button kind="danger" loading={busy} disabled={reason.trim().length < 3} onClick={submit}>Hủy đơn, hoàn {vnd(q.refundAmount)}</Button></>)}
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-600">{booking.customerName} · {booking.startTime}–{booking.endTime} · đã thanh toán {vnd(booking.totalAmount)}</p>
        {option('CUSTOMER', 'Khách yêu cầu hủy', quote.customer)}
        {option('VENUE', 'Lỗi từ cơ sở (sự cố sân, mất điện…)', quote.venue)}
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{q.detail}{type === 'VENUE' ? ' Lựa chọn này được ghi nhật ký; Admin đối chiếu với sự cố thực tế.' : ''}</p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Lý do</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === 'VENUE' ? 'VD: Mất điện khu sân 3' : 'VD: Khách báo bận đột xuất'} className="h-11 rounded-lg border border-slate-200 px-3" />
        </label>
      </div>
    </Modal>
  );
}
