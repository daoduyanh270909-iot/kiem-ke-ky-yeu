# Web Kiểm Kê Đồ Kỷ Yếu

Ứng dụng web kiểm kê đồ kỷ yếu theo **nhóm** dành cho lớp:
- Mỗi nhóm có **1 mã QR riêng**.
- **Trưởng nhóm** quét QR bằng điện thoại để xác nhận **NHẬN** / **TRẢ** đồ cho các thành viên trong nhóm.
- Mỗi thành viên có đúng **1 lượt nhận** và **1 lượt trả** (ràng buộc `UNIQUE(member_id, type)` trong SQLite, không thể xác nhận trùng hoặc trả khi chưa nhận).
- Trang kiểm kê `/admin` tự động cập nhật mỗi 5 giây, có thống kê, tìm kiếm, hiện/in QR, sửa/hoàn tác thủ công, nhập hàng loạt từ Excel/Sheets và xuất file CSV.

## Cấu trúc thư mục

- `src/server.js` — Express server, phục vụ API & giao diện tĩnh, hỗ trợ `ADMIN_PASSWORD` tuỳ chọn
- `src/db.js` — Kết nối SQLite tích hợp sẵn của Node (`node:sqlite`, lưu file `data/app.db`, WAL, foreign keys) và schema
- `src/routes/admin.js` — API quản trị (`/api/admin/...`)
- `src/routes/public.js` — API cho trưởng nhóm quét QR (`/api/public/...`)
- `public/admin/index.html`, `public/js/admin.js` — Giao diện kiểm kê
- `public/g.html`, `public/js/group.js` — Giao diện điện thoại cho trưởng nhóm
- `public/css/style.css` — Style dùng chung
- `scripts/smoke-test.mjs` — Script kiểm tra nhanh toàn bộ luồng API

## Cảnh báo bảo mật

> Mặc định trang `/admin` **không có mật khẩu** (theo yêu cầu ban đầu). Bất kỳ ai biết đường dẫn `/admin` đều có thể xem, sửa, xoá dữ liệu và tạo mã QR.
> Khuyến nghị mạnh: đặt `ADMIN_PASSWORD` trong file `.env` (sẽ bật HTTP Basic Auth cho `/admin` và `/api/admin`) **hoặc** bảo vệ đường dẫn `/admin*` bằng **Cloudflare Access**.

## Cách 1: Chạy trên VPS bằng Docker (Khuyên dùng)

1. Copy toàn bộ thư mục dự án lên VPS (ví dụ `/opt/kiem-ke-ky-yeu`).
2. Tạo file `.env` từ file mẫu và chỉnh `PUBLIC_URL` đúng tên miền của bạn:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Ví dụ:
   ```env
   PORT=3000
   PUBLIC_URL=https://kyyeu.tenmien.com
   ADMIN_PASSWORD=
   ```
3. Build và chạy container:
   ```bash
   docker compose up -d --build
   ```
4. Kiểm tra server đã chạy:
   ```bash
   curl http://127.0.0.1:3000/health
   ```
   Kỳ vọng trả về: `{"ok":true}`.

### Chạy smoke test trên VPS

```bash
docker compose exec app npm run smoke
```
(Hoặc từ ngoài container: `BASE_URL=http://127.0.0.1:3000 node scripts/smoke-test.mjs`.)

> Nếu đã bật `ADMIN_PASSWORD`, truyền thêm `ADMIN_PASSWORD=...` khi chạy smoke test.

## Cách 2: Chạy trực tiếp không dùng Docker (Node 24 + pm2)

1. Cài Node.js 24 LTS (hoặc tối thiểu 22.13 để có `node:sqlite`).
2. Cài dependencies và cấu hình `.env`:
   ```bash
   npm install --omit=dev
   cp .env.example .env
   nano .env
   ```
3. Chạy bằng `pm2`:
   ```bash
   npm install -g pm2
   pm2 start "node --env-file=.env src/server.js" --name kiem-ke-ky-yeu
   pm2 save
   ```

## Cấu hình Cloudflare Tunnel

Xem mẫu tại `cloudflared/config.example.yml`:

```yaml
tunnel: <TUNNEL_UUID>
credentials-file: /etc/cloudflared/<TUNNEL_UUID>.json

ingress:
  - hostname: kyyeu.tenmien.com
    service: http://localhost:3000
  - service: http_status:404
```

Tạo bản ghi DNS cho tunnel:
```bash
cloudflared tunnel route dns <TEN_TUNNEL> kyyeu.tenmien.com
```

Sau đó restart `cloudflared` (nếu chạy bằng config file) hoặc cấu hình Public Hostname trực tiếp trên Cloudflare Zero Trust dashboard trỏ về `http://localhost:3000`.

> Lưu ý: nhớ đặt đúng `PUBLIC_URL=https://kyyeu.tenmien.com` trong `.env` để mã QR sinh ra luôn chứa đúng tên miền public.

## Sử dụng nhanh

1. Mở `https://kyyeu.tenmien.com/admin`.
2. Vào **Cài đặt** để sửa tiêu đề sự kiện và ghi chú bộ đồ (VD: "1 áo cử nhân + 1 mũ + 1 bằng").
3. Tạo nhóm bằng **+ Thêm nhóm** hoặc **Nhập hàng loạt** (copy từ Excel/Google Sheets theo định dạng `Tên nhóm, Họ tên[, x]`, có `x` hoặc `1` ở cột 3 để đánh dấu trưởng nhóm).
4. Bấm **Hiện QR** trên từng nhóm để đưa trưởng nhóm quét (hoặc bấm **Toàn màn hình** / **In QR**).
5. Trưởng nhóm mở link `/g/<token>` → chọn tab **Xác nhận NHẬN** hoặc **Xác nhận TRẢ** → tick tên → nhập tên người xác nhận → bấm xác nhận.
6. Cuối buổi bấm **Xuất CSV** để tải bảng tổng hợp mở được trực tiếp bằng Excel (có UTF-8 BOM).

## Backup dữ liệu

Toàn bộ database nằm trong file `data/app.db` (và các file `-wal`, `-shm` đi kèm nếu đang chạy). Để backup an toàn:

```bash
# Cách nhanh (khi dừng app vài giây)
docker compose stop app
cp -r data data-backup-$(date +%Y%m%d-%H%M%S)
docker compose start app
```

Hoặc nếu VPS có `sqlite3`:
```bash
sqlite3 data/app.db ".backup 'backup-$(date +%Y%m%d-%H%M%S).db'"
```

## Đưa lên GitHub

1. Vào https://github.com/new, đặt tên repo là `kiem-ke-ky-yeu`, chọn **Private** (khuyên dùng vì có danh sách tên thành viên), **KHÔNG** tick "Add README / .gitignore / license".
2. Push code từ máy hiện tại lên GitHub:
   ```bash
   git remote add origin https://github.com/<username>/kiem-ke-ky-yeu.git
   git push -u origin main
   ```
   Đăng nhập: dùng GitHub CLI (`gh auth login`) hoặc Personal Access Token khi git hỏi mật khẩu (GitHub không nhận mật khẩu tài khoản). Cũng có thể dùng GitHub Desktop.
3. Nếu chưa commit được trên Windows (do thiếu git hoặc chưa cấu hình `user.name`/`user.email`), giải nén file `kiem-ke-ky-yeu.zip` trên Mac rồi chạy:
   ```bash
   cd kiem-ke-ky-yeu
   git init -b main
   git add .
   git commit -m "Khởi tạo web kiểm kê đồ kỷ yếu"
   git remote add origin https://github.com/<username>/kiem-ke-ky-yeu.git
   git push -u origin main
   ```
4. Trên Mac (khi đã có repo trên GitHub):
   ```bash
   git clone https://github.com/<username>/kiem-ke-ky-yeu.git
   cd kiem-ke-ky-yeu
   npm install
   npm start
   ```
5. Trên VPS:
   ```bash
   git clone https://github.com/<username>/kiem-ke-ky-yeu.git
   cd kiem-ke-ky-yeu
   cp .env.example .env
   nano .env   # sửa PUBLIC_URL đúng tên miền của bạn
   docker compose up -d --build
   ```
   Khi có cập nhật code về sau:
   ```bash
   git pull && docker compose up -d --build
   ```
6. **Lưu ý:** Không commit file `.env` và `data/app.db` lên GitHub (cả hai đã được loại trừ sẵn trong `.gitignore`).

