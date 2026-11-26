import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useFeedback } from '../lib/feedback';
import { useBookingWatch } from '../lib/socket';
import { vnd } from '../lib/format';
import ServiceCart, { cartItems, cartTotal, ServiceThumb } from './ServiceCart';
import { Badge, Button, Card, Spinner } from './ui';

const STATUS = { PENDING: ['amber', 'Đang chờ giao'], DELIVERED: ['green', 'Đã giao'], REJECTED: ['red', 'Cơ sở từ chối'], CANCELLED: ['slate', 'Đã hủy'] };

// Khách đang chơi gọi nước, thuê thêm vợt: lễ tân mang ra sân và thu tiền (tiền mặt hoặc chuyển khoản) khi giao
// standalone: trang Gọi món riêng, mở sẵn thực đơn và lưới món rộng hơn
export default function OrderPanel({ booking, standalone = false }) {
  const { notify, confirm } = useFeedback();
  const [menu, setMenu] = useState(null);
  const [requests, setRequests] = useState([]);
  const [cart, setCart] = useState({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(standalone);

  const load = useCallback(() => {
    api(`/bookings/${booking.bookingCode}/menu`).then(setMenu).catch(() => setMenu({ canOrder: false, items: [] }));
    api(`/bookings/${booking.bookingCode}/requests`).then((d) => setRequests(d.requests)).catch(() => {});
  }, [booking.bookingCode]);
  useEffect(() => { load(); }, [load]);
  // Lễ tân giao hoặc từ chối: trang tự cập nhật trạng thái
  useBookingWatch(booking.bookingCode, load);

  async function send() {
    const total = cartTotal(menu.items, cart);
    const ok = await confirm({
      title: 'Gửi đơn gọi món?',
      message: 'Lễ tân sẽ mang ra sân và thu tiền khi giao (tiền mặt hoặc chuyển khoản). Giá chốt lúc giao.',
      details: [['Sân', menu.courtName.replace(/\s*\(.*\)/, '')], ['Tạm tính', vnd(total)]],
      confirmText: 'Gửi đơn',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api(`/bookings/${booking.bookingCode}/requests`, { method: 'POST', body: { items: cartItems(cart), note: note.trim() || undefined } });
      notify.success('Đã gửi đơn, lễ tân sẽ mang ra sân ngay');
      setCart({}); setNote(''); setOpen(standalone); load();
      window.dispatchEvent(new Event('pkb:playing-refresh'));
    } catch (e) { notify.error(e.message); } finally { setBusy(false); }
  }

  async function cancel(r) {
    if (!(await confirm({ title: 'Hủy đơn gọi món?', message: 'Chỉ hủy được khi lễ tân chưa giao.', confirmText: 'Hủy đơn', tone: 'warning', cancelText: 'Giữ đơn' }))) return;
    try { await api(`/service-requests/${r.id}/cancel`, { method: 'POST' }); load(); window.dispatchEvent(new Event('pkb:playing-refresh')); } catch (e) { notify.error(e.message); }
  }

  if (!menu) return <Spinner />;
  if (!menu.canOrder && requests.length === 0) return null;
  const count = Object.values(cart).reduce((s, n) => s + n, 0);
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Gọi nước, thuê vợt</h2>
          <p className="text-xs text-slate-600">{menu.canOrder ? `Giao tận sân tới ${menu.endTime}, trả tiền khi nhận` : 'Đã hết giờ chơi, không gọi thêm được'}</p>
        </div>
        {menu.canOrder && !open && <Button className="px-3 py-1.5 text-sm" onClick={() => setOpen(true)}>Gọi món</Button>}
      </div>
      {open && menu.canOrder && (
        <div className="flex flex-col gap-3 border-t border-slate-200 pt-3">
          {menu.items.length === 0 ? <p className="text-sm text-slate-600">Cơ sở chưa có món nào.</p> : <ServiceCart services={menu.items} cart={cart} onChange={setCart} columns={standalone ? 'grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]' : 'grid-cols-2'} />}
          <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 200))} placeholder="Ghi chú (VD: nước lạnh, vợt nhẹ)" className="h-10 rounded-lg border border-slate-200 px-3 text-sm" aria-label="Ghi chú cho lễ tân" />
          {/* Trang Gọi món: thanh gửi đơn bám đáy màn hình để trên điện thoại không phải cuộn xuống */}
          <div className={`flex items-center justify-between gap-2 ${standalone ? 'sticky bottom-3 z-10 rounded-xl border border-teal-700/30 bg-white/90 p-3 shadow-lg backdrop-blur' : ''}`}>
            <span className="text-sm">Tạm tính <b>{vnd(cartTotal(menu.items, cart))}</b></span>
            <div className="flex gap-2">
              {standalone
                ? <Button kind="ghost" onClick={() => setCart({})} disabled={!count}>Xóa giỏ</Button>
                : <Button kind="ghost" onClick={() => { setOpen(false); setCart({}); }}>Đóng</Button>}
              <Button onClick={send} loading={busy} disabled={!count}>Gửi đơn ({count})</Button>
            </div>
          </div>
        </div>
      )}
      {requests.length > 0 && (
        <ul className="flex flex-col divide-y divide-slate-200 border-t border-slate-200">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-col gap-1 py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-600">{new Date(r.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</span>
                <Badge tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Badge>
              </div>
              {r.items.map((i) => (
                <div key={i.serviceId} className="flex items-center gap-2"><ServiceThumb item={i} className="h-7 w-7" /><span className="flex-1">{i.name}</span><span>×{i.quantity}</span></div>
              ))}
              <div className="flex items-center justify-between">
                <span>Tạm tính {vnd(r.totalAmount)}</span>
                {r.status === 'PENDING' && <button type="button" className="text-sm font-semibold text-red-700" onClick={() => cancel(r)}>Hủy</button>}
              </div>
              {r.rejectReason && <p className="text-xs text-red-700">Lý do: {r.rejectReason}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
