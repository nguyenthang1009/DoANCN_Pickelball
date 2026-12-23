import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { venueName } from '../lib/format';
import { useSite } from '../lib/site';
import { Icon } from './icons';

const phoneText = (v) => v.replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3');
const mapLink = (v) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.address)}`;

function Channel({ href, badge, tone, title, text, external = true }) {
  return (
    <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className="lift flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3">
      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl font-bold text-white ${tone}`} aria-hidden="true">{badge}</span>
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        <span className="block truncate text-sm text-slate-600">{text}</span>
      </span>
    </a>
  );
}

// Liên hệ cạnh phần câu hỏi: kênh nào Admin đã nhập (Ảnh & nội dung) mới hiện, không bịa số. Địa chỉ cơ sở luôn có.
export default function ContactPanel({ venues }) {
  const { t } = useTranslation();
  const { settings } = useSite();
  const { can } = useAuth();
  const { hotline = '', zalo = '', facebook = '' } = settings;
  const dial = hotline.replace(/[^\d+]/g, '');
  const zaloIsLink = zalo.startsWith('https://');
  const missing = [!dial && 'số điện thoại', !zalo && 'Zalo', !facebook && 'Facebook'].filter(Boolean);

  return (
    <aside className="flex flex-col gap-4 rounded-2xl border border-teal-100 bg-teal-50 p-5 lg:p-6" aria-labelledby="lien-he-title">
      <div>
        <h3 id="lien-he-title" className="text-xl font-semibold">{t('Chưa thấy câu trả lời?')}</h3>
        <p className="mt-1 text-slate-600">{dial || zalo || facebook ? t('Liên hệ với chúng tôi qua kênh bạn tiện nhất.') : t('Ghé quầy lễ tân, chúng tôi hỗ trợ bạn ngay tại sân.')}</p>
      </div>
      {(dial || zalo || facebook) && (
        <div className="grid gap-3">
          {dial && <Channel external={false} href={`tel:${dial}`} tone="bg-teal-700" badge={<Icon name="phone" />} title={t('Gọi điện thoại')} text={phoneText(hotline)} />}
          {zalo && <Channel href={zaloIsLink ? zalo : `https://zalo.me/${zalo}`} tone="bg-[#0068ff] text-xs" badge="Zalo" title={t('Nhắn Zalo')} text={zaloIsLink ? zalo.replace('https://', '') : phoneText(zalo)} />}
          {facebook && <Channel href={facebook} tone="bg-[#1877f2] text-2xl" badge="f" title={t('Nhắn Facebook')} text={facebook.replace(/^https:\/\/(www\.)?/, '')} />}
        </div>
      )}
      {can('site.manage') && missing.length > 0 && (
        <p className="rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Chỉ Admin thấy: chưa nhập {missing.join(', ')}. <Link to="/quan-tri/noi-dung?tab=settings" className="font-semibold underline">Nhập thông tin liên hệ</Link>
        </p>
      )}
      {venues.length > 0 && (
        <ul className="flex flex-col gap-3 border-t border-teal-200 pt-4 text-sm">
          {venues.map((v) => (
            <li key={v.id} className="flex items-start gap-3">
              <Icon name="venue" className="mt-0.5 h-5 w-5 shrink-0 text-teal-700" />
              <span className="min-w-0 flex-1">
                <b className="block font-semibold">{venueName(v.name)}</b>
                <span className="block text-slate-600">{v.address}</span>
              </span>
              <span className="shrink-0 text-right">
                <a href={mapLink(v)} target="_blank" rel="noopener noreferrer" aria-label={t('Chỉ đường tới {{name}}', { name: venueName(v.name) })} className="block font-semibold text-teal-700 hover:underline">{t('Chỉ đường')}</a>
                <span className="block text-slate-600">{v.openTime}–{v.closeTime}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
