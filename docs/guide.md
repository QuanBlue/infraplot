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

## Rà soát luật mạng

Mở **Rà soát luật mạng** để xem các luật Security Group và Firewall rủi ro hoặc thừa: cổng nhạy cảm hay dải
cổng rộng mở cho mọi địa chỉ, luật trùng, Security Group chưa ghi nhận hoặc chưa gắn server, giá trị không đọc
được. Trang này chỉ dựa trên dữ liệu đã ghi, không kết nối cloud và không tự sửa luật.

Người sửa được luật có thể **Chấp nhận** một phát hiện kèm lý do và ngày hết hạn. Phát hiện hiện lại khi đến
ngày đó hoặc khi nội dung luật thay đổi.

## Kiểm tra tên miền còn hoạt động

Mở một tên miền hoặc bản ghi SSL, vào phần **Giám sát → Cấu hình**. Có ba kiểu kiểm tra:

| Kiểu | InfraPlot kiểm tra gì |
|---|---|
| **TLS** | Kết nối được và chứng chỉ còn hợp lệ. Đây là kiểu của các bản ghi đã bật giám sát từ trước. |
| **Trang web** | Mở một đường dẫn và xem mã trả lời, có thể thêm từ khóa phải có trên trang. |
| **Đăng nhập** | Đăng nhập thật bằng một tài khoản và xem có vào được không. |

Hai kiểu sau, nếu dùng HTTPS, vẫn theo dõi chứng chỉ và ngày hết hạn. Khi thêm bản ghi mới, chọn ở mục **Theo dõi** để bật luôn với cài đặt mặc định.

Phần Giám sát cho biết trang đang **Hoạt động** hay **Gián đoạn**, tốc độ phản hồi, tỉ lệ hoạt động trong 24 giờ và 30 ngày, và biểu đồ 24 giờ. Bảng tên miền có cột **Trạng thái**; bấm tiêu đề cột để đưa các trang đang lỗi lên đầu. Nút **Thử ngay** chạy ngay với cài đặt đang nhập mà không lưu gì.

InfraPlot chỉ kiểm tra được địa chỉ mà máy chủ InfraPlot kết nối tới được. Các địa chỉ đặc biệt như `127.0.0.1` luôn bị chặn.

### Kiểm tra đăng nhập

**Hãy tạo một tài khoản riêng, ít quyền nhất có thể, chỉ để kiểm tra.** Không dùng tài khoản quản trị hay tài khoản của một người.

1. Chọn cách đăng nhập. **HTTP Basic** là hộp hỏi tài khoản của trình duyệt. **Biểu mẫu hoặc API** là trang đăng nhập thông thường.
2. Với Biểu mẫu, nhập **Đường dẫn nhận đăng nhập** và tên hai trường tài khoản, mật khẩu. Nhập thêm **Trang mở trước** nếu trang có mã chống giả mạo (CSRF): InfraPlot mở trang đó trước rồi gửi lại cookie và các ô ẩn.
3. Cho biết thế nào là đăng nhập được: chữ chỉ có sau khi vào (ví dụ "Đăng xuất"), chữ chỉ có khi sai mật khẩu, hoặc một trang chỉ xem được sau khi đăng nhập. Cần ít nhất một điều, vì nhiều trang vẫn trả lời bình thường khi sai mật khẩu.
4. Bấm **Thử ngay**, rồi lưu. Mỗi lần thử là một lần đăng nhập thật.

InfraPlot không mở trình duyệt thật, nên **không dùng được** với trang có captcha, mã OTP hoặc xác thực hai lớp, đăng nhập một lần (SSO), hoặc trang đăng nhập chỉ chạy bằng JavaScript. Với loại cuối, nếu trang gửi đăng nhập dạng JSON thì chọn kiểu gửi **JSON (API)** và nhập địa chỉ nhận.

Mật khẩu được bảo vệ như sau:

- Mật khẩu được mã hóa khi lưu và không bao giờ hiện lại. Chỉ người được xem mật khẩu của dự án mới xem được tên tài khoản và đổi phần đăng nhập.
- InfraPlot chỉ gửi mật khẩu tới đúng tên miền của bản ghi, không gửi theo khi trang chuyển sang tên miền khác. Với HTTP không mã hóa, bạn phải tự cho phép.
- Đổi **tên miền hoặc loại bản ghi** sẽ gỡ tài khoản và tắt giám sát. Đổi **cổng, đường dẫn hoặc dự án** cũng vậy, nếu người đổi không được xem mật khẩu của dự án. Khi đó hãy nhập lại tài khoản.
- Đăng nhập thử cách nhau ít nhất 5 phút. Nếu bị từ chối 3 lần liên tiếp, InfraPlot dừng để tránh làm khóa tài khoản. Nhập mật khẩu mới hoặc bấm **Thử lại một lần** để chạy tiếp.

## Sao lưu và sự cố

Trạng thái sao lưu ở **Hệ thống > Sao lưu**. Khôi phục và chuyển máy: xem [backup.md](backup.md).
Quên mật khẩu hoặc mất điện thoại xác thực: quản trị đặt lại ở **Người dùng**. Nếu chính quản trị bị khóa,
chạy `docker compose exec app infraplot recover --email ...` trên máy chủ; lệnh in ra cả tên đăng nhập.

## Webhook cảnh báo nội bộ

Trong **Hệ thống → Cảnh báo**, bật cảnh báo và Webhook, nhập URL HTTP(S) rồi lưu. Không cần hộp thư. Khi bật Webhook, nút kiểm tra gửi một POST thật tới URL đã lưu với `kind: "test"`, kể cả khi tắt cảnh báo tự động. Các trường `record`, `project_id`, `deadline` và `link` của sự kiện thử đều là `null`.

Ví dụ nội dung POST (`Content-Type: application/json`):

```json
{
  "kind": "domain_soon",
  "event_id": null,
  "title": "SSL certificate due soon",
  "record": {"type": "ssl", "id": "84d54b35-98dc-4e26-b56e-9812c75875db", "name": "example.org"},
  "project_id": null,
  "deadline": "2027-01-10",
  "link": "https://infraplot.example.org/domains?open=84d54b35-98dc-4e26-b56e-9812c75875db",
  "sent_at": "2027-01-05T02:00:00Z",
  "text": "SSL certificate due soon · example.org · 2027-01-10"
}
```

`kind` gồm `domain` (hạn đăng ký tên miền hoặc hạn bản ghi SSL), `cert` (chứng chỉ TLS của một bản ghi tên miền, tách riêng với hạn đăng ký), `warranty` (bảo hành thiết bị) hoặc `sla` (SLA lỗ hổng), kèm hậu tố `_soon` hoặc `_due`. `record.type` là `domain`, `ssl`, `asset` hoặc `vulnerability`. Tên thiết bị và lỗ hổng dùng mã định danh. `project_id` là UUID hoặc `null`. `link` là `null` nếu không có URL ứng dụng từ hộp thư gửi mặc định.

Máy nhận cần trả HTTP 2xx trong 10 giây. InfraPlot không theo chuyển hướng và thử tối đa 8 lần trong khoảng 24 giờ nếu cảnh báo còn hiệu lực. Để tránh xử lý trùng nếu phản hồi bị mất, dùng `event_id` làm khóa khi trường này khác `null`; nếu là `null` thì dùng bộ ba `kind`, `record.id`, `deadline`.

### Sự kiện giám sát tên miền

Khi một tên miền hoặc bản ghi SSL có bật giám sát, Webhook còn nhận `tls_down` (gặp sự cố), `tls_recovered` (hoạt động lại) và `cert_changed` (chứng chỉ đang chạy đã đổi). Giám sát mặc định tắt cho từng bản ghi.

```json
{
  "kind": "tls_recovered",
  "event_id": "0199c0de-7a10-7c3e-9f51-0c8a5c1f2b77",
  "title": "Domain recovered",
  "text": "Domain recovered · example.org · was down for 18 minutes, since 2027-01-05 01:40 UTC",
  "record": {"type": "domain", "id": "84d54b35-98dc-4e26-b56e-9812c75875db", "name": "example.org"},
  "records": [{
    "type": "domain", "id": "84d54b35-98dc-4e26-b56e-9812c75875db", "name": "example.org", "project_id": null,
    "since": "2027-01-05T01:40:00Z", "occurred_at": "2027-01-05T01:58:00Z", "down_seconds": 1080,
    "reason": "connection_failed", "message": "could not connect"
  }],
  "project_id": null,
  "deadline": null,
  "link": "https://infraplot.example.org/domains?open=84d54b35-98dc-4e26-b56e-9812c75875db",
  "sent_at": "2027-01-05T01:58:20Z"
}
```

`reason` là `expired`, `not_yet_valid`, `hostname_mismatch`, `untrusted_issuer`, `connection_failed`, `timeout`, `dns_failure`, `tls_failure`, `blocked_address`, hoặc một trong các lý do của kiểm tra trang web và đăng nhập:

| `reason` | Ý nghĩa |
|---|---|
| `unexpected_status` | Mã trả lời ngoài khoảng cho phép |
| `keyword_missing` | Không thấy từ khóa trên trang |
| `login_rejected` | Trang web từ chối tài khoản |
| `login_stopped` | Đã dừng đăng nhập thử sau 3 lần bị từ chối |
| `login_moved` | Trang đăng nhập chuyển sang nơi khác nên không gửi mật khẩu |
| `too_many_redirects` | Chuyển hướng quá 5 lần |
| `http_failure` | Kết nối được nhưng không đọc được câu trả lời |

`http_status` là mã HTTP nhận được, chỉ có khi trang web đã trả lời. Tên sự kiện vẫn bắt đầu bằng `tls_` cho mọi kiểu kiểm tra. `cert_changed` không có `since`, `reason`, `message`; `down_seconds` chỉ có ở `tls_recovered`.

Thông báo sự cố được gửi sau khoảng 2 phút. Nếu từ 5 tên miền trở lên bắt đầu lỗi cùng lúc, InfraPlot chờ tối đa 15 phút rồi gửi **một** thông báo chung, vì nguyên nhân thường là mạng của chính InfraPlot hoặc hạ tầng dùng chung. Khi đó `record` và `project_id` là `null`, `records` liệt kê từng tên miền. Khi các tên miền đó hoạt động lại cũng gộp như vậy.

Không gửi sự kiện cũ hơn 24 giờ, sự kiện của dự án trong thùng rác hoặc của bản ghi đã tắt hay tạm dừng giám sát. Thông báo hoạt động lại chỉ gửi khi thông báo sự cố đã gửi được.

Email cũng nhận thông báo sự cố và hoạt động lại (không gồm `cert_changed`) nếu có hộp thư gửi mặc định, với cùng người nhận như email nhắc hạn tên miền. Email không phụ thuộc công tắc cảnh báo của Webhook.

Máy nhận HTTPS cần chứng chỉ do CA công cộng cấp. Chứng chỉ do CA nội bộ cấp sẽ gây lỗi TLS.
