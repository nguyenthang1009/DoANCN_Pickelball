const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { assertDate, nowInVietnam } = require('../utils/time');
const withTransaction = require('../utils/transaction');
const { OPTION_CODES } = require('../utils/legalPack');
const audit = require('./audit.service');

// Ba lớp số liệu:
//  1. Số chuẩn (legal_parameters): do gói quy định của nhà cung cấp đưa vào, có ngày hiệu lực.
//  2. Chỉnh tay (legal_overrides): kế toán đè lên số chuẩn, phải có căn cứ và lý do, không được trái mức sàn, trần của luật.
//  3. Công tắc của doanh nghiệp (PIT_WITHHOLDING): không phải quy định, đổi theo phiên bản như trước.

const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

// Mức sàn: luật ghi "ít nhất", trả cao hơn thì được. Mức trần: luật ghi "không quá", đặt thấp hơn thì được.
// Phần người lao động đóng bảo hiểm cũng là trần: trừ lương quá mức luật là sai.
const FLOOR = /^(MIN_WAGE_REGION_\d|MIN_HOURLY_WAGE_REGION_\d|OT_(WEEKDAY|WEEKEND|HOLIDAY)_RATE|NIGHT_RATE|NIGHT_OT_EXTRA_RATE|(SI|HI|UI)_EMPLOYER|PIT_(SELF|DEPENDENT)_DEDUCTION)$/;
const CEILING = /^(NORMAL_DAILY_HOURS|OT_DAILY_LIMIT_PERCENT|OT_MONTHLY_LIMIT_HOURS|OT_YEARLY_LIMIT_HOURS|(SI|HI|UI)_EMPLOYEE)$/;
const guardOf = (code) => (FLOOR.test(code) ? 'FLOOR' : CEILING.test(code) ? 'CEILING' : 'NONE');

// Số chuẩn tại đúng một ngày, bỏ qua chỉnh tay
async function standardOn(code, date, db = pool) {
  const [rows] = await db.query(
    `SELECT value FROM legal_parameters
      WHERE code = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY effective_from DESC LIMIT 1`,
    [code, date, date],
  );
  if (!rows[0]) throw new HttpError(409, 'LEGAL_PARAMETER_MISSING', `Chưa có tham số ${code} hiệu lực ngày ${date}`);
  return Number(rows[0].value);
}

// Giá trị dùng để tính tại đúng một ngày: kỳ cũ tính lại vẫn ra đúng số cũ
async function valueOn(code, date, db = pool) {
  const [rows] = await db.query(
    `SELECT value FROM legal_overrides
      WHERE code = ? AND cancelled_at IS NULL AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
      ORDER BY effective_from DESC, id DESC LIMIT 1`,
    [code, date, date],
  );
  return rows[0] ? Number(rows[0].value) : standardOn(code, date, db);
}

const vatRateOn = (date, db = pool) => valueOn('VAT_RATE', date, db);

const loadCodes = async (codes, date, db) => Object.fromEntries(await Promise.all(Object.entries(codes).map(async ([key, code]) => [key, await valueOn(code, date, db)])));

// Toàn bộ tham số dùng cho một kỳ lương, chốt tại ngày cuối tháng.
// PIT_WITHHOLDING = 0: chưa khấu trừ thuế TNCN, không cần giảm trừ gia cảnh và biểu thuế.
async function payrollParametersOn(date, region, db = pool) {
  const base = await loadCodes({
    siEmployee: 'SI_EMPLOYEE', hiEmployee: 'HI_EMPLOYEE', uiEmployee: 'UI_EMPLOYEE', siEmployer: 'SI_EMPLOYER', hiEmployer: 'HI_EMPLOYER', uiEmployer: 'UI_EMPLOYER',
    siSalaryCap: 'SI_SALARY_CAP', uiCapMultiple: 'UI_CAP_MULTIPLE', siMinWorkDays: 'SI_MIN_WORK_DAYS',
    otWeekdayRate: 'OT_WEEKDAY_RATE', otWeekendRate: 'OT_WEEKEND_RATE', otHolidayRate: 'OT_HOLIDAY_RATE', nightRate: 'NIGHT_RATE',
    nightOtExtraRate: 'NIGHT_OT_EXTRA_RATE', normalDailyHours: 'NORMAL_DAILY_HOURS',
    minWage: `MIN_WAGE_REGION_${region}`, pitWithholding: 'PIT_WITHHOLDING',
  }, date, db);
  if (!base.pitWithholding) return { ...base, pitSelfDeduction: 0, pitDependentDeduction: 0, brackets: [] };
  const pit = await loadCodes({ pitSelfDeduction: 'PIT_SELF_DEDUCTION', pitDependentDeduction: 'PIT_DEPENDENT_DEDUCTION' }, date, db);
  const [[{ version }]] = await db.query('SELECT MAX(effective_from) AS version FROM pit_brackets WHERE effective_from <= ?', [date]);
  if (!version) throw new HttpError(409, 'LEGAL_PARAMETER_MISSING', `Chưa có biểu thuế TNCN hiệu lực ngày ${date}`);
  const [brackets] = await db.query('SELECT upper_limit, rate_bp FROM pit_brackets WHERE effective_from = ? ORDER BY upper_limit IS NULL, upper_limit', [version]);
  return { ...base, ...pit, brackets: brackets.map((b) => ({ upperLimit: b.upper_limit === null ? null : Number(b.upper_limit), rateBp: b.rate_bp })) };
}

async function listOverrides(db = pool) {
  const [rows] = await db.query(
    `SELECT o.*, UNIX_TIMESTAMP(o.created_at) AS created_ts, u.full_name FROM legal_overrides o LEFT JOIN users u ON u.id = o.created_by
      WHERE o.cancelled_at IS NULL ORDER BY o.code, o.effective_from DESC`,
  );
  return rows.map((o) => ({ id: o.id, code: o.code, value: Number(o.value), effectiveFrom: o.effective_from, effectiveTo: o.effective_to, legalRef: o.legal_ref, reason: o.reason, createdBy: o.full_name, createdAt: Number(o.created_ts) }));
}

async function list() {
  const [params] = await pool.query('SELECT * FROM legal_parameters ORDER BY code, effective_from DESC');
  const [brackets] = await pool.query('SELECT * FROM pit_brackets ORDER BY effective_from DESC, upper_limit IS NULL, upper_limit');
  return {
    parameters: params.map((p) => ({
      id: p.id, code: p.code, label: p.label, value: Number(p.value), unit: p.unit, effectiveFrom: p.effective_from, effectiveTo: p.effective_to, legalRef: p.legal_ref,
      source: p.source, packCode: p.pack_code, guard: guardOf(p.code), isOption: OPTION_CODES.has(p.code),
    })),
    overrides: await listOverrides(),
    pitBrackets: brackets.map((b) => ({ effectiveFrom: b.effective_from, upperLimit: b.upper_limit === null ? null : Number(b.upper_limit), rateBp: b.rate_bp, legalRef: b.legal_ref })),
  };
}

const requireText = (value, message) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 255) throw new HttpError(400, 'VALIDATION_ERROR', message);
  return value.trim();
};

// Công tắc của doanh nghiệp: thêm phiên bản theo ngày hiệu lực, tự đóng phiên bản trước
async function addOptionVersion({ code, value, effectiveFrom, legalRef }, actor) {
  if (code === 'PIT_WITHHOLDING' && value > 1) throw new HttpError(400, 'VALIDATION_ERROR', 'Khấu trừ thuế TNCN chỉ nhận 1 (bật) hoặc 0 (tắt)');
  return withTransaction(async (conn) => {
    const [current] = await conn.query('SELECT * FROM legal_parameters WHERE code = ? ORDER BY effective_from DESC LIMIT 1 FOR UPDATE', [code]);
    if (!current[0]) throw new HttpError(404, 'NOT_FOUND', 'Không có tham số này');
    if (effectiveFrom <= current[0].effective_from) throw new HttpError(409, 'INVALID_EFFECTIVE_DATE', 'Ngày hiệu lực phải sau phiên bản mới nhất');
    await conn.query('UPDATE legal_parameters SET effective_to = ? WHERE id = ?', [dayBefore(effectiveFrom), current[0].id]);
    const [res] = await conn.query(
      'INSERT INTO legal_parameters (code, label, value, unit, effective_from, legal_ref, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [code, current[0].label, value, current[0].unit, effectiveFrom, legalRef, actor.id],
    );
    await audit.log(conn, { actorId: actor.id, actionType: 'ADD_LEGAL_PARAMETER', entityType: 'LEGAL_PARAMETER', entityId: res.insertId, oldValues: { value: Number(current[0].value) }, newValues: { code, value, effectiveFrom }, reason: legalRef });
    return { id: res.insertId };
  });
}

const show = (value, unit) => (unit === 'VND' ? `${value.toLocaleString('vi-VN')}đ` : unit === 'BP' ? `${(value / 100).toLocaleString('vi-VN')}%` : value.toLocaleString('vi-VN'));

// Kế toán chỉnh tay: đè lên số chuẩn từ một ngày, tự hết hạn ngay trước ngày luật đổi số
async function setOverride(body, actor) {
  const { code, value, effectiveFrom } = body;
  assertDate(effectiveFrom, 'effectiveFrom');
  if (typeof code !== 'string') throw new HttpError(400, 'VALIDATION_ERROR', 'Thiếu mã tham số');
  if (!Number.isInteger(value) || value < 0 || value > 1e12) throw new HttpError(400, 'VALIDATION_ERROR', 'Giá trị phải là số nguyên không âm');
  const legalRef = requireText(body.legalRef, 'Cần ghi căn cứ pháp lý (tối đa 255 ký tự)');
  if (OPTION_CODES.has(code)) return addOptionVersion({ code, value, effectiveFrom, legalRef }, actor);

  const reason = requireText(body.reason, 'Cần ghi lý do chỉnh tay (tối đa 255 ký tự)');
  if (effectiveFrom < nowInVietnam().date) throw new HttpError(409, 'INVALID_EFFECTIVE_DATE', 'Chỉ chỉnh được từ hôm nay trở đi, số của kỳ đã qua không đổi');
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT id, label, unit, value, effective_from FROM legal_parameters WHERE code = ? ORDER BY effective_from FOR UPDATE', [code]);
    if (!rows.length) throw new HttpError(404, 'NOT_FOUND', 'Không có tham số này');
    const standard = rows.filter((r) => r.effective_from <= effectiveFrom).at(-1);
    if (!standard) throw new HttpError(409, 'LEGAL_PARAMETER_MISSING', 'Chưa có số chuẩn tại ngày này');
    const base = Number(standard.value);
    const guard = guardOf(code);
    if (standard.unit === 'BP' && value > 100000) throw new HttpError(400, 'VALIDATION_ERROR', 'Tỉ lệ quá lớn');
    if (value === base) throw new HttpError(400, 'SAME_AS_STANDARD', 'Số này đúng bằng số chuẩn, không cần chỉnh. Muốn bỏ chỉnh tay thì bấm "Về số chuẩn"');
    if (guard === 'FLOOR' && value < base) throw new HttpError(409, 'BELOW_LEGAL_FLOOR', `${standard.label}: luật quy định ít nhất ${show(base, standard.unit)}, không đặt thấp hơn được`);
    if (guard === 'CEILING' && value > base) throw new HttpError(409, 'ABOVE_LEGAL_CEILING', `${standard.label}: luật quy định không quá ${show(base, standard.unit)}, không đặt cao hơn được`);

    const next = rows.find((r) => r.effective_from > effectiveFrom);
    const effectiveTo = next ? dayBefore(next.effective_from) : null;
    // Lần chỉnh trước kết thúc khi lần này bắt đầu; lần chỉnh đặt sẵn trong cùng giai đoạn thì bỏ
    await conn.query('UPDATE legal_overrides SET effective_to = ? WHERE code = ? AND cancelled_at IS NULL AND effective_from < ? AND (effective_to IS NULL OR effective_to >= ?)', [dayBefore(effectiveFrom), code, effectiveFrom, effectiveFrom]);
    await conn.query('UPDATE legal_overrides SET cancelled_at = NOW(), cancelled_by = ? WHERE code = ? AND cancelled_at IS NULL AND effective_from >= ? AND (? IS NULL OR effective_from <= ?)', [actor.id, code, effectiveFrom, effectiveTo, effectiveTo]);
    const [res] = await conn.query(
      'INSERT INTO legal_overrides (code, value, effective_from, effective_to, legal_ref, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [code, value, effectiveFrom, effectiveTo, legalRef, reason, actor.id],
    );
    await audit.log(conn, { actorId: actor.id, actionType: 'LEGAL_OVERRIDE', entityType: 'LEGAL_PARAMETER', entityId: res.insertId, oldValues: { standard: base }, newValues: { code, value, effectiveFrom, effectiveTo, legalRef }, reason });
    return { id: res.insertId, effectiveTo };
  }, { retries: 3 });
}

// Về số chuẩn từ hôm nay; những ngày đã dùng số chỉnh tay giữ nguyên để kỳ cũ tính lại vẫn ra số cũ
async function resetOverride(code, actor) {
  const today = nowInVietnam().date;
  return withTransaction(async (conn) => {
    await conn.query('SELECT id FROM legal_parameters WHERE code = ? FOR UPDATE', [code]);
    const [rows] = await conn.query('SELECT id, value, effective_from FROM legal_overrides WHERE code = ? AND cancelled_at IS NULL AND (effective_to IS NULL OR effective_to >= ?) FOR UPDATE', [code, today]);
    if (!rows.length) throw new HttpError(409, 'NO_OVERRIDE', 'Tham số này đang dùng số chuẩn');
    for (const o of rows) {
      if (o.effective_from < today) await conn.query('UPDATE legal_overrides SET effective_to = ? WHERE id = ?', [dayBefore(today), o.id]);
      else await conn.query('UPDATE legal_overrides SET cancelled_at = NOW(), cancelled_by = ? WHERE id = ?', [actor.id, o.id]);
    }
    const standard = await standardOn(code, today, conn);
    await audit.log(conn, { actorId: actor.id, actionType: 'LEGAL_RESET', entityType: 'LEGAL_PARAMETER', entityId: rows[0].id, oldValues: { code, values: rows.map((o) => Number(o.value)) }, newValues: { code, standard } });
    return { code, standard };
  }, { retries: 3 });
}

module.exports = { valueOn, standardOn, vatRateOn, payrollParametersOn, list, listOverrides, setOverride, resetOverride, guardOf, dayBefore };
