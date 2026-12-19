# HANDOFF — Bot Git & Ops `@control_prj_bot` (`https://git.aiths.cloud`)
Updated: 2026-12-19

## Antigravity VPS Control (`/agy`)
- **Module**: `src/agy.js` (unit test: `node --test src/agy.test.js`).
- **Kiến trúc**: `bot-prj` (Docker Swarm) gọi host bridge `agy-bridge.service` tại `http://172.18.0.1:18765` (chỉ mở nội bộ `docker_gwbridge`, xác thực `X-Internal-Secret: VPS_AUTH_SECRET`, source tại `oracle/agy-bridge/server.mjs` → `/opt/agy-bridge/server.mjs`).
- **Tính năng (chỉ `ADMIN_CHAT_IDS`)**: `/agy` mở bảng điều khiển hỗ trợ **2 tài khoản song song** (`TK 1` `aiths-vps-acc1` ↔ `TK 2` `aiths-vps-acc2`), nút chuyển TK 1 chạm (`👤 Đổi TK`), xem Quota 2 TK (`/agy quota`), link PWA `antigravity.google.com`, đổi project `/home/ubuntu/workspace/*`, đổi mode `auto`/`plan`/`sandbox`, giữ `conversationId` riêng từng TK, dừng tác vụ, restart Remote Control; **Reply** thẳng vào tin nhắn kết quả để chat tiếp không cần gõ `/agy`.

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
