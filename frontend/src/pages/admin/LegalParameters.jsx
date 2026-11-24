import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFeedback } from '../../lib/feedback';
import { fullDate, vnd, weekdayShort } from '../../lib/format';
import PageHeader from '../../components/PageHeader';
import { Alert, Badge, Button, Card, Spinner } from '../../components/ui';
import AdvancedRules, { dmy, formatValue } from './AdvancedRules';

const pct = (bp) => `${(bp / 100).toLocaleString('vi-VN')}%`;
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${vnd(Math.abs(n))}`;
const PAY_UNIT = { MONTHLY: 'tháng', DAILY: 'ngày', HOURLY: 'giờ', SHIFT: 'ca' };

// Gói đang áp dụng và kết quả tự soát chữ ký
function StatusCard({ data }) {
  const [current, ...older] = data.packs;
  if (!current) return <Alert>Chưa nhận được gói quy định nào. Hãy khởi động lại máy chủ; nếu vẫn báo, liên hệ nhà cung cấp phần mềm.</Alert>;
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{current.title}</h2>
        {data.check.ok ? <Badge tone="green">Đã xác minh chữ ký</Badge> : <Badge tone="red">Số liệu không khớp gói</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">{current.summary}</p>
      <p className="mt-2 text-xs text-slate-600">
        Gói {current.code}, phát hành {dmy(current.publishedAt)}, {current.source === 'UPLOAD' ? 'Admin tải lên' : 'tự nhận theo bản cập nhật phần mềm'}.
        {older.length > 0 && ` Trước đó: ${older.map((p) => p.title).join('; ')}.`}
      </p>
      {!data.check.ok && (
        <div className="mt-3"><Alert>
          <p className="font-semibold">Có số liệu bị sửa thẳng trong cơ sở dữ liệu, không qua phần mềm:</p>
          <ul className="list-disc pl-5">{data.check.problems.slice(0, 5).map((p) => <li key={p}>{p}</li>)}</ul>
        </Alert></div>
      )}
    </Card>
  );
}

// Một mốc thay đổi sắp tới: đổi gì, tốn thêm bao nhiêu, ai cần tăng lương
function Upcoming({ item }) {
  const [open, setOpen] = useState(false);
  const title = [item.kinds.includes('WAGE') && 'Lương tối thiểu tăng', item.kinds.includes('VAT') && 'Thuế GTGT đổi'].filter(Boolean).join(', ') || 'Quy định thay đổi';
  const { payroll, vat } = item;
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        <Badge tone={item.daysLeft <= 45 ? 'amber' : 'slate'}>Từ {dmy(item.date)}, còn {item.daysLeft} ngày</Badge>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {payroll && (
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-slate-600">Chi phí lương và bảo hiểm mỗi tháng</p>
            <p className="text-lg font-bold tabular-nums">{payroll.staff - payroll.noData > 0 ? signed(payroll.costChange) : 'Chưa đủ dữ liệu'}</p>
            <p className="text-xs text-slate-600">{payroll.staff} người có hợp đồng{payroll.noData > 0 && `, ${payroll.noData} người trả theo giờ, ngày, ca chưa có bảng công nên chưa tính`}.</p>
          </div>
        )}
        {vat && (
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-slate-600">Thuế GTGT phải nộp, nếu giữ nguyên giá bán</p>
            <p className="text-lg font-bold tabular-nums">{signed(vat.extraTax30)}</p>
            <p className="text-xs text-slate-600">Thuế {pct(vat.oldBp)} thành {pct(vat.newBp)}, tính trên {vnd(vat.gross30)} doanh thu 30 ngày gần nhất.</p>
          </div>
        )}
      </div>
      {payroll?.belowMin.length > 0 && (
        <div className="mt-3 rounded-lg bg-amber-100 p-3 text-sm text-amber-700">
          <p className="font-semibold">{payroll.belowMin.length} người đang dưới mức mới, cần làm hợp đồng mới trước {dmy(item.date)}:</p>
          <ul className="mt-1 flex flex-col gap-1">
            {payroll.belowMin.map((p) => <li key={p.userId}>{p.fullName}: {vnd(p.current)} cần lên ít nhất {vnd(p.required)} một {PAY_UNIT[p.payType]} ({signed(p.increase)})</li>)}
          </ul>
        </div>
      )}
      {payroll && payroll.staff > 0 && payroll.belowMin.length === 0 && item.kinds.includes('WAGE') && <p className="mt-3 text-sm text-green-700">Không ai bị dưới mức lương tối thiểu mới.</p>}
      <button type="button" className="mt-3 text-sm font-semibold text-teal-700 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Ẩn chi tiết' : `Xem ${item.changes.length} thay đổi`}</button>
      {open && (
        <ul className="mt-2 flex flex-col gap-2 text-sm">
          {item.changes.map((c) => (
            <li key={c.code} className="border-t border-slate-200 pt-2">
              <span className="font-medium">{c.label}</span>: {c.from === null ? 'mới' : formatValue({ ...c, value: c.from })} → <span className="font-semibold">{formatValue({ ...c, value: c.to })}</span>
              <span className="block text-xs text-slate-600">{c.legalRef}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-600">Số tiền là ước tính từ hợp đồng và dữ liệu hiện có. Bảng lương đã duyệt không đổi.</p>
    </Card>
  );
}

// Quy định đang áp dụng viết bằng lời thường
function PlainRules({ rules }) {
  const by = Object.fromEntries(rules.map((r) => [r.code, r]));
  const v = (code) => by[code]?.value ?? 0;
  const mark = (...codes) => codes.some((c) => by[c]?.override) && <Badge tone="amber">Đang chỉnh tay</Badge>;
  const employee = v('SI_EMPLOYEE') + v('HI_EMPLOYEE') + v('UI_EMPLOYEE');
  const employer = v('SI_EMPLOYER') + v('HI_EMPLOYER') + v('UI_EMPLOYER');
  const groups = [
    ['Trả lương', [
      [<>Giờ làm bình thường không quá <b>{v('NORMAL_DAILY_HOURS')} giờ</b> một ngày, làm thêm không quá <b>{v('OT_MONTHLY_LIMIT_HOURS')} giờ</b> một tháng và <b>{v('OT_YEARLY_LIMIT_HOURS')} giờ</b> một năm.</>, ['NORMAL_DAILY_HOURS', 'OT_MONTHLY_LIMIT_HOURS', 'OT_YEARLY_LIMIT_HOURS']],
      [<>Làm thêm ngày thường trả <b>{pct(v('OT_WEEKDAY_RATE'))}</b>, ngày nghỉ hằng tuần <b>{pct(v('OT_WEEKEND_RATE'))}</b>, ngày lễ <b>{pct(v('OT_HOLIDAY_RATE'))}</b> lương giờ.</>, ['OT_WEEKDAY_RATE', 'OT_WEEKEND_RATE', 'OT_HOLIDAY_RATE']],
      [<>Làm ban đêm cộng thêm <b>{pct(v('NIGHT_RATE'))}</b>, làm thêm ban đêm cộng tiếp <b>{pct(v('NIGHT_OT_EXTRA_RATE'))}</b>.</>, ['NIGHT_RATE', 'NIGHT_OT_EXTRA_RATE']],
    ]],
    ['Bảo hiểm bắt buộc', [
      [<>Mỗi tháng trừ của nhân viên <b>{pct(employee)}</b>, doanh nghiệp đóng thêm <b>{pct(employer)}</b> trên lương đóng bảo hiểm.</>, ['SI_EMPLOYEE', 'HI_EMPLOYEE', 'UI_EMPLOYEE', 'SI_EMPLOYER', 'HI_EMPLOYER', 'UI_EMPLOYER']],
      [<>Lương đóng bảo hiểm xã hội, y tế tối đa <b>{vnd(v('SI_SALARY_CAP'))}</b>. Làm dưới <b>{v('SI_MIN_WORK_DAYS')} ngày</b> trong tháng thì tháng đó không đóng.</>, ['SI_SALARY_CAP', 'SI_MIN_WORK_DAYS']],
    ]],
    ['Thuế', [
      [<>Giá bán đã gồm thuế GTGT <b>{pct(v('VAT_RATE'))}</b>.</>, ['VAT_RATE']],
      [<>Thuế thu nhập cá nhân: <b>{v('PIT_WITHHOLDING') ? 'đang khấu trừ khi trả lương' : 'chưa khấu trừ khi trả lương'}</b> (doanh nghiệp tự bật, tắt ở chế độ nâng cao).</>, []],
    ]],
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-5">
        <h3 className="font-semibold">Lương thấp nhất được trả</h3>
        <table className="mt-2 w-full text-sm">
          <thead className="text-xs text-slate-600"><tr><th className="py-1 text-left font-medium">Vùng</th><th className="py-1 text-right font-medium">Một tháng</th><th className="py-1 text-right font-medium">Một giờ</th></tr></thead>
          <tbody>{[1, 2, 3, 4].map((r) => (
            <tr key={r} className="border-t border-slate-200 tabular-nums"><td className="py-1.5">Vùng {r} {mark(`MIN_WAGE_REGION_${r}`, `MIN_HOURLY_WAGE_REGION_${r}`)}</td><td className="py-1.5 text-right font-semibold">{vnd(v(`MIN_WAGE_REGION_${r}`))}</td><td className="py-1.5 text-right font-semibold">{vnd(v(`MIN_HOURLY_WAGE_REGION_${r}`))}</td></tr>
          ))}</tbody>
        </table>
        <p className="mt-2 text-xs text-slate-600">Vùng của từng cơ sở chọn ở Tiền lương, mục Thiết lập. Hợp đồng thấp hơn mức này thì phần mềm không cho lưu.</p>
      </Card>
      {groups.map(([title, lines]) => (
        <Card key={title} className="p-5">
          <h3 className="font-semibold">{title}</h3>
          <ul className="mt-2 flex flex-col gap-2 text-sm leading-6">{lines.map(([text, codes], i) => <li key={i} className={i ? 'border-t border-slate-200 pt-2' : ''}>{text} {mark(...codes)}</li>)}</ul>
        </Card>
      ))}
    </div>
  );
}

// Ngày lễ theo gói và lịch nghỉ doanh nghiệp được chọn
function HolidayCalendar({ data, canManage, onChanged }) {
  const { notify, confirm } = useFeedback();
  const open = data.choices.filter((c) => !c.locked);
  async function choose(choice, option) {
    const ok = await confirm({ title: `Đổi lịch nghỉ ${choice.label}?`, message: 'Ngày lễ đổi theo phương án này. Làm việc vào ngày lễ được trả theo hệ số ngày lễ. Nhớ thông báo cho nhân viên trước 30 ngày.', details: [['Phương án', option.label]], confirmText: 'Đổi lịch nghỉ' });
    if (!ok) return;
    try { await api(`/legal/choices/${choice.key}`, { method: 'PUT', body: { option: option.key } }); notify.success('Đã đổi lịch nghỉ'); onChanged(); } catch (e) { notify.error(e.message); }
  }
  const next = data.holidays.filter((h) => h.date >= data.today);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-5">
        <h3 className="font-semibold">Ngày lễ sắp tới</h3>
        {data.missingHolidayYear && <div className="mt-2"><Alert kind="warning">Chưa có ngày lễ năm {data.missingHolidayYear}. Cần cập nhật phần mềm để nhận gói mới từ nhà cung cấp.</Alert></div>}
        <ul className="mt-2 text-sm">
          {next.map((h) => <li key={h.date} className="flex items-baseline justify-between gap-3 border-t border-slate-200 py-1.5 first:border-0"><span>{h.name}</span><span className="whitespace-nowrap font-semibold tabular-nums">{weekdayShort(h.date)} {dmy(h.date)}</span></li>)}
          {next.length === 0 && <li className="py-2 text-slate-600">Không còn ngày lễ nào trong danh sách.</li>}
        </ul>
      </Card>
      <Card className="p-5">
        <h3 className="font-semibold">Lịch nghỉ do doanh nghiệp chọn</h3>
        <p className="mt-1 text-sm text-slate-600">Luật cho chọn một trong các phương án, phương án nào cũng đủ số ngày.</p>
        {open.length === 0 && <p className="mt-3 text-sm text-slate-600">Hiện không có kỳ nghỉ nào cần chọn.</p>}
        {open.map((c) => (
          <fieldset key={c.key} className="mt-4 flex flex-col gap-2">
            <legend className="text-sm font-semibold">{c.label}</legend>
            {c.options.map((o) => (
              <label key={o.key} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${c.selected === o.key ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
                <input type="radio" name={c.key} className="mt-0.5" checked={c.selected === o.key} disabled={!canManage} onChange={() => choose(c, o)} />{o.label}
              </label>
            ))}
            <p className="text-xs text-slate-600">{c.legalRef}</p>
          </fieldset>
        ))}
      </Card>
    </div>
  );
}

const Section = ({ title, children }) => <section className="mt-8 flex flex-col gap-3"><h2 className="text-lg font-semibold">{title}</h2>{children}</section>;

// Chủ doanh nghiệp chỉ cần đọc và chọn; kế toán mở chế độ nâng cao khi cần chỉnh
export default function LegalParameters() {
  const { can } = useAuth();
  const { notify } = useFeedback();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const load = useCallback(() => api('/legal/overview').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const unread = data?.packs.filter((p) => !p.acked) ?? [];
  async function ackAll() {
    try { for (const p of unread) await api(`/legal/packs/${p.code}/ack`, { method: 'POST' }); load(); } catch (e) { notify.error(e.message); }
  }
  return (
    <div>
      <PageHeader title="Quy định pháp luật" subtitle="Lương tối thiểu, bảo hiểm, thuế, ngày lễ: phần mềm tự cập nhật theo gói quy định">
        {can('legal.manage') && <Button kind="secondary" onClick={() => setAdvanced(!advanced)}>{advanced ? 'Về màn hình đơn giản' : 'Chế độ nâng cao'}</Button>}
      </PageHeader>
      <Alert>{error}</Alert>
      {!data ? !error && <Spinner /> : advanced ? <AdvancedRules overview={data} onChanged={load} /> : (
        <>
          <StatusCard data={data} />
          <div className="mt-4"><Alert kind="info">Bạn không phải nhập số nào ở trang này. Khi luật đổi, gói mới đi kèm bản cập nhật phần mềm và tự áp dụng đúng ngày hiệu lực. Người sử dụng lao động vẫn chịu trách nhiệm trả lương, đóng bảo hiểm và nộp thuế đúng luật; phần mềm giúp tính, không thay tư vấn pháp lý.</Alert></div>
          <Section title="Sắp thay đổi">
            {data.upcoming.length === 0 ? <Card className="p-5"><p className="text-sm text-slate-600">Chưa có thay đổi nào được công bố trong các gói đã nhận.</p></Card> : data.upcoming.map((u) => <Upcoming key={u.date} item={u} />)}
            {unread.length > 0 && <div><Button kind="secondary" onClick={ackAll}>Tôi đã đọc, thôi nhắc ở trang Tổng quan</Button></div>}
          </Section>
          <Section title={`Đang áp dụng, ${fullDate(data.today)}`}><PlainRules rules={data.rules} /></Section>
          <Section title="Ngày lễ"><HolidayCalendar data={data} canManage={can('legal.manage')} onChanged={load} /></Section>
        </>
      )}
    </div>
  );
}
