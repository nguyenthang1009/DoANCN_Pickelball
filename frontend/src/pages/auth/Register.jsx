import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { useSite } from '../../lib/site';
import { useTranslation } from 'react-i18next';
import { msg } from '../../lib/i18n';
import AuthShell from '../../components/AuthShell';
import { Alert, Button, Input, PasswordInput } from '../../components/ui';

const IMAGES = ['auth.register.1', 'auth.register.2', 'auth.register.3'];

export default function Register() {
  const { register } = useAuth();
  const { t } = useTranslation();
  const { notify } = useFeedback();
  const { media } = useSite();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const phoneError = form.phone && !/^0\d{9}$/.test(form.phone) ? t('Số điện thoại phải gồm 10 chữ số, bắt đầu bằng 0') : '';
  // Chỉ nhận Gmail để mã xác thực gửi tới được hộp thư thật (máy chủ kiểm tra lại)
  const emailError = form.email.trim() && !/^[^\s@+]+@gmail\.com$/i.test(form.email.trim()) ? t('Chỉ nhận địa chỉ Gmail (đuôi @gmail.com)') : '';

  async function submit(e) {
    e.preventDefault();
    if (phoneError || emailError) return;
    setError(''); setLoading(true);
    try {
      const res = await register({ ...form, fullName: form.fullName.trim(), email: form.email.trim() });
      if (res.verification) {
        notify.success(t('Đã gửi mã xác thực tới email của bạn'));
        navigate('/xac-thuc-email', { replace: true, state: res.verification });
        return;
      }
      notify.success(t('Tạo tài khoản thành công, chọn sân thôi!'));
      navigate('/dat-san', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      images={IMAGES.map(media)}
      eyebrow={msg('Gia nhập cộng đồng')}
      title={msg('Tạo tài khoản, vào sân ngay')}
      points={[msg('Đặt sân online mọi lúc'), msg('Lưu lịch đặt và vé QR trên một tài khoản'), msg('Không cần cài ứng dụng')]}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <h2 className="sport-title text-3xl">{t('Đăng ký')}</h2>
          <p className="text-sm text-slate-600">{t('Tạo tài khoản khách hàng chỉ trong một phút')}</p>
        </div>
        <Alert>{error}</Alert>
        <Input label={t('Họ và tên')} required value={form.fullName} onChange={set('fullName')} />
        <Input label="Gmail" type="email" autoComplete="email" placeholder="tenban@gmail.com" required value={form.email} onChange={set('email')} error={emailError} />
        <p className="-mt-2 text-xs text-slate-500">{t('Chúng tôi gửi mã 6 số tới Gmail này để xác thực tài khoản.')}</p>
        <Input label={t('Số điện thoại')} inputMode="numeric" required value={form.phone} onChange={set('phone')} error={phoneError} />
        <PasswordInput label={t('Mật khẩu (tối thiểu 8 ký tự)')} minLength={8} required value={form.password} onChange={set('password')} />
        <Button type="submit" loading={loading} className="w-full">{t('Đăng ký')}</Button>
        <p className="text-center text-sm text-slate-600">{t('Đã có tài khoản?')} <Link to="/dang-nhap" className="font-semibold text-teal-700">{t('Đăng nhập')}</Link></p>
      </form>
    </AuthShell>
  );
}
