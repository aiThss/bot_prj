# HANDOFF — Bot Git & Ops `@control_prj_bot` (`https://git.aiths.cloud`)
Updated: 2026-12-16

## Kết nối & Deploy nhanh (Ops Hub)
- **Môi trường chạy**: VPS Docker Swarm (`bot-prj`, vol `bot_prj_data`)
- **Trung tâm kết nối & tài khoản (đọc trước khi thao tác VPS/Cloudflare/OCI/GitHub)**: `D:\memory\ops-hub\OPS_GUIDE.md`
- **SSH VPS tức thì (đã cấu hình alias & tin cậy thiết bị, không spam Telegram)**: `ssh vps` *(hoặc `powershell -File D:\memory\ops-hub\vps_ssh.ps1 "<lệnh bash>"`)*
- **Cloudflare Account ID**: `8ccdd0f39d9060b1de9fdb6132acbcb7` (`wrangler` & GitHub `aiThss` đã đăng nhập sẵn trên máy)
- **Lệnh Deploy 1 dòng (tự kiểm tra + build + đẩy + healthcheck)**: `powershell -File D:\memory\ops-hub\deploy.ps1 bot-prj` *(thêm `-DryRun` để xem trước)*
- **Kiểm tra sức khỏe toàn hệ sinh thái**: `powershell -File D:\memory\ops-hub\deploy.ps1 -Health`
