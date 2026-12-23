import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useFeedback } from '../lib/feedback';
import { fullDate, todayVN } from '../lib/format';
import { Alert, Badge, Button, Card, Input, Modal, Select, Spinner } from './ui';

// Sửa một ngày: ngày tự thêm đổi được tên và ngày; ngày lễ nhà nước đổi được tên và cách tính giá
function EditDay({ day, onSave, onClose }) {
  const [form, setForm] = useState({ date: day.date, name: day.name, holidayPrice: day.holidayPrice });
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const changed = form.date !== day.date || form.name.trim() !== day.name || form.holidayPrice !== day.holidayPrice;
  async function submit() { setSaving(true); await onSave({ ...form, name: form.name.trim() }); setSaving(false); }
  return (
    <Modal title="Sửa ngày tính giá lễ" onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>Đóng</Button><Button onClick={submit} loading={saving} disabled={!changed || !form.date || !form.name.trim()}>Lưu thay đổi</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Tên ngày" className="sm:col-span-2" maxLength={150} value={form.name} onChange={set('name')} />
        {day.legal
          ? <div className="flex flex-col gap-1"><span className="text-sm text-slate-600">Ngày</span><span className="flex h-11 items-center font-semibold">{fullDate(day.date)}</span></div>
          : <Input label="Ngày" type="date" min={todayVN()} value={form.date} onChange={set('date')} />}
        {day.legal && !day.weekend && (
          <Select label="Cách tính giá" value={form.holidayPrice ? '1' : '0'} onChange={(e) => setForm({ ...form, holidayPrice: e.target.value === '1' })}>
            <option value="1">Giá lễ (bằng giá cuối tuần)</option>
            <option value="0">Giá thường</option>
          </Select>
        )}
      </div>
      <p className="mt-3 text-sm text-slate-600">
        {day.legal && 'Ngày lễ của nhà nước không đổi ngày được. Lương ngày lễ của nhân viên không đổi. '}
        {day.legal && day.weekend && 'Ngày này là cuối tuần nên luôn tính giá cuối tuần. '}
        Đơn đã đặt giữ nguyên giá.
      </p>
    </Modal>
  );
}

// Ngày tính giá lễ: ngày lễ của nhà nước tự có, Admin thêm ngày sự kiện cho một ngày lễ tính giá thường, hoặc xóa khỏi danh sách
export default function PriceDays() {
  const { notify, confirm } = useFeedback();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ date: '', name: '' });
  const [editing, setEditing] = useState(null);
  useEffect(() => { api('/admin/price-days').then((d) => setData(d)).catch((e) => setError(e.message)); }, []);

  async function run(action, message) {
    try { setData(await action()); notify.success(message); return true; } catch (e) { notify.error(e.message); return false; }
  }
  const add = () => run(() => api('/admin/price-days', { method: 'PUT', body: { ...form, holidayPrice: true } }), 'Đã thêm ngày tính giá lễ').then(() => setForm({ date: '', name: '' }));
  async function toggle(d) {
    const ok = await confirm({ title: d.holidayPrice ? 'Tính giá thường cho ngày lễ này?' : 'Tính lại giá lễ?', message: `${d.name}, ${fullDate(d.date)}. Đơn đã đặt giữ nguyên giá.`, confirmText: 'Đồng ý' });
    if (ok) run(() => api(`/admin/price-days/${d.date}`, { method: 'PATCH', body: { name: d.name, holidayPrice: !d.holidayPrice } }), 'Đã đổi cách tính giá');
  }
  const saveEdit = async (body) => { if (await run(() => api(`/admin/price-days/${editing.date}`, { method: 'PATCH', body }), `Đã lưu ${body.name}`)) setEditing(null); };
  async function remove(d) {
    const effect = d.weekend ? 'Ngày này là cuối tuần nên giá sân không đổi.' : 'Sân sẽ tính giá ngày thường. Đơn đã đặt giữ nguyên giá.';
    const ok = await confirm({
      title: `Xóa ${d.name}?`, tone: 'danger', confirmText: 'Xóa ngày', details: [['Ngày', fullDate(d.date)]],
      message: d.legal ? `${effect} Lương ngày lễ của nhân viên không đổi. Khôi phục được ở cuối danh sách.` : effect,
    });
    if (ok) run(() => (d.legal ? api(`/admin/price-days/${d.date}/hide`, { method: 'POST' }) : api(`/admin/price-days/${d.date}`, { method: 'DELETE' })), `Đã xóa ${d.name}`);
  }
  const restore = (d) => run(() => api(`/admin/price-days/${d.date}`, { method: 'DELETE' }), `Đã khôi phục ${d.name}, tính giá lễ`);

  return (
    <Card className="mt-6 p-0">
      <div className="p-5 pb-3">
        <h2 className="text-lg font-semibold">Ngày tính giá lễ</h2>
        <p className="text-sm text-slate-600">Ngày lễ tính bằng giá cuối tuần. Ngày lễ của nhà nước tự cập nhật, bạn thêm ngày sự kiện riêng như giải đấu, sửa hoặc xóa ngày trong danh sách.</p>
      </div>
      <Alert>{error}</Alert>
      {!data ? !error && <Spinner /> : data.days.map((d) => (
        <div key={d.date} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-2 text-sm">
          <span><b>{fullDate(d.date)}</b> · {d.name}</span>
          <span className="flex flex-wrap items-center gap-x-2">
            <Badge tone={d.holidayPrice ? 'amber' : 'slate'}>{d.holidayPrice ? 'Giá lễ' : 'Giá thường'}</Badge>
            {d.weekend && <span className="text-xs text-slate-500">cuối tuần</span>}
            {d.legal && !d.weekend && <Button kind="ghost" className="px-3! py-1 text-sm max-sm:hidden!" onClick={() => toggle(d)}>{d.holidayPrice ? 'Tính giá thường' : 'Tính giá lễ'}</Button>}
            <Button kind="ghost" className="px-3! py-1 text-sm" onClick={() => setEditing(d)} aria-label={`Sửa ${d.name} ${fullDate(d.date)}`}>Sửa</Button>
            <Button kind="ghost" className="px-3! py-1 text-sm text-red-700! hover:bg-red-50!" onClick={() => remove(d)} aria-label={`Xóa ${d.name} ${fullDate(d.date)}`}>Xóa</Button>
          </span>
        </div>
      ))}
      {data?.days.length === 0 && <p className="border-t border-slate-200 px-5 py-4 text-sm text-slate-600">Chưa có ngày nào tính giá lễ.</p>}
      {data?.removed.length > 0 && (
        <details className="border-t border-slate-200 px-5 py-3 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-600">Ngày lễ đã xóa ({data.removed.length})</summary>
          {data.removed.map((d) => (
            <div key={d.date} className="flex flex-wrap items-center justify-between gap-2 py-1 text-slate-600">
              <span>{fullDate(d.date)} · {d.name}</span>
              <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => restore(d)} aria-label={`Khôi phục ${d.name} ${fullDate(d.date)}`}>Khôi phục</Button>
            </div>
          ))}
        </details>
      )}
      <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 p-5">
        <Input label="Ngày" type="date" min={todayVN()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <Input label="Tên ngày" placeholder="VD: Giải pickleball mở rộng" className="min-w-0 flex-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Button onClick={add} disabled={!form.date || !form.name.trim()}>Thêm ngày</Button>
      </div>
      {editing && <EditDay key={editing.date} day={editing} onSave={saveEdit} onClose={() => setEditing(null)} />}
    </Card>
  );
}
