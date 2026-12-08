import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import enServer from './locales/en-server.json';

// Song ngữ cho phần khách hàng. Khóa dịch chính là câu tiếng Việt: tiếng Việt không cần từ điển,
// tiếng Anh tra trong locales/en.json (câu trong giao diện) và en-server.json (câu máy chủ, dữ liệu trả về: lỗi, ngày lễ, đơn vị).
// Thiếu câu nào thì hiện tiếng Việt; scripts/check-i18n.cjs liệt kê câu thiếu.
// Trang nội bộ luôn tiếng Việt: thuật ngữ lương, thuế, hóa đơn theo luật Việt Nam, nhân sự là người Việt.
export const LANGS = ['vi', 'en'];
const KEY = 'pkb_lang';

function stored() {
  try { const v = localStorage.getItem(KEY); return LANGS.includes(v) ? v : null; } catch { return null; }
}
// Lần đầu vào trang: theo ngôn ngữ trình duyệt, không phải tiếng Việt thì dùng tiếng Anh
const detect = () => stored() ?? (/^vi\b/i.test(navigator.language || 'vi') ? 'vi' : 'en');

i18n.use(initReactI18next).init({
  resources: { vi: { translation: {} }, en: { translation: { ...enServer, ...en } } },
  lng: detect(),
  fallbackLng: false,
  keySeparator: false,
  nsSeparator: false,
  returnEmptyString: false,
  interpolation: { escapeValue: false }, // React đã tự thoát ký tự
  react: { useSuspense: false },
});

const applyHtml = (lng) => { document.documentElement.lang = lng; };
applyHtml(i18n.language);
i18n.on('languageChanged', applyHtml);

// Ngôn ngữ khách đã chọn (lưu trên máy). Đăng nhập thì lấy theo tài khoản (auth.jsx gọi rememberLang).
export const preferredLang = () => stored() ?? detect();
export function rememberLang(lng) {
  if (!LANGS.includes(lng)) return;
  try { localStorage.setItem(KEY, lng); } catch { /* trình duyệt chặn lưu: vẫn đổi trong phiên này */ }
}

// Đổi ngôn ngữ hiển thị. persist = false: chỉ đổi tạm (trang nội bộ ép tiếng Việt, không ghi đè lựa chọn của khách)
export function setLang(lng, { persist = true } = {}) {
  if (!LANGS.includes(lng)) return;
  if (persist) rememberLang(lng);
  if (i18n.language !== lng) i18n.changeLanguage(lng);
}

export const isEnglish = () => i18n.language === 'en';
export default i18n;

// Đánh dấu câu khai báo sẵn ngoài component (bảng hằng số) để công cụ kiểm tra từ điển tìm thấy; dịch lúc hiển thị bằng t()
export const msg = (s) => s;
