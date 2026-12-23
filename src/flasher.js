import {
  escapeHtml,
  getAdminChatIds,
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  fetchWithTimeout
} from './telegram.js';

const DEFAULT_BRIDGE_URL = 'http://172.18.0.1:18765';
const ADMIN_FLASHER_URL = 'https://admin.aiths.cloud/oneplus?tab=flasher';
const VALID_ACTIONS = new Set(['approve', 'reject', 'unpublish', 'retry', 'check-now']);
const BUILD_ID_RE = /^[a-z0-9][a-z0-9._-]{1,60}$/i;

const STATUS_META = {
  draft: { icon: '⏳', label: 'Chờ duyệt', rank: 0 },
  building: { icon: '🔨', label: 'Đang build', rank: 1 },
  queued: { icon: '📋', label: 'Xếp hàng', rank: 2 },
  published: { icon: '🟢', label: 'Công khai', rank: 3 },
  failed: { icon: '❌', label: 'Lỗi', rank: 4 },
  rejected: { icon: '🗑️', label: 'Đã xóa nháp', rank: 5 },
  superseded: { icon: '📦', label: 'Đã thay thế', rank: 6 }
};

function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1.length !== s2.length || s1.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i += 1) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function isAdminChat(env, chatId) {
  return getAdminChatIds(env).includes(String(chatId));
}

function formatSizeGb(bytes) {
  if (!bytes || !Number.isFinite(Number(bytes))) return '—';
  return `${(Number(bytes) / 1e9).toFixed(2)} GB`;
}

function formatVnEpoch(epochSec) {
  if (!epochSec) return '—';
  const d = new Date(Number(epochSec) * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

function shortBuildLabel(build) {
  const region = build.region || '';
  const ver = build.short_version || build.version || build.id;
  const label = `${region} ${ver}`.trim();
  return label.length > 22 ? label.slice(0, 22) : label;
}

export async function callFlasherBridge(env, path, options = {}) {
  const base = String(env.AGY_BRIDGE_URL || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const secret = String(env.VPS_AUTH_SECRET || '').trim();
  if (!secret) {
    return { ok: false, status: 500, data: { ok: false, error: 'VPS_AUTH_SECRET chưa được cấu hình.' } };
  }
  const headers = {
    'x-internal-secret': secret,
    ...(options.body !== undefined ? { 'content-type': 'application/json' } : {})
  };
  try {
    const res = await fetchWithTimeout(
      `${base}${path}`,
      {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined
      },
      options.timeoutMs || 25000
    );
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    return { ok: res.ok && data?.ok !== false, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      data: { ok: false, error: `Không kết nối được agy-bridge: ${err?.message || err}` }
    };
  }
}

export function sortBuildsForDisplay(builds = []) {
  return [...builds].sort((a, b) => {
    const ra = STATUS_META[a.status]?.rank ?? 9;
    const rb = STATUS_META[b.status]?.rank ?? 9;
    if (ra !== rb) return ra - rb;
    return Number(b.created || 0) - Number(a.created || 0);
  });
}

export function formatFlasherStatusMessage(statusData, banner = '') {
  const builds = sortBuildsForDisplay(statusData?.builds || []);
  const drafts = builds.filter((b) => b.status === 'draft').length;
  const published = builds.filter((b) => b.status === 'published').length;
  const freeGb = statusData?.free_gb ?? '?';
  const minGb = statusData?.min_free_gb ?? 60;

  const lines = ['📦 <b>OnePlus Flasher · Danh sách gói build</b>'];
  if (banner) {
    lines.push('', banner);
  }
  lines.push(
    '',
    `💾 Ổ đĩa trống: <b>${escapeHtml(freeGb)} GB</b> (tối thiểu ${escapeHtml(minGb)} GB)`,
    `📊 Chờ duyệt: <b>${drafts}</b> · Công khai: <b>${published}</b> · Tổng: <b>${builds.length}</b>`
  );

  if (builds.length === 0) {
    lines.push('', '<i>Chưa có bản build nào. Bấm "Quét OTA mới" để kiểm tra.</i>');
    return lines.join('\n');
  }

  const visible = builds.slice(0, 8);
  lines.push('');
  for (const b of visible) {
    const meta = STATUS_META[b.status] || { icon: '•', label: b.status };
    lines.push(`${meta.icon} <b>${escapeHtml(b.id)}</b> — <i>${escapeHtml(meta.label)}</i> (${escapeHtml(formatSizeGb(b.size))})`);
    const timePart = b.built
      ? `xong ${formatVnEpoch(b.built)}`
      : `tạo ${formatVnEpoch(b.created)}`;
    lines.push(`   • ${escapeHtml(b.region || '')} · ${escapeHtml(b.short_version || b.version || '')} · ${escapeHtml(timePart)}`);
    if (b.status === 'building' && b.step) {
      lines.push(`   • Tiến độ: <code>${escapeHtml(b.step)}</code>`);
    }
    if (b.status === 'draft' && b.preview_url) {
      lines.push(`   • <a href="${escapeHtml(b.preview_url)}">📥 Tải thử gói nháp</a>`);
    }
    if (b.status === 'published' && b.public_url) {
      lines.push(`   • <a href="${escapeHtml(b.public_url)}">📥 Link công khai</a>`);
    }
    if (b.error) {
      lines.push(`   • ⚠️ <code>${escapeHtml(String(b.error).slice(0, 120))}</code>`);
    }
  }
  if (builds.length > visible.length) {
    lines.push('', `<i>… còn ${builds.length - visible.length} bản cũ hơn — xem đầy đủ trên admin.aiths.cloud</i>`);
  }
  return lines.join('\n');
}

export function buildFlasherKeyboard(statusData) {
  const builds = sortBuildsForDisplay(statusData?.builds || []);
  const rows = [];

  for (const b of builds.filter((x) => x.status === 'draft').slice(0, 4)) {
    const short = shortBuildLabel(b);
    const cbApprove = `fl:approve:${b.id}`;
    const cbReject = `fl:reject:${b.id}`;
    const row = [];
    if (cbApprove.length <= 64) row.push({ text: `✅ Duyệt ${short}`, callback_data: cbApprove });
    if (cbReject.length <= 64) row.push({ text: `🗑️ Xóa`, callback_data: cbReject });
    if (b.preview_url) row.push({ text: '📥 Tải', url: b.preview_url });
    if (row.length) rows.push(row);
  }

  for (const b of builds.filter((x) => x.status === 'published').slice(0, 4)) {
    const short = shortBuildLabel(b);
    const cbUnpub = `fl:unpublish:${b.id}`;
    const row = [];
    if (cbUnpub.length <= 64) row.push({ text: `⬇️ Gỡ ${short}`, callback_data: cbUnpub });
    if (b.public_url) row.push({ text: '📥 Link', url: b.public_url });
    if (row.length) rows.push(row);
  }

  for (const b of builds.filter((x) => x.status === 'failed').slice(0, 2)) {
    const short = shortBuildLabel(b);
    const cbRetry = `fl:retry:${b.id}`;
    if (cbRetry.length <= 64) {
      rows.push([{ text: `🔄 Build lại ${short}`, callback_data: cbRetry }]);
    }
  }

  rows.push([
    { text: '🔍 Quét OTA mới', callback_data: 'fl:check-now' },
    { text: '🔄 Làm mới', callback_data: 'fl:list' }
  ]);
  rows.push([{ text: '🌐 Mở Admin Hub (admin.aiths.cloud)', url: ADMIN_FLASHER_URL }]);

  return { inline_keyboard: rows };
}

export async function handleFlasherCommand(env, chatId) {
  if (!isAdminChat(env, chatId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được quản lý OnePlus Flasher.');
  }
  const res = await callFlasherBridge(env, '/flasher/status');
  if (!res.ok) {
    return sendMessage(env, chatId, `❌ Không đọc được trạng thái OnePlus Flasher: <code>${escapeHtml(res.data?.error || 'Unknown')}</code>`, {
      parse_mode: 'HTML'
    });
  }
  return sendMessage(env, chatId, formatFlasherStatusMessage(res.data), {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: buildFlasherKeyboard(res.data)
  });
}

async function renderUpdatedMessage(env, chatId, messageId, statusData, banner = '') {
  const text = formatFlasherStatusMessage(statusData, banner);
  const replyMarkup = buildFlasherKeyboard(statusData);
  if (messageId) {
    try {
      await editMessageText(env, chatId, messageId, text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: replyMarkup
      });
      return;
    } catch (err) {
      if (String(err?.message || '').includes('message is not modified')) return;
    }
  }
  await sendMessage(env, chatId, text, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: replyMarkup
  });
}

export async function handleFlasherCallback(env, cb) {
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const data = String(cb.data || '');

  if (!isAdminChat(env, chatId)) {
    return answerCallbackQuery(env, cb.id, '⛔ Chỉ quản trị viên mới được thao tác.', { show_alert: true });
  }

  if (data === 'fl:list') {
    const res = await callFlasherBridge(env, '/flasher/status');
    if (!res.ok) {
      return answerCallbackQuery(env, cb.id, `❌ ${res.data?.error || 'Lỗi tải trạng thái'}`, { show_alert: true });
    }
    await answerCallbackQuery(env, cb.id, '🔄 Đã cập nhật danh sách.');
    return renderUpdatedMessage(env, chatId, messageId, res.data);
  }

  if (data === 'fl:check-now') {
    const res = await callFlasherBridge(env, '/flasher/action', {
      method: 'POST',
      body: { action: 'check-now' }
    });
    if (!res.ok) {
      return answerCallbackQuery(env, cb.id, `❌ ${res.data?.error || 'Lỗi kiểm tra OTA'}`, { show_alert: true });
    }
    await answerCallbackQuery(env, cb.id, '🔍 Đã yêu cầu kiểm tra OTA mới!');
    if (res.data?.status) {
      return renderUpdatedMessage(env, chatId, messageId, res.data.status, '🔍 <i>Đã gửi lệnh kiểm tra OTA mới ngay.</i>');
    }
    return;
  }

  const m = data.match(/^fl:(approve|reject|unpublish|retry):([a-z0-9][a-z0-9._-]{1,60})$/i);
  if (!m) {
    return answerCallbackQuery(env, cb.id, '⚠️ Thao tác không hợp lệ.', { show_alert: true });
  }
  const [, action, id] = m;
  const res = await callFlasherBridge(env, '/flasher/action', {
    method: 'POST',
    body: { action, id }
  });
  if (!res.ok) {
    return answerCallbackQuery(env, cb.id, `❌ ${String(res.data?.error || 'Thao tác thất bại').slice(0, 180)}`, {
      show_alert: true
    });
  }

  const msgText = String(res.data?.message || `Đã ${action} ${id}.`);
  await answerCallbackQuery(env, cb.id, `✅ ${msgText.slice(0, 180)}`);

  const statusData = res.data?.status || (await callFlasherBridge(env, '/flasher/status')).data;
  if (statusData?.builds) {
    const icons = { approve: '✅', reject: '🗑️', unpublish: '⬇️', retry: '🔄' };
    const banner = `${icons[action] || '✅'} <b>${escapeHtml(msgText)}</b>`;
    return renderUpdatedMessage(env, chatId, messageId, statusData, banner);
  }
}

export async function handleInternalFlasherRequest(request, env, pathname, jsonResponse) {
  const expected = String(env.INTERNAL_AUTH_SECRET || '').trim();
  const provided = request.headers.get('x-internal-secret') || '';
  if (!expected || !timingSafeEqualStr(provided, expected)) {
    return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
  }

  if (request.method === 'GET' && pathname === '/internal/flasher/status') {
    const res = await callFlasherBridge(env, '/flasher/status');
    return jsonResponse(res.data, res.status);
  }

  if (request.method === 'POST' && pathname === '/internal/flasher/action') {
    const payload = await request.json().catch(() => null);
    const action = String(payload?.action || '').trim();
    const id = String(payload?.id || '').trim();
    if (!VALID_ACTIONS.has(action)) {
      return jsonResponse({ ok: false, error: `Thao tác không hợp lệ: ${action}` }, 400);
    }
    if (action !== 'check-now' && !BUILD_ID_RE.test(id)) {
      return jsonResponse({ ok: false, error: `Build ID không hợp lệ: ${id}` }, 400);
    }
    const res = await callFlasherBridge(env, '/flasher/action', {
      method: 'POST',
      body: { action, ...(id ? { id } : {}) }
    });
    return jsonResponse(res.data, res.status);
  }

  const logMatch = pathname.match(/^\/internal\/flasher\/log\/([a-z0-9][a-z0-9._-]{1,60})$/i);
  if (request.method === 'GET' && logMatch) {
    const res = await callFlasherBridge(env, `/flasher/log/${encodeURIComponent(logMatch[1])}`);
    return jsonResponse(res.data, res.status);
  }

  return jsonResponse({ ok: false, error: 'Not Found' }, 404);
}
