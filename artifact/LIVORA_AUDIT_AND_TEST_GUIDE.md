# LIVORA – Hướng dẫn chạy local & checklist test web

Cập nhật: 06/12/2026 · Nhánh: `fix/refund-and-dashboard`

## 1. Tính năng theo vai trò

**Khách (guest – chưa đăng nhập)**
- Xem trang chủ, danh mục phòng (`/rooms`), danh sách & chi tiết sản phẩm, tìm kiếm (`/search`).
- Xem cảm hứng (`/inspiration`), thiết kế không gian (`/design`).
- Thêm giỏ hàng (`/cart`), đặt hàng & thanh toán COD / chuyển khoản (`/payment`).
- Tra cứu đơn theo mã đơn (`/order-tracking`), hủy đơn bằng OTP.
- Tải file chính sách mua hàng ở footer.

**Khách hàng (user – đã đăng nhập)**
- Đăng ký / đăng nhập / quên mật khẩu (`/login`).
- Hồ sơ (`/profile`): sửa thông tin, sổ địa chỉ, xem đơn hàng của mình.
- Hủy đơn chưa giao (không cần OTP nếu SĐT tài khoản = SĐT đơn).
- Gửi yêu cầu hoàn tiền cho đơn đã giao.
- Viết đánh giá sản phẩm đã mua.

**Quản trị (admin – nhân viên)** (menu hiển thị theo vai trò: SUPER_ADMIN, KE_TOAN, NV_VAN_HANH, NV_NOI_DUNG, CSKH)
- Dashboard: Doanh thu, Sản phẩm & tồn kho, Không gian, Chân dung khách hàng.
- Quản lý trang chủ, khách hàng, loại sản phẩm, sản phẩm, phòng, cảm hứng, không gian.
- Liên hệ & đánh giá.
- Đơn hàng: duyệt trạng thái, xuất kho, hủy, “Hủy & Hoàn tiền”, nhập kho hàng hoàn.
- Hoàn tiền: xem / duyệt / từ chối, file chính sách mua hàng.
- Thiết lập: voucher, phí vận chuyển, phân quyền, cấu hình động; hồ sơ cá nhân.

## 2. Chạy local từng bước

> KHÔNG dùng database Atlas/production để test. Dùng MongoDB local (docker) như dưới.

Yêu cầu: Node 20+, Docker.

1. MongoDB local (replica set – cần cho transaction khi checkout/hủy đơn):
   ```bash
   docker run -d --name livora-mongo-local -p 127.0.0.1:27027:27017 mongo:7-jammy --replSet rs0
   docker exec livora-mongo-local mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
   ```
2. Backend (`livora_backend`):
   ```bash
   cd livora_backend
   cp .env.example .env
   ```
   Sửa `.env`:
   - `PORT=5000`
   - `MONGODB_URI=mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true`
   - `MONGODB_DB_NAME=LIVORA_LOCAL`
   - `JWT_SECRET=` một chuỗi ngẫu nhiên dài (vd. `openssl rand -hex 24`)
   ```bash
   npm install
   npm start          # http://localhost:5000/api/health → "mongodb.status": "connected"
   ```
   Lần chạy đầu backend tự seed 50 sản phẩm, 10 không gian, 5 vai trò và 5 tài khoản nhân viên.
3. Trỏ frontend về backend local (CHỈ sửa trên máy, KHÔNG commit): trong
   `livora_user/src/environments/environment.ts` và `livora_admin/src/environments/environment.ts`
   đổi `apiBaseUrl` thành `http://localhost:5000/api`. (Mặc định đang trỏ backend Render thật.)
4. Web user: `cd livora_user && npm install && npm start` → http://localhost:4300
5. Web admin: `cd livora_admin && npm install && npm start` → http://localhost:4200

**Tài khoản test**
- Admin: `admin@livora.vn` (SUPER_ADMIN), `ketoan@livora.vn` (KE_TOAN), `vanhanh@livora.vn`, `noidung@livora.vn`, `cskh@livora.vn`.
  Mật khẩu mặc định nằm trong `livora_backend/src/config/seedRolesAndEmployees.js` (chỉ dùng cho DB local).
- Khách hàng: tự đăng ký ở http://localhost:4300/login (email bất kỳ dạng `qa1@example.test`, SĐT 10 số bắt đầu bằng 0).
  Tạo 2 tài khoản (A và B) để test quyền sở hữu đơn.

## 3. Checklist test (ưu tiên luồng chính)

Đánh dấu ✅/❌ từng dòng. “→” là kết quả đúng.

### 3.1 Đăng ký / đăng nhập
- [ ] User: `/login` → tab Đăng ký, nhập họ tên, email, SĐT, mật khẩu ≥ 6 ký tự → đăng nhập thành công, header hiện tên.
- [ ] Đăng ký lại cùng email → báo lỗi trùng email, không tạo tài khoản.
- [ ] Đăng nhập sai mật khẩu → báo lỗi, không vào được.
- [ ] Đăng xuất → về trạng thái khách; vào `/profile` → bị chuyển sang `/login`.
- [ ] Admin: http://localhost:4200/login bằng `admin@livora.vn` → vào dashboard; sai mật khẩu → báo lỗi.
- [ ] Đăng nhập admin bằng `cskh@livora.vn` → menu chỉ hiện mục được phân quyền.

### 3.2 Sản phẩm
- [ ] `/rooms` → chọn 1 phòng → danh sách sản phẩm có ảnh, giá, tồn kho.
- [ ] Mở chi tiết sản phẩm → đúng tên/giá/màu; ô tìm kiếm trả về đúng sản phẩm.
- [ ] Admin → Sản phẩm → thêm sản phẩm mới (tên, giá, tồn) → xuất hiện ở web user sau khi tải lại.
- [ ] Admin sửa giá → web user hiển thị giá mới; ẩn sản phẩm → web user không còn thấy.

### 3.3 Giỏ hàng
- [ ] Thêm 2 sản phẩm khác nhau vào giỏ → số lượng ở header tăng đúng.
- [ ] Tăng/giảm số lượng, xóa 1 sản phẩm → tổng tiền tính lại đúng.
- [ ] Nhập số lượng lớn hơn tồn kho → bị chặn / báo lỗi.

### 3.4 Đặt hàng & thanh toán
- [ ] Từ giỏ → Thanh toán, chọn COD, điền người nhận (có thể khác SĐT tài khoản) → đặt thành công, có mã đơn `ORD-…`.
- [ ] Đơn mới xuất hiện ở `/profile` (tab đơn hàng) với trạng thái “Chờ xác nhận”.
- [ ] Chọn chuyển khoản → đơn tạo với thanh toán “Đã thanh toán”. Không chuyển tiền thật.
- [ ] Admin → Đơn hàng: duyệt lần lượt Xác nhận → Xuất hàng → Đang giao → Đã giao. Đơn “Đã giao” → thanh toán “Đã thanh toán”.
- [ ] `/order-tracking` nhập mã đơn → thấy đúng trạng thái.
- [ ] User hủy đơn “Chờ xác nhận” → đơn chuyển “Đã hủy”, tồn kho được cộng lại.

### 3.5 Hoàn tiền (bug đã sửa – test kỹ)
- [ ] User A, đơn **đã giao** với SĐT người nhận KHÁC SĐT tài khoản → `/profile` → “Hủy đơn / Yêu cầu hoàn tiền” → nhập lý do, ngân hàng, số TK → Gửi → báo thành công; nút đổi thành “Đang chờ duyệt hoàn tiền”.
- [ ] Gửi lại lần 2 cho cùng đơn → không còn nút (hoặc báo “đang có yêu cầu chờ xử lý”).
- [ ] Đơn **chưa giao** (Chờ xác nhận) → không có nút hoàn tiền; gọi API trực tiếp → 400 “không đủ điều kiện”.
- [ ] User B cố hoàn tiền đơn của A (gọi `POST /api/refunds` với token B) → 403 “Đơn hàng này không thuộc tài khoản của bạn”.
- [ ] Admin → Đơn hàng → đơn đã giao → “Hủy & Hoàn tiền” → nhập lý do, số tiền ≤ tổng đơn → báo thành công.
- [ ] Admin nhập số tiền > tổng đơn → báo “Số tiền hoàn vượt quá giá trị đơn hàng”.
- [ ] Admin hủy 1 đơn chuyển khoản (đã thanh toán, chưa giao) → tự sinh yêu cầu hoàn tiền.
- [ ] Admin → Đơn hàng → **Hoàn tiền**: thấy đủ các yêu cầu ở trên (của user và của admin), trạng thái “Chờ duyệt”.
- [ ] Tìm theo mã `REF-ORD-…` hoặc `ORD-…` → ra đúng hồ sơ.
- [ ] Duyệt 1 hồ sơ → “Đã hoàn tất”, đơn chuyển “Đã hoàn tiền”; duyệt lại → báo đã xử lý.
- [ ] Từ chối không nhập lý do → bị chặn; có lý do → “Từ chối”; user thấy nút hoàn tiền xuất hiện lại.

### 3.6 Dashboard (bug đã sửa – số liệu phải thật)
Đối chiếu số trên dashboard với dữ liệu vừa tạo ở mục 3.4–3.5.
- [ ] **Doanh thu**: “Tổng doanh thu” = tổng tiền các đơn Đã giao (trừ đơn đã hoàn tiền) trong kỳ; bấm Hôm nay / 7 ngày / Tháng này / Năm nay → số và biểu đồ đổi theo; % so với kỳ trước hiện “Chưa có kỳ trước” khi kỳ trước = 0.
- [ ] Bảng giao dịch liệt kê đúng các đơn đã giao.
- [ ] **Sản phẩm**: bán chạy chỉ gồm sản phẩm có trong đơn đã giao; “Sắp hết hàng” khớp sản phẩm tồn ≤ 5; vòng quay tồn kho = đã bán / đang tồn.
- [ ] **Không gian**: tổng không gian = số không gian đang hoạt động ở Quản lý không gian; “Đơn có sản phẩm” chỉ tăng khi đơn đã giao chứa sản phẩm gắn trong không gian.
- [ ] **Khách hàng**: tổng khách = số tài khoản ở Quản lý khách hàng; tỷ lệ hoàn tiền = yêu cầu hoàn (không tính bị từ chối) / đơn không hủy; địa lý theo tỉnh của đơn.
- [ ] DB trống (chưa có đơn): các dashboard hiện 0 và thông báo “Chưa có …”, không hiện lỗi.
- [ ] Mở `http://localhost:5000/api/dashboard/revenue` không đăng nhập → 401.

### 3.7 Khác (test nhanh)
- [ ] Voucher: tạo voucher, áp dụng ở thanh toán → giảm đúng; voucher hết hạn → bị từ chối.
- [ ] Phí vận chuyển theo tỉnh hiển thị đúng ở thanh toán.
- [ ] Liên hệ từ web user → xuất hiện ở Admin → Liên hệ.
- [ ] Đánh giá sản phẩm đã mua → admin thấy ở Đánh giá.
- [ ] Phân quyền: bỏ quyền 1 module của vai trò → đăng nhập vai trò đó không còn thấy menu.

## 4. Bug khác phát hiện khi audit (chưa sửa)

| # | Mức độ | Bug | Cách tái hiện |
|---|---|---|---|
| 1 | Cao | `GET /api/orders` công khai khi có `?phone=` hoặc `?userId=`: tham số `phone` không được dùng để lọc → trả về TOÀN BỘ đơn (tên, SĐT, địa chỉ khách). | Không đăng nhập, mở `/api/orders?phone=1&pageSize=100` → thấy đơn của mọi khách. File `livora_backend/src/routes/orderRoutes.js` (route `GET /`), `orderController.getOrders`. Cần bắt token khách & lọc theo `customerId`. |
| 2 | Cao | Backend tự seed 5 tài khoản nhân viên với cùng một mật khẩu mặc định yếu mỗi lần khởi động (cả trên server thật). | Xem `server.js` → `seedRolesAndEmployees()`; đăng nhập admin bằng mật khẩu trong file seed. Nên chỉ seed khi `NODE_ENV=development` và đổi mật khẩu trên production. |
| 3 | Trung bình | Admin hủy đơn / đổi trạng thái kiểu “local-first”: gọi API không chờ kết quả (`fetch(...).catch(() => {})`), UI báo thành công dù backend từ chối. | `livora_admin/.../order.service.ts` (hàm cancel/status). Tắt backend rồi hủy đơn → vẫn báo thành công. |
| 4 | Trung bình | Duyệt/từ chối hoàn tiền gửi thông báo tiêu đề “Yêu cầu hoàn tiền mới”. | Duyệt 1 hồ sơ → chuông thông báo admin hiện sai tiêu đề (`refundController.updateRefundStatus`). |
| 5 | Trung bình | Nút “Xuất báo cáo” ở 4 dashboard chỉ hiện toast/alert, không tải file. | Bấm “Xuất Báo Cáo”. |
| 6 | Thấp | Frontend chỉ có `environment.ts` (production) → `npm start` cũng gọi backend Render thật; còn URL Render viết cứng ở `admin/homepage.ts`, `admin/settings/policy/policy.ts`, `user/payment.ts`, `user/footer.ts`. | Chạy local → Network tab gọi `onrender.com`. Nên thêm `environment.development.ts` + `fileReplacements`. |
| 7 | Thấp | Test có sẵn đang đỏ trên `main`: admin 146/206 fail, user 2/19 fail, backend 1/6 fail (không do nhánh này). | `npm test` trong từng app. |
| 8 | Thấp | OTP hủy đơn chỉ in ra console server (không gửi SMS/email). | Hủy đơn khi chưa đăng nhập. |
