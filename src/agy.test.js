import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  markdownToTelegramHtml,
  splitTelegramChunks,
  isAgyAdmin,
  accountLabel,
  groupModelsByFamily,
  resolveModelAndEffort,
  loadState,
  saveState,
  cacheJobSnapshot,
  loadCachedJobs,
  getCachedJob,
  buildQuestionCardPayload,
  parseQuotaSummary
} from './agy.js';
import {
  extractInteractiveQuestions,
  parseInteractiveQuestionsFromText,
  formatAnswersForAgent
} from './agy-questions.js';
import {
  verifyTelegramMiniAppInitData,
  handleAgyMiniAppRequest
} from './agy-miniapp.js';

function createMemoryKv() {
  const map = new Map();
  return {
    async get(k, opts) {
      if (!map.has(k)) return null;
      const v = map.get(k);
      if (opts === 'json' || opts?.type === 'json') {
        try { return JSON.parse(v); } catch { return null; }
      }
      return v;
    },
    async put(k, v) {
      map.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    },
    async delete(k) {
      map.delete(k);
    }
  };
}

function buildSignedInitData(botToken, userObj, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(userObj));
  const entries = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const checkStr = entries.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(checkStr).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

test('markdownToTelegramHtml escapes HTML and renders code/bold safely', () => {
  const md = '### Kết quả\nKiểm tra **21 container** và `a < b & c > d`\n```bash\necho "hi <tag>"\n```';
  const html = markdownToTelegramHtml(md);
  assert.match(html, /<b>Kết quả<\/b>/);
  assert.match(html, /<b>21 container<\/b>/);
  assert.match(html, /<code>a &lt; b &amp; c &gt; d<\/code>/);
  assert.match(html, /<pre>echo "hi &lt;tag&gt;"<\/pre>/);
});

test('splitTelegramChunks splits long messages cleanly under maxLen', () => {
  const longText = Array.from({ length: 120 }, (_, i) => `Dòng thứ ${i + 1}: kiểm tra chia đoạn tin nhắn Telegram`).join('\n');
  const chunks = splitTelegramChunks(longText, 800);
  assert.ok(chunks.length > 3);
  for (const c of chunks) {
    assert.ok(c.length <= 800, `Chunk too long: ${c.length}`);
  }
  assert.equal(chunks.join('\n').replace(/\s+/g, ' '), longText.replace(/\s+/g, ' '));
});

test('isAgyAdmin enforces ADMIN_CHAT_IDS and accountLabel maps acc1/acc2', () => {
  const env = { ADMIN_CHAT_IDS: '5702791581, 12345' };
  assert.equal(isAgyAdmin(env, 5702791581), true);
  assert.equal(isAgyAdmin(env, '12345'), true);
  assert.equal(isAgyAdmin(env, 999999), false);
  assert.equal(accountLabel('acc1'), 'TK 1');
  assert.equal(accountLabel('acc2'), 'TK 2');
});

test('groupModelsByFamily groups live model variants cleanly', () => {
  const families = groupModelsByFamily();
  const keys = families.map((f) => f.key);
  assert.ok(keys.includes('gemini-neon'));
  assert.ok(keys.includes('claude-opus-5-5'));
  assert.ok(keys.includes('orchestrator'));
  const neon = families.find((f) => f.key === 'gemini-neon');
  assert.equal(neon.variants.length, 4);
});

test('resolveModelAndEffort pairs model family with thinking effort cleanly', () => {
  const r1 = resolveModelAndEffort('gemini-neon', 'xhigh');
  assert.equal(r1.model, 'gemini-4-neon-xhigh');
  assert.equal(r1.effort, 'xhigh');

  const r2 = resolveModelAndEffort('claude-opus-5-5', 'max');
  assert.equal(r2.model, 'claude-opus-5-5-high');
  assert.equal(r2.effort, 'max');

  const r3 = resolveModelAndEffort('opus', 'low');
  assert.equal(r3.model, 'claude-opus-5-5-low');
  assert.equal(r3.familyKey, 'claude-opus-5-5');

  const r4 = resolveModelAndEffort('', 'high');
  assert.equal(r4.model, '');
  assert.equal(r4.effort, 'high');
});

test('loadState/saveState keeps per-account parallel config independent and migrates legacy state', async () => {
  const env = { BOT_KV: createMemoryKv() };
  await env.BOT_KV.put('agy_state:100', JSON.stringify({
    account: 'acc1',
    project: 'check-in-love',
    mode: 'auto',
    model: 'gemini-neon',
    effort: 'high',
    conversations: { acc1: 'conv-1', acc2: 'conv-2' }
  }));

  const migrated = await loadState(env, 100);
  assert.equal(migrated.perAccount.acc1.project, 'check-in-love');
  assert.equal(migrated.perAccount.acc1.conversationId, 'conv-1');
  assert.equal(migrated.perAccount.acc2.conversationId, 'conv-2');

  const updated = await saveState(env, 100, {
    perAccount: { acc2: { project: 'bot_prj', mode: 'plan', model: 'claude-opus-5-5', effort: 'medium' } }
  });
  assert.equal(updated.perAccount.acc1.project, 'check-in-love');
  assert.equal(updated.perAccount.acc2.project, 'bot_prj');
  assert.equal(updated.perAccount.acc2.mode, 'plan');
  assert.equal(updated.perAccount.acc1.mode, 'auto');
});

test('extractInteractiveQuestions handles native ask_question and /grill-me text options cleanly', () => {
  const native = extractInteractiveQuestions('ignored', [
    { question: 'Chọn kiến trúc cache?', options: ['(Recommended) SQLite + RAM', 'Chỉ RAM'], is_multi_select: false }
  ]);
  assert.equal(native.length, 1);
  assert.equal(native[0].source, 'tool');
  assert.deepEqual(native[0].options, ['(Recommended) SQLite + RAM', 'Chỉ RAM']);

  const grillText = [
    'Trước khi code, bạn muốn chọn hướng nào cho Mini App?',
    '1. (Recommended) Phục vụ thẳng từ bot_prj (/agy-app)',
    '2. Tách sang Cloudflare Pages riêng',
    '3. Chỉ dùng nút bấm trong Telegram'
  ].join('\n');
  const parsed = parseInteractiveQuestionsFromText(grillText);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].options.length, 3);
  assert.equal(parsed[0].is_multi_select, false);

  // Regular non-question numbered changelog must NOT trigger false-positive option popup
  const changelog = 'Các thay đổi đã hoàn tất:\n1. Sửa CSS header\n2. Cập nhật unit test\n3. Deploy thành công.';
  assert.equal(parseInteractiveQuestionsFromText(changelog).length, 0);

  const formatted = formatAnswersForAgent(parsed, ['(Recommended) Phục vụ thẳng từ bot_prj (/agy-app)']);
  assert.equal(formatted, 'Tôi chọn: (Recommended) Phục vụ thẳng từ bot_prj (/agy-app)');
});

test('buildQuestionCardPayload builds single-select and multi-select Telegram inline keyboards', () => {
  const single = buildQuestionCardPayload({
    id: 'abcd1234',
    account: 'acc2',
    questions: [{ question: 'Chọn database?', options: ['SQLite', 'Postgres'], is_multi_select: false }],
    currentIdx: 0,
    multiSelected: []
  });
  assert.match(single.text, /TK 2/);
  assert.equal(single.reply_markup.inline_keyboard[0][0].callback_data, 'agy:q:abcd1234:pick:0');
  assert.equal(single.reply_markup.inline_keyboard[1][0].callback_data, 'agy:q:abcd1234:pick:1');

  const multi = buildQuestionCardPayload({
    id: 'xyz98765',
    account: 'acc1',
    questions: [{ question: 'Chọn tính năng?', options: ['Mini App', 'Cache', 'Quota'], is_multi_select: true }],
    currentIdx: 0,
    multiSelected: [0, 2]
  });
  assert.equal(multi.reply_markup.inline_keyboard[0][0].callback_data, 'agy:q:xyz98765:tog:0');
  assert.match(multi.reply_markup.inline_keyboard[0][0].text, /^☑️ /);
  assert.match(multi.reply_markup.inline_keyboard[1][0].text, /^⬜ /);
  assert.equal(multi.reply_markup.inline_keyboard[3][0].callback_data, 'agy:q:xyz98765:done');
});

test('cacheJobSnapshot persists recent jobs & full detail in BOT_KV', async () => {
  const env = { BOT_KV: createMemoryKv() };
  await cacheJobSnapshot(env, '5702791581', {
    jobId: 'aabbccddeeff',
    status: 'done',
    account: 'acc2',
    project: 'bot_prj',
    prompt: 'Tối ưu Mini App',
    finalText: 'Bạn muốn chọn hướng nào?\n1. Hướng A\n2. Hướng B',
    elapsedSec: 18,
    toolCount: 4,
    startedAt: 1700000000000
  });

  const list = await loadCachedJobs(env, '5702791581');
  assert.equal(list.length, 1);
  assert.equal(list[0].jobId, 'aabbccddeeff');
  assert.equal(list[0].pendingQuestions.length, 1);

  const detail = await getCachedJob(env, 'aabbccddeeff');
  assert.equal(detail.account, 'acc2');
  assert.equal(detail.pendingQuestions[0].options[0], 'Hướng A');
});

test('verifyTelegramMiniAppInitData validates HMAC signature and admin allowlist', async () => {
  const env = { BOT_TOKEN: '123456:TEST_TOKEN_SECRET', ADMIN_CHAT_IDS: '5702791581' };
  const validInit = buildSignedInitData(env.BOT_TOKEN, { id: 5702791581, first_name: 'Admin' });
  const ok = await verifyTelegramMiniAppInitData(validInit, env);
  assert.equal(ok.ok, true);
  assert.equal(ok.chatId, '5702791581');

  const tampered = validInit.replace('Admin', 'Hacker');
  const badSig = await verifyTelegramMiniAppInitData(tampered, env);
  assert.equal(badSig.ok, false);

  const nonAdminInit = buildSignedInitData(env.BOT_TOKEN, { id: 999999, first_name: 'Guest' });
  const denied = await verifyTelegramMiniAppInitData(nonAdminInit, env);
  assert.equal(denied.ok, false);

  const htmlRes = await handleAgyMiniAppRequest(new Request('https://git.aiths.cloud/agy-app'), env);
  assert.equal(htmlRes.status, 200);
  const body = await htmlRes.text();
  assert.match(body, /Antigravity Live/);
  assert.match(body, /telegram-web-app\.js/);
  assert.match(body, /id="pane-acc1"/);
  assert.match(body, /id="pane-acc2"/);
  assert.match(body, /id="editorModal"/);
  assert.match(body, /id="fullPromptInput"/);
  assert.match(body, /id="imageInput"/);
  assert.match(body, /overflow-x:\s*hidden/);
  assert.match(body, /overflow-wrap:\s*anywhere/);
  assert.match(body, /data-toggle-steps/);
  assert.match(body, /freshSession/);
  assert.match(body, /Giới hạn 5h/);
  assert.match(body, /Giới hạn tuần/);
  assert.match(body, /renderSig/);

  // Validate inline Mini App JS compiles cleanly with zero syntax errors
  const scriptMatches = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1, 'Expected inline script block');
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), 'Inline Mini App JS must have valid syntax');
  }
});

test('parseQuotaSummary extracts 5h and weekly limits with VN time and strips spinners', () => {
  const sample = [
    '\r⠋ Fetching usage...\r⠙ Fetching usage...\rQuota:',
    'Gemini Models          Weekly Limit Remaining     38%   2026-12-24 14:26 UTC',
    'Gemini Models          Five Hour Limit Remaining  98%   2026-12-20T10:10:19Z',
    'Claude and GPT models  Weekly Limit Remaining     52%   2026-12-24T14:47:24Z',
    'Claude and GPT models  Five Hour Limit Remaining  100%  '
  ].join('\n');
  const parsed = parseQuotaSummary(sample);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].label, 'Gemini');
  assert.equal(parsed.items[0].fiveHour.percent, 98);
  assert.equal(parsed.items[0].fiveHour.resetVn, '17:10 20/12');
  assert.equal(parsed.items[0].weekly.percent, 38);
  assert.equal(parsed.items[0].weekly.resetVn, '21:26 24/12');
  assert.equal(parsed.items[1].label, 'Claude / GPT');
  assert.equal(parsed.items[1].fiveHour.percent, 100);
  assert.equal(parsed.items[1].fiveHour.resetVn, '');
});
