// Hạn mức chung của cả hệ thống trong một khung thời gian trượt (đếm trong bộ nhớ của tiến trình).
// Giới hạn theo IP, theo email không đủ khi nhiều máy cùng gửi: hạn mức này giữ tổng số việc tốn kém (gửi thư) ở mức chịu được.
function createBudget(limit, windowMs) {
  const stamps = [];
  return {
    take(now = Date.now()) {
      while (stamps.length && stamps[0] <= now - windowMs) stamps.shift();
      if (stamps.length >= limit) return false;
      stamps.push(now);
      return true;
    },
    // Trả lại suất vừa lấy khi rốt cuộc không gửi
    refund() { stamps.pop(); },
  };
}

module.exports = { createBudget };
