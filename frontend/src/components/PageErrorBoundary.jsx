import { Component } from 'react';
import i18n from '../lib/i18n';

const t = (k) => i18n.t(k);

// Một trang lỗi khi hiển thị thì chỉ khung nội dung báo lỗi, thanh menu vẫn còn để đi trang khác.
// Không có lớp này, React gỡ cả cây giao diện và người dùng thấy màn hình trắng.
// Đặt key theo đường dẫn ở chỗ dùng để chuyển trang là tự hết lỗi.
export default class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Trang bị lỗi khi hiển thị:', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white p-8 text-center">
        <p className="text-lg font-semibold">{t('Trang này gặp lỗi khi hiển thị')}</p>
        <p className="text-sm text-slate-600">{t('Dữ liệu của bạn không bị ảnh hưởng. Tải lại trang hoặc chọn mục khác trên menu.')}</p>
        <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-teal-700 px-5 py-2 font-semibold text-white hover:bg-teal-800">{t('Tải lại trang')}</button>
      </div>
    );
  }
}
