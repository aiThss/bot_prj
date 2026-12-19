import {
  escapeHtml,
  getAdminChatIds,
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  fetchWithTimeout
} from './telegram.js';

const DEFAULT_BRIDGE_URL = 'http://172.18.0.1:18765';
const WEB_RC_URL = 'https://antigravity.google.com';
const MODES = ['auto', 'plan', 'sandbox'];
const ACCOUNTS = ['acc1', 'acc2'];
const MODE_LABELS = {
  auto: 'auto (tự chạy hết)',
  plan: 'plan (chỉ lập kế hoạch)',
  sandbox: 'sandbox (giới hạn)'
};

function getBridgeUrl(env) {
  return String(env.AGY_BRIDGE_URL || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
}

function getBridgeSecret(env) {
  return String(env.VPS_AUTH_SECRET || '').trim();
}

export function isAgyAdmin(env, chatId) {
  return getAdminChatIds(env).includes(String(chatId));
}

export function accountLabel(accId) {
  return accId === 'acc2' ? 'TK 2' : 'TK 1';
}

async function bridgeFetch(env, path, opts = {}, timeoutMs = 15000) {
  const url = `${getBridgeUrl(env)}${path}`;
  const headers = {
    'x-internal-secret': getBridgeSecret(env),
    ...(opts.body ? { 'content-type': 'application/json' } : {}),
    ...(opts.headers || {})
  };
  const res = await fetchWithTimeout(url, { ...opts, headers }, timeoutMs);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function loadState(env, chatId) {
  const raw = await env.BOT_KV.get(`agy_state:${chatId}`, { type: 'json' });
  const account = ACCOUNTS.includes(raw?.account) ? raw.account : 'acc1';
  const conversations = {
    acc1: String(raw?.conversations?.acc1 || (account === 'acc1' ? raw?.conversationId || '' : '')),
    acc2: String(raw?.conversations?.acc2 || (account === 'acc2' ? raw?.conversationId || '' : ''))
  };
  return {
    account,
    project: String(raw?.project || ''),
    conversations,
    mode: MODES.includes(raw?.mode) ? raw.mode : 'auto',
    activeJobId: String(raw?.activeJobId || '')
  };
}

async function saveState(env, chatId, patch) {
  const cur = await loadState(env, chatId);
  const next = {
    ...cur,
    ...patch,
    conversations: {
      ...cur.conversations,
      ...(patch.conversations || {})
    }
  };
  await env.BOT_KV.put(`agy_state:${chatId}`, JSON.stringify(next));
  return next;
}

async function trackAgyMessage(env, chatId, messageId) {
  if (!messageId) return;
  await env.BOT_KV.put(`agy_msg:${chatId}:${messageId}`, '1', { expirationTtl: 7 * 24 * 60 * 60 });
}

export async function isAgyTrackedMessage(env, chatId, messageId) {
  if (!messageId) return false;
  const hit = await env.BOT_KV.get(`agy_msg:${chatId}:${messageId}`);
  return hit === '1';
}

export function markdownToTelegramHtml(md) {
  const text = String(md || '').replace(/\r\n/g, '\n');
  const codeBlocks = [];
  let out = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre>${escapeHtml(code.replace(/\n$/, ''))}</pre>`);
    return `\u0000CB${idx}\u0000`;
  });

  const inlineCodes = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000IC${idx}\u0000`;
  });

  out = escapeHtml(out);
  out = out.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  out = out.replace(/__([^_\n]+)__/g, '<b>$1</b>');

  out = out.replace(/\u0000IC(\d+)\u0000/g, (_, i) => inlineCodes[Number(i)] || '');
  out = out.replace(/\u0000CB(\d+)\u0000/g, (_, i) => codeBlocks[Number(i)] || '');
  return out;
}

export function splitTelegramChunks(text, maxLen = 3600) {
  const src = String(text || '').trim();
  if (!src) return ['(Không có nội dung phản hồi)'];
  if (src.length <= maxLen) return [src];

  const chunks = [];
  let rest = src;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n\n', maxLen);
    if (cut < maxLen * 0.45) cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.45) cut = rest.lastIndexOf(' ', maxLen);
    if (cut < maxLen * 0.3) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function buildPanelKeyboard(state, activeJobId) {
  const otherAcc = state.account === 'acc1' ? 'acc2' : 'acc1';
  const rows = [
    [{ text: '🌐 Mở Web Antigravity (PWA)', url: WEB_RC_URL }],
    [
      { text: `👤 Đổi sang ${accountLabel(otherAcc)}`, callback_data: `agy:acc:${otherAcc}` },
      { text: '📈 Xem Quota 2 TK', callback_data: 'agy:quota' }
    ],
    [
      { text: '📁 Chọn Project', callback_data: 'agy:projects:0' },
      { text: '🆕 Phiên mới', callback_data: 'agy:new' }
    ],
    [
      { text: `⚙️ Mode: ${state.mode}`, callback_data: 'agy:cycle_mode' },
      { text: '📊 Làm mới', callback_data: 'agy:panel' }
    ]
  ];
  if (activeJobId) {
    rows.push([{ text: '⏹️ Dừng tác vụ đang chạy', callback_data: `agy:stop:${activeJobId}` }]);
  } else {
    rows.push([{ text: '🔄 Restart Remote Control (cả 2 TK)', callback_data: 'agy:restart_rc' }]);
  }
  return { inline_keyboard: rows };
}

function buildResultKeyboard(account) {
  const otherAcc = account === 'acc1' ? 'acc2' : 'acc1';
  return {
    inline_keyboard: [
      [
        { text: `👤 Đổi ${accountLabel(otherAcc)}`, callback_data: `agy:acc:${otherAcc}` },
        { text: '🆕 Phiên mới', callback_data: 'agy:new' },
        { text: '📁 Project', callback_data: 'agy:projects:0' }
      ],
      [
        { text: '📈 Quota 2 TK', callback_data: 'agy:quota' },
        { text: '🌐 Mở Web PWA', url: WEB_RC_URL }
      ]
    ]
  };
}

function formatAccLine(acc, isSelected) {
  if (!acc) return '• ⚪ Chưa cấu hình';
  const ptr = isSelected ? '👉 ' : '   ';
  const dot = acc.loggedIn && acc.rcActive ? '🟢' : acc.loggedIn ? '🟡' : '🔴';
  const email = acc.email ? `<code>${escapeHtml(acc.email)}</code>` : '<i>Chưa đăng nhập</i>';
  const rcTag = acc.rcActive ? escapeHtml(acc.rcName) : 'RC tắt';
  return `${ptr}${dot} <b>${escapeHtml(acc.label)}</b>: ${email} · <code>${rcTag}</code>`;
}

function renderPanelText(state, st) {
  const proj = state.project ? `<code>${escapeHtml(state.project)}</code>` : '<code>workspace (gốc)</code>';
  const activeConv = state.conversations?.[state.account] || '';
  const sess = activeConv ? `<code>${escapeHtml(activeConv.slice(0, 8))}…</code>` : '<i>Phiên mới</i>';
  const modeLabel = MODE_LABELS[state.mode] || state.mode;

  if (!st || !st.ok) {
    return [
      '🤖 <b>Antigravity VPS Control (@control_prj_bot)</b>',
      '',
      `⚠️ <b>Không kết nối được agy-bridge:</b> <code>${escapeHtml(st?.error || 'Offline')}</code>`,
      `• 👤 Tài khoản chọn: <b>${accountLabel(state.account)}</b>`,
      `• 📁 Project: ${proj} · ⚙️ <code>${escapeHtml(modeLabel)}</code>`,
      `• 🔗 Phiên: ${sess}`
    ].join('\n');
  }

  const hostLine = st.host
    ? `RAM trống <code>${st.host.freeMemGb}/${st.host.totalMemGb} GB</code> · Load <code>${st.host.load1m}</code>`
    : '';

  const lines = [
    `🤖 <b>Antigravity VPS Control</b> <code>v${escapeHtml(st.agyVersion || '?')}</code>`,
    '',
    formatAccLine(st.accounts?.acc1, state.account === 'acc1'),
    formatAccLine(st.accounts?.acc2, state.account === 'acc2'),
    hostLine ? `• 💻 VPS: ${hostLine}` : '',
    '',
    `• 📁 Project: ${proj}`,
    `• ⚙️ Mode: <code>${escapeHtml(modeLabel)}</code>`,
    `• 🔗 Phiên (${accountLabel(state.account)}): ${sess}`
  ];

  if (st.activeJob) {
    lines.push(
      `• 🏃 Đang chạy (${accountLabel(st.activeJob.account)}): <code>${escapeHtml(st.activeJob.currentTool || '...')}</code> (${st.activeJob.elapsedSec}s)`
    );
  }

  lines.push(
    '',
    '💡 <b>Dùng nhanh:</b>',
    '• <code>/agy &lt;yêu cầu&gt;</code> hoặc <b>Reply</b> thẳng tin nhắn kết quả để chat tiếp',
    '• <code>/agy acc 1</code> | <code>/agy acc 2</code> | <code>/agy quota</code> | <code>/agy cd &lt;tên&gt;</code>'
  );

  return lines.filter((x) => x !== null && x !== undefined).join('\n');
}

async function sendPanel(env, chatId, editMessageId = null) {
  const state = await loadState(env, chatId);
  let st = null;
  try {
    const res = await bridgeFetch(env, '/status', { method: 'GET' }, 12000);
    st = res.ok ? res.data : { ok: false, error: res.data?.error || `HTTP ${res.status}` };
  } catch (err) {
    st = { ok: false, error: err?.message || String(err) };
  }

  const activeId = st?.activeJob?.jobId || '';
  const text = renderPanelText(state, st);
  const reply_markup = buildPanelKeyboard(state, activeId);
  if (editMessageId) {
    return editMessageText(env, chatId, editMessageId, text, {
      parse_mode: 'HTML',
      reply_markup,
      link_preview_options: { is_disabled: true }
    }).catch(() => {});
  }
  return sendMessage(env, chatId, text, {
    parse_mode: 'HTML',
    reply_markup,
    link_preview_options: { is_disabled: true }
  });
}

async function sendQuotaReport(env, chatId, editMessageId = null) {
  const state = await loadState(env, chatId);
  let data = null;
  try {
    const res = await bridgeFetch(env, '/usage', { method: 'GET' }, 20000);
    data = res.ok ? res.data : null;
  } catch {}

  const otherAcc = state.account === 'acc1' ? 'acc2' : 'acc1';
  const kb = {
    inline_keyboard: [
      [
        { text: `👤 Chuyển sang ${accountLabel(otherAcc)}`, callback_data: `agy:acc:${otherAcc}` },
        { text: '🔄 Tải lại Quota', callback_data: 'agy:quota' }
      ],
      [{ text: '🔙 Quay lại bảng điều khiển', callback_data: 'agy:panel' }]
    ]
  };

  if (!data) {
    const msg = '⚠️ Không lấy được thông tin Quota từ agy-bridge.';
    return editMessageId
      ? editMessageText(env, chatId, editMessageId, msg, { reply_markup: kb }).catch(() => {})
      : sendMessage(env, chatId, msg, { reply_markup: kb });
  }

  const text = [
    `📈 <b>Quota 2 tài khoản Antigravity</b> (đang chọn: <b>${accountLabel(state.account)}</b>)`,
    '',
    '<b>1️⃣ TK 1 (aiths-vps-acc1):</b>',
    `<pre>${escapeHtml((data.acc1?.text || 'Không có dữ liệu').slice(0, 1400))}</pre>`,
    '',
    '<b>2️⃣ TK 2 (aiths-vps-acc2):</b>',
    `<pre>${escapeHtml((data.acc2?.text || 'Không có dữ liệu').slice(0, 1400))}</pre>`
  ].join('\n');

  if (editMessageId) {
    return editMessageText(env, chatId, editMessageId, text, { parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
  }
  return sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup: kb });
}

async function sendProjectPicker(env, chatId, messageId, page = 0) {
  const state = await loadState(env, chatId);
  let projects = [];
  try {
    const res = await bridgeFetch(env, '/status', { method: 'GET' }, 10000);
    if (res.ok && Array.isArray(res.data?.projects)) projects = res.data.projects;
  } catch {}

  const pageSize = 12;
  const totalPages = Math.max(1, Math.ceil(projects.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, Number(page) || 0));
  const slice = projects.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const rows = [];
  rows.push([
    {
      text: `${state.project === '' ? '✅ ' : '🏠 '}workspace (toàn bộ)`,
      callback_data: 'agy:setproj:__root__'
    }
  ]);

  for (let i = 0; i < slice.length; i += 2) {
    const row = slice.slice(i, i + 2).map((name) => ({
      text: `${state.project === name ? '✅ ' : '📁 '}${name}`,
      callback_data: `agy:setproj:${name.slice(0, 48)}`
    }));
    rows.push(row);
  }

  if (totalPages > 1) {
    const nav = [];
    if (safePage > 0) nav.push({ text: '⬅️ Trang trước', callback_data: `agy:projects:${safePage - 1}` });
    nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: 'agy:noop' });
    if (safePage < totalPages - 1) nav.push({ text: 'Trang sau ➡️', callback_data: `agy:projects:${safePage + 1}` });
    rows.push(nav);
  }
  rows.push([{ text: '🔙 Quay lại bảng điều khiển', callback_data: 'agy:panel' }]);

  const text = [
    '📁 <b>Chọn Project làm việc cho /agy</b>',
    `Hiện tại: <code>${escapeHtml(state.project || 'workspace (gốc)')}</code>`,
    '<i>(Đổi project sẽ tự mở phiên hội thoại mới)</i>'
  ].join('\n');

  if (messageId) {
    return editMessageText(env, chatId, messageId, text, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    }).catch(() => {});
  }
  return sendMessage(env, chatId, text, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows }
  });
}

function renderProgressText(job, isContinuation) {
  const proj = job.project || 'workspace';
  const sessionTag = isContinuation ? '🔗 Tiếp nối phiên' : '🆕 Phiên mới';
  const lines = [
    `🤖 <b>Antigravity (${accountLabel(job.account)}) đang xử lý...</b>`,
    `• 📁 <code>${escapeHtml(proj)}</code> · ⚙️ <code>${escapeHtml(job.mode)}</code> · ${sessionTag}`,
    `• ⏱️ <b>${job.elapsedSec}s</b> · 🔧 ${job.toolCount} bước · <i>${escapeHtml(job.currentTool || 'Đang chạy...')}</i>`
  ];
  if (Array.isArray(job.recentTools) && job.recentTools.length > 0) {
    const tail = job.recentTools.slice(-3).map((t) => `  ◦ <code>${escapeHtml(t)}</code>`);
    lines.push('', ...tail);
  }
  return lines.join('\n');
}

async function sendFormattedReply(env, chatId, statusMsgId, headerHtml, bodyMarkdown, account) {
  const chunks = splitTelegramChunks(bodyMarkdown, 3400);
  const kb = buildResultKeyboard(account);
  const sentIds = [];

  for (let i = 0; i < chunks.length; i += 1) {
    const isFirst = i === 0;
    const isLast = i === chunks.length - 1;
    const partLabel = chunks.length > 1 ? `\n<i>(Phần ${i + 1}/${chunks.length})</i>` : '';
    const htmlBody = markdownToTelegramHtml(chunks[i]);
    const fullHtml = isFirst ? `${headerHtml}\n\n${htmlBody}${partLabel}` : `${htmlBody}${partLabel}`;
    const opts = {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(isLast ? { reply_markup: kb } : {})
    };

    if (isFirst && statusMsgId) {
      try {
        await editMessageText(env, chatId, statusMsgId, fullHtml, opts);
        sentIds.push(statusMsgId);
      } catch {
        const plain = `${headerHtml.replace(/<[^>]+>/g, '')}\n\n${chunks[i]}`;
        await editMessageText(env, chatId, statusMsgId, plain.slice(0, 4000), isLast ? { reply_markup: kb } : {}).catch(() => {});
        sentIds.push(statusMsgId);
      }
    } else {
      try {
        const m = await sendMessage(env, chatId, fullHtml, opts);
        if (m?.message_id) sentIds.push(m.message_id);
      } catch {
        const m = await sendMessage(env, chatId, chunks[i].slice(0, 4000), isLast ? { reply_markup: kb } : {}).catch(() => null);
        if (m?.message_id) sentIds.push(m.message_id);
      }
    }
  }

  for (const mid of sentIds) {
    await trackAgyMessage(env, chatId, mid);
  }
}

async function runAgyPrompt(env, chatId, prompt) {
  const state = await loadState(env, chatId);
  const account = state.account;
  const activeConv = state.conversations?.[account] || '';
  const isContinuation = Boolean(activeConv);

  let startRes;
  try {
    startRes = await bridgeFetch(
      env,
      '/jobs',
      {
        method: 'POST',
        body: JSON.stringify({
          account,
          prompt,
          project: state.project,
          conversationId: activeConv,
          mode: state.mode
        })
      },
      15000
    );
  } catch (err) {
    return sendMessage(
      env,
      chatId,
      `❌ <b>Không gọi được agy-bridge trên VPS:</b> <code>${escapeHtml(err?.message || err)}</code>`,
      { parse_mode: 'HTML' }
    );
  }

  if (startRes.status === 409 && startRes.data?.activeJob) {
    const aj = startRes.data.activeJob;
    return sendMessage(
      env,
      chatId,
      `⏳ <b>Đang có 1 tác vụ agy khác chạy</b> (${accountLabel(aj.account)} · ${aj.elapsedSec}s · <code>${escapeHtml(aj.currentTool || '...')}</code>).\nĐợi xong hoặc bấm nút bên dưới để dừng.`,
      {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '⏹️ Dừng tác vụ hiện tại', callback_data: `agy:stop:${aj.jobId}` }]] }
      }
    );
  }

  if (!startRes.ok || !startRes.data?.job) {
    return sendMessage(
      env,
      chatId,
      `❌ <b>Không khởi chạy được agy:</b> <code>${escapeHtml(startRes.data?.error || `HTTP ${startRes.status}`)}</code>`,
      { parse_mode: 'HTML' }
    );
  }

  const jobId = startRes.data.job.jobId;
  await saveState(env, chatId, { activeJobId: jobId });

  const stopKb = { inline_keyboard: [[{ text: '⏹️ Dừng tác vụ', callback_data: `agy:stop:${jobId}` }]] };
  const statusMsg = await sendMessage(env, chatId, renderProgressText(startRes.data.job, isContinuation), {
    parse_mode: 'HTML',
    reply_markup: stopKb
  });
  const statusMsgId = statusMsg?.message_id;

  let lastSig = '';
  const maxWaitMs = 16 * 60 * 1000;
  const started = Date.now();

  while (Date.now() - started < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 2500));
    let poll;
    try {
      poll = await bridgeFetch(env, `/jobs/${jobId}`, { method: 'GET' }, 10000);
    } catch {
      continue;
    }
    if (!poll.ok || !poll.data?.job) {
      await saveState(env, chatId, { activeJobId: '' });
      return editMessageText(env, chatId, statusMsgId, '⚠️ Mất kết nối theo dõi tác vụ agy.', { parse_mode: 'HTML' }).catch(() => {});
    }

    const job = poll.data.job;
    if (job.status === 'running') {
      const sig = `${job.currentTool}|${job.toolCount}|${Math.floor(job.elapsedSec / 5)}`;
      if (sig !== lastSig && statusMsgId) {
        lastSig = sig;
        await editMessageText(env, chatId, statusMsgId, renderProgressText(job, isContinuation), {
          parse_mode: 'HTML',
          reply_markup: stopKb
        }).catch(() => {});
      }
      continue;
    }

    const nextPatch = { activeJobId: '' };
    if (job.conversationId) {
      nextPatch.conversations = { [account]: job.conversationId };
    }
    await saveState(env, chatId, nextPatch);

    if (job.status === 'cancelled') {
      return editMessageText(
        env,
        chatId,
        statusMsgId,
        `⏹️ <b>Đã dừng tác vụ agy (${accountLabel(account)})</b> sau ${job.elapsedSec}s.`,
        { parse_mode: 'HTML', reply_markup: buildResultKeyboard(account) }
      ).catch(() => {});
    }

    if (job.status === 'error') {
      const errText = job.error || 'Lỗi không xác định';
      const other = account === 'acc1' ? 'TK 2' : 'TK 1';
      const hint = /quota|rate|limit|exhaust/i.test(errText)
        ? `\n\n💡 <i>Hết quota ${accountLabel(account)}? Bấm nút bên dưới để đổi sang <b>${other}</b> ngay!</i>`
        : '';
      return editMessageText(
        env,
        chatId,
        statusMsgId,
        `❌ <b>Antigravity (${accountLabel(account)}) báo lỗi</b> (${job.elapsedSec}s):\n<pre>${escapeHtml(errText.slice(0, 1200))}</pre>${hint}`,
        { parse_mode: 'HTML', reply_markup: buildResultKeyboard(account) }
      ).catch(() => {});
    }

    const dur = typeof job.durationSeconds === 'number' ? `${job.durationSeconds.toFixed(1)}s` : `${job.elapsedSec}s`;
    const proj = job.project || 'workspace';
    const tok = job.usage?.total_tokens ? ` · ${Math.round(job.usage.total_tokens / 1000)}k tok` : '';
    const header = `✅ <b>Antigravity (${accountLabel(account)})</b> · 📁 <code>${escapeHtml(proj)}</code> · ⏱️ ${dur} · 🔧 ${job.toolCount}${tok}`;
    return sendFormattedReply(env, chatId, statusMsgId, header, job.finalText || '(Đã hoàn tất không có nội dung text)', account);
  }

  await saveState(env, chatId, { activeJobId: '' });
  return editMessageText(env, chatId, statusMsgId, '⏳ Tác vụ vượt quá thời gian chờ theo dõi (16 phút). Kiểm tra lại bằng /agy status.', {
    parse_mode: 'HTML'
  }).catch(() => {});
}

export async function handleAgyCommand(env, chatId, arg) {
  if (!isAgyAdmin(env, chatId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được điều khiển Antigravity trên VPS.');
  }

  const trimmed = String(arg || '').trim();
  if (!trimmed) return sendPanel(env, chatId);

  const firstSpace = trimmed.indexOf(' ');
  const sub = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  if (sub === 'status' || sub === 'panel') {
    return sendPanel(env, chatId);
  }

  if (sub === 'quota' || sub === 'usage') {
    return sendQuotaReport(env, chatId);
  }

  if (sub === 'acc' || sub === 'account' || sub === 'tk' || sub === 'switch') {
    const cur = await loadState(env, chatId);
    let target;
    if (sub === 'switch' || !rest) {
      target = cur.account === 'acc1' ? 'acc2' : 'acc1';
    } else if (rest === '1' || rest.toLowerCase() === 'acc1') {
      target = 'acc1';
    } else if (rest === '2' || rest.toLowerCase() === 'acc2') {
      target = 'acc2';
    } else {
      return sendMessage(env, chatId, '👤 Dùng <code>/agy acc 1</code> hoặc <code>/agy acc 2</code> (hoặc <code>/agy switch</code>).', {
        parse_mode: 'HTML'
      });
    }
    await saveState(env, chatId, { account: target });
    return sendPanel(env, chatId);
  }

  if (sub === 'new' || sub === 'reset' || sub === 'clear') {
    const cur = await loadState(env, chatId);
    await saveState(env, chatId, { conversations: { [cur.account]: '' } });
    return sendMessage(
      env,
      chatId,
      `🆕 <b>Đã tạo phiên mới cho ${accountLabel(cur.account)}</b> (Project: <code>${escapeHtml(cur.project || 'workspace')}</code>).`,
      { parse_mode: 'HTML' }
    );
  }

  if (sub === 'projects' || sub === 'ls') {
    return sendProjectPicker(env, chatId, null, 0);
  }

  if (sub === 'cd' || sub === 'project') {
    if (!rest) return sendProjectPicker(env, chatId, null, 0);
    const target = rest.toLowerCase() === 'root' || rest === '/' || rest === '.' ? '' : rest;
    if (target) {
      try {
        const res = await bridgeFetch(env, '/status', { method: 'GET' }, 10000);
        const list = res.data?.projects || [];
        const matched = list.find((p) => p === target)
          || list.find((p) => p.toLowerCase() === target.toLowerCase())
          || list.find((p) => p.toLowerCase().includes(target.toLowerCase()));
        if (!matched) {
          return sendMessage(env, chatId, `⚠️ Không tìm thấy project <code>${escapeHtml(target)}</code>. Dùng <code>/agy projects</code> để chọn.`, {
            parse_mode: 'HTML'
          });
        }
        await saveState(env, chatId, { project: matched, conversations: { acc1: '', acc2: '' } });
        return sendMessage(env, chatId, `📁 Đã chuyển sang project <code>${escapeHtml(matched)}</code> (mở phiên mới).`, {
          parse_mode: 'HTML'
        });
      } catch (err) {
        return sendMessage(env, chatId, `❌ Lỗi kiểm tra project: <code>${escapeHtml(err?.message || err)}</code>`, {
          parse_mode: 'HTML'
        });
      }
    }
    await saveState(env, chatId, { project: '', conversations: { acc1: '', acc2: '' } });
    return sendMessage(env, chatId, '🏠 Đã chuyển về thư mục gốc <code>/home/ubuntu/workspace</code> (mở phiên mới).', {
      parse_mode: 'HTML'
    });
  }

  if (sub === 'mode') {
    if (!MODES.includes(rest.toLowerCase())) {
      return sendMessage(env, chatId, '⚙️ Chọn mode hợp lệ: <code>/agy mode auto</code> | <code>plan</code> | <code>sandbox</code>', {
        parse_mode: 'HTML'
      });
    }
    const mode = rest.toLowerCase();
    await saveState(env, chatId, { mode });
    return sendMessage(env, chatId, `⚙️ Đã đổi mode sang <code>${escapeHtml(MODE_LABELS[mode])}</code>.`, {
      parse_mode: 'HTML'
    });
  }

  if (sub === 'stop' || sub === 'cancel') {
    const state = await loadState(env, chatId);
    let targetId = state.activeJobId;
    if (!targetId) {
      const st = await bridgeFetch(env, '/status', { method: 'GET' }, 8000).catch(() => null);
      targetId = st?.data?.activeJob?.jobId || '';
    }
    if (!targetId) {
      return sendMessage(env, chatId, 'ℹ️ Hiện không có tác vụ agy nào đang chạy.');
    }
    await bridgeFetch(env, `/jobs/${targetId}/cancel`, { method: 'POST' }, 8000).catch(() => {});
    await saveState(env, chatId, { activeJobId: '' });
    return sendMessage(env, chatId, '⏹️ Đã gửi lệnh dừng tác vụ agy đang chạy.');
  }

  return runAgyPrompt(env, chatId, trimmed);
}

export async function handleAgyCallback(env, cb) {
  const data = String(cb.data || '');
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  if (!chatId || !data.startsWith('agy:')) return false;

  if (!isAgyAdmin(env, chatId)) {
    await answerCallbackQuery(env, cb.id, '⛔ Chỉ quản trị viên được phép dùng.', { show_alert: true });
    return true;
  }

  if (data === 'agy:noop') {
    await answerCallbackQuery(env, cb.id);
    return true;
  }

  if (data === 'agy:panel') {
    await answerCallbackQuery(env, cb.id, 'Đang làm mới...');
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data === 'agy:quota') {
    await answerCallbackQuery(env, cb.id, '📈 Đang tải Quota 2 tài khoản...');
    await sendQuotaReport(env, chatId, messageId);
    return true;
  }

  if (data.startsWith('agy:acc:')) {
    const target = data.slice('agy:acc:'.length);
    if (ACCOUNTS.includes(target)) {
      await saveState(env, chatId, { account: target });
      await answerCallbackQuery(env, cb.id, `👤 Đã chuyển sang ${accountLabel(target)}!`);
      await sendPanel(env, chatId, messageId);
    } else {
      await answerCallbackQuery(env, cb.id);
    }
    return true;
  }

  if (data === 'agy:new') {
    const cur = await loadState(env, chatId);
    await saveState(env, chatId, { conversations: { [cur.account]: '' } });
    await answerCallbackQuery(env, cb.id, `🆕 Phiên mới (${accountLabel(cur.account)})!`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data === 'agy:cycle_mode') {
    const cur = await loadState(env, chatId);
    const nextMode = MODES[(MODES.indexOf(cur.mode) + 1) % MODES.length];
    await saveState(env, chatId, { mode: nextMode });
    await answerCallbackQuery(env, cb.id, `⚙️ Mode: ${nextMode}`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data.startsWith('agy:projects:')) {
    const page = Number(data.slice('agy:projects:'.length)) || 0;
    await answerCallbackQuery(env, cb.id);
    await sendProjectPicker(env, chatId, messageId, page);
    return true;
  }

  if (data.startsWith('agy:setproj:')) {
    const raw = data.slice('agy:setproj:'.length);
    const project = raw === '__root__' ? '' : raw;
    await saveState(env, chatId, { project, conversations: { acc1: '', acc2: '' } });
    await answerCallbackQuery(env, cb.id, `📁 ${project || 'workspace (gốc)'}`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data.startsWith('agy:stop:')) {
    const jobId = data.slice('agy:stop:'.length);
    await bridgeFetch(env, `/jobs/${jobId}/cancel`, { method: 'POST' }, 8000).catch(() => {});
    await saveState(env, chatId, { activeJobId: '' });
    await answerCallbackQuery(env, cb.id, '⏹️ Đã gửi lệnh dừng!', { show_alert: false });
    return true;
  }

  if (data === 'agy:restart_rc') {
    await answerCallbackQuery(env, cb.id, '🔄 Đang khởi động lại Remote Control 2 TK...');
    await bridgeFetch(env, '/service/restart-rc', { method: 'POST' }, 25000).catch(() => null);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  await answerCallbackQuery(env, cb.id);
  return true;
}

export async function handleAgyReply(env, msg) {
  const chatId = msg.chat?.id;
  const replyId = msg.reply_to_message?.message_id;
  const text = String(msg.text || '').trim();
  if (!chatId || !replyId || !text || text.startsWith('/')) return false;
  if (!isAgyAdmin(env, chatId)) return false;
  const tracked = await isAgyTrackedMessage(env, chatId, replyId);
  if (!tracked) return false;
  await runAgyPrompt(env, chatId, text);
  return true;
}
