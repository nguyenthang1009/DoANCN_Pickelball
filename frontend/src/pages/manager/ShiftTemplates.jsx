import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { dayMonth, weekdayShort } from '../../lib/format';
import ActionMenu, { MenuItem } from '../../components/ActionMenu';
import { Alert, Badge, Button, Card, Input, Modal, Spinner } from '../../components/ui';

const EMPTY = { name: '', start: '06:00', end: '14:00', staffNeeded: 2 };
const TIME_RE = /^\d{2}:\d{2}$/;
const minutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const lengthOf = (start, end) => (minutes(end) - minutes(start) + 1440) % 1440;
const lengthText = (m) => `${Math.floor(m / 60)} giờ${m % 60 ? ` ${m % 60} phút` : ''}`;
const clock = (dt) => dt.slice(11, 16);
const peopleOf = (shifts) => [...new Set(shifts.map((s) => s.fullName))].join(', ');
// Giá trị đang thấy trên màn hình, gửi kèm để máy chủ biết người khác có vừa sửa hay không
const baseOf = ({ name, start, end, staffNeeded, active }) => ({ name, start, end, staffNeeded, active });

// Vị trí ca trên trục 24 giờ; ca qua nửa đêm tách thành hai đoạn
function DayBar({ start, end, active = true }) {
  const s = minutes(start);
  const e = minutes(end);
  const parts = e > s ? [[s, e]] : [[s, 1440], ...(e > 0 ? [[0, e]] : [])];
  return (
    <div className="relative h-2 w-full min-w-24 max-w-56 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
      {parts.map(([from, to]) => <span key={from} className={`absolute inset-y-0 rounded-full ${active ? 'bg-teal-700' : 'bg-slate-400'}`} style={{ left: `${from / 14.4}%`, width: `${(to - from) / 14.4}%` }} />)}
    </div>
  );
}

function ShiftList({ shifts }) {
  return (
    <ul className="mt-2 max-h-40 divide-y divide-slate-200 overflow-y-auto rounded-lg bg-slate-50 px-3 text-sm">
      {shifts.map((s) => (
        <li key={s.id} className="flex justify-between gap-3 py-1.5">
          <span className="font-medium">{s.fullName}</span>
          <span className="tabular-nums text-slate-600">{weekdayShort(s.workDate)} {dayMonth(s.workDate)}, {clock(s.startsAt)}–{clock(s.endsAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function Choice({ checked, onChange, title, children, disabled }) {
  return (
    <label className={`flex gap-3 rounded-lg border p-3 text-sm ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${checked ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
      <input type="radio" name="applyTo" className="mt-0.5 accent-teal-700" checked={checked} onChange={onChange} disabled={disabled} />
      <span><span className="block font-semibold">{title}</span><span className="text-slate-600">{children}</span></span>
    </label>
  );
}

// Thêm hoặc sửa mẫu ca. Đổi giờ khi đã có lịch sắp tới thì phải chọn áp dụng cho ai, và thấy trước người bị trùng ca
function Editor({ template, onSubmit, onClose }) {
  const { notify } = useFeedback();
  const [form, setForm] = useState(() => (template ? baseOf(template) : EMPTY));
  const [impact, setImpact] = useState(null);
  const [applyTo, setApplyTo] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const complete = TIME_RE.test(form.start) && TIME_RE.test(form.end);
  const timeChanged = Boolean(template) && complete && (form.start !== template.start || form.end !== template.end);
  const length = complete ? lengthOf(form.start, form.end) : 0;
  const badLength = complete && (!template || timeChanged) && (length < 60 || length > 720);
  const checking = timeChanged && !badLength && template.upcoming > 0;

  useEffect(() => {
    setImpact(null);
    if (!checking) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      api(`/shifts/templates/${template.id}/impact?start=${form.start}&end=${form.end}`).then((d) => live && setImpact(d)).catch((e) => live && notify.error(e.message));
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [checking, template, form.start, form.end, notify]);

  const blocked = applyTo === 'UPCOMING' && impact?.conflicts.length > 0;
  const needsChoice = checking && (!impact || (impact.upcoming.length > 0 && !applyTo));
  const staffNeeded = Number(form.staffNeeded);
  const valid = form.name.trim() && complete && !badLength && Number.isInteger(staffNeeded) && staffNeeded >= 1 && staffNeeded <= 20;

  async function submit() {
    setSaving(true);
    const body = { ...form, name: form.name.trim(), staffNeeded };
    if (template) Object.assign(body, { base: baseOf(template), applyTo: checking && applyTo === 'UPCOMING' ? 'UPCOMING' : 'NEW' });
    await onSubmit(body);
    setSaving(false);
  }

  return (
    <Modal
      title={template ? `Sửa ${template.name}` : 'Thêm mẫu ca'}
      onClose={onClose}
      footer={<><Button kind="ghost" onClick={onClose}>Đóng</Button><Button onClick={submit} loading={saving} disabled={!valid || needsChoice || blocked}>{template ? 'Lưu thay đổi' : 'Thêm mẫu ca'}</Button></>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Tên ca" className="sm:col-span-2" maxLength={50} placeholder="VD: Ca sáng" value={form.name} onChange={set('name')} />
        <Input label="Bắt đầu" type="time" value={form.start} onChange={set('start')} />
        <Input label="Kết thúc" type="time" value={form.end} onChange={set('end')} />
        <Input label="Số người cần" type="number" min="1" max="20" value={form.staffNeeded} onChange={set('staffNeeded')} />
        <div className="flex flex-col justify-end gap-2 pb-2 text-sm">
          {badLength ? <span className="font-medium text-red-700">Một ca dài từ 1 đến 12 giờ. Trực lâu hơn thì chia thành nhiều ca.</span> : complete && (
            <><span className="text-slate-600">Dài {lengthText(length)}{minutes(form.end) <= minutes(form.start) ? ', qua nửa đêm' : ''}{length > 480 ? '. Phần quá 8 giờ tính làm thêm' : ''}</span><DayBar start={form.start} end={form.end} /></>
          )}
        </div>
      </div>

      {checking && !impact && <p className="mt-4 text-sm text-slate-600" role="status">Đang kiểm tra lịch đã xếp…</p>}
      {checking && impact?.upcoming.length > 0 && (
        <fieldset className="mt-4 flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">Đã có {impact.upcoming.length} lượt xếp sắp tới theo giờ cũ. Giờ mới áp dụng cho</legend>
          <Choice checked={applyTo === 'NEW'} onChange={() => setApplyTo('NEW')} title="Chỉ các lượt xếp từ bây giờ">Lịch đã xếp giữ giờ {template.start}–{template.end}.</Choice>
          <Choice checked={applyTo === 'UPCOMING'} onChange={() => setApplyTo('UPCOMING')} disabled={impact.moved === 0} title={`Cả ${impact.moved} lượt đã xếp sắp tới`}>
            Chuyển sang {form.start}–{form.end} cho {peopleOf(impact.upcoming)}. Nhớ báo cho nhân viên.
          </Choice>
          {impact.kept > 0 && <p className="text-xs text-slate-600">{impact.kept} lượt đang diễn ra hoặc đã tới giờ vào ca giữ giờ cũ, không ảnh hưởng chấm công.</p>}
          {blocked && (
            <Alert>
              <p className="font-semibold">Giờ mới làm trùng ca của nhân viên. Gỡ ca trùng ở Lịch tuần hoặc chọn giờ khác:</p>
              <ul className="mt-1 list-disc pl-5">
                {impact.conflicts.slice(0, 5).map((c) => <li key={`${c.userId}-${c.workDate}-${c.otherStart}`}>{c.fullName}, {dayMonth(c.workDate)}: trùng {c.otherShift || 'ca khác'} {clock(c.otherStart)}–{clock(c.otherEnd)}</li>)}
                {impact.conflicts.length > 5 && <li>và {impact.conflicts.length - 5} trường hợp khác</li>}
              </ul>
            </Alert>
          )}
        </fieldset>
      )}
    </Modal>
  );
}

// Xóa mẫu ca: báo rõ ca đang diễn ra, lượt sẽ bị gỡ, và gợi ý Ngừng dùng khi muốn giữ lịch
function DeleteDialog({ template, onDelete, onDeactivate, onClose }) {
  const [impact, setImpact] = useState(null);
  const [error, setError] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/shifts/templates/${template.id}/impact`).then(setImpact).catch((e) => setError(e.message)); }, [template.id]);
  const run = (fn) => async () => { setBusy(true); await fn(); setBusy(false); };
  const running = impact?.running.length > 0;
  const upcoming = impact?.upcoming.length ?? 0;
  return (
    <Modal
      title={`Xóa ${template.name}?`}
      onClose={onClose}
      footer={(
        <>
          <Button kind="ghost" onClick={onClose}>Đóng</Button>
          {template.active && (running || upcoming > 0) && <Button kind="secondary" disabled={busy} onClick={run(onDeactivate)}>Ngừng dùng</Button>}
          <Button kind="danger" disabled={busy || !impact || running || (upcoming > 0 && !agreed)} onClick={run(() => onDelete(upcoming))}>Xóa mẫu ca</Button>
        </>
      )}
    >
      <Alert>{error}</Alert>
      {!impact && !error && <Spinner label="Đang kiểm tra lịch đã xếp…" />}
      {impact && (
        <div className="flex flex-col gap-3 text-sm">
          {running && (
            <div>
              <Alert kind="warning">Ca này đang diễn ra hoặc đã tới giờ vào ca nên chưa xóa được. Chờ hết ca, hoặc chọn Ngừng dùng để không xếp thêm ai.</Alert>
              <ShiftList shifts={impact.running} />
            </div>
          )}
          {upcoming > 0 && (
            <div>
              <p className="font-semibold">{upcoming} lượt đã xếp sắp tới sẽ bị gỡ khỏi lịch:</p>
              <ShiftList shifts={impact.upcoming} />
              {!running && (
                <label className="mt-3 flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5 accent-teal-700" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                  <span>Gỡ {upcoming} lượt này. Nhân viên sẽ không vào ca được, tôi sẽ báo cho họ.</span>
                </label>
              )}
              <p className="mt-2 text-slate-600">Muốn giữ lịch đã xếp thì chọn Ngừng dùng.</p>
            </div>
          )}
          {!running && upcoming === 0 && <p>Không còn ai được xếp vào ca này. Xóa rồi không khôi phục được.</p>}
          {impact.finished > 0 && <p className="text-slate-600">{impact.finished} lượt đã làm vẫn giữ tên ca, giờ ca, chấm công và lương.</p>}
        </div>
      )}
    </Modal>
  );
}

// Cấu hình ca của một cơ sở: thêm, sửa, ngừng dùng, xóa mẫu ca
export default function ShiftTemplates({ venueId, query }) {
  const { can } = useAuth();
  const { notify, confirm } = useFeedback();
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const load = useCallback(() => { if (venueId) api(`/shifts/templates${query.replace('&', '?')}`).then(setData).catch((e) => notify.error(e.message)); }, [venueId, query, notify]);
  useEffect(() => { load(); }, [load]);

  // Trả về true khi xong. Số liệu trên màn hình đã cũ (người khác vừa sửa, xóa, xếp thêm) thì đóng hộp và tải lại
  async function send(path, options, message) {
    try {
      const d = await api(path, options);
      setData((old) => ({ ...old, templates: d.templates }));
      notify.success(typeof message === 'function' ? message(d) : message);
      setEditing(null);
      setDeleting(null);
      return true;
    } catch (e) {
      notify.error(e.message);
      if (['SHIFT_TEMPLATE_CHANGED', 'SHIFT_TEMPLATE_IN_USE', 'SHIFT_TEMPLATE_RUNNING', 'NOT_FOUND'].includes(e.code)) { setEditing(null); setDeleting(null); }
      load();
      return false;
    }
  }
  const save = (body) => (editing === 'new'
    ? send('/shifts/templates', { method: 'POST', body: { ...body, venueId } }, 'Đã thêm mẫu ca')
    : send(`/shifts/templates/${editing.id}`, { method: 'PUT', body }, (d) => (d.moved ? `Đã lưu và dời ${d.moved} lượt đã xếp sang giờ mới` : 'Đã lưu mẫu ca')));
  const setActive = (t, active) => send(`/shifts/templates/${t.id}`, { method: 'PUT', body: { active, base: baseOf(t) } }, active ? `${t.name} đã dùng lại` : `${t.name} đã ngừng dùng, lịch đã xếp vẫn giữ`);
  async function toggle(t) {
    if (t.active && !(await confirm({
      title: `Ngừng dùng ${t.name}?`, confirmText: 'Ngừng dùng', tone: 'warning',
      message: `Không xếp thêm người vào ca này nữa.${t.upcoming ? ` ${t.upcoming} lượt đã xếp vẫn giữ, nhân viên vẫn vào ca bình thường.` : ''} Dùng lại được bất cứ lúc nào.`,
    }))) return;
    setActive(t, !t.active);
  }

  if (!data) return <Card><Spinner /></Card>;
  const { templates, rules } = data;
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="text-sm text-slate-600">
          Vào ca sớm tối đa {rules.earlyMinutes} phút, trễ quá {rules.lateGraceMinutes} phút thì ghi đi trễ.
          {can('config.manage') && <> <Link to="/quan-tri/van-hanh" className="font-semibold text-teal-700 hover:underline">Sửa ở Quy tắc vận hành</Link></>}
        </p>
        <Button onClick={() => setEditing('new')}>Thêm mẫu ca</Button>
      </div>
      {templates.length === 0 ? <p className="border-t border-slate-200 px-4 py-8 text-center text-sm text-slate-600">Cơ sở chưa có mẫu ca. Thêm mẫu ca đầu tiên để bắt đầu xếp lịch.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-xs text-slate-600"><tr>{['Ca', 'Giờ làm', 'Trong ngày (0–24h)', 'Số người cần', 'Lịch đã xếp', ''].map((h) => <th key={h} className="px-4 py-2 text-left font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id} className="border-t border-slate-200">
                  <td className="px-4 py-3"><span className="font-semibold">{t.name}</span> {!t.active && <Badge tone="slate">Ngừng dùng</Badge>}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums">{t.start}–{t.end}<span className="block text-xs text-slate-600">{lengthText(lengthOf(t.start, t.end))}{t.overnight ? ', qua nửa đêm' : ''}</span></td>
                  <td className="px-4 py-3"><DayBar start={t.start} end={t.end} active={t.active} /></td>
                  <td className="px-4 py-3">{t.staffNeeded} người</td>
                  <td className="whitespace-nowrap px-4 py-3">{t.upcoming ? `${t.upcoming} lượt chưa xong` : <span className="text-slate-600">Chưa có</span>}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1">
                      <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => setEditing(t)}>Sửa</Button>
                      <ActionMenu label="Khác">
                        <MenuItem onClick={() => toggle(t)}>{t.active ? 'Ngừng dùng' : 'Dùng lại'}</MenuItem>
                        <MenuItem danger onClick={() => setDeleting(t)}>Xóa mẫu ca</MenuItem>
                      </ActionMenu>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-slate-200 px-4 py-3 text-xs text-slate-600">Giờ kết thúc nhỏ hơn giờ bắt đầu là ca qua nửa đêm. Ban đêm tính từ 22h đến 6h (Điều 106 BLLĐ 2019). Xếp đủ số người cần thì ca đó không nhận thêm người.</p>
      {editing && <Editor key={editing === 'new' ? 'new' : editing.id} template={editing === 'new' ? null : editing} onSubmit={save} onClose={() => setEditing(null)} />}
      {deleting && (
        <DeleteDialog
          template={deleting}
          onDelete={(count) => send(`/shifts/templates/${deleting.id}`, { method: 'DELETE', body: count ? { removeUpcoming: count } : {} }, count ? `Đã xóa ${deleting.name} và gỡ ${count} lượt đã xếp` : `Đã xóa ${deleting.name}`)}
          onDeactivate={() => setActive(deleting, false)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Card>
  );
}
