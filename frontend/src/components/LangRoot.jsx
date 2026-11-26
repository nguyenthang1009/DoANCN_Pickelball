import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

// Đổi ngôn ngữ thì dựng lại các trang: mọi chữ, ngày, tiền đổi theo ngay, kể cả chỗ không gọi t().
// Đăng nhập, thông báo, nội dung website nằm ngoài khung này nên không bị nạp lại.
export default function LangRoot({ children }) {
  const { i18n } = useTranslation();
  return <Fragment key={i18n.language}>{children}</Fragment>;
}
