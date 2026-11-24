import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useFeedback } from '../lib/feedback';
import { fullDate, todayVN } from '../lib/format';
import { Alert, Badge, Button, Card, Input, Spinner } from './ui';

// Ngày tính giá lễ: ngày lễ của nhà nước tự có, Admin thêm ngày sự kiện hoặc cho một ngày lễ tính giá thường
export default function PriceDays() {
  const { notify, confirm } = useFeedback();
  const [days, setDays] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ date: '', name: '' });
  useEffect(() => { api('/admin/price-days').then((d) => setDays(d.days)).catch((e) => setError(e.message)); }, []);

  async function run(action, message) {
    try { setDays((await action()).days); notify.success(message); } catch (e) { notify.error(e.message); }
  }
  const add = () => run(() => api('/admin/price-days', { method: 'PUT', body: { ...form, holidayPrice: true } }), 'Đã thêm ngày tính giá lễ').then(() => setForm({ date: '', name: '' }));
  async function toggle(d) {
    const ok = await confirm({ title: d.holidayPrice ? 'Tính giá thường cho ngày lễ này?' : 'Tính lại giá lễ?', message: `${d.name}, ${fullDate(d.date)}. Đơn đã đặt giữ nguyên giá.`, confirmText: 'Đồng ý' });
    if (ok) run(() => (d.holidayPrice ? api('/admin/price-days', { method: 'PUT', body: { date: d.date, name: d.name, holidayPrice: false } }) : api(`/admin/price-days/${d.date}`, { method: 'DELETE' })), 'Đã đổi cách tính giá');
  }
  const remove = (d) => run(() => api(`/admin/price-days/${d.date}`, { method: 'DELETE' }), 'Đã bỏ ngày này');

  return (
    <Card className="mt-6 p-0">
      <div className="p-5 pb-3">
        <h2 className="text-lg font-semibold">Ngày tính giá lễ</h2>
        <p className="text-sm text-slate-600">Ngày lễ tính bằng giá cuối tuần. Ngày lễ của nhà nước tự cập nhật, bạn chỉ thêm ngày sự kiện riêng như giải đấu.</p>
      </div>
      <Alert>{error}</Alert>
      {!days ? !error && <Spinner /> : days.map((d) => (
        <div key={d.date} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-2 text-sm">
          <span><b>{fullDate(d.date)}</b> · {d.name}</span>
          <span className="flex items-center gap-2">
            <Badge tone={d.holidayPrice ? 'amber' : 'slate'}>{d.holidayPrice ? 'Giá lễ' : 'Giá thường'}</Badge>
            {d.weekend && d.legal ? <span className="text-xs text-slate-500">cuối tuần</span> : d.legal ? <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => toggle(d)}>{d.holidayPrice ? 'Tính giá thường' : 'Tính giá lễ'}</Button> : <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => remove(d)}>Bỏ</Button>}
          </span>
        </div>
      ))}
      <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 p-5">
        <Input label="Ngày" type="date" min={todayVN()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <Input label="Tên ngày" placeholder="VD: Giải pickleball mở rộng" className="min-w-0 flex-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Button onClick={add} disabled={!form.date || !form.name.trim()}>Thêm ngày</Button>
      </div>
    </Card>
  );
}
