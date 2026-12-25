import {
  escapeHtml,
  getAdminChatIds,
  fetchWithTimeout,
  telegramApi,
  sendMessage,
  editMessageText,
  deleteMessage,
  answerCallbackQuery
} from './telegram.js';

export const FB_INPUT_PROMPT = '📘 Nhập link video Facebook (public hoặc private) bạn muốn tải:';
export const FB_COOKIE_INPUT_PROMPT =
  '🍪 Gửi file cookies.txt / JSON (Cookie-Editor) hoặc dán chuỗi Cookie Facebook vào đây (tin nhắn sẽ tự xóa ngay sau khi lưu):';

const KV_COOKIE_KEY = 'fb:cookies:v1';
const MAX_UPLOAD_BYTES = Math.floor(49.5 * 1024 * 1024);
const TARGET_FORMAT_BYTES = 47 * 1024 * 1024;
const SKIP_DOWNLOAD_ESTIMATE_BYTES = 75 * 1024 * 1024;
const MAX_COOKIE_DOC_BYTES = 2 * 1024 * 1024;

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FB_MAIN_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'mbasic.facebook.com',
  'web.facebook.com',
  'mobile.facebook.com',
  'touch.facebook.com',
  'business.facebook.com',
  'fb.com',
  'www.fb.com'
]);

const FB_SHORT_HOSTS = new Set(['fb.watch', 'www.fb.watch']);
const FB_GG_HOSTS = new Set(['fb.gg', 'www.fb.gg']);

const FB_URL_REGEX =
  /(?:https?:\/\/)?(?:(?:www|m|mbasic|web|mobile|touch|business)\.)?(?:facebook\.com|fb\.com|fb\.watch|fb\.gg)\/[^\s<>"'`]+/gi;

// ----------------------------------------------------
// URL Detection & Normalization
// ----------------------------------------------------
function stripTrailingPunctuation(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[\s(<[{"'“‘]+/, '')
    .replace(/[\s),.;!?\]}>"'”’]+$/, '');
}

function isFacebookVideoPath(parsed, host) {
  if (FB_SHORT_HOSTS.has(host)) {
    return parsed.pathname.length > 1;
  }
  if (FB_GG_HOSTS.has(host)) {
    return /^\/(v|r|video)\/[^/?#]+/i.test(parsed.pathname);
  }

  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  const params = parsed.searchParams;
  const vParam = params.get('v') || params.get('video_id') || '';

  if (/^\d{5,}$/.test(vParam)) return true;

  if (/^\/watch(\/live)?$/i.test(pathname)) {
    return Boolean(vParam);
  }
  if (/^\/watch\/\d+/i.test(pathname)) return true;
  if (/^\/reels?\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/videos?\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/[^/]+\/videos\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/video\.php$/i.test(pathname)) {
    return Boolean(vParam || params.get('id'));
  }
  if (/^\/share\/(v|r|p)\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/share\/[A-Za-z0-9_-]{6,}$/i.test(pathname)) return true;
  if (/^\/stories\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/(story|permalink)\.php$/i.test(pathname)) {
    return Boolean(params.get('story_fbid') || params.get('fbid') || vParam);
  }
  if (/^\/groups\/[^/]+\/(posts|permalink|videos)\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/groups\/[^/]+$/i.test(pathname) && Boolean(params.get('multi_permalinks'))) return true;
  if (/^\/[^/]+\/posts\/[^/?#]+/i.test(pathname)) return true;
  if (/^\/plugins\/video\.php$/i.test(pathname) && Boolean(params.get('href'))) return true;

  return false;
}

export function normalizeFacebookUrl(input, { requireVideoPath = false } = {}) {
  let value = stripTrailingPunctuation(input);
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;

  let parsed;
  try {
    parsed = new URL(value);
  } catch (_) {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  const isMain = FB_MAIN_HOSTS.has(host);
  const isShort = FB_SHORT_HOSTS.has(host);
  const isGg = FB_GG_HOSTS.has(host);
  if (!isMain && !isShort && !isGg) return null;

  // Unwrap /plugins/video.php?href=<encoded_facebook_url>
  if (isMain && /^\/plugins\/video\.php\/?$/i.test(parsed.pathname)) {
    const innerHref = parsed.searchParams.get('href');
    if (innerHref) {
      const unwrapped = normalizeFacebookUrl(innerHref, { requireVideoPath });
      if (unwrapped) return unwrapped;
    }
  }

  const hasNonRootTarget = parsed.pathname.length > 1 || Array.from(parsed.searchParams.keys()).length > 0;
  if (!hasNonRootTarget) return null;

  if (requireVideoPath && !isFacebookVideoPath(parsed, host)) {
    return null;
  }

  parsed.protocol = 'https:';
  parsed.hash = '';
  if (isMain && host !== 'business.facebook.com') {
    parsed.hostname = 'www.facebook.com';
  } else if (host === 'www.fb.watch') {
    parsed.hostname = 'fb.watch';
  } else if (host === 'www.fb.gg') {
    parsed.hostname = 'fb.gg';
  }

  return parsed.href;
}

export function isFacebookUrl(input) {
  return Boolean(normalizeFacebookUrl(input, { requireVideoPath: false }));
}

export function isFacebookVideoUrl(input) {
  return Boolean(normalizeFacebookUrl(input, { requireVideoPath: true }));
}

export function extractFacebookUrl(text, entities = []) {
  const source = String(text || '');
  const matches = source.match(FB_URL_REGEX) || [];
  for (const candidate of matches) {
    const normalized = normalizeFacebookUrl(candidate, { requireVideoPath: true });
    if (normalized) return normalized;
  }
  if (Array.isArray(entities)) {
    for (const ent of entities) {
      if (ent?.type === 'text_link' && ent.url) {
        const normalized = normalizeFacebookUrl(ent.url, { requireVideoPath: true });
        if (normalized) return normalized;
      }
    }
  }
  return null;
}

export function isLikelyAuthOnlyUrl(url) {
  try {
    const parsed = new URL(url);
    return /^\/stories\//i.test(parsed.pathname);
  } catch (_) {
    return false;
  }
}

// ----------------------------------------------------
// Cookie Parsing, Validation & Conversion
// ----------------------------------------------------
function isAllowedCookieDomain(domain) {
  const clean = String(domain || '').trim().toLowerCase().replace(/^\.+/, '');
  if (!clean) return true;
  return (
    clean === 'facebook.com' ||
    clean.endsWith('.facebook.com') ||
    clean === 'fb.com' ||
    clean.endsWith('.fb.com') ||
    clean === 'fbcdn.net' ||
    clean.endsWith('.fbcdn.net') ||
    clean === 'messenger.com' ||
    clean.endsWith('.messenger.com')
  );
}

function normalizeCookieEntry(raw) {
  const name = String(raw?.name || '').trim();
  const value = String(raw?.value ?? '').trim();
  if (!name || !value || /[\r\n\t]/.test(name) || /[\r\n\t]/.test(value)) return null;

  let domain = String(raw?.domain || '.facebook.com').trim().toLowerCase();
  if (!domain) domain = '.facebook.com';
  if (!isAllowedCookieDomain(domain)) return null;

  const includeSubdomains =
    typeof raw?.includeSubdomains === 'boolean'
      ? raw.includeSubdomains
      : domain.startsWith('.');

  if (includeSubdomains && !domain.startsWith('.')) {
    domain = '.' + domain;
  }
  if (!includeSubdomains && domain.startsWith('.')) {
    domain = domain.replace(/^\.+/, '');
  }

  const path = String(raw?.path || '/').trim() || '/';
  const secure = raw?.secure !== false;
  const rawExp = Number(raw?.expires ?? raw?.expirationDate ?? raw?.expiry ?? 0);
  const expires = Number.isFinite(rawExp) && rawExp > 0 ? Math.floor(rawExp) : 0;

  return { domain, includeSubdomains, path, secure, expires, name, value };
}

function maybeDecodeBase64(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  let forced = false;
  if (/^base64:/i.test(candidate)) {
    candidate = candidate.slice(7).trim();
    forced = true;
  }
  const compact = candidate.replace(/\s+/g, '');
  if (!forced && (compact.length < 24 || compact.includes(';') || compact.includes('\t') || compact.startsWith('{') || compact.startsWith('[') || compact.startsWith('#'))) {
    return trimmed;
  }
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return trimmed;
  try {
    const std = compact.replace(/-/g, '+').replace(/_/g, '/');
    const pad = std + '==='.slice((std.length + 3) % 4);
    const decoded =
      typeof Buffer !== 'undefined'
        ? Buffer.from(pad, 'base64').toString('utf8')
        : new TextDecoder().decode(Uint8Array.from(atob(pad), (c) => c.charCodeAt(0)));
    if (decoded.includes('c_user') || decoded.includes('facebook.com') || decoded.trim().startsWith('[') || decoded.trim().startsWith('{')) {
      return decoded;
    }
  } catch (_) {}
  return trimmed;
}

export function parseFacebookCookies(rawInput) {
  const cleaned = maybeDecodeBase64(String(rawInput || '').replace(/^\uFEFF/, '').trim());
  if (!cleaned) {
    return { ok: false, error: 'Dữ liệu cookie trống.' };
  }

  const entries = [];
  let format = 'header';

  // 1) JSON format (Cookie-Editor array, { cookies: [...] }, or { c_user, xs })
  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        format = 'json';
        for (const item of parsed) {
          const norm = normalizeCookieEntry(item);
          if (norm) entries.push(norm);
        }
      } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.cookies)) {
          format = 'json';
          for (const item of parsed.cookies) {
            const norm = normalizeCookieEntry(item);
            if (norm) entries.push(norm);
          }
        } else {
          format = 'json-map';
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' || typeof v === 'number') {
              const norm = normalizeCookieEntry({ domain: '.facebook.com', name: k, value: String(v) });
              if (norm) entries.push(norm);
            }
          }
        }
      }
    } catch (_) {
      return { ok: false, error: 'File/chuỗi JSON cookie không hợp lệ (lỗi cú pháp JSON).' };
    }
  } else if (cleaned.includes('\t')) {
    // 2) Netscape cookies.txt format (supporting #HttpOnly_ prefix)
    format = 'netscape';
    const lines = cleaned.split(/\r?\n/);
    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#HttpOnly_')) {
        line = line.slice('#HttpOnly_'.length);
      } else if (line.startsWith('#')) {
        continue;
      }
      const cols = line.split('\t');
      if (cols.length < 7) continue;
      const [domain, includeSub, path, secure, expires, name, ...rest] = cols;
      const value = rest.join('\t');
      const norm = normalizeCookieEntry({
        domain,
        includeSubdomains: String(includeSub).toUpperCase() === 'TRUE',
        path,
        secure: String(secure).toUpperCase() === 'TRUE',
        expires: Number(expires),
        name,
        value
      });
      if (norm) entries.push(norm);
    }
  } else {
    // 3) Raw Cookie header string: "Cookie: c_user=...; xs=..."
    format = 'header';
    const headerBody = cleaned
      .replace(/^cookie\s*:\s*/i, '')
      .replace(/^["']|["']$/g, '')
      .replace(/\r?\n/g, '; ');
    for (const part of headerBody.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = trimmed.slice(0, eqIdx).trim();
      const value = trimmed.slice(eqIdx + 1).trim();
      const norm = normalizeCookieEntry({ domain: '.facebook.com', includeSubdomains: true, name, value });
      if (norm) entries.push(norm);
    }
  }

  // Deduplicate by cookie name (prefer facebook.com / latest)
  const byName = new Map();
  for (const item of entries) {
    const prev = byName.get(item.name);
    if (!prev || item.domain.includes('facebook.com')) {
      byName.set(item.name, item);
    }
  }
  const cookies = Array.from(byName.values());

  const cUserCookie = byName.get('c_user');
  const xsCookie = byName.get('xs');
  const missing = [];
  if (!cUserCookie || !/^\d{4,}$/.test(cUserCookie.value)) missing.push('c_user');
  if (!xsCookie || xsCookie.value.length < 8) missing.push('xs');

  if (missing.length > 0) {
    return {
      ok: false,
      error: `Thiếu cookie đăng nhập bắt buộc: ${missing.join(', ')}. Hãy đăng nhập Facebook rồi xuất lại cookie đầy đủ (bao gồm HttpOnly cookies như xs).`
    };
  }

  return {
    ok: true,
    format,
    cUser: cUserCookie.value,
    count: cookies.length,
    cookies
  };
}

export function toNetscapeCookiesTxt(cookies = [], nowSec = Math.floor(Date.now() / 1000)) {
  const defaultExp = nowSec + 180 * 86400;
  const lines = ['# Netscape HTTP Cookie File', '# Generated by bot_prj', ''];
  for (const c of cookies) {
    const domain = c.includeSubdomains
      ? c.domain.startsWith('.') ? c.domain : '.' + c.domain
      : c.domain.replace(/^\.+/, '');
    const subFlag = c.includeSubdomains ? 'TRUE' : 'FALSE';
    const path = c.path || '/';
    const secureFlag = c.secure ? 'TRUE' : 'FALSE';
    const exp = c.expires > nowSec ? c.expires : defaultExp;
    lines.push(`${domain}\t${subFlag}\t${path}\t${secureFlag}\t${exp}\t${c.name}\t${c.value}`);
  }
  return lines.join('\n') + '\n';
}

export function toCookieHeader(cookies = []) {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

export function maskUserId(cUser) {
  const s = String(cUser || '');
  if (s.length <= 6) return '***';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function sanitizeErrorText(text, cookies = []) {
  let out = String(text || 'Lỗi không xác định');
  for (const c of cookies) {
    if (c?.value && c.value.length >= 6) {
      out = out.split(c.value).join('[REDACTED]');
    }
  }
  out = out.replace(/\/tmp\/fb-dl-[^\s:'"]+/g, '<tmp>');
  return out.replace(/\s+/g, ' ').trim().slice(0, 350);
}

// ----------------------------------------------------
// Cookie Storage (BOT_KV -> ENV -> FILE)
// ----------------------------------------------------
async function readNodeFileIfExists(filePath) {
  if (!filePath || typeof process === 'undefined' || !process.versions?.node) return null;
  try {
    const fs = await import('node:fs/promises');
    return await fs.readFile(filePath, 'utf8');
  } catch (_) {
    return null;
  }
}

export async function loadFacebookCookies(env) {
  // 1. BOT_KV (saved via /fbcookie)
  if (env?.BOT_KV) {
    try {
      const stored = await env.BOT_KV.get(KV_COOKIE_KEY, { type: 'json' });
      if (stored && Array.isArray(stored.cookies) && stored.cookies.length > 0) {
        return {
          configured: true,
          source: 'kv',
          cUser: stored.cUser || '',
          count: stored.cookies.length,
          format: stored.format || 'saved',
          updatedAt: stored.updatedAt || null,
          cookies: stored.cookies
        };
      }
    } catch (_) {}
  }

  // 2. Environment variable FACEBOOK_COOKIES
  const envRaw = String(env?.FACEBOOK_COOKIES || '').trim();
  if (envRaw) {
    const parsed = parseFacebookCookies(envRaw);
    if (parsed.ok) {
      return {
        configured: true,
        source: 'env',
        cUser: parsed.cUser,
        count: parsed.count,
        format: parsed.format,
        updatedAt: null,
        cookies: parsed.cookies
      };
    }
  }

  // 3. File path FACEBOOK_COOKIES_FILE
  const filePath = String(env?.FACEBOOK_COOKIES_FILE || '').trim();
  if (filePath) {
    const rawFile = await readNodeFileIfExists(filePath);
    if (rawFile) {
      const parsed = parseFacebookCookies(rawFile);
      if (parsed.ok) {
        return {
          configured: true,
          source: 'file',
          cUser: parsed.cUser,
          count: parsed.count,
          format: parsed.format,
          updatedAt: null,
          cookies: parsed.cookies
        };
      }
    }
  }

  return { configured: false, source: null, cUser: '', count: 0, cookies: [] };
}

export async function saveFacebookCookies(env, rawInput) {
  const parsed = parseFacebookCookies(rawInput);
  if (!parsed.ok) return parsed;
  if (!env?.BOT_KV) {
    return { ok: false, error: 'BOT_KV chưa sẵn sàng để lưu cookie.' };
  }
  const record = {
    cUser: parsed.cUser,
    format: parsed.format,
    cookies: parsed.cookies,
    updatedAt: Date.now()
  };
  await env.BOT_KV.put(KV_COOKIE_KEY, JSON.stringify(record));
  return { ok: true, ...record, count: parsed.cookies.length };
}

export async function clearFacebookCookies(env) {
  if (env?.BOT_KV) {
    await env.BOT_KV.delete(KV_COOKIE_KEY);
  }
}

export async function testFacebookCookies(cookies, fetchImpl = fetchWithTimeout) {
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return { valid: false, status: 'missing', detail: 'Chưa có cookie Facebook.' };
  }
  const cUser = cookies.find((c) => c.name === 'c_user')?.value || '';
  try {
    const res = await fetchImpl(
      'https://www.facebook.com/me',
      {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
          Cookie: toCookieHeader(cookies)
        }
      },
      15000
    );
    const location = String(res.headers.get('location') || '');
    if (/\/checkpoint\b/i.test(location)) {
      return { valid: false, status: 'checkpoint', detail: 'Facebook yêu cầu xác minh (checkpoint). Hãy mở trình duyệt xác minh rồi xuất lại cookie.' };
    }
    if (/\/login(\.php|\/|\?|$)/i.test(location) || /\/recover\b/i.test(location)) {
      return { valid: false, status: 'expired', detail: 'Cookie đã hết hạn hoặc bị đăng xuất.' };
    }
    if (res.status >= 300 && res.status < 400 && /facebook\.com\//i.test(location)) {
      return { valid: true, status: 'ok', detail: 'Cookie đang hoạt động tốt (đã xác thực phiên Facebook).' };
    }
    const html = await res.text().catch(() => '');
    if (html.includes('/checkpoint/') || html.includes('checkpoint_interstitial')) {
      return { valid: false, status: 'checkpoint', detail: 'Facebook yêu cầu xác minh (checkpoint).' };
    }
    if (cUser && (html.includes(`"USER_ID":"${cUser}"`) || html.includes(`"ACCOUNT_ID":"${cUser}"`))) {
      return { valid: true, status: 'ok', detail: 'Cookie đang hoạt động tốt (đã khớp phiên đăng nhập).' };
    }
    if (/login_form|name="email"|Hãy đăng nhập|Log in to Facebook/i.test(html)) {
      return { valid: false, status: 'expired', detail: 'Cookie đã hết hạn hoặc không hợp lệ.' };
    }
    return { valid: true, status: 'ok', detail: `Phản hồi HTTP ${res.status} (không bị chuyển về trang đăng nhập).` };
  } catch (err) {
    return { valid: false, status: 'error', detail: `Không kiểm tra được kết nối tới Facebook: ${err?.message || err}` };
  }
}

// ----------------------------------------------------
// Smart yt-dlp Format Selection (H.264 + <= 50MB cap)
// ----------------------------------------------------
function estimateFormatBytes(fmt, durationSec) {
  if (Number(fmt?.filesize) > 0) return Number(fmt.filesize);
  if (Number(fmt?.filesize_approx) > 0) return Number(fmt.filesize_approx);
  if (Number(fmt?.tbr) > 0 && Number(durationSec) > 0) {
    return Math.round(((Number(fmt.tbr) * 1000) / 8) * Number(durationSec));
  }
  return null;
}

function isH264Codec(vcodec) {
  return /^(avc|h264)/i.test(String(vcodec || ''));
}

function isAacCodec(acodec) {
  return /^(mp4a|aac)/i.test(String(acodec || ''));
}

export function selectBestFacebookFormat(info, maxBytes = TARGET_FORMAT_BYTES) {
  const entry =
    Array.isArray(info?.entries) && info.entries.length > 0
      ? info.entries.find((e) => e && (Array.isArray(e.formats) || e.url)) || info.entries[0]
      : info;

  if (!entry) return null;

  const duration = Number(entry.duration || 0);
  const formats = Array.isArray(entry.formats) ? entry.formats : [];

  const progressive = [];
  const videoOnly = [];
  const audioOnly = [];

  for (const fmt of formats) {
    if (!fmt || !fmt.format_id) continue;
    const ext = String(fmt.ext || '').toLowerCase();
    if (ext === 'mhtml' || fmt.protocol === 'mhtml') continue;
    const hasVideo = fmt.vcodec && fmt.vcodec !== 'none';
    const hasAudio = fmt.acodec && fmt.acodec !== 'none';
    const unknownCodecs = !fmt.vcodec && !fmt.acodec;

    if ((hasVideo && hasAudio) || (unknownCodecs && (ext === 'mp4' || fmt.url))) {
      progressive.push(fmt);
    } else if (hasVideo && !hasAudio) {
      videoOnly.push(fmt);
    } else if (!hasVideo && hasAudio) {
      audioOnly.push(fmt);
    }
  }

  // Pick best audio (prefer AAC/m4a)
  audioOnly.sort((a, b) => {
    const aAac = isAacCodec(a.acodec) || a.ext === 'm4a' ? 1 : 0;
    const bAac = isAacCodec(b.acodec) || b.ext === 'm4a' ? 1 : 0;
    if (bAac !== aAac) return bAac - aAac;
    return Number(b.abr || b.tbr || 0) - Number(a.abr || a.tbr || 0);
  });
  const bestAudio = audioOnly[0] || null;
  const bestAudioBytes = bestAudio ? estimateFormatBytes(bestAudio, duration) : null;

  const candidates = [];

  for (const p of progressive) {
    const bytes = estimateFormatBytes(p, duration);
    const h264 = (isH264Codec(p.vcodec) || (!p.vcodec && p.ext === 'mp4')) && (isAacCodec(p.acodec) || !p.acodec);
    candidates.push({
      formatSpec: String(p.format_id),
      height: Number(p.height || 0),
      width: Number(p.width || 0),
      tbr: Number(p.tbr || 0),
      bytes,
      h264,
      progressive: true,
      directUrl: p.url || null
    });
  }

  if (bestAudio) {
    for (const v of videoOnly) {
      const vBytes = estimateFormatBytes(v, duration);
      const bytes = vBytes != null && bestAudioBytes != null ? vBytes + bestAudioBytes : null;
      const h264 = isH264Codec(v.vcodec) && (isAacCodec(bestAudio.acodec) || bestAudio.ext === 'm4a');
      candidates.push({
        formatSpec: `${v.format_id}+${bestAudio.format_id}`,
        height: Number(v.height || 0),
        width: Number(v.width || 0),
        tbr: Number(v.tbr || 0) + Number(bestAudio.abr || bestAudio.tbr || 0),
        bytes,
        h264,
        progressive: false,
        directUrl: null
      });
    }
  }

  const bestProgressiveDirectUrl =
    progressive
      .slice()
      .sort((a, b) => Number(b.height || 0) - Number(a.height || 0) || Number(b.tbr || 0) - Number(a.tbr || 0))
      .find((p) => p.url)?.url ||
    entry.url ||
    null;

  if (candidates.length === 0) {
    return {
      entry,
      formatSpec: 'bestvideo[vcodec^=avc1][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      fallbackSpec: 'best[height<=480][ext=mp4]/worst[ext=mp4]/worst',
      estimatedBytes: null,
      allTooLarge: false,
      directUrl: bestProgressiveDirectUrl
    };
  }

  const rank = (a, b) => {
    const aCap = a.height > 0 && a.height <= 1080 ? 1 : a.height === 0 ? 1 : 0;
    const bCap = b.height > 0 && b.height <= 1080 ? 1 : b.height === 0 ? 1 : 0;
    if (bCap !== aCap) return bCap - aCap;
    if (Number(b.h264) !== Number(a.h264)) return Number(b.h264) - Number(a.h264);
    if (b.height !== a.height) return b.height - a.height;
    if (Number(b.progressive) !== Number(a.progressive)) return Number(b.progressive) - Number(a.progressive);
    return b.tbr - a.tbr;
  };

  const fitting = candidates.filter((c) => c.bytes !== null && c.bytes <= maxBytes).sort(rank);
  const unknown = candidates.filter((c) => c.bytes === null).sort(rank);
  const tooBig = candidates
    .filter((c) => c.bytes !== null && c.bytes > maxBytes)
    .sort((a, b) => a.bytes - b.bytes);

  const smallestCandidate =
    candidates
      .slice()
      .sort((a, b) => {
        if (a.bytes != null && b.bytes != null) return a.bytes - b.bytes;
        if (a.height > 0 && b.height > 0 && a.height !== b.height) return a.height - b.height;
        return a.tbr - b.tbr;
      })[0] || null;

  if (fitting.length > 0) {
    const chosen = fitting[0];
    const smaller =
      fitting.find((c) => c.formatSpec !== chosen.formatSpec && (c.height < chosen.height || (c.bytes ?? Infinity) < (chosen.bytes ?? Infinity) * 0.75)) ||
      (smallestCandidate && smallestCandidate.formatSpec !== chosen.formatSpec ? smallestCandidate : null);
    return {
      entry,
      formatSpec: chosen.formatSpec,
      fallbackSpec: smaller?.formatSpec || null,
      width: chosen.width || Number(entry.width || 0),
      height: chosen.height || Number(entry.height || 0),
      estimatedBytes: chosen.bytes,
      allTooLarge: false,
      directUrl: chosen.directUrl || bestProgressiveDirectUrl
    };
  }

  if (unknown.length > 0) {
    const chosen = unknown[0];
    const smaller =
      unknown.find((c) => c.formatSpec !== chosen.formatSpec && c.height > 0 && c.height <= 480) ||
      (smallestCandidate && smallestCandidate.formatSpec !== chosen.formatSpec ? smallestCandidate : null);
    return {
      entry,
      formatSpec: chosen.formatSpec,
      fallbackSpec: smaller?.formatSpec || 'best[height<=480][ext=mp4]/worst[ext=mp4]/worst',
      width: chosen.width || Number(entry.width || 0),
      height: chosen.height || Number(entry.height || 0),
      estimatedBytes: null,
      allTooLarge: false,
      directUrl: chosen.directUrl || bestProgressiveDirectUrl
    };
  }

  // Every known candidate exceeds maxBytes
  const smallest = tooBig[0];
  return {
    entry,
    formatSpec: smallest.formatSpec,
    fallbackSpec: null,
    width: smallest.width || Number(entry.width || 0),
    height: smallest.height || Number(entry.height || 0),
    estimatedBytes: smallest.bytes,
    allTooLarge: smallest.bytes > SKIP_DOWNLOAD_ESTIMATE_BYTES,
    directUrl: smallest.directUrl || bestProgressiveDirectUrl
  };
}

// ----------------------------------------------------
// Engine 1: yt-dlp + ffmpeg (Node.js / Docker)
// ----------------------------------------------------
function execFileAsync(bin, args, options) {
  return new Promise((resolve, reject) => {
    import('node:child_process')
      .then(({ execFile }) => {
        execFile(bin, args, options, (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout;
            err.stderr = stderr;
            return reject(err);
          }
          resolve({ stdout, stderr });
        });
      })
      .catch(reject);
  });
}

function classifyYtDlpFailure(stderrText) {
  const s = String(stderrText || '');
  const requiresAuth =
    /login|logged in|private|must log in|registered users|cannot parse data|not available|no video formats|cookies|this video is only available|unsupported url|content isn't available|content is not available|friends|group/i.test(
      s
    );
  const checkpoint = /checkpoint|verify your identity|suspicious|account locked/i.test(s);
  return { requiresAuth, checkpoint };
}

async function downloadWithYtDlp(env, url, { cookies = null } = {}) {
  if (typeof process === 'undefined' || !process.versions?.node) {
    return { available: false, success: false, error: 'Non-Node runtime' };
  }

  const ytDlpBin = String(env?.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fb-dl-'));
  let cookieFile = null;

  try {
    const baseArgs = ['--no-playlist', '--no-warnings', '--no-part', '--socket-timeout', '25'];
    if (Array.isArray(cookies) && cookies.length > 0) {
      cookieFile = path.join(tmpDir, 'cookies.txt');
      await fs.writeFile(cookieFile, toNetscapeCookiesTxt(cookies), { mode: 0o600 });
      baseArgs.push('--cookies', cookieFile);
    }

    // Step 1: Probe metadata JSON
    let info;
    try {
      const { stdout } = await execFileAsync(
        ytDlpBin,
        [...baseArgs, '--dump-single-json', '--', url],
        { timeout: 35000, maxBuffer: 12 * 1024 * 1024 }
      );
      info = JSON.parse(stdout);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { available: false, success: false, error: 'yt-dlp chưa được cài đặt.' };
      }
      const rawErr = err?.stderr || err?.message || 'yt-dlp probe failed';
      const { requiresAuth, checkpoint } = classifyYtDlpFailure(rawErr);
      return {
        available: true,
        success: false,
        requiresAuth,
        checkpoint,
        error: sanitizeErrorText(rawErr, cookies || [])
      };
    }

    const plan = selectBestFacebookFormat(info, TARGET_FORMAT_BYTES);
    if (!plan) {
      return { available: true, success: false, requiresAuth: true, error: 'Không tìm thấy luồng video trong đường dẫn này.' };
    }

    const entry = plan.entry || info;
    const meta = {
      title: safeTitle(entry.title || entry.description || info.title || 'Video Facebook'),
      author: safeTitle(entry.uploader || entry.channel || entry.creator || info.uploader || '', 80),
      duration: Math.round(Number(entry.duration || 0)) || 0,
      width: Number(plan.width || entry.width || 0),
      height: Number(plan.height || entry.height || 0),
      webpageUrl: entry.webpage_url || url,
      directUrl: plan.directUrl || null
    };

    if (plan.allTooLarge) {
      return {
        available: true,
        success: true,
        tooLarge: true,
        size: plan.estimatedBytes,
        ...meta
      };
    }

    // Step 2: Download & merge to MP4 (always append resilient fallback selector after '/')
    const resilientFallback = 'bestvideo[vcodec^=avc1][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best';
    const attemptDownload = async (formatSpec, tag) => {
      const outPrefix = `video-${tag}`;
      const outputTemplate = path.join(tmpDir, `${outPrefix}.%(ext)s`);
      const selector = formatSpec.includes('/') ? formatSpec : `${formatSpec}/${resilientFallback}`;
      await execFileAsync(
        ytDlpBin,
        [
          ...baseArgs,
          '-f',
          selector,
          '--merge-output-format',
          'mp4',
          '-o',
          outputTemplate,
          '--',
          meta.webpageUrl || url
        ],
        { timeout: 150000, maxBuffer: 5 * 1024 * 1024 }
      );
      const files = await fs.readdir(tmpDir);
      const mediaFile =
        files.find((f) => f === `${outPrefix}.mp4`) ||
        files.find((f) => f.startsWith(`${outPrefix}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl'));
      if (!mediaFile) throw new Error('yt-dlp không xuất ra file video.');
      const fullPath = path.join(tmpDir, mediaFile);
      const stat = await fs.stat(fullPath);
      return { fullPath, filename: mediaFile, size: stat.size };
    };

    let downloaded;
    try {
      downloaded = await attemptDownload(plan.formatSpec, 'primary');
    } catch (err) {
      const rawErr = err?.stderr || err?.message || 'yt-dlp download failed';
      const { requiresAuth, checkpoint } = classifyYtDlpFailure(rawErr);
      return {
        available: true,
        success: false,
        requiresAuth,
        checkpoint,
        error: sanitizeErrorText(rawErr, cookies || [])
      };
    }

    // Retry with smaller format if merged file exceeded Telegram's 50MB Bot API cap
    if (downloaded.size > MAX_UPLOAD_BYTES && plan.fallbackSpec && plan.fallbackSpec !== plan.formatSpec) {
      await fs.unlink(downloaded.fullPath).catch(() => {});
      try {
        downloaded = await attemptDownload(plan.fallbackSpec, 'fallback');
      } catch (_) {
        return {
          available: true,
          success: true,
          tooLarge: true,
          size: downloaded.size,
          ...meta
        };
      }
    }

    if (downloaded.size > MAX_UPLOAD_BYTES) {
      return {
        available: true,
        success: true,
        tooLarge: true,
        size: downloaded.size,
        ...meta
      };
    }

    const buffer = await fs.readFile(downloaded.fullPath);
    return {
      available: true,
      success: true,
      tooLarge: false,
      buffer,
      filename: downloaded.filename.endsWith('.mp4') ? downloaded.filename : 'facebook.mp4',
      size: downloaded.size,
      ...meta
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ----------------------------------------------------
// Engine 2: Pure-JS Facebook HTML/JSON Extractor (Fallback)
// ----------------------------------------------------
export function decodeFacebookEscapedUrl(raw) {
  if (!raw) return null;
  let value = String(raw)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .trim();
  if (!/^https?:\/\//i.test(value)) return null;
  return value;
}

export function extractVideoDataFromHtml(html, finalUrl = '') {
  const source = String(html || '');

  const matchFirst = (patterns) => {
    for (const re of patterns) {
      const m = source.match(re);
      if (m && m[1]) {
        const decoded = decodeFacebookEscapedUrl(m[1]);
        if (decoded) return decoded;
      }
    }
    return null;
  };

  const hdUrl = matchFirst([
    /"browser_native_hd_url"\s*:\s*"([^"]+)"/,
    /"playable_url_quality_hd"\s*:\s*"([^"]+)"/,
    /"hd_src_no_ratelimit"\s*:\s*"([^"]+)"/,
    /"hd_src"\s*:\s*"([^"]+)"/,
    /"progressive_url"\s*:\s*"([^"]+)"[^}]{0,200}"quality"\s*:\s*"HD"/,
    /"quality"\s*:\s*"HD"[^}]{0,200}"progressive_url"\s*:\s*"([^"]+)"/
  ]);

  const sdUrl = matchFirst([
    /"browser_native_sd_url"\s*:\s*"([^"]+)"/,
    /"playable_url"\s*:\s*"([^"]+)"/,
    /"sd_src_no_ratelimit"\s*:\s*"([^"]+)"/,
    /"sd_src"\s*:\s*"([^"]+)"/,
    /"progressive_url"\s*:\s*"([^"]+)"[^}]{0,200}"quality"\s*:\s*"SD"/,
    /"quality"\s*:\s*"SD"[^}]{0,200}"progressive_url"\s*:\s*"([^"]+)"/,
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i
  ]);

  const videoIdMatch =
    source.match(/"video_id"\s*:\s*"(\d{5,})"/) ||
    source.match(/"videoId"\s*:\s*"(\d{5,})"/) ||
    source.match(/facebook\.com\\?\/(?:watch\\?\/\?v=|reel\\?\/|videos\\?\/)(\d{5,})/);
  const embeddedVideoId = videoIdMatch ? videoIdMatch[1] : null;

  const ogTitleMatch =
    source.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    source.match(/<title[^>]*>([^<]+)<\/title>/i);
  const rawTitle = ogTitleMatch ? decodeHtmlEntities(ogTitleMatch[1]).replace(/\s*\|\s*Facebook\s*$/i, '').trim() : '';

  const ownerMatch = source.match(/"owner"\s*:\s*\{[^}]{0,200}"name"\s*:\s*"([^"]+)"/);
  const author = ownerMatch ? decodeFacebookText(ownerMatch[1]) : '';

  const loginRedirected = /facebook\.com\/(login|checkpoint|recover)\b/i.test(finalUrl);
  const loginWallHtml =
    !hdUrl &&
    !sdUrl &&
    (/login_form|You must log in|Log in to Facebook|Hãy đăng nhập|This content isn't available right now|Nội dung này hiện không hiển thị/i.test(
      source
    ) ||
      loginRedirected);

  return {
    hdUrl,
    sdUrl,
    videoUrl: hdUrl || sdUrl,
    quality: hdUrl ? 'HD' : sdUrl ? 'SD' : null,
    embeddedVideoId,
    title: safeTitle(rawTitle || 'Video Facebook'),
    author: safeTitle(author, 80),
    requiresAuth: loginWallHtml || loginRedirected
  };
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)));
}

function decodeFacebookText(raw) {
  return String(raw || '')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\n/g, ' ')
    .trim();
}

function safeTitle(value, maxLen = 110) {
  return (
    String(value || '')
      .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen) || ''
  );
}

async function extractFacebookFromHtml(url, { cookies = null, fetchImpl = fetchWithTimeout } = {}) {
  const headers = {
    'User-Agent': DESKTOP_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1'
  };
  if (Array.isArray(cookies) && cookies.length > 0) {
    headers.Cookie = toCookieHeader(cookies);
  }

  try {
    const res = await fetchImpl(url, { method: 'GET', headers, redirect: 'follow' }, 25000);
    const finalUrl = res.url || url;
    const html = await res.text();
    const extracted = extractVideoDataFromHtml(html, finalUrl);

    if (extracted.videoUrl) {
      return {
        success: true,
        ...extracted,
        webpageUrl: /facebook\.com\/(login|checkpoint)\b/i.test(finalUrl) ? url : finalUrl
      };
    }

    return {
      success: false,
      requiresAuth: extracted.requiresAuth || res.status === 401 || res.status === 403,
      embeddedVideoId: extracted.embeddedVideoId,
      error: extracted.requiresAuth
        ? 'Facebook yêu cầu đăng nhập hoặc bài viết ở chế độ riêng tư.'
        : 'Không tìm thấy luồng video trực tiếp trong trang Facebook.'
    };
  } catch (err) {
    return {
      success: false,
      requiresAuth: false,
      error: sanitizeErrorText(err?.message || err, cookies || [])
    };
  }
}

async function fetchDirectVideoToBuffer(videoUrl, cookies = null, fetchImpl = fetchWithTimeout) {
  const headers = {
    'User-Agent': DESKTOP_UA,
    Referer: 'https://www.facebook.com/'
  };
  if (Array.isArray(cookies) && cookies.length > 0) {
    headers.Cookie = toCookieHeader(cookies);
  }
  const res = await fetchImpl(videoUrl, { method: 'GET', headers, redirect: 'follow' }, 90000);
  if (!res.ok) throw new Error(`HTTP ${res.status} khi tải video từ fbcdn`);
  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_UPLOAD_BYTES) {
    return { tooLarge: true, size: contentLength };
  }
  const arrayBuf = await res.arrayBuffer();
  if (arrayBuf.byteLength > MAX_UPLOAD_BYTES) {
    return { tooLarge: true, size: arrayBuf.byteLength };
  }
  return { tooLarge: false, buffer: Buffer.from(arrayBuf), size: arrayBuf.byteLength };
}

// ----------------------------------------------------
// Unified Extraction Attempt (yt-dlp -> HTML fallback -> embedded video_id retry)
// ----------------------------------------------------
async function attemptResolveAndDownload(env, url, { cookies = null, deps = {} } = {}) {
  const runYtDlp = deps.downloadWithYtDlp || downloadWithYtDlp;
  const runHtml = deps.extractFacebookFromHtml || extractFacebookFromHtml;
  const runFetchVideo = deps.fetchDirectVideoToBuffer || fetchDirectVideoToBuffer;

  const ytRes = await runYtDlp(env, url, { cookies });
  if (ytRes.success) {
    return { ...ytRes, engine: 'yt-dlp', usedCookies: Boolean(cookies?.length) };
  }

  // Fallback to pure-JS HTML extractor (handles cases where yt-dlp is unavailable or /share/p/ wraps video)
  const htmlRes = await runHtml(url, { cookies });

  // If HTML found an embedded video_id (e.g. group/share post) and yt-dlp is available, try yt-dlp on canonical watch URL for full HD DASH+audio!
  if (ytRes.available && htmlRes.embeddedVideoId) {
    const canonicalUrl = `https://www.facebook.com/watch/?v=${htmlRes.embeddedVideoId}`;
    if (canonicalUrl !== url) {
      const retryYt = await runYtDlp(env, canonicalUrl, { cookies });
      if (retryYt.success) {
        return { ...retryYt, engine: 'yt-dlp', usedCookies: Boolean(cookies?.length) };
      }
    }
  }

  if (htmlRes.success && htmlRes.videoUrl) {
    const candidates = [htmlRes.hdUrl, htmlRes.sdUrl].filter((u, idx, arr) => u && arr.indexOf(u) === idx);
    for (const candidateUrl of candidates) {
      try {
        const fetched = await runFetchVideo(candidateUrl, cookies);
        if (!fetched.tooLarge && fetched.buffer) {
          return {
            success: true,
            tooLarge: false,
            engine: 'html',
            usedCookies: Boolean(cookies?.length),
            buffer: fetched.buffer,
            filename: 'facebook.mp4',
            size: fetched.size,
            title: htmlRes.title,
            author: htmlRes.author,
            webpageUrl: htmlRes.webpageUrl || url,
            directUrl: candidateUrl,
            width: 0,
            height: 0,
            duration: 0
          };
        }
        if (fetched.tooLarge && candidateUrl === candidates[candidates.length - 1]) {
          return {
            success: true,
            tooLarge: true,
            engine: 'html',
            usedCookies: Boolean(cookies?.length),
            size: fetched.size,
            title: htmlRes.title,
            author: htmlRes.author,
            webpageUrl: htmlRes.webpageUrl || url,
            directUrl: htmlRes.hdUrl || htmlRes.sdUrl
          };
        }
      } catch (_) {
        // Try next quality (e.g. SD)
      }
    }
  }

  return {
    success: false,
    requiresAuth: Boolean(ytRes.requiresAuth || htmlRes.requiresAuth),
    checkpoint: Boolean(ytRes.checkpoint),
    error: ytRes.available ? ytRes.error || htmlRes.error : htmlRes.error || ytRes.error
  };
}

// ----------------------------------------------------
// Formatting & Telegram Sending
// ----------------------------------------------------
function formatBytesMb(bytes) {
  if (!Number(bytes) || bytes <= 0) return '';
  return `${(Number(bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(sec) {
  const s = Math.round(Number(sec || 0));
  if (!s || s <= 0) return '';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}:${String(rem).padStart(2, '0')}` : `${rem}s`;
}

function buildFacebookCaption(media, originalUrl) {
  const header = media.usedCookies
    ? '📘 <b>Video Facebook</b> <i>(🔒 Riêng tư)</i>'
    : '📘 <b>Video Facebook</b>';
  const lines = [header];
  if (media.title && media.title !== 'Video Facebook') {
    lines.push(`📝 ${escapeHtml(media.title)}`);
  }
  const metaParts = [];
  if (media.author) metaParts.push(`👤 <b>${escapeHtml(media.author)}</b>`);
  if (media.height > 0) metaParts.push(`🎞️ ${media.height}p`);
  if (media.duration > 0) metaParts.push(`⏱️ ${formatDuration(media.duration)}`);
  if (media.size > 0) metaParts.push(`📦 ${formatBytesMb(media.size)}`);
  if (metaParts.length > 0) lines.push(metaParts.join(' · '));
  lines.push(`🔗 <a href="${escapeHtml(media.webpageUrl || originalUrl)}">Mở trên Facebook</a>`);
  return lines.join('\n').slice(0, 1020);
}

function isAdminUser(env, chatId, fromId) {
  const adminIds = getAdminChatIds(env);
  return adminIds.includes(String(chatId || '')) || adminIds.includes(String(fromId || ''));
}

export async function processAndSendFacebook(env, chatId, rawInput, options = {}) {
  const { fromId = null, forcePrivate = false, deps = {} } = options;
  const normalizedUrl = normalizeFacebookUrl(rawInput, { requireVideoPath: false });
  if (!normalizedUrl) {
    return sendMessage(env, chatId, '⚠️ Link này không phải đường dẫn Facebook hợp lệ.');
  }

  const admin = isAdminUser(env, chatId, fromId);
  const skipPublic = forcePrivate || isLikelyAuthOnlyUrl(normalizedUrl);
  const statusMsg = await sendMessage(
    env,
    chatId,
    skipPublic
      ? '🔒 <b>Đang tải video Facebook bằng phiên tài khoản...</b>'
      : '⏬ <b>Đang nhận diện và tải video Facebook...</b>',
    { parse_mode: 'HTML' }
  );

  try {
    let result = null;

    // Stage 1: Public (no cookies — safest for user's FB account)
    if (!skipPublic) {
      result = await attemptResolveAndDownload(env, normalizedUrl, { cookies: null, deps });
    }

    // Stage 2: Private fallback (Admin only, using configured cookies)
    if (!result || !result.success) {
      if (!admin) {
        await deleteMessage(env, chatId, statusMsg.message_id);
        return sendMessage(
          env,
          chatId,
          '🔒 <b>Không thể tải video Facebook này ở chế độ công khai.</b>\nVideo có thể ở chế độ riêng tư (chỉ quản trị viên mới có quyền dùng cookie tài khoản để tải).',
          { parse_mode: 'HTML' }
        );
      }

      const cookieState = await (deps.loadFacebookCookies || loadFacebookCookies)(env);
      if (!cookieState.configured) {
        await deleteMessage(env, chatId, statusMsg.message_id);
        const reason = result?.error ? `\n⚠️ <i>Chi tiết: ${escapeHtml(result.error)}</i>` : '';
        return sendMessage(
          env,
          chatId,
          [
            '🔒 <b>Không tải được video ở chế độ công khai</b> (video riêng tư, nhóm kín, story hoặc Facebook yêu cầu đăng nhập).',
            reason,
            '',
            '💡 Để tải video private mà tài khoản Facebook của bạn xem được, hãy gửi lệnh <code>/fbcookie</code> trong <b>chat riêng</b> với bot để nạp cookie.'
          ]
            .filter(Boolean)
            .join('\n'),
          { parse_mode: 'HTML' }
        );
      }

      if (!skipPublic && statusMsg?.message_id) {
        await editMessageText(
          env,
          chatId,
          statusMsg.message_id,
          '🔒 <b>Video cần đăng nhập — đang thử tải bằng cookie tài khoản Facebook...</b>',
          { parse_mode: 'HTML' }
        ).catch(() => {});
      }

      result = await attemptResolveAndDownload(env, normalizedUrl, {
        cookies: cookieState.cookies,
        deps
      });
    }

    if (!result || !result.success) {
      await deleteMessage(env, chatId, statusMsg.message_id);
      const hint = result?.checkpoint
        ? '⚠️ Tài khoản Facebook đang bị yêu cầu xác minh (checkpoint). Hãy mở trình duyệt xác minh rồi xuất lại cookie mới.'
        : '💡 Kiểm tra lại xem bài viết có chứa video không, tài khoản có quyền xem không, hoặc chạy <code>/fbcookie test</code> để kiểm tra cookie.';
      return sendMessage(
        env,
        chatId,
        [
          '❌ <b>Không thể tải video Facebook.</b>',
          result?.error ? `• Chi tiết: <code>${escapeHtml(result.error)}</code>` : '',
          hint
        ]
          .filter(Boolean)
          .join('\n'),
        { parse_mode: 'HTML' }
      );
    }

    const caption = buildFacebookCaption(result, normalizedUrl);

    if (result.tooLarge) {
      await deleteMessage(env, chatId, statusMsg.message_id);
      const sizeStr = formatBytesMb(result.size) || '> 50 MB';
      const lines = [
        caption,
        '',
        `⚠️ <b>Video quá lớn (${escapeHtml(sizeStr)})</b>, vượt giới hạn upload 50 MB của Telegram Bot API.`
      ];
      if (result.directUrl) {
        lines.push(`📥 <a href="${escapeHtml(result.directUrl)}">Bấm vào đây để tải trực tiếp (link tạm)</a>`);
      }
      return sendMessage(env, chatId, lines.join('\n'), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true }
      });
    }

    if (statusMsg?.message_id) {
      await editMessageText(
        env,
        chatId,
        statusMsg.message_id,
        `📤 <b>Đang gửi video lên Telegram${result.size ? ` (${formatBytesMb(result.size)})` : ''}...</b>`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
    }

    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('video', new Blob([result.buffer], { type: 'video/mp4' }), result.filename || 'facebook.mp4');
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
    form.append('supports_streaming', 'true');
    if (result.width > 0) form.append('width', String(Math.round(result.width)));
    if (result.height > 0) form.append('height', String(Math.round(result.height)));
    if (result.duration > 0) form.append('duration', String(Math.round(result.duration)));

    await telegramApi(env, 'sendVideo', form, 180000);
    await deleteMessage(env, chatId, statusMsg.message_id);
  } catch (error) {
    await deleteMessage(env, chatId, statusMsg.message_id);
    return sendMessage(
      env,
      chatId,
      `❌ Không thể tải video Facebook: <code>${escapeHtml(sanitizeErrorText(error?.message || error))}</code>`,
      { parse_mode: 'HTML' }
    );
  }
}

// ----------------------------------------------------
// Telegram Commands & Callbacks (/fb, /fbcookie, fb:*)
// ----------------------------------------------------
export async function handleFacebookCommand(env, chatId, arg, msg) {
  const fromId = msg?.from?.id;
  const trimmed = String(arg || '').trim();
  if (!trimmed) {
    return sendMessage(env, chatId, FB_INPUT_PROMPT, {
      reply_markup: {
        force_reply: true,
        selective: true,
        input_field_placeholder: 'https://www.facebook.com/reel/... hoặc fb.watch/...'
      }
    });
  }

  let forcePrivate = false;
  let target = trimmed;
  const privateMatch = trimmed.match(/^(?:private|-p)\s+(.+)$/i);
  if (privateMatch) {
    forcePrivate = true;
    target = privateMatch[1].trim();
  }

  return processAndSendFacebook(env, chatId, target, { fromId, forcePrivate });
}

function formatCookieSourceLabel(source) {
  if (source === 'kv') return 'Telegram /fbcookie (BOT_KV)';
  if (source === 'env') return 'Biến môi trường (FACEBOOK_COOKIES)';
  if (source === 'file') return 'File đĩa (FACEBOOK_COOKIES_FILE)';
  return 'Chưa cấu hình';
}

function buildCookieStatusPayload(state) {
  const lines = ['🍪 <b>Quản lý Cookie Facebook (Video Private)</b>', ''];
  if (state.configured) {
    const updated = state.updatedAt
      ? new Date(state.updatedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false })
      : 'Theo cấu hình server';
    lines.push(
      '• Trạng thái: ✅ <b>Đã nạp cookie</b>',
      `• Tài khoản (c_user): <code>${escapeHtml(maskUserId(state.cUser))}</code>`,
      `• Số cookie: <b>${state.count}</b> (${escapeHtml(state.format || 'saved')})`,
      `• Nguồn: ${escapeHtml(formatCookieSourceLabel(state.source))}`,
      `• Cập nhật: ${escapeHtml(updated)}`
    );
  } else {
    lines.push(
      '• Trạng thái: ⚠️ <b>Chưa cấu hình</b>',
      '• Video public vẫn tải bình thường không cần cookie.',
      '• Để tải video private (bạn bè, nhóm kín, story), hãy nạp cookie Facebook của bạn.'
    );
  }
  lines.push(
    '',
    '<i>🔒 Bảo mật: Tin nhắn chứa cookie sẽ được bot tự động xóa ngay sau khi lưu. Chỉ hoạt động cho Admin trong chat riêng.</i>'
  );

  const inline_keyboard = [
    [
      { text: '📥 Nạp cookie mới', callback_data: 'fb:cookie_prompt' },
      { text: '🧪 Kiểm tra cookie', callback_data: 'fb:cookie_test' }
    ],
    [
      { text: '📖 Hướng dẫn lấy cookie', callback_data: 'fb:cookie_guide' },
      ...(state.source === 'kv' ? [{ text: '🗑️ Xóa cookie', callback_data: 'fb:cookie_clear' }] : [])
    ]
  ];

  return { text: lines.join('\n'), reply_markup: { inline_keyboard } };
}

function buildCookieGuideText() {
  return [
    '📖 <b>Cách lấy Cookie Facebook để tải video Private</b>',
    '',
    '<b>Cách 1 (Khuyên dùng — 1 chạm, đầy đủ nhất):</b>',
    '1. Trên Chrome/Edge PC (hoặc Kiwi/Mises trên Android), cài extension <b>Get cookies.txt LOCALLY</b> hoặc <b>Cookie-Editor</b>.',
    '2. Đăng nhập tài khoản <code>facebook.com</code> của bạn.',
    '3. Bấm xuất file <code>cookies.txt</code> (hoặc <b>Export → JSON</b> trong Cookie-Editor).',
    '4. Gửi thẳng file đó vào <b>chat riêng với bot</b> kèm caption <code>/fbcookie</code> (hoặc bấm <b>📥 Nạp cookie mới</b> rồi reply file).',
    '',
    '<b>Cách 2 (Không cần cài extension — Chrome DevTools):</b>',
    '1. Mở <code>facebook.com</code> → nhấn <code>F12</code> → tab <b>Network</b> → chọn 1 request tới <code>facebook.com</code>.',
    '2. Copy dòng <code>Cookie:</code> trong Request Headers (phải có cả <code>c_user=...</code> và <code>xs=...</code>).',
    '3. Gửi vào chat riêng với bot: <code>/fbcookie c_user=...; xs=...</code>',
    '',
    '<i>⚠️ Lưu ý: Bot chỉ dùng cookie khi video public không truy cập được, giúp hạn chế tối đa rủi ro checkpoint tài khoản.</i>'
  ].join('\n');
}

async function downloadTelegramDocumentText(env, doc) {
  if (!doc?.file_id) return null;
  if (Number(doc.file_size || 0) > MAX_COOKIE_DOC_BYTES) {
    throw new Error('File cookie quá lớn (tối đa 2 MB).');
  }
  const fileInfo = await telegramApi(env, 'getFile', { file_id: doc.file_id });
  if (!fileInfo?.file_path) throw new Error('Không lấy được đường dẫn file từ Telegram.');
  const res = await fetchWithTimeout(
    `https://api.telegram.org/file/bot${env.BOT_TOKEN}/${fileInfo.file_path}`,
    { method: 'GET' },
    30000
  );
  if (!res.ok) throw new Error(`Không tải được file từ Telegram (HTTP ${res.status}).`);
  return await res.text();
}

async function ingestFacebookCookieMessage(env, msg, rawArg = '') {
  const chatId = msg?.chat?.id;
  const fromId = msg?.from?.id;
  const isPrivateDm = msg?.chat?.type === 'private';

  if (!isAdminUser(env, chatId, fromId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được quản lý cookie Facebook.');
  }
  if (!isPrivateDm) {
    if (msg?.message_id) await deleteMessage(env, chatId, msg.message_id);
    return sendMessage(
      env,
      chatId,
      '⛔ Vì lý do bảo mật, hãy gửi lệnh <code>/fbcookie</code> trong <b>chat riêng (DM)</b> với bot — không gửi cookie vào nhóm!',
      { parse_mode: 'HTML' }
    );
  }

  // Always delete message carrying raw cookies immediately
  if (msg?.message_id) {
    await deleteMessage(env, chatId, msg.message_id);
  }

  let rawCookieData = String(rawArg || '').trim();
  if (!rawCookieData && msg?.document) {
    try {
      rawCookieData = await downloadTelegramDocumentText(env, msg.document);
    } catch (err) {
      return sendMessage(env, chatId, `❌ ${escapeHtml(err?.message || err)}`, { parse_mode: 'HTML' });
    }
  }

  if (!rawCookieData) {
    return sendMessage(env, chatId, '⚠️ Không tìm thấy nội dung cookie. Hãy dán chuỗi cookie hoặc đính kèm file <code>cookies.txt</code> / <code>.json</code>.', {
      parse_mode: 'HTML'
    });
  }

  const saved = await saveFacebookCookies(env, rawCookieData);
  if (!saved.ok) {
    return sendMessage(env, chatId, `❌ <b>Lưu cookie thất bại:</b> ${escapeHtml(saved.error)}`, { parse_mode: 'HTML' });
  }

  const testRes = await testFacebookCookies(saved.cookies);
  const testLine = testRes.valid
    ? `• Kiểm tra trực tiếp: ✅ ${escapeHtml(testRes.detail)}`
    : `• Kiểm tra trực tiếp: ⚠️ ${escapeHtml(testRes.detail)}`;

  return sendMessage(
    env,
    chatId,
    [
      '✅ <b>Đã lưu cookie Facebook thành công!</b> <i>(Tin nhắn chứa cookie đã được xóa tự động)</i>',
      '',
      `• Tài khoản (c_user): <code>${escapeHtml(maskUserId(saved.cUser))}</code>`,
      `• Số cookie: <b>${saved.count}</b> (định dạng: <code>${escapeHtml(saved.format)}</code>)`,
      testLine,
      '',
      '👉 Giờ bạn có thể dán trực tiếp link video Facebook public hoặc private vào chat để bot tự tải.'
    ].join('\n'),
    { parse_mode: 'HTML' }
  );
}

export async function handleFacebookCookieCommand(env, chatId, arg, msg) {
  const fromId = msg?.from?.id;
  if (!isAdminUser(env, chatId, fromId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được quản lý cookie Facebook.');
  }

  const trimmed = String(arg || '').trim();
  const sub = trimmed.toLowerCase();

  // If document attached with /fbcookie caption, or raw cookie payload passed as arg
  if (msg?.document || (trimmed && !['status', 'test', 'check', 'clear', 'del', 'delete', 'remove', 'guide', 'help'].includes(sub))) {
    return ingestFacebookCookieMessage(env, msg, trimmed);
  }

  if (sub === 'guide' || sub === 'help') {
    return sendMessage(env, chatId, buildCookieGuideText(), { parse_mode: 'HTML' });
  }

  if (sub === 'clear' || sub === 'del' || sub === 'delete' || sub === 'remove') {
    await clearFacebookCookies(env);
    return sendMessage(env, chatId, '🗑️ <b>Đã xóa cookie Facebook lưu trong bot.</b>', { parse_mode: 'HTML' });
  }

  if (sub === 'test' || sub === 'check') {
    const state = await loadFacebookCookies(env);
    if (!state.configured) {
      return sendMessage(env, chatId, '⚠️ Chưa có cookie Facebook nào được cấu hình. Gõ <code>/fbcookie guide</code> để xem cách nạp.', {
        parse_mode: 'HTML'
      });
    }
    const statusMsg = await sendMessage(env, chatId, '🧪 Đang kiểm tra phiên đăng nhập Facebook...');
    const check = await testFacebookCookies(state.cookies);
    await deleteMessage(env, chatId, statusMsg.message_id);
    const icon = check.valid ? '✅' : check.status === 'checkpoint' ? '⚠️' : '❌';
    return sendMessage(
      env,
      chatId,
      [
        `${icon} <b>Kết quả kiểm tra Cookie Facebook</b>`,
        '',
        `• Tài khoản: <code>${escapeHtml(maskUserId(state.cUser))}</code> (${state.count} cookies)`,
        `• Trạng thái: ${escapeHtml(check.detail)}`
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  }

  const state = await loadFacebookCookies(env);
  const payload = buildCookieStatusPayload(state);
  return sendMessage(env, chatId, payload.text, {
    parse_mode: 'HTML',
    reply_markup: payload.reply_markup
  });
}

export async function handleFacebookCookieReply(env, msg) {
  const rawText = String(msg?.text || msg?.caption || '').trim();
  return ingestFacebookCookieMessage(env, msg, rawText);
}

export async function handleFacebookCallback(env, cb) {
  const data = String(cb.data || '');
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const fromId = cb.from?.id;

  if (!isAdminUser(env, chatId, fromId)) {
    return answerCallbackQuery(env, cb.id, '⛔ Chỉ quản trị viên mới có quyền thao tác.', { show_alert: true });
  }

  if (data === 'fb:cookie_guide') {
    await answerCallbackQuery(env, cb.id);
    return sendMessage(env, chatId, buildCookieGuideText(), { parse_mode: 'HTML' });
  }

  if (data === 'fb:cookie_prompt') {
    if (cb.message?.chat?.type !== 'private') {
      return answerCallbackQuery(env, cb.id, '⛔ Hãy mở chat riêng (DM) với bot để nạp cookie.', { show_alert: true });
    }
    await answerCallbackQuery(env, cb.id);
    return sendMessage(env, chatId, FB_COOKIE_INPUT_PROMPT, {
      reply_markup: {
        force_reply: true,
        selective: true,
        input_field_placeholder: 'Dán c_user=...; xs=... hoặc gửi file cookies.txt / .json'
      }
    });
  }

  if (data === 'fb:cookie_test') {
    const state = await loadFacebookCookies(env);
    if (!state.configured) {
      return answerCallbackQuery(env, cb.id, '⚠️ Chưa có cookie Facebook để kiểm tra.', { show_alert: true });
    }
    await answerCallbackQuery(env, cb.id, '🧪 Đang kiểm tra cookie...');
    const check = await testFacebookCookies(state.cookies);
    const icon = check.valid ? '✅' : check.status === 'checkpoint' ? '⚠️' : '❌';
    return sendMessage(
      env,
      chatId,
      `${icon} <b>Kiểm tra Cookie (${escapeHtml(maskUserId(state.cUser))}):</b> ${escapeHtml(check.detail)}`,
      { parse_mode: 'HTML' }
    );
  }

  if (data === 'fb:cookie_clear') {
    await answerCallbackQuery(env, cb.id);
    if (messageId) {
      return editMessageText(
        env,
        chatId,
        messageId,
        '⚠️ <b>Xác nhận xóa cookie Facebook khỏi bot?</b>\nSau khi xóa, bot sẽ chỉ tải được video Facebook public.',
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Xóa ngay', callback_data: 'fb:cookie_clear_yes' },
                { text: '❌ Hủy', callback_data: 'fb:cookie_status' }
              ]
            ]
          }
        }
      ).catch(() => {});
    }
    return;
  }

  if (data === 'fb:cookie_clear_yes') {
    await clearFacebookCookies(env);
    await answerCallbackQuery(env, cb.id, '🗑️ Đã xóa cookie Facebook!');
    const state = await loadFacebookCookies(env);
    const payload = buildCookieStatusPayload(state);
    if (messageId) {
      return editMessageText(env, chatId, messageId, payload.text, {
        parse_mode: 'HTML',
        reply_markup: payload.reply_markup
      }).catch(() => {});
    }
    return;
  }

  if (data === 'fb:cookie_status') {
    await answerCallbackQuery(env, cb.id);
    const state = await loadFacebookCookies(env);
    const payload = buildCookieStatusPayload(state);
    if (messageId) {
      return editMessageText(env, chatId, messageId, payload.text, {
        parse_mode: 'HTML',
        reply_markup: payload.reply_markup
      }).catch(() => {});
    }
    return;
  }

  return answerCallbackQuery(env, cb.id);
}
