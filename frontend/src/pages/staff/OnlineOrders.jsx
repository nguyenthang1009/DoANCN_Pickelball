import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useFeedback } from '../../lib/feedback';
import { useRequestsWatch } from '../../lib/socket';
import { vnd } from '../../lib/format';
import { useVenueScope } from '../../lib/useVenueScope';
import PageHeader from '../../components/PageHeader';
import { ServiceThumb } from '../../components/ServiceCart';
import { Alert, Badge, Button, Card, Spinner } from '../../components/ui';

const STATUS = { PENDING: ['amber', 'Chờ giao'], DELIVERED: ['green', 'Đã giao'], REJECTED: ['red', 'Đã từ chối'], CANCELLED: ['slate', 'Khách hủy'] };
const time = (v) => new Date(v).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

// Đơn khách gọi từ sân: lễ tân mang món ra, thu tiền rồi bấm "Đã giao". Bấm giao là ghi hóa đơn bán hàng như bán tại quầy.
export default function OnlineOrders() {
  const scope = useVenueScope();
  const { notify, confirm } = useFeedback();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const seen = useRef(null);
  const [fresh, setFresh] = useState(new Set());

  const load = useCallback(() => {
    if (!scope.venueId) return;
    api(`/venues/${scope.venueId}/service-requests`).then((d) => {
      // Đơn mới đến kể từ lần tải trước: nháy viền và báo cho lễ tân
      const ids = new Set(d.requests.filter((r) => r.status === 'PENDING').map((r) => r.id));
      if (seen.current) {
        const added = [...ids].filter((id) => !seen.current.has(id));
        if (added.length) { setFresh(new Set(added)); notify.info(`Có ${added.length} đơn gọi món mới`); }
      }
      seen.current = ids;
      setList(d.requests);
    }).catch((e) => setError(e.message));
  }, [scope.venueId, notify]);
  useEffect(() => { seen.current = null; setList(null); load(); }, [load]);
  useRequestsWatch(scope.venueId, load);

  async function deliver(r, paymentMethod) {
    const ok = await confirm({
      title: `Đã giao và thu ${vnd(r.totalAmount)}?`,
      message: `Ghi hóa đơn bán hàng ${paymentMethod === 'CASH' ? 'thu tiền mặt' : 'chuyển khoản'} cho ${r.courtName.replace(/\s*\(.*\)/, '')}. Giá chốt theo bảng giá hiện tại.`,
      details: r.items.map((i) => [i.name, `×${i.quantity}`]),
      confirmText: 'Đã giao, đã thu tiền',
    });
    if (!ok) return;
    setBusy(r.id);
    try { await api(`/service-requests/${r.id}/deliver`, { method: 'POST', body: { paymentMethod } }); notify.success(`Đã giao đơn ${r.courtName.replace(/\s*\(.*\)/, '')}`); load(); } catch (e) { notify.error(e.message); load(); } finally { setBusy(null); }
  }

  async function reject(r) {
    const reason = await confirm({ title: 'Từ chối đơn gọi món?', message: 'Khách sẽ thấy lý do trên điện thoại.', tone: 'danger', confirmText: 'Từ chối', cancelText: 'Quay lại', input: { label: 'Lý do', placeholder: 'VD: Hết nước điện giải' } });
    if (!reason) return;
    setBusy(r.id);
    try { await api(`/service-requests/${r.id}/reject`, { method: 'POST', body: { reason } }); load(); } catch (e) { notify.error(e.message); load(); } finally { setBusy(null); }
  }

  const pending = list?.filter((r) => r.status === 'PENDING') ?? [];
  const done = list?.filter((r) => r.status !== 'PENDING') ?? [];
  return (
    <div>
      <PageHeader title="Đơn gọi món" subtitle={list ? `${pending.length} đơn chờ giao` : ''} scope={scope} />
      <Alert>{error}</Alert>
      {!list ? <Spinner /> : (
        <div className="flex flex-col gap-6">
          {pending.length === 0 && <Card className="py-10 text-center text-slate-600">Chưa có đơn nào đang chờ. Đơn mới sẽ hiện ngay tại đây.</Card>}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {pending.map((r) => (
              <Card key={r.id} className={`flex flex-col gap-3 ${fresh.has(r.id) ? 'order-new' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-semibold">{r.courtName.replace(/\s*\(.*\)/, '')}</p>
                    <p className="text-xs text-slate-600">{r.customerName} · {r.customerPhone} · gọi lúc {time(r.createdAt)}{r.endTime ? ` · chơi tới ${r.endTime}` : ''}</p>
                  </div>
                  <Badge tone="amber">Chờ giao</Badge>
                </div>
                <ul className="flex flex-col gap-1.5">
                  {r.items.map((i) => (
                    <li key={i.serviceId} className="flex items-center gap-2 text-sm"><ServiceThumb item={i} className="h-9 w-9" /><span className="flex-1">{i.name}</span><b>×{i.quantity}</b></li>
                  ))}
                </ul>
                {r.note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Ghi chú: {r.note}</p>}
                <p className="text-sm">Tạm tính <b>{vnd(r.totalAmount)}</b></p>
                <div className="flex flex-wrap gap-2">
                  <Button className="flex-1" loading={busy === r.id} onClick={() => deliver(r, 'CASH')}>Giao · tiền mặt</Button>
                  <Button kind="secondary" className="flex-1" disabled={busy === r.id} onClick={() => deliver(r, 'VIETQR')}>Giao · chuyển khoản</Button>
                  <Button kind="ghost" className="text-red-700" disabled={busy === r.id} onClick={() => reject(r)}>Từ chối</Button>
                </div>
              </Card>
            ))}
          </div>
          {done.length > 0 && (
            <Card className="overflow-x-auto p-0">
              <h2 className="px-4 pt-4 font-semibold">Đã xử lý hôm nay</h2>
              <table className="mt-2 w-full text-left text-sm">
                <thead className="text-xs text-slate-600"><tr>{['Giờ gọi', 'Sân', 'Khách', 'Món', 'Tạm tính', 'Trạng thái', 'Người xử lý'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {done.map((r) => (
                    <tr key={r.id} className="border-t border-slate-200">
                      <td className="px-4 py-2">{time(r.createdAt)}</td>
                      <td className="px-4 py-2">{r.courtName.replace(/\s*\(.*\)/, '')}</td>
                      <td className="px-4 py-2">{r.customerName}</td>
                      <td className="px-4 py-2">{r.items.map((i) => `${i.name} ×${i.quantity}`).join(', ')}</td>
                      <td className="px-4 py-2">{vnd(r.totalAmount)}</td>
                      <td className="px-4 py-2"><Badge tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Badge>{r.rejectReason && <div className="text-xs text-slate-600">{r.rejectReason}</div>}</td>
                      <td className="px-4 py-2">{r.handledBy ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
