const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const input = require('input');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const envPath = path.join(__dirname, '..', '.env');

function updateEnvFile(key, value) {
  let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const regex = new RegExp(`^${key}=.*$`, 'm');
  
  if (regex.test(envContent)) {
    envContent = envContent.replace(regex, `${key}="${value}"`);
  } else {
    if (envContent && !envContent.endsWith('\n')) envContent += '\n';
    envContent += `${key}="${value}"\n`;
  }
  
  fs.writeFileSync(envPath, envContent, 'utf8');
}

(async () => {
  console.log('==================================================');
  console.log('🤖 TELEGRAM USERBOT - THIẾT LẬP ĐIỂM DANH TỰ ĐỘNG');
  console.log('==================================================\n');

  let apiIdStr = process.env.TELEGRAM_API_ID;
  let apiHash = process.env.TELEGRAM_API_HASH;
  let targetBot = process.env.TARGET_CHECKIN_BOT;

  if (!apiIdStr || !apiHash) {
    console.log('⚠️ Chưa tìm thấy TELEGRAM_API_ID hoặc TELEGRAM_API_HASH trong file .env');
    console.log('👉 Hãy lấy 2 thông số này tại: https://my.telegram.org\n');

    if (!apiIdStr) {
      apiIdStr = await input.text('1️⃣ Nhập App api_id (dãy số): ');
      updateEnvFile('TELEGRAM_API_ID', apiIdStr.trim());
    }

    if (!apiHash) {
      apiHash = await input.text('2️⃣ Nhập App api_hash (chuỗi ký tự dài): ');
      updateEnvFile('TELEGRAM_API_HASH', apiHash.trim());
    }
  }

  if (!targetBot) {
    targetBot = await input.text('3️⃣ Nhập Username của Bot nhận xu điểm danh (Ví dụ: @bot_nhan_xu): ');
    updateEnvFile('TARGET_CHECKIN_BOT', targetBot.trim());
  }

  const apiId = parseInt(apiIdStr.trim(), 10);
  const cleanApiHash = apiHash.trim();

  if (isNaN(apiId) || !cleanApiHash) {
    console.error('❌ LỖI: API ID hoặc API Hash nhập vào không hợp lệ!');
    process.exit(1);
  }

  console.log('\n🚀 Đang kết nối tới Telegram Server...');
  const stringSession = new StringSession('');
  const client = new TelegramClient(stringSession, apiId, cleanApiHash, {
    connectionRetries: 5,
  });

  await client.start({
    phoneNumber: async () => await input.text('\n📱 Nhập số điện thoại Telegram của bạn (ví dụ: +84912345678): '),
    password: async () => await input.text('🔑 Nhập mật khẩu 2FA (nếu không có thì nhấn Enter): '),
    phoneCode: async () => await input.text('📩 Nhập mã OTP vừa gửi về Telegram: '),
    onError: (err) => console.error('❌ Lỗi đăng nhập:', err),
  });

  console.log('\n✅ ĐĂNG NHẬP THÀNH CÔNG!');
  const sessionString = client.session.save();

  // Tự động lưu Session vào .env luôn cho người dùng
  updateEnvFile('TELEGRAM_STRING_SESSION', sessionString);

  console.log('🎉 ĐÃ TỰ ĐỘNG LƯU CHUỖI SESSION VÀO FILE .ENV TẠI MÁY BẠN!');
  console.log('👉 Bây giờ bạn có thể khởi động lại Bot (npm start) hoặc Redeploy lên Dokploy.\n');

  await client.disconnect();
  process.exit(0);
})();
