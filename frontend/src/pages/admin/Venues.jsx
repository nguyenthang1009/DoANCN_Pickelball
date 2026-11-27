import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import PageHeader from '../../components/PageHeader';
import { Alert, Badge, Button, Card, Input, Modal, Spinner } from '../../components/ui';

// Hộp sửa tên, địa chỉ, giờ mở cửa. Máy chủ quyết định có cho đổi hay không; lỗi hiện ngay trong hộp để sửa tiếp.
function EditVenue({ venue, onClose, onSaved }) {
  const [form, setForm] = useState({ name: venue.name, address: venue.address, openTime: venue.openTime, closeTime: venue.closeTime });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const hoursChanged = form.openTime !== venue.openTime || form.closeTime !== venue.closeTime;
  const addressChanged = form.address.trim() !== venue.address;

  async function save(e) {
    e.preventDefault();
    const body = {};
    if (form.name.trim() !== venue.name) body.name = form.name;
    if (addressChanged) body.address = form.address;
    if (hoursChanged) Object.assign(body, { openTime: form.openTime, closeTime: form.closeTime });
    if (!Object.keys(body).length) { onClose(); return; }
    setBusy(true);
    setError('');
    try {
      const { venue: saved } = await api(`/venues/${venue.id}`, { method: 'PATCH', body });
      const fitted = saved.pricesFitted?.length ? `. Bảng giá ${saved.pricesFitted.length} sân đã co giãn theo giờ mới` : '';
      onSaved(`Đã lưu thay đổi của ${saved.name}${fitted}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Sửa ${venue.name}`}
      onClose={onClose}
      footer={<>
        <Button kind="secondary" type="button" onClick={onClose}>Hủy</Button>
        <Button type="submit" form="venue-edit" loading={busy}>Lưu thay đổi</Button>
      </>}
    >
      <form id="venue-edit" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        <Input label="Tên cơ sở" required maxLength={150} value={form.name} onChange={set('name')} className="sm:col-span-2" />
        <Input label="Địa chỉ" required maxLength={255} value={form.address} onChange={set('address')} className="sm:col-span-2" />
        <Input label="Mở cửa" type="time" step="1800" required value={form.openTime} onChange={set('openTime')} />
        <Input label="Đóng cửa" type="time" step="1800" required value={form.closeTime} onChange={set('closeTime')} />
      </form>
      <ul className="mt-4 space-y-1.5 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
        <li className={hoursChanged ? 'font-semibold text-amber-800' : ''}>• Đổi giờ: không được khi hôm nay còn khách chưa chơi xong, hoặc có đơn đã đặt nằm ngoài giờ mới.</li>
        {hoursChanged && <li>• Bảng giá các sân tự co giãn theo giờ mới: khung đầu kéo về giờ mở, khung cuối kéo tới giờ đóng. Đơn đã đặt giữ nguyên giá cũ.</li>}
        <li className={addressChanged ? 'font-semibold text-amber-800' : ''}>• Đổi địa chỉ: không được khi còn đơn chưa chơi, vì vé đã gửi khách ghi địa chỉ cũ.</li>
        <li>• Đổi tên: luôn được. Hóa đơn đã xuất vẫn giữ tên cũ như lúc phát hành.</li>
      </ul>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
  );
}

// Hộp xóa: hỏi máy chủ những việc còn dang dở, hết việc mới cho gõ lại tên để xóa
function DeleteVenue({ venue, onClose, onDone }) {
  const [check, setCheck] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setCheck(null);
    setError('');
    api(`/venues/${venue.id}/delete-check`).then(setCheck).catch((e) => setError(e.message));
  }, [venue.id]);
  useEffect(() => { load(); }, [load]);

  async function remove() {
    setBusy(true);
    setError('');
    try {
      const res = await api(`/venues/${venue.id}`, { method: 'DELETE', body: { confirmName: typed.trim() } });
      onDone(res.mode === 'DELETED' ? `Đã xóa hẳn ${venue.name}` : `Đã xóa ${venue.name}. Dữ liệu giao dịch được lưu lại, có thể khôi phục ở mục “Cơ sở đã xóa”`);
    } catch (err) {
      // Trong lúc mở hộp có thể phát sinh đơn mới: hiện lại danh sách việc còn dang dở
      if (err.details?.blockers) setCheck((c) => ({ ...c, blockers: err.details.blockers }));
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const blocked = check?.blockers.length > 0;
  return (
    <Modal
      title={`Xóa ${venue.name}?`}
      onClose={onClose}
      footer={<>
        <Button kind="secondary" type="button" onClick={onClose}>{blocked ? 'Đóng' : 'Giữ lại'}</Button>
        {blocked
          ? <Button kind="ghost" type="button" onClick={load}>Kiểm tra lại</Button>
          : <Button kind="danger" type="button" loading={busy} disabled={!check || typed.trim() !== venue.name} onClick={remove}>Xóa cơ sở</Button>}
      </>}
    >
      {error && <Alert>{error}</Alert>}
      {!check && !error && <Spinner label="Đang kiểm tra đơn đặt, hoàn tiền, ca trực, lương…" />}
      {check && blocked && (
        <div>
          <p className="text-sm text-slate-700">Chưa xóa được vì còn việc liên quan tới khách hoặc nhân viên. Xử lý xong từng mục rồi bấm “Kiểm tra lại”:</p>
          <ul className="mt-3 space-y-2">
            {check.blockers.map((b) => (
              <li key={b.code} className="flex gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
                <span aria-hidden="true" className="font-bold">✕</span><span>{b.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {check && !blocked && (
        <div className="space-y-3 text-sm text-slate-700">
          <p className="flex gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-green-900">
            <span aria-hidden="true" className="font-bold">✓</span>
            <span>Không còn đơn đặt, hoàn tiền, gọi món, ca trực hay lương nào chưa xong.</span>
          </p>
          <p>
            {check.keepsHistory
              ? 'Cơ sở đã có giao dịch: hệ thống ẩn cơ sở khỏi mọi danh sách nhưng giữ nguyên đơn, hóa đơn, sổ sách và bảng lương để tra cứu, quyết toán (chứng từ kế toán phải lưu tối thiểu 10 năm). Có thể khôi phục nếu xóa nhầm.'
              : 'Cơ sở chưa từng có giao dịch: xóa hẳn cùng các sân, bảng giá, thực đơn và mẫu ca. Không khôi phục được.'}
          </p>
          <Input label={`Gõ lại tên cơ sở “${venue.name}” để xác nhận`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </div>
      )}
    </Modal>
  );
}

// Admin: quản lý cụm sân, giờ mở cửa, gán Manager (US-A01)
export default function Venues() {
  const [all, setAll] = useState(null);
  const [managers, setManagers] = useState([]);
  const [form, setForm] = useState({ name: '', address: '', openTime: '06:00', closeTime: '22:00' });
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const { notify, confirm } = useFeedback();
  const load = useCallback(() => {
    api('/admin/venues?includeDeleted=true').then((d) => setAll(d.venues)).catch((e) => setError(e.message));
    api('/admin/users?role=MANAGER').then((d) => setManagers(d.users)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn, ok) => { try { await fn(); notify.success(ok); load(); } catch (e) { notify.error(e.message); } };
  const finish = (message) => { setEditing(null); setDeleting(null); notify.success(message); load(); };

  const venues = all?.filter((v) => !v.deletedAt);
  const deleted = all?.filter((v) => v.deletedAt) ?? [];

  async function changeManager(v, managerId) {
    const name = managers.find((m) => m.id === Number(managerId))?.fullName;
    const ok = await confirm({
      title: name ? `Gán quản lý cho ${v.name}?` : `Bỏ quản lý của ${v.name}?`,
      details: name ? [['Quản lý mới', name]] : [],
      tone: 'warning',
      confirmText: 'Xác nhận',
    });
    if (ok) run(() => api(`/venues/${v.id}`, { method: 'PATCH', body: { managerId: managerId ? Number(managerId) : null } }), `Đã cập nhật quản lý ${v.name}`);
  }

  async function toggleVenue(v) {
    if (v.isActive && !(await confirm({ title: `Tạm ngừng ${v.name}?`, message: 'Khách sẽ không thấy và không đặt được cơ sở này. Cơ sở còn đơn sắp tới thì hệ thống không cho tạm ngừng, cần xử lý các đơn đó trước.', tone: 'danger', confirmText: 'Tạm ngừng', cancelText: 'Giữ lại' }))) return;
    run(() => api(`/venues/${v.id}`, { method: 'PATCH', body: { isActive: !v.isActive } }), `${v.isActive ? 'Đã tạm ngừng' : 'Đã mở lại'} ${v.name}`);
  }

  async function restore(v) {
    const ok = await confirm({ title: `Khôi phục ${v.name}?`, message: 'Cơ sở quay lại danh sách ở trạng thái tạm ngừng. Kiểm tra sân, bảng giá, gán quản lý rồi mới bấm “Mở lại”.', confirmText: 'Khôi phục' });
    if (ok) run(() => api(`/venues/${v.id}/restore`, { method: 'POST' }), `Đã khôi phục ${v.name}`);
  }

  return (
    <div>
      <PageHeader title="Cụm sân" subtitle="Thêm, sửa, xóa cơ sở, đổi giờ mở cửa, gán quản lý" />
      <Alert>{error}</Alert>
      <Card className="mt-4 overflow-x-auto p-0">
        {!venues ? <Spinner /> : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-600"><tr>{['Cơ sở', 'Giờ mở cửa', 'Quản lý', 'Trạng thái', ''].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {venues.map((v) => (
                <tr key={v.id} className="border-t border-slate-200">
                  <td className="px-4 py-3" data-label="Cơ sở"><p className="min-w-[12rem] font-semibold">{v.name}</p><p className="text-xs text-slate-500">{v.address}</p></td>
                  <td className="whitespace-nowrap px-4 py-3" data-label="Giờ mở cửa">{v.openTime}–{v.closeTime}</td>
                  <td className="px-4 py-3" data-label="Quản lý">
                    <select aria-label={`Quản lý ${v.name}`} className="h-9 rounded-lg border border-slate-200 px-2" value={v.managerId ?? ''} onChange={(e) => changeManager(v, e.target.value)}>
                      <option value="">Chưa có</option>
                      {managers.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-3" data-label="Trạng thái"><Badge tone={v.isActive ? 'green' : 'slate'}>{v.isActive ? 'Hoạt động' : 'Ngừng'}</Badge></td>
                  <td className="px-4 py-3"><div className="ml-auto flex w-max max-w-[10rem] flex-wrap justify-end gap-1.5 xl:max-w-none">
                    <Button kind="ghost" className="px-3 py-1 text-sm" onClick={() => setEditing(v)}>Sửa</Button>
                    <Button kind="secondary" className="px-3 py-1 text-sm" onClick={() => toggleVenue(v)}>{v.isActive ? 'Tạm ngừng' : 'Mở lại'}</Button>
                    <Button kind="ghost" className="px-3 py-1 text-sm text-red-700! hover:bg-red-50!" onClick={() => setDeleting(v)} aria-label={`Xóa ${v.name}`}>Xóa</Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form className="flex flex-wrap items-end gap-2 border-t border-slate-200 p-4" onSubmit={(e) => { e.preventDefault(); run(() => api('/venues', { method: 'POST', body: form }), `Đã thêm ${form.name}`); }}>
          <Input label="Tên cơ sở" required maxLength={150} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input label="Địa chỉ" required maxLength={255} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="min-w-64" />
          <Input label="Mở cửa" type="time" step="1800" value={form.openTime} onChange={(e) => setForm({ ...form, openTime: e.target.value })} />
          <Input label="Đóng cửa" type="time" step="1800" value={form.closeTime} onChange={(e) => setForm({ ...form, closeTime: e.target.value })} />
          <Button type="submit">Thêm cơ sở</Button>
        </form>
      </Card>
      <p className="mt-2 text-xs text-slate-600">Cơ sở mới cần thêm sân và bảng giá ở mục “Sân & bảng giá” trước khi nhận đặt. Muốn xóa cơ sở thì tạm ngừng trước.</p>

      {deleted.length > 0 && (
        <details className="smooth-details mt-6 rounded-xl border border-slate-200 bg-white p-4">
          <summary className="cursor-pointer font-semibold">Cơ sở đã xóa ({deleted.length})</summary>
          <ul className="mt-3 divide-y divide-slate-200">
            {deleted.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span><span className="font-semibold">{v.name}</span> <span className="text-slate-500">· {v.address}</span></span>
                <Button kind="secondary" className="px-3 py-1 text-sm" onClick={() => restore(v)}>Khôi phục</Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {editing && <EditVenue venue={editing} onClose={() => setEditing(null)} onSaved={finish} />}
      {deleting && <DeleteVenue venue={deleting} onClose={() => setDeleting(null)} onDone={finish} />}
    </div>
  );
}
