import { escapeHtml, getAdminChatIds, sendMessage } from './telegram.js';

const DOKPLOY_DASHBOARD_URL = 'https://dokploy.aiths.cloud';
const VPS_MANAGER_URL = 'https://vps.aiths.cloud';
const MAX_ERROR_CHARS = 1200;
const MAX_TELEGRAM_CHARS = 3900;

function timingSafeEqual(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  const len = Math.max(strA.length, strB.length);
  let diff = strA.length ^ strB.length;
  for (let i = 0; i < len; i++) {
    diff |= (strA.charCodeAt(i) || 0) ^ (strB.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function verifyDokploySecret(request, env) {
  const expected = String(env?.DOKPLOY_WEBHOOK_SECRET || '').trim();
  if (!expected) return true;

  const headerSecret = request.headers.get('x-dokploy-secret') || request.headers.get('x-webhook-secret') || '';
  if (headerSecret && timingSafeEqual(headerSecret.trim(), expected)) return true;

  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch && timingSafeEqual(bearerMatch[1].trim(), expected)) return true;

  return false;
}

function formatVietnamTime(timestamp) {
  const date = timestamp ? new Date(timestamp) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return safeDate.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function normalizeUrl(rawUrl, fallbackBase = DOKPLOY_DASHBOARD_URL) {
  const val = String(rawUrl || '').trim();
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val;
  if (val.startsWith('/')) return `${fallbackBase.replace(/\/+$/, '')}${val}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(val)) return `https://${val}`;
  return '';
}

function parseDomains(domainsRaw) {
  if (!domainsRaw) return [];
  const list = Array.isArray(domainsRaw)
    ? domainsRaw.map((d) => (typeof d === 'string' ? d : d?.host || '')).filter(Boolean)
    : String(domainsRaw).split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set(list)];
}

function truncateLogTail(text, maxChars = MAX_ERROR_CHARS) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (raw.length <= maxChars) return raw;
  return `… (đã rút gọn)\n${raw.slice(-maxChars)}`;
}

function buildProgressBar(value, width = 10) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  const clamped = Math.max(0, Math.min(100, num));
  const filled = Math.round((clamped / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function detectEventKind(body) {
  const type = String(body.type || '').toLowerCase();
  const alertType = String(body.alertType || '').toLowerCase();
  const title = String(body.title || '').toLowerCase();
  const message = String(body.message || '').toLowerCase();
  const status = String(body.status || '').toLowerCase();

  if (title === 'test notification' || message.includes('hi, from dokploy')) {
    return 'test';
  }
  if (alertType === 'server-threshold' || status === 'alert' || (body.serverName && body.threshold !== undefined)) {
    return 'server-threshold';
  }
  if (type === 'build' || title.includes('build success') || title.includes('build error')) {
    return status === 'error' || status === 'failed' || title.includes('error') || title.includes('fail')
      ? 'build-error'
      : 'build-success';
  }
  if (type === 'dokploy-backup' || title.includes('dokploy backup')) {
    return 'dokploy-backup';
  }
  if (type === 'dokploy-restart' || title.includes('dokploy server restarted') || title.includes('dokploy restart')) {
    return 'dokploy-restart';
  }
  if (type === 'docker-cleanup' || title.includes('docker cleanup')) {
    return 'docker-cleanup';
  }
  if (body.volumeName || title.includes('volume backup')) {
    return 'volume-backup';
  }
  if (body.databaseName || body.databaseType || title.includes('database backup')) {
    return 'database-backup';
  }
  return 'generic';
}

function isErrorStatus(body) {
  const status = String(body.status || '').toLowerCase();
  const type = String(body.type || '').toLowerCase();
  const title = String(body.title || '').toLowerCase();
  return (
    status === 'error' ||
    status === 'failed' ||
    type === 'error' ||
    title.includes('fail') ||
    title.includes('error') ||
    title.includes('lỗi')
  );
}

export function formatDokployNotification(body, env = {}) {
  const dokployBase = String(env.DOKPLOY_DASHBOARD_URL || DOKPLOY_DASHBOARD_URL).replace(/\/+$/, '');
  const kind = detectEventKind(body);
  const timeStr = formatVietnamTime(body.timestamp);
  const lines = [];
  const buttons = [];

  const buildLink = normalizeUrl(body.buildLink || body.link || body.url, dokployBase);
  const domains = parseDomains(body.domains);
  const isError = isErrorStatus(body);

  if (kind === 'test') {
    lines.push('✅ <b>Dokploy Custom Notification — Kết Nối Thành Công</b>');
    lines.push('');
    lines.push('🔔 Webhook nhận thông báo từ <b>Dokploy</b> đã kết nối tới <b>@control_prj_bot</b>.');
    if (body.message) lines.push(`💬 <b>Tin nhắn test:</b> <code>${escapeHtml(body.message)}</code>`);
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else if (kind === 'build-success') {
    lines.push('🚀 <b>Dokploy · Deploy Thành Công</b>');
    lines.push('');
    if (body.projectName) lines.push(`📁 <b>Dự án:</b> <code>${escapeHtml(body.projectName)}</code>`);
    if (body.applicationName) {
      const appType = body.applicationType ? ` (${escapeHtml(body.applicationType)})` : '';
      lines.push(`📦 <b>Ứng dụng:</b> <b>${escapeHtml(body.applicationName)}</b>${appType}`);
    }
    if (domains.length > 0) {
      const links = domains
        .slice(0, 4)
        .map((d) => {
          const href = normalizeUrl(d);
          return href ? `<a href="${escapeHtml(href)}">${escapeHtml(d)}</a>` : `<code>${escapeHtml(d)}</code>`;
        })
        .join(' · ');
      lines.push(`🌐 <b>Tên miền:</b> ${links}`);
    }

    const row = [];
    const primaryDomainUrl = domains.length > 0 ? normalizeUrl(domains[0]) : '';
    if (primaryDomainUrl) row.push({ text: '🌐 Mở Ứng Dụng', url: primaryDomainUrl });
    if (buildLink) row.push({ text: '📋 Xem Build Log', url: buildLink });
    else row.push({ text: '🖥️ Mở Dokploy', url: dokployBase });
    if (row.length) buttons.push(row);
  } else if (kind === 'build-error') {
    lines.push('❌ <b>Dokploy · Lỗi Build / Deploy</b>');
    lines.push('');
    if (body.projectName) lines.push(`📁 <b>Dự án:</b> <code>${escapeHtml(body.projectName)}</code>`);
    if (body.applicationName) {
      const appType = body.applicationType ? ` (${escapeHtml(body.applicationType)})` : '';
      lines.push(`📦 <b>Ứng dụng:</b> <b>${escapeHtml(body.applicationName)}</b>${appType}`);
    }
    const errText = truncateLogTail(body.errorMessage || body.message);
    if (errText) {
      lines.push('⚠️ <b>Chi tiết lỗi:</b>');
      lines.push(`<pre>${escapeHtml(errText)}</pre>`);
    }
    buttons.push([
      { text: buildLink ? '📋 Xem Log Lỗi' : '🖥️ Mở Dokploy', url: buildLink || dokployBase },
    ]);
  } else if (kind === 'server-threshold') {
    const metricType = String(body.type || 'Tài nguyên').toUpperCase();
    const metricIcon = metricType === 'CPU' ? '🔥' : metricType === 'MEMORY' ? '🧠' : '🚨';
    const currentNum = Number(body.currentValue);
    const thresholdNum = Number(body.threshold);

    lines.push(`${metricIcon} <b>Dokploy · Cảnh Báo ${escapeHtml(metricType)} Server</b>`);
    lines.push('');
    if (body.serverName) lines.push(`🖥️ <b>Máy chủ:</b> <code>${escapeHtml(body.serverName)}</code>`);
    if (Number.isFinite(currentNum)) {
      const bar = buildProgressBar(currentNum);
      const thrStr = Number.isFinite(thresholdNum) ? ` / ngưỡng <b>${thresholdNum.toFixed(1)}%</b>` : '';
      lines.push(`📊 <b>Mức dùng:</b> <b>${currentNum.toFixed(1)}%</b>${thrStr}`);
      if (bar) lines.push(`<code>${bar}</code>`);
    }
    if (body.message) lines.push(`📝 <b>Chi tiết:</b> ${escapeHtml(body.message)}`);

    buttons.push([
      { text: '🖥️ Mở Dokploy', url: dokployBase },
      { text: '📊 VPS Manager', url: VPS_MANAGER_URL },
    ]);
  } else if (kind === 'database-backup') {
    lines.push(isError ? '❌ <b>Dokploy · Backup Database Thất Bại</b>' : '🗄️ <b>Dokploy · Backup Database Thành Công</b>');
    lines.push('');
    if (body.projectName) lines.push(`📁 <b>Dự án:</b> <code>${escapeHtml(body.projectName)}</code>`);
    if (body.applicationName) lines.push(`📦 <b>Dịch vụ:</b> <b>${escapeHtml(body.applicationName)}</b>`);
    if (body.databaseName || body.databaseType) {
      const dbType = body.databaseType ? ` (${escapeHtml(body.databaseType)})` : '';
      lines.push(`🗃️ <b>Database:</b> <code>${escapeHtml(body.databaseName || 'N/A')}</code>${dbType}`);
    }
    if (isError && body.errorMessage) {
      lines.push('⚠️ <b>Chi tiết lỗi:</b>');
      lines.push(`<pre>${escapeHtml(truncateLogTail(body.errorMessage))}</pre>`);
    }
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else if (kind === 'volume-backup') {
    lines.push(isError ? '❌ <b>Dokploy · Backup Volume Thất Bại</b>' : '💾 <b>Dokploy · Backup Volume Thành Công</b>');
    lines.push('');
    if (body.projectName) lines.push(`📁 <b>Dự án:</b> <code>${escapeHtml(body.projectName)}</code>`);
    if (body.applicationName) {
      const svcType = body.serviceType ? ` (${escapeHtml(body.serviceType)})` : '';
      lines.push(`📦 <b>Dịch vụ:</b> <b>${escapeHtml(body.applicationName)}</b>${svcType}`);
    }
    if (body.volumeName) lines.push(`💿 <b>Volume:</b> <code>${escapeHtml(body.volumeName)}</code>`);
    if (body.backupSize) lines.push(`📏 <b>Dung lượng:</b> <code>${escapeHtml(body.backupSize)}</code>`);
    if (isError && body.errorMessage) {
      lines.push('⚠️ <b>Chi tiết lỗi:</b>');
      lines.push(`<pre>${escapeHtml(truncateLogTail(body.errorMessage))}</pre>`);
    }
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else if (kind === 'dokploy-backup') {
    lines.push(isError ? '❌ <b>Dokploy · Backup Hệ Thống Thất Bại</b>' : '🛡️ <b>Dokploy · Backup Hệ Thống Thành Công</b>');
    lines.push('');
    if (body.backupType) lines.push(`📦 <b>Loại:</b> ${escapeHtml(body.backupType)}`);
    if (body.backupSize) lines.push(`📏 <b>Dung lượng:</b> <code>${escapeHtml(body.backupSize)}</code>`);
    if (isError && body.errorMessage) {
      lines.push('⚠️ <b>Chi tiết lỗi:</b>');
      lines.push(`<pre>${escapeHtml(truncateLogTail(body.errorMessage))}</pre>`);
    }
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else if (kind === 'dokploy-restart') {
    lines.push('🔄 <b>Dokploy · Đã Khởi Động Lại</b>');
    lines.push('');
    lines.push('⚙️ Hệ thống quản trị Dokploy vừa khởi động lại thành công.');
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else if (kind === 'docker-cleanup') {
    lines.push('🧹 <b>Dokploy · Dọn Dẹp Docker Hoàn Tất</b>');
    lines.push('');
    const detail = body.cleanupMessage || body.message;
    if (detail) lines.push(`📝 <b>Chi tiết:</b> ${escapeHtml(truncateLogTail(detail, 800))}`);
    buttons.push([{ text: '🖥️ Mở Dokploy', url: dokployBase }]);
  } else {
    const title = body.title || body.applicationName || body.name || 'Dokploy Notification';
    const message = body.message || body.description || body.details || '';
    const lowerTitle = String(title).toLowerCase();
    const lowerMessage = String(message).toLowerCase();
    const status = String(body.status || '').toLowerCase();

    let icon = 'ℹ️';
    if (status === 'success' || lowerTitle.includes('success') || lowerTitle.includes('thành công') || lowerMessage.includes('success')) icon = '🚀';
    else if (isError || lowerMessage.includes('error')) icon = '❌';
    else if (lowerTitle.includes('restart') || lowerTitle.includes('khởi động lại')) icon = '🔄';
    else if (lowerTitle.includes('warning') || lowerTitle.includes('cảnh báo')) icon = '⚠️';

    lines.push(`${icon} <b>Dokploy · ${escapeHtml(title)}</b>`);
    lines.push('');
    if (body.projectName) lines.push(`📁 <b>Dự án:</b> <code>${escapeHtml(body.projectName)}</code>`);
    if (body.applicationName && body.applicationName !== title) {
      lines.push(`📦 <b>Ứng dụng:</b> <b>${escapeHtml(body.applicationName)}</b>`);
    }
    if (message) lines.push(`📝 <b>Chi tiết:</b>\n${escapeHtml(truncateLogTail(message, 1200))}`);
    if (buildLink) buttons.push([{ text: '🔗 Xem Chi Tiết', url: buildLink }]);
  }

  lines.push('');
  lines.push(`🕒 <b>Thời gian:</b> <code>${timeStr}</code>`);

  let text = lines.join('\n');
  if (text.length > MAX_TELEGRAM_CHARS) {
    text = `${text.slice(0, MAX_TELEGRAM_CHARS - 20)}\n… (đã rút gọn)`;
  }

  const replyMarkup = buttons.length > 0 ? { inline_keyboard: buttons } : undefined;
  return { kind, text, replyMarkup };
}

export async function handleDokployWebhook(request, env, jsonResponse) {
  if (!verifyDokploySecret(request, env)) {
    return jsonResponse({ ok: false, error: 'Unauthorized: invalid Dokploy webhook secret' }, 401);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'Invalid JSON payload' }, 400);
  }

  const hasContent = Boolean(
    body.title ||
      body.message ||
      body.applicationName ||
      body.name ||
      body.description ||
      body.details ||
      body.serverName ||
      body.databaseName ||
      body.volumeName
  );
  if (!hasContent) {
    return jsonResponse({ ok: false, error: 'Missing notification fields in payload' }, 400);
  }

  const adminIds = getAdminChatIds(env);
  if (adminIds.length === 0) {
    return jsonResponse({ ok: false, error: 'No ADMIN_CHAT_IDS configured' }, 500);
  }

  try {
    const { kind, text, replyMarkup } = formatDokployNotification(body, env);
    const extra = {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    };
    await Promise.all(adminIds.map((chatId) => sendMessage(env, chatId, text, extra)));
    return jsonResponse({ ok: true, success: true, event: kind, sentTo: adminIds.length });
  } catch (error) {
    return jsonResponse({ ok: false, error: 'Failed to send Telegram notification: ' + error.message }, 500);
  }
}
