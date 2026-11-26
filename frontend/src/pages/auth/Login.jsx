import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth, homeFor } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { useSite } from '../../lib/site';
import { useTranslation } from 'react-i18next';
import { msg } from '../../lib/i18n';
import AuthShell from '../../components/AuthShell';
import { Alert, Button, Input } from '../../components/ui';

const IMAGES = ['auth.login.1', 'auth.login.2', 'auth.login.3'];

export default function Login() {
  const { login } = useAuth();
  const { t } = useTranslation();
  const { notify } = useFeedback();
  const { media } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ identifier: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      const user = await login(form.identifier.trim(), form.password);
      notify.success(t('Chào {{name}}, sẵn sàng ra sân!', { name: user.fullName }));
      const back = location.state?.from;
      navigate(user.role === 'CUSTOMER' && back ? back : homeFor(user), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      images={IMAGES.map(media)}
      eyebrow={msg('Sẵn sàng ra sân')}
      title={msg('Giờ đẹp đang chờ bạn')}
      points={[msg('Xem lịch trống theo thời gian thực'), msg('Giữ chỗ, thanh toán VietQR, tự xác nhận'), msg('Đến sân, đưa mã QR cho lễ tân là vào chơi')]}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <h2 className="sport-title text-3xl">{t('Đăng nhập')}</h2>
          <p className="text-sm text-slate-600">{t('Dùng email hoặc số điện thoại đã đăng ký')}</p>
        </div>
        <Alert>{error}</Alert>
        <Input label={t('Email hoặc số điện thoại')} name="identifier" autoComplete="username" required value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} />
        <Input label={t('Mật khẩu')} name="password" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <Button type="submit" loading={loading} className="w-full">{t('Đăng nhập')}</Button>
        <Link to="/quen-mat-khau" className="text-center text-sm font-semibold text-teal-700">{t('Quên mật khẩu?')}</Link>
        <p className="text-center text-sm text-slate-600">{t('Chưa có tài khoản?')} <Link to="/dang-ky" className="font-semibold text-teal-700">{t('Đăng ký')}</Link></p>
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{t('Nhân viên và quản lý đăng nhập lần đầu bằng mật khẩu được cấp sẽ phải đổi mật khẩu mới.')}</p>
        <Link to="/dat-san" className="text-center text-sm text-slate-600 hover:text-slate-900">← {t('Xem lịch sân không cần đăng nhập')}</Link>
      </form>
    </AuthShell>
  );
}
