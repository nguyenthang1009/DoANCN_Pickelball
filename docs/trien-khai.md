# Triển khai thật: HTTPS, production, email

Máy phát triển chạy HTTP và hai tiến trình (Vite, Express). Khi đưa lên máy chủ, Express phục vụ luôn bản build của frontend và HTTPS, hoặc đứng sau Nginx, Caddy.

## 1. Chuẩn bị

```bash
npm ci --prefix backend
npm ci --prefix frontend && npm run build --prefix frontend
```

Sao chép `backend/.env.example` thành `backend/.env` trên máy chủ và điền:

| Biến | Giá trị |
| --- | --- |
| `NODE_ENV` | `production`: cookie chỉ đi qua HTTPS, token không nằm trong nội dung trả về |
| `JWT_SECRET`, `QR_SECRET` | Chuỗi ngẫu nhiên riêng của máy chủ này, không dùng lại của máy phát triển |
| `DB_USER`, `DB_PASSWORD` | Tài khoản MySQL riêng có mật khẩu, không dùng root |
| `APP_URL`, `CORS_ORIGINS` | Địa chỉ website, ví dụ `https://san.example.vn` |
| `HOST` | `127.0.0.1` khi đứng sau Nginx, Caddy cùng máy: người ngoài không vào thẳng cổng của Express để giả địa chỉ IP |
| `FRONTEND_DIST` | Đường dẫn tới `frontend/dist` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Máy chủ gửi thư. Production bắt buộc kết nối mã hóa |
| `PAYOS_*` | Ba khóa PayOS. Website chỉ để trình diễn thì đặt `DEMO_PAYMENTS=true` thay cho ba khóa |

`DEMO_PAYMENTS=true` cho khách bấm nút là đơn thành đã thanh toán, không thu tiền thật. Không bật khi kinh doanh. Không có biến này và thiếu khóa PayOS thì máy chủ không khởi động.

**Đổi mật khẩu mẫu trước.** Dữ liệu mẫu có tài khoản nhân sự mật khẩu `12345678` ghi công khai trong README. Production không khởi động khi còn tài khoản như vậy.

Không chạy `scripts/init-db.sh` trên máy chủ đã có dữ liệu: script xóa và tạo lại CSDL.

## 2. HTTPS

**Cách 1, sau Caddy (khuyên dùng, tự xin và gia hạn chứng chỉ).** Đặt `TRUST_PROXY=1`, `HOST=127.0.0.1`, để trống `TLS_*`. `Caddyfile`:

```
san.example.vn {
    reverse_proxy 127.0.0.1:3000
}
```

**Cách 2, Express tự phục vụ HTTPS.** Đặt `PORT=443`, `HTTP_REDIRECT_PORT=80`, `TLS_CERT_FILE`, `TLS_KEY_FILE`. Truy cập bằng http được chuyển sang https.

```bash
cd backend && npm start
```

## 3. Gửi thư qua Gmail

1. Bật xác minh hai bước cho tài khoản Google, tạo **mật khẩu ứng dụng** cho thư.
2. Điền `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER` là địa chỉ Gmail, `SMTP_PASS` là mật khẩu ứng dụng. Chỉ dán vào `.env` trên máy mình.
3. Khởi động lại. Dòng "Thư gửi khách: qua SMTP" là đã nhận cấu hình.

Chưa điền SMTP thì thư được ghi thành file HTML trong `backend/outbox/` để xem khi phát triển.

| Thư | Khi nào |
| --- | --- |
| Vé đặt sân kèm mã QR | Thanh toán xong |
| Báo hủy, số tiền được hoàn | Đơn đã thanh toán bị hủy |
| Nhờ gửi lại thông tin nhận tiền | Quản lý thấy ảnh mã QR không dùng được |
| Đã hoàn tiền | Quản lý xác nhận đã trả |
| Đặt lại mật khẩu, báo mật khẩu vừa đổi | Khách quên mật khẩu, đổi mật khẩu |

Thư theo đơn nằm trong bảng `email_outbox`, ghi cùng lúc với nghiệp vụ; gửi lỗi thì thử lại sau 1, 5, 15, 60, 240 phút. Thư đặt lại mật khẩu gửi ngay, CSDL chỉ giữ mã băm.

## 4. Chạy thử cấu hình này trên máy mình

```bash
npm run build --prefix frontend
cd backend
DB_NAME=pickleball_booking_e2e node scripts/production-test.js
```

Script tự tạo chứng chỉ tự ký, chạy máy chủ ở `https://localhost:8443` với `NODE_ENV=production` và kiểm 33 điểm: chặn cấu hình nguy hiểm, HTTPS, chuyển hướng, header bảo mật, cookie, trang web, file bí mật, chặn trang giả, cập nhật trực tiếp, dò mật khẩu.

## 5. Chưa làm

- Chưa đưa lên máy chủ và tên miền thật, chưa có chứng chỉ của tổ chức cấp thật.
- Chưa thử gửi thư qua một nhà cung cấp SMTP thật (đã thử với máy chủ SMTP giả).
- Sao lưu CSDL, thư mục `backend/uploads`, `backend/private-uploads` cần đặt lịch riêng trên máy chủ.
