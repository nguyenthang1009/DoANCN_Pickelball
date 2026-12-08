const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const withTransaction = require('../utils/transaction');
const { nowInVietnam } = require('../utils/time');
const { verify, validate } = require('../utils/legalPack');
const { LEGAL_PACK_PUBLIC_KEYS } = require('../config/legalPackKeys');
const audit = require('./audit.service');
const legal = require('./legal.service');

// Áp dụng gói quy định của nhà cung cấp. Chủ doanh nghiệp không nhập số:
//  - Gói đi kèm bản cập nhật phần mềm (thư mục legal-packs) tự áp dụng khi khởi động và trong tác vụ nền.
//  - Gói nhận riêng (file .json) thì Admin tải lên; chữ ký sai là từ chối.
// Chỉ thêm phiên bản mới hoặc sửa phiên bản chưa tới ngày hiệu lực; số của các kỳ đã qua không bao giờ bị gói sửa.
const PACK_DIR = path.join(__dirname, '..', '..', 'legal-packs');

const { dayBefore } = legal;

async function applyParameters(conn, pack, today) {
  const changes = [];
  const list = [...pack.parameters].sort((a, b) => a.code.localeCompare(b.code) || a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (const p of list) {
    const [rows] = await conn.query('SELECT id, value, effective_from FROM legal_parameters WHERE code = ? ORDER BY effective_from FOR UPDATE', [p.code]);
    const same = rows.find((r) => r.effective_from === p.effectiveFrom);
    const latest = rows.at(-1);
    if (same && Number(same.value) === p.value) {
      await conn.query("UPDATE legal_parameters SET source = 'PACK', pack_code = ?, label = ?, legal_ref = ? WHERE id = ?", [pack.code, p.label, p.legalRef, same.id]);
      continue;
    }
    if (same && p.effectiveFrom <= today) throw new HttpError(409, 'PACK_CHANGES_PAST', `Gói định sửa ${p.label} đã áp dụng từ ${p.effectiveFrom}; số đã dùng không được sửa, nhà cung cấp phải phát hành phiên bản có ngày hiệu lực mới`);
    if (!same && latest && p.effectiveFrom < latest.effective_from && p.effectiveFrom <= today) throw new HttpError(409, 'PACK_CHANGES_PAST', `Gói định chèn ${p.label} vào kỳ đã qua (${p.effectiveFrom})`);
    const before = rows.filter((r) => r.effective_from < p.effectiveFrom).at(-1);
    if (same) await conn.query("UPDATE legal_parameters SET value = ?, label = ?, legal_ref = ?, source = 'PACK', pack_code = ? WHERE id = ?", [p.value, p.label, p.legalRef, pack.code, same.id]);
    else {
      await conn.query("INSERT INTO legal_parameters (code, label, value, unit, effective_from, legal_ref, source, pack_code) VALUES (?, ?, ?, ?, ?, ?, 'PACK', ?)", [p.code, p.label, p.value, p.unit, p.effectiveFrom, p.legalRef, pack.code]);
    }
    // Mỗi phiên bản kết thúc ngay trước phiên bản kế tiếp
    const [all] = await conn.query('SELECT id, effective_from FROM legal_parameters WHERE code = ? ORDER BY effective_from', [p.code]);
    for (const [i, r] of all.entries()) await conn.query('UPDATE legal_parameters SET effective_to = ? WHERE id = ?', [all[i + 1] ? dayBefore(all[i + 1].effective_from) : null, r.id]);
    changes.push({ code: p.code, label: p.label, unit: p.unit, from: before ? Number(before.value) : null, to: p.value, effectiveFrom: p.effectiveFrom });
    await retireOverrides(conn, p);
  }
  return changes;
}

// Luật mới có hiệu lực thì số chỉnh tay trước đó hết tác dụng; số chỉnh tay đặt cho tương lai mà trái mức sàn, trần mới thì hủy
async function retireOverrides(conn, p) {
  await conn.query('UPDATE legal_overrides SET effective_to = ? WHERE code = ? AND cancelled_at IS NULL AND effective_from < ? AND (effective_to IS NULL OR effective_to >= ?)', [dayBefore(p.effectiveFrom), p.code, p.effectiveFrom, p.effectiveFrom]);
  const guard = legal.guardOf(p.code);
  if (guard === 'NONE') return;
  await conn.query(`UPDATE legal_overrides SET cancelled_at = NOW() WHERE code = ? AND cancelled_at IS NULL AND effective_from >= ? AND value ${guard === 'FLOOR' ? '<' : '>'} ?`, [p.code, p.effectiveFrom, p.value]);
}

async function applyBrackets(conn, pack, today) {
  for (const from of new Set(pack.pitBrackets.map((b) => b.effectiveFrom))) {
    const wanted = pack.pitBrackets.filter((b) => b.effectiveFrom === from);
    const [rows] = await conn.query('SELECT upper_limit, rate_bp FROM pit_brackets WHERE effective_from = ? ORDER BY upper_limit IS NULL, upper_limit', [from]);
    const key = (list) => list.map((b) => `${b.upperLimit ?? b.upper_limit ?? 'MAX'}:${b.rateBp ?? b.rate_bp}`).sort().join('|');
    if (rows.length && key(rows) === key(wanted)) continue;
    if (rows.length && from <= today) throw new HttpError(409, 'PACK_CHANGES_PAST', `Gói định sửa biểu thuế TNCN đã áp dụng từ ${from}`);
    await conn.query('DELETE FROM pit_brackets WHERE effective_from = ?', [from]);
    for (const b of wanted) await conn.query('INSERT INTO pit_brackets (effective_from, upper_limit, rate_bp, legal_ref) VALUES (?, ?, ?, ?)', [from, b.upperLimit, b.rateBp, b.legalRef]);
  }
}

const putHoliday = (conn, pack, date, name, legalRef, choiceKey = null) => conn.query(
  `INSERT INTO public_holidays (holiday_date, name, legal_ref, source, pack_code, choice_key) VALUES (?, ?, ?, 'PACK', ?, ?)
   ON DUPLICATE KEY UPDATE name = VALUES(name), legal_ref = VALUES(legal_ref), source = 'PACK', pack_code = VALUES(pack_code), choice_key = VALUES(choice_key)`,
  [date, name, legalRef, pack.code, choiceKey],
);

async function applyHolidays(conn, pack, today) {
  for (const h of pack.holidays) await putHoliday(conn, pack, h.date, h.name, h.legalRef);
  for (const c of pack.choices) {
    const [rows] = await conn.query('SELECT option_key FROM legal_choices WHERE choice_key = ?', [c.key]);
    // Kỳ nghỉ đã bắt đầu thì gói sau không đổi lịch nữa
    const [[{ started }]] = await conn.query('SELECT COUNT(*) AS started FROM public_holidays WHERE choice_key = ? AND holiday_date <= ?', [c.key, today]);
    if (Number(started)) continue;
    const option = c.options.find((o) => o.key === rows[0]?.option_key) ?? c.options.find((o) => o.key === c.default);
    await conn.query('INSERT INTO legal_choices (choice_key, option_key, pack_code) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE option_key = VALUES(option_key), pack_code = VALUES(pack_code)', [c.key, option.key, pack.code]);
    await conn.query('DELETE FROM public_holidays WHERE choice_key = ?', [c.key]);
    for (const d of option.dates) await putHoliday(conn, pack, d, c.label, c.legalRef, c.key);
  }
}

class DryRun extends Error { constructor(result) { super('dry-run'); this.result = result; } }

// file: { pack, keyId, signature }. dryRun: chạy thử toàn bộ rồi bỏ, trả về danh sách thay đổi
async function apply(file, { source, actor = null, dryRun = false, publicKeys = LEGAL_PACK_PUBLIC_KEYS } = {}) {
  const pack = validate(verify(file, publicKeys));
  const today = nowInVietnam().date;
  try {
    return await withTransaction(async (conn) => {
      const [known] = await conn.query('SELECT pack_code, sequence FROM legal_packs ORDER BY sequence FOR UPDATE');
      if (known.some((k) => k.pack_code === pack.code)) return { packCode: pack.code, applied: false, changes: [] };
      // Không nhận lại gói cũ hơn gói đang dùng: tránh bị đưa ngược về quy định đã hết hiệu lực
      if (known.length && pack.sequence <= known.at(-1).sequence) throw new HttpError(409, 'PACK_OUTDATED', 'Gói này cũ hơn gói đang dùng, không áp dụng');
      await conn.query('INSERT INTO legal_packs (pack_code, sequence, title, summary, published_at, payload, signature, key_id, source, received_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [pack.code, pack.sequence, pack.title, pack.summary, pack.publishedAt, JSON.stringify(pack), file.signature, file.keyId, source, actor?.id ?? null]);
      const changes = await applyParameters(conn, pack, today);
      await applyBrackets(conn, pack, today);
      await applyHolidays(conn, pack, today);
      await audit.log(conn, { actorId: actor?.id ?? null, actionType: 'APPLY_LEGAL_PACK', entityType: 'LEGAL_PACK', entityId: pack.sequence, newValues: { packCode: pack.code, title: pack.title, source, changes: changes.length } });
      const result = { packCode: pack.code, title: pack.title, summary: pack.summary, applied: true, changes };
      if (dryRun) throw new DryRun({ ...result, applied: false, preview: true });
      return result;
    }, { retries: 3 });
  } catch (err) {
    if (err instanceof DryRun) return err.result;
    if (err.code === 'ER_DUP_ENTRY') return { packCode: pack.code, applied: false, changes: [] }; // tiến trình khác vừa áp dụng cùng gói
    throw err;
  }
}

// Gói đi kèm phần mềm, theo số thứ tự
let bundled = null;
function loadBundled() {
  if (bundled) return bundled;
  if (!fs.existsSync(PACK_DIR)) return (bundled = []);
  bundled = fs.readdirSync(PACK_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(PACK_DIR, f), 'utf8')))
    .sort((a, b) => a.pack.sequence - b.pack.sequence);
  return bundled;
}

// Chạy khi khởi động và trong tác vụ nền. Một gói lỗi thì dừng ở đó, ghi lỗi một lần và giữ nguyên quy định đang dùng, website vẫn chạy
let lastError = '';
async function syncQuietly() {
  try {
    await syncBundled();
    lastError = '';
  } catch (err) {
    if (err.message !== lastError) console.error('Gói quy định lỗi:', err.message);
    lastError = err.message;
  }
}

// Tự soát: gói trong CSDL còn đúng chữ ký không, số chuẩn và ngày lễ có bị sửa thẳng trong CSDL không
async function selfCheck(publicKeys = LEGAL_PACK_PUBLIC_KEYS) {
  const [packs] = await pool.query('SELECT pack_code, payload, signature, key_id FROM legal_packs ORDER BY sequence');
  const problems = [];
  const expected = new Map();
  const holidays = new Map();
  for (const row of packs) {
    let pack;
    try { pack = verify({ pack: payloadOf(row), keyId: row.key_id, signature: row.signature }, publicKeys); } catch { problems.push(`Gói ${row.pack_code} không còn đúng chữ ký của nhà cung cấp`); continue; }
    for (const p of pack.parameters) expected.set(`${p.code}|${p.effectiveFrom}`, p);
    for (const h of pack.holidays) holidays.set(h.date, h.name);
  }
  const [rows] = await pool.query("SELECT code, label, value, effective_from, source FROM legal_parameters");
  const stored = new Map(rows.map((r) => [`${r.code}|${r.effective_from}`, r]));
  for (const [key, p] of expected) {
    const r = stored.get(key);
    if (!r) problems.push(`${p.label} từ ${p.effectiveFrom} bị mất`);
    else if (Number(r.value) !== p.value) problems.push(`${p.label} từ ${p.effectiveFrom} đang là ${Number(r.value)}, gói quy định là ${p.value}`);
  }
  for (const r of rows) if (r.source === 'PACK' && !expected.has(`${r.code}|${r.effective_from}`)) problems.push(`${r.label} từ ${r.effective_from} ghi là theo gói nhưng không có trong gói nào`);
  const [days] = await pool.query('SELECT holiday_date FROM public_holidays');
  const have = new Set(days.map((d) => d.holiday_date));
  for (const [d, name] of holidays) if (!have.has(d)) problems.push(`Thiếu ngày lễ ${name} ${d}`);
  return { ok: packs.length > 0 && !problems.length, problems };
}

async function syncBundled() {
  const files = loadBundled();
  const [known] = await pool.query('SELECT pack_code FROM legal_packs');
  const have = new Set(known.map((k) => k.pack_code));
  const done = [];
  for (const file of files) {
    if (have.has(file.pack.code)) continue;
    const r = await apply(file, { source: 'BUNDLED' });
    if (r.applied) { done.push(r.packCode); console.log(`Đã áp dụng gói quy định ${r.packCode}: ${r.title}`); }
  }
  return done;
}

const activePack = async (db = pool) => (await db.query("SELECT pack_code, sequence, title, summary, DATE_FORMAT(published_at, '%Y-%m-%d') AS published_at, payload, source, UNIX_TIMESTAMP(received_at) AS received_at FROM legal_packs ORDER BY sequence DESC LIMIT 1"))[0][0] ?? null;

const payloadOf = (row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload);

// Phương án nghỉ lễ luật cho doanh nghiệp tự chọn: chọn trong danh sách, không gõ ngày
async function listChoices(db = pool) {
  const [packs] = await db.query('SELECT payload FROM legal_packs ORDER BY sequence');
  const [picked] = await db.query('SELECT choice_key, option_key FROM legal_choices');
  const optionOf = new Map(picked.map((p) => [p.choice_key, p.option_key]));
  const byKey = new Map();
  for (const p of packs) for (const c of payloadOf(p).choices) byKey.set(c.key, c);
  const today = nowInVietnam().date;
  return [...byKey.values()].map((c) => ({ ...c, selected: optionOf.get(c.key) ?? c.default, locked: c.options.some((o) => o.dates.some((d) => d <= today)) }));
}

async function choose(key, optionKey, actor) {
  const choice = (await listChoices()).find((c) => c.key === key);
  if (!choice) throw new HttpError(404, 'NOT_FOUND', 'Không có lựa chọn này');
  const option = choice.options.find((o) => o.key === optionKey);
  if (!option) throw new HttpError(400, 'VALIDATION_ERROR', 'Phương án không có trong danh sách luật cho phép');
  if (choice.locked) throw new HttpError(409, 'CHOICE_LOCKED', 'Kỳ nghỉ này đã bắt đầu hoặc đã qua, không đổi được nữa');
  await withTransaction(async (conn) => {
    await conn.query('UPDATE legal_choices SET option_key = ?, updated_by = ? WHERE choice_key = ?', [option.key, actor.id, key]);
    const [[old]] = await conn.query('SELECT pack_code FROM legal_choices WHERE choice_key = ?', [key]);
    await conn.query('DELETE FROM public_holidays WHERE choice_key = ?', [key]);
    for (const d of option.dates) await putHoliday(conn, { code: old.pack_code }, d, choice.label, choice.legalRef, key);
    await audit.log(conn, { actorId: actor.id, actionType: 'LEGAL_CHOICE', entityType: 'HOLIDAY', entityId: 0, oldValues: { option: choice.selected }, newValues: { key, option: option.key, dates: option.dates } });
  });
  return listChoices();
}

module.exports = { apply, syncBundled, syncQuietly, selfCheck, activePack, listChoices, choose, payloadOf, PACK_DIR };
