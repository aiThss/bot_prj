import { escapeHtml, fetchWithTimeout, sendMessage, deleteMessage, telegramApi } from './telegram.js';

const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://www.tikwm.com',
  Referer: 'https://www.tikwm.com/'
};

export function normalizeTikTokUrl(input) {
  let value = String(input || '').trim();
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'tiktok.com' && !host.endsWith('.tiktok.com')) return null;
    return parsed.href;
  } catch (_) {
    return null;
  }
}

export function isTikTokUrl(input) {
  return Boolean(normalizeTikTokUrl(input));
}

function absoluteUrl(value) {
  if (!value) return '';
  try { return new URL(value, 'https://www.tikwm.com').href; } catch (_) { return ''; }
}

function safeTitle(value) {
  return String(value || 'TikTok Media')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || 'TikTok Media';
}

function normalizeTikTokUsername(value) {
  const username = String(value || '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9._-]+$/.test(username) ? username : '';
}

export async function resolveTikTokMedia(env, inputUrl) {
  const url = normalizeTikTokUrl(inputUrl);
  if (!url) return { success: false, error: 'Link không phải URL TikTok hợp lệ.' };

  const tikwmApi = env.TIKTOK_RESOLVER_URL || 'https://www.tikwm.com/api/';
  try {
    const res = await fetchWithTimeout(
      tikwmApi,
      {
        method: 'POST',
        headers: { ...REQUEST_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, hd: 1, count: 12, cursor: 0 })
      },
      30000
    );
    const payload = await res.json().catch(() => ({}));
    if (payload?.code !== 0 || !payload.data) {
      throw new Error(payload?.msg || 'Nguồn TikTok không trả về dữ liệu media.');
    }

    const data = payload.data;
    const images = Array.isArray(data.images) ? data.images.map(absoluteUrl).filter(Boolean) : [];
    const videoUrl = absoluteUrl(data.hdplay) || absoluteUrl(data.play);
    const musicUrl = absoluteUrl(data.music_info?.play || data.music);
    const authorUsername = normalizeTikTokUsername(
      data.author?.unique_id || data.author?.username || data.author?.nickname
    );

    if (images.length > 0) {
      return {
        success: true,
        type: 'slideshow',
        url,
        title: safeTitle(data.title || 'TikTok Slideshow'),
        author: safeTitle(data.author?.nickname || ''),
        authorUsername,
        images,
        musicUrl,
        musicTitle: data.music_info?.title || ''
      };
    }

    if (videoUrl) {
      return {
        success: true,
        type: 'video',
        url,
        title: safeTitle(data.title || 'TikTok Video'),
        author: safeTitle(data.author?.nickname || ''),
        authorUsername,
        videoUrl,
        musicUrl
      };
    }

    throw new Error('Không tìm thấy video HD hoặc ảnh trong link TikTok.');
  } catch (error) {
    return { success: false, error: error.message || 'Không thể lấy media TikTok lúc này.' };
  }
}

function sourceCaption(media, typeLabel) {
  const author = media.authorUsername
    ? `\n👤 <a href="https://www.tiktok.com/@${media.authorUsername}">@${escapeHtml(media.authorUsername)}</a>`
    : media.author ? `\n👤 <b>${escapeHtml(media.author)}</b>` : '';
  return `📥 <b>${escapeHtml(typeLabel)}</b>${author}\n🔗 <a href="${escapeHtml(media.url)}">Mở video TikTok</a>`;
}

export async function processAndSendTikTok(env, chatId, targetUrl) {
  const statusMsg = await sendMessage(env, chatId, '⏬ <b>Đang lấy video/ảnh TikTok không logo...</b>', { parse_mode: 'HTML' });
  try {
    const media = await resolveTikTokMedia(env, targetUrl);
    await deleteMessage(env, chatId, statusMsg.message_id);

    if (!media.success) {
      return sendMessage(env, chatId, `❌ ${media.error}`);
    }

    if (media.type === 'video') {
      await sendMessage(env, chatId, '🎬 <b>Đang gửi video HD không logo...</b>', { parse_mode: 'HTML' });
      const caption = sourceCaption(media, 'Video TikTok HD không logo');

      // Try sending by URL first (fast, zero Worker RAM). Fallback to streaming FormData upload if Telegram rejects URL.
      try {
        return await telegramApi(env, 'sendVideo', {
          chat_id: chatId,
          video: media.videoUrl,
          caption,
          parse_mode: 'HTML',
          supports_streaming: true
        });
      } catch (_) {
        const videoRes = await fetchWithTimeout(media.videoUrl, {
          headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'], Referer: 'https://www.tikwm.com/' }
        }, 45000);
        if (!videoRes.ok) throw new Error(`Không tải được video (HTTP ${videoRes.status})`);
        const blob = await videoRes.blob();
        if (blob.size > 45 * 1024 * 1024) {
          return sendMessage(env, chatId, `${caption}\n\n⚠️ Video quá lớn để upload trực tiếp. <a href="${escapeHtml(media.videoUrl)}">Bấm vào đây để tải HD</a>`, { parse_mode: 'HTML' });
        }
        const form = new FormData();
        form.append('chat_id', String(chatId));
        form.append('video', blob, 'tiktok.mp4');
        form.append('caption', caption);
        form.append('parse_mode', 'HTML');
        form.append('supports_streaming', 'true');
        return await telegramApi(env, 'sendVideo', form);
      }
    }

    // Slideshow images
    const images = media.images.slice(0, 30);
    await sendMessage(env, chatId, `📸 <b>Đang gửi ${images.length} ảnh TikTok không logo...</b>`, { parse_mode: 'HTML' });

    for (let i = 0; i < images.length; i += 10) {
      const chunk = images.slice(i, i + 10);
      const mediaGroup = chunk.map((imgUrl, index) => ({
        type: 'photo',
        media: imgUrl,
        caption: i === 0 && index === 0 ? sourceCaption(media, `Ảnh TikTok không logo (${images.length} ảnh)`) : undefined,
        parse_mode: 'HTML'
      }));
      await telegramApi(env, 'sendMediaGroup', { chat_id: chatId, media: mediaGroup });
    }

    if (media.musicUrl) {
      try {
        await telegramApi(env, 'sendAudio', {
          chat_id: chatId,
          audio: media.musicUrl,
          title: safeTitle(media.musicTitle || `${media.title} - Nhạc nền`),
          caption: '🎵 Nhạc nền gốc của slideshow TikTok'
        });
      } catch (_) {
        await sendMessage(env, chatId, `🎵 <a href="${escapeHtml(media.musicUrl)}">Nghe/tải nhạc nền gốc TikTok</a>`, { parse_mode: 'HTML' });
      }
    }
  } catch (error) {
    await deleteMessage(env, chatId, statusMsg.message_id);
    return sendMessage(env, chatId, `❌ Không thể tải TikTok: ${error.message || 'lỗi không xác định'}`);
  }
}
