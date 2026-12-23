# DoANCN_Pickelball
Đồ án chuyên ngành: Website quản lý và đặt sân Pickleball trực tuyến (mô hình chuỗi cơ sở).

Gồm backend Node.js + Express (MVC, MySQL, Socket.io) và frontend React (Vite) + Tailwind theo design system "Court" trên Figma. Báo cáo kiểm thử: [docs/test-report.md](docs/test-report.md).

**Tải về chạy thử lần đầu:** làm theo [docs/huong-dan-cai-dat.md](docs/huong-dan-cai-dat.md) (từng bước, có tài khoản mẫu, kịch bản chạy thử và cách xử lý lỗi thường gặp).

## Khởi tạo CSDL (MySQL 8.0 trên Laragon)

Bật MySQL trong Laragon rồi chạy từ thư mục gốc của repo. Script xóa và tạo lại database `pickleball_booking`. Cần chạy lại khi schema đổi (mới nhất: thêm bảng phân quyền và `refresh_tokens`).

```bash
bash scripts/init-db.sh
```

Bảng hóa đơn và sổ cái có trigger chặn sửa, xóa. Muốn làm sạch dữ liệu thử thì chạy lại script này, không xóa tay.

Tài khoản mẫu (mật khẩu `12345678`): `admin@pickleball.vn`, `manager.q7@pickleball.vn`, `staff.q7@pickleball.vn`, `customer1@gmail.com`.

## Chạy backend (Node.js + Express)

```bash
cd backend
npm install
cp .env.example .env   # bắt buộc điền JWT_SECRET (từ 32 ký tự) và thông tin MySQL nếu cần
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # tạo JWT_SECRET
npm run dev
```

API chạy tại `http://localhost:3000/api`, Socket.io cùng cổng. Job nền chạy mỗi 30 giây để hết hạn giữ chỗ (10 phút) và đánh dấu khách không đến.

Frontend chạy ở địa chỉ khác `http://localhost:5173` thì thêm địa chỉ đó vào `CORS_ORIGINS`, nếu không trình duyệt sẽ không gọi được API kèm cookie.

Thanh toán PayOS: điền đủ `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` (và `PAYOS_RETURN_URL` là địa chỉ frontend) vào `.env` để gọi PayOS thật; webhook là `POST /api/payments/payos/webhook`. Thiếu khóa thì hệ thống chạy chế độ **mock**: trang thanh toán có nút "Trình diễn: đã chuyển khoản", gửi webhook ký đúng chuẩn PayOS qua cùng bộ xử lý.

## Chạy frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Mở `http://localhost:5173`. Vite chuyển `/api` và `/socket.io` sang backend cổng 3000 (đổi bằng biến `VITE_API_PROXY`).

| Vai trò | Trang chính |
| --- | --- |
| Khách hàng | Trang chủ `/`, ma trận chọn sân `/dat-san`, thanh toán VietQR, vé QR, gọi món khi đang chơi, lịch đặt, hóa đơn, trang cá nhân `/tai-khoan` (sân yêu thích, đánh giá) |
| Lễ tân | POS đặt tại quầy, check-in QR, bán dịch vụ (chỉ khi đang trong ca), đơn trong ngày, doanh thu ca, hóa đơn cơ sở, phiếu lương của mình, xem đèn sân, tự chấm công |
| Quản lý | Như lễ tân + tổng quan doanh thu, sân & bảng giá, dịch vụ và ảnh món, hoàn tiền, tài chính, lập và xóa bảng lương nháp, điều khiển đèn, xếp ca và sửa chấm công (cơ sở của mình) |
| Admin | Giám sát mọi cơ sở: cụm sân, tài khoản (tạo, sửa, khóa, đặt lại mật khẩu), phân quyền, xếp ca, duyệt lương, đối soát, tham số pháp lý, ảnh và nội dung, nhật ký hoạt động và cảnh báo bất thường. Không đặt sân, bán hàng, check-in, chấm công |

Menu và trang được ẩn hiện theo quyền của tài khoản, nên vai trò tự tạo (VD: Thu ngân) chỉ thấy đúng chức năng được cấp.

Mọi thao tác hiện thông báo kết quả. Thao tác nhạy cảm (hủy đơn, thu tiền, hoàn tiền, khóa tài khoản, đổi vai trò, đổi quyền, đổi giá, xóa khung giá, xóa sân, bảo trì) phải qua hộp xác nhận: dùng `useFeedback()` trong `frontend/src/lib/feedback.jsx`, không dùng `window.confirm`. Hiệu ứng động tự tắt khi người dùng bật giảm chuyển động trong hệ điều hành.

## Bảo vệ khách đang chơi

Các thao tác xóa, sửa của quản lý và Admin bị chặn ở backend khi có thể làm ảnh hưởng khách đã đặt (giao diện cũng ẩn hoặc khóa nút và nói rõ lý do):

| Thao tác | Quy tắc |
| --- | --- |
| Đặt bảo trì, ngừng sân | Không làm được khi sân đang có khách chơi (đã tới giờ hoặc đã nhận sân, chưa hết giờ). Hộp bảo trì báo khách chơi tới mấy giờ. Đơn sắp tới thì đổi sân hoặc hủy, hoàn tiền như cũ |
| Hủy đơn đã thanh toán | Chỉ trước giờ chơi. Đã tới giờ thì không hủy được; khách không đến thì hệ thống tự ghi nhận vắng mặt |
| Đổi sân cho đơn | Chỉ trước giờ chơi và khi chưa nhận sân |
| Xóa sân | Chỉ sân chưa từng có lịch đặt; sân đã có lịch sử thì chuyển ngừng sử dụng |
| Sửa, xóa khung giá | Xóa một khung thì giờ của khung đó gộp vào khung liền trước (hoặc liền sau), nên bảng giá luôn phủ kín giờ mở cửa. Thêm khung thì chia đôi khung dài nhất. Đơn đã đặt chốt giá theo từng ô lúc giữ chỗ nên không đổi tiền; lưu xong báo số ô đã đặt giữ giá cũ |
| Tạm ngừng cơ sở | Không làm được khi còn đơn sắp tới |
| Đổi giờ mở cửa | Không làm được khi hôm nay còn khách chưa chơi xong (kể cả khi giờ mới vẫn phủ đơn đó), hoặc giờ mới làm đơn đã đặt nằm ngoài giờ mở cửa. Bảng giá các sân tự co giãn theo giờ mới; đơn đã đặt giữ giá cũ |
| Đổi địa chỉ cơ sở | Không làm được khi còn đơn chưa chơi, vì vé đã gửi khách ghi địa chỉ cũ. Đổi tên thì luôn được, hóa đơn đã xuất giữ tên cũ |
| Xóa cơ sở | Phải tạm ngừng trước và gõ lại đúng tên. Bị chặn khi còn: đơn từ hôm nay trở đi, đơn chờ hoàn tiền, khoản thanh toán trong 24 giờ chưa có kết quả, yêu cầu gọi món chưa xử lý, người đang trong ca, ca đã xếp từ hôm nay, lương chưa chi trả, tài khoản nhân viên còn thuộc cơ sở. Cơ sở chưa từng có giao dịch thì xóa hẳn; đã có thì ẩn đi nhưng giữ đơn, hóa đơn, sổ sách, lương (chứng từ kế toán lưu tối thiểu 10 năm) và khôi phục được |
| Chỉnh đèn tay | Khi sân đang có khách, chỉnh tay chỉ tăng sáng được, không tắt hay giảm dưới mức Fuzzy tính |
| Xóa vĩnh viễn tài khoản | Chỉ Admin, phải gõ lại đúng email, không tự xóa mình, không khôi phục được. Bị chặn khi còn: đơn đã thanh toán từ hôm nay, đơn chờ hoàn tiền, khoản thanh toán trong 24 giờ chưa có kết quả, món chưa giao, đang quản lý cơ sở, đang trong ca, ca đã xếp từ hôm nay, lương chưa chi trả. Tài khoản chưa phát sinh gì thì xóa hẳn khỏi CSDL. Đã có dữ liệu thì xóa thông tin cá nhân và khả năng đăng nhập (nhân sự giữ họ tên cho phiếu lương, nhật ký), còn đơn, hóa đơn, sổ cái, lương giữ nguyên. Cả hai trường hợp email và số điện thoại đăng ký lại được |
| Khóa tài khoản nhân sự | Đang trong ca thì lượt chấm công kết thúc ngay lúc khóa |
| Đổi vai trò, chuyển cơ sở | Không làm được khi nhân sự đang trong ca |
| Ra ca | Luôn được phép khi đang có lượt mở, kể cả khi vai trò vừa bị gỡ quyền chấm công |
| Xóa ca đã xếp | Ca đã có chấm công thì không xóa được |
| Sửa giờ mẫu ca | Người sửa chọn: chỉ áp dụng cho lượt xếp sau, hoặc dời cả lịch sắp tới. Lượt đã tới giờ vào ca, đang làm, đã làm không bao giờ bị đổi giờ. Dời mà làm ai trùng ca khác thì chặn, không đổi gì |
| Xóa mẫu ca | Không xóa được khi ca đang diễn ra. Còn lượt sắp tới thì phải xác nhận gỡ đúng số lượt đó. Chấm công, lương cũ giữ nguyên tên và giờ ca. Muốn giữ lịch thì chọn Ngừng dùng |
| Xóa bảng lương | Chỉ bảng còn nháp |

## API

| Method | Đường dẫn | Quyền |
| --- | --- | --- |
| POST | `/auth/register` | Công khai, luôn tạo CUSTOMER |
| POST | `/auth/login` | Công khai, đăng nhập bằng email hoặc SĐT |
| GET | `/auth/me` | Đã đăng nhập |
| POST | `/auth/change-password` | Đã đăng nhập |
| POST | `/auth/refresh`, `/auth/logout` | Theo cookie phiên |
| GET, POST | `/admin/users` | ADMIN |
| PATCH | `/admin/users/:id` | ADMIN (khóa / mở khóa) |
| PATCH | `/admin/users/:id/role` | ADMIN (đổi vai trò) |
| GET | `/admin/users/:id/delete-check` | ADMIN (việc còn dang dở trước khi xóa) |
| DELETE | `/admin/users/:id` (body `confirmEmail`) | ADMIN (xóa vĩnh viễn) |
| GET, PUT | `/admin/configs` | ADMIN (tham số vận hành) |
| GET | `/legal/overview`, `/legal/notice`; POST `/legal/packs/:code/ack` | MANAGER (cơ sở mình), ADMIN |
| PUT; POST | `/legal/choices/:key`; `/legal/packs` (`?preview=1` xem trước), `/legal/overrides`, `/legal/overrides/:code/reset` | ADMIN |
| GET, PUT | `/payroll/settings` | MANAGER (cơ sở mình), ADMIN |
| POST | `/auth/forgot-password`, `/auth/reset-password` | Công khai, giới hạn tần suất (chỉ tài khoản khách) |
| GET, PUT; DELETE | `/admin/price-days`, `/admin/price-days/:date` | ADMIN (DELETE: bỏ ngày sự kiện, hoặc khôi phục ngày lễ về giá lễ) |
| POST | `/admin/price-days/:date/hide` | ADMIN (xóa ngày lễ luật định khỏi bảng giá) |
| PATCH | `/admin/price-days/:date` | ADMIN (sửa tên, cách tính giá; ngày tự thêm đổi được cả ngày) |
| PUT | `/bookings/:code/refund-info`, `/bookings/:code/refund-qr` | Chủ đơn đang chờ hoàn tiền |
| GET | `/bookings/:code/refund-qr` | Chủ đơn; MANAGER của cơ sở, ADMIN |
| POST; GET | `/bookings/:code/refund-fix`; `/bookings/refunds/history` | MANAGER (cơ sở mình), ADMIN |
| GET, PATCH | `/account/profile`; PUT, DELETE `/account/avatar` | Đã đăng nhập (trang cá nhân, ảnh đại diện) |
| GET; PUT, DELETE | `/account/favorites`, `/account/favorites/:courtId` | CUSTOMER (sân yêu thích) |
| GET | `/reviews/highlights`, `/reviews/venues/:venueId` | Công khai |
| GET, POST | `/reviews/pending`, `/reviews/mine`, `/reviews`, `/reviews/skip/:code` | CUSTOMER (đánh giá, bỏ qua) |
| GET; PATCH; POST | `/reviews/manage`, `/reviews/:id/reply`, `/reviews/:id/hide`, `/reviews/:id/restore` | MANAGER (cơ sở mình), ADMIN |
| PATCH | `/reviews/users/:userId/right` | ADMIN (khóa, mở quyền đánh giá) |
| GET, POST | `/bookings/:code/menu`, `/bookings/:code/requests` | Chủ đơn đang chơi (gọi món) |
| GET | `/venues/:venueId/service-requests` | STAFF, MANAGER của đúng cơ sở |
| POST | `/service-requests/:id/cancel` | Chủ đơn (khi chưa giao) |
| POST | `/service-requests/:id/deliver`, `/service-requests/:id/reject` | STAFF, MANAGER đang trong ca |
| PATCH | `/admin/users/:id/profile` | ADMIN (sửa họ tên, SĐT, cơ sở; không chuyển cơ sở khi đang trong ca) |
| POST | `/admin/users/:id/reset-password` | ADMIN (cấp mật khẩu tạm, đăng xuất mọi thiết bị) |
| GET | `/admin/activity`, `/admin/activity/alerts` | ADMIN (nhật ký hoạt động, cảnh báo bất thường) |
| GET, POST | `/admin/roles` | ADMIN (ma trận quyền, tạo vai trò) |
| PUT, DELETE | `/admin/roles/:id` | ADMIN |
| GET | `/admin/venues` | ADMIN (cả cơ sở đã ngừng; `?includeDeleted=true` kèm cơ sở đã xóa) |
| GET | `/venues/:venueId/staff` | ADMIN, MANAGER của đúng cơ sở |
| GET | `/venues`, `/venues/:venueId`, `/venues/:venueId/courts` | Công khai |
| GET | `/venues/:venueId/availability?date=YYYY-MM-DD` | Công khai (ma trận lịch trống) |
| POST, PATCH | `/venues`, `/venues/:venueId` | ADMIN |
| GET | `/venues/:venueId/delete-check` | ADMIN (danh sách việc còn dang dở trước khi xóa) |
| DELETE | `/venues/:venueId` (body `confirmName`), POST `/venues/:venueId/restore` | ADMIN |
| POST | `/venues/:venueId/courts` | ADMIN, MANAGER của đúng cơ sở |
| GET | `/courts/:courtId`, `/courts/:courtId/price-rules` | Công khai |
| GET | `/courts/:courtId/quote?date=YYYY-MM-DD&start=HH:MM&end=HH:MM` | Công khai (báo giá) |
| PATCH, DELETE | `/courts/:courtId` | ADMIN, MANAGER của đúng cơ sở |
| GET | `/courts/:courtId/impact` | ADMIN, MANAGER của đúng cơ sở (đơn bị ảnh hưởng, sân thay thế, đơn đang chơi `playing`) |
| PATCH | `/courts/:courtId/status` | ADMIN, MANAGER của đúng cơ sở (bảo trì) |
| PUT | `/courts/:courtId/price-rules` | ADMIN, MANAGER của đúng cơ sở (thay cả bảng; thêm, sửa, xóa khung; trả về `keptSlots`) |
| GET | `/venues/:venueId/services` | ADMIN, MANAGER, STAFF của đúng cơ sở |
| POST | `/venues/:venueId/services` | ADMIN, MANAGER của đúng cơ sở |
| PATCH | `/services/:serviceId` | ADMIN, MANAGER của đúng cơ sở |
| PUT, DELETE | `/services/:serviceId/image` | ADMIN, MANAGER của đúng cơ sở (ảnh món JPG, PNG, WebP tối đa 6 MB) |
| POST | `/bookings` | CUSTOMER (online); STAFF, MANAGER đang trong ca (tại quầy, kèm `guestName`, `guestPhone`, `paymentMethod`, `services`) |
| GET | `/bookings/my` | CUSTOMER |
| GET | `/bookings/:code` | Chủ đơn, nhân sự cơ sở của đơn, ADMIN |
| GET | `/bookings/:code/cancel-quote` | Chủ đơn, nhân sự cơ sở (xem trước số tiền hoàn) |
| POST | `/bookings/:code/cancel` | Chủ đơn (tới trước giờ chơi, `acceptPolicy` khi bị giữ phí); MANAGER, ADMIN (lý do, `reasonType` CUSTOMER / VENUE) |
| POST | `/bookings/:code/payment-link` | Chủ đơn, nhân sự cơ sở đang trong ca |
| POST | `/bookings/:code/check-in` | STAFF, MANAGER của đúng cơ sở, đang trong ca |
| GET | `/bookings/refunds`, POST `/bookings/:code/refund` | MANAGER, ADMIN |
| POST | `/bookings/:code/move` | MANAGER, ADMIN của đúng cơ sở (đổi sân, giữ nguyên giá) |
| GET | `/venues/:venueId/bookings?date=` | STAFF, MANAGER, ADMIN của đúng cơ sở |
| POST | `/venues/:venueId/service-orders` | STAFF, MANAGER của đúng cơ sở, đang trong ca (bán lẻ) |
| POST | `/checkin/lookup` | STAFF, MANAGER đang trong ca (quét QR hoặc nhập mã đơn) |
| POST | `/payments/payos/webhook` | PayOS (xác thực bằng chữ ký HMAC) |
| POST | `/payments/mock/:code/pay` | Chỉ chế độ mock |
| GET, POST; PUT, DELETE | `/shifts/templates`, `/shifts/templates/:id` | MANAGER (cơ sở mình), ADMIN (`applyTo` NEW / UPCOMING khi sửa giờ; `removeUpcoming` số lượt gỡ khi xóa) |
| GET | `/shifts/templates/:id/impact?start=&end=` | MANAGER, ADMIN (xem trước lượt bị ảnh hưởng, người trùng ca) |
| GET | `/reports/shift?date=` | STAFF (ca của mình), MANAGER (cơ sở), ADMIN (toàn hệ thống) |
| GET | `/reports/revenue?from=&to=&venueId=` | MANAGER (cơ sở mình), ADMIN |

Cột Quyền ghi theo cấu hình mặc định. Mỗi API thực tế kiểm tra một mã chức năng (xem mục Phân quyền), nên đổi được trên màn Phân quyền.

Tài khoản nội bộ do Admin tạo nhận mật khẩu tạm và phải đổi mật khẩu trước khi dùng các API có `can()`.

Quy tắc nghiệp vụ chính:

- Bảng giá của mỗi sân thay toàn bộ một lần (`PUT`), phải phủ kín giờ mở cửa cho cả `WEEKDAY` và `WEEKEND`, không hở, không chồng lấn; mốc giờ là bội số 30 phút, giá là bội số 1.000 VND. Thứ Bảy, Chủ Nhật và ngày trong bảng `holidays` tính giá cuối tuần.
- Mỗi ô 30 phút là một dòng `booking_slots`; khóa UNIQUE `active_slot_lock` chặn hai đơn cùng giữ một ô, người đến sau nhận `409 SLOT_TAKEN`.
- Giữ chỗ online 10 phút chờ VietQR; tiền về trễ khi ô đã thuộc người khác thì đơn chuyển `CONFLICT_REFUND_PENDING`.
- Mã QR trên vé là mã đơn + chữ ký HMAC; chỉ nhận sân trong khoảng 30 phút trước giờ chơi tới giờ kết thúc.
- Chuyển sân sang `MAINTENANCE`/`INACTIVE` (bắt buộc có lý do) hủy các đơn sắp tới còn lại trên sân. Trước khi khóa, Quản lý xem danh sách đơn bị ảnh hưởng và đổi khách sang sân còn trống cùng khung giờ. Sân đã có lịch đặt không xóa được.
- Mọi thay đổi cơ sở, sân, giá, dịch vụ, hủy đơn, hoàn tiền, check-in được ghi vào `audit_logs`.

## Tài chính

Mô hình ERP thu nhỏ, tiền lưu VND số nguyên, không dùng số thực:

- **Hóa đơn:** tự phát hành khi tiền về (tiền mặt, VietQR, bán lẻ) trong cùng transaction với nghiệp vụ, số liên tục theo năm. Giá niêm yết đã gồm thuế, thuế suất chốt lúc phát hành. Hoàn tiền phát hành hóa đơn điều chỉnh giảm.
- **Sổ cái kế toán kép:** mọi khoản thu, hoàn tiền, lương đều ghi bút toán nợ có; bút toán lệch thì cả nghiệp vụ dừng lại. Báo cáo tài chính đọc từ sổ cái. Trigger MySQL chặn sửa, xóa hóa đơn và sổ cái.
- **Đối soát:** Admin chạy 12 phép so chéo giữa nghiệp vụ, hóa đơn, sổ cái, PayOS và bảng lương ở mục Tài chính.
- **Tiền lương:** hợp đồng theo ngày hiệu lực với 4 hình thức trả lương: tháng, ngày, giờ, ca (Điều 96 BLLĐ 2019). Lương giờ, ngày, ca quy ra giờ phải không thấp hơn lương tối thiểu giờ. Quản lý lập bảng, Admin duyệt rồi xác nhận chi trả; người lập không tự duyệt được. Tính BHXH, BHYT, BHTN, làm thêm 150/200/300%, ban đêm 30%, làm thêm ban đêm thêm 20% (200/210/270/390%) theo tham số pháp lý có ngày hiệu lực. Khấu trừ thuế TNCN (giảm trừ gia cảnh, biểu 5 bậc) mặc định tắt theo phạm vi đồ án, Admin bật lại trong Tham số pháp lý.
- **Tham số pháp lý:** theo gói quy định đã ký, có ngày hiệu lực; chủ doanh nghiệp không phải nhập (xem mục Gói quy định pháp luật).

Hóa đơn hiện là chứng từ nội bộ, chưa phải hóa đơn điện tử có mã của cơ quan thuế; muốn dùng thật cần kết nối nhà cung cấp hóa đơn điện tử. Các tham số thuế là giá trị tham khảo, cần kế toán xác nhận.

Admin thay ảnh hệ thống, chọn điểm lấy nét khi cắt ảnh theo khổ màn hình và sửa thông tin đồ án ở mục Ảnh & nội dung. Tab Thông tin có nhóm Liên hệ trên trang chủ (điện thoại, Zalo, Facebook), hiện cạnh phần câu hỏi thường gặp; kênh để trống thì không hiện, đường dẫn chỉ nhận trang của Zalo và Facebook. Ảnh tải lên nằm ở `backend/uploads/` (không commit).

## Gói quy định pháp luật

Chủ sân mua phần mềm không phải đọc luật rồi tự nhập số. Số liệu chia ba lớp:

| Lớp | Ai làm | Làm gì |
| --- | --- | --- |
| Gói quy định | Nhà cung cấp phần mềm | Phát hành file đã ký (`backend/legal-packs/*.json`): thuế GTGT, bảo hiểm, lương tối thiểu, hệ số làm thêm, ngày lễ, căn cứ pháp lý. Website tự áp dụng khi khởi động và trong tác vụ nền, có hiệu lực đúng ngày |
| Chủ doanh nghiệp | Admin, quản lý | Mục **Quy định pháp luật**: đọc quy định bằng lời thường, xem thay đổi sắp tới và ước tính tốn thêm bao nhiêu, ai cần tăng lương; chọn lịch nghỉ Tết, Quốc khánh trong các phương án luật cho phép. Mục **Tiền lương, Thiết lập**: trả lời 4 câu hỏi, hợp đồng mới điền sẵn |
| Chế độ nâng cao | Kế toán (quyền `legal.manage`) | Chỉnh tay một số với căn cứ và lý do, về số chuẩn, nhận gói gửi riêng (xem trước rồi áp dụng), thêm ngày nghỉ riêng, bật tắt khấu trừ thuế TNCN |

- **Không làm giả được:** gói ký bằng Ed25519; phần mềm chỉ có khóa công khai (`backend/src/config/legalPackKeys.js`). Sửa một số trong gói, ký bằng khóa lạ, hoặc đưa gói cũ hơn gói đang dùng đều bị từ chối. Màn hình tự soát: số chuẩn hay gói bị sửa thẳng trong CSDL thì báo đỏ.
- **Không sửa quá khứ:** gói không đổi được số đã áp dụng; bảng lương đã duyệt và hóa đơn đã phát hành giữ nguyên. Gói sai thì nhà cung cấp phát hành gói mới hơn, sửa được số chưa tới ngày hiệu lực; không có nút quay lui.
- **Chỉnh tay trong khung luật:** mức luật ghi "ít nhất" (lương tối thiểu, hệ số làm thêm, phần doanh nghiệp đóng bảo hiểm, giảm trừ gia cảnh) không đặt thấp hơn được; mức "không quá" (giờ làm, giờ làm thêm, phần trừ của nhân viên) không đặt cao hơn được. Chỉnh tay chỉ từ hôm nay trở đi, tự hết hạn trước ngày luật đổi số, và có trong nhật ký.
- **Chính sách của công ty** (mức lương, phụ cấp, thưởng) nằm ở hợp đồng, không lẫn với quy định.
- Số tiền tác động là ước tính từ hợp đồng, bảng công gần nhất và hóa đơn 30 ngày. Người sử dụng lao động vẫn chịu trách nhiệm trả lương, đóng bảo hiểm, nộp thuế đúng luật.

**Nhà cung cấp phát hành gói mới** (khách hàng không cần làm):

```bash
cd backend
# sửa bản chưa ký (mã gói mới, sequence lớn hơn), rồi ký:
node scripts/sign-legal-pack.js goi-moi.json legal-packs/vn-2027-07.json
```

Khóa riêng ở `backend/.vendor-keys/legal-pack.pem`, không commit; mất khóa thì phải đổi khóa công khai trong mã nguồn. Các số trong gói cần kế toán hoặc luật sư đối chiếu trước khi dùng thật.

Cơ sở dữ liệu tạo trước bản này cần chạy lại `bash scripts/init-db.sh` (thêm bảng `legal_packs`, `legal_overrides`, `legal_choices`, `legal_pack_acks`, `venue_payroll_defaults`).

## Giá ngày lễ

Ngày lễ tính giá cuối tuần. Danh sách ngày lễ lấy từ gói quy định pháp luật nên Tết, 30/4, 2/9 tự có, không nhập hai nơi. Admin thêm ngày sự kiện riêng cho một ngày lễ tính giá thường, hoặc xóa ngày khỏi danh sách ở Quy tắc vận hành, mục Ngày tính giá lễ. Mỗi ngày sửa được: ngày tự thêm đổi tên và ngày, ngày lễ luật định đổi tên hiển thị và cách tính giá (không đổi ngày). Ngày lễ luật định đã xóa không tự quay lại khi gói quy định cập nhật và khôi phục được bất cứ lúc nào; xóa chỉ ảnh hưởng giá sân, lương ngày lễ của nhân viên không đổi. Ngày nghỉ nội bộ của công ty không làm tăng giá sân. Đơn đã đặt giữ nguyên giá.

## Thư gửi khách, quên mật khẩu, triển khai

Khách đăng ký chỉ bằng Gmail (`@gmail.com`, không nhận dấu `+`; `a.b@gmail.com` và `ab@gmail.com` coi là một hộp thư nên không lập được hai tài khoản), rồi nhập mã OTP 6 số gửi qua email mới đăng nhập được. Mã sống 10 phút, sai 5 lần thì hủy, gửi lại sau 60 giây và tối đa 5 mã mỗi giờ; CSDL chỉ lưu mã đã băm. Tài khoản có từ trước khi có tính năng này coi như đã xác thực. Người bị kẻ khác đăng ký trước bằng email của mình lấy lại tài khoản bằng Quên mật khẩu (mở được thư là đã chứng minh có hộp thư).

Vé kèm mã QR, báo hủy, hoàn tiền và đặt lại mật khẩu gửi qua email. Khách quên mật khẩu tự lấy lại bằng đường dẫn dùng một lần trong 10 phút (đặt mật khẩu xong hoặc xin đường dẫn mới thì đường dẫn cũ hết tác dụng); yêu cầu gửi thư bị giới hạn theo email, theo IP và theo tổng số thư mỗi phút của cả hệ thống; nhân sự do Admin cấp lại. Cấu hình SMTP, HTTPS và `NODE_ENV=production`: [docs/trien-khai.md](docs/trien-khai.md).

CSDL thử nghiệm và trình diễn (tên kết thúc bằng `_e2e`, `_demo`, `_test`) không bao giờ gửi thư thật dù `.env` đã có SMTP: thư chỉ ghi vào `backend/outbox` (trừ máy chủ thư nằm ngay trên máy như 127.0.0.1, dùng cho bài thử), vì dữ liệu mẫu có địa chỉ như `customer1@gmail.com` có thể là hộp thư của người khác.

## Tìm kiếm, lọc, phân trang

Danh sách dài có ô tìm kiếm (gõ là lọc, không cần bấm), nút lọc và thanh chuyển trang "Hiển thị 11–20 trên 57":

- Khách: Lịch đặt (mã đơn, sân, cơ sở; sắp chơi, chờ thanh toán, đã chơi, hoàn tiền, đã hủy), Hóa đơn (số hóa đơn, mã đơn; loại), Đánh giá của tôi (nội dung, sân; số sao).
- Nhân sự: Hóa đơn cơ sở (số hóa đơn, mã đơn, khách; loại, cách trả; tổng tiền tính trên cả khoảng ngày), Lịch sử hoàn tiền, Đánh giá của khách, Tài khoản (tên, email, số điện thoại; trạng thái), Đơn trong ngày.

API nhận `?page=&size=&q=` (cỡ trang tối đa 50); không gửi `page` thì trả như trước. Ký tự `%`, `_` trong ô tìm kiếm được tìm đúng nghĩa đen; khách chỉ tìm trong dữ liệu của mình, nhân sự chỉ trong cơ sở mình.

## Song ngữ Anh – Việt cho khách

Khách bấm **VI | EN** trên thanh trên cùng, trang đăng nhập hoặc trang cá nhân. Khách chưa đăng nhập: trình duyệt nhớ lựa chọn; lần đầu vào theo ngôn ngữ trình duyệt. Khách đã đăng nhập: lưu vào tài khoản (`users.locale`), đổi máy vẫn giữ, và vé, báo hủy, hoàn tiền, đặt lại mật khẩu gửi đúng ngôn ngữ. Trang nội bộ luôn tiếng Việt: nhân sự là người Việt, thuật ngữ lương, thuế, hóa đơn theo luật Việt Nam.

- Hóa đơn điện tử giữ tiếng Việt theo quy định; khách chọn tiếng Anh thì có dòng giải thích bằng tiếng Anh.
- Chính sách hủy bản tiếng Anh dựng lại từ mã chính sách và con số máy chủ tính, không dịch máy câu tiếng Việt.
- Tên sân, cơ sở dịch phần chung ("Sân 01 (Trong nhà)" thành "Court 01 (Indoor)"), giữ nguyên tên riêng và địa chỉ.
- Câu cần dịch viết thẳng bằng tiếng Việt trong code: `t('Đặt sân')`. Bản tiếng Anh ở `frontend/src/lib/locales/en.json` (câu giao diện) và `en-server.json` (lỗi máy chủ, ngày lễ, đơn vị tính). Thêm câu mới xong thì chạy `npm run check-i18n --prefix frontend` để biết câu nào chưa dịch.
- CSDL tạo từ bản cũ tự thêm cột `users.locale` khi khởi động backend (không xóa dữ liệu).

## Dữ liệu trình diễn

```bash
bash scripts/init-demo.sh --csv      # tạo CSDL pickleball_booking_demo, nạp dữ liệu, xuất CSV vào backend/datasets
npm run demo --prefix backend        # chạy website trên CSDL này
```

Dữ liệu từ 01/07/2025 tới hôm qua của hai cơ sở: hơn 7.400 đơn, 5.700 lượt bán lẻ, 13.300 hóa đơn kèm sổ kế toán, hủy và hoàn tiền. Có mùa mưa, Tết, ngày lễ, cuối tuần, cơ sở thứ hai mở sau và khách tăng dần; 12 phép đối soát đều khớp. Đây là **dữ liệu mẫu do chương trình sinh ra** (`backend/scripts/demo-data.js`, hạt giống cố định), không phải doanh thu của một cơ sở có thật; website ghi rõ điều này. Không đụng tới CSDL `pickleball_booking` đang dùng. Tài khoản thêm: `manager.td@pickleball.vn`, `staff.td@pickleball.vn`.

## Dự báo doanh thu

Dành cho Admin: dự báo doanh thu từng ngày và tăng trưởng 30 ngày tới bằng Holt-Winters theo mùa vụ tuần. Chọn mô hình bằng sai số trên các ngày cuối, kèm khoảng dự báo 80% và 95%. Doanh thu đọc từ sổ cái nên khớp báo cáo tài chính. Phương pháp, công thức, tài liệu tham khảo và kết quả đối chiếu với statsmodels: [docs/du-bao-doanh-thu.md](docs/du-bao-doanh-thu.md).

## Thành viên

- **Trang cá nhân** (`/tai-khoan`): ảnh đại diện, sửa họ tên và số điện thoại, thống kê số lần đặt, buổi đã chơi, giờ trên sân, tổng chi tiêu, biểu đồ 12 tháng, sân yêu thích, đánh giá của mình.
- **Sân yêu thích:** bấm trái tim cạnh tên sân trên ma trận; ma trận có nút lọc "Yêu thích".
- **Nhắc lịch qua email:** job nền gửi thư trước giờ chơi `REMINDER_HOURS_BEFORE` giờ (mặc định 2, Admin chỉnh ở Quy tắc vận hành, 0 là tắt). Thư kèm mã QR, địa chỉ, nút mở vé và chỉ đường, theo ngôn ngữ khách chọn. Mỗi đơn chỉ nhắc một lần (đánh dấu `reminded_at` cùng transaction với hàng đợi thư); bỏ qua đơn vừa đặt dưới 1 giờ, đơn đã hủy hoặc đã nhận sân lúc thư đi. Khách tắt được ở trang Tài khoản.
- **Thêm vào lịch, chỉ đường:** vé còn hiệu lực có nút Google Calendar, tải tệp `.ics` cho lịch iPhone, Outlook (nhắc trước 1 giờ) và mở Google Maps tới địa chỉ cơ sở. Không cần khóa API.
- **Đặt lại:** đơn đã tới ngày chơi có nút "Đặt lại", mở ma trận tuần kế tiếp cùng thứ, chọn sẵn sân, giờ và số người như lần trước. Khung đã có người đặt hoặc sân ngừng nhận khách thì báo để khách chọn khung khác, không tự giữ chỗ.
- **Đánh giá sau buổi chơi:** chỉ đơn đã nhận sân, đã hết giờ chơi, trong 30 ngày, mỗi đơn một lần. Sao chung bắt buộc; sao cho sân, phục vụ và nhận xét không bắt buộc. Có nút "Bỏ qua" (không nhắc lại) và "Để sau". Nhận xét không được chứa đường link hay số điện thoại. Tên công khai rút gọn (VD "Hàng P.").
- **Trang chủ:** đánh giá 4 và 5 sao có nhận xét tự luân phiên, xen kẽ hai 5 sao rồi một 4 sao, dừng khi rê chuột; bên cạnh có điểm trung bình, số lượt từng mức sao (tính cả đánh giá thấp), lọc riêng 5 sao hoặc 4 sao.
- **Kiểm duyệt:** Quản lý xem, trả lời công khai, tạm ẩn (chờ Admin xem lại) và gỡ lệnh tạm ẩn của mình. Admin ẩn hẳn, hiện lại, khóa hoặc mở quyền đánh giá của một tài khoản. Mọi thao tác ghi nhật ký.
- **Gọi món khi đang chơi:** khách đã nhận sân, còn trong giờ chơi gọi nước, thuê vợt ở trang **Gọi món** (`/goi-mon`). Hệ thống tự tìm buổi đang chơi của tài khoản: thanh trên cùng có nút "Gọi món" và mọi trang có nút nổi "Gọi nước, vợt" kèm số đơn chờ giao, không phải mở vé. Lễ tân đang trong ca thấy đơn ngay ở mục "Đơn gọi món", mang ra sân, thu tiền mặt hoặc chuyển khoản rồi bấm giao, lúc đó mới ghi hóa đơn bán hàng. Tối đa 3 đơn chờ mỗi buổi; khách hủy được khi chưa giao; lễ tân từ chối phải ghi lý do.

## Số người chơi và phụ thu

Giá sân tính theo sân và giờ, đã gồm 4 người (đánh đôi). Mỗi đơn khai số người chơi: thêm tối đa 2 người, mỗi người thêm phụ thu 20.000đ/giờ (VD 6 người chơi 2 giờ phụ thu 80.000đ); quá 6 người không nhận. Phụ thu cộng vào tiền sân, tách dòng trên hóa đơn; lễ tân đối chiếu số người khi check-in. Thuê vợt vẫn tính riêng từng cây, nên một người đặt sân rồi thuê thêm vợt cho nhiều người vào thay nhau không làm mất doanh thu sân, và số người trên sân luôn có giới hạn. Admin chỉnh cả ba con số ở **Tham số vận hành**.

## Quy tắc vận hành

Admin chỉnh trên giao diện (chỉ các khóa cho phép, có giới hạn hợp lệ, ghi nhật ký): đặt trước tối đa, thời lượng mỗi lượt, thời gian giữ chỗ, hạn tự hủy, nhận sân sớm, số người gồm trong giá, số người tối đa, phụ thu, vào ca sớm, ngưỡng đi trễ.

## Xung đột khi nhiều người thao tác cùng lúc

| Tình huống | Cách chặn |
| --- | --- |
| Nhiều khách (và lễ tân tại quầy) cùng bấm một ô | Khóa duy nhất `active_slot_lock` trên từng ô 30 phút của từng sân: CSDL chỉ nhận đúng một đơn, người sau nhận "Khung giờ vừa có người giữ chỗ" và ma trận tự tải lại |
| Hai người cùng xếp người vào một ca đã đủ người | Mỗi mẫu ca có số người cần (`staff_needed`). Xếp ca khóa dòng mẫu ca (`SELECT … FOR UPDATE`) rồi mới đếm, người sau phải chờ và nhận `SHIFT_FULL` |
| Hai nhân viên cùng bấm vào ca trực chỉ cần một người | Chỉ người đã được xếp mới vào ca được (`NO_ASSIGNED_SHIFT`); mỗi người một lượt mở nhờ khóa duy nhất `open_user_id` |
| Admin sửa giờ, ngừng dùng hay xóa mẫu ca đúng lúc có người xếp ca hoặc vào ca | Mọi bên khóa theo cùng thứ tự mẫu ca, nhân sự, ca đã xếp rồi đọc lại số liệu. Lượt xếp chờ xong dùng giờ mới; lượt đã vào ca giữ nguyên giờ |
| Hai người cùng xếp một nhân viên vào hai ca chồng giờ | Khóa dòng nhân sự, kiểm tra trùng bằng đọc có khóa nên thấy cả lượt vừa ghi; người sau nhận `SHIFT_OVERLAP` |
| Hai lễ tân cùng bấm giao một đơn gọi món | Khóa dòng đơn gọi món; người sau thấy đơn đã xử lý, tiền chỉ ghi một lần |
| Khách đặt sân đúng lúc Admin đổi giờ, tạm ngừng hay xóa cơ sở | Đặt sân đọc lại giờ mở cửa và trạng thái cơ sở, sân dưới khóa chia sẻ (`FOR SHARE`); Admin khóa dòng cơ sở (`FOR UPDATE`) trước khi đếm đơn. Một bên phải chờ bên kia xong, nên không đơn nào lọt ra ngoài giờ mới hay vào cơ sở đã ngừng |
| Khách bấm gửi đơn gọi món dồn dập | Khóa đơn đặt sân ngay câu lệnh đầu tiên của transaction rồi mới đếm đơn chờ, nên không lọt quá 3 đơn |

## Chính sách hủy và hoàn tiền

Hủy càng sớm hoàn càng nhiều: người hủy sớm không mất tiền, cơ sở kịp bán lại giờ sân cho người khác; hủy sát giờ thì cơ sở giữ một phần làm phí hủy vì giờ đó khó bán lại.

| Trường hợp | Hoàn lại | Lý do |
| --- | --- | --- |
| Đổi ý trong 30 phút sau khi thanh toán, còn ít nhất 2 giờ tới giờ chơi (tối đa 2 lần / 30 ngày) | 100% | Bấm nhầm, chọn sai giờ. Giới hạn số lần để không lạm dụng giữ sân |
| Hủy trước giờ chơi từ 24 giờ trở lên | 100% | Cơ sở kịp bán lại giờ sân |
| Hủy trước giờ chơi từ 6 đến dưới 24 giờ | 50% tiền sân | Phần giữ lại bù cho giờ sân khó bán lại |
| Hủy dưới 6 giờ trước giờ chơi | 0% tiền sân, vẫn cho hủy | Trả sân cho người khác đặt thay vì để trống |
| Đã tới giờ chơi, đã nhận sân, không đến | Không hủy, không hoàn | |
| Cơ sở hủy (bảo trì, sự cố, mất điện) | 100%, ưu tiên đổi sân | Lỗi không phải của khách |

- Tiền dịch vụ trả kèm (nước, vợt chưa dùng) luôn hoàn đủ. Tiền hoàn làm tròn xuống tới nghìn đồng.
- Khách đọc bảng chính sách ở trang thanh toán (trước khi trả tiền) và trên vé. Lịch đặt hiện "Hủy bây giờ: hoàn ..." cho từng đơn; hộp hủy ghi rõ đã trả, được hoàn, phí hủy. Bị giữ phí thì phải bấm "Đồng ý, hủy đơn" (API trả `409 CANCEL_FEE_CONFIRM` nếu chưa xác nhận).
- Nhân sự hủy đơn đã thanh toán phải chọn nguyên nhân: **khách yêu cầu** (áp dụng chính sách như khách tự hủy) hoặc **lỗi từ cơ sở** (hoàn 100%), kèm lý do. Một người hủy hoàn đủ vì "lỗi cơ sở" từ 3 lần trở lên là cảnh báo cho Admin (chống lách phí hủy cho người quen).
- Kế toán: quản lý xác nhận đã chuyển tiền thì hệ thống lập hóa đơn điều chỉnh giảm **đúng số tiền hoàn**; phí hủy giữ lại vẫn là doanh thu (nằm trong hóa đơn bán ban đầu, tính vào báo cáo doanh thu tiền sân của ngày chơi). Hủy không hoàn tiền thì không lập hóa đơn điều chỉnh.
- **Cách nhận tiền hoàn:** khách chọn ngay khi hủy (hoặc sau ở Lịch đặt của tôi): **chuyển khoản** kèm ảnh mã QR nhận tiền, hoặc **tiền mặt** tại cơ sở. Website đọc số tài khoản trong ảnh để khách kiểm tra. Ảnh nằm ở `backend/private-uploads/` (không công khai, không commit), chỉ chủ đơn, quản lý của cơ sở và Admin xem được.
- **Quản lý xử lý** ở mục Hoàn tiền: thấy số tiền, lý do, lời nhắn, ảnh mã QR và một mã QR có sẵn số tiền, nội dung để quét là chuyển. Ảnh không dùng được thì nhờ khách gửi lại. Xác nhận phải ghi mã giao dịch hoặc ghi chú, không sửa lại được.
- **Lịch sử** đã hoàn (số tiền, cách trả, người xử lý, ghi chú) xem được theo khoảng ngày; Admin xem mọi cơ sở, kèm nhật ký hoạt động. Trả tiền mặt thì sổ quỹ giảm đúng số và tiền phải có khi kết ca được trừ.
- Admin chỉnh mọi mốc ở **Quy tắc vận hành**, nhóm "Hủy và hoàn tiền" (mốc hoàn một phần phải nhỏ hơn mốc hoàn đủ). Đơn đã hủy lưu lại quy tắc đã áp dụng (`cancel_policy`), số tiền hoàn và phí hủy để tra cứu.

## Chống dữ liệu giả và gian lận tại quầy

| Rủi ro | Biện pháp |
| --- | --- |
| Lễ tân nhập số điện thoại bịa để tạo đơn ảo, giữ sân | Chặn số không đúng đầu số di động Việt Nam, 8 chữ số giống nhau liền nhau, dãy 0123456789 / 0987654321 (`SUSPICIOUS_PHONE`) |
| Nhân sự tạo đơn tại quầy, hóa đơn bán hàng dồn dập (nhập khống doanh số, thử hệ thống) | Mỗi người tối đa 20 đơn tại quầy và 40 hóa đơn bán lẻ trong 15 phút; vượt thì chặn (`POS_RATE_LIMIT`), ghi nhật ký và hiện cảnh báo mức cao "Tạo đơn, hóa đơn dồn dập" |
| Khách giữ nhiều chỗ chưa thanh toán làm người khác không đặt được | Mỗi tài khoản giữ tối đa 3 chỗ chưa thanh toán (`TOO_MANY_HOLDS`) |
| Một khách (một tài khoản hoặc một số điện thoại) giữ nhiều sân cùng giờ | Tối đa 2 sân trong cùng khung giờ (`PARALLEL_LIMIT`) |
| Ghi đơn tiền mặt ảo, hoặc thu tiền mà không ghi đơn | **Kết ca đếm mù:** khi ra ca nhân viên nhập số tiền mặt đang giữ mà không thấy số hệ thống ghi. Hệ thống so với tiền mặt đã ghi nhận trong lượt (đơn tại quầy tiền mặt + hóa đơn bán lẻ tiền mặt). Lệch quá 20.000đ là cảnh báo mức cao "Thiếu / thừa tiền mặt khi kết ca"; có thu tiền mặt mà không đếm (kể cả quên ra ca) là cảnh báo "Ra ca không đếm tiền". Quản lý thấy cột "Tiền mặt kết ca" trong bảng chấm công |

Đơn tại quầy cho khách có tài khoản (cùng số điện thoại) được gắn vào tài khoản đó; món khách gọi từ điện thoại ghi hóa đơn đúng tên, số điện thoại khách và hiện trong "Hóa đơn của tôi". Admin chỉnh các ngưỡng trên ở **Tham số vận hành** (nhóm "Chống gian lận"). Các lớp sẵn có vẫn giữ: chỉ thao tác khi đang trong ca, nhật ký không sửa xóa được, cảnh báo đặt cho số điện thoại của nhân sự, hủy đơn đã thu tiền mặt.

## Ca làm và chấm công

- **Xếp ca:** mẫu ca theo cơ sở (sáng, chiều, đêm trực) kèm số người cần, lịch tuần cho từng nhân sự, chặn xếp trùng giờ và chặn xếp dư người kể cả khi hai người xếp cùng lúc. Ca đã xếp lưu riêng tên và giờ nên sửa, xóa mẫu ca không đổi lịch sử.
- **Cấu hình ca** (tab trong Ca làm & chấm công; Admin mọi cơ sở, Quản lý cơ sở mình): thêm, sửa, ngừng dùng, xóa mẫu ca. Mỗi ca dài 1 đến 12 giờ, có thể qua nửa đêm. Trước khi lưu thấy ngay bao nhiêu lượt sẽ dời, ai bị trùng ca. Hai người cùng sửa thì người sau được báo tải lại, không ghi đè. CSDL cũ tự nâng cấp khi khởi động backend.
- **Chấm công:** nhân viên chỉ vào ca được khi đã được xếp ca hôm đó tại cơ sở của mình, từ 15 phút trước giờ bắt đầu ca (`CLOCK_IN_EARLY_MINUTES`) tới giờ hết ca. Chưa được xếp ca thì không vào được, tránh người khác vào làm thay. Giờ công tính từ giờ bắt đầu ca dù vào sớm; vào trễ quá 5 phút (`LATE_GRACE_MINUTES`) bị đánh dấu đi muộn. Mỗi người chỉ có một lượt đang mở; CSDL chặn bằng ràng buộc duy nhất nên bấm nhiều lần cùng lúc vẫn chỉ ghi một lượt.
- **Tự kết thúc ca:** ra ca muộn chỉ tính tới giờ hết ca. Quên ra ca thì tác vụ nền (mỗi phút) tự kết thúc lượt đúng giờ hết ca và đánh dấu "Quên ra ca", nên lương không bị tính dư.
- **Chỉ thao tác khi đang trong ca:** đặt sân tại quầy, bán dịch vụ, check-in, tạo link thu tiền chỉ làm được khi đang trong ca được phân công (quyền có cờ `requires_shift`). Ngoài ca, giao diện hiện thẻ "Bạn chưa vào ca" kèm giờ ca tới; hết giờ ca thì tự khóa lại.
- **Đang trong ca:** quản lý xem ai đang làm, từ mấy giờ.
- **Sửa chấm công:** quản lý ghi bù, sửa giờ, bắt buộc ghi lý do, có nhật ký. Không tự sửa chấm công của mình, không sửa tháng đã duyệt lương.
- **Bảng công:** tổng hợp từng ngày theo luật: tối đa 8 giờ thường một ngày, phần vượt là làm thêm; ngày nghỉ hằng tuần và ngày lễ là làm thêm; ban đêm 22h-6h; lễ trùng ngày nghỉ hằng tuần thì nghỉ bù ngày kế tiếp. Nút "Tính lại từ chấm công" trên bảng lương đổ thẳng số giờ vào phiếu lương.
- **Ngày lễ:** Admin nhập theo từng năm (đã có 12 ngày của 2026, gồm 24/11 Ngày Văn hóa Việt Nam).
- **Giới hạn làm thêm:** bảng lương cảnh báo khi một ngày làm thêm quá 50% giờ làm bình thường, quá 40 giờ một tháng hoặc 200 giờ một năm (Điều 107 BLLĐ 2019). Chỉ cảnh báo, tiền làm thêm vẫn trả đủ.

## Chiếu sáng thông minh

Fuzzy Logic (Mamdani, giải mờ trọng tâm) chỉnh độ sáng đèn từng sân theo ánh sáng môi trường, mức hoạt động trên sân và lịch đặt sân. Đèn chỉ sáng khi có đơn đã thanh toán, có người trên sân mà không có đơn thì báo lễ tân. Có thể nối đèn Yeelight qua mạng LAN. Thiết kế, bảng luật và ví dụ tính tay: [docs/fuzzy-lighting.md](docs/fuzzy-lighting.md). Nối bóng đèn thật: [docs/ket-noi-den-yeelight.md](docs/ket-noi-den-yeelight.md).

Giả lập thiết bị IoT gửi số đo cảm biến (đặt `IOT_DEVICE_KEY` trong `.env` trước):

```bash
cd backend
IOT_DEVICE_KEY=<khóa trong .env> node scripts/iot-simulator.js http://localhost:3000/api 1,2,3
```

## Phân quyền

`users.role` là cấp phạm vi dữ liệu (toàn chuỗi, theo cơ sở, của mình). Quyền dùng chức năng nằm ở `permissions` và `role_permissions`, route kiểm tra bằng `can('booking.refund')`. Đổi quyền có hiệu lực ngay vì mỗi request đọc lại từ CSDL.

Admin tạo vai trò mới và tích quyền trên màn Phân quyền. Các chốt chặn nằm ở backend:

- Vai trò tự tạo chỉ có phạm vi theo cơ sở, không có cấp toàn chuỗi.
- Quyền quản trị (`admin_only`) không gán được cho vai trò khác ngoài Admin.
- Quyền tại quầy (`frontline`: đặt sân tại quầy, bán dịch vụ, check-in, chấm công) Admin không dùng được, vì đơn tạo ra là doanh thu thật của cơ sở, nhưng Admin vẫn cấp được cho vai trò nhân sự.
- Chỉ cấp hoặc gỡ được quyền mình đang có.
- Không tự sửa vai trò của mình, không tự đổi vai trò của mình.
- Vai trò Admin không sửa được; vai trò hệ thống và vai trò đang dùng không xóa được.
- Hệ thống luôn còn ít nhất một Admin hoạt động.
- Mọi thay đổi ghi `audit_logs`. Bảng này chỉ thêm được, trigger trong CSDL chặn sửa và xóa.

## Nhật ký hoạt động

Admin xem ở mục **Nhật ký hoạt động**: ai làm gì, lúc nào, ở cơ sở nào, trên đơn nào, kèm giá trị trước và sau. Lọc theo nhân sự, cơ sở, nhóm thao tác, khoảng ngày, tìm theo mã đơn. Gồm đăng nhập (cả đăng nhập sai), vào/ra ca, đặt tại quầy, check-in, thu tiền, hủy, hoàn tiền, đổi sân, bán hàng, sửa chấm công, đổi giá, đổi quyền, sửa nhân sự.

Tab **Cảnh báo bất thường** tự dò các dấu hiệu lách luật:

| Mức | Dấu hiệu |
| --- | --- |
| Cao | Đặt tại quầy cho số điện thoại của chính nhân sự (cho người nhà vào sân) |
| Cao | Đơn tại quầy đã thu tiền mặt rồi bị hủy hoặc hoàn tiền |
| Trung bình | Một khách vãng lai được cùng một nhân sự đặt nhiều lần |
| Trung bình | Quên ra ca, hệ thống tự kết thúc |
| Trung bình | Chấm công bị sửa tay |
| Thấp | Vào ca muộn |
| Thấp | Đăng nhập sai nhiều lần |

## Bảo mật

- Phiên đăng nhập nằm trong cookie `httpOnly`, `SameSite=Lax`: token truy cập 15 phút, refresh token 7 ngày, xoay vòng mỗi lần dùng. CSDL chỉ lưu giá trị băm SHA-256. Refresh token cũ bị dùng lại sẽ thu hồi cả chuỗi phiên.
- Đổi, đặt lại mật khẩu, khóa tài khoản: đăng xuất mọi thiết bị **ngay**, kể cả token truy cập còn hạn và kênh cập nhật trực tiếp đang mở.
- Kênh trực tiếp (Socket.io) mở bằng vé 60 giây xin qua API, không dùng cookie. Tin của đơn chỉ tới chủ đơn và nhân sự của cơ sở; tin đèn, đơn gọi món chỉ tới nhân sự có quyền. Tin sai định dạng bị bỏ qua, dội tin hoặc tin quá lớn bị ngắt.
- Đăng nhập, quên mật khẩu: so email đúng từng ký tự (MySQL coi chữ có dấu và không dấu là một), thời gian trả lời như nhau dù email có tài khoản hay không. Email chỉ nhận ký tự ASCII, một địa chỉ.
- Thông tin nhận tiền hoàn của khách: ảnh nằm ngoài thư mục công khai, che số tài khoản sau khi hoàn, xóa sau 90 ngày. Trả khác cách khách chọn phải ghi lý do; trường hợp đó và trường hợp người hủy đơn tự trả tiền mặt là cảnh báo mức cao cho Admin.
- Tài khoản không phải Admin mà chưa gắn cơ sở thì không xem được dữ liệu nào, không bị hiểu là xem toàn chuỗi.
- Production không khởi động khi: thanh toán giả lập, khóa đăng nhập yếu, nhân sự còn mật khẩu mẫu, thiếu khóa chứng chỉ. Chưa có SMTP thì không cấp đường dẫn đặt lại mật khẩu (không ghi ra đĩa).
- `helmet` đặt header bảo mật. CORS chỉ mở cho `CORS_ORIGINS`. Request ghi dữ liệu kèm cookie từ nguồn lạ bị chặn.
- Giới hạn tần suất: 600 request/phút theo IP; 10 lần đăng nhập sai/15 phút theo IP + tài khoản; 60 lần đăng ký, làm mới phiên, đổi mật khẩu/15 phút. Bộ đếm nằm trong RAM, chạy nhiều tiến trình thì cần Redis.
- Webhook PayOS không dùng cookie, xác thực bằng chữ ký HMAC.

Khi triển khai thật: chạy sau HTTPS, đặt `NODE_ENV=production` (bật cookie `Secure`, ẩn token khỏi JSON), `TRUST_PROXY=1` nếu đứng sau Nginx, đổi toàn bộ khóa bí mật. Ngoài production, API vẫn trả `token` trong JSON và nhận header `Authorization: Bearer` để Postman và script kiểm thử chạy được.

## Kiểm thử

Trong `backend/postman/` có bốn collection: `pickleball-auth-rbac` (tuần 4), `pickleball-venues-pricing` (tuần 5), `pickleball-booking-pos` (tuần 6–9), `pickleball-operations-member` (kiểm soát thao tác, ca trực, số người chơi, tham số vận hành, trang cá nhân, đánh giá, gọi món, xóa khung giá, nhật ký, chống dữ liệu giả, kết ca đếm tiền). Bộ thứ tư tự cho lễ tân vào ca; các kịch bản bấm đồng thời và kịch bản cần dời giờ trong CSDL nằm ở `scripts/operations-test.js` và `scripts/member-test.js`. Import vào Postman và chọn Run collection, hoặc chạy bằng Newman khi server đang chạy:

```bash
npx newman run backend/postman/pickleball-booking-pos.postman_collection.json
```

Kịch bản tranh chấp (nhiều khách cùng đặt một ô), thanh toán – check-in, và bảo mật – phân quyền – đổi sân:

```bash
cd backend
node scripts/race-test.js http://localhost:3000/api 20
DB_NAME=pickleball_booking PAYOS_CHECKSUM_KEY=<giống server> node scripts/payment-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/security-test.js http://localhost:3000/api
DB_NAME=pickleball_booking PAYOS_CHECKSUM_KEY=<giống server> node scripts/finance-test.js http://localhost:3000/api
DB_NAME=pickleball_booking IOT_DEVICE_KEY=<khóa> node scripts/lighting-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/shift-test.js http://localhost:3000/api
DB_NAME=pickleball_booking_e2e node scripts/shift-template-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/forecast-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/operations-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/member-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/integrity-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/refund-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/legal-pack-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/customer-care-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/attack-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/paging-test.js http://localhost:3000/api
DB_NAME=pickleball_booking_e2e node scripts/venue-manage-test.js http://localhost:3000/api
DB_NAME=pickleball_booking_e2e node scripts/user-delete-test.js http://localhost:3000/api
DB_NAME=pickleball_booking_e2e node scripts/reminder-test.js http://localhost:3000/api
DB_NAME=pickleball_booking node scripts/production-test.js
```

Các bài thử trên đăng ký nhiều khách thử bằng email như `@test.vn`: chạy server với `SKIP_EMAIL_VERIFY=true` để đăng ký không cần mã OTP, nhận mọi đuôi email (production từ chối khởi động nếu bật cờ này). Riêng luồng Gmail và mã OTP thử bằng server **không** bật cờ, thư ghi ra `backend/outbox`:

```bash
DB_NAME=pickleball_booking_e2e node scripts/email-verify-test.js http://localhost:3000/api
```

Nên chạy kiểm thử trên một CSDL thử tên kết thúc bằng `_e2e` (ví dụ `pickleball_booking_e2e`): CSDL đó không bao giờ gửi thư thật ra ngoài dù `.env` có SMTP.

Collection `pickleball-booking-pos` đặt sân tại quầy và check-in nên cần lễ tân, quản lý Quận 7 đang trong ca. Chạy `node scripts/setup-duty.js http://localhost:3000/api` trước khi chạy collection này.

Các collection và script tạo thêm dữ liệu thử mỗi lần chạy (`payment-test.js` còn sửa trực tiếp hạn giữ chỗ), nên chạy trên CSDL vừa khởi tạo lại. `payment-test.js` và `finance-test.js` tự ký webhook PayOS nên server cần chạy với cùng `PAYOS_CHECKSUM_KEY` (ví dụ `PAYOS_CHECKSUM_KEY=khoa-thu npm run dev`); khi không đặt, server tự sinh khóa ngẫu nhiên và từ chối mọi webhook từ bên ngoài.
