import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import { vnd } from '../../lib/format';
import PageHeader from '../../components/PageHeader';
import PriceDays from '../../components/PriceDays';
import { Alert, Button, Card, Spinner } from '../../components/ui';

// Tham số vận hành: Admin chỉnh giới hạn đặt sân, số người chơi và phụ thu, ca trực. Áp dụng ngay cho đơn mới
export default function Configs() {
  const { notify, confirm } = useFeedback();
  const [list, setList] = useState(null);
  const [draft, setDraft] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/admin/configs').then((d) => setList(d.configs)).catch((e) => setError(e.message)); }, []);

  const changes = Object.fromEntries(Object.entries(draft).filter(([k, v]) => list?.find((c) => c.key === k)?.value !== Number(v)));
  const value = (c) => draft[c.key] ?? c.value;

  async function save() {
    const rows = Object.entries(changes).map(([k, v]) => { const c = list.find((x) => x.key === k); return [c.label, `${c.value} → ${v} ${c.unit}`]; });
    if (!(await confirm({ title: 'Lưu quy tắc vận hành?', message: 'Áp dụng ngay cho các đơn đặt mới. Đơn đã đặt giữ nguyên số tiền đã chốt.', details: rows, confirmText: 'Lưu quy tắc', tone: 'warning' }))) return;
    setBusy(true); setError('');
    try {
      const d = await api('/admin/configs', { method: 'PUT', body: { changes: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, Number(v)])) } });
      setList(d.configs); setDraft({});
      notify.success('Đã lưu quy tắc vận hành');
    } catch (e) { setError(e.message); notify.error(e.message); } finally { setBusy(false); }
  }

  if (!list) return error ? <Alert>{error}</Alert> : <Spinner />;
  const groups = [...new Set(list.map((c) => c.group))];
  const v = (key) => Number(value(list.find((c) => c.key === key)));
  return (
    <div>
      <PageHeader title="Quy tắc vận hành" subtitle="Giới hạn đặt sân, số người chơi, ca trực" />
      <Alert>{error}</Alert>
      <div className="grid gap-6 lg:grid-cols-3">
        {groups.map((g) => (
          <Card key={g} className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">{g}</h2>
            {list.filter((c) => c.group === g).map((c) => (
              <label key={c.key} className="flex flex-col gap-1">
                <span className="text-sm font-medium text-slate-700">{c.label}</span>
                <span className="flex items-center gap-2">
                  <input type="number" min={c.min} max={c.max} step={c.step} value={value(c)} onChange={(e) => setDraft({ ...draft, [c.key]: e.target.value })} className={`h-10 w-32 rounded-lg border px-3 ${changes[c.key] !== undefined ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`} />
                  <span className="text-sm text-slate-600">{c.unit}</span>
                </span>
                <span className="text-xs text-slate-500">Từ {c.min} đến {c.max}{c.step > 1 ? `, bước ${c.step}` : ''}</span>
              </label>
            ))}
            {g === 'Người chơi' && (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Ví dụ: sân 2 giờ có 6 người → phụ thu {Math.max(0, 6 - v('INCLUDED_PLAYERS'))} người × {vnd(v('EXTRA_PLAYER_FEE_PER_HOUR'))} × 2 giờ = <b>{vnd(Math.max(0, Math.min(6, v('MAX_PLAYERS_PER_COURT')) - v('INCLUDED_PLAYERS')) * v('EXTRA_PLAYER_FEE_PER_HOUR') * 2)}</b>. Giá sân tính theo sân và giờ, không theo đầu người, nên phụ thu chỉ áp dụng cho người vượt mức đánh đôi.
              </p>
            )}
          </Card>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-3">
        <Button onClick={save} loading={busy} disabled={!Object.keys(changes).length}>Lưu {Object.keys(changes).length || ''} thay đổi</Button>
        {Object.keys(changes).length > 0 && <Button kind="ghost" onClick={() => setDraft({})}>Hoàn tác</Button>}
      </div>
      <PriceDays />
    </div>
  );
}
