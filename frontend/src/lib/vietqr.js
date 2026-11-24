// Mã QR chuyển khoản theo chuẩn VietQR (EMVCo): mỗi trường gồm 2 ký tự mã, 2 ký tự độ dài, rồi nội dung

const BANKS = {
  970436: 'Vietcombank', 970415: 'VietinBank', 970418: 'BIDV', 970405: 'Agribank', 970407: 'Techcombank', 970422: 'MB Bank', 970416: 'ACB', 970432: 'VPBank',
  970423: 'TPBank', 970403: 'Sacombank', 970441: 'VIB', 970443: 'SHB', 970437: 'HDBank',
};
export const bankName = (bin) => BANKS[bin] ?? null;

function fields(text) {
  const out = {};
  for (let i = 0; i + 4 <= text.length;) {
    const len = Number(text.slice(i + 2, i + 4));
    if (!Number.isInteger(len)) return null;
    out[text.slice(i, i + 2)] = text.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}

// Đọc số tài khoản và ngân hàng từ nội dung mã QR; không phải mã nhận tiền thì trả về null
export function parseVietQr(text) {
  if (typeof text !== 'string' || !text.startsWith('00')) return null;
  const merchant = fields(text)?.['38'];
  const account = merchant && fields(merchant)?.['01'];
  const detail = account && fields(account);
  if (!detail?.['00'] || !detail['01']) return null;
  return { bankBin: detail['00'], accountNo: detail['01'] };
}

function crc16(text) {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const tlv = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;

// Mã QR có sẵn số tiền và nội dung: quản lý quét là chuyển được, không phải gõ lại
export function buildVietQr({ bankBin, accountNo, amount, memo }) {
  const merchant = tlv('00', 'A000000727') + tlv('01', tlv('00', bankBin) + tlv('01', accountNo)) + tlv('02', 'QRIBFTTA');
  const body = `${tlv('00', '01')}${tlv('01', '12')}${tlv('38', merchant)}${tlv('53', '704')}${tlv('54', String(amount))}${tlv('58', 'VN')}${tlv('62', tlv('08', memo))}6304`;
  return body + crc16(body);
}

// Đọc mã QR trong file ảnh; thư viện quét chỉ tải khi cần
export async function decodeQrImage(file) {
  const { Html5Qrcode } = await import('html5-qrcode');
  const holder = document.createElement('div');
  holder.id = `qr-decode-${Math.random().toString(36).slice(2)}`;
  holder.style.display = 'none';
  document.body.appendChild(holder);
  try {
    return await new Html5Qrcode(holder.id, { verbose: false }).scanFile(file, false);
  } catch {
    return null;
  } finally {
    holder.remove();
  }
}
