// Chạy website trên bộ dữ liệu trình diễn: npm run demo --prefix backend (tạo dữ liệu trước bằng bash scripts/init-demo.sh)
process.env.DB_NAME = 'pickleball_booking_demo';
require('../src/server');
