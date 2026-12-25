import {
  escapeHtml,
  getAdminChatIds,
  telegramApi,
  sendMessage,
  deleteMessage,
  answerCallbackQuery,
  editMessageText,
  editMessageReplyMarkup
} from './telegram.js';
import {
  loadTargets,
  saveTargets,
  callGeminiApi,
  resolveDestinationUrl,
  searchMovieOrManga,
  runWebsiteResearch
} from './tracker.js';
import { processAndSendMedia } from './downloader.js';
import { isTikTokUrl, processAndSendTikTok } from './tiktok.js';
import {
  FB_INPUT_PROMPT,
  FB_COOKIE_INPUT_PROMPT,
  isFacebookUrl,
  extractFacebookUrl,
  processAndSendFacebook,
  handleFacebookCommand,
  handleFacebookCookieCommand,
  handleFacebookCookieReply,
  handleFacebookCallback
} from './facebook.js';
import { handleDokployWebhook } from './dokploy.js';
import {
  handleAgyCommand,
  handleAgyCallback,
  handleAgyReply,
  handleAgyDirectAccountCommand,
  getMiniAppUrl
} from './agy.js';
import { handleAgyMiniAppRequest } from './agy-miniapp.js';
import {
  handleFlasherCommand,
  handleFlasherCallback,
  handleInternalFlasherRequest
} from './flasher.js';
import {
  verifyGithubSignature,
  handleWorkflowRunWebhook,
  handleActionsCommand,
  handleActionsCallback
} from './github-actions.js';

const DOWNLOAD_INPUT_PROMPT = '📥 Nhập đường dẫn URL phim, truyện hoặc video (TikTok/Facebook) bạn muốn tải về Telegram:';
const GETLINK_INPUT_PROMPT = '🎵 Nhập link TikTok hoặc Facebook để tải video/ảnh/nhạc:';
const SEARCH_TITLE_PROMPT = '🔍 Nhập tên phim/truyện cần tìm:';
const ADD_INPUT_PROMPT = '🌐 Nhập URL hoặc [Tên Web + URL] cần thêm vào danh sách theo dõi:';

const GO_SHORTENER_URL = 'https://go.aiths.cloud';

const BOT_COMMANDS = [
  { command: 'agy', description: 'Bảng điều khiển & Mini App Antigravity 2 TK (Admin)' },
  { command: 'agy1', description: 'Giao việc trực tiếp cho Antigravity TK 1 (song song)' },
  { command: 'agy2', description: 'Giao việc trực tiếp cho Antigravity TK 2 (song song)' },
  { command: 'flasher', description: 'Xem & duyệt gói OnePlus Flasher 1 chạm (Admin)' },
  { command: 'actions', description: 'Xem nhanh log & trạng thái build GitHub Actions (PASS/FAIL)' },
  { command: 'ci', description: 'Lệnh tắt của /actions (check nhanh build GitHub)' },
  { command: 'go', description: 'Mở Mini App rút gọn link riêng (Admin go.aiths.cloud)' },
  { command: 'search', description: 'Tìm kiếm phim/truyện trên Web cụ thể hoặc tất cả web' },
  { command: 'dl', description: 'Tải media/video/truyện (gồm TikTok & Facebook): /dl <url>' },
  { command: 'fb', description: 'Tải video Facebook (public & private): /fb <url>' },
  { command: 'fbcookie', description: 'Quản lý cookie Facebook để tải video private (Admin DM)' },
  { command: 'getlink', description: 'Tải TikTok không logo hoặc video Facebook: /getlink <url>' },
  { command: 'checkin', description: 'Thông tin lịch điểm danh Userbot (GitHub Actions)' },
  { command: 'ai', description: 'Kiểm tra trạng thái Google Gemini AI API' },
  { command: 'add', description: 'Thêm web mới vào danh sách theo dõi: /add <url>' },
  { command: 'del', description: 'Menu chọn bấm nút để xóa website nhanh' },
  { command: 'list', description: 'Xem danh sách & menu tương tác website' },
  { command: 'research', description: 'Quét & kiểm tra ngay danh sách website' },
  { command: 'id', description: 'Xem Telegram Chat ID của bạn' },
  { command: 'ping', description: 'Kiểm tra phản hồi bot' },
  { command: 'help', description: 'Hướng dẫn sử dụng bot' }
];

const HELP_TEXT = [
  '🤖 <b>Project & Website Research Bot - Hướng Dẫn Sử Dụng</b>',
  '========================================',
  '',
  '🌟 <b>1. CÁC CHỨC NĂNG CHÍNH:</b>',
  '• 🤖 <b>Antigravity VPS AI (Song song 2 TK + Mini App):</b> Gõ <code>/agy</code> mở bảng điều khiển &amp; Mini App Live, <code>/agy1 &lt;task&gt;</code> &amp; <code>/agy2 &lt;task&gt;</code> chạy song song không cần đổi TK (hoặc Reply tin nhắn kết quả để chat tiếp).',
  '• 🔗 <b>Rút Gọn Link (Mini App):</b> Gõ <code>/go</code> để mở Mini App <code>go.aiths.cloud</code> hoặc <code>/go &lt;url&gt; [slug]</code> để rút gọn nhanh.',
  '• 📦 <b>OnePlus Flasher:</b> Gõ <code>/flasher</code> để xem danh sách gói build, tải thử &amp; duyệt công khai 1 chạm.',
  '• ⚙️ <b>GitHub Actions CI/Build:</b> Tự báo <b>PASS / FAIL + log lỗi</b> qua Webhook &amp; gõ <code>/actions</code> (hoặc <code>/ci &lt;repo&gt;</code>) để xem nhanh trạng thái, chi tiết step và re-run.',
  '• 🛠️ <b>Báo Commit GitHub:</b> Nhận Webhook GitHub & AI Gemini tóm tắt thay đổi bằng tiếng Việt.',
  '• 🚀 <b>Báo Deploy Dokploy / Vite:</b> Gửi thông báo deploy & link mở Chrome.',
  '• ⏰ <b>Research Website Hàng Ngày (07:00 AM):</b> Quét danh sách web phim/truyện tự động qua Cloudflare Cron.',
  '• 🧠 <b>AI Smart Search:</b> Tìm phim/truyện thông minh (<code>/search</code>, <code>/find</code>, <code>/tim</code>).',
  '• 📥 <b>Media Downloader:</b> Tải video MP4 hoặc album ảnh chap truyện (<code>/dl &lt;url&gt;</code>).',
  '• 🎵 <b>TikTok GetLink:</b> Gửi trực tiếp link TikTok hoặc dùng <code>/getlink &lt;url&gt;</code>.',
  '• 📘 <b>Facebook Video (Public &amp; Private):</b> Gửi trực tiếp link Facebook (Watch, Reel, Group, Share, Story...) hoặc <code>/fb &lt;url&gt;</code>; nạp cookie tài khoản bằng <code>/fbcookie</code> trong chat riêng để tải video private.',
  '• 🎁 <b>Userbot Điểm Danh:</b> Tự động chạy mỗi sáng lúc 08:00 AM qua GitHub Actions Cron.',
  '',
  '🌐 <b>2. QUẢN LÝ WEBSITE:</b>',
  '• <code>/list</code> — Xem danh sách web theo dõi & menu nút bấm',
  '• <code>/add &lt;url&gt;</code> — Thêm web mới',
  '• <code>/del</code> — Xóa web nhanh',
  '• <code>/research</code> — Quét báo cáo ngay',
  '• <code>/ai</code> — Kiểm tra Google Gemini API',
  '• <code>/id</code> | <code>/ping</code>'
].join('\n');

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });
}

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// ----------------------------------------------------
// HTTP Webhook Handlers
// ----------------------------------------------------
async function summarizeCommits(env, commits) {
  const commitDetails = commits.map((c, i) => {
    const shortHash = c.id?.substring(0, 7) || 'unknown';
    const author = c.author?.name || 'Unknown';
    const message = c.message || 'No commit message';
    return `Commit #${i + 1}:\n- Hash: ${shortHash}\n- Tác giả: ${author}\n- Nội dung: ${message}`;
  }).join('\n\n');

  const prompt = `Bạn là một AI trợ lý phát triển phần mềm chuyên nghiệp. Dưới đây là thông tin về các commit mới được push lên repository:
${commitDetails}

Hãy tóm tắt các thay đổi từ các commit trên một cách thông minh, ngắn gọn và súc tích bằng tiếng Việt.
Yêu cầu định dạng kết quả trả về:
1. Viết hoàn toàn bằng tiếng Việt.
2. Sử dụng các emoji phù hợp để trực quan hóa thông tin.
3. Chỉ sử dụng các thẻ HTML được Telegram hỗ trợ: <b>, <i>, <code>, <a>. Tuyệt đối không dùng cú pháp markdown như **, *, [link](url) hay backticks, hãy chuyển đổi chúng hoàn toàn sang các thẻ HTML tương ứng. Nếu tạo link, hãy dùng thẻ <a href="url">text</a>.
4. Đưa ra phần tóm tắt ngắn gọn của các thay đổi chính (ví dụ: sửa lỗi gì, thêm tính năng gì, ảnh hưởng gì).`;

  const res = await callGeminiApi(env, prompt);
  return res.success && res.text ? res.text : null;
}

async function handleGithubWebhook(request, env) {
  const githubEvent = request.headers.get('x-github-event');
  if (githubEvent === 'ping') return jsonResponse({ message: 'pong' });

  const rawBody = await request.text();
  if (!(await verifyGithubSignature(request, rawBody, env))) {
    return jsonResponse({ error: 'Invalid GitHub webhook signature' }, 401);
  }

  let payload = {};
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch (_) {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  if (githubEvent === 'workflow_run') {
    return handleWorkflowRunWebhook(env, payload, jsonResponse);
  }

  const ref = payload.ref || '';
  const branch = ref.replace('refs/heads/', '') || 'unknown-branch';
  const repoName = payload.repository?.name || 'Unknown Repository';
  const repoUrl = payload.repository?.html_url || '';
  const pusherName = payload.pusher?.name || payload.pusher?.username || 'Unknown Pusher';
  const commits = payload.commits || [];

  if (commits.length === 0) return jsonResponse({ message: 'No commits to process' });

  try {
    const summaryText = await summarizeCommits(env, commits);
    let telegramMessage = `🛠️ <b>[Git Push] ${escapeHtml(repoName)}</b>\n`;
    telegramMessage += `🌿 <b>Branch:</b> <code>${escapeHtml(branch)}</code>\n`;
    telegramMessage += `👤 <b>Người đẩy:</b> ${escapeHtml(pusherName)}\n\n`;

    if (summaryText) {
      telegramMessage += `🤖 <b>Tóm tắt thay đổi (AI):</b>\n${summaryText}\n\n`;
    } else {
      telegramMessage += '📝 <b>Danh sách commits:</b>\n';
      commits.forEach((commit) => {
        const shortHash = commit.id?.substring(0, 7) || 'unknown';
        const author = commit.author?.name || 'Unknown';
        const message = commit.message?.split('\n')[0] || 'No commit message';
        const url = commit.url || '';
        telegramMessage += url
          ? `• <a href="${url}">${shortHash}</a> - <b>${escapeHtml(author)}</b>: ${escapeHtml(message)}\n`
          : `• <code>${shortHash}</code> - <b>${escapeHtml(author)}</b>: ${escapeHtml(message)}\n`;
      });
      telegramMessage += '\n';
    }

    if (repoUrl) {
      telegramMessage += `🔗 <a href="${repoUrl}">Xem chi tiết trên Repository</a>`;
    }

    const adminIds = getAdminChatIds(env);
    await Promise.all(adminIds.map((chatId) => sendMessage(env, chatId, telegramMessage, { parse_mode: 'HTML' })));
    return jsonResponse({ success: true, message: 'GitHub push notification sent to Telegram' });
  } catch (error) {
    return jsonResponse({ error: 'Failed to send Telegram notification: ' + error.message }, 500);
  }
}

function handleOpenRedirect(request) {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url') || url.searchParams.get('target') || '';
  if (!targetUrl) return new Response('Missing target URL', { status: 400 });

  const cleanUrl = targetUrl.replace(/^https?:\/\//, '');
  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Mở bằng Google Chrome</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;text-align:center}
.card{background:#1e293b;padding:32px;border-radius:24px;max-width:400px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.1)}
h2{margin-top:0;color:#fff;font-size:1.3rem}p{color:#94a3b8;font-size:.9rem;margin-bottom:24px}
.btn{background:#059669;color:#fff;padding:14px 24px;border-radius:12px;font-weight:600;text-decoration:none;display:block;margin-top:12px;font-size:1rem}
.btn-sec{background:#334155}
</style>
</head>
<body>
<div class="card">
<h2>🚀 Đang mở bằng Google Chrome...</h2>
<p>Tự động chuyển tiếp từ Telegram sang ứng dụng Chrome.</p>
<a id="chromeBtn" class="btn" href="intent://${escapeHtml(cleanUrl)}#Intent;scheme=http;package=com.android.chrome;end">🌐 Mở bằng Google Chrome</a>
<a class="btn btn-sec" href="${escapeHtml(targetUrl)}">🌐 Mở theo cách thông thường</a>
</div>
<script>
const targetUrl=${JSON.stringify(targetUrl)};
const intentUrl=${JSON.stringify(`intent://${cleanUrl}#Intent;scheme=http;package=com.android.chrome;end`)};
window.location.href=/android/i.test(navigator.userAgent)?intentUrl:targetUrl;
</script>
</body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

async function handleViteWebhook(request, env) {
  const body = await request.json().catch(() => ({}));
  const project = body.project || body.name || 'Vite Project';
  const url = body.url || body.message || '';
  if (!url) return jsonResponse({ error: 'Missing url in payload' }, 400);

  try {
    const reqUrl = new URL(request.url);
    const openUrl = `${reqUrl.origin}/open?url=${encodeURIComponent(url)}`;
    const telegramMessage = `🚀 [Vite Local Dev Server]\n\n📌 Dự án: ${project}\n🌐 URL Local: ${url}\n\n🌐 Mở bằng Chrome: ${openUrl}`;
    const inlineKeyboard = {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🌐 Mở bằng Google Chrome', url: openUrl }],
          [{ text: '🔗 Link trực tiếp', url }]
        ]
      }
    };

    const adminIds = getAdminChatIds(env);
    await Promise.all(adminIds.map((chatId) => sendMessage(env, chatId, telegramMessage, inlineKeyboard)));
    return jsonResponse({ success: true, message: 'Vite notification sent to Telegram' });
  } catch (error) {
    return jsonResponse({ error: 'Failed to send Telegram notification: ' + error.message }, 500);
  }
}

// ----------------------------------------------------
// Bot Interactive Helpers
// ----------------------------------------------------
function buildListKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔎 Tìm Phim/Truyện', callback_data: 'act:search_menu' },
          { text: '📥 Tải Media', callback_data: 'act:dl_prompt' },
          { text: '➕ Thêm Web', callback_data: 'act:add_prompt' },
          { text: '🗑️ Xóa Web', callback_data: 'act:del_menu' }
        ],
        [
          { text: '🤖 Kiểm Tra AI', callback_data: 'act:aicheck' },
          { text: '⚡ Quét Báo Cáo Ngay (07:00 AM)', callback_data: 'act:research' }
        ]
      ]
    }
  };
}

async function buildSearchSiteKeyboard(env) {
  const targets = await loadTargets(env);
  const inline_keyboard = [[{ text: '🌐 Tìm kiếm trên TẤT CẢ Web theo dõi', callback_data: 'src_site:all' }]];
  targets.forEach((t) => {
    inline_keyboard.push([{ text: `🔎 Chỉ tìm trên: ${t.name}`, callback_data: `src_site:${t.id}` }]);
  });
  return { reply_markup: { inline_keyboard } };
}

async function buildDeleteKeyboard(env) {
  const targets = await loadTargets(env);
  if (targets.length === 0) return null;
  const inline_keyboard = targets.map((t) => {
    let hostname = t.url;
    try { hostname = new URL(t.url).hostname.replace(/^www\./, ''); } catch (_) {}
    return [{ text: `❌ Xóa: ${t.name} (${hostname})`, callback_data: `del:${t.id}` }];
  });
  if (targets.length > 1) {
    inline_keyboard.push([{ text: '🗑️ Xóa TẤT CẢ website', callback_data: 'del_confirm_all' }]);
  }
  return { reply_markup: { inline_keyboard } };
}

async function runAiCheck(env, chatId) {
  const statusMsg = await sendMessage(env, chatId, '🤖 Đang kiểm tra kết nối tới Google Gemini AI API...', { parse_mode: 'HTML' });
  const testResult = await callGeminiApi(env, 'Hãy trả lời duy nhất câu: "AI Gemini đang hoạt động mượt mà!"');
  await deleteMessage(env, chatId, statusMsg.message_id);

  if (testResult.success) {
    return sendMessage(env, chatId, [
      '✅ <b>KẾT NỐI GEMINI AI HOẠT ĐỘNG BÌNH THƯỜNG!</b>',
      '',
      `🤖 <b>Model đang sử dụng:</b> <code>${escapeHtml(testResult.model)}</code>`,
      '🔑 <b>API Key Status:</b> <code>Đã cấu hình hợp lệ</code>',
      '',
      `💬 <b>Phản hồi thử nghiệm từ AI:</b> <i>"${escapeHtml(testResult.text)}"</i>`
    ].join('\n'), { parse_mode: 'HTML' });
  }
  return sendMessage(env, chatId, [
    '❌ <b>LỖI KẾT NỐI GEMINI AI API!</b>',
    '',
    `⚠️ <b>Chi tiết lỗi:</b> <code>${escapeHtml(testResult.error)}</code>`,
    '',
    '👉 Kiểm tra biến <code>GEMINI_API_KEY</code> trong Cloudflare Worker Secrets.'
  ].join('\n'), { parse_mode: 'HTML' });
}

function parseAddArguments(inputStr) {
  const parts = inputStr.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return null;
  let name = '', url = '', searchKeyword = '';

  if (/^(https?:\/\/|[a-z0-9-]+\.[a-z]{2,})/i.test(parts[0])) {
    url = parts[0];
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try {
      name = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
      name = name.charAt(0).toUpperCase() + name.slice(1);
    } catch (_) { name = parts[0]; }
    searchKeyword = parts.slice(1).join(' ') || `${name} domain moi nhat`;
  } else if (parts.length >= 2) {
    name = parts[0];
    url = parts[1];
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    searchKeyword = parts.slice(2).join(' ') || `${name} domain moi nhat`;
  } else {
    name = parts[0];
    url = 'https://' + parts[0] + (parts[0].includes('.') ? '' : '.com');
    searchKeyword = `${name} domain moi nhat`;
  }
  return { name, url, searchKeyword };
}

async function runAddTarget(env, chatId, inputStr) {
  const parsed = parseAddArguments(inputStr);
  if (!parsed || !parsed.url) {
    return sendMessage(env, chatId, '⚠️ Cú pháp không hợp lệ. Ví dụ:\n• <code>/add https://bit.ly/hh3d</code>\n• <code>/add PhimMoi https://phimmoi.com</code>', { parse_mode: 'HTML' });
  }

  const resolvedUrl = await resolveDestinationUrl(parsed.url);
  let finalName = parsed.name;
  if (!finalName || finalName.toLowerCase() === 'bit' || resolvedUrl !== parsed.url) {
    try {
      const hostname = new URL(resolvedUrl).hostname.replace(/^www\./, '').split('.')[0];
      if (hostname) finalName = hostname.charAt(0).toUpperCase() + hostname.slice(1);
    } catch (_) {}
  }

  const targets = await loadTargets(env);
  const newId = 'web_' + Date.now().toString(36);
  targets.push({
    id: newId,
    name: finalName || parsed.name,
    url: resolvedUrl,
    searchKeyword: parsed.searchKeyword || `${finalName || parsed.name} domain moi nhat`,
    enabled: true
  });
  await saveTargets(env, targets);

  return sendMessage(env, chatId, [
    '✅ <b>Đã thêm website vào danh sách theo dõi thành công!</b>',
    '',
    `📌 <b>Tên:</b> ${escapeHtml(finalName || parsed.name)} (ID: <code>${newId}</code>)`,
    `🌐 <b>URL Gốc / Giải Mã:</b> ${escapeHtml(resolvedUrl)}`,
    `🔍 <b>Từ khóa tìm kiếm mirror:</b> <i>${escapeHtml(parsed.searchKeyword)}</i>`
  ].join('\n'), { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...buildListKeyboard() });
}

async function runTitleSearch(env, chatId, queryStr, siteFilter = null) {
  const targetLabel = siteFilter ? ` trên <b>${escapeHtml(siteFilter)}</b>` : ' trên các web theo dõi';
  const statusMsg = await sendMessage(env, chatId, `🧠 AI đang tìm kiếm: "<b>${escapeHtml(queryStr)}</b>"${targetLabel}...`, { parse_mode: 'HTML' });
  try {
    const searchData = await searchMovieOrManga(env, queryStr, siteFilter);
    await deleteMessage(env, chatId, statusMsg.message_id);

    if (!searchData.results || searchData.results.length === 0) {
      return sendMessage(env, chatId, `⚠️ Không tìm thấy kết quả phù hợp cho "<code>${escapeHtml(queryStr)}</code>"${targetLabel}.`, { parse_mode: 'HTML' });
    }

    const lines = [
      `🔍 <b>Kết quả tìm kiếm cho:</b> "<code>${escapeHtml(queryStr)}</code>"${targetLabel}`,
      `🧠 <b>AI Gemini dự đoán từ khóa:</b> <i>"${escapeHtml(searchData.predictedKeyword)}"</i>`,
      ''
    ];
    const inline_keyboard = [];
    searchData.results.forEach((item, index) => {
      const siteTag = item.siteName ? `[${escapeHtml(item.siteName)}] ` : '';
      lines.push(`<b>${index + 1}. ${siteTag}</b><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a>`);
      if (item.snippet) lines.push(`   <i>${escapeHtml(item.snippet)}</i>`);
      lines.push('');

      const encodedUrl = base64UrlEncode(item.url);
      if (index < 5 && encodedUrl.length < 55) {
        inline_keyboard.push([{ text: `📥 Tải Kết quả ${index + 1} về Telegram`, callback_data: `dl_link:${encodedUrl}` }]);
      }
    });

    return sendMessage(env, chatId, lines.join('\n').slice(0, 4000), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined
    });
  } catch (_) {
    await deleteMessage(env, chatId, statusMsg.message_id);
    return sendMessage(env, chatId, '❌ Lỗi trong quá trình tìm kiếm phim/truyện.');
  }
}

function extractTikTokUrl(text) {
  for (const candidate of String(text || '').split(/\s+/)) {
    const cleanUrl = candidate.replace(/[),.;!?]+$/, '');
    if (isTikTokUrl(cleanUrl)) return cleanUrl;
  }
  return null;
}

// ----------------------------------------------------
// VPS Manager 1-Tap Telegram Approval (internal API)
// ----------------------------------------------------
const VPS_AUTH_PREFIX = 'vps_auth:';
const VPS_AUTH_TTL_SEC = 180;

function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  return diff === 0;
}

function verifyInternalSecret(request, env) {
  const expected = String(env.VPS_AUTH_SECRET || '').trim();
  if (!expected) return false;
  const provided = request.headers.get('x-internal-secret') || '';
  return timingSafeEqualStr(provided, expected);
}

function formatVnNow() {
  return new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

async function handleVpsAuthRequest(request, env) {
  if (!verifyInternalSecret(request, env)) {
    return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const requestId = String(body.requestId || '').trim();
  const code = String(body.code || '').trim();
  const ip = String(body.ip || 'Không rõ').trim();
  const device = String(body.device || 'Trình duyệt').trim();
  const timeStr = String(body.timeStr || formatVnNow()).trim();
  const appName = String(body.appName || 'VPS Manager').trim();
  const domain = String(body.domain || 'vps.aiths.cloud').trim();
  const revokeTarget = String(body.revokeTarget || 'vps').trim() === 'suite' ? 'suite' : 'vps';

  if (!requestId || !/^[a-zA-Z0-9_-]{8,48}$/.test(requestId)) {
    return jsonResponse({ ok: false, error: 'Invalid requestId' }, 400);
  }
  const adminIds = getAdminChatIds(env);
  if (adminIds.length === 0) {
    return jsonResponse({ ok: false, error: 'ADMIN_CHAT_IDS chưa được cấu hình trên bot-prj' }, 500);
  }

  const text = [
    `🔐 <b>Yêu cầu đăng nhập ${escapeHtml(appName)}</b>`,
    `<code>${escapeHtml(domain)}</code>`,
    '',
    `• Mã đối chiếu: <code>${escapeHtml(code)}</code>`,
    `• Thiết bị: <b>${escapeHtml(device)}</b>`,
    `• Địa chỉ IP: <code>${escapeHtml(ip)}</code>`,
    `• Thời gian: ${escapeHtml(timeStr)}`,
    '',
    '<i>Hết hạn sau 3 phút. Chỉ bấm Duyệt nếu đúng mã trên trình duyệt của bạn.</i>'
  ].join('\n');

  const reply_markup = {
    inline_keyboard: [
      [
        { text: '✅ Duyệt đăng nhập', callback_data: `vps_ok:${requestId}` },
        { text: '❌ Từ chối', callback_data: `vps_no:${requestId}` }
      ]
    ]
  };

  const sentMessages = [];
  for (const chatId of adminIds) {
    try {
      const msg = await sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup });
      if (msg?.message_id) sentMessages.push({ chatId: String(chatId), messageId: msg.message_id });
    } catch (err) {
      console.error('[vps-auth] sendMessage failed:', chatId, err?.message || err);
    }
  }
  if (sentMessages.length === 0) {
    return jsonResponse({ ok: false, error: 'Không gửi được tin nhắn tới Telegram' }, 502);
  }

  await env.BOT_KV.put(
    VPS_AUTH_PREFIX + requestId,
    JSON.stringify({
      status: 'pending',
      code,
      ip,
      device,
      timeStr,
      appName,
      domain,
      revokeTarget,
      messages: sentMessages,
      createdAt: Date.now()
    }),
    { expirationTtl: VPS_AUTH_TTL_SEC }
  );

  return jsonResponse({ ok: true, requestId, expiresInSec: VPS_AUTH_TTL_SEC });
}

async function handleVpsAuthStatus(request, env) {
  if (!verifyInternalSecret(request, env)) {
    return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
  }
  const url = new URL(request.url);
  const requestId = String(url.searchParams.get('id') || '').trim();
  const consume = url.searchParams.get('consume') === '1';
  if (!requestId) return jsonResponse({ status: 'expired' });

  const key = VPS_AUTH_PREFIX + requestId;
  const rec = await env.BOT_KV.get(key, { type: 'json' });
  if (!rec) return jsonResponse({ status: 'expired' });

  if (rec.status === 'approved' && consume) {
    await env.BOT_KV.delete(key);
  } else if (rec.status === 'rejected' && consume) {
    await env.BOT_KV.delete(key);
  }
  return jsonResponse({
    status: rec.status,
    approvedBy: rec.approvedBy || null,
    approvedAt: rec.approvedAt || null
  });
}

async function handleVpsApprovalCallback(env, cb, action, requestId) {
  const chatId = String(cb.message?.chat?.id || '');
  const adminIds = getAdminChatIds(env);
  if (!adminIds.includes(chatId)) {
    return answerCallbackQuery(env, cb.id, '⛔ Bạn không có quyền duyệt đăng nhập này.', { show_alert: true });
  }

  const key = VPS_AUTH_PREFIX + requestId;
  const rec = await env.BOT_KV.get(key, { type: 'json' });
  if (!rec) {
    await answerCallbackQuery(env, cb.id, '⏳ Yêu cầu đã hết hạn hoặc đã xử lý.', { show_alert: true });
    if (cb.message?.message_id) {
      await editMessageText(env, chatId, cb.message.message_id, '⏳ <b>Yêu cầu đăng nhập VPS Manager đã hết hạn.</b>', {
        parse_mode: 'HTML'
      }).catch(() => {});
    }
    return;
  }
  if (rec.status !== 'pending') {
    return answerCallbackQuery(env, cb.id, 'ℹ️ Yêu cầu này đã được xử lý trước đó.');
  }

  const approved = action === 'ok';
  const nextStatus = approved ? 'approved' : 'rejected';
  const nowStr = formatVnNow();
  await env.BOT_KV.put(
    key,
    JSON.stringify({ ...rec, status: nextStatus, approvedBy: chatId, approvedAt: Date.now() }),
    { expirationTtl: 90 }
  );

  await answerCallbackQuery(env, cb.id, approved ? '✅ Đã duyệt đăng nhập!' : '❌ Đã từ chối đăng nhập!');

  const recDomain = String(rec.domain || 'vps.aiths.cloud');
  const revokeCb = rec.revokeTarget === 'suite' ? 'suite_revoke_all' : 'vps_revoke_all';
  const updatedText = approved
    ? [
        `✅ <b>ĐÃ DUYỆT ĐĂNG NHẬP — ${escapeHtml(recDomain)}</b>`,
        '',
        `• Mã đối chiếu: <code>${escapeHtml(rec.code)}</code>`,
        `• Thiết bị: <b>${escapeHtml(rec.device)}</b>`,
        `• IP: <code>${escapeHtml(rec.ip)}</code>`,
        `• Duyệt lúc: ${escapeHtml(nowStr)}`
      ].join('\n')
    : [
        `❌ <b>ĐÃ TỪ CHỐI ĐĂNG NHẬP — ${escapeHtml(recDomain)}</b>`,
        '',
        `• Mã đối chiếu: <code>${escapeHtml(rec.code)}</code>`,
        `• Thiết bị: <b>${escapeHtml(rec.device)}</b>`,
        `• IP: <code>${escapeHtml(rec.ip)}</code>`,
        `• Từ chối lúc: ${escapeHtml(nowStr)}`
      ].join('\n');

  const extra = approved
    ? {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🚪 Đăng xuất tất cả thiết bị', callback_data: revokeCb }]]
        }
      }
    : { parse_mode: 'HTML' };

  const targets = Array.isArray(rec.messages) && rec.messages.length
    ? rec.messages
    : [{ chatId, messageId: cb.message?.message_id }];

  await Promise.all(
    targets
      .filter((m) => m?.chatId && m?.messageId)
      .map((m) => editMessageText(env, m.chatId, m.messageId, updatedText, extra).catch(() => {}))
  );
}

async function handleVpsRevokeAllCallback(env, cb, target = 'vps') {
  const chatId = String(cb.message?.chat?.id || '');
  const adminIds = getAdminChatIds(env);
  if (!adminIds.includes(chatId)) {
    return answerCallbackQuery(env, cb.id, '⛔ Không có quyền thực hiện.', { show_alert: true });
  }
  const isSuite = target === 'suite';
  const endpoint = isSuite
    ? `${String(env.TG_AUTH_INTERNAL_URL || 'http://tg-auth:8080').replace(/\/$/, '')}/__tg_auth/internal/revoke-all`
    : `${String(env.VPS_MANAGER_INTERNAL_URL || 'http://vps-manager:8080').replace(/\/$/, '')}/api/internal/revoke-all`;
  const targetLabel = isSuite ? 'status / n8n / files .aiths.cloud' : 'vps.aiths.cloud';
  const secret = String(env.VPS_AUTH_SECRET || '').trim();
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'x-internal-secret': secret }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await answerCallbackQuery(env, cb.id, '🚪 Đã đăng xuất toàn bộ thiết bị!', { show_alert: true });
    if (cb.message?.message_id) {
      await editMessageReplyMarkup(env, chatId, cb.message.message_id, { inline_keyboard: [] }).catch(() => {});
    }
    await sendMessage(env, chatId, `🚪 <b>Đã thu hồi toàn bộ phiên đăng nhập trên ${escapeHtml(targetLabel)}</b> lúc ${escapeHtml(formatVnNow())}.`, {
      parse_mode: 'HTML'
    });
  } catch (err) {
    await answerCallbackQuery(env, cb.id, `❌ Không gọi được máy chủ: ${err?.message || err}`, { show_alert: true });
  }
}

// ----------------------------------------------------
// Admin Hub 1-Tap Telegram Approval & Login Alerts
// ----------------------------------------------------
function getPrivateAdminChatIds(env) {
  return getAdminChatIds(env).filter((id) => /^\d+$/.test(id));
}

async function handleAdminHubNotify(request, env) {
  const expected = String(env.INTERNAL_AUTH_SECRET || '').trim();
  const provided = request.headers.get('x-internal-secret') || '';
  if (!expected || !timingSafeEqualStr(provided, expected)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== 'object') {
    return jsonResponse({ error: 'Invalid payload' }, 400);
  }

  const privateAdminIds = getPrivateAdminChatIds(env);
  if (privateAdminIds.length === 0) {
    return jsonResponse({ error: 'No private ADMIN_CHAT_IDS configured' }, 500);
  }

  const timeStr = escapeHtml(
    payload.timeLabel ||
      new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
  );
  const ip = escapeHtml(payload.ip || 'Không rõ');
  const location = escapeHtml(payload.location || 'Không rõ');
  const ua = escapeHtml(String(payload.userAgent || 'Không rõ').slice(0, 140));

  let text = '';
  let replyMarkup;

  if (payload.type === 'challenge') {
    const challengeId = String(payload.challengeId || '').trim();
    const otp = escapeHtml(String(payload.otp || '').trim());
    if (!/^[a-f0-9-]{16,64}$/i.test(challengeId) || !/^\d{6}$/.test(otp)) {
      return jsonResponse({ error: 'Invalid challenge parameters' }, 400);
    }
    text = [
      '🔐 <b>Yêu cầu đăng nhập admin.aiths.cloud</b>',
      '',
      `🔑 <b>Mã OTP (hiệu lực 3 phút):</b> <code>${otp}</code>`,
      '',
      `🌐 <b>IP:</b> <code>${ip}</code>`,
      `📍 <b>Vị trí:</b> ${location}`,
      `💻 <b>Thiết bị:</b> ${ua}`,
      `🕒 <b>Thời gian:</b> ${timeStr}`,
      '',
      '<i>Bấm nút bên dưới để duyệt 1 chạm hoặc nhập mã 6 số trên trình duyệt.</i>'
    ].join('\n');
    replyMarkup = {
      inline_keyboard: [[
        { text: '✅ Duyệt đăng nhập', callback_data: `adm:ok:${challengeId}` },
        { text: '❌ Từ chối', callback_data: `adm:no:${challengeId}` }
      ]]
    };
  } else if (payload.type === 'alert') {
    const method = escapeHtml(payload.method || 'Không rõ');
    text = [
      '🛡️ <b>Đăng nhập thành công — admin.aiths.cloud</b>',
      '',
      `🔓 <b>Phương thức:</b> ${method}`,
      `🌐 <b>IP:</b> <code>${ip}</code>`,
      `📍 <b>Vị trí:</b> ${location}`,
      `💻 <b>Thiết bị:</b> ${ua}`,
      `🕒 <b>Thời gian:</b> ${timeStr}`,
      '',
      '<i>Nếu không phải bạn, bấm nút bên dưới ngay lập tức để khóa tất cả phiên.</i>'
    ].join('\n');
    replyMarkup = {
      inline_keyboard: [[
        { text: '🚨 Đăng xuất tất cả thiết bị', callback_data: 'adm:revoke_all' }
      ]]
    };
  } else {
    return jsonResponse({ error: 'Unsupported notification type' }, 400);
  }

  const results = await Promise.allSettled(
    privateAdminIds.map((chatId) =>
      sendMessage(env, chatId, text, {
        parse_mode: 'HTML',
        reply_markup: replyMarkup
      })
    )
  );
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length === privateAdminIds.length) {
    return jsonResponse(
      { error: failed[0]?.reason?.message || 'Failed to deliver Telegram message' },
      502
    );
  }
  return jsonResponse({ ok: true, delivered: privateAdminIds.length - failed.length });
}

async function handleAdminHubCallback(env, cb, data) {
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const fromId = cb.from?.id;

  const match = data.match(/^adm:(ok|no):([a-f0-9-]{16,64})$/i);
  const privateAdminIds = getPrivateAdminChatIds(env);
  const isPrivateDm = cb.message?.chat?.type === 'private';
  const allowed =
    isPrivateDm &&
    privateAdminIds.includes(String(fromId || '')) &&
    privateAdminIds.includes(String(chatId || ''));
  if (!allowed) {
    await answerCallbackQuery(env, cb.id, 'Chỉ chủ sở hữu trong chat riêng tư mới được xác nhận.', { show_alert: true });
    return;
  }
  if (!env.ADMIN_HUB || !env.INTERNAL_AUTH_SECRET) {
    await answerCallbackQuery(env, cb.id, 'Chưa kết nối ADMIN_HUB.', { show_alert: true });
    return;
  }

  const action = data === 'adm:revoke_all' ? 'revoke_all' : match[1] === 'ok' ? 'approve' : 'deny';
  const challengeId = data === 'adm:revoke_all' ? null : match[2];
  const nowVn = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

  try {
    const res = await env.ADMIN_HUB.fetch('https://admin-hub.internal/internal/telegram/decision', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-internal-secret': env.INTERNAL_AUTH_SECRET
      },
      body: JSON.stringify({
        action,
        challengeId,
        telegramUserId: String(fromId)
      })
    });
    const resp = await res.json().catch(() => null);
    if (!res.ok || !resp || resp.ok !== true) {
      const msg = (resp && resp.error) || (res.status >= 300 && res.status < 400
        ? `Bị chặn bởi Cloudflare Access (HTTP ${res.status}).`
        : `Yêu cầu thất bại hoặc hết hạn (HTTP ${res.status}).`);
      await answerCallbackQuery(env, cb.id, msg, { show_alert: true });
      if (action !== 'revoke_all' && messageId && (res.status === 409 || res.status === 410)) {
        await editMessageReplyMarkup(env, chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      }
      return;
    }

    if (action === 'approve') {
      await answerCallbackQuery(env, cb.id, '✅ Đã duyệt đăng nhập!');
      if (messageId) {
        await editMessageText(
          env,
          chatId,
          messageId,
          `✅ <b>Đã duyệt đăng nhập admin.aiths.cloud</b>\n🕒 ${escapeHtml(nowVn)}`,
          { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }
        );
      }
    } else if (action === 'deny') {
      await answerCallbackQuery(env, cb.id, '❌ Đã từ chối đăng nhập.');
      if (messageId) {
        await editMessageText(
          env,
          chatId,
          messageId,
          `❌ <b>Đã từ chối yêu cầu đăng nhập admin.aiths.cloud</b>\n🕒 ${escapeHtml(nowVn)}`,
          { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }
        );
      }
    } else {
      const revoked = Number(resp.revoked || 0);
      await answerCallbackQuery(env, cb.id, `🚨 Đã đăng xuất ${revoked} phiên!`, { show_alert: true });
      if (messageId) {
        await editMessageReplyMarkup(env, chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      }
      await sendMessage(
        env,
        chatId,
        `🚨 <b>Đã thu hồi toàn bộ phiên đăng nhập admin.aiths.cloud</b> (${revoked} phiên)\n🕒 ${escapeHtml(nowVn)}`,
        { parse_mode: 'HTML' }
      );
    }
  } catch (error) {
    await answerCallbackQuery(env, cb.id, 'Lỗi kết nối ADMIN_HUB: ' + (error?.message || 'Unknown'), { show_alert: true });
  }
}

// ----------------------------------------------------
// Telegram Update Router
// ----------------------------------------------------
async function handleCallbackQuery(env, cb) {
  const data = String(cb.data || '');
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;

  if (data.startsWith('agy:')) {
    return handleAgyCallback(env, cb);
  }

  if (data.startsWith('fl:')) {
    return handleFlasherCallback(env, cb);
  }

  if (data.startsWith('gha:')) {
    return handleActionsCallback(env, cb);
  }

  if (data.startsWith('fb:')) {
    return handleFacebookCallback(env, cb);
  }

  if (data === 'adm:revoke_all' || /^adm:(ok|no):([a-f0-9-]{16,64})$/i.test(data)) {
    return handleAdminHubCallback(env, cb, data);
  }

  if (data.startsWith('vps_ok:')) {
    return handleVpsApprovalCallback(env, cb, 'ok', data.slice('vps_ok:'.length));
  }
  if (data.startsWith('vps_no:')) {
    return handleVpsApprovalCallback(env, cb, 'no', data.slice('vps_no:'.length));
  }
  if (data === 'vps_revoke_all') {
    return handleVpsRevokeAllCallback(env, cb, 'vps');
  }
  if (data === 'suite_revoke_all') {
    return handleVpsRevokeAllCallback(env, cb, 'suite');
  }

  if (data === 'act:aicheck') {
    await answerCallbackQuery(env, cb.id);
    return runAiCheck(env, chatId);
  }
  if (data === 'act:research') {
    await answerCallbackQuery(env, cb.id, '🔎 Đang tiến hành quét...');
    await sendMessage(env, chatId, '🔎 Đang tiến hành quét và nghiên cứu các website trong danh sách...');
    return runWebsiteResearch(env, [String(chatId)]);
  }
  if (data === 'act:dl_prompt') {
    await answerCallbackQuery(env, cb.id);
    return sendMessage(env, chatId, DOWNLOAD_INPUT_PROMPT, {
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Dán link phim/truyện vào đây...' }
    });
  }
  if (data === 'act:search_menu') {
    await answerCallbackQuery(env, cb.id);
    return sendMessage(env, chatId, '🔍 <b>Chọn trang web bạn muốn tìm kiếm hoặc nhập từ khóa:</b>', {
      parse_mode: 'HTML',
      ...(await buildSearchSiteKeyboard(env))
    });
  }
  if (data === 'act:add_prompt') {
    await answerCallbackQuery(env, cb.id);
    return sendMessage(env, chatId, ADD_INPUT_PROMPT, {
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Ví dụ: https://phimmoi.com' }
    });
  }
  if (data === 'act:del_menu') {
    await answerCallbackQuery(env, cb.id);
    const kb = await buildDeleteKeyboard(env);
    if (!kb) return sendMessage(env, chatId, '⚠️ Danh sách theo dõi hiện đang trống.');
    return sendMessage(env, chatId, '🗑️ <b>Bấm vào nút bên dưới để chọn website cần xóa:</b>', { parse_mode: 'HTML', ...kb });
  }
  if (data.startsWith('dl_link:')) {
    await answerCallbackQuery(env, cb.id, '⏬ Đang tải media về Telegram...');
    try {
      const rawUrl = base64UrlDecode(data.slice('dl_link:'.length));
      return processAndSendMedia(env, chatId, rawUrl);
    } catch (_) {
      return sendMessage(env, chatId, '❌ Link tải không hợp lệ.');
    }
  }
  if (data.startsWith('src_site:')) {
    const siteId = data.slice('src_site:'.length);
    await answerCallbackQuery(env, cb.id);
    if (siteId === 'all') {
      return sendMessage(env, chatId, SEARCH_TITLE_PROMPT, {
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Ví dụ: tiên nghịch' }
      });
    }
    const targets = await loadTargets(env);
    const target = targets.find((t) => t.id === siteId);
    const siteName = target ? target.name : siteId;
    return sendMessage(env, chatId, `🔍 <b>[${escapeHtml(siteName)}]</b> Nhập tên phim hoặc truyện cần tìm trên trang này:`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: `Tìm trên ${siteName}...` }
    });
  }
  if (data.startsWith('del:')) {
    const targetId = data.slice('del:'.length);
    let targets = await loadTargets(env);
    const found = targets.find((t) => t.id === targetId);
    if (!found) return answerCallbackQuery(env, cb.id, '⚠️ Website này đã bị xóa trước đó.', { show_alert: true });
    targets = targets.filter((t) => t.id !== targetId);
    await saveTargets(env, targets);
    await answerCallbackQuery(env, cb.id, `✅ Đã xóa ${found.name}!`);
    const updatedKb = await buildDeleteKeyboard(env);
    if (updatedKb) return editMessageReplyMarkup(env, chatId, messageId, updatedKb.reply_markup).catch(() => {});
    return editMessageText(env, chatId, messageId, '✅ Tất cả website đã được xóa khỏi danh sách theo dõi.', { parse_mode: 'HTML' }).catch(() => {});
  }
  if (data === 'del_confirm_all') {
    await answerCallbackQuery(env, cb.id);
    return editMessageText(env, chatId, messageId, '⚠️ <b>XÁC NHẬN:</b> Bạn có chắc chắn muốn XÓA TẤT CẢ website không?', {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: '✅ Đồng ý xóa hết', callback_data: 'del_all_yes' }, { text: '❌ Hủy', callback_data: 'del_all_no' }]] }
    });
  }
  if (data === 'del_all_yes') {
    await saveTargets(env, []);
    await answerCallbackQuery(env, cb.id, 'Đã xóa tất cả!', { show_alert: true });
    return editMessageText(env, chatId, messageId, '🗑️ <b>Đã xóa toàn bộ danh sách website theo dõi.</b>', { parse_mode: 'HTML' });
  }
  if (data === 'del_all_no') {
    await answerCallbackQuery(env, cb.id, 'Đã hủy');
    const kb = await buildDeleteKeyboard(env);
    if (kb) return editMessageText(env, chatId, messageId, '🗑️ <b>Bấm vào nút bên dưới để chọn website cần xóa:</b>', { parse_mode: 'HTML', ...kb });
    return editMessageText(env, chatId, messageId, '⚠️ Danh sách theo dõi trống.');
  }
  await answerCallbackQuery(env, cb.id);
}

async function handleMessage(env, msg) {
  const chatId = msg.chat?.id;
  const fromId = msg.from?.id;
  const text = String(msg.text || msg.caption || '').trim();
  const hasMedia = Boolean((Array.isArray(msg.photo) && msg.photo.length > 0) || msg.document);
  if (!chatId || (!text && !hasMedia)) return;

  if (text.startsWith('/')) {
    const firstWs = text.search(/\s/);
    const cmd = (firstWs === -1 ? text : text.slice(0, firstWs)).slice(1).split('@')[0].toLowerCase();
    const arg = firstWs === -1 ? '' : text.slice(firstWs + 1).trim();

    if (cmd === 'start' || cmd === 'help') {
      return sendMessage(env, chatId, HELP_TEXT, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '📱 Mở Antigravity Mini App (Live 2 TK)', web_app: { url: getMiniAppUrl(env) } }],
            [{ text: '🔗 Mở Mini App Rút Gọn Link (go.aiths.cloud)', web_app: { url: `${GO_SHORTENER_URL}/mini` } }]
          ]
        }
      });
    }
    if (cmd === 'agy') {
      return handleAgyCommand(env, chatId, arg, msg);
    }
    if (cmd === 'agy1') {
      return handleAgyDirectAccountCommand(env, chatId, 'acc1', arg, msg);
    }
    if (cmd === 'agy2') {
      return handleAgyDirectAccountCommand(env, chatId, 'acc2', arg, msg);
    }
    if (cmd === 'flasher') {
      return handleFlasherCommand(env, chatId);
    }
    if (cmd === 'actions' || cmd === 'ci' || cmd === 'gha') {
      return handleActionsCommand(env, chatId, arg);
    }
    if (cmd === 'go' || cmd === 'short' || cmd === 'rutgon') {
      const adminIds = getAdminChatIds(env);
      if (!adminIds.includes(String(chatId))) {
        return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được dùng tính năng rút gọn link.');
      }
      const miniKb = {
        inline_keyboard: [[{ text: '🔗 Mở Mini App Rút Gọn Link', web_app: { url: `${GO_SHORTENER_URL}/mini` } }]]
      };
      if (!arg) {
        return sendMessage(env, chatId, [
          '🔗 <b>AITHS Go · Rút gọn link & QR</b>',
          '',
          '• Bấm nút bên dưới để mở <b>Mini App</b> quản lý toàn bộ link, đổi đích, tạo QR và xem lượt bấm.',
          '• Hoặc tạo nhanh ngay trong chat: <code>/go https://... [slug]</code>'
        ].join('\n'), { parse_mode: 'HTML', reply_markup: miniKb });
      }
      const parts = arg.split(/\s+/);
      const rawUrl = parts[0];
      const customSlug = parts[1] || '';
      const note = parts.slice(2).join(' ');
      try {
        const res = await fetch(`${GO_SHORTENER_URL}/api/links`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-go-secret': String(env.VPS_AUTH_SECRET || '').trim()
          },
          body: JSON.stringify({ url: rawUrl, slug: customSlug, note })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          return sendMessage(env, chatId, `❌ Không tạo được link: <code>${escapeHtml(data.error || `HTTP ${res.status}`)}</code>`, {
            parse_mode: 'HTML',
            reply_markup: miniKb
          });
        }
        return sendMessage(env, chatId, [
          '✅ <b>Đã tạo link rút gọn thành công!</b>',
          '',
          `• 🔗 Link ngắn: <code>${escapeHtml(data.item.shortUrl)}</code>`,
          `• 🎯 Link đích: ${escapeHtml(data.item.url)}`,
          note ? `• 📝 Ghi chú: ${escapeHtml(note)}` : ''
        ].filter(Boolean).join('\n'), {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: miniKb
        });
      } catch (err) {
        return sendMessage(env, chatId, `❌ Lỗi kết nối go.aiths.cloud: <code>${escapeHtml(err?.message || err)}</code>`, {
          parse_mode: 'HTML',
          reply_markup: miniKb
        });
      }
    }
    if (cmd === 'ping') return sendMessage(env, chatId, '🏓 Pong! Bot đang hoạt động trên Cloudflare Workers.');
    if (cmd === 'id') {
      const adminIds = getAdminChatIds(env);
      const status = adminIds.includes(String(chatId))
        ? '✅ Chat ID này đã có trong ADMIN_CHAT_IDS.'
        : '⚠️ Chat ID này chưa có trong ADMIN_CHAT_IDS.';
      return sendMessage(env, chatId, [
        '🆔 <b>Telegram Chat ID Information</b>',
        '',
        'Chat ID: <code>' + escapeHtml(chatId) + '</code>',
        'User ID: <code>' + escapeHtml(fromId) + '</code>',
        '',
        status
      ].join('\n'), { parse_mode: 'HTML' });
    }
    if (cmd === 'ai' || cmd === 'aicheck') return runAiCheck(env, chatId);
    if (cmd === 'checkin' || cmd === 'diemdanh') {
      return sendMessage(env, chatId, [
        '🎁 <b>Điểm danh Userbot tự động</b>',
        '',
        'Tính năng Userbot GramJS đã được chuyển sang chạy tự động bằng <b>GitHub Actions Cron</b> lúc 08:00 AM hàng ngày (miễn phí).',
        '👉 Bạn cũng có thể bấm chạy thủ công bất kỳ lúc nào trong tab <b>Actions → Daily Userbot Check-in</b> trên repo <code>aiThss/bot_prj</code>.'
      ].join('\n'), { parse_mode: 'HTML' });
    }
    if (cmd === 'apk' || cmd === 'getapk') {
      if (env.APK_DOWNLOAD_URL) {
        return sendMessage(env, chatId, `📱 <b>TikDownloader APK</b>\n\n📥 <a href="${escapeHtml(env.APK_DOWNLOAD_URL)}">Tải file cài đặt APK tại đây</a>`, { parse_mode: 'HTML' });
      }
      return sendMessage(env, chatId, '⚠️ Bot đang chạy trên Cloudflare Workers nên không đọc được file APK local. Hãy thiết lập biến <code>APK_DOWNLOAD_URL</code> nếu muốn gửi link tải.', { parse_mode: 'HTML' });
    }
    if (cmd === 'research') {
      await sendMessage(env, chatId, '🔎 Đang tiến hành quét và nghiên cứu các website trong danh sách...');
      return runWebsiteResearch(env, [String(chatId)]);
    }
    if (cmd === 'dl' || cmd === 'download' || cmd === 'tai') {
      if (!arg) {
        return sendMessage(env, chatId, DOWNLOAD_INPUT_PROMPT, {
          reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Ví dụ: https://fb.watch/... hoặc https://hh3dvip.net/tap-85' }
        });
      }
      if (isTikTokUrl(arg)) return processAndSendTikTok(env, chatId, arg);
      if (isFacebookUrl(arg)) return processAndSendFacebook(env, chatId, arg, { fromId });
      return processAndSendMedia(env, chatId, arg);
    }
    if (cmd === 'fb' || cmd === 'facebook') {
      return handleFacebookCommand(env, chatId, arg, msg);
    }
    if (cmd === 'fbcookie' || cmd === 'fbcookies') {
      return handleFacebookCookieCommand(env, chatId, arg, msg);
    }
    if (cmd === 'getlink') {
      if (!arg) {
        return sendMessage(env, chatId, GETLINK_INPUT_PROMPT, {
          reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Ví dụ: link TikTok hoặc Facebook video...' }
        });
      }
      if (isTikTokUrl(arg)) return processAndSendTikTok(env, chatId, arg);
      if (isFacebookUrl(arg)) return processAndSendFacebook(env, chatId, arg, { fromId });
      return sendMessage(env, chatId, '⚠️ Lệnh /getlink chỉ nhận link TikTok hoặc Facebook.');
    }
    if (cmd === 'search' || cmd === 'find' || cmd === 'tim') {
      if (arg) {
        const parts = arg.split(/\s+/);
        const targets = await loadTargets(env);
        const matched = targets.find((t) => t.id.toLowerCase() === parts[0].toLowerCase() || t.name.toLowerCase() === parts[0].toLowerCase());
        if (matched && parts.length > 1) return runTitleSearch(env, chatId, parts.slice(1).join(' '), matched.name);
        return runTitleSearch(env, chatId, arg, null);
      }
      return sendMessage(env, chatId, '🔍 <b>Chọn trang web bạn muốn tìm kiếm hoặc nhập từ khóa bên dưới:</b>', {
        parse_mode: 'HTML',
        ...(await buildSearchSiteKeyboard(env))
      });
    }
    if (cmd === 'list' || cmd === 'targets') {
      const targets = await loadTargets(env);
      if (targets.length === 0) {
        return sendMessage(env, chatId, '⚠️ Danh sách theo dõi hiện đang trống. Gõ <code>/add https://domain.com</code> hoặc bấm nút bên dưới.', {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '➕ Thêm Web Mới', callback_data: 'act:add_prompt' }]] }
        });
      }
      const lines = ['🌐 <b>Danh sách website đang theo dõi:</b>', ''];
      targets.forEach((t, i) => {
        lines.push(`${i + 1}. <b>${escapeHtml(t.name)}</b> (ID: <code>${escapeHtml(t.id)}</code>)`);
        lines.push(`   • URL: ${escapeHtml(t.url)}`);
        if (t.searchKeyword) lines.push(`   • Từ khóa tìm kiếm mirror: <i>${escapeHtml(t.searchKeyword)}</i>`);
        lines.push('');
      });
      return sendMessage(env, chatId, lines.join('\n'), { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...buildListKeyboard() });
    }
    if (cmd === 'add' || cmd === 'addtarget') {
      if (arg) return runAddTarget(env, chatId, arg);
      return sendMessage(env, chatId, ADD_INPUT_PROMPT, {
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Ví dụ: https://phimmoi.com' }
      });
    }
    if (cmd === 'del' || cmd === 'deltarget') {
      if (arg) {
        let targets = await loadTargets(env);
        const initialLen = targets.length;
        targets = targets.filter((t) => t.id !== arg && t.name.toLowerCase() !== arg.toLowerCase());
        if (targets.length === initialLen) return sendMessage(env, chatId, `⚠️ Không tìm thấy website nào khớp với "${escapeHtml(arg)}".`);
        await saveTargets(env, targets);
        return sendMessage(env, chatId, '✅ Đã xóa website khỏi danh sách theo dõi thành công!');
      }
      const kb = await buildDeleteKeyboard(env);
      if (!kb) return sendMessage(env, chatId, '⚠️ Danh sách theo dõi hiện đang trống.');
      return sendMessage(env, chatId, '🗑️ <b>Bấm vào nút bên dưới để chọn website cần xóa:</b>', { parse_mode: 'HTML', ...kb });
    }
    return;
  }

  // Reply-to-continue for Antigravity /agy messages
  if (await handleAgyReply(env, msg)) return;

  // ForceReply & Auto TikTok / Facebook Share
  const replyText = String(msg.reply_to_message?.text || '').trim();
  if (replyText === FB_COOKIE_INPUT_PROMPT) return handleFacebookCookieReply(env, msg);
  if (replyText === FB_INPUT_PROMPT) return processAndSendFacebook(env, chatId, text, { fromId });
  if (replyText === ADD_INPUT_PROMPT) return runAddTarget(env, chatId, text);
  if (replyText === DOWNLOAD_INPUT_PROMPT) {
    if (isTikTokUrl(text)) return processAndSendTikTok(env, chatId, text);
    if (isFacebookUrl(text)) return processAndSendFacebook(env, chatId, text, { fromId });
    return processAndSendMedia(env, chatId, text);
  }
  if (!replyText) {
    const sharedTikTokUrl = extractTikTokUrl(text);
    if (sharedTikTokUrl) return processAndSendTikTok(env, chatId, sharedTikTokUrl);
    const sharedFbUrl = extractFacebookUrl(text, msg.entities || msg.caption_entities || []);
    if (sharedFbUrl) return processAndSendFacebook(env, chatId, sharedFbUrl, { fromId });
  }
  if (replyText === GETLINK_INPUT_PROMPT) {
    if (isTikTokUrl(text)) return processAndSendTikTok(env, chatId, text);
    if (isFacebookUrl(text)) return processAndSendFacebook(env, chatId, text, { fromId });
    return sendMessage(env, chatId, '⚠️ Link này không phải link TikTok hoặc Facebook hợp lệ.');
  }
  if (replyText === SEARCH_TITLE_PROMPT) return runTitleSearch(env, chatId, text, null);
  if (/🔍\s*\[(.*?)\]\s*Nhập tên phim hoặc truyện cần tìm/i.test(replyText)) {
    const m = replyText.match(/🔍\s*\[(.*?)\]/);
    return runTitleSearch(env, chatId, text, m ? m[1] : null);
  }
}

async function handleTelegramUpdate(env, update) {
  try {
    if (update.callback_query) await handleCallbackQuery(env, update.callback_query);
    else if (update.message) await handleMessage(env, update.message);
  } catch (error) {
    console.error('Telegram update error:', error);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      return jsonResponse({ status: 'ok', service: 'bot_prj', runtime: 'cloudflare-workers' });
    }
    if (request.method === 'GET' && pathname === '/open') {
      return handleOpenRedirect(request);
    }
    if (pathname === '/agy-app' || pathname === '/agy-app/' || pathname.startsWith('/api/agy/')) {
      const miniRes = await handleAgyMiniAppRequest(request, env);
      if (miniRes) return miniRes;
    }
    if (request.method === 'POST' && pathname === '/webhook/github') {
      return handleGithubWebhook(request, env);
    }
    if (request.method === 'POST' && pathname === '/webhook/dokploy') {
      return handleDokployWebhook(request, env, jsonResponse);
    }
    if (request.method === 'POST' && pathname === '/webhook/vite') {
      return handleViteWebhook(request, env);
    }
    if (request.method === 'POST' && pathname === '/internal/admin-auth/notify') {
      return handleAdminHubNotify(request, env);
    }
    if (pathname.startsWith('/internal/flasher/')) {
      return handleInternalFlasherRequest(request, env, pathname, jsonResponse);
    }
    if (request.method === 'POST' && pathname === '/internal/vps-auth/request') {
      return handleVpsAuthRequest(request, env);
    }
    if (request.method === 'GET' && pathname === '/internal/vps-auth/status') {
      return handleVpsAuthStatus(request, env);
    }
    if (request.method === 'POST' && pathname === '/webhook/telegram') {
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const token = request.headers.get('x-telegram-bot-api-secret-token');
        if (token !== env.TELEGRAM_WEBHOOK_SECRET) return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      const update = await request.json().catch(() => null);
      if (update) ctx.waitUntil(handleTelegramUpdate(env, update));
      return jsonResponse({ ok: true });
    }
    if (request.method === 'POST' && pathname === '/setup-commands') {
      const auth = request.headers.get('authorization');
      if (auth !== `Bearer ${env.BOT_TOKEN}`) return jsonResponse({ error: 'Unauthorized' }, 401);
      await Promise.all([
        telegramApi(env, 'setMyCommands', { commands: BOT_COMMANDS }),
        telegramApi(env, 'setChatMenuButton', { menu_button: { type: 'commands' } })
      ]);
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ error: 'Not Found' }, 404);
  },

  async scheduled(event, env, ctx) {
    const adminIds = getAdminChatIds(env);
    if (adminIds.length > 0) {
      ctx.waitUntil(runWebsiteResearch(env, adminIds));
    }
  }
};
