import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { todayVN } from '../../lib/format';
import { useLightingWatch } from '../../lib/socket';
import { useVenueScope } from '../../lib/useVenueScope';
import FuzzyChart from '../../components/FuzzyChart';
import PageHeader from '../../components/PageHeader';
import StatCard from '../../components/StatCard';
import { Alert, Badge, Button, Card, Input, Spinner } from '../../components/ui';

const STATE = {
  ACTIVE: ['green', 'Đang có khách'],
  PREPARING: ['amber', 'Sắp tới giờ'],
  IDLE: ['slate', 'Không có đơn'],
  MAINTENANCE: ['red', 'Bảo trì'],
};
const SOURCE = { SIMULATOR: 'mô phỏng', DEVICE: 'cảm biến', DEFAULT: 'mặc định tối', CHECKIN: 'theo lúc khách nhận sân', SCENE: 'theo cảnh đang chọn' };
const SCENE = { PLAY: 'Thi đấu', REST: 'Khởi động / nghỉ', OFF: 'Tắt đèn' };
// Ai đang quyết định độ sáng, theo đúng thứ tự ưu tiên của hệ thống
const controlText = (c) => {
  if (c.control === 'SAFETY') return 'Bảo trì: đèn luôn tắt';
  if (c.control === 'STAFF') return `Lễ tân chọn ${SCENE[c.scene.scene]}, còn ${c.scene.minutesLeft} phút`;
  if (c.control === 'CUSTOMER') return `Khách chọn ${SCENE[c.scene.scene]}, đến hết giờ chơi`;
  if (c.control === 'MANUAL') return `Quản lý giữ cố định ${c.manualLevel}%`;
  return 'Tự động theo lịch, trời và hoạt động';
};
const HOLD_OPTIONS = [15, 30, 60, 120];
const fmt = (n, d = 2) => Number(n).toFixed(d).replace('.', ',');
// Điện năng tính theo Wh: dưới 1 kWh hiện Wh cho dễ đọc
const energyText = (wh) => (wh >= 1000 ? `${fmt(wh / 1000)} kWh` : `${Math.round(wh)} Wh`);
// Điện ngoài giờ chơi (đèn dẫn đường, lễ tân bật) nói riêng để người xem biết đủ đã dùng bao nhiêu
const energyNote = (e) => {
  if (!e) return '';
  const play = e.savedPercent === null ? 'Hôm nay chưa có giờ chơi nào' : `Dùng ${energyText(e.playKwh * 1000)}, bật 100% là ${energyText(e.baselineKwh * 1000)}`;
  return `${play}. Ngoài giờ chơi: ${energyText(e.outsideKwh * 1000)}`;
};

// Sân nhìn từ trên xuống, đèn chiếu sáng theo đúng độ sáng đang áp dụng
function CourtScene({ level, warning }) {
  const glow = level / 100;
  return (
    <div className={`court-scene ${warning ? 'court-warning' : ''}`} style={{ '--glow': glow }}>
      <svg viewBox="0 0 220 100" className="relative h-full w-full" aria-hidden="true">
        <rect x="10" y="10" width="200" height="80" rx="2" fill="#0f766e" fillOpacity={0.35 + glow * 0.5} stroke="#e2e8f0" strokeOpacity={0.3 + glow * 0.7} strokeWidth="2" />
        <path d="M78 10v80M142 10v80M10 50h68M142 50h68" stroke="#e2e8f0" strokeOpacity={0.3 + glow * 0.7} strokeWidth="1.5" fill="none" />
        <line x1="110" y1="6" x2="110" y2="94" stroke="#f8fafc" strokeOpacity={0.4 + glow * 0.6} strokeWidth="3" />
        {[[10, 10], [210, 10], [10, 90], [210, 90]].map(([cx, cy]) => (
          <g key={`${cx}-${cy}`}>
            <circle cx={cx} cy={cy} r={6 + glow * 26} fill="#fef9c3" fillOpacity={glow * 0.45} className="lamp-glow" />
            <circle cx={cx} cy={cy} r="4" fill={level > 0 ? '#fde047' : '#475569'} stroke="#0f172a" strokeWidth="1" />
          </g>
        ))}
      </svg>
    </div>
  );
}

function Gauge({ level }) {
  const r = 34;
  const length = 2 * Math.PI * r;
  return (
    <div className="relative h-24 w-24 shrink-0">
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="40" cy="40" r={r} fill="none" stroke="#e2e8f0" strokeWidth="7" />
        <circle cx="40" cy="40" r={r} fill="none" stroke="url(#gauge)" strokeWidth="7" strokeLinecap="round" strokeDasharray={length} strokeDashoffset={length * (1 - level / 100)} className="gauge-arc" />
        <defs><linearGradient id="gauge"><stop offset="0" stopColor="#0f766e" /><stop offset="1" stopColor="#bef264" /></linearGradient></defs>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-black italic">{level}%</span>
        <span className="text-[10px] text-slate-600">độ sáng</span>
      </div>
    </div>
  );
}

function Slider({ label, value, min, max, step, disabled, onChange, suffix }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="flex justify-between"><span className="text-slate-600">{label}</span><span className="font-semibold">{value}{suffix}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} className="accent-teal-700 disabled:opacity-50" />
    </label>
  );
}

// Tìm đèn Yeelight trong mạng nội bộ để chọn, khỏi phải tự dò địa chỉ IP
function BulbFinder({ venueQuery, onPick }) {
  const [state, setState] = useState(null); // null: chưa tìm, 'loading', hoặc danh sách đèn
  const [error, setError] = useState('');
  async function find() {
    setState('loading');
    setError('');
    try { setState((await api(`/lighting/discover${venueQuery}`)).bulbs); } catch (e) { setError(e.message); setState(null); }
  }
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="self-start text-xs font-semibold text-teal-700 hover:underline disabled:opacity-50" disabled={state === 'loading'} onClick={find}>
        {state === 'loading' ? 'Đang tìm đèn trong mạng…' : 'Tìm đèn trong mạng'}
      </button>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {Array.isArray(state) && (state.length === 0 ? (
        <p className="text-xs text-amber-700">Không thấy đèn nào. Kiểm tra đèn đã bật điều khiển trong mạng (mục LAN Control của ứng dụng Yeelight) và máy chạy website dùng chung Wi-Fi với đèn.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {state.map((b) => (
            <button key={b.ip} type="button" onClick={() => onPick(b.ip)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-left text-xs hover:border-teal-700">
              <span className="font-semibold">{b.ip}</span> · {b.name || b.model || 'Yeelight'} · {b.power === 'on' ? `bật ${b.bright}%` : 'tắt'}
              {b.assignedTo && <span className="block text-slate-600">Đang gán: {b.assignedTo}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function CourtCard({ court, canControl, canOperate, selected, onSelect, onSensor, onMode, onBulb, onScene, venueQuery }) {
  const [tone, label] = STATE[court.state];
  const [draft, setDraft] = useState(null);
  const [ip, setIp] = useState(court.bulb?.ip ?? '');
  const [hold, setHold] = useState(60);
  const timer = useRef(null);
  useEffect(() => { setIp(court.bulb?.ip ?? ''); }, [court.bulb?.ip]);
  const lux = draft?.lux ?? court.inputs.lux;
  const activity = draft?.activity ?? court.inputs.activity;
  const maintenance = court.state === 'MAINTENANCE';
  const scene = court.scene?.scene;

  // Gửi số đo sau khi người dùng ngừng kéo một chút, tránh gọi API theo từng pixel
  function change(key, value) {
    const next = { lux, activity, ...draft, [key]: value };
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onSensor(court.courtId, { [key]: value }).finally(() => setDraft(null)), 250);
  }

  return (
    <Card className={`flex flex-col gap-4 p-4 transition ${selected ? 'ring-2 ring-teal-700' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-bold">{court.courtName}</h3>
          <p className="text-xs text-slate-600">{court.booking ? `${court.booking.start}–${court.booking.end} · ${court.booking.customer}${court.booking.checkedIn ? ' · đã nhận sân' : ''}` : court.courtType === 'INDOOR' ? 'Trong nhà' : 'Ngoài trời'}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge tone={tone}>{label}</Badge>
          {court.endingSoon && <Badge tone="amber">Sắp hết giờ, đèn dịu báo khách</Badge>}
          {court.manualLimited && <Badge tone="amber">Giữ sáng cho khách</Badge>}
        </div>
      </div>
      <div className="flex items-center gap-4">
        <div className="h-24 min-w-0 flex-1"><CourtScene level={court.level} warning={court.warning} /></div>
        <Gauge level={court.level} />
      </div>
      <p className="-mt-1 text-xs text-slate-600"><b className="text-slate-800">{controlText(court)}</b>{court.why && court.control !== 'SAFETY' && scene !== 'OFF' ? ` · ${court.why}` : ''}</p>

      {court.warning && (
        <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="text-sm font-semibold text-red-800">Có người trên sân nhưng chưa có đơn</p>
          {canOperate && (
            <div className="flex flex-wrap gap-2">
              <Link to="/pos" className="inline-flex items-center rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-teal-800">Tạo đơn tại quầy</Link>
              <Button kind="secondary" className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'PLAY', 60)}>Bật cho khách 60 phút</Button>
              <Button kind="ghost" className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'OFF', 15)}>Tắt đèn</Button>
            </div>
          )}
        </div>
      )}

      {canOperate && !maintenance && (
        <div className="flex flex-col gap-2 border-t border-slate-200 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button kind={scene === 'PLAY' && court.control === 'STAFF' ? 'primary' : 'secondary'} className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'PLAY', hold)}>Bật sáng</Button>
            <Button kind={scene === 'OFF' && court.control === 'STAFF' ? 'primary' : 'secondary'} className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'OFF', hold)}>Tắt</Button>
            <Button kind={scene === 'REST' && court.control === 'STAFF' ? 'primary' : 'secondary'} className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'REST', 15)}>Dọn sân 15 phút</Button>
            {court.scene && <Button kind="ghost" className="px-3 py-1.5 text-sm" onClick={() => onScene(court, 'AUTO')}>Về tự động</Button>}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            Bật, tắt giữ trong
            <select value={hold} onChange={(e) => setHold(Number(e.target.value))} className="rounded-md border border-slate-200 px-1.5 py-0.5 text-xs">
              {HOLD_OPTIONS.map((m) => <option key={m} value={m}>{m} phút</option>)}
            </select>
            rồi tự về tự động
          </label>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <Button kind={selected ? 'primary' : 'secondary'} className="px-3 py-1.5 text-sm" onClick={() => onSelect(court.courtId)}>Vì sao sáng mức này?</Button>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-600">
          <span className={`h-2 w-2 rounded-full ${!court.bulb ? 'bg-slate-300' : court.bulb.online ? 'bg-green-500' : court.bulb.online === false ? 'bg-red-500' : 'bg-amber-400'}`} />
          {!court.bulb ? 'Chưa gán đèn' : court.bulb.blocked ? 'Địa chỉ đèn đã đổi' : court.bulb.online ? `Đèn ${court.bulb.ip}` : court.bulb.online === false ? 'Đèn mất kết nối' : 'Đang chờ đèn'}
        </span>
      </div>

      {canControl && !maintenance && (
        <details className="rounded-lg border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">Mô phỏng cảm biến (chỉ để trình diễn)</summary>
          <div className="mt-3 flex flex-col gap-3">
            <Slider label={`Ánh sáng môi trường (${SOURCE[court.inputs.luxSource]})`} value={lux} min={0} max={1000} step={10} suffix=" lux" onChange={(v) => change('lux', v)} />
            <Slider label={`Mức hoạt động (${SOURCE[court.inputs.activitySource]})`} value={activity} min={0} max={10} step={0.5} suffix="/10" disabled={court.inputs.activitySource === 'SCENE'} onChange={(v) => change('activity', v)} />
            {court.inputs.activitySource !== 'CHECKIN' && court.inputs.activitySource !== 'SCENE' && (
              <button type="button" className="self-start text-xs font-semibold text-teal-700 hover:underline" onClick={() => onSensor(court.courtId, { activity: null })}>Tính theo lúc khách nhận sân thay cho cảm biến</button>
            )}
          </div>
        </details>
      )}
      {canControl && (
        <details className="rounded-lg border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">Cài đặt đèn</summary>
          <div className="mt-3 flex flex-col gap-3">
            {!maintenance && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-slate-600">{court.mode === 'MANUAL' ? `Đang giữ cố định ${court.manualLevel}%` : 'Không giữ cố định'}</span>
                <Button kind="ghost" className="px-3 py-1.5 text-sm" onClick={() => onMode(court)}>{court.mode === 'AUTO' ? 'Giữ cố định độ sáng' : 'Bỏ giữ cố định'}</Button>
              </div>
            )}
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); onBulb(court, ip.trim() || null); }}>
              <Input label="Địa chỉ đèn trong mạng" placeholder="VD 192.168.1.50" value={ip} onChange={(e) => setIp(e.target.value)} className="flex-1" />
              <Button kind="secondary" type="submit" className="h-11">Lưu</Button>
            </form>
            {court.bulb && (
              <p className="text-xs text-slate-600">
                {court.bulb.id
                  ? <>Mã bóng <b>{court.bulb.id}</b>: router đổi IP thì hệ thống vẫn nhận ra đúng bóng và tự cập nhật địa chỉ.</>
                  : 'Chưa có mã bóng (địa chỉ nhập tay). Chọn đèn từ nút Tìm đèn trong mạng để hệ thống theo kịp khi router đổi IP.'}
              </p>
            )}
            <BulbFinder venueQuery={venueQuery} onPick={setIp} />
          </div>
        </details>
      )}
      {court.bulb?.error && <p className="text-xs text-red-700">{court.bulb.error}</p>}
    </Card>
  );
}

// Quản lý đặt chính sách một lần, không phải đứng ở sảnh chỉnh đèn từng sân
function PolicyCard({ policy, onChange }) {
  return (
    <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h2 className="font-bold">Khách tự điều khiển đèn sân của mình</h2>
        <p className="text-sm text-slate-600">Khách đã nhận sân chọn cảnh Thi đấu, Khởi động / nghỉ hoặc Tắt ngay trên vé, chỉ trong giờ chơi của mình. Ưu tiên: bảo trì &gt; lễ tân &gt; khách &gt; tự động.</p>
      </div>
      <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-teal-700" checked={policy.customerControl} onChange={(e) => onChange(e.target.checked)} />
        {policy.customerControl ? 'Đang cho phép' : 'Đang tắt'}
      </label>
    </Card>
  );
}

const ruleText = (r, variables) => {
  const part = (name, key) => (key === '*' ? null : `${variables[name].label.toLowerCase()} ${variables[name].sets[key].label}`);
  return [part('lux', r.lux), part('activity', r.activity)].filter(Boolean).join(' VÀ ');
};

function Inference({ court, model }) {
  const v = model.variables;
  if (court.state === 'MAINTENANCE') return <Card><p className="text-slate-600">{court.courtName} đang bảo trì nên đèn luôn tắt, không tính độ sáng.</p></Card>;
  // Cảnh Tắt do khách hoặc lễ tân chọn: không chạy logic mờ nên không có bước suy luận để giải thích
  if (!court.memberships) return <Card><p className="text-slate-600">{court.courtName} đang tắt đèn: {controlText(court).toLowerCase()}. Hết thời hạn cảnh này, đèn tự về tính theo logic mờ.</p></Card>;
  const rules = model.rules[court.ruleSet ?? court.state];
  return (
    <Card className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">Vì sao {court.courtName} sáng {court.level}%</h2>
        <p className="text-sm text-slate-600">Tình trạng sân: <b className="text-slate-900">{STATE[court.state][1]}</b></p>
      </div>
      <details className="rounded-lg border border-slate-200 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-slate-700">Cách tính chi tiết (logic mờ Mamdani)</summary>
        <p className="mt-2 text-xs text-slate-600">Giao lấy nhỏ nhất, hợp lấy lớn nhất, giải mờ bằng trọng tâm.</p>
      <div className="mt-3 grid gap-6 lg:grid-cols-3">
        <FuzzyChart variable={v.lux} value={court.inputs.lux} degrees={court.memberships.lux} />
        <FuzzyChart variable={v.activity} value={court.inputs.activity} degrees={court.memberships.activity} />
        <FuzzyChart variable={v.level} curve={court.curve} centroid={court.centroid} />
      </div>
      </details>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="text-xs text-slate-600"><tr>{['Khi', 'Đèn nên', 'Mức áp dụng', 'Giải thích'].map((h) => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {rules.map((r, i) => {
              const fired = court.fired.find((f) => f.lux === r.lux && f.activity === r.activity);
              return (
                <tr key={i} className={`border-t border-slate-200 ${fired ? 'bg-lime-50 font-medium' : 'text-slate-500'}`}>
                  <td className="px-3 py-2">NẾU {ruleText(r, v) || 'mọi trường hợp'}</td>
                  <td className="px-3 py-2">{v.level.sets[r.level].label}</td>
                  <td className="px-3 py-2">{fired ? <span className="inline-flex items-center gap-2"><span className="h-1.5 rounded bg-teal-700" style={{ width: `${fired.strength * 48}px` }} />{fmt(fired.strength)}</span> : '0'}</td>
                  <td className="px-3 py-2 text-slate-600">{r.note}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
        Độ sáng tính được: <b>{fmt(court.centroid, 1)}%</b>{court.centroid < model.offThreshold ? ` (dưới ngưỡng ${model.offThreshold}% nên tắt hẳn)` : ''}
        {court.scene && <> · {controlText(court).toLowerCase()}{court.scene.scene === 'OFF' ? ' nên đèn tắt' : ', cảnh thay cho mức hoạt động khi tính'}</>}
        {court.control === 'MANUAL'
          ? court.manualLimited
            ? <> · giữ cố định {court.manualLevel}% thấp hơn mức cần khi đang có khách chơi, nên đèn giữ <b>{court.level}%</b> (giữ cố định chỉ tăng sáng được)</>
            : <> · đang giữ cố định nên đèn dùng <b>{court.level}%</b></>
          : <> → đèn sáng <b>{court.level}%</b></>}
        {court.endingSoon && <> (sắp hết giờ nên dịu còn 60% để báo khách)</>}
      </p>
    </Card>
  );
}

// Chiếu sáng thông minh: điều khiển mờ theo ánh sáng môi trường, mức hoạt động và lịch đặt sân
export default function Lighting() {
  const scope = useVenueScope();
  const { can } = useAuth();
  const { notify, confirm } = useFeedback();
  const canControl = can('lighting.control');
  const canOperate = canControl || can('lighting.operate');
  const [data, setData] = useState(null);
  const [model, setModel] = useState(null);
  const [energy, setEnergy] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');

  const venueQuery = scope.isAdmin && scope.venueId ? `?venueId=${scope.venueId}` : '';
  const loadCourts = useCallback(() => {
    if (!scope.venueId) return;
    api(`/lighting${venueQuery}`).then((d) => { setData(d); setSelected((id) => id ?? d.courts[0]?.courtId ?? null); setError(''); }).catch((e) => setError(e.message));
  }, [scope.venueId, venueQuery]);
  const loadAll = useCallback(() => {
    if (!scope.venueId) return;
    loadCourts();
    const today = todayVN();
    api(`/lighting/energy?from=${today}&to=${today}${venueQuery.replace('?', '&')}`).then(setEnergy).catch(() => {});
  }, [scope.venueId, venueQuery, loadCourts]);
  useEffect(() => { api('/lighting/model').then(setModel).catch((e) => setError(e.message)); }, []);
  // Tải đầy đủ 15 giây một lần, bỏ qua khi tab đang ẩn; quay lại tab thì tải ngay
  useEffect(() => {
    setSelected(null);
    loadAll();
    const timer = setInterval(() => { if (!document.hidden) loadAll(); }, 15000);
    const onVisible = () => { if (!document.hidden) loadAll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [loadAll]);
  // Cảm biến IoT có thể gửi số đo dồn dập: gom các thông báo trong 1,5 giây thành một lần tải danh sách sân
  const pending = useRef(null);
  const onChanged = useCallback(() => {
    if (pending.current || document.hidden) return;
    pending.current = setTimeout(() => { pending.current = null; loadCourts(); }, 1500);
  }, [loadCourts]);
  useEffect(() => () => clearTimeout(pending.current), []);
  useLightingWatch(scope.venueId, onChanged);

  // Thao tác ghi trả lại danh sách sân; chính sách chỉ có khi đọc danh sách thì giữ lại cái cũ
  const apply = (promise, ok) => promise.then((d) => { setData((prev) => ({ ...d, policy: d.policy ?? prev?.policy })); if (ok) notify.success(ok); }).catch((e) => notify.error(e.message));
  const onScene = (court, scene, minutes) => apply(
    api(`/lighting/courts/${court.courtId}/scene`, { method: 'PUT', body: scene === 'AUTO' ? { scene } : { scene, minutes } }),
    scene === 'AUTO' ? `${court.courtName} về tự động` : `${court.courtName}: ${SCENE[scene].toLowerCase()} trong ${minutes} phút, sau đó tự về tự động`,
  );
  const onPolicy = (customerControl) => apply(
    api('/lighting/policy', { method: 'PUT', body: { venueId: scope.venueId, customerControl } }),
    customerControl ? 'Khách đã nhận sân được tự điều khiển đèn' : 'Chỉ lễ tân và quản lý điều chỉnh đèn',
  );
  const onSensor = (courtId, body) => apply(api(`/lighting/courts/${courtId}/sensor`, { method: 'PUT', body }));
  async function onMode(court) {
    if (court.mode === 'MANUAL') return apply(api(`/lighting/courts/${court.courtId}/mode`, { method: 'PUT', body: { mode: 'AUTO' } }), `${court.courtName} bỏ giữ cố định`);
    const value = await confirm({
      title: `Giữ cố định độ sáng ${court.courtName}?`,
      message: 'Dùng cho sự kiện, giải đấu. Đèn giữ mức này cho tới khi bỏ giữ cố định; khách và lễ tân chọn cảnh vẫn được ưu tiên hơn.',
      confirmText: 'Giữ cố định',
      input: { label: 'Độ sáng (%)', type: 'number', defaultValue: String(court.level), validate: (v) => (Number.isInteger(Number(v)) && v >= 0 && v <= 100 ? '' : 'Nhập số nguyên từ 0 đến 100') },
    });
    if (value) apply(api(`/lighting/courts/${court.courtId}/mode`, { method: 'PUT', body: { mode: 'MANUAL', manualLevel: Number(value) } }), `${court.courtName} giữ cố định ${value}%`);
    return undefined;
  }
  const onBulb = (court, ip) => apply(api(`/lighting/courts/${court.courtId}/bulb`, { method: 'PUT', body: { ip } }), ip ? `Đã gán đèn ${ip} cho ${court.courtName}` : `Đã gỡ đèn khỏi ${court.courtName}`);

  const court = useMemo(() => data?.courts.find((c) => c.courtId === selected), [data, selected]);
  const lit = data?.courts.filter((c) => c.level > 0).length ?? 0;
  const warnings = data?.courts.filter((c) => c.warning).length ?? 0;

  return (
    <div>
      <PageHeader title="Chiếu sáng thông minh" subtitle="Đèn tự sáng vừa đủ theo lịch đặt, ánh sáng trời và hoạt động trên sân. Khách tự chọn cảnh trong giờ chơi, lễ tân bật tắt nhanh có thời hạn." scope={scope} />
      <Alert>{error}</Alert>
      {!data || !model ? <Spinner /> : (
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Điện tiết kiệm giờ chơi" value={Math.round((energy?.savedKwh ?? 0) * 1000)} format={energyText} note={energy ? `Hôm nay, so với bật 100% suốt giờ chơi (${energy.watts} W/sân)` : ''} icon="bulb" tone="teal" />
            <StatCard label="Tỷ lệ tiết kiệm giờ chơi" value={Math.round((energy?.savedPercent ?? 0) * 10)} format={(n) => (energy?.savedPercent == null ? 'Chưa có' : `${fmt(n / 10, 1)}%`)} note={energyNote(energy)} icon="chart" tone="lime" delay={80} />
            <StatCard label="Sân đang bật đèn" value={lit} format={(n) => `${n}/${data.courts.length}`} icon="court" tone="slate" delay={160} />
            <StatCard label="Cảnh báo có người" value={warnings} format={(n) => `${n} sân`} note="Có người trên sân khi không có đơn" icon="shield" tone={warnings ? 'amber' : 'white'} delay={240} />
          </div>
          {canControl && data.policy && <PolicyCard policy={data.policy} onChange={onPolicy} />}
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
            {data.courts.map((c) => (
              <CourtCard key={c.courtId} court={c} canControl={canControl} canOperate={canOperate} selected={c.courtId === selected} onSelect={setSelected} onSensor={onSensor} onMode={onMode} onBulb={onBulb} onScene={onScene} venueQuery={venueQuery} />
            ))}
          </div>
          {court && <Inference court={court} model={model} />}
        </div>
      )}
    </div>
  );
}
