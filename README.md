# Soraphine Anime Tracker

Bản prototype web app cài được lên Android như PWA.

## Tính năng
- Random anime từ danh mục AniList (lọc anime người lớn).
- Anime đã đánh dấu **Đã xem** sẽ không xuất hiện lại trong random.
- Anime **Chưa xem** vẫn có thể xuất hiện trong random và nằm trong tab Chưa xem.
- Chấm điểm cá nhân 1–10 cho anime đã xem.
- Thư viện, tìm kiếm, thống kê, xuất JSON sao lưu.
- Trạng thái và điểm số lưu trong localStorage trên thiết bị.

## Chạy thử
Mở thư mục này bằng một máy chủ web tĩnh. Ví dụ:
`python -m http.server 8000`
Sau đó truy cập `http://localhost:8000`.

Để cài trên Android:
1. Đưa thư mục lên một dịch vụ host tĩnh có HTTPS (ví dụ GitHub Pages hoặc Netlify).
2. Mở đường dẫn HTTPS bằng Chrome trên Android.
3. Chọn menu ⋮ → **Cài đặt ứng dụng** hoặc **Thêm vào màn hình chính**.

## Lưu ý
- Đây là bản prototype PWA, chưa phải APK native.
- AniList API và internet cần thiết để tìm anime ngẫu nhiên; dữ liệu cá nhân được lưu cục bộ trên trình duyệt.
- AniList có giới hạn tốc độ API. Nếu gọi quá nhanh, hãy đợi rồi thử lại.
- Random lấy một trang ngẫu nhiên trong danh mục anime được AniList sắp theo độ phổ biến; không thể đảm bảo bao phủ mọi anime từng tồn tại.
- Khi xóa dữ liệu trình duyệt hoặc gỡ app, dữ liệu cục bộ có thể mất. Hãy dùng nút Xuất bản sao lưu định kỳ.
