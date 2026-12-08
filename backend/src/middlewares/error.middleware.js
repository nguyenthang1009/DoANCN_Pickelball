const HttpError = require('../utils/httpError');

function notFound(req, res, next) {
  next(new HttpError(404, 'NOT_FOUND', `Không có API ${req.method} ${req.originalUrl}`));
}

// Express 5 tự chuyển lỗi của hàm async vào đây
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Body không phải JSON hợp lệ' } });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'File quá lớn' } });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) } });
  }
  // Lỗi do express và thư viện file tĩnh tạo ra (file không có, đường dẫn hỏng): giữ đúng mã 4xx, không in chi tiết
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: err.status === 404 ? { code: 'NOT_FOUND', message: 'Không tìm thấy' } : { code: 'BAD_REQUEST', message: 'Yêu cầu không hợp lệ' } });
  }
  console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Lỗi máy chủ' } });
}

module.exports = { notFound, errorHandler };
