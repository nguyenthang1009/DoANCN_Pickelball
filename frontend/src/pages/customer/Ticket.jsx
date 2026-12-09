import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { courtName, fullDate, minutesOf, todayVN, venueName, vnd } from '../../lib/format';
import { downloadIcs, googleCalendarUrl, mapsUrl } from '../../lib/calendar';
import { useBookingWatch } from '../../lib/socket';
import { Alert, Card, CheckinBadge, PaymentBadge, Spinner } from '../../components/ui';
import OrderPanel from '../../components/OrderPanel';
import LightPanel from '../../components/LightPanel';
import CancelPolicy from '../../components/CancelPolicy';

const Row = ({ label, children }) => (
  <div className="flex items-center justify-between gap-4 py-2">
    <span className="shrink-0 text-sm text-slate-500">{label}</span>
    <span className="min-w-0 text-right text-sm font-medium">{children}</span>
  </div>
);

// Vé điện tử: mã QR chứa mã đơn + chữ ký HMAC (BR13), lễ tân quét để nhận sân.
// Máy tính: vé bên trái, thông tin và chính sách bên phải để vừa một màn hình; điện thoại xếp dọc.
export default function Ticket() {
  const { code } = useParams();
  const { t } = useTranslation();
  const [booking, setBooking] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api(`/bookings/${code}`).then((d) => setBooking(d.booking)).catch((e) => setError(e.message)), [code]);
  useEffect(() => { load(); }, [load]);
  useBookingWatch(code, load);

  if (!booking) return error ? <Alert>{error}</Alert> : <Spinner />;
  const opensAt = minutesOf(booking.startTime) - booking.checkinEarlyMinutes;
  const opens = `${String(Math.floor(opensAt / 60)).padStart(2, '0')}:${String(opensAt % 60).padStart(2, '0')}`;
  const [weekday, day] = fullDate(booking.bookingDate).split(', ');
  const nowTime = new Date(Date.now() + 7 * 3600e3).toISOString().slice(11, 16);
  // Vé còn dùng được: đã trả tiền, chưa nhận sân, chưa hết giờ chơi
  const upcoming = booking.paymentStatus === 'PAID' && booking.checkinStatus === 'PENDING' && `${booking.bookingDate} ${booking.endTime}` > `${todayVN()} ${nowTime}`;
  const chip = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 font-semibold transition hover:-translate-y-px hover:border-teal-700 hover:text-teal-700';

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="sport-title text-2xl lg:text-3xl">{t('Vé của bạn')}</h1>
          <p className="text-sm text-slate-600">{t('Đưa mã QR cho lễ tân từ {{time}} để nhận sân', { time: opens })}</p>
        </div>
        <PaymentBadge status={booking.paymentStatus} />
      </div>

      <div className="stagger grid items-start gap-5 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <Card className="ticket-card flex flex-col items-center gap-4 p-5">
          <div className="w-full">
            <p className="text-xl font-semibold">{courtName(booking.courtName)}</p>
            <p className="text-xs text-slate-600">{venueName(booking.venueName)}</p>
          </div>
          <div className="flex w-full items-center justify-between rounded-lg bg-teal-50 px-4 py-3">
            <div><p className="text-xs text-slate-600">{weekday}</p><p className="font-semibold">{day}</p></div>
            <div className="text-right"><p className="text-xs text-slate-600">{t('{{n}} phút', { n: booking.slots.length * 30 })}</p><p className="font-semibold">{booking.startTime} – {booking.endTime}</p></div>
          </div>
          {booking.qrPayload
            ? <div className="qr-frame"><QRCodeSVG value={booking.qrPayload} size={184} marginSize={1} className="qr-in" aria-label={t('Mã QR nhận sân')} /></div>
            : <Alert kind="warning">{t('Vé này không dùng để nhận sân được. Xem trạng thái đơn ở Lịch đặt của tôi.')}</Alert>}
          <p className="font-mono text-sm font-semibold tracking-wider">{booking.bookingCode}</p>
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="p-5">
            <div className="divide-y divide-slate-100">
              <Row label={t('Khách hàng')}>{booking.customerName}</Row>
              {booking.venueAddress && <Row label={t('Địa chỉ')}>{booking.venueAddress}</Row>}
              <Row label={t('Số người chơi')}>{t('{{n}} người', { n: booking.playerCount })}{booking.extraPlayerAmount > 0 ? ` · ${t('phụ thu {{amount}}', { amount: vnd(booking.extraPlayerAmount) })}` : ''}</Row>
              <Row label={t('Đã thanh toán')}>{vnd(booking.totalAmount)} · {booking.paymentMethod === 'CASH' ? t('Tiền mặt') : 'VietQR'}</Row>
              <Row label={t('Nhận sân')}><CheckinBadge status={booking.checkinStatus} /></Row>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-200 pt-3 text-sm">
              {booking.invoiceNo && <Link to={`/hoa-don/${booking.invoiceNo}`} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold transition hover:-translate-y-px hover:border-teal-700 hover:text-teal-700">{t('Xem hóa đơn')}</Link>}
              <Link to="/lich-dat" className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold transition hover:-translate-y-px hover:border-teal-700 hover:text-teal-700">{t('Lịch đặt của tôi')}</Link>
            </div>
          </Card>
          {upcoming && (
            <Card className="p-5">
              <p className="text-sm font-semibold">{t('Đừng quên giờ chơi')}</p>
              <p className="mt-0.5 text-xs text-slate-600">{t('Lưu vào lịch điện thoại để được nhắc trước 1 giờ, hoặc mở bản đồ để tìm đường tới sân.')}</p>
              <div className="mt-3 flex flex-wrap gap-2 text-sm">
                <a href={googleCalendarUrl(booking)} target="_blank" rel="noopener noreferrer" className={chip}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" strokeLinecap="round" /></svg>
                  Google Calendar
                </a>
                <button type="button" onClick={() => downloadIcs(booking)} className={chip}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  {t('Lịch iPhone, Outlook (.ics)')}
                </button>
                <a href={mapsUrl(booking)} target="_blank" rel="noopener noreferrer" className={chip}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 1113 0c0 5.4-6.5 11-6.5 11z" strokeLinejoin="round" /><circle cx="12" cy="10" r="2.3" /></svg>
                  {t('Chỉ đường')}
                </a>
              </div>
            </Card>
          )}
          {booking.checkinStatus === 'CHECKED_IN' && <LightPanel bookingCode={booking.bookingCode} />}
          {booking.checkinStatus === 'CHECKED_IN' && <OrderPanel booking={booking} />}
          {booking.checkinStatus === 'PENDING' && (
            <>
              <p className="text-xs text-slate-600">{t('Hủy được tới trước giờ chơi ở mục Lịch đặt, số tiền hoàn theo chính sách dưới đây.')}</p>
              <CancelPolicy items={booking.cancelPolicySummary} compact />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
