import { useEffect } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { preferredLang, setLang } from '../lib/i18n';
import { Ball, ImageRotator } from './motion';
import LanguageSwitch from './LanguageSwitch';

// Khung trang đăng nhập, đăng ký, đổi mật khẩu: nửa trái là ảnh chuyển động, nửa phải là biểu mẫu
// eyebrow, title, points là câu tiếng Việt (đánh dấu msg), dịch ở đây
export default function AuthShell({ images, eyebrow, title, points = [], children }) {
  const { t } = useTranslation();
  useEffect(() => { setLang(preferredLang(), { persist: false }); }, []);
  return (
    <div className="grid min-h-svh grid-rows-[auto_1fr] bg-white lg:grid-cols-[1.15fr_1fr] lg:grid-rows-1">
      <section className="relative flex h-56 flex-col justify-end overflow-hidden bg-slate-900 p-6 text-white lg:h-auto lg:p-14">
        <ImageRotator images={images} interval={5500} />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-slate-950/30" />
        <Link to="/" className="absolute left-6 top-5 z-10 flex items-center gap-2 font-semibold lg:left-14 lg:top-10 lg:text-xl">
          <Ball className="h-6 w-6" />Pickleball Booking
        </Link>
        <div className="relative hero-rise">
          <p className="mb-2 text-sm font-semibold uppercase tracking-widest text-lime-300">{t(eyebrow)}</p>
          <h1 className="sport-title max-w-xl text-2xl leading-tight lg:text-5xl">{t(title)}</h1>
          <ul className="mt-6 hidden flex-col gap-3 lg:flex">
            {points.map((point, i) => (
              <li key={point} className="hero-rise flex items-center gap-3" style={{ animationDelay: `${150 * (i + 1)}ms` }}>
                <span className="h-0.5 w-6 bg-lime-300" />{t(point)}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="relative flex items-start justify-center p-6 pt-14 lg:items-center lg:p-12">
        <div className="absolute right-6 top-4 lg:top-6"><LanguageSwitch /></div>
        <div className="page-enter w-full max-w-md">{children}</div>
      </section>
    </div>
  );
}
