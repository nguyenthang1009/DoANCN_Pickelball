// Kiểm thử gói quy định: chữ ký, áp dụng, không sửa số đã qua, chỉnh tay có lý do trong khung luật, về số chuẩn,
// phương án nghỉ lễ, ước tính tác động, thiết lập lương. Dùng cặp khóa riêng của bài thử, không cần khóa của nhà cung cấp.
// Chạy trên CSDL vừa khởi tạo lại:
//   DB_NAME=pickleball_booking_e2e node scripts/legal-pack-test.js http://localhost:3000/api
require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/db');
const { sign, verify, validate } = require('../src/utils/legalPack');
const { LEGAL_PACK_PUBLIC_KEYS } = require('../src/config/legalPackKeys');
const packs = require('../src/services/legalPack.service');
const legal = require('../src/services/legal.service');

const BASE = process.argv[2] || 'http://localhost:3000/api';
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ĐẠT  ${name}`); } else { failed++; console.log(`LỖI  ${name} ${detail}`); }
}
const same = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), `-> ${JSON.stringify(actual)} khác ${JSON.stringify(expected)}`);
const expectError = (name, r, status, code) => check(name, r.status === status && r.data?.error?.code === code, `-> ${r.status} ${r.data?.error?.code} ${r.data?.error?.message ?? ''}`);
async function call(p, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (identifier, password = '12345678') => (await call('/auth/login', { method: 'POST', body: { identifier, password } })).data?.token;
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
async function rejects(name, fn, code) {
  try { await fn(); check(name, false, '-> không báo lỗi'); } catch (err) { check(name, err.code === code, `-> ${err.code}: ${err.message}`); }
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PRIV = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKeys = [publicKey.export({ type: 'spki', format: 'pem' })];
const REF = 'Văn bản thử nghiệm';
const pack = (over = {}) => ({ code: 'test-1', sequence: 100, title: 'Gói thử', summary: 'Gói dùng để kiểm thử', publishedAt: day(), parameters: [], pitBrackets: [], holidays: [], choices: [], ...over });
const param = (code, value, effectiveFrom, unit = 'VND') => ({ code, label: code, value, unit, effectiveFrom, legalRef: REF });
const apply = (p, opts = {}) => packs.apply(sign(p, PRIV), { source: 'UPLOAD', publicKeys, ...opts });

(async () => {
  const [admin, manager, customer] = await Promise.all(['admin@pickleball.vn', 'manager.q7@pickleball.vn', 'customer1@gmail.com'].map((u) => login(u)));

  console.log('\n--- Gói đi kèm phần mềm');
  const files = fs.readdirSync(packs.PACK_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(packs.PACK_DIR, f), 'utf8')));
  check('Mọi gói đi kèm đúng chữ ký nhà cung cấp và đúng cấu trúc', files.length >= 2 && files.every((f) => validate(verify(f, LEGAL_PACK_PUBLIC_KEYS))));
  let o = (await call('/legal/overview', { token: admin })).data;
  same('Website tự áp dụng đủ gói, không ai phải nhập', o.packs.map((p) => p.code).sort(), files.map((f) => f.pack.code).sort());
  check('Tự soát: số chuẩn khớp gói đã ký', o.check.ok === true, JSON.stringify(o.check.problems));
  same('Áp dụng lại không tạo thêm gì', await packs.syncBundled(), []);
  same('Đã có phiên bản theo Nghị định 399/2026: vùng I từ 01/01/2027', await legal.standardOn('MIN_WAGE_REGION_1', '2027-01-01'), 5700000);
  same('Trước ngày hiệu lực vẫn dùng mức cũ', await legal.standardOn('MIN_WAGE_REGION_1', '2026-12-31'), 5310000);
  same('Công tắc thuế TNCN là lựa chọn của doanh nghiệp, gói không đụng tới', o.rules.find((r) => r.code === 'PIT_WITHHOLDING').source, 'MANUAL');
  expectError('Khách hàng không xem được', await call('/legal/overview', { token: customer }), 403, 'FORBIDDEN');

  console.log('\n--- Chữ ký và cấu trúc gói');
  const good = sign(pack({ parameters: [param('VAT_RATE', 1200, day(400), 'BP')] }), PRIV);
  await rejects('Gói ký bằng khóa lạ bị từ chối', () => packs.apply(good, { source: 'UPLOAD' }), 'PACK_SIGNATURE_INVALID');
  const forged = JSON.parse(JSON.stringify(good));
  forged.pack.parameters[0].value = 100;
  await rejects('Sửa một con số sau khi ký bị phát hiện', () => packs.apply(forged, { source: 'UPLOAD', publicKeys }), 'PACK_SIGNATURE_INVALID');
  await rejects('File rỗng bị từ chối', () => packs.apply({}, { source: 'UPLOAD', publicKeys }), 'PACK_SIGNATURE_INVALID');
  const reordered = { signature: good.signature, keyId: good.keyId, pack: Object.fromEntries(Object.entries(good.pack).reverse()) };
  check('Đổi thứ tự trình bày không làm hỏng chữ ký', Boolean(verify(reordered, publicKeys)));
  await rejects('Gói không được đổi công tắc của doanh nghiệp', () => apply(pack({ parameters: [param('PIT_WITHHOLDING', 1, day(400), 'NUMBER')] })), 'PACK_INVALID');
  await rejects('Tỉ lệ phi lý bị chặn', () => apply(pack({ parameters: [param('VAT_RATE', 999999, day(400), 'BP')] })), 'PACK_INVALID');
  await rejects('Ngày không có thật bị chặn', () => apply(pack({ parameters: [param('VAT_RATE', 1200, '2028-02-30', 'BP')] })), 'PACK_INVALID');
  const uneven = { key: 'TET-X', label: 'Tết', legalRef: REF, default: 'a', options: [{ key: 'a', label: 'a', dates: [day(400), day(401)] }, { key: 'b', label: 'b', dates: [day(400)] }] };
  await rejects('Phương án nghỉ ít ngày hơn phương án khác bị chặn', () => apply(pack({ choices: [uneven] })), 'PACK_INVALID');
  expectError('Quản lý không tải gói lên được', await call('/legal/packs', { method: 'POST', token: manager, body: good }), 403, 'FORBIDDEN');
  expectError('Admin tải gói ký sai: API từ chối', await call('/legal/packs', { method: 'POST', token: admin, body: good }), 400, 'PACK_SIGNATURE_INVALID');
  const bundled = files.sort((a, b) => a.pack.sequence - b.pack.sequence).at(-1);
  const again = await call('/legal/packs', { method: 'POST', token: admin, body: bundled });
  check('Tải lại gói đang dùng: không áp dụng lần hai', again.status === 200 && again.data.applied === false);

  console.log('\n--- Chỉnh tay trong khung luật');
  const over = (body, token = admin) => call('/legal/overrides', { method: 'POST', token, body: { legalRef: REF, reason: 'Thử nghiệm', effectiveFrom: day(), ...body } });
  expectError('Quản lý không chỉnh được', await over({ code: 'OT_WEEKDAY_RATE', value: 20000 }, manager), 403, 'FORBIDDEN');
  expectError('Thiếu lý do', await over({ code: 'OT_WEEKDAY_RATE', value: 20000, reason: ' ' }), 400, 'VALIDATION_ERROR');
  expectError('Thiếu căn cứ', await over({ code: 'OT_WEEKDAY_RATE', value: 20000, legalRef: '' }), 400, 'VALIDATION_ERROR');
  expectError('Làm thêm dưới 150% là trái luật', await over({ code: 'OT_WEEKDAY_RATE', value: 12000 }), 409, 'BELOW_LEGAL_FLOOR');
  expectError('Lương tối thiểu thấp hơn mức nhà nước', await over({ code: 'MIN_WAGE_REGION_1', value: 3000000 }), 409, 'BELOW_LEGAL_FLOOR');
  expectError('Giờ làm bình thường quá 8 giờ', await over({ code: 'NORMAL_DAILY_HOURS', value: 10 }), 409, 'ABOVE_LEGAL_CEILING');
  expectError('Trừ bảo hiểm người lao động quá mức luật', await over({ code: 'SI_EMPLOYEE', value: 1200 }), 409, 'ABOVE_LEGAL_CEILING');
  expectError('Không chỉnh lùi về quá khứ', await over({ code: 'OT_WEEKDAY_RATE', value: 20000, effectiveFrom: day(-1) }), 409, 'INVALID_EFFECTIVE_DATE');
  expectError('Bằng số chuẩn thì không cần chỉnh', await over({ code: 'OT_WEEKDAY_RATE', value: 15000 }), 400, 'SAME_AS_STANDARD');
  expectError('Mã không tồn tại', await over({ code: 'KHONG_CO', value: 1 }), 404, 'NOT_FOUND');
  let r = await over({ code: 'OT_WEEKDAY_RATE', value: 20000 });
  check('Trả làm thêm cao hơn luật thì được', r.status === 200, JSON.stringify(r.data));
  same('Số đang dùng là số chỉnh tay', await legal.valueOn('OT_WEEKDAY_RATE', day()), 20000);
  same('Số chuẩn vẫn còn nguyên', await legal.standardOn('OT_WEEKDAY_RATE', day()), 15000);
  same('Hôm qua vẫn tính theo số chuẩn', await legal.valueOn('OT_WEEKDAY_RATE', day(-1)), 15000);
  r = await over({ code: 'OT_WEEKDAY_RATE', value: 18000 });
  same('Chỉnh lại: chỉ lần sau cùng có hiệu lực', [r.status, await legal.valueOn('OT_WEEKDAY_RATE', day())], [200, 18000]);
  o = (await call('/legal/overview', { token: admin })).data;
  const rule = o.rules.find((x) => x.code === 'OT_WEEKDAY_RATE');
  same('Màn hình ghi rõ số chuẩn, số chỉnh tay và lý do', [rule.standard, rule.value, rule.override.reason], [15000, 18000, 'Thử nghiệm']);
  check('Chỉnh tay không làm hỏng tự soát số chuẩn', o.check.ok === true, JSON.stringify(o.check.problems));
  expectError('Quản lý không trả về số chuẩn được', await call('/legal/overrides/OT_WEEKDAY_RATE/reset', { method: 'POST', token: manager }), 403, 'FORBIDDEN');
  check('Về số chuẩn', (await call('/legal/overrides/OT_WEEKDAY_RATE/reset', { method: 'POST', token: admin })).status === 200);
  same('Dùng lại số chuẩn', await legal.valueOn('OT_WEEKDAY_RATE', day()), 15000);
  expectError('Không còn gì để trả về', await call('/legal/overrides/OT_WEEKDAY_RATE/reset', { method: 'POST', token: admin }), 409, 'NO_OVERRIDE');
  // Chỉnh tay đã dùng mấy ngày: về số chuẩn từ hôm nay nhưng những ngày đã dùng giữ nguyên
  await pool.query("INSERT INTO legal_overrides (code, value, effective_from, legal_ref, reason) VALUES ('NIGHT_RATE', 4000, ?, 'x', 'x')", [day(-5)]);
  await call('/legal/overrides/NIGHT_RATE/reset', { method: 'POST', token: admin });
  same('Ngày đã qua giữ số chỉnh tay, từ hôm nay về số chuẩn', [await legal.valueOn('NIGHT_RATE', day(-1)), await legal.valueOn('NIGHT_RATE', day())], [4000, 3000]);
  same('Chỉnh tay lương tối thiểu tự hết hạn trước ngày luật đổi', day() < '2027-01-01' ? (await over({ code: 'MIN_WAGE_REGION_2', value: 5000000 })).data.effectiveTo : '2026-12-31', '2026-12-31');
  const [logs] = await pool.query("SELECT DISTINCT action_type FROM audit_logs WHERE action_type IN ('LEGAL_OVERRIDE', 'LEGAL_RESET', 'APPLY_LEGAL_PACK') ORDER BY action_type");
  same('Nhật ký ghi đủ: nhận gói, chỉnh tay, về số chuẩn', logs.map((l) => l.action_type), ['APPLY_LEGAL_PACK', 'LEGAL_OVERRIDE', 'LEGAL_RESET']);

  console.log('\n--- Gói mới: không sửa số đã qua, dọn chỉnh tay trái luật mới');
  const D = day(400);
  await rejects('Gói sửa số đã áp dụng bị chặn', () => apply(pack({ parameters: [param('OT_WEEKDAY_RATE', 10000, '2021-01-01', 'BP')] })), 'PACK_CHANGES_PAST');
  await rejects('Gói chèn số vào kỳ đã qua bị chặn', () => apply(pack({ parameters: [param('MIN_WAGE_REGION_1', 4000000, '2025-01-01')] })), 'PACK_CHANGES_PAST');
  const base = await legal.standardOn('MIN_WAGE_REGION_1', D);
  const vatBefore = await legal.standardOn('VAT_RATE', day(399));
  await over({ code: 'MIN_WAGE_REGION_1', value: base + 100000, effectiveFrom: day(401) });
  await over({ code: 'OT_WEEKEND_RATE', value: 25000 });
  const next = pack({ parameters: [param('MIN_WAGE_REGION_1', base + 390000, D), param('VAT_RATE', vatBefore + 200, D, 'BP'), param('OT_WEEKEND_RATE', 22000, D, 'BP')] });
  const preview = await apply(next, { dryRun: true });
  check('Xem trước: liệt kê thay đổi nhưng không áp dụng', preview.preview === true && preview.changes.length === 3, JSON.stringify(preview));
  same('Xem trước không để lại dấu vết', [await legal.standardOn('MIN_WAGE_REGION_1', D), (await pool.query("SELECT COUNT(*) AS n FROM legal_packs WHERE pack_code = 'test-1'"))[0][0].n], [base, 0]);
  r = await Promise.all([apply(next), apply(next), apply(next)]);
  same('Ba tiến trình cùng áp dụng một gói: đúng một lần', r.filter((x) => x.applied).length, 1);
  same('Số mới có hiệu lực đúng ngày, ngày trước đó giữ số cũ', [await legal.standardOn('MIN_WAGE_REGION_1', D), await legal.standardOn('MIN_WAGE_REGION_1', day(399))], [base + 390000, base]);
  const [[cancelled]] = await pool.query("SELECT cancelled_at FROM legal_overrides WHERE code = 'MIN_WAGE_REGION_1' ORDER BY id DESC LIMIT 1");
  check('Chỉnh tay đặt sẵn thấp hơn mức sàn mới tự hủy', cancelled.cancelled_at !== null);
  const [[ended]] = await pool.query("SELECT effective_to FROM legal_overrides WHERE code = 'OT_WEEKEND_RATE' ORDER BY id DESC LIMIT 1");
  same('Chỉnh tay đang dùng kết thúc khi luật đổi', ended.effective_to, day(399));
  await rejects('Không nhận gói cũ hơn gói đang dùng', () => apply(pack({ code: 'test-old', sequence: 50 })), 'PACK_OUTDATED');
  r = await apply(pack({ code: 'test-2', sequence: 101, parameters: [param('MIN_WAGE_REGION_1', base + 500000, D)] }));
  same('Gói sai số: phát hành gói mới hơn để sửa số chưa tới ngày hiệu lực', await legal.standardOn('MIN_WAGE_REGION_1', D), base + 500000);

  console.log('\n--- Ngày lễ và phương án nghỉ');
  const tet = { key: 'TET-T', label: 'Tết thử', legalRef: REF, default: 'a', options: [{ key: 'a', label: 'Trước', dates: [day(500), day(501)] }, { key: 'b', label: 'Sau', dates: [day(501), day(502)] }] };
  await apply(pack({ code: 'test-3', sequence: 102, holidays: [{ date: day(510), name: 'Lễ thử', legalRef: REF }], choices: [tet] }));
  const daysOf = async () => (await pool.query("SELECT holiday_date FROM public_holidays WHERE choice_key = 'TET-T' ORDER BY holiday_date"))[0].map((x) => x.holiday_date);
  same('Phương án mặc định thành ngày lễ', await daysOf(), [day(500), day(501)]);
  expectError('Quản lý không chọn được', await call('/legal/choices/TET-T', { method: 'PUT', token: manager, body: { option: 'b' } }), 403, 'FORBIDDEN');
  expectError('Phương án ngoài danh sách', await call('/legal/choices/TET-T', { method: 'PUT', token: admin, body: { option: 'z' } }), 400, 'VALIDATION_ERROR');
  check('Admin chọn phương án khác', (await call('/legal/choices/TET-T', { method: 'PUT', token: admin, body: { option: 'b' } })).status === 200);
  same('Ngày lễ đổi theo phương án', await daysOf(), [day(501), day(502)]);
  await apply(pack({ code: 'test-4', sequence: 103, choices: [tet] }));
  same('Gói sau không đè lựa chọn của doanh nghiệp', await daysOf(), [day(501), day(502)]);
  await pool.query("UPDATE public_holidays SET holiday_date = ? WHERE choice_key = 'TET-T' AND holiday_date = ?", [day(-1), day(501)]);
  await apply(pack({ code: 'test-5', sequence: 104, choices: [{ ...tet, options: [{ key: 'a', label: 'a', dates: [day(-1), day(0)] }, { key: 'b', label: 'b', dates: [day(0), day(1)] }] }] }));
  expectError('Kỳ nghỉ đã bắt đầu thì không đổi được', await call('/legal/choices/TET-T', { method: 'PUT', token: admin, body: { option: 'a' } }), 409, 'CHOICE_LOCKED');
  expectError('Không bỏ được ngày lễ luật định', await call(`/shifts/holidays/${day(510)}`, { method: 'DELETE', token: admin }), 409, 'LEGAL_HOLIDAY');

  console.log('\n--- Ước tính tác động');
  const contract = (userId, body, token) => call(`/payroll/contracts/${userId}`, { method: 'PUT', token, body: { position: 'Thử', allowance: 0, dependents: 0, wageRegion: 1, effectiveFrom: day(), ...body } });
  const low = await legal.valueOn('MIN_WAGE_REGION_1', day());
  check('Lập hợp đồng đúng mức tối thiểu hiện tại', (await contract(3, { baseSalary: low, insuredSalary: low }, manager)).status === 200);
  check('Hợp đồng cao hơn nhiều mức tối thiểu', (await contract(2, { baseSalary: 25000000, insuredSalary: 25000000 }, admin)).status === 200);
  const bk = (await call('/bookings', { method: 'POST', token: customer, body: { courtId: 1, date: day(3), start: '09:00', end: '10:00' } })).data.booking;
  await call(`/payments/mock/${bk.bookingCode}/pay`, { method: 'POST', token: customer });
  o = (await call('/legal/overview', { token: admin })).data;
  const u = o.upcoming.find((x) => x.date === D);
  const need = base + 500000;
  same('Chỉ đúng người có lương dưới mức mới, kèm số cần tăng', u.payroll.belowMin.map((x) => [x.userId, x.current, x.required, x.increase]), [[3, low, need, need - low]]);
  const employer = (s) => Math.round(s * 0.175) + Math.round(s * 0.03) + Math.round(s * 0.01);
  same('Chi phí tăng mỗi tháng = phần lương tăng + bảo hiểm doanh nghiệp đóng trên phần tăng', u.payroll.costChange, need + employer(need) - low - employer(low));
  const tax = (bp) => (u.vat.gross30 * bp) / (10000 + bp);
  same('Thuế GTGT: cùng giá bán, thuế suất mới thì nộp thêm bao nhiêu', [u.vat.gross30 > 0, u.vat.extraTax30], [true, Math.round(tax(vatBefore + 200) - tax(vatBefore))]);
  const m = (await call('/legal/overview', { token: manager })).data;
  same('Quản lý chỉ thấy người của cơ sở mình', m.upcoming.find((x) => x.date === D).payroll.staff, 2);
  await pool.query('UPDATE users SET venue_id = 2 WHERE id = 3');
  const other = (await call('/legal/overview', { token: manager })).data.upcoming.find((x) => x.date === D).payroll;
  same('Nhân sự cơ sở khác không lộ lương cho quản lý', [other.staff, other.belowMin.length], [1, 0]);
  await pool.query('UPDATE users SET venue_id = 1 WHERE id = 3');
  const n = (await call('/legal/notice', { token: admin })).data;
  check('Trang Tổng quan báo gói chưa đọc còn thay đổi sắp tới', n.items.some((x) => x.code === 'test-2') && n.belowMin >= 1, JSON.stringify(n));
  await call('/legal/packs/test-2/ack', { method: 'POST', token: admin });
  check('Đã đọc thì thôi báo, người khác vẫn thấy', !(await call('/legal/notice', { token: admin })).data.items.some((x) => x.code === 'test-2') && (await call('/legal/notice', { token: manager })).data.items.some((x) => x.code === 'test-2'));
  expectError('Xác nhận gói không tồn tại', await call('/legal/packs/khong-co/ack', { method: 'POST', token: admin }), 404, 'NOT_FOUND');

  console.log('\n--- Thiết lập lương của cơ sở');
  let st = (await call('/payroll/settings', { token: manager })).data;
  check('Chưa trả lời: có mặc định và mức thấp nhất được trả theo từng vùng', st.configured === false && st.minimum[1].month === low && st.minimum[4].hour > 0);
  const save = (body, token = manager) => call('/payroll/settings', { method: 'PUT', token, body });
  r = await save({ wageRegion: 2, payType: 'HOURLY', insured: false, weeklyRestDay: 1 });
  same('Lưu câu trả lời', [r.status, r.data.settings], [200, { wageRegion: 2, payType: 'HOURLY', insured: false, weeklyRestDay: 1 }]);
  await save({ venueId: 2, wageRegion: 4, payType: 'DAILY', insured: true, weeklyRestDay: 0 });
  st = (await call('/payroll/settings?venueId=2', { token: admin })).data;
  check('Quản lý gửi mã cơ sở khác vẫn chỉ đổi cơ sở mình', st.configured === false);
  expectError('Vùng không có thật', await save({ wageRegion: 5, payType: 'HOURLY', insured: false, weeklyRestDay: 1 }), 400, 'VALIDATION_ERROR');
  expectError('Admin phải chọn cơ sở', await save({ wageRegion: 1, payType: 'HOURLY', insured: false, weeklyRestDay: 1 }, admin), 400, 'VALIDATION_ERROR');

  console.log('\n--- Phát hiện sửa thẳng trong CSDL');
  const self = () => packs.selfCheck([...LEGAL_PACK_PUBLIC_KEYS, ...publicKeys]);
  same('Trước khi sửa: khớp', (await self()).problems, []);
  await pool.query("UPDATE legal_parameters SET value = 100 WHERE code = 'OT_HOLIDAY_RATE'");
  check('Sửa số chuẩn trong CSDL bị phát hiện', (await self()).problems.length === 1);
  await pool.query("UPDATE legal_parameters SET value = 30000 WHERE code = 'OT_HOLIDAY_RATE'");
  await pool.query("UPDATE legal_packs SET payload = JSON_SET(payload, '$.parameters[0].value', 1) WHERE pack_code = 'test-1'");
  check('Sửa nội dung gói trong CSDL bị phát hiện', (await self()).problems.some((p) => p.includes('test-1')));

  console.log(`\nTổng: ${passed} đạt, ${failed} lỗi`);
  await pool.end();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
