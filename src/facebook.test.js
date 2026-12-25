import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFacebookUrl,
  isFacebookUrl,
  isFacebookVideoUrl,
  extractFacebookUrl,
  isLikelyAuthOnlyUrl,
  parseFacebookCookies,
  toNetscapeCookiesTxt,
  toCookieHeader,
  maskUserId,
  loadFacebookCookies,
  saveFacebookCookies,
  clearFacebookCookies,
  testFacebookCookies,
  selectBestFacebookFormat,
  decodeFacebookEscapedUrl,
  extractVideoDataFromHtml,
  processAndSendFacebook,
  handleFacebookCommand,
  handleFacebookCookieCommand,
  handleFacebookCookieReply,
  handleFacebookCallback
} from './facebook.js';

function createMemoryKv() {
  const store = new Map();
  return {
    async get(key, opts) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      const type = typeof opts === 'string' ? opts : opts?.type || 'text';
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    }
  };
}

test('Facebook URL recognition handles public, private, reel, share, group, story, and short links', () => {
  const validVideoUrls = [
    'https://www.facebook.com/watch/?v=123456789012345',
    'https://facebook.com/watch?v=123456789012345',
    'https://www.facebook.com/watch/live/?v=9988776655',
    'https://www.facebook.com/reel/987654321098765',
    'https://m.facebook.com/reels/987654321098765/',
    'https://mbasic.facebook.com/story.php?story_fbid=pfbid02abc&id=1000123',
    'https://www.facebook.com/permalink.php?story_fbid=12345&id=67890',
    'https://www.facebook.com/share/v/1AbCdEfGhI/?mibextid=wwXIfr',
    'https://www.facebook.com/share/r/1AbCdEfGhI/',
    'https://www.facebook.com/share/p/1AbCdEfGhI/',
    'https://www.facebook.com/groups/123456789/posts/987654321/',
    'https://www.facebook.com/groups/private.group/permalink/987654321/',
    'https://www.facebook.com/groups/123456789/?multi_permalinks=987654321',
    'https://www.facebook.com/somepage/videos/title-slug/555666777/',
    'https://www.facebook.com/video.php?v=123456789',
    'https://www.facebook.com/stories/1000123456789/UzpfSVNDOjEyMzQ=/',
    'https://fb.watch/abcXYZ123/',
    'https://fb.gg/v/abcXYZ123/',
    'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fwatch%2F%3Fv%3D123456789'
  ];

  for (const url of validVideoUrls) {
    assert.equal(isFacebookVideoUrl(url), true, `Expected video URL to match: ${url}`);
    assert.equal(isFacebookUrl(url), true, `Expected FB URL to match: ${url}`);
  }

  // Non-video / profile / external redirector URLs must NOT auto-trigger
  const nonVideoUrls = [
    'https://www.facebook.com/',
    'https://www.facebook.com/zuck',
    'https://www.facebook.com/profile.php?id=1000123456',
    'https://www.facebook.com/photo/?fbid=123456',
    'https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com',
    'https://www.tiktok.com/@user/video/12345'
  ];
  for (const url of nonVideoUrls) {
    assert.equal(isFacebookVideoUrl(url), false, `Expected non-video URL to be ignored: ${url}`);
  }

  // Normalization unwraps plugins/video.php and normalizes mobile subdomains
  assert.equal(
    normalizeFacebookUrl('https://m.facebook.com/reel/123456/#fragment', { requireVideoPath: true }),
    'https://www.facebook.com/reel/123456/'
  );
  assert.equal(
    normalizeFacebookUrl('https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Ffb.watch%2Fxyz123%2F'),
    'https://fb.watch/xyz123/'
  );

  // Free-text extraction + Telegram text_link entity
  assert.equal(
    extractFacebookUrl('Xem video hài này đi https://fb.watch/abc123/! Hay lắm'),
    'https://fb.watch/abc123/'
  );
  assert.equal(
    extractFacebookUrl('Bấm vào đây để xem', [{ type: 'text_link', url: 'https://www.facebook.com/share/r/1XyZ99/' }]),
    'https://www.facebook.com/share/r/1XyZ99/'
  );

  // Stories detected as auth-only
  assert.equal(isLikelyAuthOnlyUrl('https://www.facebook.com/stories/1000123/abc/'), true);
  assert.equal(isLikelyAuthOnlyUrl('https://www.facebook.com/reel/123456/'), false);
});

test('parseFacebookCookies supports header, Netscape (#HttpOnly_), JSON, and base64, and validates c_user & xs', () => {
  // 1) Raw Cookie header
  const fromHeader = parseFacebookCookies('Cookie: sb=abc123; c_user=10001234567890; xs=42%3AsecretToken99%3A2; fr=xyz');
  assert.equal(fromHeader.ok, true);
  assert.equal(fromHeader.format, 'header');
  assert.equal(fromHeader.cUser, '10001234567890');
  assert.equal(fromHeader.count, 4);
  assert.equal(maskUserId(fromHeader.cUser), '1000****7890');

  // 2) Netscape cookies.txt with #HttpOnly_ prefix (Facebook xs is always HttpOnly)
  const netscapeInput = [
    '# Netscape HTTP Cookie File',
    '.facebook.com\tTRUE\t/\tTRUE\t1999999999\tc_user\t1000999888777',
    '#HttpOnly_.facebook.com\tTRUE\t/\tTRUE\t1999999999\txs\t45%3AsessionSecretValue',
    '.google.com\tTRUE\t/\tTRUE\t1999999999\tNID\tignored_domain'
  ].join('\n');
  const fromNetscape = parseFacebookCookies(netscapeInput);
  assert.equal(fromNetscape.ok, true);
  assert.equal(fromNetscape.format, 'netscape');
  assert.equal(fromNetscape.count, 2); // google.com filtered out

  const outTxt = toNetscapeCookiesTxt(fromNetscape.cookies, 1700000000);
  assert.match(outTxt, /^# Netscape HTTP Cookie File/);
  assert.match(outTxt, /^\.facebook\.com\tTRUE\t\/\tTRUE\t1999999999\tc_user\t1000999888777$/m);
  assert.match(outTxt, /^\.facebook\.com\tTRUE\t\/\tTRUE\t1999999999\txs\t45%3AsessionSecretValue$/m);
  assert.equal(toCookieHeader(fromNetscape.cookies), 'c_user=1000999888777; xs=45%3AsessionSecretValue');

  // 3) Cookie-Editor JSON array
  const jsonInput = JSON.stringify([
    { domain: '.facebook.com', name: 'c_user', value: '1000555666777', path: '/', secure: true, expirationDate: 1999999999.5 },
    { domain: '.facebook.com', name: 'xs', value: '99%3AlongSessionToken', path: '/', secure: true },
    { domain: '.other.com', name: 'sid', value: 'skipme' }
  ]);
  const fromJson = parseFacebookCookies(jsonInput);
  assert.equal(fromJson.ok, true);
  assert.equal(fromJson.format, 'json');
  assert.equal(fromJson.count, 2);

  // 4) Base64 encoded Netscape
  const b64 = Buffer.from(netscapeInput, 'utf8').toString('base64');
  const fromB64 = parseFacebookCookies(b64);
  assert.equal(fromB64.ok, true);
  assert.equal(fromB64.cUser, '1000999888777');

  // 5) Missing xs fails clearly
  const missingXs = parseFacebookCookies('c_user=10001234567890; datr=abc123');
  assert.equal(missingXs.ok, false);
  assert.match(missingXs.error, /xs/);
});

test('loadFacebookCookies respects BOT_KV > ENV priority and testFacebookCookies classifies responses', async () => {
  const kv = createMemoryKv();
  const env = {
    BOT_KV: kv,
    FACEBOOK_COOKIES: 'c_user=1000111111111; xs=envSecretToken123'
  };

  let loaded = await loadFacebookCookies(env);
  assert.equal(loaded.configured, true);
  assert.equal(loaded.source, 'env');
  assert.equal(loaded.cUser, '1000111111111');

  const saved = await saveFacebookCookies(env, 'c_user=1000222222222; xs=kvSecretToken456');
  assert.equal(saved.ok, true);

  loaded = await loadFacebookCookies(env);
  assert.equal(loaded.source, 'kv');
  assert.equal(loaded.cUser, '1000222222222');

  await clearFacebookCookies(env);
  loaded = await loadFacebookCookies(env);
  assert.equal(loaded.source, 'env');

  // Live check mock: 302 to profile -> ok
  const okCheck = await testFacebookCookies(loaded.cookies, async () =>
    new Response(null, { status: 302, headers: { location: 'https://www.facebook.com/my.profile' } })
  );
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.status, 'ok');

  // 302 to login -> expired
  const expiredCheck = await testFacebookCookies(loaded.cookies, async () =>
    new Response(null, { status: 302, headers: { location: 'https://www.facebook.com/login.php?next=...' } })
  );
  assert.equal(expiredCheck.valid, false);
  assert.equal(expiredCheck.status, 'expired');

  // 302 to checkpoint -> checkpoint
  const cpCheck = await testFacebookCookies(loaded.cookies, async () =>
    new Response(null, { status: 302, headers: { location: 'https://www.facebook.com/checkpoint/?next=...' } })
  );
  assert.equal(cpCheck.valid, false);
  assert.equal(cpCheck.status, 'checkpoint');
});

test('selectBestFacebookFormat prefers H.264+AAC within 47MB cap and flags oversize videos cleanly', () => {
  const info = {
    title: 'Sample FB Video',
    duration: 120,
    formats: [
      { format_id: 'a1', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 2 * 1024 * 1024 },
      // 1080p too big (>47MB)
      { format_id: 'v1080', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, width: 1920, filesize: 60 * 1024 * 1024 },
      // 720p VP9 fits, 720p H.264 fits -> must prefer H.264!
      { format_id: 'v720_vp9', ext: 'webm', vcodec: 'vp09.00.31', acodec: 'none', height: 720, width: 1280, filesize: 20 * 1024 * 1024 },
      { format_id: 'v720_avc', ext: 'mp4', vcodec: 'avc1.4d401f', acodec: 'none', height: 720, width: 1280, filesize: 25 * 1024 * 1024 },
      // 360p progressive
      { format_id: 'sd', ext: 'mp4', vcodec: 'avc1.42001e', acodec: 'mp4a.40.2', height: 360, width: 640, filesize: 8 * 1024 * 1024, url: 'https://video.fbcdn.net/sd.mp4' }
    ]
  };

  const plan = selectBestFacebookFormat(info, 47 * 1024 * 1024);
  assert.equal(plan.formatSpec, 'v720_avc+a1');
  assert.equal(plan.height, 720);
  assert.equal(plan.allTooLarge, false);
  assert.equal(plan.directUrl, 'https://video.fbcdn.net/sd.mp4');

  // Huge VOD (> 75MB even at smallest format) -> allTooLarge = true
  const hugeInfo = {
    duration: 3600,
    formats: [
      { format_id: 'sd', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 360, filesize: 120 * 1024 * 1024, url: 'https://video.fbcdn.net/long.mp4' }
    ]
  };
  const hugePlan = selectBestFacebookFormat(hugeInfo, 47 * 1024 * 1024);
  assert.equal(hugePlan.allTooLarge, true);
  assert.equal(hugePlan.directUrl, 'https://video.fbcdn.net/long.mp4');
});

test('extractVideoDataFromHtml decodes HD/SD URLs, embedded video_id, and login walls', () => {
  assert.equal(
    decodeFacebookEscapedUrl('https:\\/\\/video.xx.fbcdn.net\\/v\\/t42.mp4?efg=1\\u0026oh=abc&amp;oe=def'),
    'https://video.xx.fbcdn.net/v/t42.mp4?efg=1&oh=abc&oe=def'
  );

  const publicHtml = `
    <html><head>
      <meta property="og:title" content="Test Reel &amp; Fun | Facebook">
    </head><body>
      <script>
        {"video_id":"9988776655","owner":{"name":"T\\u00e1c gi\\u1ea3"},"browser_native_hd_url":"https:\\/\\/video.fbcdn.net\\/hd.mp4?a=1\\u0026b=2","browser_native_sd_url":"https:\\/\\/video.fbcdn.net\\/sd.mp4"}
      </script>
    </body></html>
  `;
  const parsed = extractVideoDataFromHtml(publicHtml, 'https://www.facebook.com/reel/9988776655/');
  assert.equal(parsed.hdUrl, 'https://video.fbcdn.net/hd.mp4?a=1&b=2');
  assert.equal(parsed.sdUrl, 'https://video.fbcdn.net/sd.mp4');
  assert.equal(parsed.embeddedVideoId, '9988776655');
  assert.equal(parsed.title, 'Test Reel & Fun');
  assert.equal(parsed.author, 'Tác giả');
  assert.equal(parsed.requiresAuth, false);

  const privateHtml = '<html><body><form id="login_form">Log in to Facebook</form></body></html>';
  const gated = extractVideoDataFromHtml(privateHtml, 'https://www.facebook.com/login/?next=...');
  assert.equal(gated.videoUrl, null);
  assert.equal(gated.requiresAuth, true);
});

test('processAndSendFacebook enforces 2-stage Public -> Private fallback and Admin-only cookie access', async () => {
  const originalFetch = globalThis.fetch;
  const tgCalls = [];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.telegram.org/bot')) {
      const method = u.split('/').pop();
      let payload = null;
      if (init.body instanceof FormData) {
        payload = Object.fromEntries(init.body.entries());
      } else if (typeof init.body === 'string') {
        payload = JSON.parse(init.body);
      }
      tgCalls.push({ method, payload });
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  try {
    const kv = createMemoryKv();
    const env = {
      BOT_TOKEN: 'test-token',
      ADMIN_CHAT_IDS: '111',
      BOT_KV: kv
    };
    await saveFacebookCookies(env, 'c_user=1000123456789; xs=secretPrivateSession999');

    // Case 1: Public video succeeds in Stage 1 WITHOUT passing cookies
    const seenCookiesCase1 = [];
    await processAndSendFacebook(env, '111', 'https://fb.watch/public123/', {
      fromId: '111',
      deps: {
        downloadWithYtDlp: async (_env, _url, { cookies }) => {
          seenCookiesCase1.push(cookies);
          return {
            available: true,
            success: true,
            tooLarge: false,
            buffer: Buffer.from('fake-mp4-bytes'),
            filename: 'facebook.mp4',
            size: 14,
            title: 'Public Clip',
            author: 'Page A',
            width: 720,
            height: 1280,
            duration: 12,
            webpageUrl: 'https://www.facebook.com/watch/?v=12345'
          };
        }
      }
    });
    assert.deepEqual(seenCookiesCase1, [null]);
    const sendVideo1 = tgCalls.find((c) => c.method === 'sendVideo');
    assert.ok(sendVideo1);
    assert.doesNotMatch(sendVideo1.payload.caption, /Riêng tư/);

    // Case 2: Private video fails Stage 1 -> Admin automatically retries Stage 2 WITH cookies
    tgCalls.length = 0;
    const seenCookiesCase2 = [];
    await processAndSendFacebook(env, '111', 'https://www.facebook.com/groups/999/posts/888/', {
      fromId: '111',
      deps: {
        downloadWithYtDlp: async (_env, _url, { cookies }) => {
          seenCookiesCase2.push(Boolean(cookies?.length));
          if (!cookies) {
            return { available: true, success: false, requiresAuth: true, error: 'This video is private' };
          }
          return {
            available: true,
            success: true,
            tooLarge: false,
            buffer: Buffer.from('private-mp4-bytes'),
            filename: 'facebook.mp4',
            size: 17,
            title: 'Group Secret Video',
            author: 'Friend B',
            width: 1280,
            height: 720,
            duration: 30,
            webpageUrl: 'https://www.facebook.com/groups/999/posts/888/'
          };
        },
        extractFacebookFromHtml: async () => ({ success: false, requiresAuth: true, error: 'Login required' })
      }
    });
    assert.deepEqual(seenCookiesCase2, [false, true]);
    const sendVideo2 = tgCalls.find((c) => c.method === 'sendVideo');
    assert.ok(sendVideo2);
    assert.match(sendVideo2.payload.caption, /Riêng tư/);

    // Case 3: Non-admin user MUST NOT use Admin's cookies on private video
    tgCalls.length = 0;
    const seenCookiesCase3 = [];
    await processAndSendFacebook(env, '99999', 'https://www.facebook.com/groups/999/posts/888/', {
      fromId: '99999',
      deps: {
        downloadWithYtDlp: async (_env, _url, { cookies }) => {
          seenCookiesCase3.push(Boolean(cookies?.length));
          return { available: true, success: false, requiresAuth: true, error: 'Login required' };
        },
        extractFacebookFromHtml: async () => ({ success: false, requiresAuth: true, error: 'Login required' })
      }
    });
    assert.deepEqual(seenCookiesCase3, [false]);
    assert.equal(tgCalls.some((c) => c.method === 'sendVideo'), false);
    const denyMsg = tgCalls.filter((c) => c.method === 'sendMessage').pop();
    assert.match(denyMsg.payload.text, /quản trị viên/);

    // Case 4: /fbcookie in group chat rejects & immediately deletes message to prevent leak
    tgCalls.length = 0;
    await handleFacebookCookieCommand(env, '-10012345', 'c_user=1000123456789; xs=leakedSecret123', {
      message_id: 777,
      chat: { id: -10012345, type: 'supergroup' },
      from: { id: 111 }
    });
    assert.equal(
      tgCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 777),
      true
    );
    const groupWarn = tgCalls.find((c) => c.method === 'sendMessage');
    assert.match(groupWarn.payload.text, /chat riêng/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('handleFacebookCookieCommand and handleFacebookCookieReply support DM text & uploaded cookies.txt file', async () => {
  const originalFetch = globalThis.fetch;
  const tgCalls = [];

  const sampleNetscapeDoc = [
    '# Netscape HTTP Cookie File',
    '.facebook.com\tTRUE\t/\tTRUE\t1999999999\tc_user\t1000777666555',
    '#HttpOnly_.facebook.com\tTRUE\t/\tTRUE\t1999999999\txs\t42%3AfileUploadSecret999'
  ].join('\n');

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://www.facebook.com/me') {
      return new Response(null, { status: 302, headers: { location: 'https://www.facebook.com/my.real.profile' } });
    }
    if (u === 'https://api.telegram.org/file/bottest-token/docs/cookies.txt') {
      return new Response(sampleNetscapeDoc, { status: 200 });
    }
    if (u.startsWith('https://api.telegram.org/bot')) {
      const method = u.split('/').pop();
      const payload = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      tgCalls.push({ method, payload });
      const result = method === 'getFile' ? { file_path: 'docs/cookies.txt' } : { message_id: tgCalls.length };
      return new Response(JSON.stringify({ ok: true, result }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  try {
    const kv = createMemoryKv();
    const env = { BOT_TOKEN: 'test-token', ADMIN_CHAT_IDS: '111', BOT_KV: kv };

    // 1) DM /fbcookie with pasted cookie string
    await handleFacebookCookieCommand(env, 111, 'c_user=1000888777666; xs=42%3AvalidSessionTokenXYZ; datr=abc', {
      message_id: 505,
      chat: { id: 111, type: 'private' },
      from: { id: 111 }
    });
    assert.equal(tgCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 505), true);
    const reply1 = tgCalls.find((c) => c.method === 'sendMessage');
    assert.match(reply1.payload.text, /1000\*\*\*\*7666/);
    assert.match(reply1.payload.text, /hoạt động tốt/);
    assert.doesNotMatch(reply1.payload.text, /validSessionTokenXYZ/);

    // 2) DM ForceReply with uploaded cookies.txt document
    tgCalls.length = 0;
    await handleFacebookCookieReply(env, {
      message_id: 606,
      chat: { id: 111, type: 'private' },
      from: { id: 111 },
      document: { file_id: 'doc-1', file_name: 'cookies.txt', file_size: sampleNetscapeDoc.length }
    });
    assert.equal(tgCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 606), true);
    const loaded = await loadFacebookCookies(env);
    assert.equal(loaded.configured, true);
    assert.equal(loaded.cUser, '1000777666555');

    // 3) Callback fb:cookie_clear_yes clears KV cookie
    tgCalls.length = 0;
    await handleFacebookCallback(env, {
      id: 'cb-1',
      data: 'fb:cookie_clear_yes',
      from: { id: 111 },
      message: { message_id: 707, chat: { id: 111, type: 'private' } }
    });
    const afterClear = await loadFacebookCookies(env);
    assert.equal(afterClear.configured, false);

    // 4) /fb with no arg sends ForceReply prompt
    tgCalls.length = 0;
    await handleFacebookCommand(env, 111, '', { from: { id: 111 } });
    const promptMsg = tgCalls.find((c) => c.method === 'sendMessage');
    assert.equal(promptMsg.payload.reply_markup.force_reply, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
