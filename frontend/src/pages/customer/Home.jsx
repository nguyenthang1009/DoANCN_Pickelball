import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api } from '../../lib/api';
import { useAuth, homeFor } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { useSite } from '../../lib/site';
import { useSlotsWatch } from '../../lib/socket';
import { useTranslation } from 'react-i18next';
import { msg } from '../../lib/i18n';
import { courtName, fullDate, todayVN, venueName, vnd } from '../../lib/format';
import DateStrip from '../../components/DateStrip';
import SlotMatrix, { Legend } from '../../components/SlotMatrix';
import { ImageRotator, Reveal } from '../../components/motion';
import { Alert, Button, Card, Select, Spinner } from '../../components/ui';

const BANNER = ['booking.banner.1', 'booking.banner.2', 'booking.banner.3', 'booking.banner.4', 'booking.banner.5'];
const TIPS = [
  { key: 'booking.tip.1', title: msg('Rủ bạn cùng chơi'), text: msg('Một sân đủ cho 4 người đánh đôi, chia tiền sân là vừa đẹp.') },
  { key: 'booking.tip.2', title: msg('Thuê vợt tại quầy'), text: msg('Quên vợt cũng không sao, lễ tân có sẵn vợt, bóng và nước uống.') },
  { key: 'booking.tip.3', title: msg('Đưa mã QR là vào sân'), text: msg('Thanh toán xong, vé QR nằm ngay trong Lịch đặt của bạn.') },
];
const COURT_TYPES = [['ALL', msg('Tất cả sân')], ['OUTDOOR', msg('Ngoài trời')], ['INDOOR', msg('Trong nhà')]];

// Màn ma trận chọn sân: chọn cơ sở, ngày, kéo chọn các ô liền nhau trên một sân rồi giữ chỗ
export default function Home() {
  const { user } = useAuth();
  const { t } = useTranslation();
  // Nhân sự và Admin không đặt sân như khách: tránh tự giữ chỗ cho mình hay người quen mà không qua quầy
  const internal = Boolean(user && user.role !== 'CUSTOMER');
  const { notify } = useFeedback();
  const { media } = useSite();
  const navigate = useNavigate();
  const [venues, setVenues] = useState([]);
  // Trang chủ chuyển sang kèm ?venue=&date= để mở đúng cơ sở, đúng ngày khách đã chọn
  const [params] = useSearchParams();
  const [venueId, setVenueId] = useState(Number(params.get('venue')) || null);
  const [date, setDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(params.get('date') || '') ? params.get('date') : todayVN());
  const [data, setData] = useState(null);
  const [courtType, setCourtType] = useState(['OUTDOOR', 'INDOOR'].includes(params.get('type')) ? params.get('type') : 'ALL');
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState('');
  const [holding, setHolding] = useState(false);
  const [favorites, setFavorites] = useState(null);
  const [players, setPlayers] = useState(null);
  const highlightId = Number(params.get('court')) || null;
  // Đặt lại từ đơn cũ: chọn sẵn sân, giờ, số người nếu khung còn trống (chỉ áp dụng một lần khi ma trận tải xong)
  const preset = useRef(/^\d{2}:\d{2}$/.test(params.get('start') || '') && /^\d{2}:\d{2}$/.test(params.get('end') || '') && highlightId
    ? { court: highlightId, start: params.get('start'), end: params.get('end'), players: Number(params.get('players')) || null }
    : null);
  const isCustomer = user?.role === 'CUSTOMER';

  // Sân yêu thích của khách: hiện trái tim cạnh tên sân và nút lọc
  useEffect(() => {
    if (!isCustomer) { setFavorites(null); return; }
    api('/account/favorites').then((d) => setFavorites(new Set(d.favorites.map((f) => f.courtId)))).catch(() => {});
  }, [isCustomer]);
  const toggleFavorite = useCallback(async (c) => {
    const on = favorites?.has(c.id);
    try {
      const d = await api(`/account/favorites/${c.id}`, { method: on ? 'DELETE' : 'PUT' });
      setFavorites(new Set(d.favorites.map((f) => f.courtId)));
      const short = courtName(c.name).replace(/\s*\(.*\)/, '');
      notify.success(on ? t('Đã bỏ {{court}} khỏi sân yêu thích', { court: short }) : t('Đã lưu {{court}} vào sân yêu thích', { court: short }));
    } catch (e) { notify.error(e.message); }
  }, [favorites, notify]);

  useEffect(() => {
    api('/venues').then((d) => { setVenues(d.venues); setVenueId((id) => (d.venues.some((v) => v.id === id) ? id : d.venues[0]?.id ?? null)); }).catch((e) => setError(e.message));
  }, []);

  const load = useCallback(() => {
    if (!venueId) return;
    api(`/venues/${venueId}/availability?date=${date}`).then(setData).catch((e) => setError(e.message));
  }, [venueId, date]);

  useEffect(() => { setData(null); setSelection(null); load(); }, [load]);

  // Ô đang chọn bị người khác giữ mất -> bỏ chọn
  useEffect(() => {
    if (!data || !selection) return;
    const c = data.courts.find((x) => x.id === selection.courtId);
    if (!c || c.slots.slice(selection.startIdx, selection.endIdx + 1).some((s) => s.state !== 'FREE')) {
      setSelection(null);
      notify.warning(t('Một ô bạn đang chọn vừa có người giữ chỗ, vui lòng chọn lại'));
    }
  }, [data, selection, notify]);

  useEffect(() => {
    const p = preset.current;
    if (!p || !data) return;
    preset.current = null;
    const c = data.courts.find((x) => x.id === p.court);
    if (!c) { notify.warning(t('Sân bạn chơi lần trước hiện không nhận đặt, bạn chọn sân khác nhé')); return; }
    const from = c.slots.findIndex((s) => s.start === p.start);
    const to = c.slots.findIndex((s) => s.end === p.end);
    if (from < 0 || to < from || c.slots.slice(from, to + 1).some((s) => s.state !== 'FREE')) {
      notify.warning(t('Khung {{start}}–{{end}} ngày này đã có người đặt, bạn chọn khung khác nhé', { start: p.start, end: p.end }));
      return;
    }
    setSelection({ courtId: c.id, startIdx: from, endIdx: to });
    if (p.players) setPlayers(Math.min(Math.max(1, p.players), data.limits.maxPlayers));
    notify.success(t('Đã chọn sẵn {{court}}, {{start}}–{{end}} như lần trước', { court: courtName(c.name).replace(/\s*\(.*\)/, ''), start: p.start, end: p.end }));
  }, [data, notify, t]);

  const limits = data?.limits;
  const courts = data?.courts.filter((c) => courtType === 'ALL' || (courtType === 'FAV' ? favorites?.has(c.id) : c.courtType === courtType));
  const court = data?.courts.find((c) => c.id === selection?.courtId);
  const picked = court ? court.slots.slice(selection.startIdx, selection.endIdx + 1) : [];
  const minutes = picked.length * 30;
  const total = picked.reduce((s, x) => s + x.price, 0);
  const tooShort = limits && minutes > 0 && minutes < limits.minMinutes;
  // Giá sân đã gồm includedPlayers người (đánh đôi); thêm người thì phụ thu theo giờ, tối đa maxPlayers người
  const playerCount = players ?? limits?.includedPlayers ?? 4;
  const extraFee = limits ? Math.round((Math.max(0, playerCount - limits.includedPlayers) * limits.extraPlayerFeePerHour * minutes) / 60 / 1000) * 1000 : 0;

  // Chọn một ô bắt đầu, bấm ô khác cùng sân để mở rộng; ô xen giữa phải trống, không vượt thời lượng tối đa
  const onCellClick = useCallback((c, idx) => {
    setSelection((sel) => {
      if (!sel || sel.courtId !== c.id) return { courtId: c.id, startIdx: idx, endIdx: idx };
      if (sel.startIdx === sel.endIdx && sel.startIdx === idx) return null;
      const start = Math.min(sel.startIdx, idx);
      const end = Math.max(sel.endIdx, idx);
      const range = c.slots.slice(start, end + 1);
      const fits = range.every((s) => s.state === 'FREE') && range.length * 30 <= limits.maxMinutes;
      return fits ? { courtId: c.id, startIdx: start, endIdx: end } : { courtId: c.id, startIdx: idx, endIdx: idx };
    });
  }, [limits]);

  const venue = useMemo(() => venues.find((v) => v.id === venueId), [venues, venueId]);

  // Ô đổi trạng thái ở máy khác (giữ chỗ, thanh toán, hết hạn) -> tải lại ma trận ngay
  useSlotsWatch(venueId, date, load);

  async function hold() {
    if (!user) { navigate('/dang-nhap', { state: { from: '/dat-san' } }); return; }
    if (user.role !== 'CUSTOMER') { navigate(homeFor(user)); return; }
    setHolding(true);
    try {
      const { booking } = await api('/bookings', { method: 'POST', body: { courtId: court.id, date, start: picked[0].start, end: picked.at(-1).end, playerCount } });
      notify.success(t('Đã giữ {{court}} cho bạn, thanh toán để chốt sân nhé', { court: courtName(court.name).replace(/\s*\(.*\)/, '') }));
      navigate(`/thanh-toan/${booking.bookingCode}`);
    } catch (err) {
      notify.error(err.message);
      setSelection(null);
      load();
    } finally {
      setHolding(false);
    }
  }

  return (
    <div className="flex flex-col gap-6 pb-28">
      <section className="relative flex min-h-56 flex-wrap items-end justify-between gap-4 overflow-hidden rounded-xl bg-slate-900 p-6 text-white lg:min-h-64 lg:p-8">
        <ImageRotator images={BANNER.map(media)} />
        <div className="absolute inset-0 bg-gradient-to-r from-slate-950/90 via-slate-950/55 to-slate-950/10" />
        <div className="relative">
          <p className="text-sm font-semibold uppercase tracking-widest text-lime-300">{t('Chọn giờ của bạn')}</p>
          <h1 className="sport-title text-3xl lg:text-4xl">{t('Đặt sân')}</h1>
          {venue && <p className="mt-1 max-w-xl text-sm text-slate-100">{venue.address} · {t('Mở cửa {{open}}–{{close}}', { open: venue.openTime, close: venue.closeTime })}{limits && ` · ${t('Đặt {{min}}–{{max}} phút', { min: limits.minMinutes, max: limits.maxMinutes })}`}</p>}
        </div>
        <div className="relative w-full rounded-lg bg-white/95 p-3 text-slate-900 sm:w-72">
          <Select label={t('Cơ sở')} value={venueId ?? ''} onChange={(e) => setVenueId(Number(e.target.value))}>
            {venues.map((v) => <option key={v.id} value={v.id}>{venueName(v.name)}</option>)}
          </Select>
        </div>
      </section>

      <DateStrip start={todayVN()} days={limits?.maxAdvanceDays ?? 14} value={date} onChange={setDate} />
      <Alert>{error}</Alert>

      <Card className="p-4">
        {data ? (
          <>
            <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t('Lọc loại sân')}>
              {[...COURT_TYPES, ...(favorites?.size ? [['FAV', msg('♥ Yêu thích')]] : [])].map(([value, label]) => {
                const count = value === 'ALL' ? data.courts.length : value === 'FAV' ? data.courts.filter((c) => favorites.has(c.id)).length : data.courts.filter((c) => c.courtType === value).length;
                return (
                  <button key={value} type="button" aria-pressed={courtType === value} onClick={() => { setCourtType(value); setSelection(null); }} className={`rounded-full px-4 py-1.5 text-sm font-semibold transition active:scale-95 ${courtType === value ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                    {t(label)} · {count}
                  </button>
                );
              })}
            </div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold">{fullDate(date)}</span>
              <span className="text-slate-600">{data.holiday ? `${t('Ngày lễ: {{name}}', { name: t(data.holiday) })} · ` : ''}{data.dayType === 'WEEKEND' ? t('Giá cuối tuần') : t('Giá ngày thường')} · {t('giá mỗi ô 30 phút')}</span>
            </div>
            <SlotMatrix courts={courts} selection={selection} onCellClick={onCellClick} favorites={favorites} onToggleFavorite={isCustomer ? toggleFavorite : undefined} highlightId={highlightId} />
          </>
        ) : <Spinner />}
      </Card>
      <Legend />

      <div className="grid gap-4 md:grid-cols-3">
        {TIPS.map((tip, i) => (
          <Reveal key={tip.key} delay={i * 100} className="lift overflow-hidden rounded-xl border border-slate-200 bg-white">
            <img src={media(tip.key).src} style={media(tip.key).style} alt="" loading="lazy" className="h-40 w-full object-cover" />
            <div className="p-4">
              <h2 className="font-semibold">{t(tip.title)}</h2>
              <p className="text-sm text-slate-600">{t(tip.text)}</p>
            </div>
          </Reveal>
        ))}
      </div>

      {picked.length > 0 && (
        <div className="summary-enter fixed inset-x-0 bottom-4 z-10 px-4">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 rounded-xl border border-teal-700 bg-white px-6 py-4 shadow-lg">
            <div>
              <p className="font-semibold">{courtName(court.name)} · {fullDate(date)}</p>
              <p className="text-sm text-slate-600">
                {picked[0].start} – {picked.at(-1).end} · {t('{{n}} ô', { n: picked.length })}
                {tooShort && <span className="ml-2 text-red-700">{t('Cần đặt tối thiểu {{n}} phút', { n: limits.minMinutes })}</span>}
                {internal && <span className="ml-2 block text-amber-700 sm:inline">{t('Tài khoản nội bộ chỉ xem lịch. Đặt cho khách ở mục Đặt tại quầy, trong ca trực.')}</span>}
              </p>
            </div>
            {limits && (
              <div className="flex items-center gap-2" role="group" aria-label={t('Số người chơi')}>
                <span className="text-sm text-slate-600">{t('Số người')}</span>
                <button type="button" className="h-8 w-8 rounded-lg border border-slate-200 font-semibold disabled:opacity-40" onClick={() => setPlayers(Math.max(1, playerCount - 1))} disabled={playerCount <= 1} aria-label={t('Bớt một người')}>−</button>
                <span className="w-6 text-center font-semibold" aria-live="polite">{playerCount}</span>
                <button type="button" className="h-8 w-8 rounded-lg border border-slate-200 font-semibold disabled:opacity-40" onClick={() => setPlayers(Math.min(limits.maxPlayers, playerCount + 1))} disabled={playerCount >= limits.maxPlayers} aria-label={t('Thêm một người')}>+</button>
                <span className="max-w-48 text-xs text-slate-600">{extraFee ? t('Phụ thu {{fee}} (giá sân gồm {{n}} người)', { fee: vnd(extraFee), n: limits.includedPlayers }) : t('Giá sân gồm tối đa {{n}} người, tối đa {{max}} người/sân', { n: limits.includedPlayers, max: limits.maxPlayers })}</span>
              </div>
            )}
            <div className="flex items-center gap-6">
              <div className="text-right">
                <p className="text-xs text-slate-600">{t('Tạm tính')}</p>
                <p className="text-xl font-semibold">{vnd(total + extraFee)}</p>
              </div>
              <Button kind="ghost" onClick={() => setSelection(null)}>{t('Bỏ chọn')}</Button>
              <Button onClick={hold} loading={holding} disabled={tooShort || internal}>{t('Giữ chỗ {{n}} phút', { n: limits?.holdMinutes })}</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
