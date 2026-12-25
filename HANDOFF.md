# HANDOFF — Bot Git & Ops `@control_prj_bot` (`https://git.aiths.cloud`)
Updated: 2026-12-25

## Facebook Video Downloader — Public & Private (`/fb`, `/fbcookie`, tự nhận diện link)
- **Module**: `src/facebook.js` (unit test: `node --test src/facebook.test.js`), cài sẵn `yt-dlp` + `ffmpeg` + `python3` trong `Dockerfile` (tương thích cả ARM64 & AMD64).
- **Nhận diện tự động**: gửi trực tiếp link Facebook (`watch`, `reel/reels`, `videos`, `video.php`, `share/v|r|p`, `groups/.../posts|permalink|videos`, `stories`, `story.php`, `permalink.php`, `fb.watch`, `fb.gg/v/...`, `m/mbasic/web/fb.com`) vào chat hoặc dùng `/fb <url>`, `/fb private <url>`, `/dl <url>`, `/getlink <url>` (bỏ qua link profile/trang chủ tránh nhận nhầm).
- **Cơ chế 2 bước an toàn cho tài khoản**:
  1. Thử tải chế độ **Public** không kèm cookie trước (`yt-dlp` ưu tiên H.264/AAC ≤ 47 MB để tương thích trình phát Telegram + vượt giới hạn 50 MB Bot API; fallback HTML/JSON extractor + thử lại `video_id` nhúng).
  2. Nếu bị chặn đăng nhập / video riêng tư / nhóm kín / story: chỉ **Admin (`ADMIN_CHAT_IDS`)** mới tự động fallback sang chế độ **Private** dùng cookie tài khoản (file tạm `0600`, xóa ngay sau khi xong). Video > 50 MB sẽ trả link tải trực tiếp thay vì lỗi.
- **Quản lý cookie (`/fbcookie` — chỉ Admin trong chat riêng DM)**:
  - Hỗ trợ nạp 3 định dạng: file `cookies.txt` Netscape (hỗ trợ cả `#HttpOnly_`), JSON từ Cookie-Editor, hoặc chuỗi `c_user=...; xs=...` (và fallback biến môi trường `FACEBOOK_COOKIES` / `FACEBOOK_COOKIES_FILE`).
  - Tự xóa ngay tin nhắn chứa cookie của user, kiểm tra `c_user` & `xs`, test trực tiếp phiên đăng nhập với `facebook.com/me`, lưu bền vững trong `BOT_KV` (`/data/bot-prj-kv.sqlite`), hỗ trợ `/fbcookie test`, `/fbcookie clear`, `/fbcookie guide`.

## Antigravity VPS Control (`/agy`, `/agy1`, `/agy2` & Mini App `/agy-app`)
- **Modules**: `src/agy.js`, `src/agy-questions.js`, `src/agy-miniapp.js` (unit test: `node --test src/agy.test.js`).
- **Kiến trúc**: `bot-prj` (Docker Swarm) gọi host bridge `agy-bridge.service` tại `http://172.18.0.1:18765` (chỉ mở nội bộ `docker_gwbridge`, xác thực `X-Internal-Secret: VPS_AUTH_SECRET`, source tại `oracle/agy-bridge/server.mjs` → `/opt/agy-bridge/server.mjs`).
- **Chạy song song 2 TK không cần đổi thủ công**:
  - `agy-bridge` dùng lock riêng theo từng tài khoản (`activeJobByAccount = { acc1, acc2 }`) và `bot-prj` lưu cấu hình độc lập (`project`, `conversationId`, `mode`, `model`, `effort`) cho từng TK.
  - Giao việc thẳng: `/agy1 <task>` (hoặc `/agy 1 <task>`), `/agy2 <task>` (hoặc `/agy 2 <task>`), `/agy both <task>`, hoặc **Reply** vào tin nhắn kết quả của TK nào tự nối đúng TK & phiên đó. Nếu TK đang chọn bận và TK còn lại rảnh, hiện nút `⚡ Chạy song song ngay bằng TK 1/2`.
- **Khung chọn Option (cho `/grill-me`, `ask_question`, `/plan`...)**:
  - `agy-bridge` bắt sự kiện `ask_question` trong `stream-json` + `src/agy-questions.js` có fallback nhận diện câu hỏi lựa chọn trong text (tránh false-positive với danh sách thường).
  - Trên Telegram: dựng nút inline chọn 1 đáp án, checkbox chọn nhiều (`☑️/⬜` + `✅ Gửi lựa chọn`), hoặc `✏️ Nhập ý khác` (`ForceReply`), tự nối tiếp đúng phiên & tài khoản.
- **Cache tiến độ bền vững & Telegram Mini App (`https://git.aiths.cloud/agy-app`)**:
  - `agy-bridge` lưu lịch sử + timeline bước + partial output ra file cache đĩa (`AGY_BRIDGE_CACHE_FILE`), hỗ trợ `POST /uploads` (ảnh đính kèm lưu tạm tại `/home/ubuntu/workspace/.agy-uploads/`, tự dọn sau 24h) và chạy `sudo -u agy1/agy2 -g ubuntu` với `umask 0002` (khắc phục triệt để lỗi lệch quyền file với `ubuntu`/Syncthing).
  - Hỗ trợ **gửi ảnh trực tiếp trên Telegram** (ảnh kèm caption `/agy`, `/agy1`, `/agy2` hoặc reply ảnh) và **chọn/dán ảnh `Ctrl+V` trên Mini App** (`/api/agy/upload`).
  - Giao diện Mini App `/agy-app` tối giản (ít màu mè, chống tràn ngang tuyệt đối `overflow-x: hidden` + `overflow-wrap: anywhere`), **thu gọn tiến độ lệnh theo nút bấm** (bấm mới mở), Cấu hình/Quota/Lịch sử/Lệnh nhanh nằm trong popup/modal gọn gàng, hiển thị live `partialText` ngay cả khi đang chạy hoặc timeout.
  - Cả `agy1` và `agy2` đã đồng bộ sẵn `gh` (`aiThss`, scopes `gist,read:org,repo,workflow`) + `.gitconfig` để `git push` trực tiếp không cần đăng nhập lại.

## OnePlus Flasher 1-Tap Approval (`/flasher` & `/internal/flasher/*`)
- **Module**: `src/flasher.js` (unit test: `node --test src/flasher.test.js`).
- **Kiến trúc**: `bot-prj` gọi `agy-bridge` (`GET /flasher/status`, `POST /flasher/action`, `GET /flasher/log/:id` qua `X-Internal-Secret: VPS_AUTH_SECRET`), `agy-bridge` chạy trực tiếp `docker exec oneplus-flasher flasherctl ...`.
- **Telegram**: lệnh `/flasher` hiển thị danh sách build kèm nút inline `✅ Duyệt`, `🗑️ Xóa`, `⬇️ Gỡ`, `🔄 Build lại`, `🔍 Quét OTA mới`, và xử lý nút bấm `fl:*` gắn sẵn trên thông báo build xong của `oneplus-flasher`.
- **Admin Hub**: mở `/internal/flasher/{status,action,log/:id}` (xác thực `X-Internal-Secret: INTERNAL_AUTH_SECRET`) để `admin.aiths.cloud` hiển thị danh sách & duyệt gói trực tiếp.

## GitHub Actions Log & Build Monitor (`/actions`, `/ci` & `POST /webhook/github` `workflow_run`)
- **Module**: `src/github-actions.js` (unit test: `node --test src/github-actions.test.js`).
- **Webhook tự động**: `POST /webhook/github` xử lý thêm event `workflow_run` (`action=completed`), tự báo **✅ PASS / ❌ FAIL / ⏱️ TIMEOUT / ⚪ CANCELLED**, kèm danh sách job/step lỗi + trích đoạn raw log lỗi (lọc mã ANSI/timestamp) và nút inline `🔍 Xem jobs`, `📄 Xem log lỗi`, `🔄 Chạy lại (Re-run)`, `🔗 Mở GitHub`.
- **Telegram lệnh nhanh**: `/actions` (hoặc `/ci`, `/gha`) hiện tổng quan trạng thái build mới nhất các repo; `/actions <tên-repo>` xem 6 lượt build gần nhất, bấm vào từng run xem jobs/steps, tải log lỗi trực tiếp và bấm re-run failed jobs.
- **Biến môi trường tùy chọn**: `GITHUB_TOKEN` (cần để tải raw log lỗi, xem repo private & re-run), `GITHUB_WEBHOOK_SECRET`, `GITHUB_DEFAULT_OWNER` (`aiThss`), `GITHUB_WATCH_REPOS`.

## Dokploy Custom Notification (`POST /webhook/dokploy`)
- **Module**: `src/dokploy.js` (unit test: `node --test src/dokploy.test.js`).
- **Xác thực**: header `X-Dokploy-Secret` (hoặc `Authorization: Bearer <secret>`) đối chiếu `DOKPLOY_WEBHOOK_SECRET` (lưu trên Docker Swarm service `bot-prj` và `application.env` của `app_bot_prj_00001` trong `dokploy-postgres`; không lưu trong Git).
- **Cấu hình trên Dokploy** (`https://dokploy.aiths.cloud` → `Settings > Notifications`):
  - Provider: **Custom** (`notif_custom_bot_prj_01` — `Custom Telegram (@control_prj_bot)`), endpoint `https://git.aiths.cloud/webhook/dokploy`.
  - Đã bật đầy đủ cả 8 sự kiện: `appDeploy`, `appBuildError`, `serverThreshold`, `databaseBackup`, `volumeBackup`, `dokployBackup`, `dokployRestart`, `dockerCleanup`.
  - Đã tắt cờ gửi trên cấu hình Telegram mặc định cũ (`B-0amiwb1pgMRaRcnHvLZ`) để tránh tin nhắn trùng lặp.

## Kết nối & Deploy nhanh (Ops Hub)
- **Môi trường chạy**: VPS Docker Swarm (`bot-prj`, vol `bot_prj_data`)
- **Trung tâm kết nối & tài khoản (đọc trước khi thao tác VPS/Cloudflare/OCI/GitHub)**: `D:\memory\ops-hub\OPS_GUIDE.md`
- **SSH VPS tức thì (đã cấu hình alias & tin cậy thiết bị, không spam Telegram)**: `ssh vps` *(hoặc `powershell -File D:\memory\ops-hub\vps_ssh.ps1 "<lệnh bash>"`)*
- **Cloudflare Account ID**: `8ccdd0f39d9060b1de9fdb6132acbcb7` (`wrangler` & GitHub `aiThss` đã đăng nhập sẵn trên máy)
- **Lệnh Deploy 1 dòng (tự kiểm tra + build + đẩy + healthcheck)**: `powershell -File D:\memory\ops-hub\deploy.ps1 bot-prj` *(thêm `-DryRun` để xem trước)*
- **Kiểm tra sức khỏe toàn hệ sinh thái**: `powershell -File D:\memory\ops-hub\deploy.ps1 -Health`
