const pool = require('../config/db');
const HttpError = require('../utils/httpError');
const { nowInVietnam } = require('../utils/time');
const { computePayslip } = require('../utils/payroll');
const audit = require('./audit.service');
const legal = require('./legal.service');
const packs = require('./legalPack.service');

// Màn hình quy định cho chủ doanh nghiệp: đang theo quy định nào, sắp đổi gì, đổi thì tốn thêm bao nhiêu.
// Mọi con số tác động là ƯỚC TÍNH từ hợp đồng và dữ liệu hiện có.

const STANDARD_DAYS = 26; // chưa có bảng lương nào thì giả định đủ công
const NO_NIGHT_OT = { weekdayPlain: 0, weekdayAfterDayOt: 0, weekend: 0, holiday: 0 };

const scopeOf = (user) => {
  if (user.role !== 'ADMIN' && !user.venueId) throw new HttpError(403, 'FORBIDDEN', 'Tài khoản chưa được gắn cơ sở');
  return user.role === 'ADMIN' ? null : user.venueId;
};
const canSeePayroll = (user) => user.permissions.includes('payroll.manage') || user.permissions.includes('payroll.approve');

// Số chuẩn và số đang dùng của từng tham số tại hôm nay
function currentRules(parameters, overrides, today) {
  const covers = (o) => o.effectiveFrom <= today && (!o.effectiveTo || o.effectiveTo >= today);
  return parameters.filter(covers).map((p) => {
    const override = overrides.find((o) => o.code === p.code && covers(o)) ?? null;
    return { code: p.code, label: p.label, unit: p.unit, standard: p.value, value: override ? override.value : p.value, effectiveFrom: p.effectiveFrom, legalRef: p.legalRef, source: p.source, guard: p.guard, isOption: p.isOption, override };
  });
}

// Các mốc thay đổi sắp tới, gộp theo ngày
function upcomingChanges(parameters, today) {
  const byDate = new Map();
  for (const p of parameters.filter((x) => x.effectiveFrom > today)) {
    const before = parameters.filter((x) => x.code === p.code && x.effectiveFrom < p.effectiveFrom).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
    if (!byDate.has(p.effectiveFrom)) byDate.set(p.effectiveFrom, []);
    byDate.get(p.effectiveFrom).push({ code: p.code, label: p.label, unit: p.unit, from: before ? before.value : null, to: p.value, legalRef: p.legalRef });
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, changes]) => ({ date, changes: changes.sort((a, b) => a.code.localeCompare(b.code)) }));
}

async function contractsOn(date, venueId) {
  const [rows] = await pool.query(
    `SELECT c.*, u.full_name, u.venue_id, v.name AS venue_name
       FROM employee_contracts c JOIN users u ON u.id = c.user_id JOIN venues v ON v.id = u.venue_id
      WHERE u.is_active = TRUE AND c.effective_from <= ? AND (c.effective_to IS NULL OR c.effective_to >= ?) ${venueId ? 'AND u.venue_id = ?' : ''} ORDER BY u.venue_id, u.id`,
    venueId ? [date, date, venueId] : [date, date],
  );
  return rows;
}

// Bảng công gần nhất của từng người: cơ sở để ước tính chi phí một tháng
async function latestInputs(userIds) {
  if (!userIds.length) return new Map();
  const [rows] = await pool.query(
    `SELECT s.*, p.standard_days FROM payslips s JOIN payroll_periods p ON p.id = s.period_id
      WHERE s.user_id IN (?) ORDER BY p.period_month`,
    [userIds],
  );
  return new Map(rows.map((r) => [r.user_id, r])); // dòng sau (tháng mới hơn) đè dòng trước
}

function inputOf(contract, slip) {
  if (slip && slip.pay_type === contract.pay_type) {
    return {
      standardDays: slip.standard_days, workDays: Number(slip.work_days), paidHolidays: slip.paid_holidays, units: Number(slip.units), nightMinutes: slip.night_minutes,
      otWeekdayMinutes: slip.ot_weekday_minutes, otWeekendMinutes: slip.ot_weekend_minutes, otHolidayMinutes: slip.ot_holiday_minutes, nightOt: slip.timesheet?.nightOt ?? NO_NIGHT_OT,
    };
  }
  if (contract.pay_type !== 'MONTHLY') return null; // lương giờ, ngày, ca: chưa biết làm bao nhiêu thì không đoán
  return { standardDays: STANDARD_DAYS, workDays: STANDARD_DAYS, paidHolidays: 0, units: STANDARD_DAYS, nightMinutes: 0, otWeekdayMinutes: 0, otWeekendMinutes: 0, otHolidayMinutes: 0, nightOt: NO_NIGHT_OT };
}

const monthlyCost = (slip) => slip.grossPay + slip.siEmployer + slip.hiEmployer + slip.uiEmployer;

// Tác động tới tiền lương: so cùng một tháng công theo quy định ngày trước đó và ngày thay đổi
async function payrollImpact(date, venueId) {
  const before = legal.dayBefore(date);
  const contracts = await contractsOn(date, venueId);
  const inputs = await latestInputs(contracts.map((c) => c.user_id));
  const params = new Map();
  const paramsOn = async (d, region) => {
    const key = `${d}|${region}`;
    if (!params.has(key)) params.set(key, await legal.payrollParametersOn(d, region));
    return params.get(key);
  };
  const result = { staff: contracts.length, costBefore: 0, costAfter: 0, netBefore: 0, netAfter: 0, noData: 0, belowMin: [] };
  for (const c of contracts) {
    const hours = Number(c.unit_hours);
    const monthly = c.pay_type === 'MONTHLY';
    const minimum = await legal.valueOn(`${monthly ? 'MIN_WAGE' : 'MIN_HOURLY_WAGE'}_REGION_${c.wage_region}`, date);
    const required = monthly ? minimum : Math.ceil(minimum * hours);
    const raised = Math.max(c.base_salary, required);
    if (raised > c.base_salary) result.belowMin.push({ userId: c.user_id, fullName: c.full_name, venueName: c.venue_name, payType: c.pay_type, current: c.base_salary, required, increase: required - c.base_salary });

    const input = inputOf(c, inputs.get(c.user_id));
    if (!input) { result.noData++; continue; }
    const cost = async (d, baseSalary, insuredSalary) => {
      const p = await paramsOn(d, c.wage_region);
      return computePayslip({ payType: c.pay_type, baseSalary, unitHours: hours, allowance: c.allowance, insuredSalary, dependents: c.dependents, minWage: p.minWage, ...input }, p);
    };
    const old = await cost(before, c.base_salary, c.insured_salary);
    // Lương tăng cho đủ mức tối thiểu; lương đóng bảo hiểm đang bằng lương thì tăng theo
    const now = await cost(date, raised, c.insured_salary === c.base_salary ? raised : c.insured_salary);
    result.costBefore += monthlyCost(old);
    result.costAfter += monthlyCost(now);
    result.netBefore += old.netPay;
    result.netAfter += now.netPay;
  }
  return { ...result, costChange: result.costAfter - result.costBefore, netChange: result.netAfter - result.netBefore };
}

// Tác động thuế GTGT: giá bán đã gồm thuế, thuế suất đổi mà giữ giá thì phần thuế phải nộp đổi
async function vatImpact(date, venueId) {
  const oldBp = await legal.valueOn('VAT_RATE', legal.dayBefore(date));
  const newBp = await legal.valueOn('VAT_RATE', date);
  if (oldBp === newBp) return null;
  const [[row]] = await pool.query(
    `SELECT COALESCE(SUM(IF(invoice_type = 'CREDIT', -total, total)), 0) AS gross FROM invoices
      WHERE invoice_date > DATE_SUB(?, INTERVAL 30 DAY) AND invoice_date <= ? ${venueId ? 'AND venue_id = ?' : ''}`,
    venueId ? [nowInVietnam().date, nowInVietnam().date, venueId] : [nowInVietnam().date, nowInVietnam().date],
  );
  const gross = Number(row.gross);
  const tax = (bp) => (gross * bp) / (10000 + bp);
  return { oldBp, newBp, gross30: gross, extraTax30: Math.round(tax(newBp) - tax(oldBp)) };
}

const WAGE = /^MIN_(HOURLY_)?WAGE_REGION_/;
const PAYROLL = /^(SI|HI|UI|OT|NIGHT|MIN|PIT|NORMAL)_/;

async function upcomingWithImpact(user, parameters, today) {
  const venueId = scopeOf(user);
  const list = upcomingChanges(parameters, today);
  for (const u of list) {
    u.kinds = [u.changes.some((c) => WAGE.test(c.code)) && 'WAGE', u.changes.some((c) => c.code === 'VAT_RATE') && 'VAT'].filter(Boolean);
    u.payroll = canSeePayroll(user) && u.changes.some((c) => PAYROLL.test(c.code)) ? await payrollImpact(u.date, venueId) : null;
    u.vat = u.changes.some((c) => c.code === 'VAT_RATE') ? await vatImpact(u.date, venueId) : null;
    u.daysLeft = Math.round((Date.parse(u.date) - Date.parse(today)) / 86400000);
  }
  return list;
}

async function overview(user) {
  const today = nowInVietnam().date;
  const { parameters, overrides, pitBrackets } = await legal.list();
  const [history] = await pool.query("SELECT pack_code, sequence, title, summary, DATE_FORMAT(published_at, '%Y-%m-%d') AS published_at, source, UNIX_TIMESTAMP(received_at) AS received_at FROM legal_packs ORDER BY sequence DESC");
  const [acks] = await pool.query('SELECT pack_code FROM legal_pack_acks WHERE user_id = ?', [user.id]);
  const acked = new Set(acks.map((a) => a.pack_code));
  const year = Number(today.slice(0, 4));
  const [days] = await pool.query("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name, legal_ref, source, choice_key FROM public_holidays WHERE YEAR(holiday_date) BETWEEN ? AND ? ORDER BY holiday_date", [year, year + 1]);
  const holidays = days.map((h) => ({ date: h.date, name: h.name, legalRef: h.legal_ref, source: h.source, choiceKey: h.choice_key }));
  return {
    today,
    packs: history.map((p) => ({ code: p.pack_code, sequence: p.sequence, title: p.title, summary: p.summary, publishedAt: p.published_at, source: p.source, receivedAt: Number(p.received_at), acked: acked.has(p.pack_code) })),
    check: await packs.selfCheck(),
    rules: currentRules(parameters, overrides, today),
    upcoming: await upcomingWithImpact(user, parameters, today),
    holidays,
    missingHolidayYear: holidays.some((h) => h.date.startsWith(String(year + 1)) && h.source === 'PACK') ? null : year + 1,
    choices: await packs.listChoices(),
    overrides: overrides.filter((o) => !o.effectiveTo || o.effectiveTo >= today),
    pitBrackets,
  };
}

// Thông báo ngắn trên trang Tổng quan: gói chưa đọc còn thay đổi sắp tới
async function notice(user) {
  const today = nowInVietnam().date;
  const [unread] = await pool.query('SELECT p.pack_code, p.title, p.summary, p.payload FROM legal_packs p LEFT JOIN legal_pack_acks a ON a.pack_code = p.pack_code AND a.user_id = ? WHERE a.pack_code IS NULL ORDER BY p.sequence', [user.id]);
  const items = unread.map((p) => {
    const dates = packs.payloadOf(p).parameters.map((x) => x.effectiveFrom).filter((d) => d > today).sort();
    return { code: p.pack_code, title: p.title, summary: p.summary, nextDate: dates[0] ?? null };
  }).filter((p) => p.nextDate);
  if (!items.length || !canSeePayroll(user)) return { items, belowMin: 0 };
  const { parameters } = await legal.list();
  const wages = upcomingChanges(parameters, today).find((u) => u.changes.some((c) => WAGE.test(c.code)));
  return { items, belowMin: wages ? (await payrollImpact(wages.date, scopeOf(user))).belowMin.length : 0 };
}

async function ack(code, user) {
  const [[pack]] = await pool.query('SELECT pack_code FROM legal_packs WHERE pack_code = ?', [code]);
  if (!pack) throw new HttpError(404, 'NOT_FOUND', 'Không có gói này');
  await pool.query('INSERT IGNORE INTO legal_pack_acks (pack_code, user_id) VALUES (?, ?)', [code, user.id]);
  return { acked: true };
}

// ---------- Thiết lập lương của cơ sở: vài câu hỏi dễ hiểu, điền sẵn vào hợp đồng mới ----------
const PAY_TYPES = ['MONTHLY', 'DAILY', 'HOURLY', 'SHIFT'];

function settingsVenue(user, venueId) {
  const id = user.role === 'ADMIN' ? Number(venueId) : user.venueId;
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn cơ sở');
  return id;
}

async function payrollSettings(user, venueId) {
  const id = settingsVenue(user, venueId);
  const [[row]] = await pool.query('SELECT * FROM venue_payroll_defaults WHERE venue_id = ?', [id]);
  const today = nowInVietnam().date;
  const minimum = {};
  for (const region of [1, 2, 3, 4]) minimum[region] = { month: await legal.valueOn(`MIN_WAGE_REGION_${region}`, today), hour: await legal.valueOn(`MIN_HOURLY_WAGE_REGION_${region}`, today) };
  return {
    venueId: id, configured: Boolean(row), minimum,
    settings: row ? { wageRegion: row.wage_region, payType: row.pay_type, insured: Boolean(row.insured), weeklyRestDay: row.weekly_rest_day } : { wageRegion: 1, payType: 'MONTHLY', insured: true, weeklyRestDay: 0 },
  };
}

async function savePayrollSettings(user, body) {
  const id = settingsVenue(user, body.venueId);
  const { wageRegion, payType, insured, weeklyRestDay } = body;
  if (![1, 2, 3, 4].includes(wageRegion)) throw new HttpError(400, 'VALIDATION_ERROR', 'Vùng lương phải từ 1 đến 4');
  if (!PAY_TYPES.includes(payType)) throw new HttpError(400, 'VALIDATION_ERROR', 'Hình thức trả lương phải là tháng, ngày, giờ hoặc ca');
  if (typeof insured !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'Cần chọn có đóng bảo hiểm hay không');
  if (!Number.isInteger(weeklyRestDay) || weeklyRestDay < 0 || weeklyRestDay > 6) throw new HttpError(400, 'VALIDATION_ERROR', 'Ngày nghỉ hằng tuần từ 0 (Chủ nhật) đến 6 (Thứ bảy)');
  const [[venue]] = await pool.query('SELECT id FROM venues WHERE id = ?', [id]);
  if (!venue) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy cơ sở');
  const [[old]] = await pool.query('SELECT wage_region, pay_type, insured, weekly_rest_day FROM venue_payroll_defaults WHERE venue_id = ?', [id]);
  await pool.query(
    `INSERT INTO venue_payroll_defaults (venue_id, wage_region, pay_type, insured, weekly_rest_day, updated_by) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE wage_region = VALUES(wage_region), pay_type = VALUES(pay_type), insured = VALUES(insured), weekly_rest_day = VALUES(weekly_rest_day), updated_by = VALUES(updated_by)`,
    [id, wageRegion, payType, insured, weeklyRestDay, user.id],
  );
  await audit.log(pool, { actorId: user.id, venueId: id, actionType: 'SAVE_PAYROLL_SETUP', entityType: 'VENUE', entityId: id, oldValues: old ?? null, newValues: { wageRegion, payType, insured, weeklyRestDay } });
  return payrollSettings(user, id);
}

module.exports = { overview, notice, ack, payrollSettings, savePayrollSettings };
