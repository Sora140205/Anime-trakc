# Soraphine Anime Tracker v4

## Mới ở v4
- **Menu bên trái** (nút ☰ ở góc header): có 5 tab chính, thêm **Yêu thích** và **Cài đặt**. Thanh tab dưới vẫn giữ để bấm nhanh.
- **Ngôi sao ★ trên bìa ở màn Random**: bấm để thêm bộ đó vào Yêu thích, vẫn ở yên bộ đó rồi mới chọn Chưa xem / Đã xem / Không xem. Yêu thích độc lập với trạng thái.
- **Tab Yêu thích**: xem lại các bộ đã đánh dấu sao, đổi trạng thái hoặc bỏ sao.
- **Tab Cài đặt**: để dành, sẽ thêm tùy chọn ở các bản sau..

---

# Soraphine Anime Tracker v3

Web app (PWA) cài được lên Android. Dữ liệu cũ của v1/v2 vẫn dùng tiếp được (cùng key localStorage).

## Có gì mới ở v3
- **Random nhanh hơn**: tải trước ~50 anime vào hàng đợi, bấm Random là hiện ngay; hàng đợi tự nạp thêm ở nền.
- **Không bao giờ xem**: trạng thái thứ 3. Bộ nào Đã xem hoặc Không bao giờ xem sẽ không hiện lại khi random. Vào Thư viện → Không xem để chuyển sang Đã xem / Chưa xem.
- **Tab Tìm kiếm** (tab thứ 3): gõ tên rồi bấm trạng thái ngay. Bấm lại đúng trạng thái đang chọn để bỏ.
- **Pop-up nhiều mùa**: sau khi chọn trạng thái cho bộ vừa random, nếu còn mùa / OVA / movie / spin-off chưa đánh dấu thì hiện pop-up để chọn từng phần hoặc chọn cho tất cả.
- **Tự random tiếp** sau khi chọn trạng thái (và đóng pop-up nếu có).
- Chấm điểm chuyển sang Thư viện → Đã xem → ★ Chấm điểm (hoặc chạm vào một dòng ở tab Đánh giá).
- Sửa header bị thanh trạng thái điện thoại đè lên.
- Service worker đổi sang "ưu tiên mạng", nên lần sau cập nhật app sẽ nhận bản mới nhanh hơn.

## Chạy thử
`python -m http.server 8000` rồi mở `http://localhost:8000`.

## Lưu ý
- Cần internet để random, tìm kiếm và lấy danh sách mùa liên quan (AniList API, có giới hạn tốc độ).
- Dữ liệu cá nhân nằm trong localStorage. Xóa dữ liệu trình duyệt hoặc gỡ app sẽ mất, hãy dùng nút Xuất bản sao lưu định kỳ...
