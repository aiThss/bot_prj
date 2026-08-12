const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const cron = require('node-cron');
require('dotenv').config();

let userbotClient = null;

/**
 * Khởi tạo & Kết nối Telegram Userbot Client
 */
async function getUserbotClient() {
  if (userbotClient && userbotClient.connected) {
    return userbotClient;
  }

  const apiId = parseInt(process.env.TELEGRAM_API_ID, 10);
  const apiHash = process.env.TELEGRAM_API_HASH;
  const stringSessionText = process.env.TELEGRAM_STRING_SESSION || '';

  if (!apiId || !apiHash || !stringSessionText) {
    throw new Error('Chưa cấu hình đầy đủ TELEGRAM_API_ID, TELEGRAM_API_HASH hoặc TELEGRAM_STRING_SESSION trong .env');
  }

  const stringSession = new StringSession(stringSessionText);
  userbotClient = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 5,
  });

  await userbotClient.connect();
  console.log('✅ Telegram Userbot kết nối thành công!');
  return userbotClient;
}

/**
 * Thực hiện gửi lệnh điểm danh (/checkin) tới Bot nhận xu
 * @param {string} targetBot Username của Bot mục tiêu (VD: @bot_nhan_xu)
 * @param {string} command Lệnh điểm danh (Mặc định: /checkin)
 */
async function performCheckin(targetBot = process.env.TARGET_CHECKIN_BOT, command = '/checkin') {
  if (!targetBot) {
    return {
      success: false,
      error: 'Chưa cấu hình TARGET_CHECKIN_BOT trong file .env hoặc tham số truyền vào'
    };
  }

  const cleanTarget = targetBot.trim().startsWith('@') ? targetBot.trim() : `@${targetBot.trim()}`;

  try {
    const client = await getUserbotClient();
    console.log(`🤖 Userbot đang gửi lệnh "${command}" tới ${cleanTarget}...`);

    // Gửi tin nhắn đến bot mục tiêu
    const sentMessage = await client.sendMessage(cleanTarget, { message: command });

    // Chờ 5 giây để bot nhận xu trả lời
    await new Promise((resolve) => setTimeout(resolve, 5000));

    // Lấy tin nhắn phản hồi mới nhất từ bot mục tiêu
    const messages = await client.getMessages(cleanTarget, { limit: 2 });
    let replyText = 'Không nhận được phản hồi text từ bot.';

    if (messages && messages.length > 0) {
      // Tìm tin nhắn không phải do chính userbot gửi
      const botReply = messages.find(m => m.id !== sentMessage.id && !m.out);
      if (botReply) {
        replyText = botReply.text || botReply.message || 'Bot đã trả lời nhưng không có nội dung chữ.';
        
        // Nếu bot trả lời có Nút Bấm Inline Keyboard (Inline Buttons), tự động click nút đầu tiên (nếu có)
        if (botReply.replyMarkup && botReply.replyMarkup.rows) {
          try {
            const firstRow = botReply.replyMarkup.rows[0];
            if (firstRow && firstRow.buttons && firstRow.buttons.length > 0) {
              const firstBtn = firstRow.buttons[0];
              console.log(`🔘 Phát hiện nút bấm inline: "${firstBtn.text}", tiến hành tự động click...`);
              await botReply.click(0, 0); // Click nút đầu tiên
              replyText += `\n\n🔘 <i>(Đã tự động bấm nút: "${firstBtn.text}")</i>`;
            }
          } catch (btnErr) {
            console.warn('Lỗi khi bấm nút inline tự động:', btnErr.message);
          }
        }
      }
    }

    return {
      success: true,
      targetBot: cleanTarget,
      sentCommand: command,
      replyText: replyText
    };

  } catch (error) {
    console.error(`❌ Lỗi khi thực hiện điểm danh với ${cleanTarget}:`, error);
    return {
      success: false,
      targetBot: cleanTarget,
      error: error.message || 'Lỗi không xác định khi chạy Userbot'
    };
  }
}

/**
 * Đặt lịch Cron Job chạy điểm danh tự động hàng ngày
 */
function initCheckinScheduler(telegrafBot, adminChatIds = []) {
  const schedulePattern = process.env.CHECKIN_CRON_SCHEDULE || '0 8 * * *'; // Mặc định 08:00 AM hàng ngày
  const targetBot = process.env.TARGET_CHECKIN_BOT;

  if (!cron.validate(schedulePattern)) {
    console.error(`❌ Lịch Cron điểm danh không hợp lệ: ${schedulePattern}`);
    return;
  }

  console.log(`⏰ Đã đặt lịch tự động điểm danh Userbot: "${schedulePattern}" (Bot mục tiêu: ${targetBot || 'Chưa đặt'})`);

  cron.schedule(schedulePattern, async () => {
    console.log('⏰ Đến giờ chạy điểm danh tự động hàng ngày...');

    if (!process.env.TELEGRAM_STRING_SESSION) {
      console.warn('⚠️ Chưa cấu hình TELEGRAM_STRING_SESSION, bỏ qua lượt điểm danh tự động.');
      return;
    }

    // Random delay từ 10 giây đến 3 phút để giả lập hành vi người dùng tự nhiên (tránh anti-spam)
    const randomDelayMs = Math.floor(Math.random() * (180000 - 10000 + 1)) + 10000;
    console.log(`⏳ Đang chờ ngẫu nhiên ${Math.round(randomDelayMs / 1000)}s trước khi điểm danh...`);
    await new Promise(r => setTimeout(r, randomDelayMs));

    const result = await performCheckin();

    // Gửi thông báo kết quả về Telegram Admin Chat
    if (telegrafBot && adminChatIds.length > 0) {
      let notifyMsg = '';
      if (result.success) {
        notifyMsg = [
          '🎁 <b>[TỰ ĐỘNG ĐIỂM DANH THÀNH CÔNG]</b>',
          `🤖 <b>Bot mục tiêu:</b> <code>${result.targetBot}</code>`,
          `💬 <b>Lệnh gửi:</b> <code>${result.sentCommand}</code>`,
          '',
          `📩 <b>Phản hồi từ Bot:</b>\n${result.replyText}`
        ].join('\n');
      } else {
        notifyMsg = [
          '❌ <b>[TỰ ĐỘNG ĐIỂM DANH THẤT BẠI]</b>',
          `🤖 <b>Bot mục tiêu:</b> <code>${result.targetBot || 'Chưa rõ'}</code>`,
          `⚠️ <b>Lỗi:</b> <code>${result.error}</code>`
        ].join('\n');
      }

      for (const chatId of adminChatIds) {
        try {
          await telegrafBot.telegram.sendMessage(chatId, notifyMsg, { parse_mode: 'HTML' });
        } catch (err) {
          console.error(`Lỗi gửi thông báo điểm danh tới chat ${chatId}:`, err.message);
        }
      }
    }
  });
}

module.exports = {
  getUserbotClient,
  performCheckin,
  initCheckinScheduler
};
