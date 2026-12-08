const crypto = require('crypto');
const HttpError = require('./httpError');

// Gói quy định pháp luật do nhà cung cấp phần mềm phát hành, ký bằng khóa riêng Ed25519.
// Phần mềm chỉ giữ khóa công khai nên kiểm được gói thật hay giả, nhưng không tự ký được gói mới.

// Chuỗi hóa có thứ tự khóa cố định: cùng nội dung luôn ra cùng chuỗi, không phụ thuộc xuống dòng hay cách trình bày file
function canonical(value, depth = 0) {
  if (depth > 10) throw new HttpError(400, 'PACK_INVALID', 'Gói quy định sai: cấu trúc lồng quá sâu');
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k], depth + 1)}`).join(',')}}`;
  return JSON.stringify(value);
}

const keyIdOf = (publicKey) => crypto.createHash('sha256').update(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 12);

// privateKey: chuỗi hoặc nội dung file PEM
function sign(pack, privateKey) {
  const key = crypto.createPrivateKey(privateKey);
  return { pack, keyId: keyIdOf(key), signature: crypto.sign(null, Buffer.from(canonical(pack)), key).toString('base64') };
}

function verify(file, publicKeys) {
  const invalid = () => new HttpError(400, 'PACK_SIGNATURE_INVALID', 'Gói quy định không có chữ ký hợp lệ của nhà cung cấp, không áp dụng');
  if (!file || typeof file !== 'object' || !file.pack || typeof file.pack !== 'object' || !/^[A-Za-z0-9+/]{86}==$/.test(file.signature)) throw invalid();
  const key = publicKeys.find((k) => keyIdOf(k) === file.keyId);
  if (!key) throw invalid();
  if (!crypto.verify(null, Buffer.from(canonical(file.pack)), key, Buffer.from(file.signature, 'base64'))) throw invalid();
  return file.pack;
}

// Công tắc do doanh nghiệp chọn, không phải quy định: gói không được đụng tới
const OPTION_CODES = new Set(['PIT_WITHHOLDING']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isText = (v, max = 255) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isDate = (v) => DATE.test(v || '') && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

// Kiểm tra cấu trúc gói: nhà cung cấp gõ nhầm thì chặn ngay lúc ký và lúc nhận
function validate(pack) {
  const fail = (msg) => { throw new HttpError(400, 'PACK_INVALID', `Gói quy định sai: ${msg}`); };
  if (!/^[a-z0-9.-]{3,40}$/.test(pack.code || '')) fail('mã gói');
  if (!Number.isInteger(pack.sequence) || pack.sequence < 1) fail('số thứ tự');
  if (!isText(pack.title, 150)) fail('tiêu đề');
  if (!isText(pack.summary, 500)) fail('tóm tắt');
  if (!isDate(pack.publishedAt)) fail('ngày phát hành');
  for (const key of ['parameters', 'pitBrackets', 'holidays', 'choices']) if (!Array.isArray(pack[key])) fail(`thiếu ${key}`);

  const seen = new Set();
  for (const p of pack.parameters) {
    if (!/^[A-Z0-9_]{3,40}$/.test(p.code || '')) fail('mã tham số');
    if (OPTION_CODES.has(p.code)) fail(`${p.code} do doanh nghiệp chọn, gói không được đặt`);
    if (!Number.isInteger(p.value) || p.value < 0) fail(`giá trị ${p.code}`);
    if (!['VND', 'BP', 'NUMBER'].includes(p.unit)) fail(`đơn vị ${p.code}`);
    if (p.unit === 'BP' && p.value > 100000) fail(`tỉ lệ ${p.code} quá lớn`);
    if (!isDate(p.effectiveFrom)) fail(`ngày hiệu lực ${p.code}`);
    if (!isText(p.label, 150) || !isText(p.legalRef)) fail(`tên hoặc căn cứ ${p.code}`);
    const id = `${p.code}|${p.effectiveFrom}`;
    if (seen.has(id)) fail(`trùng ${id}`);
    seen.add(id);
  }
  for (const b of pack.pitBrackets) {
    if (!isDate(b.effectiveFrom) || !(b.upperLimit === null || (Number.isInteger(b.upperLimit) && b.upperLimit > 0)) || !Number.isInteger(b.rateBp) || b.rateBp > 10000 || !isText(b.legalRef)) fail('biểu thuế TNCN');
  }
  const days = new Set();
  const checkDay = (d, name) => { if (!isDate(d)) fail(`ngày lễ ${name}`); if (days.has(d)) fail(`trùng ngày lễ ${d}`); days.add(d); };
  for (const h of pack.holidays) {
    if (!isText(h.name, 100) || !isText(h.legalRef)) fail('ngày lễ');
    checkDay(h.date, h.name);
  }
  for (const c of pack.choices) {
    if (!/^[A-Z0-9-]{3,30}$/.test(c.key || '') || !isText(c.label, 100) || !isText(c.legalRef) || !Array.isArray(c.options) || c.options.length < 2) fail('phương án nghỉ lễ');
    if (!c.options.some((o) => o.key === c.default)) fail(`phương án mặc định ${c.key}`);
    for (const o of c.options) {
      if (!isText(o.key, 20) || !isText(o.label, 150) || !Array.isArray(o.dates) || !o.dates.length || !o.dates.every(isDate)) fail(`phương án ${c.key}`);
      // Mọi phương án phải cùng số ngày: chọn kiểu gì cũng không ít hơn luật định
      if (o.dates.length !== c.options[0].dates.length || new Set(o.dates).size !== o.dates.length) fail(`phương án ${c.key} khác số ngày`);
    }
  }
  return pack;
}

module.exports = { canonical, keyIdOf, sign, verify, validate, OPTION_CODES };
