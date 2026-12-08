// Bộ dữ liệu trình diễn: lịch sử đặt sân từ 01/07/2025 tới hôm qua của hai cơ sở, ghi đủ đơn, ô lịch, dịch vụ, thanh toán,
// hóa đơn, sổ kế toán, hủy và hoàn tiền, để các màn báo cáo, đối soát, dự báo chạy trên dữ liệu thật của CSDL.
// Đây là DỮ LIỆU MẪU do chương trình sinh ra (hạt giống cố định), không phải doanh thu của một cơ sở có thật; website luôn ghi rõ điều này.
//
//   bash scripts/init-demo.sh                          tạo CSDL pickleball_booking_demo rồi nạp dữ liệu
//   DB_NAME=pickleball_booking_demo node scripts/demo-data.js [--csv]
require('dotenv').config({ quiet: true, path: require('path').join(__dirname, '..', '.env') });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { rng } = require('../src/utils/forecast');

const DB = process.env.DB_NAME || '';
const START = '2025-07-01'; // thuế suất 8% có hiệu lực từ ngày này
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const addDays = (d, n) => iso(Date.parse(`${d}T00:00:00Z`) + n * DAY).slice(0, 10);
const TODAY = iso(Date.now() + 7 * 3600e3).slice(0, 10);
const END = addDays(TODAY, -1);
const NOTE = 'Số liệu trên website này là dữ liệu mẫu phục vụ trình diễn, do chương trình sinh ra, không phải doanh thu của một cơ sở có thật.';

const random = rng(20250701);
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const pick = (list) => list[Math.floor(random() * list.length)];
const chance = (p) => random() < p;

// ---------- Nhu cầu chơi theo giờ, thứ, mùa, ngày lễ ----------
const WEEKDAY = { 6: 0.35, 7: 0.3, 8: 0.22, 9: 0.18, 10: 0.12, 11: 0.08, 12: 0.06, 13: 0.07, 14: 0.1, 15: 0.16, 16: 0.3, 17: 0.6, 18: 0.76, 19: 0.78, 20: 0.6, 21: 0.34 };
const WEEKEND = { 6: 0.55, 7: 0.6, 8: 0.58, 9: 0.5, 10: 0.4, 11: 0.25, 12: 0.18, 13: 0.2, 14: 0.3, 15: 0.45, 16: 0.6, 17: 0.72, 18: 0.75, 19: 0.7, 20: 0.5, 21: 0.28 };
const BY_DAY = [1, 0.88, 0.9, 0.95, 1, 1.08, 1.02]; // Chủ nhật ... Thứ bảy
const HOLIDAYS = new Set(['2025-09-01', '2025-09-02', '2026-01-01', '2026-04-26', '2026-04-27', '2026-04-30', '2026-05-01', '2026-09-01', '2026-09-02']);
const TET = [['2026-02-14', '2026-02-18', 0.25], ['2026-02-19', '2026-02-22', 0.85]];

const logistic = (t, centre, scale) => 1 / (1 + Math.exp(-(t - centre) / scale));
// Mỗi cơ sở mở ở một thời điểm, khách tăng dần theo đường chữ S
const VENUES = [
  { id: 1, opened: 0, level: (t) => 0.4 + 0.75 * logistic(t, 470, 120) },
  { id: 2, opened: 123, level: (t) => 0.32 + 0.75 * logistic(t - 123, 350, 110) }, // mở 01/11/2025
];

function seasonal(date) {
  const month = Number(date.slice(5, 7));
  let f = [6, 7].includes(month) ? 1.05 : month === 12 ? 0.97 : 1;
  for (const [from, to, k] of TET) if (date >= from && date <= to) f *= k;
  if (HOLIDAYS.has(date)) f *= 1.1;
  return f;
}

// ---------- Khách hàng mẫu ----------
const HO = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Huỳnh', 'Võ', 'Đặng', 'Bùi', 'Đỗ', 'Hồ', 'Ngô', 'Dương'];
const DEM = ['Minh', 'Thanh', 'Ngọc', 'Quốc', 'Gia', 'Hoàng', 'Thu', 'Anh', 'Bảo', 'Khánh'];
const TEN = ['An', 'Bình', 'Châu', 'Dũng', 'Giang', 'Hà', 'Huy', 'Khoa', 'Lan', 'Linh', 'Long', 'Mai', 'Nam', 'Nhi', 'Phúc', 'Quân', 'Sơn', 'Thảo', 'Trang', 'Tú', 'Vy', 'Yến'];
const personName = () => `${pick(HO)} ${pick(DEM)} ${pick(TEN)}`;

const splitVat = (gross, bp) => { const net = Math.round((gross * 10000) / (10000 + bp)); return { net, vat: gross - net }; };
const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
const at = (date, minutes, seconds = 0) => iso(Date.parse(`${date}T00:00:00Z`) + minutes * 60000 + seconds * 1000).slice(0, 19).replace('T', ' ');
const ddmmyyyy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

async function insertMany(conn, table, columns, rows, size = 1500) {
  for (let i = 0; i < rows.length; i += size) await conn.query(`INSERT INTO ${table} (${columns}) VALUES ?`, [rows.slice(i, i + size)]);
}

(async () => {
  if (!/_(demo|e2e)$/.test(DB)) throw new Error('Chỉ nạp vào CSDL có tên kết thúc bằng _demo (hoặc _e2e): hóa đơn và sổ kế toán nạp vào rồi không xóa được');
  const conn = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: DB, charset: 'utf8mb4', dateStrings: true });
  await conn.query("SET time_zone = '+07:00'");
  const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM invoices');
  if (Number(n)) throw new Error(`CSDL ${DB} đã có hóa đơn. Tạo lại CSDL rồi nạp (bash scripts/init-demo.sh)`);

  // ---------- Nhân sự Thủ Đức và khách ----------
  const [[{ hash }]] = await conn.query('SELECT password_hash AS hash FROM users WHERE id = 4');
  const addUser = async (name, email, phone, role, venue) => (await conn.query('INSERT INTO users (full_name, email, phone, password_hash, role, venue_id, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, NOW())', [name, email, phone, hash, role, venue]))[0].insertId;
  const managerTD = await addUser('Nguyễn Quản Lý Thủ Đức', 'manager.td@pickleball.vn', '0901000012', 'MANAGER', 2);
  const staffTD = await addUser('Phan Lễ Tân Thủ Đức', 'staff.td@pickleball.vn', '0901000013', 'STAFF', 2);
  await conn.query('UPDATE venues SET manager_id = ? WHERE id = 2', [managerTD]);
  const STAFF = { 1: [2, 3], 2: [managerTD, staffTD] };
  const customers = [];
  for (let i = 0; i < 180; i++) {
    const name = personName();
    customers.push({ id: await addUser(name, `khach${String(i + 1).padStart(3, '0')}@example.com`, `0900000${String(100 + i)}`, 'CUSTOMER', null), name, phone: `0900000${String(100 + i)}`, loyal: 1 / (i + 4) });
  }
  const loyalSum = customers.reduce((s, c) => s + c.loyal, 0);
  const regular = () => { let r = random() * loyalSum; for (const c of customers) { r -= c.loyal; if (r <= 0) return c; } return customers[0]; };

  const [courts] = await conn.query("SELECT id, venue_id, name, court_type FROM courts WHERE status = 'ACTIVE'");
  const [rules] = await conn.query('SELECT court_id, day_type, TIME_TO_SEC(start_time) / 60 AS s, TIME_TO_SEC(end_time) / 60 AS e, price_per_hour FROM price_rules');
  const [services] = await conn.query('SELECT id, venue_id, name, unit, unit_price FROM services');
  const [vat] = await conn.query("SELECT value, effective_from, effective_to FROM legal_parameters WHERE code = 'VAT_RATE'");
  const vatOn = (d) => Number(vat.find((v) => v.effective_from <= d && (!v.effective_to || v.effective_to >= d)).value);
  const price = (court, type, minutes) => Number(rules.find((r) => r.court_id === court && r.day_type === type && Number(r.s) <= minutes && Number(r.e) > minutes).price_per_hour);

  // ---------- Sinh đơn ----------
  const bookings = []; const slots = []; const orders = []; const items = []; const payments = []; const refunds = []; const events = []; const daily = new Map();
  const codes = new Set();
  let payCode = 100000000;
  const newCode = (date) => { for (;;) { const c = `PKB-${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}-${Math.floor(random() * 65536).toString(16).toUpperCase().padStart(4, '0')}`; if (!codes.has(c)) { codes.add(c); return c; } } };
  const days = Math.round((Date.parse(END) - Date.parse(START)) / DAY) + 1;
  let mood = 0;
  for (let t = 0; t < days + 6; t++) { // 6 ngày tới: những đơn khách đã đặt trước
    const date = addDays(START, t);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const weekend = dow === 0 || dow === 6 || HOLIDAYS.has(date);
    const profile = weekend ? WEEKEND : WEEKDAY;
    const month = Number(date.slice(5, 7));
    const rainy = month >= 5 && month <= 10 && chance(0.38);
    mood = 0.6 * mood + normal() * 0.05; // ngày đông kéo theo ngày đông
    for (const v of VENUES) {
      if (t < v.opened) continue;
      const base = v.level(t) * seasonal(date) * BY_DAY[dow] * Math.exp(mood);
      for (const c of courts.filter((x) => x.venue_id === v.id)) {
        for (let m = 360; m < 1320;) {
          const hour = Math.floor(m / 60);
          let p = (profile[hour] ?? 0) * base;
          if (c.court_type === 'OUTDOOR') p *= rainy && hour >= 14 ? 0.35 : hour >= 10 && hour <= 14 ? 0.55 : 0.9;
          if (!chance(Math.min(0.97, p))) { m += chance(0.75) ? 60 : 30; continue; }
          const want = chance(0.5) ? 60 : chance(0.5) ? 90 : 120;
          const length = Math.min(want, 1320 - m);
          if (length < 60) break;
          addBooking(v, c, date, weekend, m, length);
          m += length;
        }
      }
      // Khách mua lẻ nước, thuê vợt tại quầy
      const retail = date > END ? 0 : Math.round((2 + 7 * base) * (weekend ? 1.4 : 1) * (0.8 + 0.4 * random()));
      for (let i = 0; i < retail; i++) addRetail(v, date, 420 + Math.floor(random() * 850));
    }
  }

  function serviceItems(venueId, few) {
    const list = services.filter((s) => s.venue_id === venueId);
    const count = few ? 1 : chance(0.65) ? 1 : 2;
    return [...new Set(Array.from({ length: count }, () => pick(list)))].map((s) => ({ ...s, quantity: s.unit_price >= 50000 ? (chance(0.8) ? 1 : 2) : 1 + Math.floor(random() * 3) }));
  }

  function addBooking(v, court, date, weekend, start, length) {
    const online = chance(0.62);
    const member = online || chance(0.25) ? regular() : null;
    const lead = Math.min(chance(0.55) ? 0 : chance(0.45) ? 1 : chance(0.5) ? 2 : 3 + Math.floor(random() * 4), Math.round((Date.parse(date) - Date.parse(START)) / DAY));
    const paidDate = addDays(date, -lead);
    const paidMinute = lead === 0 ? Math.max(330, start - 20 - Math.floor(random() * 240)) : 480 + Math.floor(random() * 780);
    const method = online ? 'VIETQR' : chance(0.6) ? 'CASH' : 'VIETQR';
    if (paidDate > END) return;
    const staff = pick(STAFF[v.id]);
    const slotRows = [];
    let court$ = 0;
    for (let m = start; m < start + length; m += 30) {
      const half = price(court.id, weekend ? 'WEEKEND' : 'WEEKDAY', m) / 2;
      court$ += half;
      slotRows.push([m, half]);
    }
    const players = chance(0.85) ? 4 : chance(0.6) ? 5 : 6;
    const extra = (players - 4) * 20000 * (length / 60);
    const serviceList = !online && chance(0.4) ? serviceItems(v.id) : [];
    const service$ = serviceList.reduce((s, x) => s + x.quantity * x.unit_price, 0);
    const b = {
      id: bookings.length + 1, code: newCode(date), venue: v.id, court, date, start, length, online, method, player: players, extra, court$: court$ + extra, service$,
      customer: member, guest: member ? null : { name: personName(), phone: `0900000${String(300 + Math.floor(random() * 600))}` }, createdBy: online ? member.id : staff, staff, paidAt: at(paidDate, paidMinute, Math.floor(random() * 60)), paidDate,
      status: 'PAID', checkin: 'CHECKED_IN', refund: null, retained: 0, policy: null, cancelledAt: null, refundedAt: null, slotStatus: 'CONFIRMED', serviceList,
    };
    // Hủy: đủ sớm hoàn hết, hủy muộn hoàn một nửa tiền sân, sát giờ không hoàn
    if (lead >= 1 && chance(0.07)) {
      const kind = chance(0.6) ? 'FULL' : chance(0.6) ? 'PARTIAL' : 'LATE';
      const cancelDay = kind === 'FULL' ? addDays(date, -Math.max(1, lead - 1)) : addDays(date, kind === 'PARTIAL' ? -1 : 0);
      const cancelMinute = kind === 'FULL' ? Math.max(paidMinute + 40, 600) : kind === 'PARTIAL' ? 1260 : Math.max(330, start - 150);
      const cancelledAt = at(cancelDay, Math.min(cancelMinute, 1430));
      if (cancelledAt > b.paidAt && cancelledAt < `${TODAY} 00:00:00`) {
        const courtBack = kind === 'FULL' ? b.court$ : kind === 'PARTIAL' ? Math.floor(b.court$ / 2 / 1000) * 1000 : 0;
        const back = courtBack + b.service$;
        Object.assign(b, { slotStatus: 'CANCELLED', checkin: 'PENDING', policy: kind, cancelledAt, refund: back, retained: b.court$ + b.service$ - back, status: back > 0 ? 'REFUNDED' : 'CANCELLED' });
        if (back > 0) {
          b.refundedAt = iso(Date.parse(`${cancelledAt.replace(' ', 'T')}Z`) + (3 + Math.floor(random() * 20)) * 3600e3).slice(0, 19).replace('T', ' ');
          if (b.refundedAt >= `${TODAY} 00:00:00`) Object.assign(b, { status: 'REFUND_PENDING', refundedAt: null });
        }
      }
    } else if (chance(0.025)) b.checkin = 'NO_SHOW';
    if (b.status === 'PAID' && date >= TODAY) b.checkin = 'PENDING';
    bookings.push(b);
    for (const [m, half] of slotRows) slots.push([b.id, v.id, court.id, date, clock(m), clock(m + 30), half, b.slotStatus]);
    if (service$) {
      orders.push({ id: orders.length + 1, venue: v.id, booking: b.id, staff, total: service$, method, at: b.paidAt });
      for (const x of serviceList) items.push([orders.length, x.id, x.quantity, x.unit_price]);
    }
    if (method === 'VIETQR') payments.push([b.id, ++payCode, `DEMO-${payCode}`, b.court$ + service$, 'SUCCESS', b.paidAt, b.paidAt]);
    events.push({ at: b.paidAt, kind: 'BOOKING', b });
    if (b.refundedAt) {
      b.paidBack = method === 'CASH' || chance(0.15) ? 'CASH' : 'TRANSFER';
      refunds.push([b.id, b.paidBack, b.paidBack, STAFF[v.id][0], b.refundedAt]);
      events.push({ at: b.refundedAt, kind: 'CREDIT', b });
    }
  }

  function addRetail(v, date, minute) {
    const list = serviceItems(v.id, chance(0.6));
    const total = list.reduce((s, x) => s + x.quantity * x.unit_price, 0);
    const order = { id: orders.length + 1, venue: v.id, booking: null, staff: pick(STAFF[v.id]), total, method: chance(0.65) ? 'CASH' : 'VIETQR', at: at(date, minute, Math.floor(random() * 60)), list };
    orders.push(order);
    for (const x of list) items.push([order.id, x.id, x.quantity, x.unit_price]);
    events.push({ at: order.at, kind: 'RETAIL', order });
  }

  // ---------- Hóa đơn và sổ kế toán theo đúng thứ tự thời gian, số liên tục theo năm ----------
  events.sort((a, b) => a.at.localeCompare(b.at));
  const SELLER = JSON.stringify({ name: 'Hệ thống sân Pickleball', taxCode: '', address: '', hotline: '' });
  const invoices = []; const lines = []; const entries = []; const glLines = []; const seqs = new Map(); const saleOf = new Map();
  const CASH = { CASH: '1111', VIETQR: '1121' };
  function issue({ type, at: when, venue, booking = null, order = null, customer = null, buyer, phone, method, rate, original = null, rows, by }) {
    const date = when.slice(0, 10);
    const series = `HD${date.slice(0, 4)}`;
    const seq = (seqs.get(series) ?? 0) + 1;
    seqs.set(series, seq);
    const id = invoices.length + 1;
    const no = `${series}-${String(seq).padStart(7, '0')}`;
    const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
    invoices.push([id, no, series, seq, type, original, venue, booking, order, customer, buyer, phone, method, date, rate, sum('net'), sum('vat'), sum('gross'), SELLER, by, when]);
    for (const r of rows) lines.push([id, r.text.slice(0, 255), r.quantity, r.unit, r.gross, r.net, r.vat, r.account]);
    entries.push([id, date, venue, 'INVOICE', id, `${type === 'SALE' ? 'Bán hàng' : 'Điều chỉnh giảm'} ${no}`, by, when]);
    const post = (account, debit, credit) => { if (debit || credit) glLines.push([id, account, debit, credit]); };
    const revenue = new Map();
    for (const r of rows) revenue.set(r.account, (revenue.get(r.account) ?? 0) + r.net);
    const sale = type === 'SALE';
    post(CASH[method], sale ? sum('gross') : 0, sale ? 0 : sum('gross'));
    for (const [account, net] of revenue) post(account, sale ? 0 : net, sale ? net : 0);
    post('33311', sale ? 0 : sum('vat'), sale ? sum('vat') : 0);
    const key = `${date}|${venue}`;
    const d = daily.get(key) ?? { date, venue, court: 0, service: 0, invoices: 0 };
    for (const r of rows) d[r.account === '5113' ? 'court' : 'service'] += sale ? r.net : -r.net;
    if (sale) d.invoices++;
    daily.set(key, d);
    return id;
  }
  const row = (text, quantity, unit, gross, rate, account) => ({ text, quantity, unit, gross, ...splitVat(gross, rate), account });
  for (const e of events) {
    if (e.kind === 'RETAIL') {
      const rate = vatOn(e.at.slice(0, 10));
      issue({ type: 'SALE', at: e.at, venue: e.order.venue, order: e.order.id, buyer: 'Khách lẻ', phone: null, method: e.order.method, rate, by: e.order.staff, rows: e.order.list.map((x) => row(x.name, x.quantity, x.unit, x.quantity * x.unit_price, rate, '5111')) });
      continue;
    }
    const { b } = e;
    const who = { customer: b.customer?.id ?? null, buyer: b.customer?.name ?? b.guest.name, phone: b.customer?.phone ?? b.guest.phone };
    if (e.kind === 'BOOKING') {
      const rate = vatOn(b.paidDate);
      const text = `Thuê ${b.court.name} ngày ${ddmmyyyy(b.date)}, ${clock(b.start).slice(0, 5)}–${clock(b.start + b.length).slice(0, 5)}`;
      const rows = [row(text, b.length / 30, 'Ô 30 phút', b.court$ - b.extra, rate, '5113'), ...(b.extra ? [row(`Phụ thu ${b.player} người chơi (giá sân gồm ít người hơn)`, 1, 'Lượt', b.extra, rate, '5113')] : []),
        ...b.serviceList.map((x) => row(x.name, x.quantity, x.unit, x.quantity * x.unit_price, rate, '5111'))];
      saleOf.set(b.id, { id: issue({ type: 'SALE', at: e.at, venue: b.venue, booking: b.id, method: b.method, rate, rows, by: b.online ? null : b.staff, ...who }), rate, rows });
    } else {
      const sale = saleOf.get(b.id);
      const courtBack = b.refund - b.service$;
      const rows = b.policy === 'FULL' ? sale.rows.map((r) => ({ ...r, text: `Hoàn: ${r.text}` }))
        : [...(courtBack > 0 ? [row(`Hoàn 50% tiền sân theo chính sách hủy: ${sale.rows[0].text}`, 1, 'Lượt', courtBack, sale.rate, '5113')] : []), ...sale.rows.filter((r) => r.account === '5111').map((r) => ({ ...r, text: `Hoàn: ${r.text}` }))];
      issue({ type: 'CREDIT', at: e.at, venue: b.venue, booking: b.id, original: sale.id, method: b.paidBack === 'CASH' ? 'CASH' : 'VIETQR', rate: sale.rate, rows, by: STAFF[b.venue][0], ...who });
    }
  }

  // ---------- Ghi CSDL ----------
  await conn.beginTransaction();
  await insertMany(conn, 'bookings', 'id, booking_code, venue_id, booking_date, booking_source, customer_id, guest_name, guest_phone, created_by, total_court_amount, total_service_amount, payment_method, player_count, extra_player_amount, payment_status, checkin_status, checked_in_at, checked_in_by, cancelled_at, cancelled_by, cancel_reason, refunded_at, refunded_by, refund_note, refund_amount, retained_amount, cancel_policy, created_at',
    bookings.map((b) => [b.id, b.code, b.venue, b.date, b.online ? 'ONLINE' : 'POS', b.customer?.id ?? null, b.guest?.name ?? null, b.guest?.phone ?? null, b.createdBy, b.court$, b.service$, b.method, b.player, b.extra, b.status, b.checkin,
      b.checkin === 'CHECKED_IN' ? at(b.date, b.start - 5) : null, b.checkin === 'CHECKED_IN' ? b.staff : null, b.cancelledAt, b.cancelledAt ? b.createdBy : null, b.cancelledAt ? 'Khách báo bận' : null,
      b.refundedAt, b.refundedAt ? STAFF[b.venue][0] : null, b.refundedAt ? 'Đã hoàn tiền' : null, b.policy ? b.refund : null, b.retained, b.policy, b.paidAt]));
  await insertMany(conn, 'booking_slots', 'booking_id, venue_id, court_id, booking_date, start_time, end_time, price_snapshot, slot_status', slots);
  await insertMany(conn, 'service_orders', 'id, venue_id, booking_id, sold_by, total_service_amount, payment_method, created_at', orders.map((o) => [o.id, o.venue, o.booking, o.staff, o.total, o.method, o.at]));
  await insertMany(conn, 'service_order_items', 'service_order_id, service_id, quantity, unit_price_snapshot', items);
  await insertMany(conn, 'payment_transactions', 'booking_id, payos_order_code, payos_transaction_id, amount, transaction_status, processed_at, created_at', payments);
  await insertMany(conn, 'refund_requests', 'booking_id, method, paid_method, handled_by, handled_at', refunds);
  await insertMany(conn, 'invoices', 'id, invoice_no, series, seq, invoice_type, original_invoice_id, venue_id, booking_id, service_order_id, customer_id, buyer_name, buyer_phone, payment_method, invoice_date, vat_rate_bp, subtotal, vat_amount, total, seller, issued_by, created_at', invoices);
  await insertMany(conn, 'invoice_lines', 'invoice_id, description, quantity, unit, gross_amount, net_amount, vat_amount, revenue_account', lines);
  await insertMany(conn, 'gl_entries', 'id, entry_date, venue_id, source_type, source_id, memo, created_by, created_at', entries);
  await insertMany(conn, 'gl_lines', 'entry_id, account_code, debit, credit', glLines);
  await insertMany(conn, 'invoice_sequences', 'series, last_no', [...seqs]);
  await conn.query("INSERT INTO site_settings (setting_key, setting_value) VALUES ('sample_data', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [NOTE]);
  await conn.commit();

  // ---------- Xuất CSV để đưa vào báo cáo hoặc mở bằng Excel ----------
  if (process.argv.includes('--csv')) {
    const dir = path.join(__dirname, '..', 'datasets');
    fs.mkdirSync(dir, { recursive: true });
    const name = { 1: 'Quận 7', 2: 'Thủ Đức' };
    const csv = (file, header, rows) => fs.writeFileSync(path.join(dir, file), `﻿${[header, ...rows].map((r) => r.map((x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x)).join(',')).join('\r\n')}\r\n`);
    const series = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date) || a.venue - b.venue);
    csv('doanh-thu-ngay.csv', ['ngay', 'co_so', 'doanh_thu_san_chua_thue', 'doanh_thu_dich_vu_chua_thue', 'tong', 'so_hoa_don'], series.map((d) => [d.date, name[d.venue], d.court, d.service, d.court + d.service, d.invoices]));
    csv('don-dat-san.csv', ['ma_don', 'co_so', 'san', 'ngay_choi', 'gio_bat_dau', 'so_phut', 'nguon', 'cach_tra', 'tien_san', 'tien_dich_vu', 'trang_thai', 'nhan_san'],
      bookings.map((b) => [b.code, name[b.venue], b.court.name, b.date, clock(b.start).slice(0, 5), b.length, b.online ? 'Trên web' : 'Tại quầy', b.method === 'CASH' ? 'Tiền mặt' : 'Chuyển khoản', b.court$, b.service$, b.status, b.checkin]));
  }
  const total = [...daily.values()].reduce((s, d) => s + d.court + d.service, 0);
  console.log(`Đã nạp ${bookings.length} đơn, ${orders.filter((o) => !o.booking).length} lượt bán lẻ, ${invoices.length} hóa đơn từ ${START} tới ${END}; doanh thu chưa thuế ${total.toLocaleString('vi-VN')}đ. Mã băm: ${crypto.createHash('sha256').update(JSON.stringify(invoices.map((i) => i[17]))).digest('hex').slice(0, 10)}`);
  await conn.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
