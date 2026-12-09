import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { courtName, dayMonth, venueName } from '../../lib/format';
import { usePlaying } from '../../lib/playing';
import OrderPanel from '../../components/OrderPanel';
import LightPanel from '../../components/LightPanel';
import { Icon } from '../../components/icons';
import { Card } from '../../components/ui';

const shortCourt = (name) => courtName(name).replace(/\s*\(.*\)/, '');

// Gọi nước, thuê vợt: một trang riêng, mở thẳng từ thanh trên cùng hoặc nút nổi, không phải vào vé rồi mới gọi.
// Tài khoản đang đăng nhập là người gọi; hệ thống tự tìm buổi đang chơi của tài khoản đó.
export default function Order() {
  const { t } = useTranslation();
  const { playing, next } = usePlaying();
  if (!playing) {
    return (
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <h1 className="sport-title text-3xl">{t('Gọi nước, thuê vợt')}</h1>
        <Card className="flex flex-col items-center gap-3 py-8 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-teal-50 text-teal-700"><Icon name="drink" className="h-7 w-7" /></span>
          <p className="font-semibold">{t('Gọi món mở khi bạn đã nhận sân')}</p>
          <p className="text-sm text-slate-600">{t('Đưa mã QR trên vé cho lễ tân để nhận sân. Sau đó gọi nước, thuê vợt ngay trên điện thoại, lễ tân mang ra tận sân.')}</p>
          {next ? (
            <Link to={`/ve/${next.bookingCode}`} className="nav-cta rounded-full bg-teal-700 px-5 py-2 font-semibold text-white">
              {t('Vé {{court}} · {{time}} ngày {{date}}', { court: shortCourt(next.courtName), time: next.startTime, date: dayMonth(next.date) })}
            </Link>
          ) : (
            <Link to="/dat-san" className="nav-cta rounded-full bg-teal-700 px-5 py-2 font-semibold text-white">{t('Đặt sân')}</Link>
          )}
        </Card>
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="rounded-2xl bg-gradient-to-br from-teal-800 to-teal-600 p-5 text-white">
        <p className="text-xs font-semibold uppercase tracking-widest text-lime-300">{t('Đang chơi')}</p>
        <h1 className="sport-title text-3xl">{shortCourt(playing.courtName)}</h1>
        <p className="text-sm text-teal-50">{venueName(playing.venueName)} · {playing.startTime}–{playing.endTime} · {t('mã {{code}}', { code: playing.bookingCode })}</p>
      </div>
      <LightPanel bookingCode={playing.bookingCode} />
      <OrderPanel booking={{ bookingCode: playing.bookingCode }} standalone />
    </div>
  );
}
