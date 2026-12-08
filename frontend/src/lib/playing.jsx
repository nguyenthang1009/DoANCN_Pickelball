import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { useAuth } from './auth';

const PlayingContext = createContext({ playing: null, next: null, refresh: () => {} });

// Buổi khách đang chơi (đã nhận sân, còn trong giờ): mọi trang của khách đều biết để hiện nút "Gọi món".
// Tải lại mỗi phút, khi quay lại tab, và khi trang khác báo đổi (gửi đơn, lễ tân giao món).
export function PlayingProvider({ children }) {
  const { user, can } = useAuth();
  const enabled = Boolean(user?.role === 'CUSTOMER' && can('service.order_online'));
  const [state, setState] = useState({ playing: null, next: null });
  const refresh = useCallback(() => {
    if (!enabled) { setState({ playing: null, next: null }); return; }
    api('/bookings/my/playing').then(setState).catch(() => {});
  }, [enabled]);
  useEffect(() => {
    refresh();
    if (!enabled) return undefined;
    const timer = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    window.addEventListener('pkb:playing-refresh', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('pkb:playing-refresh', refresh); };
  }, [enabled, refresh]);
  return <PlayingContext.Provider value={{ ...state, refresh }}>{children}</PlayingContext.Provider>;
}

export const usePlaying = () => useContext(PlayingContext);
