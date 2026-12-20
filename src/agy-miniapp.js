import { getAdminChatIds } from './telegram.js';
import {
  bridgeFetch,
  cacheJobSnapshot,
  fetchModelsList,
  getCachedJob,
  groupModelsByFamily,
  loadCachedJobs,
  loadState,
  normalizeAccountId,
  parseQuotaSummary,
  resolveModelAndEffort,
  saveState,
  uploadAttachmentToBridge
} from './agy.js';
import { extractInteractiveQuestions } from './agy-questions.js';

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function htmlRes(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function safeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i += 1) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

async function hmacSha256Raw(keyBytes, dataStr) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(dataStr));
  return new Uint8Array(sig);
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyTelegramMiniAppInitData(initData, env) {
  const botToken = String(env.BOT_TOKEN || '').trim();
  if (!initData || !botToken) return { ok: false, error: 'Thiếu xác thực Telegram Mini App' };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, error: 'Thiếu chữ ký Telegram' };

  const entries = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    entries.push([k, v]);
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = await hmacSha256Raw(new TextEncoder().encode('WebAppData'), botToken);
  const computed = bytesToHex(await hmacSha256Raw(secretKey, dataCheckString));
  if (!safeEqual(computed, hash.toLowerCase())) {
    return { ok: false, error: 'Chữ ký Telegram không hợp lệ' };
  }

  const authDate = Number.parseInt(params.get('auth_date') || '0', 10);
  if (!authDate || Math.floor(Date.now() / 1000) - authDate > 86400) {
    return { ok: false, error: 'Phiên Mini App đã hết hạn, vui lòng mở lại từ Telegram' };
  }

  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    user = null;
  }
  const userId = String(user?.id || '');
  const admins = getAdminChatIds(env);
  if (!userId || !admins.includes(userId)) {
    return { ok: false, error: `Tài khoản Telegram (${userId || '?'}) không có quyền quản trị` };
  }

  return { ok: true, chatId: userId, user };
}

async function authorizeMiniApp(request, env) {
  const initData = String(request.headers.get('x-telegram-init-data') || '').trim();
  if (initData) return verifyTelegramMiniAppInitData(initData, env);

  const secret = String(env.VPS_AUTH_SECRET || '').trim();
  const provided = String(request.headers.get('x-internal-secret') || '').trim();
  if (secret && provided && safeEqual(provided, secret)) {
    const admins = getAdminChatIds(env);
    return { ok: true, chatId: admins[0] || 'admin', user: { id: admins[0] || 'admin', first_name: 'Admin' } };
  }

  return { ok: false, error: 'Vui lòng mở trang này từ Telegram Mini App (@control_prj_bot)' };
}

function mergeJobsLists(liveJobs = [], cachedJobs = []) {
  const byId = new Map();
  for (const item of cachedJobs) {
    if (item?.jobId) byId.set(item.jobId, item);
  }
  for (const item of liveJobs) {
    if (!item?.jobId) continue;
    const prev = byId.get(item.jobId);
    const merged = {
      ...(prev || {}),
      ...item,
      pendingQuestions: extractInteractiveQuestions(
        item.finalText || prev?.finalText || '',
        item.pendingQuestions?.length ? item.pendingQuestions : (prev?.pendingQuestions || [])
      )
    };
    byId.set(item.jobId, merged);
  }
  return [...byId.values()]
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
    .slice(0, 30);
}

export async function handleAgyMiniAppRequest(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === 'GET' && (pathname === '/agy-app' || pathname === '/agy-app/')) {
    return htmlRes(renderMiniAppHtml());
  }

  if (!pathname.startsWith('/api/agy/')) return null;

  const auth = await authorizeMiniApp(request, env);
  if (!auth.ok) return jsonRes({ ok: false, error: auth.error }, 401);
  const chatId = auth.chatId;

  // POST /api/agy/upload
  if (request.method === 'POST' && pathname === '/api/agy/upload') {
    const body = await request.json().catch(() => ({}));
    try {
      const attachment = await uploadAttachmentToBridge(env, {
        filename: String(body.filename || 'image.png').slice(0, 120),
        mimeType: String(body.mimeType || 'image/png').slice(0, 80),
        dataBase64: String(body.dataBase64 || '')
      });
      return jsonRes({ ok: true, attachment }, 201);
    } catch (err) {
      return jsonRes({ ok: false, error: err?.message || 'Không tải lên được ảnh' }, 400);
    }
  }

  // GET /api/agy/bootstrap
  if (request.method === 'GET' && pathname === '/api/agy/bootstrap') {
    const [state, cachedJobs, statusRes, jobsRes] = await Promise.all([
      loadState(env, chatId),
      loadCachedJobs(env, chatId),
      bridgeFetch(env, '/status', { method: 'GET' }, 10000).catch((e) => ({ ok: false, data: { error: e?.message } })),
      bridgeFetch(env, '/jobs?limit=25', { method: 'GET' }, 10000).catch(() => ({ ok: false, data: {} }))
    ]);

    const models = await fetchModelsList(env, state.account, false);
    const families = groupModelsByFamily(models).map((f) => ({ key: f.key, label: f.label }));
    const bridgeOnline = Boolean(statusRes?.ok && statusRes.data?.ok);
    const liveJobs = Array.isArray(jobsRes?.data?.jobs) ? jobsRes.data.jobs : [];
    const mergedJobs = mergeJobsLists(liveJobs, cachedJobs);

    for (const j of liveJobs.slice(0, 6)) {
      await cacheJobSnapshot(env, chatId, j).catch(() => {});
    }

    const activeJobs = jobsRes?.data?.activeJobs || statusRes?.data?.activeJobs || { acc1: null, acc2: null };
    return jsonRes({
      ok: true,
      bridgeOnline,
      bridgeError: bridgeOnline ? '' : (statusRes?.data?.error || 'Không kết nối được agy-bridge'),
      agyVersion: statusRes?.data?.agyVersion || '?',
      host: statusRes?.data?.host || null,
      accounts: statusRes?.data?.accounts || null,
      projects: Array.isArray(statusRes?.data?.projects) ? statusRes.data.projects : [],
      models: families,
      state,
      activeJobs,
      jobs: mergedJobs
    });
  }

  // GET /api/agy/jobs
  if (request.method === 'GET' && pathname === '/api/agy/jobs') {
    const [state, cachedJobs, jobsRes] = await Promise.all([
      loadState(env, chatId),
      loadCachedJobs(env, chatId),
      bridgeFetch(env, '/jobs?limit=25', { method: 'GET' }, 9000).catch((e) => ({ ok: false, data: { error: e?.message } }))
    ]);
    const bridgeOnline = Boolean(jobsRes?.ok && jobsRes.data?.ok);
    const liveJobs = Array.isArray(jobsRes?.data?.jobs) ? jobsRes.data.jobs : [];
    const activeJobs = jobsRes?.data?.activeJobs || { acc1: null, acc2: null };

    const statePatch = { perAccount: {} };
    let hasPatch = false;
    for (const j of liveJobs.slice(0, 6)) {
      await cacheJobSnapshot(env, chatId, j).catch(() => {});
      if (j.account && j.conversationId && state.perAccount[j.account]?.conversationId !== j.conversationId) {
        if (j.status === 'done' || j.status === 'running') {
          statePatch.perAccount[j.account] = {
            ...(statePatch.perAccount[j.account] || {}),
            conversationId: j.conversationId,
            activeJobId: j.status === 'running' ? j.jobId : ''
          };
          hasPatch = true;
        }
      }
    }
    if (hasPatch) await saveState(env, chatId, statePatch).catch(() => {});

    return jsonRes({
      ok: true,
      bridgeOnline,
      activeJobs,
      jobs: mergeJobsLists(liveJobs, cachedJobs),
      serverTime: Date.now()
    });
  }

  // GET /api/agy/jobs/:id
  const jobGetMatch = pathname.match(/^\/api\/agy\/jobs\/([a-f0-9]{12})$/);
  if (request.method === 'GET' && jobGetMatch) {
    const jobId = jobGetMatch[1];
    const poll = await bridgeFetch(env, `/jobs/${jobId}`, { method: 'GET' }, 9000).catch(() => null);
    if (poll?.ok && poll.data?.job) {
      const enriched = {
        ...poll.data.job,
        pendingQuestions: extractInteractiveQuestions(poll.data.job.finalText, poll.data.job.pendingQuestions)
      };
      await cacheJobSnapshot(env, chatId, enriched).catch(() => {});
      return jsonRes({ ok: true, fromCache: false, job: enriched });
    }
    const cached = await getCachedJob(env, jobId);
    if (cached) {
      return jsonRes({ ok: true, fromCache: true, job: cached });
    }
    return jsonRes({ ok: false, error: 'Không tìm thấy tác vụ' }, 404);
  }

  // POST /api/agy/jobs
  if (request.method === 'POST' && pathname === '/api/agy/jobs') {
    const body = await request.json().catch(() => ({}));
    const prompt = String(body.prompt || '').trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!prompt && attachments.length === 0) {
      return jsonRes({ ok: false, error: 'Thiếu nội dung yêu cầu hoặc ảnh đính kèm.' }, 400);
    }

    const state = await loadState(env, chatId);
    const account = normalizeAccountId(body.account, state.account);
    const slot = state.perAccount[account];
    const project = body.project !== undefined ? String(body.project || '').trim() : slot.project;
    const mode = body.mode || slot.mode;
    const modelKey = body.model !== undefined ? String(body.model || '').trim() : slot.model;
    const effortKey = body.effort !== undefined ? String(body.effort || '').trim() : slot.effort;
    const conversationId = body.newSession
      ? ''
      : (body.conversationId !== undefined ? String(body.conversationId || '').trim() : slot.conversationId);

    const models = modelKey ? await fetchModelsList(env, account, false) : [];
    const resolved = resolveModelAndEffort(modelKey, effortKey, models.length ? models : undefined);

    const startRes = await bridgeFetch(
      env,
      '/jobs',
      {
        method: 'POST',
        body: JSON.stringify({
          account,
          prompt: prompt || 'Hãy xem và phân tích ảnh đính kèm.',
          project,
          conversationId,
          mode,
          model: resolved.model || undefined,
          effort: resolved.effort || undefined,
          ...(attachments.length > 0 ? { attachments } : {})
        })
      },
      15000
    ).catch((e) => ({ ok: false, status: 502, data: { error: e?.message || 'Bridge offline' } }));

    if (!startRes.ok || !startRes.data?.job) {
      return jsonRes(
        {
          ok: false,
          error: startRes.data?.error || `HTTP ${startRes.status}`,
          activeJob: startRes.data?.activeJob || null,
          activeJobs: startRes.data?.activeJobs || null,
          freeAccount: startRes.data?.freeAccount || null
        },
        startRes.status || 502
      );
    }

    const job = startRes.data.job;
    await saveState(env, chatId, {
      perAccount: {
        [account]: {
          project,
          mode,
          model: modelKey,
          effort: effortKey,
          conversationId,
          activeJobId: job.jobId
        }
      }
    });
    await cacheJobSnapshot(env, chatId, job);

    return jsonRes({ ok: true, job, activeJobs: startRes.data.activeJobs || null }, 202);
  }

  // POST /api/agy/jobs/:id/cancel
  const jobCancelMatch = pathname.match(/^\/api\/agy\/jobs\/([a-f0-9]{12})\/cancel$/);
  if (request.method === 'POST' && jobCancelMatch) {
    const jobId = jobCancelMatch[1];
    const res = await bridgeFetch(env, `/jobs/${jobId}/cancel`, { method: 'POST' }, 8000).catch((e) => ({
      ok: false,
      status: 502,
      data: { error: e?.message || 'Bridge offline' }
    }));
    if (res.ok && res.data?.job) {
      const acc = res.data.job.account;
      if (acc) await saveState(env, chatId, { perAccount: { [acc]: { activeJobId: '' } } }).catch(() => {});
      await cacheJobSnapshot(env, chatId, res.data.job).catch(() => {});
    }
    return jsonRes(res.data || { ok: res.ok }, res.ok ? 200 : (res.status || 502));
  }

  // POST /api/agy/config
  if (request.method === 'POST' && pathname === '/api/agy/config') {
    const body = await request.json().catch(() => ({}));
    const state = await loadState(env, chatId);
    const account = normalizeAccountId(body.account, state.account);
    const curSlot = state.perAccount[account];
    const patchSlot = {};
    if (body.project !== undefined) {
      const nextProj = String(body.project || '').trim();
      patchSlot.project = nextProj;
      if (nextProj !== curSlot.project) patchSlot.conversationId = '';
    }
    if (body.mode !== undefined) patchSlot.mode = String(body.mode);
    if (body.model !== undefined) patchSlot.model = String(body.model);
    if (body.effort !== undefined) patchSlot.effort = String(body.effort);
    if (body.newSession) patchSlot.conversationId = '';
    if (body.conversationId !== undefined) patchSlot.conversationId = String(body.conversationId || '').trim();

    const next = await saveState(env, chatId, {
      ...(body.setDefaultAccount ? { account } : {}),
      perAccount: { [account]: patchSlot }
    });
    return jsonRes({ ok: true, state: next });
  }

  // GET /api/agy/quota
  if (request.method === 'GET' && pathname === '/api/agy/quota') {
    const res = await bridgeFetch(env, '/usage', { method: 'GET' }, 20000).catch((e) => ({
      ok: false,
      status: 502,
      data: { error: e?.message || 'Bridge offline' }
    }));
    const payload = res.data || { ok: false };
    if (res.ok && payload.ok) {
      return jsonRes({
        ...payload,
        acc1: { ...(payload.acc1 || {}), parsed: parseQuotaSummary(payload.acc1?.text || '') },
        acc2: { ...(payload.acc2 || {}), parsed: parseQuotaSummary(payload.acc2?.text || '') }
      });
    }
    return jsonRes(payload, res.ok ? 200 : 502);
  }

  // POST /api/agy/restart-rc
  if (request.method === 'POST' && pathname === '/api/agy/restart-rc') {
    const res = await bridgeFetch(env, '/service/restart-rc', { method: 'POST' }, 25000).catch((e) => ({
      ok: false,
      status: 502,
      data: { error: e?.message || 'Bridge offline' }
    }));
    return jsonRes(res.data || { ok: false }, res.ok ? 200 : 502);
  }

  return jsonRes({ ok: false, error: 'Not Found' }, 404);
}

export function renderMiniAppHtml() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
<title>Antigravity Live</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
  :root {
    --bg: #1c2028;
    --surface: #232832;
    --surface-2: #2b313e;
    --border: rgba(255, 255, 255, 0.09);
    --border-strong: rgba(255, 255, 255, 0.16);
    --text: #d6dbe4;
    --muted: #939cad;
    --accent: #4c8bf5;
    --accent-soft: rgba(76, 139, 245, 0.15);
    --ok: #34c77b;
    --warn: #e5a93b;
    --err: #e56b6f;
    --radius: 10px;
    --composer-h: 76px;
  }
  *, *::before, *::after {
    box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    max-width: 100%;
    overflow-x: hidden;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    font-size: 14px;
    line-height: 1.5;
  }
  button, input, select, textarea {
    font: inherit;
    color: inherit;
  }
  .app {
    width: 100%;
    max-width: 1120px;
    margin: 0 auto;
    padding: 10px 10px calc(var(--composer-h) + 20px + env(safe-area-inset-bottom, 0px));
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  /* Topbar: single minimalist row */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .brand-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--muted);
  }
  .dot.ok { background: var(--ok); }
  .dot.run { background: var(--warn); animation: pulse 1.3s infinite; }
  .dot.err { background: var(--err); }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .top-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  /* Minimal buttons */
  .btn {
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    border-radius: 8px;
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    white-space: nowrap;
    max-width: 100%;
    transition: background 0.12s, border-color 0.12s;
  }
  .btn:hover { border-color: var(--border-strong); background: var(--surface-2); }
  .btn:active { opacity: 0.85; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .btn-primary:hover { background: #2563eb; border-color: #2563eb; }
  .btn-danger {
    color: #fca5a5;
    border-color: rgba(239, 68, 68, 0.32);
    background: rgba(239, 68, 68, 0.08);
  }
  .btn-ghost {
    background: transparent;
    border-color: transparent;
    color: var(--muted);
  }
  .btn-ghost:hover { color: var(--text); background: var(--surface-2); }

  /* Single compact account tab bar */
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 4px;
    min-width: 0;
  }
  .tab-btn {
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    border-radius: 7px;
    padding: 7px 10px;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }
  .tab-btn span.t-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab-btn.active {
    background: var(--surface-2);
    border-color: var(--border-strong);
    color: var(--text);
  }

  /* Panes layout */
  .panes {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    min-width: 0;
  }
  .panes.mode-both {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  @media (max-width: 760px) {
    .panes.mode-both {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .pane {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
  }
  .pane.hidden { display: none; }

  /* Pane header */
  .pane-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
  }
  .pane-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .pane-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .pane-title {
    font-size: 13.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .status-txt {
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;
  }
  .status-txt.run { color: var(--warn); }
  .status-txt.err { color: var(--err); }
  .status-txt.ok { color: var(--ok); }
  .pane-sub {
    font-size: 11.5px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .pane-btns {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  /* Prompt collapsible card */
  .prompt-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .prompt-text {
    font-size: 13px;
    color: var(--text);
    overflow-wrap: anywhere;
    word-break: break-word;
    white-space: pre-wrap;
  }
  .prompt-text.clamped {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .prompt-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .link-toggle {
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font-size: 11.5px;
    cursor: pointer;
  }

  /* Collapsible steps toggle (collapsed by default) */
  .steps-wrap {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .steps-toggle {
    width: 100%;
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 8px;
    padding: 7px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    text-align: left;
    min-width: 0;
  }
  .steps-toggle:hover { border-color: var(--border-strong); }
  .steps-summary {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }
  .steps-summary-text {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .steps-caret {
    font-size: 11px;
    color: var(--muted);
    flex-shrink: 0;
  }
  .steps-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 240px;
    overflow-y: auto;
    padding: 4px 0 0;
    min-width: 0;
  }
  .steps-list.hidden { display: none; }
  .step-row {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 8px;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    min-width: 0;
  }
  .step-label {
    min-width: 0;
    flex: 1;
    color: var(--text);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .step-time {
    font-size: 10.5px;
    color: var(--muted);
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* Error bar */
  .err-bar {
    background: rgba(239, 68, 68, 0.08);
    border: 1px solid rgba(239, 68, 68, 0.28);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12.5px;
    color: #fca5a5;
    overflow-wrap: anywhere;
    word-break: break-word;
    white-space: pre-wrap;
    min-width: 0;
  }

  /* Output area (Hero) */
  .output-wrap {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .output-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .output-box {
    background: #1f242d;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 13.5px;
    line-height: 1.58;
    color: #d6dbe4;
    overflow-wrap: anywhere;
    word-break: break-word;
    min-width: 0;
    max-width: 100%;
  }
  .output-box p { margin: 0 0 8px; }
  .output-box p:last-child { margin-bottom: 0; }
  .output-box a { color: #7bb0ff; text-decoration: underline; overflow-wrap: anywhere; }
  .output-box code {
    background: var(--surface-2);
    border-radius: 4px;
    padding: 1px 5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .output-box pre {
    background: #181c23;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
    margin: 8px 0;
    max-width: 100%;
    overflow-x: auto;
    font-size: 12px;
    line-height: 1.45;
  }
  .output-box pre code {
    background: none;
    padding: 0;
    white-space: pre;
    overflow-wrap: normal;
    word-break: normal;
  }

  /* Questions */
  .q-box {
    border: 1px solid var(--border-strong);
    background: var(--bg);
    border-radius: 8px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .q-title {
    font-size: 13px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .q-opts {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .q-opt {
    width: 100%;
    text-align: left;
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: 7px;
    padding: 8px 10px;
    font-size: 13px;
    cursor: pointer;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .q-opt:hover { border-color: var(--border-strong); background: var(--surface-2); }
  .q-opt.selected { border-color: var(--accent); background: var(--accent-soft); }

  .empty-state {
    padding: 24px 12px;
    text-align: center;
    color: var(--muted);
    font-size: 12.5px;
  }

  /* Minimalist sticky composer */
  .composer-bar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    background: rgba(28, 32, 40, 0.96);
    backdrop-filter: blur(10px);
    border-top: 1px solid var(--border);
    padding: 8px 10px calc(8px + env(safe-area-inset-bottom, 0px));
  }
  .composer-inner {
    max-width: 1120px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    position: relative;
  }
  .attach-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .attach-strip.hidden { display: none; }
  .attach-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    padding: 3px 6px 3px 4px;
    max-width: 180px;
  }
  .attach-chip img {
    width: 28px;
    height: 28px;
    object-fit: cover;
    border-radius: 4px;
    flex-shrink: 0;
  }
  .attach-name {
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .attach-rm {
    background: none;
    border: none;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 14px;
    line-height: 1;
  }
  .composer-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    min-width: 0;
  }
  .icon-btn {
    width: 34px;
    height: 34px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--muted);
    border-radius: 8px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    font-size: 14px;
  }
  .icon-btn:hover { color: var(--text); border-color: var(--border-strong); }
  .target-chip {
    height: 34px;
    padding: 0 9px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    border-radius: 8px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .composer-row textarea {
    flex: 1;
    min-width: 0;
    min-height: 34px;
    max-height: 110px;
    resize: none;
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 13.5px;
    line-height: 1.4;
    outline: none;
    overflow-y: auto;
  }
  .composer-row textarea:focus { border-color: var(--accent); }
  .send-btn {
    height: 34px;
    padding: 0 13px;
    border-radius: 8px;
    border: none;
    background: var(--accent);
    color: #fff;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
  }
  .send-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  /* Quick slash popover */
  .quick-menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    padding: 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    max-width: 100%;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    z-index: 50;
  }
  .quick-menu.hidden { display: none; }

  /* Modals */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
  }
  .modal-backdrop.hidden { display: none; }
  .modal {
    width: 100%;
    max-width: 520px;
    max-height: 86vh;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-width: 0;
  }
  .modal-head {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .modal-title { font-size: 14px; font-weight: 600; }
  .modal-body {
    padding: 12px 14px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .modal-foot {
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label { font-size: 11.5px; color: var(--muted); }
  .field select, .field input, .modal textarea.full-editor {
    width: 100%;
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    outline: none;
  }
  .modal textarea.full-editor {
    min-height: 220px;
    resize: vertical;
    line-height: 1.5;
  }
  .field select:focus, .modal textarea.full-editor:focus { border-color: var(--accent); }

  .hist-item {
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 8px;
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .hist-item:hover { border-color: var(--border-strong); }
  .hist-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .hist-prompt {
    font-size: 12.5px;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .quota-pre {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    margin: 0;
  }
  .quota-acc {
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 8px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .quota-acc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12.5px;
    font-weight: 600;
  }
  .quota-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }
  .quota-group:first-of-type { border-top: none; padding-top: 0; }
  .quota-group-name {
    font-size: 12px;
    color: var(--muted);
    font-weight: 500;
  }
  .quota-bars {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .quota-metric {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .quota-metric-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    font-size: 11.5px;
  }
  .quota-metric-label { color: var(--muted); }
  .quota-metric-val { font-weight: 600; color: var(--text); }
  .quota-track {
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
  }
  .quota-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
  }
  .quota-fill.low { background: var(--err); }
  .quota-fill.mid { background: var(--warn); }
  .quota-fill.ok { background: var(--ok); }
  .quota-reset {
    font-size: 10.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fresh-box {
    padding: 28px 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
    color: var(--muted);
    font-size: 12.5px;
  }
  .fresh-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text);
  }

  .toast {
    position: fixed;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 120;
    background: var(--surface-2);
    border: 1px solid var(--border-strong);
    color: var(--text);
    padding: 7px 14px;
    border-radius: 999px;
    font-size: 12.5px;
    max-width: calc(100vw - 24px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  }
  .toast.hidden { display: none; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <span id="connDot" class="dot"></span>
      <span class="brand-title">Antigravity Live</span>
    </div>
    <div class="top-actions">
      <button id="btnQuota" class="btn" type="button">Quota</button>
      <button id="btnHistory" class="btn" type="button">Lịch sử</button>
      <button id="btnRefresh" class="btn" type="button" title="Làm mới">↻</button>
    </div>
  </header>

  <nav class="tabs" id="tabBar">
    <button class="tab-btn active" data-view="acc1" type="button">
      <span id="dot-acc1" class="dot"></span>
      <span class="t-label">TK 1</span>
    </button>
    <button class="tab-btn" data-view="acc2" type="button">
      <span id="dot-acc2" class="dot"></span>
      <span class="t-label">TK 2</span>
    </button>
    <button class="tab-btn" data-view="both" type="button">
      <span class="t-label">2 cột</span>
    </button>
  </nav>

  <main id="panesWrap" class="panes">
    <section id="pane-acc1" class="pane"></section>
    <section id="pane-acc2" class="pane hidden"></section>
  </main>
</div>

<!-- Minimalist Sticky Composer -->
<div class="composer-bar" id="composerBar">
  <div class="composer-inner">
    <div id="quickMenu" class="quick-menu hidden">
      <button class="btn" type="button" data-cmd="/grill-me">/grill-me</button>
      <button class="btn" type="button" data-cmd="/plan">/plan</button>
      <button class="btn" type="button" data-cmd="/boost">/boost</button>
      <button class="btn" type="button" data-cmd="/goal">/goal</button>
      <button class="btn" type="button" id="btnOpenEditor">Soạn lớn</button>
      <button class="btn" type="button" id="btnClearDraft">Xóa nháp</button>
    </div>
    <div id="attachStrip" class="attach-strip hidden"></div>
    <div class="composer-row">
      <input id="imageInput" type="file" accept="image/*" multiple style="display:none">
      <button id="btnAttach" class="icon-btn" type="button" title="Đính kèm ảnh">🖼</button>
      <button id="btnQuickMenu" class="icon-btn" type="button" title="Lệnh nhanh & soạn lớn">/</button>
      <button id="btnTarget" class="target-chip" type="button" title="Đổi tài khoản nhận lệnh">TK 1</button>
      <textarea id="promptInput" rows="1" spellcheck="true" placeholder="Nhập yêu cầu hoặc dán ảnh (Ctrl+V)..."></textarea>
      <button id="btnSend" class="send-btn" type="button">Gửi</button>
    </div>
  </div>
</div>

<!-- Config Modal -->
<div id="configModal" class="modal-backdrop hidden">
  <div class="modal">
    <div class="modal-head">
      <span id="configModalTitle" class="modal-title">Cấu hình TK 1</span>
      <button class="btn btn-ghost" type="button" data-close="configModal">Đóng</button>
    </div>
    <div class="modal-body">
      <div class="field">
        <label for="cfgProject">Project</label>
        <select id="cfgProject"></select>
      </div>
      <div class="field">
        <label for="cfgModel">Model</label>
        <select id="cfgModel"></select>
      </div>
      <div class="field">
        <label for="cfgEffort">Thinking</label>
        <select id="cfgEffort">
          <option value="">Mặc định</option>
          <option value="none">None</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="xhigh">XHigh</option>
        </select>
      </div>
      <div class="field">
        <label for="cfgMode">Chế độ thực thi</label>
        <select id="cfgMode">
          <option value="auto">Auto (tự chạy)</option>
          <option value="plan">Plan (lập kế hoạch)</option>
          <option value="sandbox">Sandbox (giới hạn)</option>
        </select>
      </div>
    </div>
    <div class="modal-foot">
      <button id="btnCfgNewSession" class="btn" type="button">Phiên mới</button>
      <button id="btnCfgSave" class="btn btn-primary" type="button">Lưu</button>
    </div>
  </div>
</div>

<!-- History Modal -->
<div id="historyModal" class="modal-backdrop hidden">
  <div class="modal">
    <div class="modal-head">
      <span class="modal-title">Lịch sử tác vụ</span>
      <button class="btn btn-ghost" type="button" data-close="historyModal">Đóng</button>
    </div>
    <div id="historyBody" class="modal-body"></div>
  </div>
</div>

<!-- Quota Modal -->
<div id="quotaModal" class="modal-backdrop hidden">
  <div class="modal">
    <div class="modal-head">
      <span class="modal-title">Quota 2 tài khoản</span>
      <button class="btn btn-ghost" type="button" data-close="quotaModal">Đóng</button>
    </div>
    <div id="quotaBody" class="modal-body">
      <div class="empty-state">Đang tải quota...</div>
    </div>
    <div class="modal-foot">
      <button id="btnRestartRc" class="btn" type="button">Restart Remote Control</button>
      <button id="btnReloadQuota" class="btn btn-primary" type="button">Làm mới</button>
    </div>
  </div>
</div>

<!-- Full Editor Modal -->
<div id="editorModal" class="modal-backdrop hidden">
  <div class="modal">
    <div class="modal-head">
      <span id="editorTitle" class="modal-title">Soạn yêu cầu chi tiết</span>
      <button class="btn btn-ghost" type="button" data-close="editorModal">Đóng</button>
    </div>
    <div class="modal-body">
      <textarea id="fullPromptInput" class="full-editor" spellcheck="true" placeholder="Nhập yêu cầu dài hoặc dán ảnh trực tiếp (Ctrl+V)..."></textarea>
    </div>
    <div class="modal-foot">
      <button id="btnEditorAttach" class="btn" type="button">🖼 Thêm ảnh</button>
      <button id="btnEditorSend" class="btn btn-primary" type="button">Gửi ngay</button>
    </div>
  </div>
</div>

<div id="toast" class="toast hidden"></div>

<script>
(function () {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg) {
    try { tg.ready(); tg.expand(); } catch (e) {}
  }

  const CACHE_KEY = 'agy_mini_v2_cache';
  const DRAFT_KEY = 'agy_mini_v2_drafts';
  const VIEW_KEY = 'agy_mini_v2_view';

  const state = {
    bridgeOnline: false,
    projects: [],
    models: [],
    accounts: null,
    serverState: {
      account: 'acc1',
      perAccount: {
        acc1: { project: '', mode: 'auto', model: '', effort: '', conversationId: '' },
        acc2: { project: '', mode: 'auto', model: '', effort: '', conversationId: '' }
      }
    },
    activeJobs: { acc1: null, acc2: null },
    jobs: [],
    selectedJobId: { acc1: '', acc2: '' },
    freshSession: { acc1: true, acc2: true },
    viewMode: localStorage.getItem(VIEW_KEY) || 'acc1',
    composerTarget: 'acc1',
    drafts: { acc1: '', acc2: '', both: '' },
    attachments: [],
    openSteps: { acc1: false, acc2: false },
    openPrompt: { acc1: false, acc2: false },
    qMulti: {},
    renderSig: { acc1: '', acc2: '' },
    configAccount: 'acc1',
    sending: false
  };

  try {
    const savedDrafts = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}');
    if (savedDrafts && typeof savedDrafts === 'object') {
      state.drafts = Object.assign(state.drafts, savedDrafts);
    }
  } catch (e) {}

  const urlParams = new URLSearchParams(location.search);
  const initialJobParam = urlParams.get('job') || '';

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toTimeString().slice(0, 8);
  }

  function renderMd(md) {
    const raw = String(md || '');
    const blocks = [];
    let text = raw.replace(/\`\`\`([a-zA-Z0-9_-]*)\\n?([\\s\\S]*?)\`\`\`/g, (_, lang, code) => {
      const idx = blocks.length;
      blocks.push('<pre><code>' + esc(code.trimEnd()) + '</code></pre>');
      return '@@CODEBLOCK_' + idx + '@@';
    });
    text = esc(text);
    text = text.replace(/\`([^\`\\n]+)\`/g, '<code>$1</code>');
    text = text.replace(/\\*\\*([^\\*\\n]+)\\*\\*/g, '<strong>$1</strong>');
    text = text.replace(/(https?:\\/\\/[^\\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    text = text.replace(/\\n{2,}/g, '</p><p>').replace(/\\n/g, '<br>');
    text = '<p>' + text + '</p>';
    for (let i = 0; i < blocks.length; i += 1) {
      text = text.replace('@@CODEBLOCK_' + i + '@@', '</p>' + blocks[i] + '<p>');
    }
    return text.replace(/<p><\\/p>/g, '');
  }

  function getAuthHeaders() {
    const h = { 'content-type': 'application/json' };
    if (tg && tg.initData) h['x-telegram-init-data'] = tg.initData;
    const sec = urlParams.get('secret');
    if (sec) h['x-internal-secret'] = sec;
    return h;
  }

  async function apiFetch(path, opts) {
    const res = await fetch(path, Object.assign({ headers: getAuthHeaders() }, opts || {}));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        projects: state.projects,
        models: state.models,
        accounts: state.accounts,
        serverState: state.serverState,
        activeJobs: state.activeJobs,
        jobs: state.jobs.slice(0, 15)
      }));
    } catch (e) {}
  }

  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!c) return;
      if (Array.isArray(c.projects)) state.projects = c.projects;
      if (Array.isArray(c.models)) state.models = c.models;
      if (c.accounts) state.accounts = c.accounts;
      if (c.serverState) state.serverState = c.serverState;
      if (c.activeJobs) state.activeJobs = c.activeJobs;
      if (Array.isArray(c.jobs)) state.jobs = c.jobs;
    } catch (e) {}
  }

  function getJobForAccount(accId) {
    const active = state.activeJobs && state.activeJobs[accId];
    if (active && active.status === 'running') return active;
    if (state.freshSession && state.freshSession[accId]) return null;
    const selId = state.selectedJobId[accId];
    if (selId) {
      const found = state.jobs.find((j) => j.jobId === selId);
      if (found) return found;
    }
    return null;
  }

  function statusInfo(job) {
    if (!job) return { cls: 'ok', text: 'Rảnh' };
    if (job.status === 'running') return { cls: 'run', text: 'Đang chạy · ' + (job.elapsedSec || 0) + 's' };
    if (job.status === 'error') return { cls: 'err', text: 'Lỗi' };
    if (job.status === 'cancelled') return { cls: '', text: 'Đã dừng' };
    return { cls: 'ok', text: 'Xong · ' + (job.durationSeconds != null ? Math.round(job.durationSeconds) : (job.elapsedSec || 0)) + 's' };
  }

  function updateComposerHeight() {
    const bar = document.getElementById('composerBar');
    if (bar) document.documentElement.style.setProperty('--composer-h', bar.offsetHeight + 'px');
  }

  function syncTabs() {
    const wrap = document.getElementById('panesWrap');
    const p1 = document.getElementById('pane-acc1');
    const p2 = document.getElementById('pane-acc2');
    wrap.classList.toggle('mode-both', state.viewMode === 'both');
    p1.classList.toggle('hidden', state.viewMode === 'acc2');
    p2.classList.toggle('hidden', state.viewMode === 'acc1');

    document.querySelectorAll('#tabBar .tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.viewMode);
    });

    ['acc1', 'acc2'].forEach((accId) => {
      const job = getJobForAccount(accId);
      const st = statusInfo(job);
      const dot = document.getElementById('dot-' + accId);
      if (dot) dot.className = 'dot ' + st.cls;
    });

    const connDot = document.getElementById('connDot');
    if (connDot) connDot.className = 'dot ' + (state.bridgeOnline ? 'ok' : 'err');
  }

  function syncTargetButton() {
    const btn = document.getElementById('btnTarget');
    const labels = { acc1: 'TK 1', acc2: 'TK 2', both: 'Cả 2' };
    btn.textContent = labels[state.composerTarget] || 'TK 1';
    const inp = document.getElementById('promptInput');
    const draftVal = state.drafts[state.composerTarget] || '';
    if (inp.value !== draftVal) {
      inp.value = draftVal;
      autoResize(inp);
    }
  }

  function renderAttachments() {
    const strip = document.getElementById('attachStrip');
    if (!state.attachments.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      updateComposerHeight();
      return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = state.attachments.map((item, idx) => (
      '<div class="attach-chip">' +
        (item.preview ? '<img src="' + esc(item.preview) + '" alt="">' : '') +
        '<span class="attach-name">' + esc(item.uploading ? 'Đang tải...' : item.name) + '</span>' +
        '<button class="attach-rm" type="button" data-rm-att="' + idx + '">×</button>' +
      '</div>'
    )).join('');
    strip.querySelectorAll('[data-rm-att]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rmAtt);
        state.attachments.splice(idx, 1);
        renderAttachments();
      });
    });
    updateComposerHeight();
  }

  function renderPane(accId) {
    const el = document.getElementById('pane-' + accId);
    if (!el) return;
    const slot = (state.serverState.perAccount && state.serverState.perAccount[accId]) || {};
    const job = getJobForAccount(accId);
    const st = statusInfo(job);
    const stepsOpen = Boolean(state.openSteps[accId]);
    const promptOpen = Boolean(state.openPrompt[accId]);

    const sig = JSON.stringify({
      slot,
      fresh: Boolean(state.freshSession[accId]),
      jobId: job?.jobId || '',
      status: job?.status || '',
      elapsed: job?.elapsedSec || 0,
      toolCount: job?.toolCount || 0,
      currentTool: job?.currentTool || '',
      stepsLen: job?.steps?.length || 0,
      partialLen: job?.partialText?.length || 0,
      finalLen: job?.finalText?.length || 0,
      err: job?.error || '',
      qLen: job?.pendingQuestions?.length || 0,
      stepsOpen,
      promptOpen,
      qSel: state.qMulti[job?.jobId || ''] || []
    });
    if (state.renderSig[accId] === sig) return;
    state.renderSig[accId] = sig;

    const label = accId === 'acc2' ? 'TK 2' : 'TK 1';
    const metaParts = [
      (job && job.project) || slot.project || 'workspace',
      (job && job.model) || slot.model || 'mặc định'
    ];
    if ((job && job.effort) || slot.effort) metaParts.push((job && job.effort) || slot.effort);

    let html = '';
    html += '<div class="pane-head">' +
      '<div class="pane-meta">' +
        '<div class="pane-title-row">' +
          '<span class="dot ' + st.cls + '"></span>' +
          '<span class="pane-title">' + label + '</span>' +
          '<span class="status-txt ' + st.cls + '">' + esc(job ? st.text : 'Phiên mới') + '</span>' +
        '</div>' +
        '<div class="pane-sub">' + esc(metaParts.join(' · ')) + '</div>' +
      '</div>' +
      '<div class="pane-btns">' +
        (job && job.status === 'running'
          ? '<button class="btn btn-danger" type="button" data-stop="' + esc(job.jobId) + '">Dừng</button>'
          : (job ? '<button class="btn" type="button" data-new-sess="' + accId + '">Phiên mới</button>' : '')) +
        '<button class="btn" type="button" data-open-cfg="' + accId + '">Cấu hình</button>' +
      '</div>' +
    '</div>';

    if (!job) {
      html += '<div class="fresh-box">' +
        '<div class="fresh-title">Phiên mới · ' + label + '</div>' +
        '<div>Nhập yêu cầu hoặc dán ảnh bên dưới để bắt đầu.</div>' +
        (state.jobs.some((j) => j.account === accId)
          ? '<button class="btn" type="button" data-open-hist="1">Mở lịch sử cũ</button>'
          : '') +
      '</div>';
      el.innerHTML = html;
      bindPaneEvents(el, accId, null);
      return;
    }

    // Prompt block (compact 2-line clamp with expand toggle)
    const promptStr = String(job.prompt || '').trim();
    const isLongPrompt = promptStr.length > 140 || promptStr.indexOf('\\n') !== -1;
    const attCount = Array.isArray(job.attachments) ? job.attachments.length : 0;
    if (promptStr || attCount > 0) {
      html += '<div class="prompt-card">' +
        '<div class="prompt-text ' + (isLongPrompt && !promptOpen ? 'clamped' : '') + '">' + esc(promptStr || '(Ảnh đính kèm)') + '</div>' +
        '<div class="prompt-foot">' +
          '<span>' + (attCount > 0 ? ('🖼 ' + attCount + ' ảnh đính kèm · ') : '') + esc(fmtTime(job.startedAt)) + '</span>' +
          (isLongPrompt ? '<button class="link-toggle" type="button" data-toggle-prompt="' + accId + '">' + (promptOpen ? 'Thu gọn' : 'Xem hết') + '</button>' : '') +
        '</div>' +
      '</div>';
    }

    // Collapsible progress/steps toggle (CLOSED by default)
    const steps = Array.isArray(job.steps) ? job.steps : [];
    const stepSummary = job.status === 'running'
      ? ('Đang chạy · ' + (job.toolCount || steps.length) + ' bước · ' + (job.currentTool || 'Đang xử lý...'))
      : ('Tiến độ · ' + Math.max(job.toolCount || 0, steps.length) + ' bước');
    html += '<div class="steps-wrap">' +
      '<button class="steps-toggle" type="button" data-toggle-steps="' + accId + '">' +
        '<span class="steps-summary">' +
          '<span class="steps-caret">' + (stepsOpen ? '▾' : '▸') + '</span>' +
          '<span class="steps-summary-text">' + esc(stepSummary) + '</span>' +
        '</span>' +
        '<span class="steps-caret">' + (stepsOpen ? 'Ẩn' : 'Chi tiết') + '</span>' +
      '</button>' +
      '<div class="steps-list ' + (stepsOpen ? '' : 'hidden') + '">' +
        (steps.length
          ? steps.map((s) => (
              '<div class="step-row">' +
                '<span class="step-label">' + esc(s.label || '') + '</span>' +
                '<span class="step-time">' + esc(fmtTime(s.ts)) + '</span>' +
              '</div>'
            )).join('')
          : '<div class="step-row"><span class="step-label">Chưa có bước chi tiết.</span></div>') +
      '</div>' +
    '</div>';

    // Error banner
    if (job.error) {
      html += '<div class="err-bar">' + esc(job.error) + '</div>';
    }

    // Output (live partialText OR finalText — always visible cleanly!)
    const outText = String(job.finalText || job.partialText || '').trim();
    if (outText) {
      const outTitle = job.status === 'running' ? 'Phản hồi trực tiếp' : 'Kết quả';
      html += '<div class="output-wrap">' +
        '<div class="output-head">' +
          '<span>' + outTitle + '</span>' +
          '<button class="link-toggle" type="button" data-copy-out="' + esc(job.jobId) + '">Sao chép</button>' +
        '</div>' +
        '<div class="output-box">' + renderMd(outText) + '</div>' +
      '</div>';
    } else if (job.status === 'running') {
      html += '<div class="empty-state">AI đang xử lý... Kết quả sẽ hiện trực tiếp tại đây.</div>';
    }

    // Interactive questions (if any)
    const qs = Array.isArray(job.pendingQuestions) ? job.pendingQuestions : [];
    if (qs.length > 0 && job.status !== 'running') {
      const q = qs[0];
      const multi = Boolean(q.is_multi_select);
      const chosen = state.qMulti[job.jobId] || [];
      html += '<div class="q-box">' +
        '<div class="q-title">' + esc(q.question) + '</div>' +
        '<div class="q-opts">' +
          (q.options || []).map((opt, idx) => (
            '<button class="q-opt ' + (chosen.includes(idx) ? 'selected' : '') + '" type="button" data-q-idx="' + idx + '" data-q-multi="' + (multi ? '1' : '0') + '">' +
              (multi ? (chosen.includes(idx) ? '☑ ' : '☐ ') : '') + esc(opt) +
            '</button>'
          )).join('') +
        '</div>' +
        (multi ? '<button class="btn btn-primary" type="button" data-q-submit="1">Gửi lựa chọn</button>' : '') +
      '</div>';
    }

    el.innerHTML = html;
    bindPaneEvents(el, accId, job);
  }

  function bindPaneEvents(el, accId, job) {
    const cfgBtn = el.querySelector('[data-open-cfg]');
    if (cfgBtn) cfgBtn.addEventListener('click', () => openConfigModal(accId));

    const newSessBtn = el.querySelector('[data-new-sess]');
    if (newSessBtn) {
      newSessBtn.addEventListener('click', () => startFreshSession(accId));
    }

    const histBtn = el.querySelector('[data-open-hist]');
    if (histBtn) histBtn.addEventListener('click', openHistoryModal);

    const stopBtn = el.querySelector('[data-stop]');
    if (stopBtn && job) {
      stopBtn.addEventListener('click', async () => {
        stopBtn.disabled = true;
        try {
          await apiFetch('/api/agy/jobs/' + job.jobId + '/cancel', { method: 'POST' });
          showToast('Đã gửi lệnh dừng');
          await pollJobs();
        } catch (err) {
          showToast('Lỗi dừng: ' + err.message);
        }
      });
    }

    const tSteps = el.querySelector('[data-toggle-steps]');
    if (tSteps) {
      tSteps.addEventListener('click', () => {
        state.openSteps[accId] = !state.openSteps[accId];
        renderPane(accId);
      });
    }

    const tPrompt = el.querySelector('[data-toggle-prompt]');
    if (tPrompt) {
      tPrompt.addEventListener('click', () => {
        state.openPrompt[accId] = !state.openPrompt[accId];
        renderPane(accId);
      });
    }

    const copyBtn = el.querySelector('[data-copy-out]');
    if (copyBtn && job) {
      copyBtn.addEventListener('click', async () => {
        const text = String(job.finalText || job.partialText || '');
        try {
          await navigator.clipboard.writeText(text);
          showToast('Đã sao chép kết quả');
        } catch (e) {
          showToast('Không thể truy cập clipboard');
        }
      });
    }

    if (job && Array.isArray(job.pendingQuestions) && job.pendingQuestions.length > 0) {
      const q = job.pendingQuestions[0];
      el.querySelectorAll('[data-q-idx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.dataset.qIdx);
          if (btn.dataset.qMulti === '1') {
            const cur = new Set(state.qMulti[job.jobId] || []);
            if (cur.has(idx)) cur.delete(idx); else cur.add(idx);
            state.qMulti[job.jobId] = [...cur];
            renderPane(accId);
          } else {
            const picked = (q.options || [])[idx];
            if (picked) await submitPromptToAccount(accId, 'Tôi chọn: ' + picked, []);
          }
        });
      });
      const subBtn = el.querySelector('[data-q-submit]');
      if (subBtn) {
        subBtn.addEventListener('click', async () => {
          const idxs = state.qMulti[job.jobId] || [];
          const picked = idxs.map((i) => (q.options || [])[i]).filter(Boolean);
          if (!picked.length) return showToast('Hãy chọn ít nhất 1 mục');
          state.qMulti[job.jobId] = [];
          await submitPromptToAccount(accId, 'Tôi chọn: ' + picked.join(', '), []);
        });
      }
    }
  }

  function renderAll() {
    syncTabs();
    renderPane('acc1');
    renderPane('acc2');
    updateComposerHeight();
  }

  // Upload image helper (auto-compress large images > 1.8MB to keep upload fast)
  function fileToResizedBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không đọc được ảnh'));
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        if (!file.type.startsWith('image/') || file.size <= 1800000 || file.type === 'image/gif') {
          return resolve({ dataUrl, mimeType: file.type || 'image/png', filename: file.name || 'image.png' });
        }
        const img = new Image();
        img.onload = () => {
          const maxDim = 1920;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          const outUrl = canvas.toDataURL('image/jpeg', 0.86);
          resolve({ dataUrl: outUrl, mimeType: 'image/jpeg', filename: (file.name || 'image').replace(/\\.[^.]+$/, '') + '.jpg' });
        };
        img.onerror = () => resolve({ dataUrl, mimeType: file.type || 'image/png', filename: file.name || 'image.png' });
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
    if (!files.length) return;
    if (state.attachments.length + files.length > 5) {
      showToast('Tối đa 5 ảnh mỗi lần gửi');
      return;
    }
    for (const file of files) {
      const entry = { name: file.name || 'pasted.png', preview: '', path: '', uploading: true };
      state.attachments.push(entry);
      renderAttachments();
      try {
        const prepared = await fileToResizedBase64(file);
        entry.preview = prepared.dataUrl;
        entry.name = prepared.filename;
        renderAttachments();
        const res = await apiFetch('/api/agy/upload', {
          method: 'POST',
          body: JSON.stringify({
            filename: prepared.filename,
            mimeType: prepared.mimeType,
            dataBase64: prepared.dataUrl
          })
        });
        entry.path = res.attachment.path;
        entry.uploading = false;
        renderAttachments();
      } catch (err) {
        const idx = state.attachments.indexOf(entry);
        if (idx !== -1) state.attachments.splice(idx, 1);
        renderAttachments();
        showToast('Lỗi tải ảnh: ' + err.message);
      }
    }
  }

  function handlePasteEvent(e) {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const imgFiles = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type && items[i].type.startsWith('image/')) {
        const f = items[i].getAsFile();
        if (f) imgFiles.push(f);
      }
    }
    if (imgFiles.length) {
      e.preventDefault();
      handleFiles(imgFiles);
    }
  }

  async function startFreshSession(accId) {
    state.selectedJobId[accId] = '';
    state.freshSession[accId] = true;
    state.openSteps[accId] = false;
    state.openPrompt[accId] = false;
    state.renderSig[accId] = '';
    renderAll();
    try {
      const res = await apiFetch('/api/agy/config', {
        method: 'POST',
        body: JSON.stringify({ account: accId, newSession: true })
      });
      if (res.state) state.serverState = res.state;
      showToast('Đã mở phiên mới (' + (accId === 'acc2' ? 'TK 2' : 'TK 1') + ')');
      renderAll();
    } catch (err) {
      showToast('Lỗi mở phiên mới: ' + err.message);
    }
  }

  async function submitPromptToAccount(accId, promptText, readyAttachments) {
    const isFresh = Boolean(state.freshSession[accId]);
    const res = await apiFetch('/api/agy/jobs', {
      method: 'POST',
      body: JSON.stringify({
        account: accId,
        prompt: promptText,
        attachments: readyAttachments,
        ...(isFresh ? { newSession: true } : {})
      })
    });
    if (res.job) {
      state.freshSession[accId] = false;
      state.selectedJobId[accId] = res.job.jobId;
      state.activeJobs[accId] = res.job;
      state.jobs = [res.job].concat(state.jobs.filter((j) => j.jobId !== res.job.jobId)).slice(0, 30);
    }
    renderAll();
  }

  async function sendFromComposer(overrideText) {
    if (state.sending) return;
    if (state.attachments.some((a) => a.uploading)) {
      showToast('Đang tải ảnh lên, chờ 1 giây...');
      return;
    }
    const text = String(overrideText !== undefined ? overrideText : (state.drafts[state.composerTarget] || '')).trim();
    const readyAtts = state.attachments.filter((a) => a.path).map((a) => ({ path: a.path, name: a.name }));
    if (!text && !readyAtts.length) {
      showToast('Nhập yêu cầu hoặc đính kèm ảnh trước');
      return;
    }
    state.sending = true;
    document.getElementById('btnSend').disabled = true;
    try {
      const targets = state.composerTarget === 'both' ? ['acc1', 'acc2'] : [state.composerTarget];
      for (const accId of targets) {
        await submitPromptToAccount(accId, text, readyAtts);
      }
      state.drafts[state.composerTarget] = '';
      localStorage.setItem(DRAFT_KEY, JSON.stringify(state.drafts));
      document.getElementById('promptInput').value = '';
      document.getElementById('fullPromptInput').value = '';
      autoResize(document.getElementById('promptInput'));
      state.attachments = [];
      renderAttachments();
      showToast('Đã gửi yêu cầu');
    } catch (err) {
      showToast('Lỗi gửi: ' + err.message);
    } finally {
      state.sending = false;
      document.getElementById('btnSend').disabled = false;
    }
  }

  function openConfigModal(accId) {
    state.configAccount = accId;
    const slot = (state.serverState.perAccount && state.serverState.perAccount[accId]) || {};
    document.getElementById('configModalTitle').textContent = 'Cấu hình ' + (accId === 'acc2' ? 'TK 2' : 'TK 1');

    const selProj = document.getElementById('cfgProject');
    selProj.innerHTML = '<option value="">workspace (gốc)</option>' +
      state.projects.map((p) => '<option value="' + esc(p) + '">' + esc(p) + '</option>').join('');
    selProj.value = slot.project || '';

    const selModel = document.getElementById('cfgModel');
    selModel.innerHTML = '<option value="">Mặc định</option>' +
      state.models.map((m) => '<option value="' + esc(m.key) + '">' + esc(m.label) + '</option>').join('');
    selModel.value = slot.model || '';

    document.getElementById('cfgEffort').value = slot.effort || '';
    document.getElementById('cfgMode').value = slot.mode || 'auto';
    document.getElementById('configModal').classList.remove('hidden');
  }

  async function saveConfig(newSession) {
    const accId = state.configAccount;
    try {
      const res = await apiFetch('/api/agy/config', {
        method: 'POST',
        body: JSON.stringify({
          account: accId,
          project: document.getElementById('cfgProject').value,
          model: document.getElementById('cfgModel').value,
          effort: document.getElementById('cfgEffort').value,
          mode: document.getElementById('cfgMode').value,
          newSession: Boolean(newSession)
        })
      });
      if (res.state) state.serverState = res.state;
      if (newSession) {
        state.selectedJobId[accId] = '';
        state.freshSession[accId] = true;
        state.openSteps[accId] = false;
        state.openPrompt[accId] = false;
        state.renderSig[accId] = '';
      }
      document.getElementById('configModal').classList.add('hidden');
      showToast(newSession ? 'Đã mở phiên mới' : 'Đã lưu cấu hình');
      renderAll();
    } catch (err) {
      showToast('Lỗi lưu cấu hình: ' + err.message);
    }
  }

  function openHistoryModal() {
    const body = document.getElementById('historyBody');
    if (!state.jobs.length) {
      body.innerHTML = '<div class="empty-state">Chưa có lịch sử tác vụ.</div>';
    } else {
      body.innerHTML = state.jobs.map((j) => (
        '<div class="hist-item" data-pick-job="' + esc(j.jobId) + '" data-pick-acc="' + esc(j.account || 'acc1') + '">' +
          '<div class="hist-top">' +
            '<span>' + (j.account === 'acc2' ? 'TK 2' : 'TK 1') + ' · ' + esc(j.project || 'workspace') + ' · ' + esc(statusInfo(j).text) + '</span>' +
            '<span>' + esc(fmtTime(j.startedAt)) + '</span>' +
          '</div>' +
          '<div class="hist-prompt">' + esc(j.prompt || '(Không có prompt)') + '</div>' +
        '</div>'
      )).join('');
      body.querySelectorAll('[data-pick-job]').forEach((item) => {
        item.addEventListener('click', async () => {
          const jid = item.dataset.pickJob;
          const acc = item.dataset.pickAcc;
          state.freshSession[acc] = false;
          state.selectedJobId[acc] = jid;
          if (state.viewMode !== 'both') {
            state.viewMode = acc;
            state.composerTarget = acc;
            localStorage.setItem(VIEW_KEY, state.viewMode);
            syncTargetButton();
          }
          document.getElementById('historyModal').classList.add('hidden');
          renderAll();
          try {
            const detail = await apiFetch('/api/agy/jobs/' + jid);
            if (detail.job) {
              state.jobs = [detail.job].concat(state.jobs.filter((x) => x.jobId !== jid));
              renderAll();
            }
          } catch (e) {}
        });
      });
    }
    document.getElementById('historyModal').classList.remove('hidden');
  }

  function renderQuotaCard(title, accData) {
    const parsed = accData && accData.parsed;
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : [];
    const rawText = (parsed && parsed.cleanText) || (accData && accData.text) || 'Không có dữ liệu';
    const metricHtml = (label, m) => {
      if (!m) {
        return '<div class="quota-metric"><div class="quota-metric-top"><span class="quota-metric-label">' + label + '</span><span class="quota-metric-val">—</span></div></div>';
      }
      const p = Number(m.percent || 0);
      const cls = p <= 20 ? 'low' : (p <= 50 ? 'mid' : 'ok');
      const resetTxt = m.resetVn ? ('Reset ' + m.resetVn) : (p >= 100 ? 'Đầy 100%' : '—');
      return '<div class="quota-metric">' +
        '<div class="quota-metric-top"><span class="quota-metric-label">' + label + '</span><span class="quota-metric-val">' + p + '%</span></div>' +
        '<div class="quota-track"><div class="quota-fill ' + cls + '" style="width:' + p + '%"></div></div>' +
        '<div class="quota-reset">' + esc(resetTxt) + '</div>' +
      '</div>';
    };

    if (!items.length) {
      return '<div class="quota-acc"><div class="quota-acc-head"><span>' + esc(title) + '</span></div><pre class="quota-pre">' + esc(rawText) + '</pre></div>';
    }
    return '<div class="quota-acc">' +
      '<div class="quota-acc-head"><span>' + esc(title) + '</span></div>' +
      items.map((g) => (
        '<div class="quota-group">' +
          '<div class="quota-group-name">' + esc(g.label) + '</div>' +
          '<div class="quota-bars">' +
            metricHtml('Giới hạn 5h', g.fiveHour) +
            metricHtml('Giới hạn tuần', g.weekly) +
          '</div>' +
        '</div>'
      )).join('') +
    '</div>';
  }

  async function loadQuota() {
    const body = document.getElementById('quotaBody');
    body.innerHTML = '<div class="empty-state">Đang tải quota...</div>';
    document.getElementById('quotaModal').classList.remove('hidden');
    try {
      const q = await apiFetch('/api/agy/quota');
      const rawAll = '=== TK 1 ===\\n' + (q.acc1?.parsed?.cleanText || q.acc1?.text || '') + '\\n\\n=== TK 2 ===\\n' + (q.acc2?.parsed?.cleanText || q.acc2?.text || '');
      body.innerHTML =
        renderQuotaCard('TK 1 (aiths-vps-acc1)', q.acc1) +
        renderQuotaCard('TK 2 (aiths-vps-acc2)', q.acc2) +
        '<button id="btnQuotaRaw" class="btn" type="button">Xem chi tiết gốc</button>' +
        '<pre id="quotaRawPre" class="quota-pre hidden">' + esc(rawAll) + '</pre>';
      const rawBtn = document.getElementById('btnQuotaRaw');
      const rawPre = document.getElementById('quotaRawPre');
      if (rawBtn && rawPre) {
        rawBtn.addEventListener('click', () => {
          rawPre.classList.toggle('hidden');
          rawBtn.textContent = rawPre.classList.contains('hidden') ? 'Xem chi tiết gốc' : 'Ẩn chi tiết gốc';
        });
      }
    } catch (err) {
      body.innerHTML = '<div class="err-bar">' + esc(err.message) + '</div>';
    }
  }

  async function bootstrap() {
    try {
      const data = await apiFetch('/api/agy/bootstrap');
      state.bridgeOnline = Boolean(data.bridgeOnline);
      if (Array.isArray(data.projects)) state.projects = data.projects;
      if (Array.isArray(data.models)) state.models = data.models;
      if (data.accounts) state.accounts = data.accounts;
      if (data.state) state.serverState = data.state;
      if (data.activeJobs) state.activeJobs = data.activeJobs;
      if (Array.isArray(data.jobs)) state.jobs = data.jobs;

      if (initialJobParam) {
        const found = state.jobs.find((j) => j.jobId === initialJobParam);
        if (found && found.account) {
          state.freshSession[found.account] = false;
          state.selectedJobId[found.account] = found.jobId;
          state.viewMode = found.account;
          state.composerTarget = found.account;
        }
      }
      saveCache();
      syncTargetButton();
      renderAll();
    } catch (err) {
      state.bridgeOnline = false;
      renderAll();
      showToast(err.message || 'Lỗi tải dữ liệu');
    }
  }

  async function pollJobs() {
    try {
      const data = await apiFetch('/api/agy/jobs');
      state.bridgeOnline = Boolean(data.bridgeOnline);
      if (data.activeJobs) state.activeJobs = data.activeJobs;
      if (Array.isArray(data.jobs)) state.jobs = data.jobs;
      saveCache();
      renderAll();
    } catch (e) {
      state.bridgeOnline = false;
      syncTabs();
    }
  }

  function autoResize(ta) {
    ta.style.height = '34px';
    ta.style.height = Math.min(110, ta.scrollHeight) + 'px';
    updateComposerHeight();
  }

  // Event wiring
  document.querySelectorAll('#tabBar .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      localStorage.setItem(VIEW_KEY, state.viewMode);
      if (state.viewMode === 'acc1' || state.viewMode === 'acc2') {
        state.composerTarget = state.viewMode;
        syncTargetButton();
      }
      renderAll();
    });
  });

  document.getElementById('btnTarget').addEventListener('click', () => {
    const order = ['acc1', 'acc2', 'both'];
    const next = order[(order.indexOf(state.composerTarget) + 1) % order.length];
    state.composerTarget = next;
    syncTargetButton();
  });

  const promptInput = document.getElementById('promptInput');
  promptInput.addEventListener('input', () => {
    state.drafts[state.composerTarget] = promptInput.value;
    localStorage.setItem(DRAFT_KEY, JSON.stringify(state.drafts));
    autoResize(promptInput);
  });
  promptInput.addEventListener('paste', handlePasteEvent);
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendFromComposer();
    }
  });

  const fullPromptInput = document.getElementById('fullPromptInput');
  fullPromptInput.addEventListener('paste', handlePasteEvent);
  fullPromptInput.addEventListener('input', () => {
    state.drafts[state.composerTarget] = fullPromptInput.value;
    promptInput.value = fullPromptInput.value;
    localStorage.setItem(DRAFT_KEY, JSON.stringify(state.drafts));
    autoResize(promptInput);
  });

  document.getElementById('btnSend').addEventListener('click', () => sendFromComposer());

  const imageInput = document.getElementById('imageInput');
  document.getElementById('btnAttach').addEventListener('click', () => imageInput.click());
  document.getElementById('btnEditorAttach').addEventListener('click', () => imageInput.click());
  imageInput.addEventListener('change', () => {
    handleFiles(imageInput.files);
    imageInput.value = '';
  });

  const quickMenu = document.getElementById('quickMenu');
  document.getElementById('btnQuickMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    quickMenu.classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!quickMenu.contains(e.target) && e.target.id !== 'btnQuickMenu') {
      quickMenu.classList.add('hidden');
    }
  });
  quickMenu.querySelectorAll('[data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.cmd + ' ';
      const cur = promptInput.value;
      promptInput.value = cur.startsWith(cmd) ? cur : (cmd + cur);
      state.drafts[state.composerTarget] = promptInput.value;
      localStorage.setItem(DRAFT_KEY, JSON.stringify(state.drafts));
      autoResize(promptInput);
      quickMenu.classList.add('hidden');
      promptInput.focus();
    });
  });
  document.getElementById('btnOpenEditor').addEventListener('click', () => {
    quickMenu.classList.add('hidden');
    fullPromptInput.value = state.drafts[state.composerTarget] || promptInput.value || '';
    document.getElementById('editorModal').classList.remove('hidden');
    fullPromptInput.focus();
  });
  document.getElementById('btnClearDraft').addEventListener('click', () => {
    quickMenu.classList.add('hidden');
    state.drafts[state.composerTarget] = '';
    promptInput.value = '';
    fullPromptInput.value = '';
    state.attachments = [];
    localStorage.setItem(DRAFT_KEY, JSON.stringify(state.drafts));
    autoResize(promptInput);
    renderAttachments();
  });
  document.getElementById('btnEditorSend').addEventListener('click', async () => {
    document.getElementById('editorModal').classList.add('hidden');
    await sendFromComposer(fullPromptInput.value);
  });

  document.getElementById('btnQuota').addEventListener('click', loadQuota);
  document.getElementById('btnReloadQuota').addEventListener('click', loadQuota);
  document.getElementById('btnRestartRc').addEventListener('click', async () => {
    try {
      await apiFetch('/api/agy/restart-rc', { method: 'POST' });
      showToast('Đã khởi động lại Remote Control');
    } catch (err) {
      showToast('Lỗi: ' + err.message);
    }
  });
  document.getElementById('btnHistory').addEventListener('click', openHistoryModal);
  document.getElementById('btnRefresh').addEventListener('click', () => bootstrap());
  document.getElementById('btnCfgSave').addEventListener('click', () => saveConfig(false));
  document.getElementById('btnCfgNewSession').addEventListener('click', () => saveConfig(true));

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.close).classList.add('hidden');
    });
  });
  document.querySelectorAll('.modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', (e) => {
      if (e.target === bg) bg.classList.add('hidden');
    });
  });

  loadCache();
  if (state.viewMode === 'acc1' || state.viewMode === 'acc2') state.composerTarget = state.viewMode;
  syncTargetButton();
  renderAll();
  bootstrap();

  setInterval(() => {
    if (document.visibilityState === 'visible') pollJobs();
  }, 2500);
})();
</script>
</body>
</html>`;
}
