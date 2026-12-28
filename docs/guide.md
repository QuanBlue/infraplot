# Hướng dẫn sử dụng

## Bắt đầu

Nên nhập theo thứ tự này, vì mỗi bước dùng dữ liệu của bước trước:

1. **Danh mục**: người phụ trách (owner, BO), nguồn server, chức năng, vị trí.
2. **Dự án**: mã, tên, owner và BO.
3. **IP**: vùng mạng, rồi các dải mạng trong đó.
4. **Server**: thêm từng server, hoặc bấm **Nhập CSV** ở trang Server. File mẫu tải ngay tại đó.
   Mọi dòng được kiểm tra trước, còn lỗi thì chưa dòng nào được lưu.
5. **Thiết bị**: PC, màn hình, máy in. Cũng nhập được bằng CSV.
6. **Người dùng**: tạo tài khoản và chọn dự án họ được xem.

Muốn thử trước với dữ liệu mẫu: `docker compose exec app infraplot demo-data` trên bản cài còn trống.

## Việc hằng ngày

| Muốn | Làm |
|---|---|
| Tìm nhanh | `Ctrl K`, gõ tên, IP, VMID, dự án hoặc owner. Không cần gõ dấu |
| Tìm IP trống | **IP** > chọn dải > bấm ô trống để tạo server với IP đó |
| Biết việc cần xử lý | **Tổng quan**: thiếu owner, quá hạn rà soát, chưa khai báo port |
| Xác nhận server còn đúng | Bấm vào server trong danh sách, chọn **Đã rà soát** ở khung bên phải. Chu kỳ rà soát đặt riêng cho từng server |
| Biết ai sửa gì | Tab **Lịch sử** của server, hoặc **Hệ thống > Nhật ký** |
| Bỏ server | Đổi trạng thái sang **Ngừng dùng**. Hồ sơ và lịch sử vẫn còn |

## Server map

Mở dự án > **Tạo sơ đồ**. Thêm server có sẵn, hoặc khối như Internet, firewall, load balancer, VPN,
vùng mạng và ghi chú. Kéo từ mép khối này sang khối khác để nối, rồi ghi port hoặc mục đích lên đường nối.

Tên, IP và trạng thái server lấy từ hồ sơ nên không phải sửa hai nơi. Mỗi lần lưu là một phiên bản;
xem và quay lại bản cũ ở **Lịch sử**. Xuất PNG hoặc PDF để đưa vào tài liệu.

## Thiết bị

Bàn giao và nhận lại ghi lại ai giữ máy từ ngày nào. Người nhận xác nhận ở **Thiết bị của tôi**.
**In nhãn QR** để dán lên máy: quét nhãn sẽ mở hồ sơ, sau khi đăng nhập. **Kiểm kê** đánh dấu từng máy
có hay thiếu; chốt xong thì không sửa được nữa.

## Báo cáo

Chọn loại dữ liệu, cột, bộ lọc và cách chia sheet, xem trước rồi xuất CSV hoặc Excel. Lưu thành mẫu để
dùng lại. Mỗi người chỉ xuất được dữ liệu họ được xem.

## Mật khẩu server

Tab **Đăng nhập** của server. Chỉ người được cấp quyền mới xem được, phải nhập mã xác thực hai lớp mỗi
lần, giá trị tự ẩn sau 30 giây và mọi lượt xem đều được ghi lại. Phòng IT không tự có quyền này: quản trị
cấp qua nhóm quyền ở **Người dùng > Phân quyền**.

## Sao lưu và sự cố

Trạng thái sao lưu ở **Hệ thống > Sao lưu**. Khôi phục và chuyển máy: xem [backup.md](backup.md).
Quên mật khẩu hoặc mất điện thoại xác thực: quản trị đặt lại ở **Người dùng**. Nếu chính quản trị bị khóa,
chạy `docker compose exec app infraplot recover --email ...` trên máy chủ; lệnh in ra cả tên đăng nhập.
