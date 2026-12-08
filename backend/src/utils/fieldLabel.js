// Tên trường bằng lời thường trong thông báo lỗi
const LABELS = {
  fullName: 'Họ tên', email: 'Email', phone: 'Số điện thoại', password: 'Mật khẩu', newPassword: 'Mật khẩu mới', currentPassword: 'Mật khẩu hiện tại', identifier: 'Email hoặc số điện thoại',
  date: 'Ngày', start: 'Giờ bắt đầu', end: 'Giờ kết thúc', startTime: 'Giờ bắt đầu', endTime: 'Giờ kết thúc', openTime: 'Giờ mở cửa', closeTime: 'Giờ đóng cửa', from: 'Từ ngày', to: 'Đến ngày', time: 'Giờ',
  clockIn: 'Giờ vào ca', clockOut: 'Giờ ra ca', workDate: 'Ngày làm', effectiveFrom: 'Ngày áp dụng', name: 'Tên', address: 'Địa chỉ', role: 'Vai trò', unit: 'Đơn vị', unitPrice: 'Đơn giá', category: 'Nhóm', venueId: 'Cơ sở', courtId: 'Sân',
};
module.exports = (field) => LABELS[field] ?? field;
