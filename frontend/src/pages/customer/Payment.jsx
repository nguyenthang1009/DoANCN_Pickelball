import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import { useTranslation } from 'react-i18next';
import { msg } from '../../lib/i18n';
import { courtName, fullDate, venueName, vnd } from '../../lib/format';
import { useBookingWatch } from '../../lib/socket';
import CancelPolicy from '../../components/CancelPolicy';
import Countdown from '../../components/Countdown';
import { Alert, Button, Card, PaymentBadge, Spinner } from '../../components/ui';

const STEPS = [msg('Chọn giờ'), msg('Giữ chỗ'), msg('Thanh toán'), msg('Nhận vé')];

// Các bước đặt sân: khách biết mình đang ở đâu, còn bao nhiêu bước
function Steps({ current }) {
  const { t } = useTranslation();
  return (
    <ol className="steps" aria-label={t('Các bước đặt sân')}>
      {STEPS.map((s, i) => (
        <li key={s} className={i < current ? 'step-done' : i === current ? 'step-current' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="step-dot">{i < current ? '✓' : i + 1}</span>
          <span className="hidden sm:inline">{t(s)}</span>
        </li>
      ))}
    </ol>
  );
}

const Row = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-4 py-2">
    <dt className="shrink-0 text-sm text-slate-500">{label}</dt>
    <dd className="min-w-0 text-right text-sm font-medium">{children}</dd>
  </div>
);

// Trang thanh toán VietQR: mã QR từ PayOS, đếm ngược giữ chỗ, tự chuyển sang vé khi webhook xác nhận.
// Bố cục vừa một màn hình laptop: cột trái để trả tiền, cột phải tóm tắt đơn và chính sách hủy (thu gọn).
export default function Payment() {
  const { code } = useParams();
  const navigate = useNavigate();
  const [booking, setBooking] = useState(null);
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const { notify, confirm } = useFeedback();
  const { t } = useTranslation();

  const load = useCallback(async () => {
    try {
      const { booking: b } = await api(`/bookings/${code}`);
      if (b.paymentStatus === 'PAID') { navigate(`/ve/${code}`, { replace: true }); return; }
      setBooking(b);
      if (b.paymentStatus === 'PENDING_PAYMENT' && b.holdSecondsLeft > 0) {
        setPayment((await api(`/bookings/${code}/payment-link`, { method: 'POST', body: {} })).payment);
      }
    } catch (e) { setError(e.message); }
  }, [code, navigate]);

  useEffect(() => { load(); }, [load]);
  useBookingWatch(code, load);

  async function cancel() {
    const ok = await confirm({ title: t('Hủy giữ chỗ?'), message: t('Ô lịch sẽ mở lại cho người khác đặt ngay lập tức.'), tone: 'danger', confirmText: t('Hủy giữ chỗ'), cancelText: t('Tiếp tục thanh toán') });
    if (!ok) return;
    setBusy('cancel');
    try {
      setBooking((await api(`/bookings/${code}/cancel`, { method: 'POST', body: {} })).booking);
      setPayment(null);
      notify.success(t('Đã hủy giữ chỗ'));
    } catch (e) { notify.error(e.message); } finally { setBusy(''); }
  }

  // Chế độ mock: giả lập ngân hàng gửi webhook PayOS báo đã nhận tiền
  async function simulate() {
    setBusy('pay');
    try {
      await api(`/payments/mock/${code}/pay`, { method: 'POST', body: {} });
      notify.success(t('Thanh toán thành công, vé của bạn đã sẵn sàng'));
      await load();
    } catch (e) { notify.error(e.message); } finally { setBusy(''); }
  }

  if (!booking) return error ? <Alert>{error}</Alert> : <Spinner />;
  const pending = booking.paymentStatus === 'PENDING_PAYMENT' && booking.holdSecondsLeft > 0;
  // Tổng thời gian giữ chỗ tính từ hai mốc của máy chủ, không dùng giờ máy khách
  const holdTotal = booking.holdExpiresAt && booking.createdAt ? Math.round((Date.parse(booking.holdExpiresAt) - Date.parse(booking.createdAt)) / 1000) : 0;
  const minutes = booking.slots.length * 30;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="sport-title text-2xl lg:text-3xl">{pending ? t('Thanh toán giữ chỗ') : t('Đơn không còn giữ chỗ')}</h1>
          <p className="text-sm text-slate-600">{pending ? t('Ô lịch đang được giữ riêng cho bạn. Hết giờ, chỗ sẽ trả lại cho người khác.') : t('Đơn đã hết hạn hoặc đã hủy, vui lòng chọn lại giờ chơi.')}</p>
        </div>
        <Steps current={pending ? 2 : 1} />
      </div>
      <Alert>{error}</Alert>

      <div className="stagger grid items-start gap-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Cột trả tiền */}
        <Card className="@container p-5">
          {pending ? (
            <div className="flex flex-col gap-4">
              <Countdown seconds={booking.holdSecondsLeft} total={holdTotal} onEnd={load} />
              <div className="flex flex-col items-center gap-4 @md:flex-row @md:items-stretch">
                <div className="qr-frame shrink-0">
                  {payment
                    ? <QRCodeSVG value={payment.qrCode} size={176} marginSize={1} className="qr-in" aria-label={t('Mã VietQR')} />
                    : <div className="flex h-[176px] w-[176px] items-center justify-center"><Spinner label={t('Đang tạo mã…')} /></div>}
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between gap-3 text-center @md:text-left">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{t('Số tiền cần chuyển')}</p>
                    <p className="text-3xl font-black text-slate-900">{vnd(booking.totalAmount)}</p>
                  </div>
                  <ol className="flex flex-col gap-1.5 text-sm text-slate-600">
                    <li><b className="text-teal-700">1.</b> {t('Mở app ngân hàng, chọn')} <b>{t('Quét QR')}</b></li>
                    <li><b className="text-teal-700">2.</b> {t('Số tiền và nội dung')} <b className="break-all text-slate-900">{payment?.description ?? '…'}</b> {t('đã điền sẵn')}</li>
                    <li><b className="text-teal-700">3.</b> {t('Chuyển xong, trang tự sang vé')}</li>
                  </ol>
                  {payment?.checkoutUrl && <a href={payment.checkoutUrl} className="text-sm font-semibold text-teal-700 hover:underline" target="_blank" rel="noreferrer">{t('Mở trang thanh toán')} ↗</a>}
                </div>
              </div>
              {payment?.mode === 'mock' && (
                <div className="flex flex-col gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-xs text-slate-600 @md:flex-row @md:items-center @md:justify-between">
                  <span>{t('Chế độ trình diễn, không trừ tiền thật.')}</span>
                  <Button kind="secondary" className="px-3 py-1.5 text-sm" loading={busy === 'pay'} onClick={simulate}>{t('Trình diễn: đã chuyển khoản')}</Button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <PaymentBadge status={booking.paymentStatus} />
              <p className="text-slate-600">{t('Khung giờ này đã được trả lại. Bạn có thể chọn lại giờ khác.')}</p>
              <Link to="/dat-san" className="rounded-lg bg-teal-700 px-5 py-2.5 font-semibold text-white transition hover:-translate-y-px hover:bg-teal-800">{t('Chọn khung giờ khác')}</Link>
            </div>
          )}
        </Card>

        {/* Cột tóm tắt đơn */}
        <div className="flex flex-col gap-4">
          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">{t('Mã đơn')}</p>
                <h2 className="truncate text-lg font-semibold">{booking.bookingCode}</h2>
              </div>
              <PaymentBadge status={booking.paymentStatus} />
            </div>
            <div className="mt-3 rounded-lg bg-teal-50 px-4 py-3">
              <p className="font-semibold text-teal-900">{courtName(booking.courtName)}</p>
              <p className="text-sm text-teal-900/80">{fullDate(booking.bookingDate)} · {booking.startTime}–{booking.endTime} ({t('{{n}} phút', { n: minutes })})</p>
            </div>
            <dl className="mt-2 divide-y divide-slate-100">
              <Row label={t('Cơ sở')}>{venueName(booking.venueName)}</Row>
              <Row label={t('Khách hàng')}>{booking.customerName}</Row>
              {booking.playerCount && <Row label={t('Số người chơi')}>{t('{{n}} người', { n: booking.playerCount })}{booking.extraPlayerAmount > 0 ? ` · ${t('phụ thu {{amount}}', { amount: vnd(booking.extraPlayerAmount) })}` : ''}</Row>}
              {booking.totalServiceAmount > 0 && <Row label={t('Dịch vụ')}>{vnd(booking.totalServiceAmount)}</Row>}
            </dl>
            <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-3">
              <span className="text-sm text-slate-600">{t('Tổng tiền')}</span>
              <span className="text-xl font-bold">{vnd(booking.totalAmount)}</span>
            </div>
          </Card>
          {/* Khách đọc chính sách hủy trước khi trả tiền; thu gọn để trang vừa một màn hình */}
          <CancelPolicy items={booking.cancelPolicySummary} compact />
          {pending && <Button kind="ghost" className="self-center text-sm text-slate-600 hover:text-red-700" loading={busy === 'cancel'} onClick={cancel}>{t('Hủy giữ chỗ')}</Button>}
        </div>
      </div>
    </div>
  );
}
