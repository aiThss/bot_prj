import test from 'node:test';
import assert from 'node:assert/strict';
import {
  markdownToTelegramHtml,
  splitTelegramChunks,
  isAgyAdmin,
  accountLabel,
  groupModelsByFamily,
  resolveModelAndEffort
} from './agy.js';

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
