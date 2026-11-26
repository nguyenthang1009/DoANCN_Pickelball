// Kiểm tra từ điển tiếng Anh của phần khách hàng: liệt kê câu đã đánh dấu dịch mà en.json chưa có, và câu thừa.
// Câu được đánh dấu bằng t('…'), i18n.t('…'), msg('…'), và mô tả ảnh mặc định trong lib/siteMedia.js.
//   npm run check-i18n --prefix frontend            (thiếu câu thì thoát mã 1)
//   node scripts/check-i18n.cjs --missing-json        (in câu thiếu dạng JSON để dán vào en.json rồi dịch)
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const EN = path.join(SRC, 'lib', 'locales', 'en.json');
// Thư mục, file chỉ dành cho nhân sự: luôn tiếng Việt, không cần dịch
const STAFF_ONLY = /[\\/]pages[\\/](admin|finance|manager|staff)[\\/]|PriceDays|LegalNotice|MaintenanceModal|FuzzyChart|QrPayPanel|StatCard/;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(jsx?|tsx?)$/.test(e.name) ? [p] : [];
  });
}

const CALL = /(?:\bi18n\.t|\bt|\bmsg)\(\s*'((?:[^'\\]|\\.)*)'/g;
const ALT = /item\('[^']*',\s*'[^']*',\s*'((?:[^'\\]|\\.)*)'/g;
const keys = new Map();
for (const file of files(SRC)) {
  if (STAFF_ONLY.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  const rel = path.relative(SRC, file);
  for (const re of file.endsWith('siteMedia.js') ? [ALT] : [CALL]) {
    for (const m of text.matchAll(re)) {
      const key = m[1].replace(/\\'/g, "'");
      if (!/[a-zà-ỹđ]/i.test(key)) continue;
      if (!keys.has(key)) keys.set(key, rel);
    }
  }
}

const en = JSON.parse(fs.readFileSync(EN, 'utf8'));
const missing = [...keys.keys()].filter((k) => !(k in en));
const unused = Object.keys(en).filter((k) => !keys.has(k));
// Câu dịch phải giữ đủ các chỗ điền {{…}} của câu gốc
const badVars = Object.entries(en).filter(([k, v]) => {
  const want = (k.match(/\{\{\w+\}\}/g) || []).sort().join();
  const got = (String(v).match(/\{\{\w+\}\}/g) || []).sort().join();
  return want !== got;
});

if (process.argv.includes('--missing-json')) {
  console.log(JSON.stringify(Object.fromEntries(missing.map((k) => [k, ''])), null, 2));
  process.exit(0);
}
console.log(`Câu cần dịch: ${keys.size}. Đã có: ${keys.size - missing.length}. Thiếu: ${missing.length}. Thừa: ${unused.length}. Sai chỗ điền: ${badVars.length}.`);
for (const k of missing) console.log(`THIẾU  ${k}   (${keys.get(k)})`);
for (const [k] of badVars) console.log(`SAI CHỖ ĐIỀN  ${k}`);
if (process.argv.includes('--unused')) for (const k of unused) console.log(`THỪA  ${k}`);
process.exit(missing.length || badVars.length ? 1 : 0);
