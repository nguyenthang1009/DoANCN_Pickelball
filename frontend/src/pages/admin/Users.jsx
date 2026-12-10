import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api';
import { useDebounced, usePaged } from '../../lib/usePaged';
import { EmptyResult, FilterChips, Pager, SearchBox } from '../../components/ListTools';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import PageHeader from '../../components/PageHeader';
import ActionMenu, { MenuItem } from '../../components/ActionMenu';
import { Alert, Badge, Button, Card, Input, Modal, Select, Spinner } from '../../components/ui';

const ROLE = { ADMIN: 'Admin', MANAGER: 'Quản lý', STAFF: 'Lễ tân', CUSTOMER: 'Khách hàng' };

// Hộp xóa vĩnh viễn: hỏi máy chủ những việc còn dang dở, hết việc mới cho gõ lại email để xóa
function DeleteUser({ user, onClose, onDone }) {
  const [check, setCheck] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const isCustomer = user.role === 'CUSTOMER';
  const load = useCallback(() => {
    setCheck(null);
    setError('');
    api(`/admin/users/${user.id}/delete-check`).then(setCheck).catch((e) => setError(e.message));
  }, [user.id]);
  useEffect(() => { load(); }, [load]);
  const matched = typed.trim().toLowerCase() === user.email.toLowerCase();

  async function remove(e) {
    e.preventDefault();
    if (!matched || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/admin/users/${user.id}`, { method: 'DELETE', body: { confirmEmail: typed.trim() } });
      onDone(user);
    } catch (err) {
      // Trong lúc mở hộp có thể phát sinh đơn hoặc ca mới: hiện lại danh sách việc còn dang dở
      if (err.details?.blockers) setCheck((c) => ({ ...c, blockers: err.details.blockers }));
      else setError(err.message);
      setBusy(false);
    }
  }

  const blocked = check?.blockers.length > 0;
  return (
    <Modal
      title={`Xóa vĩnh viễn ${user.fullName}?`}
      onClose={onClose}
      footer={<>
        <Button kind="secondary" type="button" onClick={onClose}>{blocked ? 'Đóng' : 'Giữ lại'}</Button>
        {blocked
          ? <Button kind="ghost" type="button" onClick={load}>Kiểm tra lại</Button>
          : <Button kind="danger" type="submit" form="delete-user" loading={busy} disabled={!check || !matched}>Xóa vĩnh viễn</Button>}
      </>}
    >
      {error && <Alert>{error}</Alert>}
      {!check && !error && <Spinner label={isCustomer ? 'Đang kiểm tra đơn đặt, hoàn tiền, gọi món…' : 'Đang kiểm tra ca trực, lương, cơ sở đang quản lý…'} />}
      {check && blocked && (
        <div>
          <p className="text-sm text-slate-700">Chưa xóa được vì còn việc chưa xong. Xử lý từng mục rồi bấm “Kiểm tra lại”. Cần chặn đăng nhập ngay thì dùng nút “Khóa”.</p>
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
        <form id="delete-user" onSubmit={remove} className="space-y-3 text-sm text-slate-700">
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-900">Không khôi phục được. Tài khoản bị đăng xuất ngay; email và số điện thoại này đăng ký lại được.</p>
          {check.keepsHistory ? (
            <div>
              <p>Tài khoản đã có dữ liệu trong hệ thống nên phần chứng từ được giữ lại:</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li><b>Xóa:</b> {isCustomer ? 'họ tên, ' : ''}email, số điện thoại, mật khẩu, ảnh đại diện{isCustomer ? ', sân yêu thích' : ''}.</li>
                {isCustomer
                  ? <li><b>Giữ:</b> đơn đặt, hóa đơn đã xuất (kèm tên người mua), sổ sách. Đánh giá hiện là “Khách ẩn danh”.</li>
                  : <li><b>Giữ:</b> họ tên trên phiếu lương, chấm công, đơn đã bán, sổ sách và nhật ký.</li>}
              </ul>
            </div>
          ) : <p>Tài khoản chưa phát sinh dữ liệu nào nên sẽ bị xóa hẳn khỏi hệ thống.</p>}
          <Input label={`Gõ lại email “${user.email}” để xác nhận`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </form>
      )}
    </Modal>
  );
}

// US-A02, US-A03: Admin tạo tài khoản nội bộ (mật khẩu tạm, bắt đổi lần đầu), khóa / mở khóa
export default function Users() {
  const { user: me, can } = useAuth();
  const { notify, confirm } = useFeedback();
  const [roles, setRoles] = useState([]);
  const [assigning, setAssigning] = useState(null);
  const [venues, setVenues] = useState([]);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', role: 'STAFF', venueId: '' });
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState('');
  const q = useDebounced(search);
  const list = usePaged('/admin/users', { role: filter, q, active, size: 15 });
  const users = list.data?.users ?? null;
  const load = list.reload;
  useEffect(() => { if (list.error) setError(list.error); }, [list.error]);
  useEffect(() => { api('/admin/venues').then((d) => setVenues(d.venues)).catch(() => {}); }, []);
  useEffect(() => { if (can('role.manage')) api('/admin/roles').then((d) => setRoles(d.roles.filter((r) => r.baseRole !== 'CUSTOMER'))).catch(() => {}); }, [can]);
  const venueName = (id) => venues.find((v) => v.id === id)?.name || '—';
  const shortVenue = (id) => venueName(id).replace('Cụm sân Pickleball ', '');

  async function create(e) {
    e.preventDefault();
    setError(''); setCreated(null);
    try {
      const r = await api('/admin/users', { method: 'POST', body: { ...form, venueId: form.venueId ? Number(form.venueId) : undefined } });
      setCreated(r);
      notify.success(`Đã tạo tài khoản ${r.user.fullName}`);
      setForm({ fullName: '', email: '', phone: '', role: 'STAFF', venueId: '' });
      setCreating(false);
      load();
    } catch (err) { notify.error(err.message); }
  }

  async function toggle(u) {
    const ok = await confirm({
      title: u.isActive ? `Khóa tài khoản ${u.fullName}?` : `Mở khóa ${u.fullName}?`,
      message: u.isActive ? 'Tài khoản bị đăng xuất ngay và không đăng nhập được nữa.' : 'Tài khoản sẽ đăng nhập lại được.',
      details: [['Email', u.email], ['Vai trò', u.roleName]],
      tone: u.isActive ? 'danger' : 'primary',
      confirmText: u.isActive ? 'Khóa tài khoản' : 'Mở khóa',
    });
    if (!ok) return;
    try {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.isActive } });
      notify.success(`${u.isActive ? 'Đã khóa' : 'Đã mở khóa'} ${u.fullName}`);
      load();
    } catch (e) { notify.error(e.message); }
  }

  // Sửa họ tên, số điện thoại, cơ sở làm việc; email là tên đăng nhập nên giữ nguyên
  async function saveProfile() {
    const target = editing;
    const ok = await confirm({
      title: `Lưu thông tin ${target.user.fullName}?`,
      details: [['Họ tên', target.fullName], ['Điện thoại', target.phone], ...(target.user.role !== 'ADMIN' ? [['Cơ sở', venueName(Number(target.venueId))]] : [])],
      confirmText: 'Lưu thay đổi',
    });
    if (!ok) return;
    try {
      await api(`/admin/users/${target.user.id}/profile`, { method: 'PATCH', body: { fullName: target.fullName, phone: target.phone, ...(target.user.role !== 'ADMIN' ? { venueId: Number(target.venueId) } : {}) } });
      notify.success(`Đã cập nhật ${target.fullName}`);
      setEditing(null);
      load();
    } catch (e) { notify.error(e.message); }
  }

  // Nhân viên quên mật khẩu: cấp mật khẩu tạm, đăng xuất mọi thiết bị, lần đăng nhập tới phải đổi
  async function resetPassword(u) {
    const ok = await confirm({
      title: `Đặt lại mật khẩu ${u.fullName}?`,
      message: 'Mật khẩu cũ hết hiệu lực, tài khoản bị đăng xuất khỏi mọi thiết bị. Mật khẩu tạm chỉ hiện một lần để bạn giao trực tiếp cho nhân viên.',
      tone: 'warning',
      confirmText: 'Đặt lại mật khẩu',
    });
    if (!ok) return;
    try {
      const r = await api(`/admin/users/${u.id}/reset-password`, { method: 'POST', body: {} });
      setCreated({ ...r, reset: true });
      notify.success(`Đã đặt lại mật khẩu ${u.fullName}`);
      load();
    } catch (e) { notify.error(e.message); }
  }

  function finishDelete(u) {
    setDeleting(null);
    if (created?.user.id === u.id) setCreated(null); // mật khẩu tạm của tài khoản vừa xóa không còn dùng được
    notify.success(`Đã xóa vĩnh viễn ${u.fullName}`);
    load();
  }

  const assignedRole = roles.find((r) => r.id === Number(assigning?.roleId));

  async function assign() {
    const target = assigning;
    const ok = await confirm({
      title: `Đổi vai trò ${target.user.fullName}?`,
      message: 'Quyền mới có hiệu lực ngay với tài khoản này.',
      details: [['Vai trò cũ', target.user.roleName], ['Vai trò mới', assignedRole.name]],
      tone: 'warning',
      confirmText: 'Đổi vai trò',
    });
    if (!ok) return;
    setAssigning(null);
    try {
      await api(`/admin/users/${target.user.id}/role`, { method: 'PATCH', body: { roleId: Number(target.roleId), venueId: target.venueId ? Number(target.venueId) : undefined } });
      notify.success(`${target.user.fullName} giờ là ${assignedRole.name}`);
      load();
    } catch (e) { notify.error(e.message); }
  }

  return (
    <div>
      <PageHeader title="Tài khoản" subtitle="Tạo tài khoản nhân sự, khóa / mở khóa, xóa vĩnh viễn">
        <Select label="Vai trò" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Tất cả</option>
          {Object.entries(ROLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        {can('user.manage') && <Button onClick={() => setCreating(true)} className="h-11">+ Tạo tài khoản</Button>}
      </PageHeader>
      <Alert>{error}</Alert>
      {created && <Alert kind="success">{created.reset ? 'Đã đặt lại mật khẩu' : 'Đã tạo'} {created.user.fullName}. Mật khẩu tạm: <b>{created.tempPassword}</b> (chỉ hiện một lần, nhân viên phải đổi ở lần đăng nhập đầu).</Alert>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Tìm tên, email, số điện thoại" className="w-full sm:w-80" />
        <FilterChips options={[['', 'Mọi trạng thái'], ['true', 'Hoạt động'], ['false', 'Đã khóa']]} value={active} onChange={setActive} label="Lọc trạng thái tài khoản" />
      </div>
      <div className="mt-4">
        <Card className={`overflow-x-auto p-0 ${list.loading ? 'list-busy' : 'list-ready'}`}>
          {!users ? <Spinner /> : users.length === 0 ? <EmptyResult filtered={Boolean(q || active || filter)} onReset={() => { setSearch(''); setActive(''); setFilter(''); }}>Chưa có tài khoản nào.</EmptyResult> : (
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-600"><tr>{['Họ tên', 'Liên hệ', 'Vai trò', 'Trạng thái', ''].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-t border-slate-200">
                    <td className="px-4 py-3 font-medium">{u.fullName}{u.mustChangePassword && <div className="text-xs text-amber-700">Chưa đổi mật khẩu tạm</div>}</td>
                    <td className="px-4 py-3">{u.email}<div className="text-xs text-slate-600">{u.phone}</div></td>
                    <td className="whitespace-nowrap px-4 py-3" title={u.venueId ? venueName(u.venueId) : undefined}>{u.roleName}{u.venueId && <div className="text-xs text-slate-500">{shortVenue(u.venueId)}</div>}</td>
                    <td className="px-4 py-3"><Badge tone={u.isActive ? 'green' : 'red'}>{u.isActive ? 'Hoạt động' : 'Đã khóa'}</Badge></td>
                    <td className="px-4 py-3 text-right">{u.id !== me.id && (
                      <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                        <Button kind="secondary" className="px-3 py-1 text-sm" onClick={() => toggle(u)}>{u.isActive ? 'Khóa' : 'Mở khóa'}</Button>
                        {(can('user.manage') || (u.role !== 'CUSTOMER' && (can('audit.view') || roles.length > 0))) && (
                          <ActionMenu>
                            {u.role !== 'CUSTOMER' && can('user.manage') && <MenuItem onClick={() => setEditing({ user: u, fullName: u.fullName, phone: u.phone, venueId: u.venueId ?? '' })}>Sửa thông tin</MenuItem>}
                            {u.role !== 'CUSTOMER' && roles.length > 0 && <MenuItem onClick={() => setAssigning({ user: u, roleId: u.roleId, venueId: u.venueId ?? '' })}>Đổi vai trò</MenuItem>}
                            {u.role !== 'CUSTOMER' && can('user.manage') && <MenuItem onClick={() => resetPassword(u)}>Đặt lại mật khẩu</MenuItem>}
                            {u.role !== 'CUSTOMER' && can('audit.view') && <MenuItem as={Link} to={`/quan-tri/nhat-ky?actor=${u.id}`}>Xem nhật ký</MenuItem>}
                            {can('user.manage') && <MenuItem danger onClick={() => setDeleting(u)}>Xóa vĩnh viễn</MenuItem>}
                          </ActionMenu>
                        )}
                      </div>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Pager data={list.data} page={list.page} onChange={list.setPage} loading={list.loading} />
      </div>
      {creating && (
        <Modal title="Tạo tài khoản nội bộ" onClose={() => setCreating(false)} footer={<><Button kind="ghost" onClick={() => setCreating(false)}>Đóng</Button><Button type="submit" form="create-user">Tạo tài khoản</Button></>}>
          <p className="mb-3 text-sm text-slate-600">Mật khẩu tạm hiện một lần sau khi tạo, nhân viên phải đổi ở lần đăng nhập đầu.</p>
          <form id="create-user" className="flex flex-col gap-3" onSubmit={create}>
            <Input label="Họ tên" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <Input label="Số điện thoại" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <Select label="Vai trò" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="STAFF">Lễ tân</option><option value="MANAGER">Quản lý</option><option value="ADMIN">Admin</option>
            </Select>
            {form.role !== 'ADMIN' && (
              <Select label="Cơ sở" required value={form.venueId} onChange={(e) => setForm({ ...form, venueId: e.target.value })}>
                <option value="">Chọn cơ sở</option>
                {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </Select>
            )}
          </form>
        </Modal>
      )}
      {deleting && <DeleteUser user={deleting} onClose={() => setDeleting(null)} onDone={finishDelete} />}
      {editing && (
        <Modal
          title={`Sửa thông tin: ${editing.user.fullName}`}
          onClose={() => setEditing(null)}
          footer={<><Button kind="ghost" onClick={() => setEditing(null)}>Đóng</Button><Button onClick={saveProfile} disabled={!editing.fullName.trim() || !editing.phone.trim()}>Lưu</Button></>}
        >
          <div className="flex flex-col gap-3">
            <Input label="Email (tên đăng nhập, không đổi)" value={editing.user.email} disabled />
            <Input label="Họ tên" value={editing.fullName} onChange={(e) => setEditing({ ...editing, fullName: e.target.value })} />
            <Input label="Số điện thoại" value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            {editing.user.role !== 'ADMIN' && (
              <Select label="Cơ sở làm việc" value={editing.venueId} onChange={(e) => setEditing({ ...editing, venueId: e.target.value })}>
                {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </Select>
            )}
            <p className="text-xs text-slate-600">Mọi thay đổi được ghi vào nhật ký hoạt động. Nhân viên đang trong ca thì chưa chuyển cơ sở được.</p>
          </div>
        </Modal>
      )}
      {assigning && (
        <Modal
          title={`Đổi vai trò: ${assigning.user.fullName}`}
          onClose={() => setAssigning(null)}
          footer={<><Button kind="ghost" onClick={() => setAssigning(null)}>Đóng</Button><Button onClick={assign}>Lưu</Button></>}
        >
          <div className="flex flex-col gap-3">
            <Select label="Vai trò" value={assigning.roleId} onChange={(e) => setAssigning({ ...assigning, roleId: e.target.value })}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            {assignedRole?.baseRole !== 'ADMIN' && (
              <Select label="Cơ sở" value={assigning.venueId} onChange={(e) => setAssigning({ ...assigning, venueId: e.target.value })}>
                <option value="">Chọn cơ sở</option>
                {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </Select>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
