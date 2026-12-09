import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth, homeFor } from '../lib/auth';
import { useFeedback } from '../lib/feedback';
import { useLightingWatch } from '../lib/socket';
import { Icon } from './icons';
import { Ball } from './motion';
import { RouteProgress } from './RouteProgress';
import { Spinner } from './ui';
import { PageLoader } from './RouteProgress';
import PageErrorBoundary from './PageErrorBoundary';
import { DutyBar, DutyProvider } from '../lib/duty';
import ReviewPrompt from './ReviewPrompt';
import { PlayingProvider, usePlaying } from '../lib/playing';
import { useResponsiveTables } from '../lib/responsiveTables';
import { useTranslation } from 'react-i18next';
import { preferredLang, setLang } from '../lib/i18n';
import LanguageSwitch from './LanguageSwitch';
import { courtName } from '../lib/format';

function Brand({ to = '/', light = false }) {
  return (
    <Link to={to} className={`group flex items-center gap-2 font-semibold ${light ? 'text-white' : ''}`}>
      <Ball className="h-5 w-5 transition-transform duration-500 group-hover:rotate-180" />
      <span className="hidden min-[420px]:inline">Pickleball Booking</span>
    </Link>
  );
}

// Hiệu ứng hiện trang chỉ chạy khi chuyển trang trong ứng dụng. Tải lại (F5) thì nội dung và vòng chờ hiện ngay,
// không mờ đi thêm 0,4 giây (lúc tải lại, phần giữa trang từng trống trơn vì cả vòng chờ cũng đang mờ)
function useEnterClass(pathname) {
  const first = useRef(pathname);
  const moved = useRef(false);
  if (pathname !== first.current) moved.current = true;
  return moved.current ? 'page-enter' : '';
}

// Khung trang dành cho khách: thanh trên + nội dung. fullBleed cho trang chủ dùng hết bề ngang.
export function CustomerLayout(props) {
  return <PlayingProvider><CustomerShell {...props} /></PlayingProvider>;
}

function Avatar({ user, size = 'h-8 w-8' }) {
  return user.avatarUrl
    ? <img src={user.avatarUrl} alt="" className={`${size} rounded-full object-cover ring-2 ring-teal-700/20`} />
    : <span className={`${size} flex shrink-0 items-center justify-center rounded-full bg-teal-700 text-sm font-semibold text-white`} aria-hidden="true">{user.fullName.slice(0, 1)}</span>;
}

// Nút nổi "Gọi món" khi khách đang chơi: bấm một lần là tới thực đơn, không phải vào vé
function OrderFab({ playing }) {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  // Trang đặt sân, thanh toán có thanh tạm tính ở đáy màn hình: không che nút giữ chỗ; thanh trên cùng vẫn có nút Gọi món
  if (!playing || pathname === '/goi-mon' || pathname === '/dat-san' || pathname.startsWith('/thanh-toan')) return null;
  return (
    <Link to="/goi-mon" className="order-fab fixed bottom-5 right-4 z-30 flex items-center gap-2 rounded-full bg-teal-700 py-3 pl-4 pr-5 font-semibold text-white shadow-xl">
      <Icon name="drink" className="h-5 w-5" />
      <span className="flex flex-col leading-tight">
        <span>{t('Gọi nước, vợt')}</span>
        <span className="text-[11px] font-normal text-teal-50">{courtName(playing.courtName).replace(/\s*\(.*\)/, '')} · {t('tới {{time}}', { time: playing.endTime })}</span>
      </span>
      {playing.pendingRequests > 0 && <span className="ml-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-lime-300 px-1.5 text-xs font-bold text-slate-900" aria-label={t('{{n}} đơn đang chờ giao', { n: playing.pendingRequests })}>{playing.pendingRequests}</span>}
    </Link>
  );
}

function CustomerShell({ fullBleed = false }) {
  const { user, logout, can } = useAuth();
  const { t } = useTranslation();
  // Trang khách hiện theo ngôn ngữ khách đã chọn (trang nội bộ có thể vừa ép về tiếng Việt)
  useEffect(() => { setLang(preferredLang(), { persist: false }); }, []);
  const { notify } = useFeedback();
  const { playing } = usePlaying();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);
  const mainRef = useRef(null);
  useResponsiveTables(mainRef, pathname);
  const enter = useEnterClass(pathname);
  const link = ({ isActive }) => `nav-link ${isActive ? 'active font-semibold text-slate-900' : 'text-slate-600'}`;
  const doLogout = () => logout().then(() => { notify.info(t('Đã đăng xuất, hẹn gặp lại trên sân!')); navigate('/'); });
  // Cùng một danh sách mục cho thanh ngang (máy tính) và menu thả xuống (điện thoại)
  const items = [
    ['/', t('Trang chủ'), true],
    ['/dat-san', t('Đặt sân'), true],
    ...(playing ? [['/goi-mon', t('Gọi món'), true]] : []),
    ...(can('booking.view_own') ? [['/lich-dat', t('Lịch đặt'), true]] : []),
    ...(can('invoice.view_own') ? [['/hoa-don', t('Hóa đơn'), true]] : []),
  ];
  return (
    <div className="min-h-screen">
      <RouteProgress />
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-4 lg:px-8">
          <Brand />
          <nav className="hidden items-center gap-1 text-sm md:flex" aria-label={t('Điều hướng chính')}>
            {items.map(([to, label]) => (
              <NavLink key={to} to={to} end={to === '/'} className={link}>
                {to === '/goi-mon' && <span className="h-2 w-2 rounded-full bg-lime-500 shadow-[0_0_8px_#84cc16]" aria-hidden="true" />}{label}
              </NavLink>
            ))}
            {user?.role === 'CUSTOMER' && (
              <NavLink to="/tai-khoan" className={({ isActive }) => `nav-link !py-1 !pl-1 ${isActive ? 'active font-semibold text-slate-900' : 'text-slate-600'}`} aria-label={t('Trang cá nhân')}>
                <Avatar user={user} /><span className="hidden lg:inline">{t('Tài khoản')}</span>
              </NavLink>
            )}
            {user && user.role !== 'CUSTOMER' && <Link to={homeFor(user)} className="nav-link text-slate-600">{t('Trang quản lý')}</Link>}
            {user
              ? <button type="button" onClick={doLogout} className="nav-link text-slate-600">{t('Đăng xuất')}</button>
              : <Link to="/dang-nhap" className="nav-cta ml-2 rounded-full bg-teal-700 px-4 py-2 font-semibold text-white hover:-translate-y-px hover:bg-teal-800">{t('Đăng nhập')}</Link>}
            <LanguageSwitch className="ml-2" />
          </nav>
          {/* Điện thoại: chỉ giữ việc hay làm nhất trên thanh, phần còn lại trong menu */}
          <div className="flex items-center gap-1 md:hidden">
            {playing
              ? <Link to="/goi-mon" className="nav-cta rounded-full bg-lime-300 px-3 py-1.5 text-sm font-semibold text-slate-900">{t('Gọi món')}</Link>
              : <Link to="/dat-san" className="nav-cta rounded-full bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white">{t('Đặt sân')}</Link>}
            {user?.role === 'CUSTOMER' && <Link to="/tai-khoan" className="p-1" aria-label={t('Trang cá nhân')}><Avatar user={user} /></Link>}
            <button type="button" onClick={() => setMenuOpen((v) => !v)} className="nav-link !px-2.5 text-slate-700" aria-expanded={menuOpen} aria-controls="customer-menu" aria-label={menuOpen ? t('Đóng menu') : t('Mở menu')}>
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </button>
          </div>
        </div>
        {menuOpen && (
          <nav id="customer-menu" className="mobile-menu border-t border-slate-200 bg-white/95 px-4 pb-4 pt-2 backdrop-blur md:hidden" aria-label="Menu">
            <div className="flex items-center justify-between py-2"><span className="text-sm text-slate-600">{t('Ngôn ngữ')}</span><LanguageSwitch /></div>
            {items.map(([to, label]) => (
              <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `mobile-menu-link ${isActive ? 'mobile-menu-link-active' : ''}`}>{label}</NavLink>
            ))}
            {user?.role === 'CUSTOMER' && <NavLink to="/tai-khoan" className={({ isActive }) => `mobile-menu-link ${isActive ? 'mobile-menu-link-active' : ''}`}>{t('Trang cá nhân')}</NavLink>}
            {user && user.role !== 'CUSTOMER' && <Link to={homeFor(user)} className="mobile-menu-link">{t('Trang quản lý')}</Link>}
            {user
              ? <button type="button" onClick={doLogout} className="mobile-menu-link w-full text-left text-red-700">{t('Đăng xuất')}</button>
              : <Link to="/dang-nhap" className="mt-2 block rounded-xl bg-teal-700 py-3 text-center font-semibold text-white">{t('Đăng nhập')}</Link>}
          </nav>
        )}
      </header>
      {fullBleed ? <main><PageErrorBoundary key={pathname}><Outlet /></PageErrorBoundary></main> : (
        <main ref={mainRef} key={pathname} className={`${enter} mx-auto max-w-7xl px-4 py-6 lg:px-8 lg:py-8`}>
          <PageErrorBoundary key={pathname}><Outlet /></PageErrorBoundary>
        </main>
      )}
      <OrderFab playing={playing} />
      {!playing && <ReviewPrompt />}
    </div>
  );
}

// Menu nội bộ chia theo khu vực; mục nào hiện là do quyền của tài khoản quyết định
const MENU = [
  ['Quầy lễ tân', [
    { to: '/pos', label: 'Đặt tại quầy', icon: 'pos', any: ['pos.create'] },
    { to: '/check-in', label: 'Nhận sân', icon: 'qr', any: ['checkin.perform'] },
    { to: '/ban-dich-vu', label: 'Bán dịch vụ', icon: 'cart', any: ['pos.sell'] },
    { to: '/don-goi-mon', label: 'Đơn gọi món', icon: 'bell', any: ['pos.sell'] },
    { to: '/don-hom-nay', label: 'Đơn trong ngày', icon: 'list', any: ['booking.view_venue'] },
    { to: '/doanh-thu-ca', label: 'Doanh thu ca', icon: 'clock', any: ['report.shift'] },
    { to: '/hoa-don-co-so', label: 'Hóa đơn', icon: 'invoice', any: ['invoice.view_venue'] },
    { to: '/cham-cong', label: 'Chấm công', icon: 'punch', any: ['attendance.self'], hideForAdmin: true },
  ]],
  ['Vận hành', [
    { to: '/quan-ly/tong-quan', label: 'Tổng quan', icon: 'chart', any: ['report.revenue'] },
    { to: '/quan-ly/san', label: 'Sân & bảng giá', icon: 'court', any: ['court.manage', 'price.manage'] },
    { to: '/quan-ly/dich-vu', label: 'Dịch vụ', icon: 'drink', any: ['service.manage'] },
    { to: '/quan-ly/hoan-tien', label: 'Hoàn tiền', icon: 'refund', any: ['booking.refund'] },
    { to: '/quan-ly/danh-gia', label: 'Đánh giá', icon: 'star', any: ['review.manage'] },
    { to: '/ca-lam', label: 'Ca làm & chấm công', icon: 'calendar', any: ['shift.manage'] },
    { to: '/chieu-sang', label: 'Chiếu sáng thông minh', icon: 'bulb', any: ['lighting.view'] },
  ]],
  ['Tài chính', [
    { to: '/tai-chinh', label: 'Tài chính & thuế', icon: 'finance', any: ['finance.view'] },
    { to: '/du-bao', label: 'Dự báo doanh thu', icon: 'chart', any: ['forecast.view'] },
    { to: '/tien-luong', label: 'Tiền lương', icon: 'salary', any: ['payroll.manage', 'payroll.approve'] },
    { to: '/quan-tri/tham-so', label: 'Quy định pháp luật', icon: 'scale', any: ['legal.manage', 'payroll.manage'] },
    { to: '/phieu-luong', label: 'Phiếu lương của tôi', icon: 'wallet', any: ['payroll.view_own'], hideForAdmin: true },
  ]],
  ['Quản trị', [
    { to: '/quan-tri/co-so', label: 'Cụm sân', icon: 'venue', any: ['venue.manage'] },
    { to: '/quan-tri/tai-khoan', label: 'Tài khoản', icon: 'users', any: ['user.view'] },
    { to: '/quan-tri/phan-quyen', label: 'Phân quyền', icon: 'shield', any: ['role.manage'] },
    { to: '/quan-tri/noi-dung', label: 'Ảnh & nội dung', icon: 'image', any: ['site.manage'] },
    { to: '/quan-tri/van-hanh', label: 'Quy tắc vận hành', icon: 'sliders', any: ['config.manage'] },
    { to: '/quan-tri/nhat-ky', label: 'Nhật ký hoạt động', icon: 'history', any: ['audit.view'] },
  ]],
];

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  const text = now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return <span className="hidden text-sm text-slate-600 sm:inline">{text}</span>;
}

export function StaffLayout() {
  return <DutyProvider><StaffShell /></DutyProvider>;
}

function StaffShell() {
  const { user, logout, can } = useAuth();
  // Trang nội bộ luôn tiếng Việt, không ghi đè ngôn ngữ đã chọn ở trang khách
  useEffect(() => { setLang('vi', { persist: false }); }, []);
  const { notify } = useFeedback();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  const mainRef = useRef(null);
  useResponsiveTables(mainRef, pathname);
  const enter = useEnterClass(pathname);
  // Lễ tân, quản lý nhận cảnh báo ở mọi trang khi có người vào sân mà không có đơn
  const onAlert = useCallback((a) => notify.warning(a.message), [notify]);
  useLightingWatch(can('lighting.view') ? user.venueId : null, null, onAlert);

  const groups = MENU.map(([title, items]) => [title, items.filter((m) => can(...m.any) && !(m.hideForAdmin && user.role === 'ADMIN'))]).filter(([, items]) => items.length);
  const current = MENU.flatMap(([title, items]) => items.map((m) => ({ ...m, group: title }))).find((m) => pathname.startsWith(m.to));
  const initials = user.fullName.replace(/\(.*\)/, '').trim().split(/\s+/).slice(-2).map((w) => w[0]).join('').toUpperCase();

  return (
    <div className="staff-shell min-h-screen">
      <RouteProgress />
      {open && <button type="button" aria-label="Đóng menu" className="fixed inset-0 z-30 bg-slate-950/60 lg:hidden" onClick={() => setOpen(false)} />}
      {/* Màn 1024–1279px: menu thu thành dải biểu tượng, rê chuột hoặc dùng phím Tab thì mở ra đè lên nội dung */}
      <aside className={`staff-sidebar fixed inset-y-0 left-0 z-40 flex w-64 flex-col transition-[transform,width] duration-300 ease-out lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex items-center justify-between px-5 pb-3 pt-5 rail-pad">
          <Brand to={homeFor(user)} light />
          <button type="button" aria-label="Đóng menu" className="text-slate-400 lg:hidden" onClick={() => setOpen(false)}><Icon name="close" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-3">
          {groups.map(([title, items]) => (
            <div key={title} className="mt-4">
              <p className="rail-title px-3 pb-1 text-[11px] font-semibold uppercase tracking-widest text-slate-500">{title}</p>
              {items.map((m) => (
                <NavLink key={m.to} to={m.to} title={m.label} className={({ isActive }) => `staff-link ${isActive ? 'staff-link-active' : ''}`}>
                  <Icon name={m.icon} className="h-[18px] w-[18px] shrink-0" /><span className="rail-label truncate">{m.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t border-white/10 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-lime-300 text-sm font-black text-slate-900">{initials}</span>
            <div className="rail-label min-w-0">
              <p className="truncate text-sm font-semibold text-white">{user.fullName}</p>
              <p className="truncate text-xs text-slate-400">{user.roleName} · {user.venueName ? user.venueName.replace('Cụm sân Pickleball ', '') : 'Toàn chuỗi'}</p>
            </div>
          </div>
          <div className="rail-actions mt-3 flex gap-2 text-sm">
            <Link to="/dat-san" className="staff-action" title="Website"><Icon name="globe" className="h-4 w-4 shrink-0" /><span className="rail-label">Website</span></Link>
            <button type="button" onClick={() => logout().then(() => { notify.info('Đã đăng xuất'); navigate('/dang-nhap'); })} className="staff-action" title="Thoát"><Icon name="logout" className="h-4 w-4 shrink-0" /><span className="rail-label">Thoát</span></button>
          </div>
        </div>
      </aside>
      <div className="min-w-0 lg:pl-20 xl:pl-64">
        <div className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200 bg-white/85 px-4 backdrop-blur lg:px-8">
          <button type="button" aria-label="Mở menu" className="text-slate-700 lg:hidden" onClick={() => setOpen(true)}><Icon name="menu" /></button>
          <p className="min-w-0 truncate text-sm text-slate-600">{current?.group} <span className="px-1 text-slate-300">/</span> <span className="font-semibold text-slate-900">{current?.label}</span></p>
          <div className="ml-auto"><Clock /></div>
        </div>
        <DutyBar />
        <main ref={mainRef} key={pathname} className={`${enter} min-w-0 p-4 lg:p-8`}><PageErrorBoundary key={pathname}><Outlet /></PageErrorBoundary></main>
      </div>
    </div>
  );
}

// Chặn route theo mã quyền (any) hoặc chỉ cho tài khoản nội bộ (internal);
// tài khoản còn cờ đổi mật khẩu bị đưa về trang đổi mật khẩu
export function RequireAccess({ any, internal = false, children }) {
  const { user, ready, can } = useAuth();
  // Trang nội bộ: trong lúc hỏi máy chủ ai đang đăng nhập vẫn giữ khung trang (menu, thanh trên) thay vì chỉ còn vòng chờ giữa nền trắng
  if (!ready) return internal ? <StaffShellSkeleton /> : <Spinner />;
  if (!user) return <Navigate to="/dang-nhap" replace />;
  if (user.mustChangePassword) return <Navigate to="/doi-mat-khau" replace />;
  if (internal && user.role === 'CUSTOMER') return <Navigate to={homeFor(user)} replace />;
  if (any && !can(...any)) return user.role === 'CUSTOMER' ? <Navigate to={homeFor(user)} replace /> : <Forbidden home={homeFor(user)} admin={user.role === 'ADMIN'} />;
  return children;
}

// Khung trang nội bộ khi chưa biết tài khoản: cùng kích thước với StaffShell để lúc thay bằng trang thật không bị nhảy.
// Không lưu thông tin người dùng vào trình duyệt để vẽ trước, nên menu chỉ là các vạch xám.
function StaffShellSkeleton() {
  return (
    <div className="staff-shell min-h-screen" aria-busy="true">
      <aside className="staff-sidebar fixed inset-y-0 left-0 z-40 hidden w-64 flex-col overflow-hidden lg:flex" aria-hidden="true">
        <div className="flex items-center gap-2 px-5 pb-3 pt-5 rail-pad"><Ball className="h-5 w-5" /><span className="rail-label font-semibold text-white">Pickleball Booking</span></div>
        <div className="mt-4 flex flex-col gap-3 px-6">
          {[70, 55, 62, 48, 66, 52, 58, 44].map((w, i) => <span key={i} className="skeleton-bar h-3 rounded" style={{ width: `${w}%` }} />)}
        </div>
      </aside>
      <div className="min-w-0 lg:pl-20 xl:pl-64">
        <div className="sticky top-0 z-20 h-14 border-b border-slate-200 bg-white/85" />
        <main className="min-w-0 p-4 lg:p-8"><PageLoader /></main>
      </div>
    </div>
  );
}

// Nhân sự mở trang không thuộc quyền của mình: báo rõ thay vì tự chuyển trang
function Forbidden({ home, admin }) {
  return (
    <div className="mx-auto max-w-xl pt-6">
      <div className="duty-gate rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <span className="duty-gate-icon"><Icon name="shield" className="h-8 w-8" /></span>
        <h1 className="mt-4 text-2xl font-black italic">Không có quyền truy cập</h1>
        <p className="mt-2 text-slate-600">
          {admin
            ? 'Tài khoản quản trị chỉ giám sát, không đặt sân, bán hàng hay nhận sân cho khách để không làm sai doanh thu. Các việc này do nhân sự cơ sở làm trong ca trực.'
            : 'Vai trò của bạn chưa được cấp chức năng này. Nếu cần dùng, liên hệ Admin để được cấp quyền.'}
        </p>
        <Link to={home} className="mt-5 inline-flex rounded-lg bg-teal-700 px-5 py-2.5 font-semibold text-white hover:bg-teal-800">Về trang chính</Link>
      </div>
    </div>
  );
}
