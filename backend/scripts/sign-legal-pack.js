// Công cụ của NHÀ CUNG CẤP phần mềm: ký gói quy định trước khi phát hành. Khách hàng không cần và không có khóa này.
//   node scripts/sign-legal-pack.js <gói chưa ký.json> <file xuất.json>
// Khóa riêng: LEGAL_PACK_PRIVATE_KEY_FILE, mặc định backend/.vendor-keys/legal-pack.pem (không commit).
const fs = require('fs');
const path = require('path');
const { sign, validate, verify } = require('../src/utils/legalPack');
const { LEGAL_PACK_PUBLIC_KEYS } = require('../src/config/legalPackKeys');

const [input, output] = process.argv.slice(2);
const keyFile = process.env.LEGAL_PACK_PRIVATE_KEY_FILE || path.join(__dirname, '..', '.vendor-keys', 'legal-pack.pem');
if (!input || !output) { console.error('Cách dùng: node scripts/sign-legal-pack.js <gói chưa ký.json> <file xuất.json>'); process.exit(1); }
if (!fs.existsSync(keyFile)) { console.error(`Không tìm thấy khóa riêng: ${keyFile}`); process.exit(1); }
try {
  const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
  const signed = sign(validate(raw.pack ?? raw), fs.readFileSync(keyFile));
  verify(signed, LEGAL_PACK_PUBLIC_KEYS); // khóa riêng phải khớp khóa công khai trong phần mềm
  fs.writeFileSync(output, `${JSON.stringify(signed, null, 2)}\n`);
  console.log(`Đã ký ${signed.pack.code} (${signed.pack.parameters.length} tham số, ${signed.pack.holidays.length} ngày lễ, ${signed.pack.choices.length} lựa chọn) → ${output}`);
} catch (err) { console.error(err.message); process.exit(1); }
