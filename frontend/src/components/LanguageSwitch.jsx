import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { setLang } from '../lib/i18n';

// Nút chọn ngôn ngữ VI | EN, nền trượt sang ô đang chọn. Khách đã đăng nhập: lưu vào tài khoản để thư gửi đúng ngôn ngữ.
export default function LanguageSwitch({ dark = false, className = '' }) {
  const { i18n, t } = useTranslation();
  const { user } = useAuth();
  const current = i18n.language === 'en' ? 'en' : 'vi';
  function choose(lng) {
    if (lng === current) return;
    if (user?.role === 'CUSTOMER') api('/account/locale', { method: 'PUT', body: { locale: lng } }).catch(() => {});
    setLang(lng);
  }
  return (
    <div role="group" aria-label={t('Ngôn ngữ')} className={`lang-switch ${dark ? 'lang-switch-dark' : ''} ${className}`} data-lang={current}>
      <span className="lang-switch-thumb" aria-hidden="true" />
      {[['vi', 'VI', 'Tiếng Việt'], ['en', 'EN', 'English']].map(([lng, short, name]) => (
        <button key={lng} type="button" lang={lng} aria-pressed={current === lng} title={name} onClick={() => choose(lng)}>{short}</button>
      ))}
    </div>
  );
}
