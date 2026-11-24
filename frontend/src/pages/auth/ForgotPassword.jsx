import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api';
import { useSite } from '../../lib/site';
import AuthShell from '../../components/AuthShell';
import { Alert, Button, Input } from '../../components/ui';

export default function ForgotPassword() {
  const { media } = useSite();
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try { setMessage((await api('/auth/forgot-password', { method: 'POST', body: { email: email.trim() } })).message); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <AuthShell images={['auth.login.1', 'auth.login.2', 'auth.login.3'].map(media)} eyebrow="Lấy lại tài khoản" title="Quên mật khẩu cũng không sao" points={['Nhập email đã đăng ký', 'Mở thư và bấm nút trong vòng 30 phút', 'Đặt mật khẩu mới rồi đăng nhập']}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <h2 className="sport-title text-3xl">Quên mật khẩu</h2>
          <p className="text-sm text-slate-600">Chúng tôi gửi đường dẫn đặt mật khẩu mới qua email của bạn</p>
        </div>
        <Alert>{error}</Alert>
        {message ? <Alert kind="success">{message} Không thấy thư thì xem trong mục thư rác.</Alert> : (
          <>
            <Input label="Email đã đăng ký" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit" loading={busy} className="w-full">Gửi đường dẫn</Button>
          </>
        )}
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Tài khoản nhân viên, quản lý do quản trị viên cấp lại mật khẩu.</p>
        <Link to="/dang-nhap" className="text-center text-sm font-semibold text-teal-700">← Quay lại đăng nhập</Link>
      </form>
    </AuthShell>
  );
}
