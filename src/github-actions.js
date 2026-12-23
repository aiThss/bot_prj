import {
  escapeHtml,
  getAdminChatIds,
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  fetchWithTimeout
} from './telegram.js';

const DEFAULT_OWNER = 'aiThss';
const DEFAULT_WATCH_REPOS = [
  'check-in-love',
  'new-finance',
  'finance',
  'pinball',
  'bot_prj',
  'aiths-manager',
  'aiths-drive'
];
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,100}$/;
const MAX_LOG_CHARS = 1500;
const MAX_TELEGRAM_CHARS = 3900;

function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i += 1) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyGithubSignature(request, rawBody, env) {
  const secret = String(env?.GITHUB_WEBHOOK_SECRET || '').trim();
  if (!secret) return true;
  const sig = String(request.headers.get('x-hub-signature-256') || '').trim();
  if (!sig.startsWith('sha256=')) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return timingSafeEqualStr(sig.slice('sha256='.length).toLowerCase(), hex);
}

export function getDefaultOwner(env) {
  return String(env?.GITHUB_DEFAULT_OWNER || DEFAULT_OWNER).trim() || DEFAULT_OWNER;
}

export function normalizeRepoName(raw, env = {}) {
  const clean = String(raw || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  const full = clean.includes('/') ? clean : `${getDefaultOwner(env)}/${clean}`;
  if (!REPO_NAME_RE.test(full) || full.includes('..')) return null;
  return full;
}

export function shortRepoKey(fullRepo, env = {}) {
  const ownerPrefix = `${getDefaultOwner(env)}/`;
  if (fullRepo.toLowerCase().startsWith(ownerPrefix.toLowerCase())) {
    return fullRepo.slice(ownerPrefix.length);
  }
  return fullRepo;
}

export function getWatchedRepos(env = {}) {
  const raw = String(env?.GITHUB_WATCH_REPOS || '').trim();
  const list = raw
    ? raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)
    : DEFAULT_WATCH_REPOS;
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const full = normalizeRepoName(item, env);
    if (full && !seen.has(full.toLowerCase())) {
      seen.add(full.toLowerCase());
      out.push(full);
    }
  }
  return out;
}

export function getRunStatusMeta(status, conclusion) {
  const st = String(status || '').toLowerCase();
  const cc = String(conclusion || '').toLowerCase();
  if (st === 'queued' || st === 'waiting' || st === 'pending' || st === 'requested') {
    return { icon: '⏳', label: 'Đang chờ', isFail: false, isDone: false };
  }
  if (st === 'in_progress') {
    return { icon: '🟡', label: 'Đang chạy', isFail: false, isDone: false };
  }
  if (cc === 'success') return { icon: '✅', label: 'PASS', isFail: false, isDone: true };
  if (cc === 'failure') return { icon: '❌', label: 'FAIL', isFail: true, isDone: true };
  if (cc === 'timed_out') return { icon: '⏱️', label: 'TIMEOUT', isFail: true, isDone: true };
  if (cc === 'cancelled') return { icon: '⚪', label: 'CANCELLED', isFail: false, isDone: true };
  if (cc === 'skipped') return { icon: '⏭️', label: 'SKIPPED', isFail: false, isDone: true };
  if (cc === 'action_required') return { icon: '⚠️', label: 'CẦN DUYỆT', isFail: true, isDone: true };
  return { icon: 'ℹ️', label: (cc || st || 'UNKNOWN').toUpperCase(), isFail: false, isDone: st === 'completed' };
}

export function formatDuration(startedAt, updatedAt) {
  if (!startedAt || !updatedAt) return '';
  const start = Date.parse(startedAt);
  const end = Date.parse(updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

function formatVnTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatRelativeTime(iso) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s trước`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}p trước`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}g trước`;
  return `${Math.floor(hr / 24)} ngày trước`;
}

/** Xóa mã màu ANSI + timestamp đầu dòng log GitHub Actions và rút gọn phần lỗi nổi bật nhất. */
export function cleanActionLogTail(rawLog, maxChars = MAX_LOG_CHARS) {
  const stripped = String(rawLog || '')
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s?/gm, '');

  const lines = stripped
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !/^##\[(group|endgroup)\]/i.test(l.trim()));

  if (lines.length === 0) return '';

  // Ưu tiên gom quanh các dòng báo lỗi (##[error], Error:, FAIL, Exception, exited with code)
  const errIndices = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/##\[error\]|\b(error|failed|fatal|exception|err!|exited with code [1-9])\b|^\s*✘|^\s*✖|^\s*FAIL\b/i.test(lines[i])) {
      errIndices.push(i);
    }
  }

  let selected;
  if (errIndices.length > 0) {
    const start = Math.max(0, errIndices[Math.max(0, errIndices.length - 8)] - 2);
    const end = Math.min(lines.length, errIndices[errIndices.length - 1] + 6);
    selected = lines.slice(start, end);
    // Nếu còn chỗ và cuối log có thêm thông tin tổng kết, nối đuôi cuối
    if (end < lines.length) {
      selected = [...selected, '...', ...lines.slice(Math.max(end, lines.length - 8))];
    }
  } else {
    selected = lines.slice(-28);
  }

  let text = selected.join('\n').replace(/##\[error\]/gi, '❌ ').trim();
  if (text.length > maxChars) {
    text = `… (đã rút gọn)\n${text.slice(-(maxChars - 20))}`;
  }
  return text;
}

function buildGithubHeaders(env, accept = 'application/vnd.github+json') {
  const headers = {
    Accept: accept,
    'User-Agent': 'bot-prj-github-actions',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const token = String(env?.GITHUB_TOKEN || '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function githubApiJson(env, path, options = {}, fetcher = fetchWithTimeout) {
  const url = path.startsWith('http') ? path : `https://api.github.com${path}`;
  const res = await fetcher(
    url,
    {
      method: options.method || 'GET',
      headers: {
        ...buildGithubHeaders(env),
        ...(options.body ? { 'content-type': 'application/json' } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    },
    options.timeoutMs || 15000
  );
  if (res.status === 204 || res.status === 201) {
    const txt = await res.text().catch(() => '');
    return { ok: true, status: res.status, data: txt ? JSON.parse(txt) : {} };
  }
  const data = await res.json().catch(() => ({}));
  return {
    ok: res.ok,
    status: res.status,
    data,
    error: res.ok ? null : data?.message || `GitHub API HTTP ${res.status}`
  };
}

export async function fetchRunJobs(env, fullRepo, runId, fetcher = fetchWithTimeout) {
  const res = await githubApiJson(env, `/repos/${fullRepo}/actions/runs/${runId}/jobs?per_page=30`, {}, fetcher);
  if (!res.ok) return { ok: false, jobs: [], error: res.error };
  return { ok: true, jobs: Array.isArray(res.data?.jobs) ? res.data.jobs : [] };
}

export async function fetchJobLogTail(env, fullRepo, jobId, fetcher = fetchWithTimeout) {
  const token = String(env?.GITHUB_TOKEN || '').trim();
  if (!token) {
    return { ok: false, error: 'Chưa cấu hình GITHUB_TOKEN trên bot-prj nên chưa tải được raw log chi tiết.' };
  }
  try {
    const res = await fetcher(
      `https://api.github.com/repos/${fullRepo}/actions/jobs/${jobId}/logs`,
      { method: 'GET', headers: buildGithubHeaders(env), redirect: 'follow' },
      20000
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${errText.slice(0, 120) || 'Không tải được log'}` };
    }
    const raw = await res.text();
    const cleaned = cleanActionLogTail(raw);
    return { ok: true, log: cleaned || '(Log trống)' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function summarizeFailedSteps(jobs = []) {
  const failedJobs = [];
  for (const job of jobs) {
    const meta = getRunStatusMeta(job.status, job.conclusion);
    if (!meta.isFail) continue;
    const badSteps = (job.steps || [])
      .filter((s) => getRunStatusMeta(s.status, s.conclusion).isFail)
      .map((s) => s.name)
      .filter(Boolean);
    failedJobs.push({
      id: job.id,
      name: job.name || `Job #${job.id}`,
      htmlUrl: job.html_url || '',
      failedSteps: badSteps
    });
  }
  return failedJobs;
}

export function formatWorkflowRunAlert(payload, { jobs = [], logTail = '' } = {}, env = {}) {
  const run = payload?.workflow_run || {};
  const repoFull = payload?.repository?.full_name || run?.repository?.full_name || 'unknown/repo';
  const repoShort = shortRepoKey(repoFull, env);
  const workflowName = run.name || payload?.workflow?.name || 'Workflow';
  const runNum = run.run_number ? `#${run.run_number}` : '';
  const branch = run.head_branch || 'unknown';
  const sha = String(run.head_sha || '').slice(0, 7);
  const commitTitle = String(run.head_commit?.message || run.display_title || '').split('\n')[0].trim().slice(0, 100);
  const actor = run.triggering_actor?.login || run.actor?.login || payload?.sender?.login || 'unknown';
  const meta = getRunStatusMeta(run.status, run.conclusion);
  const duration = formatDuration(run.run_started_at || run.created_at, run.updated_at);
  const timeStr = formatVnTime(run.updated_at || run.created_at);

  const lines = [
    `${meta.icon} <b>[GitHub Actions · ${meta.label}] ${escapeHtml(repoShort)}</b>`,
    '',
    `⚙️ <b>Workflow:</b> <b>${escapeHtml(workflowName)}</b> ${escapeHtml(runNum)}`,
    `🌿 <b>Branch:</b> <code>${escapeHtml(branch)}</code>${sha ? ` · <code>${escapeHtml(sha)}</code>` : ''}`
  ];
  if (commitTitle) lines.push(`💬 <b>Commit:</b> ${escapeHtml(commitTitle)}`);
  lines.push(`👤 <b>Người chạy:</b> ${escapeHtml(actor)}${duration ? ` · ⏱️ <code>${escapeHtml(duration)}</code>` : ''}`);

  const failedJobs = summarizeFailedSteps(jobs);
  if (failedJobs.length > 0) {
    lines.push('');
    lines.push('🔎 <b>Job / bước bị lỗi:</b>');
    for (const fj of failedJobs.slice(0, 5)) {
      const stepPart = fj.failedSteps.length ? ` → <code>${escapeHtml(fj.failedSteps.slice(0, 3).join(', '))}</code>` : '';
      lines.push(`• ❌ <b>${escapeHtml(fj.name)}</b>${stepPart}`);
    }
  }

  if (logTail) {
    lines.push('');
    lines.push('📄 <b>Trích đoạn log lỗi:</b>');
    lines.push(`<pre>${escapeHtml(logTail)}</pre>`);
  }

  lines.push('');
  lines.push(`🕒 <b>Hoàn tất lúc:</b> <code>${escapeHtml(timeStr)}</code>`);

  let text = lines.join('\n');
  if (text.length > MAX_TELEGRAM_CHARS) {
    text = `${text.slice(0, MAX_TELEGRAM_CHARS - 24)}\n… (đã rút gọn)`;
  }

  const buttons = [];
  const row1 = [];
  if (run.id) {
    row1.push({ text: '🔍 Xem jobs', callback_data: `gha:run:${repoShort}:${run.id}`.slice(0, 64) });
  }
  if (meta.isFail && failedJobs[0]?.id) {
    row1.push({ text: '📄 Xem log lỗi', callback_data: `gha:log:${repoShort}:${failedJobs[0].id}`.slice(0, 64) });
  }
  if (row1.length) buttons.push(row1);

  const row2 = [];
  if (meta.isFail && run.id) {
    row2.push({ text: '🔄 Chạy lại (Re-run)', callback_data: `gha:rerun:${repoShort}:${run.id}`.slice(0, 64) });
  }
  if (run.html_url) {
    row2.push({ text: '🔗 Mở GitHub', url: run.html_url });
  }
  if (row2.length) buttons.push(row2);

  return {
    meta,
    text,
    replyMarkup: buttons.length ? { inline_keyboard: buttons } : undefined
  };
}

/** Xử lý webhook `x-github-event: workflow_run` gửi về `/webhook/github`. */
export async function handleWorkflowRunWebhook(env, payload, jsonResponse, fetcher = fetchWithTimeout) {
  const action = String(payload?.action || '').toLowerCase();
  const run = payload?.workflow_run;
  if (!run) return jsonResponse({ ok: true, ignored: true, reason: 'missing workflow_run' });

  // Chỉ báo khi chạy xong để tránh spam 3 tin/build (requested, in_progress, completed).
  if (action !== 'completed') {
    return jsonResponse({ ok: true, ignored: true, reason: `action=${action}` });
  }

  // Bỏ qua run bị skipped trừ khi muốn bật
  if (String(run.conclusion || '').toLowerCase() === 'skipped') {
    return jsonResponse({ ok: true, ignored: true, reason: 'conclusion=skipped' });
  }

  const adminIds = getAdminChatIds(env);
  if (adminIds.length === 0) {
    return jsonResponse({ ok: false, error: 'No ADMIN_CHAT_IDS configured' }, 500);
  }

  const repoFull = payload?.repository?.full_name || run?.repository?.full_name || '';
  const meta = getRunStatusMeta(run.status, run.conclusion);
  let jobs = [];
  let logTail = '';

  if (meta.isFail && repoFull && run.id) {
    const jobRes = await fetchRunJobs(env, repoFull, run.id, fetcher);
    if (jobRes.ok) {
      jobs = jobRes.jobs;
      const firstFailed = summarizeFailedSteps(jobs)[0];
      if (firstFailed?.id && env?.GITHUB_TOKEN) {
        const logRes = await fetchJobLogTail(env, repoFull, firstFailed.id, fetcher);
        if (logRes.ok) logTail = logRes.log;
      }
    }
  }

  const { text, replyMarkup } = formatWorkflowRunAlert(payload, { jobs, logTail }, env);
  const extra = {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(replyMarkup ? { reply_markup: replyMarkup } : {})
  };
  await Promise.all(adminIds.map((chatId) => sendMessage(env, chatId, text, extra)));
  return jsonResponse({ ok: true, event: 'workflow_run', conclusion: run.conclusion, sentTo: adminIds.length });
}

// ----------------------------------------------------
// Interactive Telegram Commands: /actions, /ci, gha:*
// ----------------------------------------------------
function isAdmin(env, chatId) {
  return getAdminChatIds(env).includes(String(chatId));
}

async function buildDashboardView(env, fetcher = fetchWithTimeout) {
  const repos = getWatchedRepos(env);
  const results = await Promise.all(
    repos.map(async (fullRepo) => {
      const res = await githubApiJson(env, `/repos/${fullRepo}/actions/runs?per_page=1`, {}, fetcher);
      const latest = res.ok ? res.data?.workflow_runs?.[0] || null : null;
      return { fullRepo, short: shortRepoKey(fullRepo, env), latest, error: res.error };
    })
  );

  const lines = ['⚙️ <b>GitHub Actions · Trạng thái build mới nhất</b>', ''];
  const repoButtons = [];

  for (const item of results) {
    if (item.latest) {
      const r = item.latest;
      const meta = getRunStatusMeta(r.status, r.conclusion);
      const dur = formatDuration(r.run_started_at || r.created_at, r.updated_at);
      const rel = formatRelativeTime(r.updated_at || r.created_at);
      const wf = String(r.name || 'Workflow').slice(0, 28);
      const extra = [r.head_branch, dur, rel].filter(Boolean).join(' · ');
      lines.push(`${meta.icon} <b>${escapeHtml(item.short)}</b> · ${escapeHtml(wf)} <i>(${escapeHtml(extra)})</i>`);
      repoButtons.push({
        text: `${meta.icon} ${item.short}`,
        callback_data: `gha:repo:${item.short}`.slice(0, 64)
      });
    } else if (item.error) {
      const hint = /404|not found/i.test(item.error) ? 'private/không có quyền' : item.error.slice(0, 32);
      lines.push(`▫️ <b>${escapeHtml(item.short)}</b> · <i>${escapeHtml(hint)}</i>`);
      repoButtons.push({
        text: `▫️ ${item.short}`,
        callback_data: `gha:repo:${item.short}`.slice(0, 64)
      });
    } else {
      lines.push(`➖ <b>${escapeHtml(item.short)}</b> · <i>chưa có lần chạy nào</i>`);
    }
  }

  lines.push('');
  lines.push('<i>Bấm tên repo bên dưới để xem chi tiết từng lần build &amp; log lỗi, hoặc gõ</i> <code>/actions &lt;tên-repo&gt;</code>.');
  if (!env?.GITHUB_TOKEN) {
    lines.push('<i>⚠️ Chưa gắn GITHUB_TOKEN: repo private &amp; tải raw log lỗi sẽ bị hạn chế.</i>');
  }

  const inline_keyboard = [];
  for (let i = 0; i < repoButtons.length; i += 2) {
    inline_keyboard.push(repoButtons.slice(i, i + 2));
  }
  inline_keyboard.push([{ text: '🔄 Làm mới', callback_data: 'gha:home' }]);

  return { text: lines.join('\n').slice(0, MAX_TELEGRAM_CHARS), reply_markup: { inline_keyboard } };
}

async function buildRepoRunsView(env, fullRepo, fetcher = fetchWithTimeout) {
  const short = shortRepoKey(fullRepo, env);
  const res = await githubApiJson(env, `/repos/${fullRepo}/actions/runs?per_page=6`, {}, fetcher);
  if (!res.ok) {
    return {
      text: `❌ Không lấy được lịch sử Actions của <code>${escapeHtml(fullRepo)}</code>:\n<code>${escapeHtml(res.error)}</code>`,
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Tất cả repo', callback_data: 'gha:home' }]] }
    };
  }
  const runs = Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [];
  const lines = [`⚙️ <b>GitHub Actions · ${escapeHtml(short)}</b>`, ''];

  if (runs.length === 0) {
    lines.push('<i>Chưa có lượt chạy GitHub Actions nào trong repo này.</i>');
  }

  const inline_keyboard = [];
  runs.forEach((r, idx) => {
    const meta = getRunStatusMeta(r.status, r.conclusion);
    const dur = formatDuration(r.run_started_at || r.created_at, r.updated_at);
    const rel = formatRelativeTime(r.updated_at || r.created_at);
    const title = String(r.display_title || r.head_commit?.message || '').split('\n')[0].trim().slice(0, 60);
    lines.push(
      `<b>${idx + 1}.</b> ${meta.icon} <b>${escapeHtml(r.name || 'Workflow')}</b> #${r.run_number || ''} · <code>${escapeHtml(r.head_branch || '?')}</code>`
    );
    if (title) lines.push(`   <i>${escapeHtml(title)}</i>`);
    lines.push(`   ⏱️ ${escapeHtml(dur || '—')} · ${escapeHtml(rel || formatVnTime(r.updated_at))}`);
    lines.push('');

    const btnLabel = `${idx + 1}. ${meta.icon} ${String(r.name || 'Run').slice(0, 22)} #${r.run_number || ''}`;
    inline_keyboard.push([{ text: btnLabel, callback_data: `gha:run:${short}:${r.id}`.slice(0, 64) }]);
  });

  inline_keyboard.push([
    { text: '🔄 Làm mới', callback_data: `gha:repo:${short}`.slice(0, 64) },
    { text: '⬅️ Tất cả repo', callback_data: 'gha:home' }
  ]);

  return { text: lines.join('\n').trim().slice(0, MAX_TELEGRAM_CHARS), reply_markup: { inline_keyboard } };
}

async function buildRunDetailView(env, fullRepo, runId, fetcher = fetchWithTimeout) {
  const short = shortRepoKey(fullRepo, env);
  const [runRes, jobsRes] = await Promise.all([
    githubApiJson(env, `/repos/${fullRepo}/actions/runs/${runId}`, {}, fetcher),
    fetchRunJobs(env, fullRepo, runId, fetcher)
  ]);

  if (!runRes.ok) {
    return {
      text: `❌ Không đọc được run <code>#${escapeHtml(runId)}</code> (${escapeHtml(short)}): <code>${escapeHtml(runRes.error)}</code>`,
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Quay lại', callback_data: `gha:repo:${short}`.slice(0, 64) }]] }
    };
  }

  const run = runRes.data;
  const meta = getRunStatusMeta(run.status, run.conclusion);
  const dur = formatDuration(run.run_started_at || run.created_at, run.updated_at);
  const sha = String(run.head_sha || '').slice(0, 7);
  const title = String(run.display_title || run.head_commit?.message || '').split('\n')[0].trim().slice(0, 100);

  const lines = [
    `${meta.icon} <b>${escapeHtml(short)} · ${escapeHtml(run.name || 'Workflow')} #${run.run_number || ''}</b>`,
    '',
    `📌 <b>Trạng thái:</b> <b>${meta.label}</b>${dur ? ` · ⏱️ <code>${escapeHtml(dur)}</code>` : ''}`,
    `🌿 <b>Branch:</b> <code>${escapeHtml(run.head_branch || '?')}</code>${sha ? ` · <code>${escapeHtml(sha)}</code>` : ''}`,
    title ? `💬 <b>Commit:</b> ${escapeHtml(title)}` : '',
    `🕒 <b>Cập nhật:</b> <code>${escapeHtml(formatVnTime(run.updated_at || run.created_at))}</code>`
  ].filter(Boolean);

  const jobs = jobsRes.jobs || [];
  const inline_keyboard = [];

  if (jobs.length > 0) {
    lines.push('', '📋 <b>Chi tiết Jobs:</b>');
    for (const job of jobs.slice(0, 8)) {
      const jm = getRunStatusMeta(job.status, job.conclusion);
      const jDur = formatDuration(job.started_at, job.completed_at);
      lines.push(`• ${jm.icon} <b>${escapeHtml(job.name)}</b>${jDur ? ` <i>(${escapeHtml(jDur)})</i>` : ''}`);
      const badSteps = (job.steps || []).filter((s) => getRunStatusMeta(s.status, s.conclusion).isFail);
      for (const st of badSteps.slice(0, 3)) {
        lines.push(`   ↳ ❌ <code>${escapeHtml(st.name)}</code>`);
      }
      if (jm.isFail) {
        inline_keyboard.push([
          { text: `📄 Xem log lỗi: ${String(job.name).slice(0, 24)}`, callback_data: `gha:log:${short}:${job.id}`.slice(0, 64) }
        ]);
      }
    }
  } else if (jobsRes.error) {
    lines.push('', `⚠️ Không đọc được danh sách jobs: <code>${escapeHtml(jobsRes.error)}</code>`);
  }

  const actionRow = [];
  if (meta.isFail) {
    actionRow.push({ text: '🔄 Chạy lại failed jobs', callback_data: `gha:rerun:${short}:${run.id}`.slice(0, 64) });
  }
  if (run.html_url) {
    actionRow.push({ text: '🔗 Mở GitHub', url: run.html_url });
  }
  if (actionRow.length) inline_keyboard.push(actionRow);

  inline_keyboard.push([
    { text: '🔄 Làm mới', callback_data: `gha:run:${short}:${run.id}`.slice(0, 64) },
    { text: `⬅️ ${short}`, callback_data: `gha:repo:${short}`.slice(0, 64) }
  ]);

  return { text: lines.join('\n').slice(0, MAX_TELEGRAM_CHARS), reply_markup: { inline_keyboard } };
}

export async function handleActionsCommand(env, chatId, arg = '', fetcher = fetchWithTimeout) {
  if (!isAdmin(env, chatId)) {
    return sendMessage(env, chatId, '⛔ Chỉ quản trị viên mới được xem GitHub Actions.');
  }

  const trimmed = String(arg || '').trim();
  const statusMsg = await sendMessage(
    env,
    chatId,
    trimmed ? `⏳ Đang tải GitHub Actions của <code>${escapeHtml(trimmed)}</code>...` : '⏳ Đang kiểm tra trạng thái GitHub Actions các dự án...',
    { parse_mode: 'HTML' }
  );

  let view;
  if (!trimmed) {
    view = await buildDashboardView(env, fetcher);
  } else {
    const fullRepo = normalizeRepoName(trimmed.split(/\s+/)[0], env);
    if (!fullRepo) {
      view = {
        text: '⚠️ Tên repo không hợp lệ. Ví dụ: <code>/actions check-in-love</code> hoặc <code>/actions aiThss/finance</code>.',
        reply_markup: { inline_keyboard: [[{ text: '📋 Xem tất cả repo', callback_data: 'gha:home' }]] }
      };
    } else {
      view = await buildRepoRunsView(env, fullRepo, fetcher);
    }
  }

  return editMessageText(env, chatId, statusMsg.message_id, view.text, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: view.reply_markup
  });
}

export async function handleActionsCallback(env, cb, fetcher = fetchWithTimeout) {
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  if (!isAdmin(env, chatId)) {
    return answerCallbackQuery(env, cb.id, '⛔ Không có quyền thực hiện.', { show_alert: true });
  }

  const data = String(cb.data || '');
  const parts = data.split(':');
  const action = parts[1];

  if (action === 'home') {
    await answerCallbackQuery(env, cb.id, '🔄 Đang cập nhật...');
    const view = await buildDashboardView(env, fetcher);
    return editMessageText(env, chatId, messageId, view.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: view.reply_markup
    }).catch(() => {});
  }

  if (action === 'repo' && parts[2]) {
    const fullRepo = normalizeRepoName(parts[2], env);
    if (!fullRepo) return answerCallbackQuery(env, cb.id, 'Repo không hợp lệ.', { show_alert: true });
    await answerCallbackQuery(env, cb.id, `Đang tải ${parts[2]}...`);
    const view = await buildRepoRunsView(env, fullRepo, fetcher);
    return editMessageText(env, chatId, messageId, view.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: view.reply_markup
    }).catch(() => {});
  }

  if (action === 'run' && parts[2] && /^\d+$/.test(parts[3] || '')) {
    const fullRepo = normalizeRepoName(parts[2], env);
    if (!fullRepo) return answerCallbackQuery(env, cb.id, 'Repo không hợp lệ.', { show_alert: true });
    await answerCallbackQuery(env, cb.id, 'Đang tải chi tiết jobs...');
    const view = await buildRunDetailView(env, fullRepo, parts[3], fetcher);
    return editMessageText(env, chatId, messageId, view.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: view.reply_markup
    }).catch(() => {});
  }

  if (action === 'log' && parts[2] && /^\d+$/.test(parts[3] || '')) {
    const fullRepo = normalizeRepoName(parts[2], env);
    const jobId = parts[3];
    if (!fullRepo) return answerCallbackQuery(env, cb.id, 'Repo không hợp lệ.', { show_alert: true });
    await answerCallbackQuery(env, cb.id, '📄 Đang tải log lỗi...');
    const logRes = await fetchJobLogTail(env, fullRepo, jobId, fetcher);
    const short = shortRepoKey(fullRepo, env);
    const text = logRes.ok
      ? `📄 <b>Log lỗi · ${escapeHtml(short)} (Job #${escapeHtml(jobId)})</b>\n\n<pre>${escapeHtml(logRes.log)}</pre>`
      : `❌ <b>Không tải được log Job #${escapeHtml(jobId)} (${escapeHtml(short)})</b>\n<code>${escapeHtml(logRes.error)}</code>`;
    return sendMessage(env, chatId, text.slice(0, MAX_TELEGRAM_CHARS), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[
          { text: `⬅️ Lịch sử ${short}`, callback_data: `gha:repo:${short}`.slice(0, 64) },
          { text: '🔗 Mở Actions', url: `https://github.com/${fullRepo}/actions` }
        ]]
      }
    });
  }

  if (action === 'rerun' && parts[2] && /^\d+$/.test(parts[3] || '')) {
    const fullRepo = normalizeRepoName(parts[2], env);
    const runId = parts[3];
    if (!fullRepo) return answerCallbackQuery(env, cb.id, 'Repo không hợp lệ.', { show_alert: true });
    if (!env?.GITHUB_TOKEN) {
      return answerCallbackQuery(env, cb.id, '⚠️ Cần GITHUB_TOKEN trên bot-prj để chạy lại workflow.', { show_alert: true });
    }
    let res = await githubApiJson(env, `/repos/${fullRepo}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' }, fetcher);
    if (!res.ok && res.status === 403) {
      return answerCallbackQuery(env, cb.id, '❌ Token thiếu quyền workflow/actions:write.', { show_alert: true });
    }
    if (!res.ok) {
      res = await githubApiJson(env, `/repos/${fullRepo}/actions/runs/${runId}/rerun`, { method: 'POST' }, fetcher);
    }
    if (!res.ok) {
      return answerCallbackQuery(env, cb.id, `❌ Không chạy lại được: ${res.error}`, { show_alert: true });
    }
    await answerCallbackQuery(env, cb.id, '🔄 Đã kích hoạt chạy lại workflow!', { show_alert: true });
    const view = await buildRunDetailView(env, fullRepo, runId, fetcher);
    return editMessageText(env, chatId, messageId, view.text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: view.reply_markup
    }).catch(() => {});
  }

  return answerCallbackQuery(env, cb.id);
}
