import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, sessionHint } from './api';
import { reconnectSocket } from './socket';
import i18n, { rememberLang, setLang } from './i18n';

// Khách đăng nhập: ngôn ngữ theo tài khoản để đổi máy vẫn giữ (trang nội bộ luôn tiếng Việt, Layout tự ép)
const adoptLang = (u) => { if (u?.role === 'CUSTOMER' && u.locale) { rememberLang(u.locale); setLang(u.locale); } };

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  // Nạp lại thông tin người dùng từ token đã lưu (khóa tài khoản / đổi vai trò có hiệu lực ngay)
  useEffect(() => {
    localStorage.removeItem('pkb_token'); // bản cũ lưu token ở đây, dễ lộ nếu dính XSS
    if (!sessionHint.get()) { setReady(true); return; }
    api('/auth/me')
      .then((d) => { adoptLang(d.user); setUser(d.user); })
      // Chỉ bỏ cờ phiên khi máy chủ nói chưa đăng nhập; bị giới hạn tần suất hay mất mạng thì giữ để lần sau thử lại
      .catch((e) => { if (e.status === 401 || e.status === 403) sessionHint.set(false); })
      .finally(() => setReady(true));
  }, []);

  // Refresh token hết hạn hoặc bị thu hồi: đưa người dùng về trạng thái chưa đăng nhập
  useEffect(() => {
    const expire = () => setUser(null);
    window.addEventListener('pkb:session-expired', expire);
    return () => window.removeEventListener('pkb:session-expired', expire);
  }, []);

  const applySession = useCallback(({ user: u }) => { sessionHint.set(true); setUser(u); reconnectSocket(); return u; }, []);
  // Vừa đăng nhập: khách đang xem bằng ngôn ngữ nào thì lưu ngôn ngữ đó vào tài khoản
  const login = useCallback(async (identifier, password) => {
    const u = applySession(await api('/auth/login', { method: 'POST', body: { identifier, password } }));
    if (u.role === 'CUSTOMER' && u.locale !== i18n.language) api('/account/locale', { method: 'PUT', body: { locale: i18n.language } }).catch(() => {});
    return u;
  }, [applySession]);
  // Đăng ký: máy chủ gửi mã OTP qua email, trả { verification } (chưa đăng nhập). Bài thử tự động thì vào luôn.
  const register = useCallback(async (form) => {
    const res = await api('/auth/register', { method: 'POST', body: { ...form, locale: i18n.language } });
    return res.user ? { user: applySession(res) } : res;
  }, [applySession]);
  // Nhập đúng mã: máy chủ mở phiên đăng nhập luôn
  const verifyEmail = useCallback(async (email, code) => applySession(await api('/auth/verify-email', { method: 'POST', body: { email, code } })), [applySession]);
  const changePassword = useCallback(async (currentPassword, newPassword) => applySession(await api('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } })), [applySession]);
  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    sessionHint.set(false);
    setUser(null);
    reconnectSocket();
  }, []);
  // Chỉ để ẩn hiện giao diện; backend vẫn kiểm tra quyền ở mọi API
  const can = useCallback((...codes) => codes.some((code) => user?.permissions?.includes(code)), [user]);

  // Đọc lại tài khoản sau khi đổi thông tin cá nhân, ảnh đại diện
  const refresh = useCallback(() => api('/auth/me').then((d) => setUser(d.user)).catch(() => {}), []);

  const value = useMemo(() => ({ user, ready, login, register, verifyEmail, changePassword, logout, can, refresh }), [user, ready, login, register, verifyEmail, changePassword, logout, can, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

// Trang đầu tiên mà tài khoản nội bộ có quyền vào, theo thứ tự ưu tiên
const HOME_BY_PERMISSION = [
  ['report.revenue', '/quan-ly/tong-quan'], ['pos.create', '/pos'], ['checkin.perform', '/check-in'], ['pos.sell', '/ban-dich-vu'],
  ['booking.view_venue', '/don-hom-nay'], ['report.shift', '/doanh-thu-ca'], ['invoice.view_venue', '/hoa-don-co-so'], ['finance.view', '/tai-chinh'],
  ['payroll.manage', '/tien-luong'], ['court.manage', '/quan-ly/san'], ['price.manage', '/quan-ly/san'], ['service.manage', '/quan-ly/dich-vu'],
  ['booking.refund', '/quan-ly/hoan-tien'], ['user.view', '/quan-tri/tai-khoan'], ['payroll.view_own', '/phieu-luong'],
];

// Trang chủ theo quyền sau khi đăng nhập
export function homeFor(user) {
  if (!user) return '/';
  if (user.mustChangePassword) return '/doi-mat-khau';
  if (user.role === 'CUSTOMER') return '/';
  return HOME_BY_PERMISSION.find(([code]) => user.permissions.includes(code))?.[1] ?? '/';
}
