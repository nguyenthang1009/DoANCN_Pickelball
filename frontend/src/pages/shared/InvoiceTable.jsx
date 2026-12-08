import { Link } from 'react-router';
import { dateTime, vnd } from '../../lib/format';
import { Badge } from '../../components/ui';
import { useTranslation } from 'react-i18next';
import { venueName } from '../../lib/format';

// Bảng hóa đơn dùng chung cho khách và nhân sự
export default function InvoiceTable({ invoices, showVenue = false }) {
  const { t } = useTranslation();
  const headers = [t('Số hóa đơn'), t('Loại'), t('Người mua'), t('Thời gian'), t('Thanh toán'), t('Tổng')];
  const kind = (i) => (i.type === 'CREDIT' ? <Badge tone="amber">{t('Điều chỉnh giảm')}</Badge> : <Badge tone="green">{t('Bán hàng')}</Badge>);
  const total = (i) => `${i.type === 'CREDIT' ? '−' : ''}${vnd(i.total)}`;
  return (
    <>
      {/* Điện thoại: mỗi hóa đơn một thẻ, không phải kéo ngang cả bảng */}
      <ul className="divide-y divide-slate-200 lg:hidden">
        {invoices.length === 0 && <li className="px-4 py-8 text-center text-slate-600">{t('Chưa có hóa đơn nào.')}</li>}
        {invoices.map((i) => (
          <li key={i.invoiceNo}>
            <Link to={`/hoa-don/${i.invoiceNo}`} className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-slate-50">
              <span className="flex items-center justify-between gap-2"><span className="font-semibold text-teal-700">{i.invoiceNo}</span>{kind(i)}</span>
              <span className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 truncate text-slate-600">{i.buyerName}{showVenue ? ` · ${venueName(i.venueName)}` : ''}</span><span className="shrink-0 font-semibold">{total(i)}</span></span>
              <span className="text-xs text-slate-500">{dateTime(i.createdAt)} · {i.paymentMethod === 'CASH' ? t('Tiền mặt') : 'VietQR'} · {t('thuế {{amount}}', { amount: vnd(i.vatAmount) })}</span>
            </Link>
          </li>
        ))}
      </ul>
    <div className="hidden overflow-x-auto lg:block">
      <table className="w-full text-left text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
        <thead className="text-xs text-slate-600"><tr>{headers.map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {invoices.length === 0 && <tr><td colSpan={headers.length} className="px-4 py-8 text-center text-slate-600">{t('Chưa có hóa đơn nào.')}</td></tr>}
          {invoices.map((i) => (
            <tr key={i.invoiceNo} className="border-t border-slate-200">
              <td className="px-4 py-3 font-semibold"><Link to={`/hoa-don/${i.invoiceNo}`} className="text-teal-700 hover:underline">{i.invoiceNo}</Link></td>
              <td className="px-4 py-3">{kind(i)}</td>
              <td className="px-4 py-3">{i.buyerName}{showVenue && <div className="text-xs text-slate-500">{i.venueName?.replace('Cụm sân Pickleball ', '')}</div>}</td>
              <td className="px-4 py-3">{dateTime(i.createdAt)}</td>
              <td className="px-4 py-3">{i.paymentMethod === 'CASH' ? t('Tiền mặt') : 'VietQR'}</td>
              <td className="px-4 py-3 text-right"><span className="font-semibold">{total(i)}</span><div className="whitespace-normal text-xs text-slate-500">{t('chưa thuế {{amount}}', { amount: vnd(i.subtotal) })} · {t('thuế {{amount}}', { amount: vnd(i.vatAmount) })}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}
