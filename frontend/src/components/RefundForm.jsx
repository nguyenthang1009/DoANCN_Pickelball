import { useEffect, useState } from 'react';
import { api, uploadImage } from '../lib/api';
import { bankName, decodeQrImage, parseVietQr } from '../lib/vietqr';
import { Input } from './ui';
import i18n from '../lib/i18n';
import { venueName as venueLabel } from '../lib/format';

const t = (k, o) => i18n.t(k, o);

const MAX_SIZE = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const emptyRefund = { method: 'TRANSFER', accountName: '', accountNo: '', bankBin: '', note: '', file: null };
export const refundReady = (form, current) => form.method === 'CASH' || Boolean(form.file || current?.hasQr);

// Gửi lựa chọn rồi gửi ảnh mã QR (nếu có ảnh mới)
export async function saveRefund(code, form, { infoSent = false } = {}) {
  if (!infoSent) await api(`/bookings/${code}/refund-info`, { method: 'PUT', body: refundBody(form) });
  if (form.method === 'TRANSFER' && form.file) await uploadImage(`/bookings/${code}/refund-qr`, form.file);
}
export const refundBody = ({ method, accountName, accountNo, bankBin, note }) => ({ method, accountName: accountName.trim(), accountNo, bankBin, note: note.trim() });

// Khách chọn cách nhận tiền hoàn: chuyển khoản kèm ảnh mã QR nhận tiền, hoặc tiền mặt tại cơ sở
export default function RefundForm({ value, onChange, current, venueName }) {
  const [preview, setPreview] = useState(null);
  const [check, setCheck] = useState(null); // kết quả đọc mã QR trong ảnh
  const set = (patch) => onChange({ ...value, ...patch });
  useEffect(() => {
    if (!value.file) { setPreview(null); return undefined; }
    const url = URL.createObjectURL(value.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value.file]);

  async function pick(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!TYPES.includes(file.type)) { setCheck({ error: t('Chỉ nhận ảnh JPG, PNG hoặc WebP.') }); return; }
    if (file.size > MAX_SIZE) { setCheck({ error: t('Ảnh lớn hơn 5 MB, hãy chọn ảnh nhỏ hơn.') }); return; }
    set({ file, accountNo: '', bankBin: '' });
    setCheck({ reading: true });
    const text = await decodeQrImage(file);
    const found = parseVietQr(text);
    onChange((old) => ({ ...old, file, accountNo: found?.accountNo ?? '', bankBin: found?.bankBin ?? '' }));
    setCheck(found ? { found } : { warn: text ? t('Mã QR này không phải mã nhận tiền ngân hàng. Hãy chọn mã QR nhận tiền trong ứng dụng ngân hàng của bạn.') : t('Chưa đọc được mã QR trong ảnh. Hãy chọn ảnh rõ hơn để quản lý quét được.') });
  }

  const option = (method, title, text) => (
    <label className={`flex flex-1 cursor-pointer items-start gap-3 rounded-xl border p-3 ${value.method === method ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
      <input type="radio" name="refundMethod" className="mt-1" checked={value.method === method} onChange={() => set({ method })} />
      <span><span className="block font-semibold">{title}</span><span className="block text-xs text-slate-600">{text}</span></span>
    </label>
  );
  const image = preview ?? (current?.hasQr ? current.qrUrl : null);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-semibold">{t('Bạn muốn nhận lại tiền bằng cách nào?')}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        {option('TRANSFER', t('Chuyển khoản'), t('Gửi ảnh mã QR nhận tiền của bạn'))}
        {option('CASH', t('Tiền mặt'), t('Nhận tại {{venue}}', { venue: venueName ? venueLabel(venueName) : t('cơ sở') }))}
      </div>
      {value.method === 'TRANSFER' ? (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-3">
            {image ? <img src={image} alt={t('Mã QR nhận tiền của bạn')} className="h-28 w-28 rounded-lg border border-slate-200 object-contain" /> : <span className="grid h-28 w-28 place-items-center rounded-lg border border-dashed border-slate-300 text-center text-xs text-slate-500">{t('Chưa có ảnh')}</span>}
            <div className="min-w-0 flex-1 text-sm">
              <label className="inline-flex cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-2 font-semibold hover:bg-slate-50">{image ? t('Đổi ảnh mã QR') : t('Chọn ảnh mã QR')}<input type="file" accept={TYPES.join(',')} className="sr-only" onChange={pick} /></label>
              {check?.reading && <p className="mt-2 text-xs text-slate-600">{t('Đang đọc mã QR…')}</p>}
              {check?.found && <p className="mt-2 text-xs font-medium text-green-700">{t('Đọc được tài khoản {{account}}', { account: check.found.accountNo })}{bankName(check.found.bankBin) && `, ${bankName(check.found.bankBin)}`}. {t('Hãy kiểm tra đúng là của bạn.')}</p>}
              {check?.warn && <p className="mt-2 text-xs font-medium text-amber-700">{check.warn}</p>}
              {check?.error && <p className="mt-2 text-xs font-medium text-red-700">{check.error}</p>}
              {!check && <p className="mt-2 text-xs text-slate-600">{t('Mở ứng dụng ngân hàng, chọn mã QR nhận tiền và lưu ảnh. Chỉ bạn và người xử lý hoàn tiền xem được.')}</p>}
            </div>
          </div>
          <Input label={t('Tên chủ tài khoản')} placeholder={t('Để quản lý đối chiếu')} maxLength={100} value={value.accountName} onChange={(e) => set({ accountName: e.target.value })} />
        </>
      ) : <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{t('Khi đến nhận, đưa mã đơn và số điện thoại đặt sân cho quản lý. Nên gọi trước để cơ sở chuẩn bị tiền.')}</p>}
      <Input label={t('Lời nhắn cho cơ sở (không bắt buộc)')} placeholder={value.method === 'CASH' ? t('VD: Chiều thứ Bảy tôi ghé nhận') : t('VD: Chuyển giúp tôi trong giờ hành chính')} maxLength={200} value={value.note} onChange={(e) => set({ note: e.target.value })} />
    </div>
  );
}
