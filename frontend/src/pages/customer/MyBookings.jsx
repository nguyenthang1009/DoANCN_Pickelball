import { useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useDebounced, usePaged } from '../../lib/usePaged';
import { EmptyResult, FilterChips, Pager, SearchBox } from '../../components/ListTools';
import { useFeedback } from '../../lib/feedback';
import { msg } from '../../lib/i18n';
import { courtName, dateTime, fullDate, todayVN, venueName, vnd } from '../../lib/format';
import { rebookLink } from '../../lib/calendar';
import { quoteShort, quoteText } from '../../lib/policyText';
import RefundForm, { emptyRefund, refundBody, refundReady, saveRefund } from '../../components/RefundForm';
import { Alert, Button, Card, CheckinBadge, Modal, PaymentBadge, Spinner } from '../../components/ui';

const METHOD = { TRANSFER: msg('chuyển khoản'), CASH: msg('tiền mặt tại cơ sở') };
const STATUS = [['', msg('Tất cả')], ['upcoming', msg('Sắp chơi')], ['pending', msg('Chờ thanh toán')], ['played', msg('Đã chơi')], ['refund', msg('Hoàn tiền')], ['cancelled', msg('Đã hủy')]];

// Hủy đơn đã thanh toán: đọc chính sách, số tiền được hoàn, chọn cách nhận lại tiền
function CancelDialog({ booking: b, quote: q, onClose, onDone }) {
  const { t } = useTranslation();
  const { notify } = useFeedback();
  const [form, setForm] = useState(emptyRefund);
  const [busy, setBusy] = useState(false);
  const refunds = q.refundAmount > 0;
  const text = quoteText(q, b.totalServiceAmount);
  async function submit() {
    setBusy(true);
    try {
      await api(`/bookings/${b.bookingCode}/cancel`, { method: 'POST', body: { acceptPolicy: true, ...(refunds && { refund: refundBody(form) }) } });
    } catch (e) { notify.error(e.message); setBusy(false); return; }
    // Đơn đã hủy; ảnh gửi lỗi thì khách gửi lại ở thẻ đơn
    try { if (refunds) await saveRefund(b.bookingCode, form, { infoSent: true }); } catch (e) { notify.warning(t('Đã hủy đơn nhưng chưa gửi được ảnh mã QR: {{error}}', { error: e.message })); }
    onDone(refunds ? t('Đã hủy đơn. Cơ sở sẽ hoàn {{amount}} bằng {{method}}', { amount: vnd(q.refundAmount), method: t(METHOD[form.method]) }) : t('Đã hủy đơn, sân được trả lại cho người khác đặt'));
  }
  return (
    <Modal
      title={t('Hủy đơn {{code}}', { code: b.bookingCode })}
      onClose={onClose}
      footer={(<><Button kind="ghost" onClick={onClose}>{t('Giữ lại đơn')}</Button><Button kind="danger" loading={busy} disabled={refunds && !refundReady(form)} onClick={submit}>{refunds ? t('Hủy đơn, nhận lại {{amount}}', { amount: vnd(q.refundAmount) }) : t('Đồng ý, hủy đơn')}</Button></>)}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-slate-600">{text.title}. {text.detail} {t('Hủy rồi không lấy lại được.')}</p>
        <dl className="divide-y divide-slate-200 rounded-lg bg-slate-50 px-3 text-sm">
          {[[t('Giờ chơi'), `${fullDate(b.bookingDate)}, ${b.startTime}–${b.endTime}`], [t('Đã thanh toán'), vnd(b.totalAmount)], [t('Được hoàn'), vnd(q.refundAmount)], ...(q.retainedAmount ? [[t('Phí hủy giữ lại'), vnd(q.retainedAmount)]] : [])].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2"><dt className="text-slate-600">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
          ))}
        </dl>
        {refunds && <RefundForm value={form} onChange={setForm} venueName={b.venueName} />}
      </div>
    </Modal>
  );
}

// Chọn hoặc đổi cách nhận tiền khi cơ sở chưa hoàn
function RefundDialog({ booking: b, onClose, onDone }) {
  const { t } = useTranslation();
  const { notify } = useFeedback();
  const r = b.refund;
  const [form, setForm] = useState({ ...emptyRefund, method: r?.method ?? 'TRANSFER', accountName: r?.accountName ?? '', accountNo: r?.accountNo ?? '', bankBin: r?.bankBin ?? '', note: r?.note ?? '' });
  const [busy, setBusy] = useState(false);
  const current = r?.hasQr && !r.fixReason ? { hasQr: true, qrUrl: `/api/bookings/${b.bookingCode}/refund-qr` } : null;
  async function submit() {
    setBusy(true);
    try { await saveRefund(b.bookingCode, form); onDone(t('Đã gửi cách nhận tiền cho cơ sở')); } catch (e) { notify.error(e.message); setBusy(false); }
  }
  return (
    <Modal title={t('Nhận lại {{amount}}', { amount: vnd(b.refundAmount) })} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('Đóng')}</Button><Button loading={busy} disabled={!refundReady(form, current)} onClick={submit}>{t('Gửi cho cơ sở')}</Button></>}>
      <div className="flex flex-col gap-3">
        {r?.fixReason && <Alert kind="warning">{t('Cơ sở nhờ bạn gửi lại:')} {r.fixReason}</Alert>}
        <RefundForm value={form} onChange={setForm} current={current} venueName={b.venueName} />
      </div>
    </Modal>
  );
}

// Trạng thái hoàn tiền trên thẻ đơn
function RefundStatus({ booking: b, onEdit }) {
  const { t } = useTranslation();
  const r = b.refund;
  const fee = b.retainedAmount ? `, ${t('phí hủy {{amount}}', { amount: vnd(b.retainedAmount) })}` : '';
  if (b.paymentStatus === 'REFUNDED') {
    return <p className="text-xs text-green-700">{t('Đã hoàn {{amount}}', { amount: vnd(b.refundAmount) })}{r?.paidMethod ? ` ${t('bằng {{method}}', { method: t(METHOD[r.paidMethod]) })}` : ''} {t('lúc {{time}}', { time: dateTime(b.refundedAt) })}{fee}</p>;
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-xs">
      <p className="text-slate-700">{t('Chờ hoàn {{amount}}', { amount: vnd(b.refundAmount) })}{fee}. {r?.ready && !r.fixReason ? t('Bạn chọn nhận bằng {{method}}.', { method: t(METHOD[r.method]) }) : ''}</p>
      {r?.fixReason && <p className="font-semibold text-amber-700">{t('Cơ sở nhờ bạn gửi lại:')} {r.fixReason}</p>}
      {!r?.ready && !r?.fixReason && <p className="font-semibold text-amber-700">{t('Hãy chọn cách nhận tiền để cơ sở hoàn cho bạn.')}</p>}
      <div><Button kind="secondary" className="px-3 py-1 text-xs" onClick={onEdit}>{r?.ready && !r.fixReason ? t('Đổi cách nhận tiền') : t('Chọn cách nhận tiền')}</Button></div>
    </div>
  );
}

// US-C06: lịch sử đặt sân của khách, kèm thanh toán tiếp / xem vé / hủy
export default function MyBookings() {
  const { t } = useTranslation();
  const [cancelling, setCancelling] = useState(null);
  const [refunding, setRefunding] = useState(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const q = useDebounced(search);
  const { data, error, loading, page, setPage, reload: load } = usePaged('/bookings/my', { q, status });
  const bookings = data?.bookings;
  const filtered = Boolean(q || status);
  const { notify, confirm } = useFeedback();

  async function cancel(b) {
    // Đơn đã thanh toán: lấy số tiền hoàn mới nhất theo chính sách (mốc giờ có thể đã đổi từ lúc mở trang)
    if (b.paymentStatus === 'PAID') {
      try { setCancelling({ booking: b, quote: (await api(`/bookings/${b.bookingCode}/cancel-quote`)).customer }); } catch (e) { notify.error(e.message); load(); }
      return;
    }
    const ok = await confirm({ title: t('Hủy giữ chỗ?'), message: t('Ô lịch sẽ mở lại cho người khác đặt.'), details: [[t('Sân'), courtName(b.courtName)], [t('Giờ chơi'), `${b.startTime}–${b.endTime}`]], tone: 'warning', confirmText: t('Hủy giữ chỗ'), cancelText: t('Giữ lại') });
    if (!ok) return;
    try { await api(`/bookings/${b.bookingCode}/cancel`, { method: 'POST', body: {} }); notify.success(t('Đã hủy giữ chỗ')); load(); } catch (e) { notify.error(e.message); }
  }
  const done = (message) => { setCancelling(null); setRefunding(null); notify.success(message); load(); };

  if (!bookings) return error ? <Alert>{error}</Alert> : <Spinner />;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('Lịch đặt của tôi')}</h1>
        <SearchBox value={search} onChange={setSearch} placeholder={t('Tìm mã đơn, tên sân, cơ sở')} className="w-full sm:w-80" />
      </div>
      <FilterChips options={STATUS.map(([v, label]) => [v, t(label)])} value={status} onChange={setStatus} label={t('Lọc theo trạng thái')} />
      {bookings.length === 0 && <Card><EmptyResult filtered={filtered} onReset={() => { setSearch(''); setStatus(''); }}>{t('Bạn chưa có đơn đặt sân nào.')} <Link to="/dat-san" className="font-semibold text-teal-700">{t('Đặt sân ngay')}</Link></EmptyResult></Card>}
      <div className={`grid gap-4 md:grid-cols-2 ${loading ? 'list-busy' : 'list-ready'}`}>
        {bookings.map((b) => (
          <Card key={b.bookingCode} className="flex min-w-0 flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold">{courtName(b.courtName)}</p>
                <p className="text-sm text-slate-600">{venueName(b.venueName)}</p>
              </div>
              <PaymentBadge status={b.paymentStatus} />
            </div>
            <p>{fullDate(b.bookingDate)} · <span className="font-semibold">{b.startTime} – {b.endTime}</span></p>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-slate-600">{b.bookingCode}</span>
              <span className="font-semibold">{vnd(b.totalAmount)}</span>
            </div>
            {b.paymentStatus === 'PAID' && <div><CheckinBadge status={b.checkinStatus} /></div>}
            <div className="flex flex-wrap gap-2">
              {b.paymentStatus === 'PENDING_PAYMENT' && <Link to={`/thanh-toan/${b.bookingCode}`} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white">{t('Thanh toán')}</Link>}
              {b.paymentStatus === 'PAID' && <Link to={`/ve/${b.bookingCode}`} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold">{t('Xem vé')}</Link>}
              {b.invoiceNo && <Link to={`/hoa-don/${b.invoiceNo}`} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold">{t('Xem hóa đơn')}</Link>}
              {b.canCancelOnline && <Button kind="ghost" className="px-4 py-2 text-sm" onClick={() => cancel(b)}>{t('Hủy đơn')}</Button>}
              {/* Đơn đã tới ngày chơi hoặc đã qua: đặt lại cùng sân, cùng giờ, cùng thứ ở tuần kế tiếp */}
              {b.paymentStatus !== 'PENDING_PAYMENT' && b.bookingDate <= todayVN() && b.courtId && (
                <Link to={rebookLink(b)} className="inline-flex items-center gap-1.5 rounded-lg border border-teal-700 px-4 py-2 text-sm font-semibold text-teal-700 transition hover:-translate-y-px hover:bg-teal-50" title={t('Mở lịch tuần tới, chọn sẵn sân và giờ này')}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 12a8 8 0 0114-5.3M20 12a8 8 0 01-14 5.3M18 3v4h-4M6 21v-4h4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  {t('Đặt lại')}
                </Link>
              )}
            </div>
            {b.cancelQuote && (
              <p className={`w-full text-xs ${b.cancelQuote.percent === 100 ? 'text-green-700' : b.cancelQuote.refundAmount > 0 ? 'text-amber-700' : 'text-red-700'}`}>
                {t('Hủy bây giờ:')} {b.cancelQuote.percent === 100 ? t('hoàn 100%') : b.cancelQuote.refundAmount > 0 ? t('hoàn {{amount}}, phí hủy {{fee}}', { amount: vnd(b.cancelQuote.refundAmount), fee: vnd(b.cancelQuote.retainedAmount) }) : t('không hoàn tiền sân')} ({quoteShort(b.cancelQuote, b.totalServiceAmount)})
              </p>
            )}
            {['REFUND_PENDING', 'CONFLICT_REFUND_PENDING', 'REFUNDED'].includes(b.paymentStatus) && b.refundAmount !== null && <RefundStatus booking={b} onEdit={() => setRefunding(b)} />}
          </Card>
        ))}
      </div>
      <Pager data={data} page={page} onChange={(p) => { setPage(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }} loading={loading} />
      {cancelling && <CancelDialog {...cancelling} onClose={() => setCancelling(null)} onDone={done} />}
      {refunding && <RefundDialog booking={refunding} onClose={() => setRefunding(null)} onDone={done} />}
    </div>
  );
}
