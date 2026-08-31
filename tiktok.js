const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const { pipeline } = require('stream/promises');

const TIKWM_API = process.env.TIKTOK_RESOLVER_URL || 'https://www.tikwm.com/api/';
const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://www.tikwm.com',
  Referer: 'https://www.tikwm.com/'
};

const escapeHtml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

function normalizeTikTokUrl(input) {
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

function isTikTokUrl(input) {
  return Boolean(normalizeTikTokUrl(input));
}

function absoluteUrl(value) {
  if (!value) return '';
  try {
    return new URL(value, 'https://www.tikwm.com').href;
  } catch (_) {
    return '';
  }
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

async function resolveTikTokMedia(inputUrl) {
  const url = normalizeTikTokUrl(inputUrl);
  if (!url) {
    return { success: false, error: 'Link không phải URL TikTok hợp lệ.' };
  }

  try {
    const response = await axios.post(
      TIKWM_API,
      { url, hd: 1, count: 12, cursor: 0 },
      {
        headers: { ...REQUEST_HEADERS, 'Content-Type': 'application/json' },
        timeout: 45000
      }
    );

    const payload = response.data;
    if (payload?.code !== 0 || !payload.data) {
      throw new Error(payload?.msg || 'Nguồn TikTok không trả về dữ liệu media.');
    }

    const data = payload.data;
    const images = Array.isArray(data.images)
      ? data.images.map(absoluteUrl).filter(Boolean)
      : [];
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
    const apiMessage = error.response?.data?.msg || error.response?.data?.message;
    return {
      success: false,
      error: apiMessage || error.message || 'Không thể lấy media TikTok lúc này.'
    };
  }
}

async function downloadToTemp(url, extension, maxBytes) {
  const tempPath = path.join(
    os.tmpdir(),
    `bot-prj-tiktok-${Date.now()}-${Math.random().toString(36).slice(2)}${extension}`
  );

  try {
    const response = await axios.get(url, {
      responseType: 'stream',
      headers: {
        'User-Agent': REQUEST_HEADERS['User-Agent'],
        Referer: 'https://www.tikwm.com/'
      },
      timeout: 120000,
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 300
    });

    const contentLength = Number(response.headers['content-length'] || 0);
    if (contentLength > maxBytes) {
      throw new Error('File vượt quá giới hạn Telegram cho bot.');
    }

    let received = 0;
    response.data.on('data', (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        response.data.destroy(new Error('File vượt quá giới hạn Telegram cho bot.'));
      }
    });

    await pipeline(response.data, fs.createWriteStream(tempPath));
    return tempPath;
  } catch (error) {
    await fs.promises.unlink(tempPath).catch(() => {});
    throw error;
  }
}

async function removeTempFiles(files) {
  await Promise.all((files || []).filter(Boolean).map((file) => fs.promises.unlink(file).catch(() => {})));
}

function sourceCaption(media, typeLabel) {
  const author = media.authorUsername
    ? `\n👤 <a href="https://www.tiktok.com/@${media.authorUsername}">@${escapeHtml(media.authorUsername)}</a>`
    : media.author ? `\n👤 <b>${escapeHtml(media.author)}</b>` : '';
  return `📥 <b>${escapeHtml(typeLabel)}</b>${author}\n🔗 <a href="${escapeHtml(media.url)}">Mở video TikTok</a>`;
}

async function processAndSendTikTok(ctx, targetUrl) {
  const statusMsg = await ctx.reply('⏬ <b>Đang lấy video/ảnh TikTok không logo...</b>', { parse_mode: 'HTML' });
  const tempFiles = [];

  try {
    const media = await resolveTikTokMedia(targetUrl);
    await ctx.deleteMessage(statusMsg.message_id).catch(() => {});

    if (!media.success) {
      return ctx.reply(`❌ ${media.error}`);
    }

    if (media.type === 'video') {
      const videoPath = await downloadToTemp(media.videoUrl, '.mp4', 49 * 1024 * 1024);
      tempFiles.push(videoPath);

      await ctx.reply('🎬 <b>Đang gửi video HD không logo...</b>', { parse_mode: 'HTML' });
      return await ctx.replyWithVideo(
        { source: videoPath },
        {
          caption: sourceCaption(media, 'Video TikTok HD không logo'),
          parse_mode: 'HTML',
          supports_streaming: true
        }
      );
    }

    const imagePaths = [];
    for (const imageUrl of media.images.slice(0, 30)) {
      try {
        const imagePath = await downloadToTemp(imageUrl, '.jpg', 19 * 1024 * 1024);
        imagePaths.push(imagePath);
        tempFiles.push(imagePath);
      } catch (error) {
        console.warn('Không tải được ảnh TikTok:', error.message);
      }
    }

    if (imagePaths.length === 0) {
      throw new Error('Không tải được ảnh slideshow TikTok.');
    }

    await ctx.reply(
      `📸 <b>Đang gửi ${imagePaths.length} ảnh TikTok không logo...</b>`,
      { parse_mode: 'HTML' }
    );

    for (let i = 0; i < imagePaths.length; i += 10) {
      const chunk = imagePaths.slice(i, i + 10);
      const mediaGroup = chunk.map((filePath, index) => ({
        type: 'photo',
        media: { source: filePath },
        caption: i === 0 && index === 0
          ? sourceCaption(media, `Ảnh TikTok không logo (${imagePaths.length} ảnh)`)
          : undefined,
        parse_mode: 'HTML'
      }));
      await ctx.replyWithMediaGroup(mediaGroup);
    }

    if (media.musicUrl) {
      try {
        const musicPath = await downloadToTemp(media.musicUrl, '.mp3', 49 * 1024 * 1024);
        tempFiles.push(musicPath);
        await ctx.replyWithAudio(
          { source: musicPath },
          {
            title: safeTitle(media.musicTitle || `${media.title} - Nhạc nền`),
            caption: '🎵 Nhạc nền gốc của slideshow TikTok'
          }
        );
      } catch (error) {
        console.warn('Không tải được nhạc TikTok:', error.message);
        await ctx.reply('⚠️ Đã gửi ảnh nhưng không lấy được nhạc nền của bài này.');
      }
    } else {
      await ctx.reply('ℹ️ Bài TikTok này không cung cấp link nhạc nền riêng.');
    }

    return;
  } catch (error) {
    await ctx.deleteMessage(statusMsg.message_id).catch(() => {});
    console.error('Lỗi xử lý TikTok getlink:', error);
    return ctx.reply(`❌ Không thể tải TikTok: ${error.message || 'lỗi không xác định'}`);
  } finally {
    await removeTempFiles(tempFiles);
  }
}

module.exports = {
  isTikTokUrl,
  resolveTikTokMedia,
  processAndSendTikTok
};
