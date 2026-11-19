import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Bar } from 'react-chartjs-2';
import { BarElement, CategoryScale, Chart as ChartJS, Legend as ChartLegend, LinearScale, LineElement, PointElement, Tooltip } from 'chart.js';
import { api, uploadImage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { dayMonth, vnd } from '../../lib/format';
import StatCard from '../../components/StatCard';
import ReviewForm from '../../components/ReviewForm';
import { StarDisplay } from '../../components/Stars';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Input, Spinner } from '../../components/ui';

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, Tooltip, ChartLegend);

const REVIEW_STATUS = { VISIBLE: ['green', 'Đang hiển thị'], PENDING_REVIEW: ['amber', 'Đang được xem lại'], HIDDEN: ['slate', 'Đã ẩn'] };
const monthLabel = (m) => `T${Number(m.slice(5, 7))}/${m.slice(2, 4)}`;

function Avatar({ user, size = 'h-24 w-24' }) {
  if (user.avatarUrl) return <img src={user.avatarUrl} alt={`Ảnh đại diện của ${user.fullName}`} className={`${size} rounded-full object-cover ring-4 ring-white`} />;
  return <span className={`${size} flex items-center justify-center rounded-full bg-gradient-to-br from-teal-700 to-lime-400 text-3xl font-bold text-white ring-4 ring-white`} aria-hidden="true">{user.fullName.slice(0, 1)}</span>;
}

function ActivityChart({ months }) {
  const data = {
    labels: months.map((m) => monthLabel(m.month)),
    datasets: [
      { type: 'bar', label: 'Số lần đặt', data: months.map((m) => m.bookings), backgroundColor: 'rgba(15, 118, 110, 0.8)', borderRadius: 6, yAxisID: 'y' },
      { type: 'line', label: 'Giờ chơi', data: months.map((m) => m.hours), borderColor: '#84cc16', backgroundColor: '#84cc16', tension: 0.35, yAxisID: 'y1' },
    ],
  };
  const options = {
    responsive: true, maintainAspectRatio: false,
    plugins: { legend: { position: 'bottom' } },
    scales: {
      y: { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Lần đặt' } },
      y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'Giờ' } },
    },
  };
  return <div className="h-64"><Bar data={data} options={options} aria-label="Biểu đồ số lần đặt và giờ chơi 12 tháng gần nhất" role="img" /></div>;
}

// Trang cá nhân của thành viên: thông tin, ảnh đại diện, thống kê chơi, sân yêu thích, đánh giá
export default function Account() {
  const { refresh } = useAuth();
  const { notify, confirm } = useFeedback();
  const [data, setData] = useState(null);
  const [mine, setMine] = useState([]);
  const [pending, setPending] = useState([]);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef(null);

  const load = useCallback(() => {
    api('/account/profile').then((d) => { setData(d); setForm({ fullName: d.user.fullName, phone: d.user.phone }); }).catch((e) => setError(e.message));
    api('/reviews/mine').then((d) => setMine(d.reviews)).catch(() => {});
    api('/reviews/pending?all=1').then((d) => setPending(d.pending)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/account/profile', { method: 'PATCH', body: form });
      notify.success('Đã lưu thông tin cá nhân');
      refresh?.(); load();
    } catch (err) { notify.error(err.message); } finally { setBusy(false); }
  }

  async function onAvatar(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) { notify.error('Ảnh tối đa 4 MB'); return; }
    try { await uploadImage('/account/avatar', f); notify.success('Đã đổi ảnh đại diện'); refresh?.(); load(); } catch (err) { notify.error(err.message); }
  }

  async function removeAvatar() {
    if (!(await confirm({ title: 'Gỡ ảnh đại diện?', message: 'Trang cá nhân sẽ hiện chữ cái đầu tên của bạn.', confirmText: 'Gỡ ảnh', tone: 'warning' }))) return;
    try { await api('/account/avatar', { method: 'DELETE' }); refresh?.(); load(); } catch (err) { notify.error(err.message); }
  }

  async function unfavorite(f) {
    try { const d = await api(`/account/favorites/${f.courtId}`, { method: 'DELETE' }); setData({ ...data, favorites: d.favorites }); notify.info(`Đã bỏ ${f.courtName.replace(/\s*\(.*\)/, '')} khỏi sân yêu thích`); } catch (err) { notify.error(err.message); }
  }

  if (!data) return error ? <Alert>{error}</Alert> : <Spinner />;
  const { user, stats, favorites } = data;
  return (
    <div className="flex flex-col gap-6">
      <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-teal-900 to-teal-700 p-6 text-white">
        <div className="flex flex-wrap items-center gap-5">
          <div className="relative">
            <Avatar user={user} />
            <button type="button" onClick={() => file.current?.click()} className="absolute -bottom-1 -right-1 rounded-full bg-lime-300 px-2 py-1 text-xs font-semibold text-slate-900 shadow" aria-label="Đổi ảnh đại diện">Đổi ảnh</button>
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={onAvatar} />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="sport-title text-3xl">{user.fullName}</h1>
            <p className="text-sm text-teal-50">{user.email} · {user.phone}</p>
            <p className="mt-1 text-xs text-teal-100">Thành viên từ {new Date(user.createdAt).toLocaleDateString('vi-VN')}</p>
            {user.avatarUrl && <button type="button" onClick={removeAvatar} className="mt-1 text-xs text-teal-100 underline">Gỡ ảnh đại diện</button>}
          </div>
          {stats?.favoriteVenue && <div className="rounded-xl bg-white/10 px-4 py-3 text-sm backdrop-blur"><p className="text-teal-100">Hay chơi ở</p><p className="font-semibold">{stats.favoriteVenue.name}</p></div>}
        </div>
      </section>

      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Lần đặt đã thanh toán" value={stats.bookings} icon="ticket" tone="teal" note={`${stats.upcoming} buổi sắp tới`} />
          <StatCard label="Buổi đã chơi" value={stats.played} icon="court" tone="slate" delay={80} />
          <StatCard label="Giờ trên sân" value={stats.hours} format={(n) => `${Number(n).toLocaleString('vi-VN')} giờ`} icon="clock" tone="lime" delay={160} />
          <StatCard label="Tổng chi tiêu" value={stats.spent} format={vnd} icon="wallet" tone="white" delay={240} />
        </div>
      )}

      {pending.length > 0 && (
        <Card className="flex flex-col gap-4">
          <div className="flex items-center gap-2"><Icon name="star" className="h-5 w-5 text-amber-500" /><h2 className="text-xl font-semibold">Chờ bạn đánh giá</h2></div>
          <div className="grid gap-4 lg:grid-cols-2">
            {pending.map((p) => (
              <div key={p.bookingCode} className="rounded-xl border border-slate-200 p-4">
                <ReviewForm item={p} onDone={() => { setPending((list) => list.filter((x) => x.bookingCode !== p.bookingCode)); load(); }} />
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        {stats && (
          <Card>
            <h2 className="mb-3 text-xl font-semibold">Hoạt động 12 tháng</h2>
            {stats.months.some((m) => m.bookings) ? <ActivityChart months={stats.months} /> : <p className="py-10 text-center text-slate-600">Chưa có buổi chơi nào. <Link to="/dat-san" className="font-semibold text-teal-700">Đặt sân ngay</Link></p>}
          </Card>
        )}
        <Card className="flex flex-col gap-3">
          <div className="flex items-center gap-2"><Icon name="heart" className="h-5 w-5 text-rose-600" /><h2 className="text-xl font-semibold">Sân yêu thích</h2></div>
          {favorites.length === 0 ? (
            <p className="text-sm text-slate-600">Bấm hình trái tim cạnh tên sân trên trang <Link to="/dat-san" className="font-semibold text-teal-700">Đặt sân</Link> để lưu sân hay chơi.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-200">
              {favorites.map((f) => (
                <li key={f.courtId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="font-semibold">{f.courtName.replace(/\s*\(.*\)/, '')} <span className="text-xs font-normal text-slate-600">{f.courtType === 'INDOOR' ? 'Trong nhà' : 'Ngoài trời'}</span></p>
                    <p className="truncate text-xs text-slate-600">{f.venueName}{!f.available && ' · đang tạm đóng'}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {f.available && <Link to={`/dat-san?venue=${f.venueId}&court=${f.courtId}`} className="rounded-lg bg-teal-700 px-3 py-1 text-sm font-semibold text-white">Đặt</Link>}
                    <button type="button" onClick={() => unfavorite(f)} className="fav-btn fav-btn-on" aria-label={`Bỏ ${f.courtName} khỏi sân yêu thích`}><Icon name="heart" className="h-4 w-4 fill-current" /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr]">
        <Card>
          <h2 className="mb-3 text-xl font-semibold">Thông tin cá nhân</h2>
          <form onSubmit={save} className="flex flex-col gap-3">
            <Input label="Email (tên đăng nhập, không đổi)" value={user.email} disabled />
            <Input label="Họ và tên" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Số điện thoại" required inputMode="numeric" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={busy}>Lưu thông tin</Button>
              <Link to="/doi-mat-khau" className="text-sm font-semibold text-teal-700">Đổi mật khẩu</Link>
              <Link to="/lich-dat" className="text-sm font-semibold text-teal-700">Lịch sử đặt sân</Link>
            </div>
          </form>
        </Card>
        <Card>
          <h2 className="mb-3 text-xl font-semibold">Đánh giá của tôi</h2>
          {user.canReview === false && <Alert kind="warning">Tài khoản đang bị khóa quyền đánh giá do vi phạm tiêu chuẩn cộng đồng. Liên hệ cơ sở nếu bạn cần hỗ trợ.</Alert>}
          {mine.length === 0 ? <p className="text-sm text-slate-600">Bạn chưa viết đánh giá nào.</p> : (
            <ul className="flex flex-col divide-y divide-slate-200">
              {mine.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StarDisplay value={r.rating} />
                    <Badge tone={REVIEW_STATUS[r.status][0]}>{REVIEW_STATUS[r.status][1]}</Badge>
                  </div>
                  <p className="text-xs text-slate-600">{r.courtName?.replace(/\s*\(.*\)/, '')} · {r.venueName} · chơi ngày {dayMonth(r.playedOn)}</p>
                  {r.comment && <p className="text-sm">{r.comment}</p>}
                  {r.reply && <p className="rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900"><b>Cơ sở trả lời:</b> {r.reply}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
