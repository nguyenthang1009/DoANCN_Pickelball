import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { msg } from '../../lib/i18n';
import { useSite } from '../../lib/site';
import AuthShell from '../../components/AuthShell';
import OtpInput from '../../components/OtpInput';
import { Alert, Button, Input } from '../../components/ui';

const KEY = 'pkb_verify';
const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } };
const save = (v) => { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* chế độ riêng tư: vẫn dùng được trong trang này */ } };

// Xác thực email bằng mã OTP sau khi đăng ký (hoặc khi đăng nhập mà chưa xác thực).
// Email lấy từ trang trước, không để trên thanh địa chỉ; tải lại trang thì đọc lại trong phiên duyệt web này.
export default function VerifyEmail() {
  const { t } = useTranslation();
  const { verifyEmail } = useAuth();
  const { notify } = useFeedback();
  const { media } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  const [state] = useState(() => {
    const v = location.state?.email ? location.state : load();
    if (v?.email) save({ email: v.email, codeMinutes: v.codeMinutes, from: v.from });
    return v;
  });
  const [email, setEmail] = useState(state?.email ?? '');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(state?.resendIn ?? 60);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const submit = useCallback(async (value = code) => {
    if (busy || value.length !== 6) return;
    setBusy(true); setError('');
    try {
      const user = await verifyEmail(email.trim(), value);
      try { sessionStorage.removeItem(KEY); } catch { /* bỏ qua */ }
      notify.success(t('Xác thực thành công. Chào {{name}}, chọn sân thôi!', { name: user.fullName }));
      navigate(state?.from || '/dat-san', { replace: true });
    } catch (err) {
      const left = err.details?.attemptsLeft;
      setError(left > 0 ? t('Mã chưa đúng, bạn còn {{n}} lần thử', { n: left }) : left === 0 ? t('Mã đã hết lượt thử. Hãy bấm gửi lại mã mới') : err.message);
      setCode('');
      setBusy(false);
    }
  }, [busy, code, email, verifyEmail, notify, t, navigate, state]);

  async function resend() {
    setError('');
    try {
      const r = await api('/auth/resend-code', { method: 'POST', body: { email: email.trim() } });
      setWait(r.resendIn ?? 60);
      notify.info(t('Nếu email này đang chờ xác thực, mã mới đã được gửi'));
    } catch (err) { setError(err.message); }
  }

  return (
    <AuthShell images={['auth.register.1', 'auth.register.2', 'auth.register.3'].map(media)} eyebrow={msg('Một bước nữa')} title={msg('Xác thực email để bảo vệ tài khoản')} points={[msg('Mở hộp thư Gmail của bạn'), msg('Nhập mã 6 số trong thư'), msg('Xong là đặt sân được ngay')]}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex flex-col gap-4">
        <div>
          <h2 className="sport-title text-3xl">{t('Nhập mã xác thực')}</h2>
          {state?.email
            ? <p className="text-sm text-slate-600">{t('Chúng tôi đã gửi mã 6 số tới')} <b className="text-slate-900">{state.email}</b>. {t('Mã dùng được trong {{n}} phút.', { n: state.codeMinutes ?? 10 })}</p>
            : <p className="text-sm text-slate-600">{t('Nhập email đã đăng ký rồi bấm gửi mã.')}</p>}
        </div>
        {!state?.email && <Input label={t('Email đã đăng ký')} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        <Alert>{error}</Alert>
        <OtpInput value={code} onChange={setCode} onComplete={submit} disabled={busy || !email.trim()} error={Boolean(error)} />
        <Button type="submit" loading={busy} disabled={code.length !== 6 || !email.trim()} className="w-full">{t('Xác thực')}</Button>
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-slate-600">{t('Không nhận được thư?')}</span>
          <button type="button" onClick={resend} disabled={wait > 0 || !email.trim()} className="font-semibold text-teal-700 disabled:cursor-not-allowed disabled:text-slate-400">
            {wait > 0 ? t('Gửi lại sau {{n}} giây', { n: wait }) : t('Gửi lại mã')}
          </button>
        </div>
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{t('Xem cả mục Thư rác hoặc Quảng cáo. Không đưa mã cho bất kỳ ai.')}</p>
        <Link to="/dang-nhap" className="text-center text-sm font-semibold text-teal-700">← {t('Quay lại đăng nhập')}</Link>
      </form>
    </AuthShell>
  );
}
