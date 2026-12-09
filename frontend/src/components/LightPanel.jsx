import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { msg } from '../lib/i18n';
import { courtName } from '../lib/format';
import { useFeedback } from '../lib/feedback';
import { useBookingWatch } from '../lib/socket';
import { Icon } from './icons';
import { Card } from './ui';

// Bốn cảnh khách chọn được. Cảnh là mong muốn, hệ thống tự tính độ sáng theo trời và giờ chơi.
const SCENES = [
  { key: 'AUTO', label: msg('Tự động'), hint: msg('Đèn tự sáng vừa đủ theo trời') },
  { key: 'PLAY', label: msg('Thi đấu'), hint: msg('Đủ sáng chuẩn cho trận đấu') },
  { key: 'REST', label: msg('Khởi động / nghỉ'), hint: msg('Dịu mắt khi khởi động, nghỉ giữa hiệp') },
  { key: 'OFF', label: msg('Tắt đèn'), hint: msg('Về sớm hoặc trời còn sáng') },
];
// Lý do không điều khiển được: dịch theo mã, không theo câu máy chủ
const BLOCKED = {
  NOT_CHECKED_IN: msg('Đèn sân mở cho bạn điều khiển sau khi lễ tân xác nhận nhận sân'),
  NOT_PLAYING_NOW: msg('Chỉ điều khiển được đèn trong giờ chơi của đơn'),
  LIGHT_CONTROL_DISABLED: msg('Cơ sở đang để lễ tân điều chỉnh đèn. Cần đổi cảnh, bạn báo lễ tân giúp nhé'),
  STAFF_OVERRIDE: msg('Lễ tân đang điều chỉnh đèn sân này. Bạn báo lễ tân nếu cần đổi.'),
};

// Khách đang chơi tự bật, tắt, chọn cảnh đèn sân của mình ngay trên điện thoại.
// Chỉ sân của đơn mình, chỉ trong giờ chơi, sau khi đã nhận sân; hết giờ đèn tự về tự động.
export default function LightPanel({ bookingCode }) {
  const { t } = useTranslation();
  const { notify } = useFeedback();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    api(`/lighting/my/${bookingCode}`).then(setData).catch(() => setData(null));
  }, [bookingCode]);
  useEffect(() => {
    load();
    // Trời tối dần, sắp hết giờ: đèn tự đổi nên tải lại mỗi 30 giây khi tab đang mở
    const timer = setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => clearInterval(timer);
  }, [load]);
  // Lễ tân đổi đèn hoặc hệ thống dịu đèn báo hết giờ: cập nhật ngay
  useBookingWatch(bookingCode, load);

  async function choose(scene) {
    setBusy(scene);
    try {
      setData(await api(`/lighting/my/${bookingCode}/scene`, { method: 'PUT', body: { scene } }));
    } catch (e) {
      notify.error(BLOCKED[e.code] ? t(BLOCKED[e.code]) : e.message);
      load();
    } finally { setBusy(null); }
  }

  if (!data || data.courts.length === 0) return null;
  const blockedText = data.blocked && BLOCKED[data.blocked.code] ? t(BLOCKED[data.blocked.code]) : data.blocked?.message;
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-lime-100 text-teal-800"><Icon name="bulb" className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{t('Đèn sân')}</h2>
          <p className="text-xs text-slate-600">{t('Đèn tự về tự động khi hết giờ, bạn không cần nhớ tắt')}</p>
        </div>
      </div>
      {data.courts.map((c) => {
        const current = c.scene?.scene ?? 'AUTO';
        const staffHolds = c.scene?.by === 'STAFF';
        const locked = !data.canControl || staffHolds;
        return (
          <div key={c.courtId} className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <div className="light-meter" style={{ '--glow': c.level / 100 }} aria-hidden="true"><span /></div>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <b className="text-base">{courtName(c.courtName).replace(/\s*\(.*\)/, '')}</b>
                  <span className={c.level > 0 ? 'font-semibold text-teal-800' : 'text-slate-600'}>{c.level > 0 ? t('Đang sáng {{level}}%', { level: c.level }) : t('Đang tắt')}</span>
                </p>
                {c.why && current !== 'OFF' && <p className="text-xs text-slate-600">{t(c.why)}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={t('Cảnh đèn')}>
              {SCENES.map((s) => {
                const on = current === s.key;
                return (
                  <button
                    key={s.key} type="button" role="radio" aria-checked={on} disabled={locked || busy !== null}
                    onClick={() => !on && choose(s.key)}
                    className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed ${on ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-200 hover:border-teal-700 disabled:opacity-60'}`}
                  >
                    <span className="text-sm font-semibold">{busy === s.key ? t('Đang đổi…') : t(s.label)}</span>
                    <span className={`text-[11px] leading-tight ${on ? 'text-teal-50' : 'text-slate-600'}`}>{t(s.hint)}</span>
                  </button>
                );
              })}
            </div>
            {c.endingSoon && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{t('Còn {{minutes}} phút là hết giờ, đèn dịu bớt để báo bạn', { minutes: c.minutesLeft })}</p>}
            {staffHolds && <p className="text-xs text-slate-600">{t(BLOCKED.STAFF_OVERRIDE)}</p>}
          </div>
        );
      })}
      {blockedText && <p className="text-xs text-slate-600">{blockedText}</p>}
      {data.canControl && data.preference && <p className="text-xs text-slate-500">{t('Lần sau nhận sân, đèn tự theo cảnh {{scene}} bạn hay chọn', { scene: t(SCENES.find((s) => s.key === data.preference).label) })}</p>}
    </Card>
  );
}
