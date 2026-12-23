import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFlasherStatusMessage,
  buildFlasherKeyboard,
  handleInternalFlasherRequest
} from './flasher.js';

const SAMPLE_STATUS = {
  free_gb: 135,
  min_free_gb: 60,
  public_url: 'https://dl-oneplus.aiths.cloud',
  builds: [
    {
      id: 'op15-glo-17.0.2.301',
      region: 'GLO',
      short_version: '17.0.2.301',
      status: 'draft',
      size: 10000000000,
      created: 1798010700,
      built: 1798012080,
      preview_url: 'https://dl-oneplus.aiths.cloud/preview/abc/file.zip',
      public_url: null,
      error: null
    },
    {
      id: 'op15-in-17.0.1.200',
      region: 'IN',
      short_version: '17.0.1.200',
      status: 'published',
      size: 10200000000,
      created: 1797000000,
      built: 1797002000,
      preview_url: null,
      public_url: 'https://dl-oneplus.aiths.cloud/files/op15-in-17.0.1.200/file.zip',
      error: null
    }
  ]
};

test('formatFlasherStatusMessage renders counts, links and banner', () => {
  const html = formatFlasherStatusMessage(SAMPLE_STATUS, '✅ <b>Đã duyệt xong</b>');
  assert.match(html, /OnePlus Flasher/);
  assert.match(html, /Chờ duyệt: <b>1<\/b>/);
  assert.match(html, /Công khai: <b>1<\/b>/);
  assert.match(html, /op15-glo-17\.0\.2\.301/);
  assert.match(html, /Tải thử gói nháp/);
  assert.match(html, /Đã duyệt xong/);
});

test('buildFlasherKeyboard creates approve/reject for drafts and unpublish for published', () => {
  const kb = buildFlasherKeyboard(SAMPLE_STATUS);
  const flat = kb.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.callback_data === 'fl:approve:op15-glo-17.0.2.301'));
  assert.ok(flat.some((b) => b.callback_data === 'fl:reject:op15-glo-17.0.2.301'));
  assert.ok(flat.some((b) => b.callback_data === 'fl:unpublish:op15-in-17.0.1.200'));
  assert.ok(flat.some((b) => b.callback_data === 'fl:check-now'));
  assert.ok(flat.some((b) => b.url === 'https://admin.aiths.cloud/oneplus?tab=flasher'));
});

test('handleInternalFlasherRequest rejects missing or invalid secret', async () => {
  const jsonResponse = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const req = new Request('https://git.aiths.cloud/internal/flasher/status', {
    headers: { 'x-internal-secret': 'wrong' }
  });
  const res = await handleInternalFlasherRequest(req, { INTERNAL_AUTH_SECRET: 'real-secret' }, '/internal/flasher/status', jsonResponse);
  assert.equal(res.status, 401);
});

test('handleInternalFlasherRequest validates action and build id', async () => {
  const jsonResponse = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const req = new Request('https://git.aiths.cloud/internal/flasher/action', {
    method: 'POST',
    headers: { 'x-internal-secret': 'real-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'rm -rf', id: '../bad' })
  });
  const res = await handleInternalFlasherRequest(req, { INTERNAL_AUTH_SECRET: 'real-secret' }, '/internal/flasher/action', jsonResponse);
  assert.equal(res.status, 400);
});
