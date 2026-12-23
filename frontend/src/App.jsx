import { lazy, Suspense } from 'react';
import { Route, Routes, Navigate } from 'react-router';
import { CustomerLayout, RequireAccess, StaffLayout } from './components/Layout';
import { PageLoader } from './components/RouteProgress';
import Landing from './pages/customer/Landing';
import Home from './pages/customer/Home';
import Payment from './pages/customer/Payment';
import MyBookings from './pages/customer/MyBookings';
import Ticket from './pages/customer/Ticket';
import MyInvoices from './pages/customer/MyInvoices';
import Login from './pages/auth/Login';
import Register from './pages/auth/Register';
import ChangePassword from './pages/auth/ChangePassword';
import ForgotPassword from './pages/auth/ForgotPassword';
import ResetPassword from './pages/auth/ResetPassword';
import VerifyEmail from './pages/auth/VerifyEmail';
import { DutyGate } from './lib/duty';
import { sessionHint } from './lib/api';

// Trang nội bộ tải riêng (Chart.js, quét QR nặng) để trang đặt sân của khách nhẹ hơn.
// page() ghi nhớ đường dẫn của từng trang để lúc tải lại (F5) tải sẵn mã trang đang mở.
const ROUTE_CHUNKS = {};
const page = (paths, importer) => {
  for (const p of [paths].flat().filter(Boolean)) ROUTE_CHUNKS[p] = importer;
  return lazy(importer);
};
const Pos = page('/pos', () => import('./pages/staff/Pos'));
const CheckIn = page('/check-in', () => import('./pages/staff/CheckIn'));
const SellServices = page('/ban-dich-vu', () => import('./pages/staff/SellServices'));
const DayBookings = page('/don-hom-nay', () => import('./pages/staff/DayBookings'));
const Shift = page('/doanh-thu-ca', () => import('./pages/staff/Shift'));
const Dashboard = page('/quan-ly/tong-quan', () => import('./pages/manager/Dashboard'));
const Courts = page('/quan-ly/san', () => import('./pages/manager/Courts'));
const Services = page('/quan-ly/dich-vu', () => import('./pages/manager/Services'));
const Refunds = page('/quan-ly/hoan-tien', () => import('./pages/manager/Refunds'));
const Venues = page('/quan-tri/co-so', () => import('./pages/admin/Venues'));
const Users = page('/quan-tri/tai-khoan', () => import('./pages/admin/Users'));
const Roles = page('/quan-tri/phan-quyen', () => import('./pages/admin/Roles'));
const SiteContent = page('/quan-tri/noi-dung', () => import('./pages/admin/SiteContent'));
const LegalParameters = page('/quan-tri/tham-so', () => import('./pages/admin/LegalParameters'));
const Invoices = page('/hoa-don-co-so', () => import('./pages/staff/Invoices'));
const MyPayslips = page('/phieu-luong', () => import('./pages/staff/MyPayslips'));
const InvoiceDetail = page(null, () => import('./pages/shared/InvoiceDetail'));
const Finance = page('/tai-chinh', () => import('./pages/finance/Finance'));
const Payroll = page('/tien-luong', () => import('./pages/finance/Payroll'));
const Lighting = page('/chieu-sang', () => import('./pages/manager/Lighting'));
const ShiftPlanner = page('/ca-lam', () => import('./pages/manager/ShiftPlanner'));
const Forecast = page('/du-bao', () => import('./pages/finance/Forecast'));
const Activity = page('/quan-tri/nhat-ky', () => import('./pages/admin/Activity'));
const MyAttendance = page('/cham-cong', () => import('./pages/staff/MyAttendance'));
const Account = page('/tai-khoan', () => import('./pages/customer/Account'));
const Order = page('/goi-mon', () => import('./pages/customer/Order'));
const OnlineOrders = page('/don-goi-mon', () => import('./pages/staff/OnlineOrders'));
const Reviews = page('/quan-ly/danh-gia', () => import('./pages/manager/Reviews'));
const Configs = page('/quan-tri/van-hanh', () => import('./pages/admin/Configs'));

// Tải lại trang: tải mã của trang đang mở song song với bước hỏi máy chủ ai đang đăng nhập, thay vì đợi xong mới tải.
// Chỉ làm khi trình duyệt từng đăng nhập. Lỗi ở bước tải sẵn này bỏ qua: khi trang thật sự cần, lazy() tự báo lỗi như bình thường.
if (sessionHint.get()) ROUTE_CHUNKS[window.location.pathname]?.().catch(() => {});

// Phân quyền giao diện theo mã chức năng; backend vẫn kiểm tra lại mọi API
const guard = (any, el) => <RequireAccess any={any}><Suspense fallback={<PageLoader />}>{el}</Suspense></RequireAccess>;

export default function App() {
  return (
    <Routes>
      <Route path="/dang-nhap" element={<Login />} />
      <Route path="/dang-ky" element={<Register />} />
      <Route path="/doi-mat-khau" element={<ChangePassword />} />
      <Route path="/quen-mat-khau" element={<ForgotPassword />} />
      <Route path="/xac-thuc-email" element={<VerifyEmail />} />
      <Route path="/dat-lai-mat-khau" element={<ResetPassword />} />
      <Route path="/hoa-don/:no" element={guard(['invoice.view_own', 'invoice.view_venue'], <InvoiceDetail />)} />
      <Route element={<CustomerLayout fullBleed />}>
        <Route index element={<Landing />} />
      </Route>
      <Route element={<CustomerLayout />}>
        <Route path="/dat-san" element={<Home />} />
        <Route path="/thanh-toan/:code" element={guard(['booking.create'], <Payment />)} />
        <Route path="/lich-dat" element={guard(['booking.view_own'], <MyBookings />)} />
        <Route path="/ve/:code" element={guard(['booking.view_own'], <Ticket />)} />
        <Route path="/hoa-don" element={guard(['invoice.view_own'], <MyInvoices />)} />
        <Route path="/tai-khoan" element={guard(['booking.view_own'], <Account />)} />
        <Route path="/goi-mon" element={guard(['service.order_online'], <Order />)} />
      </Route>
      <Route element={<RequireAccess internal><StaffLayout /></RequireAccess>}>
        <Route path="/pos" element={guard(['pos.create'], <DutyGate><Pos /></DutyGate>)} />
        <Route path="/check-in" element={guard(['checkin.perform'], <DutyGate><CheckIn /></DutyGate>)} />
        <Route path="/ban-dich-vu" element={guard(['pos.sell'], <DutyGate><SellServices /></DutyGate>)} />
        <Route path="/don-goi-mon" element={guard(['pos.sell'], <DutyGate><OnlineOrders /></DutyGate>)} />
        <Route path="/don-hom-nay" element={guard(['booking.view_venue'], <DayBookings />)} />
        <Route path="/doanh-thu-ca" element={guard(['report.shift'], <Shift />)} />
        <Route path="/quan-ly/tong-quan" element={guard(['report.revenue'], <Dashboard />)} />
        <Route path="/quan-ly/san" element={guard(['court.manage', 'price.manage'], <Courts />)} />
        <Route path="/quan-ly/dich-vu" element={guard(['service.manage'], <Services />)} />
        <Route path="/quan-ly/hoan-tien" element={guard(['booking.refund'], <Refunds />)} />
        <Route path="/quan-ly/danh-gia" element={guard(['review.manage'], <Reviews />)} />
        <Route path="/quan-tri/van-hanh" element={guard(['config.manage'], <Configs />)} />
        <Route path="/quan-tri/co-so" element={guard(['venue.manage'], <Venues />)} />
        <Route path="/quan-tri/tai-khoan" element={guard(['user.view'], <Users />)} />
        <Route path="/quan-tri/phan-quyen" element={guard(['role.manage'], <Roles />)} />
        <Route path="/quan-tri/noi-dung" element={guard(['site.manage'], <SiteContent />)} />
        <Route path="/quan-tri/tham-so" element={guard(['legal.manage', 'payroll.manage'], <LegalParameters />)} />
        <Route path="/hoa-don-co-so" element={guard(['invoice.view_venue'], <Invoices />)} />
        <Route path="/tai-chinh" element={guard(['finance.view'], <Finance />)} />
        <Route path="/chieu-sang" element={guard(['lighting.view'], <Lighting />)} />
        <Route path="/ca-lam" element={guard(['shift.manage'], <ShiftPlanner />)} />
        <Route path="/du-bao" element={guard(['forecast.view'], <Forecast />)} />
        <Route path="/quan-tri/nhat-ky" element={guard(['audit.view'], <Activity />)} />
        <Route path="/cham-cong" element={guard(['attendance.self'], <MyAttendance />)} />
        <Route path="/tien-luong" element={guard(['payroll.manage', 'payroll.approve'], <Payroll />)} />
        <Route path="/phieu-luong" element={guard(['payroll.view_own'], <MyPayslips />)} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
