import { useState } from 'react';
import { useDebounced, usePaged } from '../../lib/usePaged';
import { EmptyResult, FilterChips, Pager, SearchBox } from '../../components/ListTools';
import { todayVN, vnd } from '../../lib/format';
import { useVenueScope } from '../../lib/useVenueScope';
import PageHeader from '../../components/PageHeader';
import StatCard from '../../components/StatCard';
import { Alert, Card, Input, Spinner } from '../../components/ui';
import InvoiceTable from '../shared/InvoiceTable';

// Hóa đơn của cơ sở theo khoảng ngày; Admin xem toàn chuỗi hoặc từng cơ sở
export default function Invoices() {
  const scope = useVenueScope();
  const [range, setRange] = useState({ from: todayVN(), to: todayVN() });
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [method, setMethod] = useState('');
  const q = useDebounced(search);
  const { data, error, loading, page, setPage } = usePaged('/invoices', { ...range, q, type, method, venueId: scope.isAdmin && scope.venueId ? scope.venueId : '' });
  // Tổng do máy chủ tính trên mọi hóa đơn khớp bộ lọc, không chỉ trang đang xem
  const signed = (key) => data?.totals?.[key] ?? 0;
  const filtered = Boolean(q || type || method);
  return (
    <div>
      <PageHeader title="Hóa đơn" subtitle="Mỗi khoản thu tự sinh hóa đơn, không sửa, không xóa được" scope={scope} allowAll>
        <Input label="Từ ngày" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <Input label="Đến ngày" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Tìm số hóa đơn, mã đơn, khách" className="w-full sm:w-72" />
        <FilterChips options={[['', 'Mọi loại'], ['SALE', 'Bán hàng'], ['CREDIT', 'Điều chỉnh giảm']]} value={type} onChange={setType} label="Lọc loại hóa đơn" />
        <FilterChips options={[['', 'Mọi cách trả'], ['CASH', 'Tiền mặt'], ['VIETQR', 'VietQR']]} value={method} onChange={setMethod} label="Lọc cách thanh toán" />
      </div>
      <Alert>{error}</Alert>
      {!data ? <Spinner /> : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label="Thực thu" value={signed('total')} format={vnd} icon="wallet" tone="teal" />
            <StatCard label="Doanh thu chưa thuế" value={signed('subtotal')} format={vnd} icon="chart" delay={80} />
            <StatCard label="Thuế GTGT đầu ra" value={signed('vatAmount')} format={vnd} icon="tax" delay={160} />
          </div>
          <Card className={`p-0 ${loading ? 'list-busy' : 'list-ready'}`}>
            {data.invoices.length === 0 && filtered ? <EmptyResult filtered onReset={() => { setSearch(''); setType(''); setMethod(''); }} /> : <InvoiceTable invoices={data.invoices} showVenue={scope.isAdmin} />}
          </Card>
          <Pager data={data} page={page} onChange={setPage} loading={loading} />
        </div>
      )}
    </div>
  );
}
