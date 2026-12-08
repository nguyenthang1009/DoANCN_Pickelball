import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../lib/api';
import { useDebounced, usePaged } from '../../lib/usePaged';
import { FilterChips, Pager, SearchBox } from '../../components/ListTools';
import { useFeedback } from '../../lib/feedback';
import { addDays, dateTime, fullDate, todayVN, vnd } from '../../lib/format';
import { useVenueScope } from '../../lib/useVenueScope';
import { bankName, buildVietQr } from '../../lib/vietqr';
import PageHeader from '../../components/PageHeader';
import { Alert, Badge, Button, Card, Input, Modal, PaymentBadge, Spinner } from '../../components/ui';
import { Tabs } from '../finance/Finance';

const METHOD = { TRANSFER: ['teal', 'Chuyển khoản'], CASH: ['amber', 'Tiền mặt'] };
const reasonOf = (b) => b.cancelReason || (b.paymentStatus === 'CONFLICT_REFUND_PENDING' ? 'Tiền về sau khi sân đã có người khác đặt' : 'Không ghi lý do');

// Trả tiền cho khách: xem mã QR khách gửi, số tiền, nội dung; xác nhận sau khi đã trả
function PayDialog({ booking: b, onClose, onDone }) {
  const { notify, confirm } = useFeedback();
  const r = b.refund;
  const amount = b.refundAmount ?? b.totalAmount;
  const [method, setMethod] = useState(r?.method ?? (b.paymentMethod === 'CASH' ? 'CASH' : 'TRANSFER'));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const readyQr = method === 'TRANSFER' && r?.bankBin && r?.accountNo;

  async function pay() {
    setBusy(true);
    try { await api(`/bookings/${b.bookingCode}/refund`, { method: 'POST', body: { method, note: note.trim() } }); onDone(`Đã ghi nhận hoàn ${vnd(amount)} cho ${b.customerName}`); } catch (e) { notify.error(e.message); setBusy(false); }
  }
  async function askAgain() {
    const reason = await confirm({ title: 'Nhờ khách gửi lại?', message: 'Khách thấy lời nhắn này trong Lịch đặt và qua email.', tone: 'warning', confirmText: 'Gửi cho khách', input: { label: 'Khách cần gửi lại gì', placeholder: 'VD: Ảnh mã QR bị mờ, không quét được' } });
    if (!reason) return;
    try { await api(`/bookings/${b.bookingCode}/refund-fix`, { method: 'POST', body: { reason } }); onDone('Đã nhờ khách gửi lại thông tin'); } catch (e) { notify.error(e.message); }
  }
  return (
    <Modal
      title={`Hoàn ${vnd(amount)} cho ${b.customerName}`}
      onClose={onClose}
      footer={(<>{!b.isGuest && <Button kind="ghost" onClick={askAgain}>Nhờ khách gửi lại</Button>}<Button kind="ghost" onClick={onClose}>Đóng</Button><Button loading={busy} disabled={note.trim().length < 5} onClick={pay}>Đã trả tiền cho khách</Button></>)}
    >
      <div className="flex flex-col gap-4 text-sm">
        <dl className="divide-y divide-slate-200 rounded-lg bg-slate-50 px-3">
          {[['Mã đơn', b.bookingCode], ['Khách', `${b.customerName}, ${b.customerPhone ?? 'không có số'}`], ['Lý do hủy', reasonOf(b)], ['Khách đã trả', vnd(b.totalAmount)], ...(b.retainedAmount ? [['Phí hủy giữ lại', vnd(b.retainedAmount)]] : []), ['Phải hoàn', vnd(amount)]].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2"><dt className="text-slate-600">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
          ))}
        </dl>
        <div className="flex gap-2">
          {Object.entries(METHOD).map(([key, [, label]]) => (
            <label key={key} className={`flex flex-1 cursor-pointer items-center gap-2 rounded-xl border p-3 ${method === key ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
              <input type="radio" name="payMethod" checked={method === key} onChange={() => setMethod(key)} />
              <span><span className="block font-semibold">{label}</span>{r?.method === key && <span className="text-xs text-slate-600">khách chọn</span>}</span>
            </label>
          ))}
        </div>
        {r?.note && <p className="rounded-lg bg-amber-100 px-3 py-2 text-amber-700">Khách nhắn: {r.note}</p>}
        {method === 'TRANSFER' && (
          <div className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <figure className="rounded-xl border border-slate-200 p-3 text-center">
                <figcaption className="mb-2 text-xs font-semibold text-slate-600">Mã QR khách gửi</figcaption>
                {r?.hasQr ? <a href={`/api/bookings/${b.bookingCode}/refund-qr`} target="_blank" rel="noreferrer"><img src={`/api/bookings/${b.bookingCode}/refund-qr`} alt="Mã QR nhận tiền của khách" className="mx-auto max-h-56 object-contain" /></a> : <p className="py-8 text-xs text-slate-500">Khách chưa gửi ảnh mã QR</p>}
              </figure>
              {readyQr && (
                <figure className="rounded-xl border border-teal-700 p-3 text-center">
                  <figcaption className="mb-2 text-xs font-semibold text-slate-600">Mã có sẵn số tiền và nội dung</figcaption>
                  <QRCodeSVG value={buildVietQr({ bankBin: r.bankBin, accountNo: r.accountNo, amount, memo: r.memo })} size={176} className="mx-auto" />
                  <p className="mt-2 text-xs text-slate-600">{bankName(r.bankBin) ?? `Mã ngân hàng ${r.bankBin}`}, {r.accountNo}</p>
                </figure>
              )}
            </div>
            <p>Nội dung chuyển khoản: <b>{r?.memo}</b>{r?.accountName && <>. Chủ tài khoản khách ghi: <b>{r.accountName}</b></>}</p>
            <p className="text-xs text-slate-600">Trước khi chuyển, so tên người nhận hiện trong ứng dụng ngân hàng với tên khách.</p>
          </div>
        )}
        {r?.method && r.method !== method && <Alert kind="warning">Khách đã chọn {METHOD[r.method][1].toLowerCase()}. Trả cách khác thì phải ghi rõ lý do, và Admin sẽ nhận cảnh báo để gọi khách xác nhận.</Alert>}
        {method === 'CASH' && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Đối chiếu mã đơn và số điện thoại trước khi đưa tiền. Số tiền này được trừ vào tiền mặt phải có khi bạn kết ca.</p>}
        <Input label={method === 'TRANSFER' ? 'Mã giao dịch ngân hàng hoặc ghi chú' : 'Ghi chú (ai nhận, lúc nào)'} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        <p className="text-xs text-slate-600">Chỉ bấm khi đã trả tiền thật. Thao tác này không sửa lại được và được lưu trong lịch sử cho Admin xem.</p>
      </div>
    </Modal>
  );
}

function Waiting({ scope }) {
  const { notify } = useFeedback();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [paying, setPaying] = useState(null);
  const load = useCallback(() => {
    const q = scope.isAdmin && scope.venueId ? `?venueId=${scope.venueId}` : '';
    api(`/bookings/refunds${q}`).then((d) => setList(d.bookings)).catch((e) => setError(e.message));
  }, [scope.isAdmin, scope.venueId]);
  useEffect(() => { load(); }, [load]);
  if (error) return <Alert>{error}</Alert>;
  if (!list) return <Card><Spinner /></Card>;
  if (!list.length) return <Card><p className="text-sm text-slate-600">Không có đơn nào chờ hoàn tiền.</p></Card>;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {list.map((b) => (
        <Card key={b.bookingCode} className="flex min-w-0 flex-col gap-3 p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><p className="font-semibold">{b.customerName}</p><p className="text-sm text-slate-600">{b.customerPhone}</p></div>
            <p className="text-xl font-bold tabular-nums">{vnd(b.refundAmount ?? b.totalAmount)}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <PaymentBadge status={b.paymentStatus} />
            {b.refund?.method && <Badge tone={METHOD[b.refund.method][0]}>{METHOD[b.refund.method][1]}</Badge>}
            {b.refund?.hasQr && <Badge tone="green">Đã gửi mã QR</Badge>}
            {b.refund?.fixReason && <Badge tone="amber">Đang chờ khách gửi lại</Badge>}
            {!b.isGuest && !b.refund?.ready && !b.refund?.fixReason && <Badge tone="slate">Khách chưa chọn cách nhận</Badge>}
            {b.isGuest && <Badge tone="slate">Khách vãng lai</Badge>}
          </div>
          <p className="text-sm text-slate-600">{b.bookingCode} · {b.venueName.replace('Cụm sân Pickleball ', '')} · {fullDate(b.bookingDate)}<br />Hủy lúc {dateTime(b.cancelledAt)}: {reasonOf(b)}{b.retainedAmount ? <><br />Giữ lại {vnd(b.retainedAmount)} phí hủy trên {vnd(b.totalAmount)}</> : null}</p>
          <div><Button className="px-4 py-2 text-sm" onClick={() => setPaying(b)}>Xử lý hoàn tiền</Button></div>
        </Card>
      ))}
      {paying && <PayDialog booking={paying} onClose={() => setPaying(null)} onDone={(m) => { setPaying(null); notify.success(m); load(); }} />}
    </div>
  );
}

function History({ scope }) {
  const [range, setRange] = useState({ from: addDays(todayVN(), -29), to: todayVN() });
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState('');
  const q = useDebounced(search);
  const { data, error, loading, page, setPage } = usePaged('/bookings/refunds/history', { ...range, q, method, venueId: scope.isAdmin && scope.venueId ? scope.venueId : '' });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Input label="Từ ngày" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <Input label="Đến ngày" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <SearchBox value={search} onChange={setSearch} placeholder="Tìm mã đơn, tên hoặc số điện thoại khách" className="w-full sm:w-80" />
        <FilterChips options={[['', 'Mọi cách trả'], ['TRANSFER', 'Chuyển khoản'], ['CASH', 'Tiền mặt']]} value={method} onChange={setMethod} label="Lọc cách trả" />
      </div>
      {data && <p className="text-sm text-slate-600">Trong khoảng ngày đã chọn đã hoàn <b>{vnd(data.totals.all)}</b>, chuyển khoản {vnd(data.totals.transfer)}, tiền mặt {vnd(data.totals.cash)}</p>}
      <Alert>{error}</Alert>
      <Card className={`min-w-0 overflow-x-auto p-0 ${loading ? 'list-busy' : 'list-ready'}`}>
        {!data ? <Spinner /> : (
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="text-xs text-slate-600"><tr>{['Hoàn lúc', 'Mã đơn', 'Khách', 'Số tiền', 'Cách trả', 'Người xử lý', 'Lý do hủy', 'Ghi chú'].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {data.bookings.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-600">{q || method ? 'Không tìm thấy kết quả phù hợp.' : 'Chưa hoàn tiền đơn nào trong khoảng này.'}</td></tr>}
              {data.bookings.map((b) => (
                <tr key={b.bookingCode} className="border-t border-slate-200 align-top">
                  <td className="whitespace-nowrap px-4 py-3">{dateTime(b.refundedAt)}</td>
                  <td className="px-4 py-3 font-medium">{b.bookingCode}<div className="text-xs font-normal text-slate-600">{b.venueName.replace('Cụm sân Pickleball ', '')}</div></td>
                  <td className="px-4 py-3">{b.customerName}<div className="text-xs text-slate-600">{b.customerPhone}</div></td>
                  <td className="whitespace-nowrap px-4 py-3 font-semibold">{vnd(b.refundAmount)}{b.retainedAmount ? <div className="text-xs font-normal text-slate-600">phí hủy {vnd(b.retainedAmount)}</div> : null}</td>
                  <td className="px-4 py-3">{b.refund?.paidMethod ? <Badge tone={METHOD[b.refund.paidMethod][0]}>{METHOD[b.refund.paidMethod][1]}</Badge> : 'Chưa ghi'}</td>
                  <td className="px-4 py-3">{b.refund?.handler ?? 'Chưa ghi'}</td>
                  <td className="px-4 py-3 text-slate-600">{reasonOf(b)}</td>
                  <td className="px-4 py-3 text-slate-600">{b.refundNote}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Pager data={data} page={page} onChange={setPage} loading={loading} />
    </div>
  );
}

// UC20, US-M10: xử lý hoàn tiền và lịch sử đã hoàn
export default function Refunds() {
  const scope = useVenueScope();
  const [tab, setTab] = useState('waiting');
  return (
    <div>
      <PageHeader title="Hoàn tiền" subtitle="Trả tiền cho khách hủy đúng chính sách, lưu lại lịch sử" scope={scope} allowAll />
      <Tabs tabs={[['waiting', 'Chờ xử lý'], ['history', 'Lịch sử đã hoàn']]} value={tab} onChange={setTab} />
      {tab === 'waiting' ? <Waiting scope={scope} /> : <History scope={scope} />}
    </div>
  );
}
