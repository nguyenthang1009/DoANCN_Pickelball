import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import { vnd } from '../../lib/format';
import { Alert, Badge, Button, Card, Input, Modal, Spinner } from '../../components/ui';

// Công tắc bật/tắt lưu dạng số 1/0
const SWITCHES = ['PIT_WITHHOLDING'];
export const formatValue = (p) => (SWITCHES.includes(p.code) ? (p.value ? 'Bật' : 'Tắt') : p.unit === 'VND' ? vnd(p.value) : p.unit === 'BP' ? `${(p.value / 100).toLocaleString('vi-VN')}%` : String(p.value));
export const dmy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const GUARD = { FLOOR: 'Luật: ít nhất', CEILING: 'Luật: không quá' };

// Chỉnh tay một tham số: phải có căn cứ và lý do, không được trái mức sàn, trần
function OverrideEditor({ rule, today, onSave, onClose }) {
  const isSwitch = SWITCHES.includes(rule.code);
  const scale = rule.unit === 'BP' ? 100 : 1;
  const [form, setForm] = useState({ value: isSwitch ? (rule.value ? 0 : 1) : rule.value / scale, effectiveFrom: today, legalRef: '', reason: '' });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const ready = form.effectiveFrom && form.legalRef.trim() && (isSwitch || form.reason.trim());
  const save = () => onSave({ code: rule.code, value: Math.round(Number(form.value) * scale), effectiveFrom: form.effectiveFrom, legalRef: form.legalRef, reason: form.reason });
  return (
    <Modal title={rule.label} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>Đóng</Button><Button onClick={save} disabled={!ready}>{isSwitch ? 'Lưu' : 'Chỉnh tay'}</Button></>}>
      <div className="flex flex-col gap-3">
        {!isSwitch && <Alert kind="warning">Số chuẩn theo gói quy định là <b>{formatValue({ ...rule, value: rule.standard })}</b>. {rule.guard === 'FLOOR' ? 'Chỉ đặt được cao hơn.' : rule.guard === 'CEILING' ? 'Chỉ đặt được thấp hơn.' : 'Chỉ chỉnh khi kế toán có văn bản áp dụng riêng.'} Khi luật đổi số, phần chỉnh tay tự hết hạn.</Alert>}
        {isSwitch ? (
          <label className="flex flex-col gap-1 text-sm font-medium">Trạng thái mới
            <select className="h-11 rounded-lg border border-slate-200 bg-white px-3" value={form.value} onChange={set('value')}><option value={1}>Bật</option><option value={0}>Tắt</option></select>
          </label>
        ) : <Input label={rule.unit === 'BP' ? 'Giá trị (%)' : rule.unit === 'VND' ? 'Giá trị (VND)' : 'Giá trị'} type="number" step="any" min="0" value={form.value} onChange={set('value')} />}
        <Input label="Áp dụng từ ngày" type="date" min={today} value={form.effectiveFrom} onChange={set('effectiveFrom')} />
        <Input label="Căn cứ" placeholder="Số văn bản, điều khoản, quyết định của công ty" maxLength={255} value={form.legalRef} onChange={set('legalRef')} />
        {!isSwitch && <Input label="Lý do" placeholder="Vì sao không dùng số chuẩn" maxLength={255} value={form.reason} onChange={set('reason')} />}
        <p className="text-xs text-slate-600">Ngày đã qua và bảng lương đã duyệt không đổi. Nhật ký ghi tên người chỉnh.</p>
      </div>
    </Modal>
  );
}

// Nhận gói gửi riêng: xem trước thay đổi rồi mới áp dụng
function PackUpload({ onChanged }) {
  const { notify } = useFeedback();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  async function pick(e) {
    const picked = e.target.files[0];
    e.target.value = '';
    setPreview(null); setFile(null);
    if (!picked) return;
    if (picked.size > 90000) { notify.error('File quá lớn, không phải gói quy định'); return; }
    let body;
    try { body = JSON.parse(await picked.text()); } catch { notify.error('File không đúng định dạng gói quy định'); return; }
    try { setPreview(await api('/legal/packs?preview=1', { method: 'POST', body })); setFile(body); } catch (err) { notify.error(err.message); }
  }
  async function applyPack() {
    setBusy(true);
    try { const r = await api('/legal/packs', { method: 'POST', body: file }); notify.success(r.applied ? `Đã áp dụng: ${r.title}` : 'Gói này đã được áp dụng trước đó'); setPreview(null); setFile(null); onChanged(); } catch (err) { notify.error(err.message); }
    setBusy(false);
  }
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Nhận gói quy định gửi riêng</h2>
      <p className="mt-1 text-sm text-slate-600">Chỉ cần khi máy chủ chưa cập nhật được phần mềm. File .json có chữ ký của nhà cung cấp; sửa một số là bị từ chối.</p>
      <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold hover:bg-slate-50">Chọn file gói<input type="file" accept=".json,application/json" className="sr-only" onChange={pick} /></label>
      {preview && (
        <div className="mt-4 rounded-lg border border-slate-200 p-4 text-sm">
          {!preview.preview ? <p>Gói {preview.packCode} đang được áp dụng rồi.</p> : (
            <>
              <p className="font-semibold">{preview.title}</p><p className="text-slate-600">{preview.summary}</p>
              {preview.changes.length === 0 ? <p className="mt-2">Không đổi số nào, chỉ cập nhật ngày lễ hoặc căn cứ.</p> : (
                <ul className="mt-2 flex flex-col gap-1">{preview.changes.map((c) => <li key={`${c.code}-${c.effectiveFrom}`}>{c.label}: {c.from === null ? 'mới' : formatValue({ ...c, value: c.from })} → <b>{formatValue({ ...c, value: c.to })}</b> từ {dmy(c.effectiveFrom)}</li>)}</ul>
              )}
              <div className="mt-3 flex gap-2"><Button loading={busy} onClick={applyPack}>Áp dụng gói</Button><Button kind="ghost" onClick={() => { setPreview(null); setFile(null); }}>Bỏ</Button></div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

// Ngày nghỉ riêng của doanh nghiệp ngoài ngày lễ luật định
function Holidays() {
  const { notify, confirm } = useFeedback();
  const [year, setYear] = useState(new Date(Date.now() + 7 * 3600e3).getUTCFullYear());
  const [list, setList] = useState(null);
  const [form, setForm] = useState({ date: '', name: '', legalRef: 'Nội quy công ty' });
  useEffect(() => { api(`/shifts/holidays?year=${year}`).then((d) => setList(d.holidays)).catch((e) => notify.error(e.message)); }, [year, notify]);
  async function add() {
    try {
      const d = await api('/shifts/holidays', { method: 'POST', body: form });
      if (form.date.startsWith(String(year))) setList(d.holidays);
      notify.success(`Đã thêm ngày nghỉ ${dmy(form.date)}`);
      setForm({ ...form, date: '', name: '' });
    } catch (e) { notify.error(e.message); }
  }
  async function remove(h) {
    if (!(await confirm({ title: `Bỏ ngày nghỉ ${dmy(h.date)}?`, message: `${h.name}. Bảng lương đã duyệt không đổi; bảng lương nháp tính lại sẽ coi ngày này là ngày thường.`, confirmText: 'Bỏ ngày nghỉ', tone: 'warning' }))) return;
    try { setList((await api(`/shifts/holidays/${h.date}`, { method: 'DELETE' })).holidays); } catch (e) { notify.error(e.message); }
  }
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
      <Card className="min-w-0 p-0">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4">
          <div><h2 className="font-semibold">Ngày lễ hưởng nguyên lương</h2><p className="text-xs text-slate-600">Ngày lễ luật định theo gói, không bỏ được. Doanh nghiệp được thêm ngày nghỉ riêng.</p></div>
          <Input label="Năm" type="number" min="2025" max="2100" value={year} onChange={(e) => setYear(Number(e.target.value))} />
        </div>
        {!list ? <Spinner /> : list.length === 0 ? <p className="px-4 pb-4 text-sm text-amber-700">Chưa có ngày lễ của năm {year}.</p> : list.map((h) => (
          <div key={h.date} className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-2 text-sm">
            <span><span className="font-semibold tabular-nums">{h.date.slice(8, 10)}/{h.date.slice(5, 7)}</span> · {h.name}<span className="block text-xs text-slate-600">{h.legalRef}</span></span>
            {h.source === 'PACK' ? <Badge tone="slate">Luật định</Badge> : <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => remove(h)}>Bỏ</Button>}
          </div>
        ))}
      </Card>
      <Card className="self-start">
        <h2 className="mb-3 font-semibold">Thêm ngày nghỉ riêng</h2>
        <div className="flex flex-col gap-3">
          <Input label="Ngày" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <Input label="Tên" placeholder="VD: Ngày thành lập" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input label="Căn cứ" value={form.legalRef} onChange={(e) => setForm({ ...form, legalRef: e.target.value })} />
          <Button onClick={add} disabled={!form.date || !form.name.trim() || !form.legalRef.trim()}>Thêm ngày nghỉ</Button>
        </div>
      </Card>
    </div>
  );
}

// Dành cho kế toán: bảng số liệu đầy đủ, chỉnh tay có lý do, về số chuẩn, nhận gói riêng
export default function AdvancedRules({ overview, onChanged }) {
  const { notify, confirm } = useFeedback();
  const [editing, setEditing] = useState(null);
  const scheduled = overview.overrides.filter((o) => o.effectiveFrom > overview.today);
  const reload = useCallback(() => onChanged(), [onChanged]);

  async function save(body) {
    try {
      const r = await api('/legal/overrides', { method: 'POST', body });
      notify.success(r.effectiveTo ? `Đã chỉnh, tự hết hạn sau ngày ${dmy(r.effectiveTo)}` : 'Đã lưu');
      setEditing(null);
      reload();
    } catch (e) { notify.error(e.message); }
  }
  async function reset(code, label) {
    if (!(await confirm({ title: 'Về số chuẩn?', message: `${label}: từ hôm nay dùng lại số theo gói quy định. Ngày đã qua giữ nguyên.`, confirmText: 'Về số chuẩn' }))) return;
    try { await api(`/legal/overrides/${code}/reset`, { method: 'POST' }); notify.success('Đã về số chuẩn'); reload(); } catch (e) { notify.error(e.message); }
  }

  return (
    <div className="flex flex-col gap-6">
      <Alert kind="warning">Chế độ dành cho kế toán. Bình thường không cần chỉnh gì ở đây: số chuẩn đã theo gói quy định. Mỗi lần chỉnh phải ghi căn cứ và lý do, có trong nhật ký hoạt động, và không được trái mức luật quy định.</Alert>
      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <Card className="min-w-0 p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="text-xs text-slate-600"><tr>{['Tham số', 'Đang dùng', 'Số chuẩn', 'Căn cứ', ''].map((h) => <th key={h} className="px-4 py-3 text-left font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {overview.rules.map((r) => (
                  <tr key={r.code} className="border-t border-slate-200 align-top">
                    <td className="min-w-44 px-4 py-2 font-medium">{r.label}</td>
                    <td className="px-4 py-2"><span className="font-semibold">{formatValue(r)}</span>{r.override && <span className="mt-1 block text-xs text-amber-700">Chỉnh tay từ {dmy(r.override.effectiveFrom)}{r.override.effectiveTo && ` đến ${dmy(r.override.effectiveTo)}`}: {r.override.reason}{r.override.createdBy && ` (${r.override.createdBy})`}</span>}</td>
                    <td className="whitespace-nowrap px-4 py-2">{r.isOption ? <Badge tone="teal">Doanh nghiệp chọn</Badge> : <>{formatValue({ ...r, value: r.standard })}{GUARD[r.guard] && <span className="block text-xs text-slate-600">{GUARD[r.guard]} số này</span>}{r.source === 'MANUAL' && <Badge tone="amber">Không theo gói</Badge>}</>}</td>
                    <td className="px-4 py-2 text-xs text-slate-600">{r.legalRef}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right">
                      {r.override && <Button kind="secondary" className="mr-1 px-3 py-1 text-sm" onClick={() => reset(r.code, r.label)}>Về số chuẩn</Button>}
                      <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => setEditing(r)}>{r.isOption ? 'Bật/tắt' : 'Chỉnh tay'}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <div className="flex min-w-0 flex-col gap-4">
          {scheduled.length > 0 && (
            <Card className="p-5">
              <h2 className="font-semibold">Chỉnh tay đặt sẵn</h2>
              {scheduled.map((o) => {
                const rule = overview.rules.find((r) => r.code === o.code);
                return <div key={o.id} className="mt-2 border-t border-slate-200 pt-2 text-sm"><span className="font-medium">{rule?.label ?? o.code}</span>: {formatValue({ ...(rule ?? {}), value: o.value })} từ {dmy(o.effectiveFrom)}<button type="button" className="ml-2 font-semibold text-teal-700 hover:underline" onClick={() => reset(o.code, rule?.label ?? o.code)}>Bỏ</button></div>;
              })}
            </Card>
          )}
          <Card className="p-5">
            <h2 className="font-semibold">Biểu thuế TNCN lũy tiến</h2>
            <p className="mb-2 text-xs text-slate-600">Chỉ dùng khi bật “Khấu trừ thuế TNCN khi trả lương”.</p>
            {overview.pitBrackets.map((b) => (
              <div key={`${b.effectiveFrom}-${b.upperLimit}`} className="flex justify-between border-t border-slate-200 py-2 text-sm first:border-0">
                <span>{b.upperLimit ? `Đến ${vnd(b.upperLimit)}` : 'Phần còn lại'}</span><span className="font-semibold">{b.rateBp / 100}%</span>
              </div>
            ))}
          </Card>
          <PackUpload onChanged={reload} />
        </div>
      </div>
      <Holidays />
      {editing && <OverrideEditor rule={editing} today={overview.today} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
