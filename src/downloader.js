import * as cheerio from 'cheerio';
import { escapeHtml, fetchWithTimeout, sendMessage, deleteMessage, telegramApi } from './telegram.js';

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8'
};

function findLatestEpisodeUrl($, baseUrl) {
  const episodeLinks = [];
  $('a[href]').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    if (/(tập|tap|episode|xem-phim|\b\d+\b)/i.test(href) || /(tập|tap|episode|\b\d+\b)/i.test(text)) {
      try {
        const absUrl = new URL(href, baseUrl).href;
        const numMatch = (text + ' ' + href).match(/(?:tập|tap|episode|-|\b)(\d+)\b/i);
        const epNum = numMatch ? parseInt(numMatch[1], 10) : 0;
        episodeLinks.push({ title: text || `Tập ${epNum}`, url: absUrl, epNum });
      } catch (_) {}
    }
  });
  if (episodeLinks.length === 0) return null;
  episodeLinks.sort((a, b) => b.epNum - a.epNum);
  return episodeLinks[0];
}

export async function extractMediaFromUrl(targetUrl) {
  let urlStr = String(targetUrl || '').trim();
  if (!/^https?:\/\//i.test(urlStr)) urlStr = 'https://' + urlStr;

  try {
    let response = await fetchWithTimeout(urlStr, { headers: BROWSER_HEADERS, redirect: 'follow' }, 20000);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    let resolvedUrl = response.url || urlStr;
    let html = await response.text();
    let $ = cheerio.load(html);
    let title = $('title').text().replace(/\s+/g, ' ').trim() || 'Media Telegram';

    const scanVideo = (doc, rawHtml, base) => {
      let videoUrl = null, iframeUrl = null;
      doc('video source, video, iframe').each((_, el) => {
        const src = doc(el).attr('src') || doc(el).attr('data-src');
        if (!src) return;
        if (src.includes('.mp4') || src.includes('.m3u8')) {
          try { videoUrl = new URL(src, base).href; } catch (_) {}
        } else if (/embed|player|stream|xem/i.test(src)) {
          try { iframeUrl = new URL(src, base).href; } catch (_) {}
        }
      });
      if (!videoUrl) {
        const mp4Match = rawHtml.match(/https?:\/\/[^"'\s\\]+\.mp4[^"'\s\\]*/i);
        const m3u8Match = rawHtml.match(/https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/i);
        if (mp4Match) videoUrl = mp4Match[0];
        else if (m3u8Match) videoUrl = m3u8Match[0];
      }
      return { videoUrl, iframeUrl };
    };

    let { videoUrl, iframeUrl } = scanVideo($, html, resolvedUrl);

    if (!videoUrl && !iframeUrl) {
      const latestEp = findLatestEpisodeUrl($, resolvedUrl);
      if (latestEp && latestEp.url !== resolvedUrl) {
        try {
          const epRes = await fetchWithTimeout(latestEp.url, { headers: BROWSER_HEADERS, redirect: 'follow' }, 15000);
          if (epRes.ok) {
            resolvedUrl = epRes.url || latestEp.url;
            html = await epRes.text();
            $ = cheerio.load(html);
            title = $('title').text().replace(/\s+/g, ' ').trim() || `${title} - ${latestEp.title}`;
            ({ videoUrl, iframeUrl } = scanVideo($, html, resolvedUrl));
          }
        } catch (_) {}
      }
    }

    const imagesSet = new Set();
    const selectors = [
      '.chapter-content img', '#chapter-content img', '.reading-detail img',
      '.page-chapter img', '.vng-comic-reading img', '.container-chapter img',
      '.read-content img', '.box-chap img', '.content-chap img', '.reading img',
      '.comic-content img', '.viewer-content img', 'div[class*="chap"] img',
      'div[id*="chap"] img', 'div[class*="read"] img', 'div[class*="story"] img'
    ];
    selectors.forEach((selector) => {
      $(selector).each((_, el) => {
        let src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-original') || $(el).attr('data-cdn') || $(el).attr('data-lazy-src') || $(el).attr('data-url');
        if (!src) return;
        src = src.trim();
        if (src.startsWith('//')) src = 'https:' + src;
        if (/^https?:\/\//i.test(src) && !/logo|banner|icon|avatar|gif|fb|facebook|ads|qc/i.test(src)) {
          try { imagesSet.add(new URL(src, resolvedUrl).href); } catch (_) {}
        }
      });
    });

    const allImages = Array.from(imagesSet);
    return {
      success: true,
      title,
      resolvedUrl,
      type: (videoUrl || iframeUrl) ? 'video' : (allImages.length > 0 ? 'manga' : 'page'),
      videoUrl,
      iframeUrl,
      images: allImages
    };
  } catch (error) {
    return { success: false, errorMsg: error.message || 'Không thể truy cập đường dẫn web.' };
  }
}

export async function processAndSendMedia(env, chatId, targetUrl) {
  const statusMsg = await sendMessage(env, chatId, '⏬ <b>Đang trích xuất tập mới nhất & luồng video/ảnh về Telegram...</b>', { parse_mode: 'HTML' });
  try {
    const mediaInfo = await extractMediaFromUrl(targetUrl);
    await deleteMessage(env, chatId, statusMsg.message_id);

    if (!mediaInfo.success) {
      return sendMessage(env, chatId, `❌ Lỗi: ${mediaInfo.errorMsg}`);
    }

    if (mediaInfo.type === 'video') {
      if (mediaInfo.videoUrl && mediaInfo.videoUrl.includes('.mp4')) {
        await sendMessage(env, chatId, '🎬 <b>Đang tải video MP4 trực tiếp về Telegram...</b>', { parse_mode: 'HTML' });
        return telegramApi(env, 'sendVideo', {
          chat_id: chatId,
          video: mediaInfo.videoUrl,
          caption: `🎬 <b>${escapeHtml(mediaInfo.title)}</b>\n🔗 <a href="${escapeHtml(mediaInfo.resolvedUrl)}">Xem tập mới nhất</a>`,
          parse_mode: 'HTML'
        });
      }
      const streamUrl = mediaInfo.videoUrl || mediaInfo.iframeUrl;
      return sendMessage(env, chatId, [
        `🎬 <b>${escapeHtml(mediaInfo.title)}</b>`,
        `🌐 <b>Link Tập Mới Nhất:</b> <a href="${escapeHtml(mediaInfo.resolvedUrl)}">${escapeHtml(mediaInfo.resolvedUrl)}</a>`,
        '',
        '📥 <b>Luồng Video Stream / Player Direct Link:</b>',
        `<code>${escapeHtml(streamUrl)}</code>`,
        '',
        '💡 <i>Bạn có thể bấm trực tiếp vào link trên để xem mượt mà trên Telegram hoặc dán vào IDM để tải về máy!</i>'
      ].join('\n'), { parse_mode: 'HTML' });
    }

    if (mediaInfo.type === 'manga' && mediaInfo.images.length > 0) {
      const total = mediaInfo.images.length;
      await sendMessage(env, chatId, `📚 <b>Đang tải trọn bộ ${total} trang truyện vào Telegram chat...</b>`, { parse_mode: 'HTML' });
      for (let i = 0; i < mediaInfo.images.length; i += 10) {
        const chunk = mediaInfo.images.slice(i, i + 10);
        const mediaGroup = chunk.map((imgUrl, idx) => ({
          type: 'photo',
          media: imgUrl,
          caption: (i === 0 && idx === 0) ? `📚 <b>${escapeHtml(mediaInfo.title)}</b>\n<i>(Tổng cộng ${total} trang)</i>` : undefined,
          parse_mode: 'HTML'
        }));
        await telegramApi(env, 'sendMediaGroup', { chat_id: chatId, media: mediaGroup }).catch(() => {});
      }
      return;
    }

    return sendMessage(env, chatId, [
      `📄 <b>${escapeHtml(mediaInfo.title)}</b>`,
      `🌐 <b>Link Tập Mới Nhất:</b> <a href="${escapeHtml(mediaInfo.resolvedUrl)}">${escapeHtml(mediaInfo.resolvedUrl)}</a>`,
      '',
      '⚠️ <i>Trang web dùng trình phát bảo mật iframe. Bạn bấm vào đường dẫn tập mới nhất ở trên để xem trực tiếp trên Telegram!</i>'
    ].join('\n'), { parse_mode: 'HTML' });
  } catch (err) {
    await deleteMessage(env, chatId, statusMsg.message_id);
    return sendMessage(env, chatId, '❌ Đã xảy ra lỗi khi trích xuất và tải media về Telegram.');
  }
}
