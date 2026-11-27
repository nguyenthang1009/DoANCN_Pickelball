const HttpError = require('./httpError');

// Phân trang và tìm kiếm dùng chung cho các danh sách dài (lịch đặt, hóa đơn, đánh giá, tài khoản, lịch sử hoàn tiền).
// Gửi ?page= thì trả về một trang kèm tổng số; không gửi thì giữ cách trả cũ (cho Postman, script và chỗ gọi cũ).
function paging(query = {}, { size: defaultSize = 10, max = 50 } = {}) {
  const enabled = query.page !== undefined && query.page !== '';
  const page = Math.max(1, Math.min(100000, Number.parseInt(query.page, 10) || 1));
  const size = Math.max(1, Math.min(max, Number.parseInt(query.size, 10) || defaultSize));
  return { enabled, page, size, offset: (page - 1) * size };
}

const meta = (total, { page, size }) => ({ total: Number(total), page, pageSize: size, pages: Math.max(1, Math.ceil(Number(total) / size)) });

// Từ khóa tìm kiếm: cắt khoảng trắng, tối đa 100 ký tự, thoát ký tự đặc biệt của LIKE (% _ \) để người dùng không dò được mẫu
function likeTerm(q) {
  if (typeof q !== 'string') return null;
  const term = q.trim().slice(0, 100);
  if (!term) return null;
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Khoảng ngày không bắt buộc; sai định dạng thì báo lỗi rõ ràng
function dateRange({ from, to } = {}) {
  const f = from || null;
  const t = to || null;
  for (const [v, name] of [[f, 'Từ ngày'], [t, 'Đến ngày']]) if (v && !DATE_RE.test(v)) throw new HttpError(400, 'VALIDATION_ERROR', `${name} chưa đúng dạng ngày`);
  if (f && t && t < f) throw new HttpError(400, 'VALIDATION_ERROR', 'Ngày kết thúc phải sau ngày bắt đầu');
  return { from: f, to: t };
}

module.exports = { paging, meta, likeTerm, dateRange };
