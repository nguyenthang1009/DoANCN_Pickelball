// Lỗi có mã HTTP và mã nghiệp vụ, được error.middleware trả về dạng { error: { code, message } }
class HttpError extends Error {
  // details: thông tin thêm cho giao diện (VD: email cần xác thực), không chứa gì bí mật
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = HttpError;
