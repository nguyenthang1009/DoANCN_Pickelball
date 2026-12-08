import { useEffect } from 'react';
import { io } from 'socket.io-client';
import { api, sessionHint } from './api';

let socket = null;
// Mỗi lần kết nối xin một vé ngắn hạn; khách chưa đăng nhập thì kết nối không vé, chỉ xem lịch trống
const auth = (done) => (sessionHint.get() ? api('/auth/socket-ticket').then((d) => done({ ticket: d.ticket })).catch(() => done({})) : done({}));
const getSocket = () => {
  if (socket) return socket;
  socket = io({ transports: ['websocket', 'polling'], auth });
  // Máy chủ ngắt khi quyền hoặc mật khẩu đổi: mở lại bằng vé mới theo quyền hiện tại
  socket.on('disconnect', (reason) => { if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 2000); });
  return socket;
};

// Đăng nhập, đăng xuất, đổi mật khẩu: mở lại kết nối với vé của tài khoản hiện tại
export function reconnectSocket() {
  if (socket) socket.disconnect().connect();
}

// Theo dõi ma trận của một cơ sở + một ngày: server báo khi có ô đổi trạng thái để tải lại (không cần F5)
export function useSlotsWatch(venueId, date, onChange) {
  useEffect(() => {
    if (!venueId || !date) return undefined;
    const s = getSocket();
    const watch = () => s.emit('watch', { venueId, date });
    watch();
    s.on('connect', watch);
    s.on('slots:changed', onChange);
    return () => { s.off('connect', watch); s.off('slots:changed', onChange); };
  }, [venueId, date, onChange]);
}

// Theo dõi đèn của một cơ sở: kết quả điều khiển đổi, hoặc có người trên sân khi không có đơn
export function useLightingWatch(venueId, onChange, onAlert) {
  useEffect(() => {
    if (!venueId) return undefined;
    const s = getSocket();
    const watch = () => s.emit('watch-lighting', venueId);
    watch();
    s.on('connect', watch);
    if (onChange) s.on('lighting:changed', onChange);
    if (onAlert) s.on('lighting:alert', onAlert);
    return () => {
      s.emit('unwatch-lighting', venueId);
      s.off('connect', watch);
      if (onChange) s.off('lighting:changed', onChange);
      if (onAlert) s.off('lighting:alert', onAlert);
    };
  }, [venueId, onChange, onAlert]);
}

// Theo dõi một đơn: trang thanh toán tự chuyển sang vé khi webhook xác nhận
export function useBookingWatch(code, onChange) {
  useEffect(() => {
    if (!code) return undefined;
    const s = getSocket();
    const event = `booking:${code}`;
    const watch = () => s.emit('watch-booking', code);
    watch();
    s.on('connect', watch);
    s.on(event, onChange);
    return () => { s.emit('unwatch-booking', code); s.off('connect', watch); s.off(event, onChange); };
  }, [code, onChange]);
}

// Màn đơn gọi món của lễ tân: có đơn mới, khách hủy, người khác vừa giao thì tải lại
export function useRequestsWatch(venueId, onChange) {
  useEffect(() => {
    if (!venueId) return undefined;
    const s = getSocket();
    const watch = () => s.emit('watch-requests', venueId);
    watch();
    s.on('connect', watch);
    s.on('requests:changed', onChange);
    return () => { s.emit('unwatch-requests', venueId); s.off('connect', watch); s.off('requests:changed', onChange); };
  }, [venueId, onChange]);
}
