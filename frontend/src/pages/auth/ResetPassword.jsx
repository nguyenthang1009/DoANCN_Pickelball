import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import { useSite } from '../../lib/site';
import AuthShell from '../../components/AuthShell';
import { Alert, Button, Input } from '../../components/ui';

// Mã nằm sau dấu # nên trình duyệt không gửi lên máy chủ khi mở trang; đọc xong thì xóa khỏi thanh địa chỉ
export default function ResetPassword() {
  const { media } = useSite();
  const { notify } = useFeedback();
  const navigate = useNavigate();
  const [token] = useState(() => window.location.hash.slice(1));
  const [form, setForm] = useState({ password: '', again: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname); }, []);

  async function submit(e) {
    e.preventDefault();
    if (form.password !== form.again) { setError('Hai lần nhập mật khẩu chưa giống nhau'); return; }
    setBusy(true); setError('');
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, newPassword: form.password } });
      notify.success('Đã đổi mật khẩu, mời bạn đăng nhập');
      navigate('/dang-nhap', { replace: true });
    } catch (err) { setError(err.message); setBusy(false); }
  }
  return (
    <AuthShell images={['auth.login.1', 'auth.login.2', 'auth.login.3'].map(media)} eyebrow="Lấy lại tài khoản" title="Đặt mật khẩu mới" points={['Ít nhất 8 ký tự', 'Không dùng lại mật khẩu của nơi khác', 'Các thiết bị cũ sẽ bị đăng xuất']}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <h2 className="sport-title text-3xl">Đặt mật khẩu mới</h2>
        <Alert>{error}</Alert>
        {!token ? <Alert kind="warning">Đường dẫn thiếu thông tin. Hãy mở lại từ thư hoặc yêu cầu gửi thư mới.</Alert> : (
          <>
            <Input label="Mật khẩu mới" type="password" autoComplete="new-password" minLength={8} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <Input label="Nhập lại mật khẩu mới" type="password" autoComplete="new-password" minLength={8} required value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} />
            <Button type="submit" loading={busy} className="w-full">Đổi mật khẩu</Button>
          </>
        )}
        <Link to="/quen-mat-khau" className="text-center text-sm font-semibold text-teal-700">Yêu cầu gửi thư mới</Link>
      </form>
    </AuthShell>
  );
}
