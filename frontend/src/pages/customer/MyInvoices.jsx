import { useState } from 'react';
import { msg } from '../../lib/i18n';
import { useDebounced, usePaged } from '../../lib/usePaged';
import { EmptyResult, FilterChips, Pager, SearchBox } from '../../components/ListTools';
import { Alert, Card, Spinner } from '../../components/ui';
import { useTranslation } from 'react-i18next';
import InvoiceTable from '../shared/InvoiceTable';

const TYPES = [['', msg('Tất cả')], ['SALE', msg('Bán hàng')], ['CREDIT', msg('Điều chỉnh giảm')]];

export default function MyInvoices() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const q = useDebounced(search);
  const { data, error, loading, page, setPage } = usePaged('/invoices/my', { q, type });
  const invoices = data?.invoices;
  const filtered = Boolean(q || type);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="sport-title text-3xl">{t('Hóa đơn của tôi')}</h1>
        <p className="text-sm text-slate-600">{t('Mọi khoản đã thanh toán và hoàn tiền của bạn')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FilterChips options={TYPES.map(([v, label]) => [v, t(label)])} value={type} onChange={setType} label={t('Lọc loại hóa đơn')} />
        <SearchBox value={search} onChange={setSearch} placeholder={t('Tìm số hóa đơn, mã đơn')} className="w-full sm:w-72" />
      </div>
      <Alert>{error}</Alert>
      <Card className={`p-0 ${loading ? 'list-busy' : 'list-ready'}`}>
        {!invoices ? <Spinner /> : invoices.length === 0 && filtered ? <EmptyResult filtered onReset={() => { setSearch(''); setType(''); }} /> : <InvoiceTable invoices={invoices} />}
      </Card>
      <Pager data={data} page={page} onChange={setPage} loading={loading} />
    </div>
  );
}
