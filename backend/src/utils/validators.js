const HttpError = require('./httpError');
const fieldLabel = require('./fieldLabel');

// Không nhận dấu phẩy, ngoặc, chấm phẩy: một ô email không được thành nhiều người nhận
const EMAIL_RE = /^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"]+\.[^\s@,;:<>()[\]\\"]+$/;
const PHONE_RE = /^0\d{9}$/; // US-C01: số điện thoại Việt Nam 10 chữ số

// Chỉ nhận ký tự ASCII in được: email giả giống email thật (thêm dấu, chữ cái lạ, ký tự ẩn) không đăng ký được
const isEmail = (value) => typeof value === 'string' && value.length <= 100 && /^[\x21-\x7e]+$/.test(value.trim()) && EMAIL_RE.test(value.trim());
const isPhone = (value) => typeof value === 'string' && PHONE_RE.test(value);

// bcrypt chỉ dùng 72 byte đầu, nên chặn mật khẩu dài hơn thay vì cắt ngầm
function assertPassword(password, field = 'password') {
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${fieldLabel(field)} phải dài từ 8 đến 72 ký tự`);
  }
}

function assertRequired(body, fields) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || String(body[f]).trim() === '');
  if (missing.length) {
    throw new HttpError(400, 'VALIDATION_ERROR', `Bạn chưa nhập: ${missing.map((f) => fieldLabel(f).toLowerCase()).join(', ')}`);
  }
}

// Số điện thoại có dấu hiệu bịa: đầu số không phải di động Việt Nam, 8 chữ số giống nhau liền nhau, hoặc dãy 0123456789 / 0987654321
const MOBILE_PREFIX = /^0(3[2-9]|5[2689]|7[06-9]|8[1-9]|9\d)/;
function isSuspiciousPhone(phone) {
  if (typeof phone !== 'string' || !PHONE_RE.test(phone)) return true;
  if (!MOBILE_PREFIX.test(phone)) return true;
  if (/(\d)\1{7}/.test(phone)) return true;
  return ['0123456789', '0987654321'].includes(phone);
}

module.exports = { isEmail, isPhone, assertPassword, assertRequired, isSuspiciousPhone };
