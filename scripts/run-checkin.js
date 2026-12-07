require('dotenv').config();
const { performCheckin } = require('../userbot');

async function notifyTelegram(message) {
  const botToken = process.env.BOT_TOKEN;
  const adminIds = [...new Set(
    [process.env.ADMIN_CHAT_ID, process.env.ADMIN_CHAT_IDS]
      .filter(Boolean)
      .join(',')
      .split(/[,;\s]+/)
      .map((v) => v.trim())
      .filter((v) => /^-?\d+$/.test(v))
  )];

  if (!botToken || adminIds.length === 0) return;

  for (const chatId of adminIds) {
    try {
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' })
      });
    } catch (err) {
      console.error(`Lỗi gửi thông báo tới ${chatId}:`, err.message);
    }
  }
}

async function main() {
  if (!process.env.TELEGRAM_STRING_SESSION) {
    console.warn('Chưa cấu hình TELEGRAM_STRING_SESSION. Bỏ qua.');
    process.exit(0);
  }

  // Random delay 10-90s khi chạy theo lịch để tự nhiên hơn (bỏ qua nếu chạy thủ công)
  if (process.env.GITHUB_EVENT_NAME === 'schedule') {
    const delayMs = Math.floor(Math.random() * 80000) + 10000;
    console.log(`Đang chờ ngẫu nhiên ${Math.round(delayMs / 1000)}s trước khi điểm danh...`);
    await new Promise((r) => setTimeout(r, delayMs));
  }

  const targetBot = process.env.TARGET_CHECKIN_BOT;
  const command = process.env.CHECKIN_COMMAND || '/checkin';
  const result = await performCheckin(targetBot, command);

  if (result.success) {
    console.log('Điểm danh thành công:', result.replyText);
    await notifyTelegram([
      '🎁 <b>[TỰ ĐỘNG ĐIỂM DANH THÀNH CÔNG]</b>',
      `🤖 <b>Bot mục tiêu:</b> <code>${result.targetBot}</code>`,
      `💬 <b>Lệnh gửi:</b> <code>${result.sentCommand}</code>`,
      '',
      `📩 <b>Phản hồi từ Bot:</b>\n${result.replyText}`
    ].join('\n'));
    process.exit(0);
  } else {
    console.error('Điểm danh thất bại:', result.error);
    await notifyTelegram([
      '❌ <b>[TỰ ĐỘNG ĐIỂM DANH THẤT BẠI]</b>',
      `🤖 <b>Bot mục tiêu:</b> <code>${result.targetBot || 'Chưa rõ'}</code>`,
      `⚠️ <b>Lỗi:</b> <code>${result.error}</code>`
    ].join('\n'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
