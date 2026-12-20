import {
  escapeHtml,
  getAdminChatIds,
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  fetchWithTimeout,
  telegramApi
} from './telegram.js';
import {
  extractInteractiveQuestions,
  formatAnswersForAgent
} from './agy-questions.js';

const DEFAULT_BRIDGE_URL = 'http://172.18.0.1:18765';
const DEFAULT_MINIAPP_URL = 'https://git.aiths.cloud/agy-app';
const WEB_RC_URL = 'https://antigravity.google.com';
const MODES = ['auto', 'plan', 'sandbox'];
const ACCOUNTS = ['acc1', 'acc2'];
const EFFORTS = ['', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODE_LABELS = {
  auto: 'auto (tự chạy hết)',
  plan: 'plan (chỉ lập kế hoạch)',
  sandbox: 'sandbox (giới hạn)'
};
const EFFORT_LABELS = {
  '': 'Tự động (auto)',
  none: 'Không (none)',
  low: 'Thấp (low)',
  medium: 'Vừa (medium)',
  high: 'Cao (high)',
  xhigh: 'Rất cao (xhigh)',
  max: 'Tối đa (max)'
};
const EFFORT_SHORT = {
  '': 'Auto',
  none: 'None',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
};
const FALLBACK_MODELS = [
  { id: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
  { id: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' },
  { id: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
  { id: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)' },
  { id: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)' },
  { id: 'gemini-helium-high', name: 'Gemini Helium (High)' },
  { id: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
  { id: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
  { id: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
  { id: 'gemini-4-hydrogen-high', name: 'Gemini Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini Hydrogen (XHigh)' },
  { id: 'gemini-4-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
  { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { id: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' }
];

const NUM_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
const MAX_CACHED_JOBS_PER_CHAT = 30;
const activeWatchers = new Set();

let cachedModelList = null;
let cachedModelListAt = 0;
const MODEL_LIST_TTL_MS = 5 * 60 * 1000;

function randomShortId(len = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

function slugifyFamily(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getMiniAppUrl(env, extraQuery = '') {
  const base = String(env?.AGY_MINIAPP_URL || DEFAULT_MINIAPP_URL).replace(/\/+$/, '');
  return extraQuery ? `${base}?${extraQuery}` : base;
}

export function groupModelsByFamily(models = FALLBACK_MODELS) {
  const src = Array.isArray(models) && models.length > 0 ? models : FALLBACK_MODELS;
  const map = new Map();
  for (const item of src) {
    const id = String(item?.id || '').trim();
    const name = String(item?.name || id).trim();
    if (!id) continue;
    let label = name;
    let tier = '';
    const tierMatch = name.match(/^(.+?)\s*\((None|Low|Medium|High|XHigh|Max)\)$/i);
    if (tierMatch) {
      label = tierMatch[1].trim();
      tier = tierMatch[2].toLowerCase();
    } else if (/^Orchestrator\b/i.test(name)) {
      label = 'Orchestrator';
    }
    const key = slugifyFamily(label);
    if (!map.has(key)) {
      map.set(key, { key, label, variants: [] });
    }
    map.get(key).variants.push({ id, name, tier });
  }
  return [...map.values()];
}

export function resolveModelAndEffort(modelKey, effort, models = FALLBACK_MODELS) {
  const src = Array.isArray(models) && models.length > 0 ? models : FALLBACK_MODELS;
  const safeEffort = EFFORTS.includes(String(effort || '').toLowerCase()) ? String(effort || '').toLowerCase() : '';
  const cleanKey = String(modelKey || '').trim();
  const displayEffort = EFFORT_LABELS[safeEffort] || safeEffort;
  const shortEffort = EFFORT_SHORT[safeEffort] || safeEffort;

  if (!cleanKey) {
    return {
      model: '',
      effort: safeEffort,
      familyKey: '',
      displayModel: 'Mặc định',
      shortModel: 'Mặc định',
      displayEffort,
      shortEffort
    };
  }

  const exact = src.find((m) => m.id.toLowerCase() === cleanKey.toLowerCase());
  if (exact) {
    return {
      model: exact.id,
      effort: safeEffort,
      familyKey: exact.id,
      displayModel: exact.name,
      shortModel: exact.name.replace(/\s*\([^)]+\)$/, ''),
      displayEffort,
      shortEffort
    };
  }

  const families = groupModelsByFamily(src);
  const lower = cleanKey.toLowerCase();
  const family =
    families.find((f) => f.key === lower) ||
    families.find((f) => f.label.toLowerCase() === lower) ||
    families.find((f) => f.key.includes(lower) || f.label.toLowerCase().includes(lower));

  if (!family) {
    return {
      model: cleanKey,
      effort: safeEffort,
      familyKey: cleanKey,
      displayModel: cleanKey,
      shortModel: cleanKey.slice(0, 18),
      displayEffort,
      shortEffort
    };
  }

  const prefOrder =
    safeEffort === 'none'
      ? ['none', 'low', 'medium', 'high', 'xhigh']
      : safeEffort === 'low'
        ? ['low', 'medium', 'high', 'xhigh']
        : safeEffort === 'medium'
          ? ['medium', 'high', 'low', 'xhigh']
          : safeEffort === 'high'
            ? ['high', 'xhigh', 'medium', 'low']
            : safeEffort === 'xhigh' || safeEffort === 'max'
              ? ['xhigh', 'high', 'medium', 'low']
              : ['high', 'medium', 'low', 'xhigh'];

  let chosen = null;
  for (const tier of prefOrder) {
    chosen = family.variants.find((v) => v.tier === tier);
    if (chosen) break;
  }
  if (!chosen) chosen = family.variants[0];

  return {
    model: chosen?.id || '',
    effort: safeEffort,
    familyKey: family.key,
    displayModel: chosen ? `${family.label} (${chosen.id})` : family.label,
    shortModel: family.label,
    displayEffort,
    shortEffort
  };
}

export async function fetchModelsList(env, account = 'acc1', forceRefresh = false) {
  if (!forceRefresh && cachedModelList && Date.now() - cachedModelListAt < MODEL_LIST_TTL_MS) {
    return cachedModelList;
  }
  try {
    const qs = `?account=${encodeURIComponent(account)}${forceRefresh ? '&refresh=1' : ''}`;
    const res = await bridgeFetch(env, `/models${qs}`, { method: 'GET' }, 16000);
    if (res.ok && Array.isArray(res.data?.models) && res.data.models.length > 0) {
      cachedModelList = res.data.models;
      cachedModelListAt = Date.now();
      return cachedModelList;
    }
  } catch {}
  return cachedModelList || FALLBACK_MODELS;
}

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

export function normalizeAccountId(val, fallback = 'acc1') {
  const s = String(val || '').trim().toLowerCase();
  if (s === '2' || s === 'acc2' || s === 'tk2' || s === 'agy2') return 'acc2';
  if (s === '1' || s === 'acc1' || s === 'tk1' || s === 'agy1') return 'acc1';
  return fallback;
}

export async function bridgeFetch(env, path, opts = {}, timeoutMs = 15000) {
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

function normalizeAccSlot(slot, fallback) {
  const safeMode = MODES.includes(slot?.mode) ? slot.mode : (MODES.includes(fallback?.mode) ? fallback.mode : 'auto');
  const rawEffort = slot?.effort !== undefined ? slot.effort : fallback?.effort;
  const safeEffort = EFFORTS.includes(String(rawEffort || '').toLowerCase()) ? String(rawEffort || '').toLowerCase() : '';
  return {
    project: String(slot?.project !== undefined ? slot.project : (fallback?.project || '')),
    conversationId: String(slot?.conversationId !== undefined ? slot.conversationId : (fallback?.conversationId || '')),
    mode: safeMode,
    model: String(slot?.model !== undefined ? slot.model : (fallback?.model || '')),
    effort: safeEffort,
    activeJobId: String(slot?.activeJobId || '')
  };
}

export async function loadState(env, chatId) {
  const raw = await env.BOT_KV.get(`agy_state:${chatId}`, { type: 'json' });
  const account = ACCOUNTS.includes(raw?.account) ? raw.account : 'acc1';
  const legacyBase = {
    project: String(raw?.project || ''),
    mode: MODES.includes(raw?.mode) ? raw.mode : 'auto',
    model: String(raw?.model || ''),
    effort: EFFORTS.includes(String(raw?.effort || '').toLowerCase()) ? String(raw.effort).toLowerCase() : ''
  };
  const acc1 = normalizeAccSlot(raw?.perAccount?.acc1, {
    ...legacyBase,
    conversationId: String(raw?.conversations?.acc1 || (account === 'acc1' ? raw?.conversationId || '' : ''))
  });
  const acc2 = normalizeAccSlot(raw?.perAccount?.acc2, {
    ...legacyBase,
    conversationId: String(raw?.conversations?.acc2 || (account === 'acc2' ? raw?.conversationId || '' : ''))
  });
  if (!acc1.activeJobId && account === 'acc1' && raw?.activeJobId) acc1.activeJobId = String(raw.activeJobId);
  if (!acc2.activeJobId && account === 'acc2' && raw?.activeJobId) acc2.activeJobId = String(raw.activeJobId);

  const cur = account === 'acc2' ? acc2 : acc1;
  return {
    account,
    perAccount: { acc1, acc2 },
    // Convenience mirrors of currently selected account
    project: cur.project,
    mode: cur.mode,
    model: cur.model,
    effort: cur.effort,
    activeJobId: cur.activeJobId,
    conversations: { acc1: acc1.conversationId, acc2: acc2.conversationId }
  };
}

export async function saveState(env, chatId, patch = {}) {
  const cur = await loadState(env, chatId);
  const nextAccount = ACCOUNTS.includes(patch.account) ? patch.account : cur.account;
  const targetForFlat = patch.targetAccount && ACCOUNTS.includes(patch.targetAccount)
    ? patch.targetAccount
    : nextAccount;

  const nextPer = {
    acc1: { ...cur.perAccount.acc1, ...(patch.perAccount?.acc1 || {}) },
    acc2: { ...cur.perAccount.acc2, ...(patch.perAccount?.acc2 || {}) }
  };

  if (patch.conversations) {
    if (patch.conversations.acc1 !== undefined) nextPer.acc1.conversationId = String(patch.conversations.acc1 || '');
    if (patch.conversations.acc2 !== undefined) nextPer.acc2.conversationId = String(patch.conversations.acc2 || '');
  }

  for (const key of ['project', 'mode', 'model', 'effort', 'activeJobId']) {
    if (patch[key] !== undefined) {
      nextPer[targetForFlat][key] = patch[key];
    }
  }

  const stored = {
    account: nextAccount,
    perAccount: {
      acc1: normalizeAccSlot(nextPer.acc1, cur.perAccount.acc1),
      acc2: normalizeAccSlot(nextPer.acc2, cur.perAccount.acc2)
    }
  };
  await env.BOT_KV.put(`agy_state:${chatId}`, JSON.stringify(stored));
  return loadState(env, chatId);
}

export async function cacheJobSnapshot(env, chatId, job) {
  if (!job?.jobId || !env?.BOT_KV) return;
  const normalized = {
    ...job,
    pendingQuestions: extractInteractiveQuestions(job.finalText, job.pendingQuestions),
    cachedAt: Date.now()
  };
  await env.BOT_KV.put(`agy_job:${job.jobId}`, JSON.stringify(normalized), { expirationTtl: 7 * 24 * 60 * 60 });

  if (!chatId) return;
  const listKey = `agy_jobs:${chatId}`;
  const prev = (await env.BOT_KV.get(listKey, { type: 'json' })) || [];
  const compact = {
    jobId: normalized.jobId,
    status: normalized.status,
    account: normalized.account,
    project: normalized.project || '',
    mode: normalized.mode || 'auto',
    model: normalized.model || '',
    effort: normalized.effort || '',
    prompt: String(normalized.prompt || '').slice(0, 220),
    conversationId: normalized.conversationId || '',
    startedAt: normalized.startedAt || Date.now(),
    finishedAt: normalized.finishedAt || null,
    updatedAt: normalized.updatedAt || Date.now(),
    elapsedSec: normalized.elapsedSec || 0,
    currentTool: normalized.currentTool || '',
    toolCount: normalized.toolCount || 0,
    recentTools: (normalized.recentTools || []).slice(-6),
    steps: (normalized.steps || []).slice(-16),
    pendingQuestions: normalized.pendingQuestions || [],
    partialText: String(normalized.partialText || '').slice(-1200),
    finalText: String(normalized.finalText || '').slice(0, 1200),
    error: String(normalized.error || '').slice(0, 400),
    durationSeconds: normalized.durationSeconds ?? normalized.elapsedSec ?? 0
  };
  const next = [compact, ...prev.filter((j) => j && j.jobId !== compact.jobId)].slice(0, MAX_CACHED_JOBS_PER_CHAT);
  await env.BOT_KV.put(listKey, JSON.stringify(next), { expirationTtl: 7 * 24 * 60 * 60 });
}

export async function loadCachedJobs(env, chatId) {
  if (!env?.BOT_KV || !chatId) return [];
  const list = await env.BOT_KV.get(`agy_jobs:${chatId}`, { type: 'json' });
  return Array.isArray(list) ? list : [];
}

export async function getCachedJob(env, jobId) {
  if (!env?.BOT_KV || !jobId) return null;
  return env.BOT_KV.get(`agy_job:${jobId}`, { type: 'json' });
}

async function trackAgyMessage(env, chatId, messageId, meta = {}) {
  if (!messageId) return;
  const payload = JSON.stringify({
    v: 2,
    account: ACCOUNTS.includes(meta.account) ? meta.account : 'acc1',
    project: String(meta.project || ''),
    conversationId: String(meta.conversationId || ''),
    jobId: String(meta.jobId || '')
  });
  await env.BOT_KV.put(`agy_msg:${chatId}:${messageId}`, payload, { expirationTtl: 7 * 24 * 60 * 60 });
}

export async function getAgyTrackedMeta(env, chatId, messageId) {
  if (!messageId) return null;
  const raw = await env.BOT_KV.get(`agy_msg:${chatId}:${messageId}`);
  if (!raw) return null;
  if (raw === '1') return { v: 1, account: '' };
  try {
    return JSON.parse(raw);
  } catch {
    return { v: 1, account: '' };
  }
}

export async function isAgyTrackedMessage(env, chatId, messageId) {
  return Boolean(await getAgyTrackedMeta(env, chatId, messageId));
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

function buildPanelKeyboard(env, state, activeJobs, resolvedMeta) {
  const otherAcc = state.account === 'acc1' ? 'acc2' : 'acc1';
  const modelBtn = resolvedMeta?.shortModel || 'Mặc định';
  const thinkBtn = resolvedMeta?.shortEffort || 'Auto';
  const rows = [
    [
      { text: '📱 Mở Mini App (Live 2 TK)', web_app: { url: getMiniAppUrl(env) } }
    ],
    [
      { text: `👤 Đổi mặc định → ${accountLabel(otherAcc)}`, callback_data: `agy:acc:${otherAcc}` },
      { text: '📈 Quota 2 TK', callback_data: 'agy:quota' }
    ],
    [
      { text: `🧠 Model: ${modelBtn}`, callback_data: 'agy:models' },
      { text: `💭 Think: ${thinkBtn}`, callback_data: 'agy:think' }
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

  const stopRow = [];
  if (activeJobs?.acc1?.jobId) {
    stopRow.push({ text: '⏹️ Dừng TK 1', callback_data: `agy:stop:${activeJobs.acc1.jobId}` });
  }
  if (activeJobs?.acc2?.jobId) {
    stopRow.push({ text: '⏹️ Dừng TK 2', callback_data: `agy:stop:${activeJobs.acc2.jobId}` });
  }
  if (stopRow.length > 0) {
    rows.push(stopRow);
  } else {
    rows.push([
      { text: '🌐 Web PWA', url: WEB_RC_URL },
      { text: '🔄 Restart RC', callback_data: 'agy:restart_rc' }
    ]);
  }
  return { inline_keyboard: rows };
}

function buildResultKeyboard(env, account, jobId = '') {
  const otherAcc = account === 'acc1' ? 'acc2' : 'acc1';
  return {
    inline_keyboard: [
      [
        { text: '📱 Xem trong Mini App', web_app: { url: getMiniAppUrl(env, jobId ? `job=${encodeURIComponent(jobId)}` : '') } }
      ],
      [
        { text: `👤 Đổi ${accountLabel(otherAcc)}`, callback_data: `agy:acc:${otherAcc}` },
        { text: '🆕 Phiên mới', callback_data: `agy:new:${account}` },
        { text: '📁 Project', callback_data: 'agy:projects:0' }
      ],
      [
        { text: '🧠 Model', callback_data: 'agy:models' },
        { text: '💭 Thinking', callback_data: 'agy:think' },
        { text: '📈 Quota', callback_data: 'agy:quota' }
      ]
    ]
  };
}

function formatAccLine(acc, isSelected, accState, runningJob) {
  if (!acc) return '• ⚪ Chưa cấu hình';
  const ptr = isSelected ? '👉 ' : '   ';
  const dot = runningJob ? '🟠' : (acc.loggedIn && acc.rcActive ? '🟢' : acc.loggedIn ? '🟡' : '🔴');
  const email = acc.email ? `<code>${escapeHtml(acc.email)}</code>` : '<i>Chưa đăng nhập</i>';
  const proj = accState?.project ? `📁 <code>${escapeHtml(accState.project)}</code>` : '🏠 <code>workspace</code>';
  const statusStr = runningJob
    ? `🏃 <b>${runningJob.elapsedSec}s</b> · <code>${escapeHtml((runningJob.currentTool || '...').slice(0, 34))}</code>`
    : 'Rảnh';
  return `${ptr}${dot} <b>${escapeHtml(acc.label)}</b> (${email})\n      ${proj} · ${statusStr}`;
}

function renderPanelText(state, st, resolvedMeta) {
  const curSlot = state.perAccount[state.account];
  const proj = curSlot.project ? `<code>${escapeHtml(curSlot.project)}</code>` : '<code>workspace (gốc)</code>';
  const sess = curSlot.conversationId ? `<code>${escapeHtml(curSlot.conversationId.slice(0, 8))}…</code>` : '<i>Phiên mới</i>';
  const modeLabel = MODE_LABELS[curSlot.mode] || curSlot.mode;
  const modelLine = resolvedMeta?.model
    ? `<code>${escapeHtml(resolvedMeta.shortModel)}</code> (<code>${escapeHtml(resolvedMeta.model)}</code>)`
    : '<code>Mặc định (agy)</code>';
  const thinkLine = `<code>${escapeHtml(resolvedMeta?.displayEffort || EFFORT_LABELS[''])}</code>`;

  if (!st || !st.ok) {
    return [
      '🤖 <b>Antigravity VPS Control (@control_prj_bot)</b>',
      '',
      `⚠️ <b>Không kết nối được agy-bridge:</b> <code>${escapeHtml(st?.error || 'Offline')}</code>`,
      `• 👤 TK mặc định: <b>${accountLabel(state.account)}</b>`,
      `• 🧠 Model: ${modelLine}`,
      `• 💭 Thinking: ${thinkLine}`,
      `• 📁 Project: ${proj} · ⚙️ <code>${escapeHtml(modeLabel)}</code>`,
      `• 🔗 Phiên: ${sess}`
    ].join('\n');
  }

  const activeJobs = st.activeJobs || {
    acc1: st.activeJob?.account === 'acc1' ? st.activeJob : null,
    acc2: st.activeJob?.account === 'acc2' ? st.activeJob : null
  };
  const hostLine = st.host
    ? `RAM trống <code>${st.host.freeMemGb}/${st.host.totalMemGb} GB</code> · Load <code>${st.host.load1m}</code>`
    : '';

  const lines = [
    `🤖 <b>Antigravity VPS Control</b> <code>v${escapeHtml(st.agyVersion || '?')}</code> · <b>Song song 2 TK</b>`,
    '',
    formatAccLine(st.accounts?.acc1, state.account === 'acc1', state.perAccount.acc1, activeJobs.acc1),
    formatAccLine(st.accounts?.acc2, state.account === 'acc2', state.perAccount.acc2, activeJobs.acc2),
    hostLine ? `• 💻 VPS: ${hostLine}` : '',
    '',
    `<b>Cấu hình ${accountLabel(state.account)} (đang chọn):</b>`,
    `• 🧠 Model: ${modelLine}`,
    `• 💭 Thinking: ${thinkLine}`,
    `• 📁 Project: ${proj} · ⚙️ <code>${escapeHtml(modeLabel)}</code>`,
    `• 🔗 Phiên: ${sess}`,
    '',
    '⚡ <b>Chạy song song không cần đổi TK:</b>',
    '• <code>/agy1 &lt;task&gt;</code> → giao thẳng <b>TK 1</b>',
    '• <code>/agy2 &lt;task&gt;</code> → giao thẳng <b>TK 2</b> (chạy cùng lúc!)',
    '• <b>Reply</b> tin nhắn của TK nào → tự nối tiếp đúng TK đó',
    '• Bấm <b>📱 Mở Mini App</b> để xem tiến độ live, log bước & chọn option mượt nhất'
  ];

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

  const models = cachedModelList || FALLBACK_MODELS;
  const resolvedMeta = resolveModelAndEffort(state.model, state.effort, models);
  const activeJobs = st?.activeJobs || {
    acc1: st?.activeJob?.account === 'acc1' ? st.activeJob : null,
    acc2: st?.activeJob?.account === 'acc2' ? st.activeJob : null
  };
  const text = renderPanelText(state, st, resolvedMeta);
  const reply_markup = buildPanelKeyboard(env, state, activeJobs, resolvedMeta);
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

async function sendModelPicker(env, chatId, editMessageId = null, forceRefresh = false) {
  const state = await loadState(env, chatId);
  const models = await fetchModelsList(env, state.account, forceRefresh);
  const families = groupModelsByFamily(models);
  const resolved = resolveModelAndEffort(state.model, state.effort, models);

  const rows = [
    [
      {
        text: `${!state.model ? '✅ ' : '⚡ '}Mặc định (theo agy)`,
        callback_data: 'agy:setmodel:__default__'
      }
    ]
  ];

  for (let i = 0; i < families.length; i += 2) {
    const row = families.slice(i, i + 2).map((fam) => ({
      text: `${resolved.familyKey === fam.key ? '✅ ' : '🧠 '}${fam.label}`,
      callback_data: `agy:setmodel:${fam.key.slice(0, 48)}`
    }));
    rows.push(row);
  }

  rows.push([
    { text: `💭 Thinking: ${resolved.shortEffort}`, callback_data: 'agy:think' },
    { text: '🔄 Tải lại DS Model', callback_data: 'agy:models:refresh' }
  ]);
  rows.push([{ text: '🔙 Quay lại bảng điều khiển', callback_data: 'agy:panel' }]);

  const activeDesc = resolved.model
    ? `<code>${escapeHtml(resolved.shortModel)}</code> → <code>${escapeHtml(resolved.model)}</code>`
    : '<code>Mặc định (theo agy)</code>';
  const text = [
    `🧠 <b>Chọn Model cho ${accountLabel(state.account)}</b>`,
    `• Hiện tại: ${activeDesc}`,
    `• Mức Thinking: <code>${escapeHtml(resolved.displayEffort)}</code>`,
    `• Nguồn: <code>${models.length}</code> model thực tế từ <code>agy models</code>`,
    '',
    '<i>Mỗi tài khoản lưu cấu hình model/project riêng để chạy song song.</i>'
  ].join('\n');

  if (editMessageId) {
    return editMessageText(env, chatId, editMessageId, text, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    }).catch(() => {});
  }
  return sendMessage(env, chatId, text, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows }
  });
}

async function sendThinkingPicker(env, chatId, editMessageId = null) {
  const state = await loadState(env, chatId);
  const models = cachedModelList || FALLBACK_MODELS;
  const resolved = resolveModelAndEffort(state.model, state.effort, models);

  const items = [
    { key: '', label: '✨ Tự động (auto)' },
    { key: 'none', label: '⚡ Không (none)' },
    { key: 'low', label: '🟢 Thấp (low)' },
    { key: 'medium', label: '🟡 Vừa (medium)' },
    { key: 'high', label: '🟠 Cao (high)' },
    { key: 'xhigh', label: '🔥 Rất cao (xhigh)' },
    { key: 'max', label: '💎 Tối đa (max)' }
  ];

  const rows = [
    [
      {
        text: `${state.effort === '' ? '✅ ' : ''}${items[0].label}`,
        callback_data: 'agy:setthink:__auto__'
      }
    ]
  ];
  for (let i = 1; i < items.length; i += 2) {
    const row = items.slice(i, i + 2).map((it) => ({
      text: `${state.effort === it.key ? '✅ ' : ''}${it.label}`,
      callback_data: `agy:setthink:${it.key}`
    }));
    rows.push(row);
  }
  rows.push([
    { text: `🧠 Model: ${resolved.shortModel}`, callback_data: 'agy:models' },
    { text: '🔙 Bảng điều khiển', callback_data: 'agy:panel' }
  ]);

  const activeModel = resolved.model
    ? `<code>${escapeHtml(resolved.model)}</code>`
    : '<code>Mặc định</code>';
  const text = [
    `💭 <b>Chọn mức Thinking cho ${accountLabel(state.account)}</b>`,
    `• Mức hiện tại: <code>${escapeHtml(resolved.displayEffort)}</code>`,
    `• Model thực thi tương ứng: ${activeModel}`,
    '',
    '<i>Lệnh nhanh: <code>/agy think low|medium|high|xhigh|max|auto</code>.</i>'
  ].join('\n');

  if (editMessageId) {
    return editMessageText(env, chatId, editMessageId, text, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    }).catch(() => {});
  }
  return sendMessage(env, chatId, text, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows }
  });
}

function formatUtcToVnShort(utcStr) {
  const raw = String(utcStr || '').trim();
  if (!raw) return '';
  let ms = NaN;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?(?:\s*UTC|Z)?$/i);
  if (m) {
    ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  } else {
    ms = Date.parse(raw);
  }
  if (Number.isNaN(ms)) return raw;
  const vn = new Date(ms + 7 * 60 * 60 * 1000);
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mm = String(vn.getUTCMinutes()).padStart(2, '0');
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mo = String(vn.getUTCMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} ${dd}/${mo}`;
}

export function parseQuotaSummary(rawText) {
  const cleaned = String(rawText || '')
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*Fetching/i.test(l) && !/^Fetching usage/i.test(l) && !/^W\d{4}\s/.test(l));

  const groups = new Map();
  for (const line of cleaned) {
    const m = line.match(/^(.+?)\s+(Weekly|Five Hour)\s+Limit\s+Remaining\s+(\d{1,3})%(?:\s+(.+))?$/i);
    if (!m) continue;
    const rawGroup = m[1].trim();
    const kind = /^five/i.test(m[2]) ? 'fiveHour' : 'weekly';
    const pct = Math.max(0, Math.min(100, Number(m[3])));
    const resetUtc = (m[4] || '').trim();
    const label = /gemini/i.test(rawGroup)
      ? 'Gemini'
      : (/claude|gpt/i.test(rawGroup) ? 'Claude / GPT' : rawGroup);

    if (!groups.has(label)) {
      groups.set(label, { label, fiveHour: null, weekly: null });
    }
    groups.get(label)[kind] = {
      percent: pct,
      resetUtc,
      resetVn: resetUtc ? formatUtcToVnShort(resetUtc) : ''
    };
  }

  return {
    items: [...groups.values()],
    cleanText: cleaned.join('\n')
  };
}

function formatQuotaTelegramBlock(rawText) {
  const parsed = parseQuotaSummary(rawText);
  if (!parsed.items.length) {
    return `<pre>${escapeHtml((parsed.cleanText || 'Không có dữ liệu').slice(0, 1200))}</pre>`;
  }
  return parsed.items.map((g) => {
    const h5 = g.fiveHour
      ? `<b>${g.fiveHour.percent}%</b>${g.fiveHour.resetVn ? ` <i>(${escapeHtml(g.fiveHour.resetVn)})</i>` : ''}`
      : '—';
    const wk = g.weekly
      ? `<b>${g.weekly.percent}%</b>${g.weekly.resetVn ? ` <i>(${escapeHtml(g.weekly.resetVn)})</i>` : ''}`
      : '—';
    return `• <b>${escapeHtml(g.label)}</b> — 5h: ${h5} · Tuần: ${wk}`;
  }).join('\n');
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
    `📈 <b>Quota còn lại (giờ VN)</b> · Đang chọn: <b>${accountLabel(state.account)}</b>`,
    '',
    '<b>TK 1</b> (<code>aiths-vps-acc1</code>)',
    formatQuotaTelegramBlock(data.acc1?.text),
    '',
    '<b>TK 2</b> (<code>aiths-vps-acc2</code>)',
    formatQuotaTelegramBlock(data.acc2?.text)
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
    `📁 <b>Chọn Project cho ${accountLabel(state.account)}</b>`,
    `Hiện tại: <code>${escapeHtml(state.project || 'workspace (gốc)')}</code>`,
    '<i>(Chỉ đổi project của tài khoản đang chọn — không ảnh hưởng tài khoản còn lại)</i>'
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

// ----------------------------------------------------
// Interactive Option Chooser (for /grill-me, ask_question, etc.)
// ----------------------------------------------------
export function buildQuestionCardPayload(session) {
  const q = session.questions[session.currentIdx];
  const total = session.questions.length;
  const idx = session.currentIdx;
  const isMulti = Boolean(q.is_multi_select);
  const selectedSet = new Set(Array.isArray(session.multiSelected) ? session.multiSelected : []);

  const header = total > 1
    ? `❓ <b>Câu hỏi ${idx + 1}/${total}</b> (${accountLabel(session.account)})`
    : `❓ <b>Chọn phương án</b> (${accountLabel(session.account)})`;

  const lines = [header, '', `<b>${escapeHtml(q.question)}</b>`, ''];
  q.options.forEach((opt, i) => {
    const marker = isMulti ? (selectedSet.has(i) ? '☑️' : '⬜') : (NUM_EMOJIS[i] || `${i + 1}.`);
    lines.push(`${marker} ${escapeHtml(opt)}`);
  });
  if (isMulti) {
    lines.push('', '<i>Chọn nhiều phương án rồi bấm "✅ Gửi lựa chọn" bên dưới.</i>');
  }

  const rows = [];
  q.options.forEach((opt, i) => {
    const shortText = opt.length > 52 ? `${opt.slice(0, 50)}…` : opt;
    const prefix = isMulti ? (selectedSet.has(i) ? '☑️ ' : '⬜ ') : `${NUM_EMOJIS[i] || `${i + 1}.`} `;
    rows.push([
      {
        text: `${prefix}${shortText}`,
        callback_data: isMulti ? `agy:q:${session.id}:tog:${i}` : `agy:q:${session.id}:pick:${i}`
      }
    ]);
  });

  if (isMulti) {
    rows.push([
      { text: `✅ Gửi lựa chọn (${selectedSet.size})`, callback_data: `agy:q:${session.id}:done` },
      { text: '✏️ Nhập ý khác', callback_data: `agy:q:${session.id}:other` }
    ]);
  } else {
    rows.push([
      { text: '✏️ Nhập ý khác', callback_data: `agy:q:${session.id}:other` },
      { text: '❌ Bỏ qua', callback_data: `agy:q:${session.id}:skip` }
    ]);
  }

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: rows }
  };
}

async function sendInteractiveQuestionCard(env, chatId, job, questions) {
  if (!Array.isArray(questions) || questions.length === 0) return;
  const session = {
    id: randomShortId(8),
    chatId: String(chatId),
    account: job.account || 'acc1',
    project: job.project || '',
    conversationId: job.conversationId || '',
    jobId: job.jobId || '',
    questions,
    currentIdx: 0,
    answers: [],
    multiSelected: []
  };
  await env.BOT_KV.put(`agy_q:${session.id}`, JSON.stringify(session), { expirationTtl: 24 * 60 * 60 });
  const card = buildQuestionCardPayload(session);
  const msg = await sendMessage(env, chatId, card.text, {
    parse_mode: 'HTML',
    reply_markup: card.reply_markup
  });
  if (msg?.message_id) {
    await trackAgyMessage(env, chatId, msg.message_id, {
      account: session.account,
      project: session.project,
      conversationId: session.conversationId,
      jobId: session.jobId
    });
  }
}

async function advanceQuestionSession(env, chatId, messageId, session, answerValue) {
  session.answers[session.currentIdx] = answerValue;
  session.multiSelected = [];

  if (session.currentIdx + 1 < session.questions.length) {
    session.currentIdx += 1;
    await env.BOT_KV.put(`agy_q:${session.id}`, JSON.stringify(session), { expirationTtl: 24 * 60 * 60 });
    const card = buildQuestionCardPayload(session);
    if (messageId) {
      await editMessageText(env, chatId, messageId, card.text, {
        parse_mode: 'HTML',
        reply_markup: card.reply_markup
      }).catch(() => {});
    } else {
      await sendMessage(env, chatId, card.text, {
        parse_mode: 'HTML',
        reply_markup: card.reply_markup
      });
    }
    return;
  }

  await env.BOT_KV.delete(`agy_q:${session.id}`);
  const summaryPrompt = formatAnswersForAgent(session.questions, session.answers);
  const doneHtml = `✅ <b>Đã chọn phương án (${accountLabel(session.account)}):</b>\n<blockquote>${escapeHtml(summaryPrompt)}</blockquote>`;
  if (messageId) {
    await editMessageText(env, chatId, messageId, doneHtml, { parse_mode: 'HTML' }).catch(() => {});
  } else {
    await sendMessage(env, chatId, doneHtml, { parse_mode: 'HTML' });
  }

  return runAgyPrompt(env, chatId, summaryPrompt, {
    account: session.account,
    projectOverride: session.project,
    conversationIdOverride: session.conversationId
  });
}

export async function uploadAttachmentToBridge(env, { filename, mimeType, dataBase64 }) {
  const res = await bridgeFetch(
    env,
    '/uploads',
    {
      method: 'POST',
      body: JSON.stringify({ filename, mimeType, dataBase64 })
    },
    30000
  );
  if (!res.ok || !res.data?.ok || !res.data?.attachment) {
    throw new Error(res.data?.error || `Upload lỗi HTTP ${res.status}`);
  }
  return res.data.attachment;
}

export async function extractTelegramAttachments(env, msg) {
  if (!msg || !env?.BOT_TOKEN) return [];
  let fileId = '';
  let filename = 'telegram-image.jpg';
  let mimeType = 'image/jpeg';

  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    fileId = largest.file_id || '';
    filename = `tg-${Date.now()}.jpg`;
    mimeType = 'image/jpeg';
  } else if (msg.document?.file_id) {
    const docMime = String(msg.document.mime_type || '').toLowerCase();
    const docSize = Number(msg.document.file_size || 0);
    if ((docMime.startsWith('image/') || docMime === 'application/pdf' || docMime === 'text/plain') && docSize <= 10 * 1024 * 1024) {
      fileId = msg.document.file_id;
      filename = msg.document.file_name || `tg-${Date.now()}.png`;
      mimeType = docMime || 'image/png';
    }
  }
  if (!fileId) return [];

  const fileInfo = await telegramApi(env, 'getFile', { file_id: fileId });
  if (!fileInfo?.file_path) return [];
  const fileRes = await fetchWithTimeout(
    `https://api.telegram.org/file/bot${env.BOT_TOKEN}/${fileInfo.file_path}`,
    { method: 'GET' },
    30000
  );
  if (!fileRes.ok) throw new Error(`Không tải được ảnh từ Telegram (HTTP ${fileRes.status})`);
  const arrBuf = await fileRes.arrayBuffer();
  const dataBase64 = Buffer.from(arrBuf).toString('base64');
  const uploaded = await uploadAttachmentToBridge(env, { filename, mimeType, dataBase64 });
  return [uploaded];
}

// ----------------------------------------------------
// Progress Rendering & Resilient Tracking
// ----------------------------------------------------
function renderProgressText(job, isContinuation, warningNote = '') {
  const proj = job.project || 'workspace';
  const sessionTag = isContinuation ? '🔗 Tiếp nối phiên' : '🆕 Phiên mới';
  const modelTag = job.model ? ` · 🧠 <code>${escapeHtml(job.model)}</code>` : '';
  const effortTag = job.effort ? ` · 💭 <code>${escapeHtml(job.effort)}</code>` : '';
  const attachTag = Array.isArray(job.attachments) && job.attachments.length > 0
    ? ` · 🖼 ${job.attachments.length} ảnh`
    : '';
  const lines = [
    `🤖 <b>Antigravity (${accountLabel(job.account)}) đang xử lý...</b>`,
    `• 📁 <code>${escapeHtml(proj)}</code> · ⚙️ <code>${escapeHtml(job.mode)}</code>${modelTag}${effortTag}${attachTag} · ${sessionTag}`,
    `• ⏱️ <b>${job.elapsedSec}s</b> · 🔧 ${job.toolCount} bước · <i>${escapeHtml(job.currentTool || 'Đang chạy...')}</i>`
  ];
  if (Array.isArray(job.recentTools) && job.recentTools.length > 0) {
    const tail = job.recentTools.slice(-3).map((t) => `  ◦ <code>${escapeHtml(t)}</code>`);
    lines.push('', ...tail);
  }
  if (typeof job.partialText === 'string' && job.partialText.trim()) {
    const preview = job.partialText.trim().slice(-1400);
    lines.push('', '💬 <b>Phản hồi tạm thời:</b>', markdownToTelegramHtml(preview));
  }
  if (warningNote) {
    lines.push('', warningNote);
  }
  return lines.join('\n').slice(0, 3900);
}

function buildProgressKeyboard(env, jobId) {
  return {
    inline_keyboard: [
      [
        { text: '📱 Xem Live (Mini App)', web_app: { url: getMiniAppUrl(env, `job=${encodeURIComponent(jobId)}`) } }
      ],
      [
        { text: '🔄 Cập nhật tiến độ', callback_data: `agy:watch:${jobId}` },
        { text: '⏹️ Dừng tác vụ', callback_data: `agy:stop:${jobId}` }
      ]
    ]
  };
}

async function sendFormattedReply(env, chatId, statusMsgId, headerHtml, bodyMarkdown, job) {
  const account = job.account || 'acc1';
  const chunks = splitTelegramChunks(bodyMarkdown, 3400);
  const kb = buildResultKeyboard(env, account, job.jobId);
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
    await trackAgyMessage(env, chatId, mid, {
      account,
      project: job.project || '',
      conversationId: job.conversationId || '',
      jobId: job.jobId || ''
    });
  }

  const questions = extractInteractiveQuestions(bodyMarkdown, job.pendingQuestions);
  if (questions.length > 0) {
    await sendInteractiveQuestionCard(env, chatId, job, questions);
  }
}

async function renderFinalJobState(env, chatId, statusMsgId, job) {
  const account = job.account || 'acc1';
  const patch = {
    perAccount: {
      [account]: {
        activeJobId: '',
        ...(job.conversationId ? { conversationId: job.conversationId } : {})
      }
    }
  };
  await saveState(env, chatId, patch);
  await cacheJobSnapshot(env, chatId, job);

  if (job.status === 'cancelled') {
    const html = `⏹️ <b>Đã dừng tác vụ agy (${accountLabel(account)})</b> sau ${job.elapsedSec}s.`;
    const kb = buildResultKeyboard(env, account, job.jobId);
    if (statusMsgId) {
      return editMessageText(env, chatId, statusMsgId, html, { parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
    }
    return sendMessage(env, chatId, html, { parse_mode: 'HTML', reply_markup: kb });
  }

  if (job.status === 'error') {
    const errText = job.error || 'Lỗi không xác định';
    const other = account === 'acc1' ? 'TK 2' : 'TK 1';
    const hint = /quota|rate|limit|exhaust/i.test(errText)
      ? `\n\n💡 <i>Hết quota ${accountLabel(account)}? Bấm nút bên dưới để đổi sang <b>${other}</b> ngay!</i>`
      : '';
    const partialOut = String(job.finalText || job.partialText || '').trim();
    const partialBlock = partialOut
      ? `\n\n💬 <b>Nội dung AI đã trả trước khi lỗi:</b>\n${markdownToTelegramHtml(partialOut.slice(-1800))}`
      : '';
    const html = `❌ <b>Antigravity (${accountLabel(account)}) báo lỗi</b> (${job.elapsedSec}s):\n<pre>${escapeHtml(errText.slice(0, 1000))}</pre>${partialBlock}${hint}`.slice(0, 3950);
    const kb = buildResultKeyboard(env, account, job.jobId);
    if (statusMsgId) {
      return editMessageText(env, chatId, statusMsgId, html, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kb }).catch(() => {});
    }
    return sendMessage(env, chatId, html, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kb });
  }

  const dur = typeof job.durationSeconds === 'number' ? `${job.durationSeconds.toFixed(1)}s` : `${job.elapsedSec}s`;
  const proj = job.project || 'workspace';
  const tok = job.usage?.total_tokens ? ` · ${Math.round(job.usage.total_tokens / 1000)}k tok` : '';
  const modelTag = job.model ? ` · 🧠 <code>${escapeHtml(job.model)}</code>` : '';
  const effortTag = job.effort ? ` · 💭 <code>${escapeHtml(job.effort)}</code>` : '';
  const header = `✅ <b>Antigravity (${accountLabel(account)})</b> · 📁 <code>${escapeHtml(proj)}</code>${modelTag}${effortTag} · ⏱️ ${dur} · 🔧 ${job.toolCount}${tok}`;
  return sendFormattedReply(env, chatId, statusMsgId, header, job.finalText || '(Đã hoàn tất không có nội dung text)', job);
}

export async function watchJobProgress(env, chatId, jobId, statusMsgId, isContinuation = false) {
  const watchKey = `${chatId}:${jobId}`;
  if (activeWatchers.has(watchKey)) return;
  activeWatchers.add(watchKey);

  try {
    const progressKb = buildProgressKeyboard(env, jobId);
    let lastSig = '';
    let lastCacheAt = 0;
    let consecutiveErrors = 0;
    let lastKnownJob = await getCachedJob(env, jobId);
    const maxWaitMs = 16 * 60 * 1000;
    const started = Date.now();

    while (Date.now() - started < maxWaitMs) {
      const waitMs = consecutiveErrors > 0 ? Math.min(6000, 2500 + consecutiveErrors * 700) : 2500;
      await new Promise((r) => setTimeout(r, waitMs));

      let poll;
      try {
        poll = await bridgeFetch(env, `/jobs/${jobId}`, { method: 'GET' }, 10000);
      } catch {
        consecutiveErrors += 1;
        if (consecutiveErrors === 3 && lastKnownJob && statusMsgId) {
          await editMessageText(
            env,
            chatId,
            statusMsgId,
            renderProgressText(lastKnownJob, isContinuation, '📡 <i>Đang tự kết nối lại với VPS... (dữ liệu đã lưu cache)</i>'),
            { parse_mode: 'HTML', reply_markup: progressKb }
          ).catch(() => {});
        }
        if (consecutiveErrors >= 12) break;
        continue;
      }

      if (poll.status === 404) {
        const cached = await getCachedJob(env, jobId);
        if (cached && cached.status !== 'running') {
          return renderFinalJobState(env, chatId, statusMsgId, cached);
        }
        consecutiveErrors += 1;
        if (consecutiveErrors >= 4) break;
        continue;
      }

      if (!poll.ok || !poll.data?.job) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 12) break;
        continue;
      }

      consecutiveErrors = 0;
      const job = poll.data.job;
      lastKnownJob = job;

      if (Date.now() - lastCacheAt >= 7000) {
        lastCacheAt = Date.now();
        await cacheJobSnapshot(env, chatId, job).catch(() => {});
      }

      if (job.status === 'running') {
        const sig = `${job.currentTool}|${job.toolCount}|${Math.floor(job.elapsedSec / 5)}`;
        if (sig !== lastSig && statusMsgId) {
          lastSig = sig;
          await editMessageText(env, chatId, statusMsgId, renderProgressText(job, isContinuation), {
            parse_mode: 'HTML',
            reply_markup: progressKb
          }).catch(() => {});
        }
        continue;
      }

      return renderFinalJobState(env, chatId, statusMsgId, job);
    }

    if (lastKnownJob) await cacheJobSnapshot(env, chatId, lastKnownJob).catch(() => {});
    const pausedHtml = lastKnownJob
      ? renderProgressText(
          lastKnownJob,
          isContinuation,
          '📡 <b>Tạm dừng cập nhật trực tiếp trên chat</b> — tác vụ có thể vẫn đang chạy trên VPS.\n👉 Bấm <b>🔄 Cập nhật tiến độ</b> hoặc mở <b>📱 Mini App</b> để xem real-time & cache.'
        )
      : '📡 <b>Tạm mất kết nối theo dõi tác vụ.</b> Bấm nút bên dưới để kiểm tra lại hoặc mở Mini App.';
    if (statusMsgId) {
      await editMessageText(env, chatId, statusMsgId, pausedHtml, {
        parse_mode: 'HTML',
        reply_markup: progressKb
      }).catch(() => {});
    }
  } finally {
    activeWatchers.delete(watchKey);
  }
}

export async function runAgyPrompt(env, chatId, prompt, options = {}) {
  const state = await loadState(env, chatId);
  const account = ACCOUNTS.includes(options.account) ? options.account : state.account;
  const slot = state.perAccount[account];
  const project = options.projectOverride !== undefined ? options.projectOverride : slot.project;
  const activeConv = options.conversationIdOverride !== undefined ? options.conversationIdOverride : slot.conversationId;
  const isContinuation = Boolean(activeConv);
  const mode = options.modeOverride || slot.mode;
  const modelKey = options.modelOverride !== undefined ? options.modelOverride : slot.model;
  const effortKey = options.effortOverride !== undefined ? options.effortOverride : slot.effort;

  const models = modelKey ? await fetchModelsList(env, account, false) : (cachedModelList || FALLBACK_MODELS);
  const resolved = resolveModelAndEffort(modelKey, effortKey, models);

  const attachments = Array.isArray(options.attachments) ? options.attachments : [];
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
          project,
          conversationId: activeConv,
          mode,
          model: resolved.model || undefined,
          effort: resolved.effort || undefined,
          ...(attachments.length > 0 ? { attachments } : {})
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
    const freeAcc = startRes.data.freeAccount;
    const rows = [];
    if (freeAcc) {
      const pendingId = randomShortId(8);
      await env.BOT_KV.put(
        `agy_pending:${pendingId}`,
        JSON.stringify({ chatId: String(chatId), account: freeAcc, prompt, project }),
        { expirationTtl: 10 * 60 }
      );
      rows.push([{ text: `⚡ Chạy song song ngay bằng ${accountLabel(freeAcc)}`, callback_data: `agy:runp:${pendingId}` }]);
    }
    rows.push([
      { text: '📱 Mở Mini App (Live)', web_app: { url: getMiniAppUrl(env, `job=${encodeURIComponent(aj.jobId)}`) } },
      { text: `⏹️ Dừng ${accountLabel(aj.account)}`, callback_data: `agy:stop:${aj.jobId}` }
    ]);
    const freeHint = freeAcc
      ? `\n💡 <b>${accountLabel(freeAcc)} đang rảnh!</b> Bấm nút bên dưới hoặc gõ <code>/agy${freeAcc === 'acc2' ? '2' : '1'} &lt;task&gt;</code> để chạy song song ngay.`
      : '\n⏳ Cả 2 tài khoản đều đang chạy song song.';
    return sendMessage(
      env,
      chatId,
      `⏳ <b>${accountLabel(aj.account)} đang chạy tác vụ khác</b> (${aj.elapsedSec}s · <code>${escapeHtml(aj.currentTool || '...')}</code>).${freeHint}`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } }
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

  const job = startRes.data.job;
  const jobId = job.jobId;
  await saveState(env, chatId, {
    perAccount: { [account]: { activeJobId: jobId } }
  });
  await cacheJobSnapshot(env, chatId, job);

  const progressKb = buildProgressKeyboard(env, jobId);
  const statusMsg = await sendMessage(env, chatId, renderProgressText(job, isContinuation), {
    parse_mode: 'HTML',
    reply_markup: progressKb
  });
  const statusMsgId = statusMsg?.message_id;

  return watchJobProgress(env, chatId, jobId, statusMsgId, isContinuation);
}

async function handleAccountScopedSubcommand(env, chatId, account, trimmed, attachments = []) {
  if (!trimmed && attachments.length === 0) {
    await saveState(env, chatId, { account });
    return sendPanel(env, chatId);
  }
  if (!trimmed && attachments.length > 0) {
    return runAgyPrompt(env, chatId, 'Hãy xem và phân tích ảnh đính kèm.', { account, attachments });
  }
  const firstSpace = trimmed.indexOf(' ');
  const sub = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  if (sub === 'new' || sub === 'reset' || sub === 'clear') {
    const cur = await loadState(env, chatId);
    await saveState(env, chatId, { perAccount: { [account]: { conversationId: '' } } });
    return sendMessage(
      env,
      chatId,
      `🆕 <b>Đã tạo phiên mới cho ${accountLabel(account)}</b> (Project: <code>${escapeHtml(cur.perAccount[account].project || 'workspace')}</code>).`,
      { parse_mode: 'HTML' }
    );
  }

  if (sub === 'stop' || sub === 'cancel') {
    const cur = await loadState(env, chatId);
    let targetId = cur.perAccount[account].activeJobId;
    if (!targetId) {
      const st = await bridgeFetch(env, '/status', { method: 'GET' }, 8000).catch(() => null);
      targetId = st?.data?.activeJobs?.[account]?.jobId || '';
    }
    if (!targetId) {
      return sendMessage(env, chatId, `ℹ️ ${accountLabel(account)} hiện không có tác vụ nào đang chạy.`);
    }
    await bridgeFetch(env, `/jobs/${targetId}/cancel`, { method: 'POST' }, 8000).catch(() => {});
    await saveState(env, chatId, { perAccount: { [account]: { activeJobId: '' } } });
    return sendMessage(env, chatId, `⏹️ Đã gửi lệnh dừng tác vụ của <b>${accountLabel(account)}</b>.`, { parse_mode: 'HTML' });
  }

  if (sub === 'cd' || sub === 'project') {
    if (!rest) {
      await saveState(env, chatId, { account });
      return sendProjectPicker(env, chatId, null, 0);
    }
    const target = rest.toLowerCase() === 'root' || rest === '/' || rest === '.' ? '' : rest;
    if (target) {
      try {
        const res = await bridgeFetch(env, '/status', { method: 'GET' }, 10000);
        const list = res.data?.projects || [];
        const matched = list.find((p) => p === target)
          || list.find((p) => p.toLowerCase() === target.toLowerCase())
          || list.find((p) => p.toLowerCase().includes(target.toLowerCase()));
        if (!matched) {
          return sendMessage(env, chatId, `⚠️ Không tìm thấy project <code>${escapeHtml(target)}</code>.`, { parse_mode: 'HTML' });
        }
        await saveState(env, chatId, { perAccount: { [account]: { project: matched, conversationId: '' } } });
        return sendMessage(
          env,
          chatId,
          `📁 <b>${accountLabel(account)}</b> → project <code>${escapeHtml(matched)}</code> (mở phiên mới).`,
          { parse_mode: 'HTML' }
        );
      } catch (err) {
        return sendMessage(env, chatId, `❌ Lỗi kiểm tra project: <code>${escapeHtml(err?.message || err)}</code>`, { parse_mode: 'HTML' });
      }
    }
    await saveState(env, chatId, { perAccount: { [account]: { project: '', conversationId: '' } } });
    return sendMessage(env, chatId, `🏠 <b>${accountLabel(account)}</b> → <code>workspace (gốc)</code>.`, { parse_mode: 'HTML' });
  }

  return runAgyPrompt(env, chatId, trimmed, { account, attachments });
}

export async function handleAgyDirectAccountCommand(env, chatId, account, arg, msg = null) {
  if (!isAgyAdmin(env, chatId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được điều khiển Antigravity trên VPS.');
  }
  const safeAcc = normalizeAccountId(account, 'acc1');
  let attachments = [];
  if (msg) {
    try {
      attachments = await extractTelegramAttachments(env, msg);
    } catch (err) {
      return sendMessage(env, chatId, `❌ Không tải được ảnh đính kèm: <code>${escapeHtml(err?.message || err)}</code>`, { parse_mode: 'HTML' });
    }
  }
  return handleAccountScopedSubcommand(env, chatId, safeAcc, String(arg || '').trim(), attachments);
}

export async function handleAgyCommand(env, chatId, arg, msg = null) {
  if (!isAgyAdmin(env, chatId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được điều khiển Antigravity trên VPS.');
  }

  let attachments = [];
  if (msg) {
    try {
      attachments = await extractTelegramAttachments(env, msg);
    } catch (err) {
      return sendMessage(env, chatId, `❌ Không tải được ảnh đính kèm: <code>${escapeHtml(err?.message || err)}</code>`, { parse_mode: 'HTML' });
    }
  }

  const trimmed = String(arg || '').trim();
  if (!trimmed && attachments.length === 0) return sendPanel(env, chatId);
  if (!trimmed && attachments.length > 0) {
    return runAgyPrompt(env, chatId, 'Hãy xem và phân tích ảnh đính kèm.', { attachments });
  }

  const firstSpace = trimmed.indexOf(' ');
  const sub = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  // Direct parallel shortcuts: `/agy 1 <task>`, `/agy 2 <task>`, `/agy acc1 <task>`, `/agy acc2 <task>`
  if (sub === '1' || sub === 'acc1' || sub === 'tk1') {
    return handleAccountScopedSubcommand(env, chatId, 'acc1', rest, attachments);
  }
  if (sub === '2' || sub === 'acc2' || sub === 'tk2') {
    return handleAccountScopedSubcommand(env, chatId, 'acc2', rest, attachments);
  }
  if (sub === 'both' || sub === 'all') {
    if (!rest && attachments.length === 0) {
      return sendMessage(env, chatId, '⚡ Dùng <code>/agy both &lt;yêu cầu&gt;</code> để giao cùng lúc cho cả TK 1 và TK 2.', { parse_mode: 'HTML' });
    }
    const taskPrompt = rest || 'Hãy xem và phân tích ảnh đính kèm.';
    await Promise.all([
      runAgyPrompt(env, chatId, taskPrompt, { account: 'acc1', attachments }),
      runAgyPrompt(env, chatId, taskPrompt, { account: 'acc2', attachments })
    ]);
    return;
  }

  if (sub === 'app' || sub === 'mini' || sub === 'miniapp') {
    return sendMessage(env, chatId, '📱 <b>Antigravity Mini App</b> — xem tiến độ live 2 TK, lịch sử cache & chọn option:', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '📱 Mở Antigravity Mini App', web_app: { url: getMiniAppUrl(env) } }]]
      }
    });
  }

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
      return sendMessage(env, chatId, '👤 Dùng <code>/agy acc 1</code> hoặc <code>/agy acc 2</code> (hoặc chạy song song ngay bằng <code>/agy1</code>, <code>/agy2</code>).', {
        parse_mode: 'HTML'
      });
    }
    await saveState(env, chatId, { account: target });
    return sendPanel(env, chatId);
  }

  if (sub === 'new' || sub === 'reset' || sub === 'clear') {
    const cur = await loadState(env, chatId);
    return handleAccountScopedSubcommand(env, chatId, cur.account, 'new');
  }

  if (sub === 'projects' || sub === 'ls') {
    return sendProjectPicker(env, chatId, null, 0);
  }

  if (sub === 'cd' || sub === 'project') {
    const cur = await loadState(env, chatId);
    return handleAccountScopedSubcommand(env, chatId, cur.account, `cd ${rest}`);
  }

  if (sub === 'model' || sub === 'models') {
    if (!rest) return sendModelPicker(env, chatId, null, false);
    const low = rest.toLowerCase();
    const cur = await loadState(env, chatId);
    if (low === 'default' || low === 'auto' || low === 'reset' || low === 'off') {
      await saveState(env, chatId, { perAccount: { [cur.account]: { model: '' } } });
      return sendMessage(env, chatId, `🧠 Đã đặt Model của ${accountLabel(cur.account)} về <code>Mặc định (theo agy)</code>.`, { parse_mode: 'HTML' });
    }
    const models = await fetchModelsList(env, cur.account, false);
    const resolved = resolveModelAndEffort(rest, cur.effort, models);
    await saveState(env, chatId, { perAccount: { [cur.account]: { model: resolved.familyKey } } });
    return sendMessage(
      env,
      chatId,
      `🧠 Model (${accountLabel(cur.account)}): <b>${escapeHtml(resolved.shortModel)}</b> → <code>${escapeHtml(resolved.model)}</code> (Thinking: <code>${escapeHtml(resolved.displayEffort)}</code>).`,
      { parse_mode: 'HTML' }
    );
  }

  if (sub === 'think' || sub === 'thinking' || sub === 'effort') {
    if (!rest) return sendThinkingPicker(env, chatId, null);
    const low = rest.toLowerCase();
    const mapped = low === 'auto' || low === 'default' || low === 'reset' ? '' : low;
    if (!EFFORTS.includes(mapped)) {
      return sendMessage(
        env,
        chatId,
        '💭 Chọn mức Thinking hợp lệ: <code>/agy think auto</code> | <code>none</code> | <code>low</code> | <code>medium</code> | <code>high</code> | <code>xhigh</code> | <code>max</code>',
        { parse_mode: 'HTML' }
      );
    }
    const cur = await loadState(env, chatId);
    const next = await saveState(env, chatId, { perAccount: { [cur.account]: { effort: mapped } } });
    const resolved = resolveModelAndEffort(next.model, next.effort, cachedModelList || FALLBACK_MODELS);
    return sendMessage(
      env,
      chatId,
      `💭 Thinking (${accountLabel(cur.account)}): <code>${escapeHtml(resolved.displayEffort)}</code>${resolved.model ? ` (Model: <code>${escapeHtml(resolved.model)}</code>)` : ''}.`,
      { parse_mode: 'HTML' }
    );
  }

  if (sub === 'mode') {
    if (!MODES.includes(rest.toLowerCase())) {
      return sendMessage(env, chatId, '⚙️ Chọn mode hợp lệ: <code>/agy mode auto</code> | <code>plan</code> | <code>sandbox</code>', {
        parse_mode: 'HTML'
      });
    }
    const cur = await loadState(env, chatId);
    const mode = rest.toLowerCase();
    await saveState(env, chatId, { perAccount: { [cur.account]: { mode } } });
    return sendMessage(env, chatId, `⚙️ Mode (${accountLabel(cur.account)}) → <code>${escapeHtml(MODE_LABELS[mode])}</code>.`, {
      parse_mode: 'HTML'
    });
  }

  if (sub === 'stop' || sub === 'cancel') {
    const cur = await loadState(env, chatId);
    if (rest === '1' || rest === 'acc1') return handleAccountScopedSubcommand(env, chatId, 'acc1', 'stop');
    if (rest === '2' || rest === 'acc2') return handleAccountScopedSubcommand(env, chatId, 'acc2', 'stop');
    return handleAccountScopedSubcommand(env, chatId, cur.account, 'stop');
  }

  return runAgyPrompt(env, chatId, trimmed, { attachments });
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

  if (data === 'agy:models' || data === 'agy:models:refresh') {
    const refresh = data === 'agy:models:refresh';
    await answerCallbackQuery(env, cb.id, refresh ? '🔄 Đang tải lại danh sách model...' : '🧠 Đang mở danh sách model...');
    await sendModelPicker(env, chatId, messageId, refresh);
    return true;
  }

  if (data.startsWith('agy:setmodel:')) {
    const raw = data.slice('agy:setmodel:'.length);
    const nextModel = raw === '__default__' ? '' : raw;
    const cur = await loadState(env, chatId);
    const next = await saveState(env, chatId, { perAccount: { [cur.account]: { model: nextModel } } });
    const resolved = resolveModelAndEffort(next.model, next.effort, cachedModelList || FALLBACK_MODELS);
    await answerCallbackQuery(env, cb.id, `🧠 Model (${accountLabel(cur.account)}): ${resolved.shortModel}`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data === 'agy:think') {
    await answerCallbackQuery(env, cb.id);
    await sendThinkingPicker(env, chatId, messageId);
    return true;
  }

  if (data.startsWith('agy:setthink:')) {
    const raw = data.slice('agy:setthink:'.length);
    const nextEffort = raw === '__auto__' ? '' : raw;
    if (EFFORTS.includes(nextEffort)) {
      const cur = await loadState(env, chatId);
      await saveState(env, chatId, { perAccount: { [cur.account]: { effort: nextEffort } } });
      await answerCallbackQuery(env, cb.id, `💭 Thinking (${accountLabel(cur.account)}): ${EFFORT_SHORT[nextEffort] || nextEffort}`);
      await sendPanel(env, chatId, messageId);
    } else {
      await answerCallbackQuery(env, cb.id);
    }
    return true;
  }

  if (data.startsWith('agy:acc:')) {
    const target = data.slice('agy:acc:'.length);
    if (ACCOUNTS.includes(target)) {
      await saveState(env, chatId, { account: target });
      await answerCallbackQuery(env, cb.id, `👤 Đã chuyển mặc định sang ${accountLabel(target)}!`);
      await sendPanel(env, chatId, messageId);
    } else {
      await answerCallbackQuery(env, cb.id);
    }
    return true;
  }

  if (data === 'agy:new' || data.startsWith('agy:new:')) {
    const cur = await loadState(env, chatId);
    const targetAcc = data.includes('agy:new:') ? normalizeAccountId(data.slice('agy:new:'.length), cur.account) : cur.account;
    await saveState(env, chatId, { perAccount: { [targetAcc]: { conversationId: '' } } });
    await answerCallbackQuery(env, cb.id, `🆕 Phiên mới (${accountLabel(targetAcc)})!`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data === 'agy:cycle_mode') {
    const cur = await loadState(env, chatId);
    const nextMode = MODES[(MODES.indexOf(cur.mode) + 1) % MODES.length];
    await saveState(env, chatId, { perAccount: { [cur.account]: { mode: nextMode } } });
    await answerCallbackQuery(env, cb.id, `⚙️ Mode (${accountLabel(cur.account)}): ${nextMode}`);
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
    const cur = await loadState(env, chatId);
    await saveState(env, chatId, { perAccount: { [cur.account]: { project, conversationId: '' } } });
    await answerCallbackQuery(env, cb.id, `📁 ${accountLabel(cur.account)}: ${project || 'workspace (gốc)'}`);
    await sendPanel(env, chatId, messageId);
    return true;
  }

  if (data.startsWith('agy:stop:')) {
    const jobId = data.slice('agy:stop:'.length);
    const res = await bridgeFetch(env, `/jobs/${jobId}/cancel`, { method: 'POST' }, 8000).catch(() => null);
    const stoppedAcc = res?.data?.job?.account;
    if (stoppedAcc && ACCOUNTS.includes(stoppedAcc)) {
      await saveState(env, chatId, { perAccount: { [stoppedAcc]: { activeJobId: '' } } });
    }
    await answerCallbackQuery(env, cb.id, '⏹️ Đã gửi lệnh dừng!', { show_alert: false });
    return true;
  }

  if (data.startsWith('agy:watch:')) {
    const jobId = data.slice('agy:watch:'.length);
    await answerCallbackQuery(env, cb.id, '🔄 Đang đồng bộ tiến độ mới nhất...');
    const poll = await bridgeFetch(env, `/jobs/${jobId}`, { method: 'GET' }, 10000).catch(() => null);
    const job = poll?.ok && poll.data?.job ? poll.data.job : await getCachedJob(env, jobId);
    if (!job) {
      await editMessageText(env, chatId, messageId, '⚠️ Không tìm thấy dữ liệu tác vụ này trên VPS hoặc cache.', {
        parse_mode: 'HTML'
      }).catch(() => {});
      return true;
    }
    if (job.status !== 'running') {
      await renderFinalJobState(env, chatId, messageId, job);
      return true;
    }
    await editMessageText(env, chatId, messageId, renderProgressText(job, Boolean(job.conversationId)), {
      parse_mode: 'HTML',
      reply_markup: buildProgressKeyboard(env, jobId)
    }).catch(() => {});
    void watchJobProgress(env, chatId, jobId, messageId, Boolean(job.conversationId));
    return true;
  }

  if (data.startsWith('agy:runp:')) {
    const pendingId = data.slice('agy:runp:'.length);
    const pending = await env.BOT_KV.get(`agy_pending:${pendingId}`, { type: 'json' });
    if (!pending) {
      await answerCallbackQuery(env, cb.id, '⚠️ Yêu cầu đã hết hạn, vui lòng gửi lại.', { show_alert: true });
      return true;
    }
    await env.BOT_KV.delete(`agy_pending:${pendingId}`);
    await answerCallbackQuery(env, cb.id, `⚡ Đang chạy song song bằng ${accountLabel(pending.account)}!`);
    await editMessageText(env, chatId, messageId, `⚡ <b>Đã chuyển chạy song song bằng ${accountLabel(pending.account)}...</b>`, {
      parse_mode: 'HTML'
    }).catch(() => {});
    await runAgyPrompt(env, chatId, pending.prompt, {
      account: pending.account,
      projectOverride: pending.project
    });
    return true;
  }

  // Interactive Option Chooser callbacks: agy:q:<sessionId>:<action>[:<index>]
  if (data.startsWith('agy:q:')) {
    const parts = data.split(':');
    const qId = parts[2];
    const action = parts[3];
    const idxParam = parts[4] !== undefined ? Number(parts[4]) : -1;

    const session = await env.BOT_KV.get(`agy_q:${qId}`, { type: 'json' });
    if (!session || !Array.isArray(session.questions) || !session.questions[session.currentIdx]) {
      await answerCallbackQuery(env, cb.id, '⚠️ Hộp chọn này đã hết hạn hoặc đã trả lời.', { show_alert: true });
      return true;
    }

    const q = session.questions[session.currentIdx];

    if (action === 'skip') {
      await env.BOT_KV.delete(`agy_q:${qId}`);
      await answerCallbackQuery(env, cb.id, 'Đã bỏ qua hộp chọn');
      await editMessageText(env, chatId, messageId, '⏭️ <i>Đã bỏ qua câu hỏi chọn phương án.</i>', {
        parse_mode: 'HTML'
      }).catch(() => {});
      return true;
    }

    if (action === 'pick') {
      const chosen = q.options[idxParam];
      if (!chosen) {
        await answerCallbackQuery(env, cb.id, 'Lựa chọn không hợp lệ');
        return true;
      }
      await answerCallbackQuery(env, cb.id, `✅ Đã chọn: ${chosen.slice(0, 40)}`);
      await advanceQuestionSession(env, chatId, messageId, session, chosen);
      return true;
    }

    if (action === 'tog') {
      if (idxParam < 0 || idxParam >= q.options.length) {
        await answerCallbackQuery(env, cb.id);
        return true;
      }
      const set = new Set(Array.isArray(session.multiSelected) ? session.multiSelected : []);
      if (set.has(idxParam)) set.delete(idxParam);
      else set.add(idxParam);
      session.multiSelected = [...set].sort((a, b) => a - b);
      await env.BOT_KV.put(`agy_q:${qId}`, JSON.stringify(session), { expirationTtl: 24 * 60 * 60 });
      const card = buildQuestionCardPayload(session);
      await answerCallbackQuery(env, cb.id, set.has(idxParam) ? '☑️ Đã chọn' : '⬜ Đã bỏ chọn');
      await editMessageText(env, chatId, messageId, card.text, {
        parse_mode: 'HTML',
        reply_markup: card.reply_markup
      }).catch(() => {});
      return true;
    }

    if (action === 'done') {
      const picked = (session.multiSelected || []).map((i) => q.options[i]).filter(Boolean);
      if (picked.length === 0) {
        await answerCallbackQuery(env, cb.id, '⚠️ Hãy chọn ít nhất 1 phương án trước nhé!', { show_alert: true });
        return true;
      }
      await answerCallbackQuery(env, cb.id, `✅ Gửi ${picked.length} lựa chọn`);
      await advanceQuestionSession(env, chatId, messageId, session, picked);
      return true;
    }

    if (action === 'other') {
      await answerCallbackQuery(env, cb.id, '✏️ Nhập câu trả lời của bạn...');
      const promptMsg = await sendMessage(
        env,
        chatId,
        `✏️ <b>Nhập câu trả lời riêng cho câu hỏi:</b>\n<i>${escapeHtml(q.question)}</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Nhập lựa chọn hoặc ý kiến của bạn...' }
        }
      );
      if (promptMsg?.message_id) {
        await env.BOT_KV.put(
          `agy_q_reply:${chatId}:${promptMsg.message_id}`,
          JSON.stringify({ qId, cardMessageId: messageId }),
          { expirationTtl: 60 * 60 }
        );
      }
      return true;
    }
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
  const text = String(msg.text || msg.caption || '').trim();
  const hasMedia = Boolean((Array.isArray(msg.photo) && msg.photo.length > 0) || msg.document);
  if (!chatId || !replyId || (!text && !hasMedia) || text.startsWith('/')) return false;
  if (!isAgyAdmin(env, chatId)) return false;

  // 1. Check if replying to an "Nhập ý khác" ForceReply from Option Chooser
  const qReplyKey = `agy_q_reply:${chatId}:${replyId}`;
  const qReplyMeta = await env.BOT_KV.get(qReplyKey, { type: 'json' });
  if (qReplyMeta?.qId && text) {
    await env.BOT_KV.delete(qReplyKey);
    const session = await env.BOT_KV.get(`agy_q:${qReplyMeta.qId}`, { type: 'json' });
    if (session && session.questions?.[session.currentIdx]) {
      await advanceQuestionSession(env, chatId, qReplyMeta.cardMessageId || null, session, text);
      return true;
    }
  }

  // 2. Reply-to-continue on any tracked Antigravity message -> routes to exact account & conversation
  const meta = await getAgyTrackedMeta(env, chatId, replyId);
  if (!meta) return false;

  let attachments = [];
  if (hasMedia) {
    try {
      attachments = await extractTelegramAttachments(env, msg);
    } catch (err) {
      await sendMessage(env, chatId, `❌ Không tải được ảnh đính kèm: <code>${escapeHtml(err?.message || err)}</code>`, { parse_mode: 'HTML' });
      return true;
    }
  }
  await runAgyPrompt(env, chatId, text || 'Hãy xem ảnh đính kèm và xử lý tiếp.', {
    ...(meta.account ? { account: meta.account } : {}),
    ...(meta.project ? { projectOverride: meta.project } : {}),
    ...(meta.conversationId ? { conversationIdOverride: meta.conversationId } : {}),
    ...(attachments.length > 0 ? { attachments } : {})
  });
  return true;
}
