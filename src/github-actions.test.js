import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  cleanActionLogTail,
  formatDuration,
  formatWorkflowRunAlert,
  getRunStatusMeta,
  getWatchedRepos,
  handleWorkflowRunWebhook,
  normalizeRepoName,
  shortRepoKey,
  verifyGithubSignature
} from './github-actions.js';

test('normalizeRepoName and shortRepoKey handle short names, full names, URLs and reject invalid', () => {
  assert.equal(normalizeRepoName('check-in-love'), 'aiThss/check-in-love');
  assert.equal(normalizeRepoName('aiThss/finance'), 'aiThss/finance');
  assert.equal(normalizeRepoName('https://github.com/aiThss/new-finance.git'), 'aiThss/new-finance');
  assert.equal(normalizeRepoName('../etc/passwd'), null);
  assert.equal(normalizeRepoName('owner/repo/extra'), null);
  assert.equal(shortRepoKey('aiThss/check-in-love'), 'check-in-love');
  assert.equal(shortRepoKey('other/repo'), 'other/repo');
});

test('getWatchedRepos deduplicates and respects GITHUB_WATCH_REPOS', () => {
  assert.deepEqual(
    getWatchedRepos({ GITHUB_WATCH_REPOS: 'check-in-love, aiThss/check-in-love, finance' }),
    ['aiThss/check-in-love', 'aiThss/finance']
  );
  assert.ok(getWatchedRepos().includes('aiThss/check-in-love'));
});

test('verifyGithubSignature validates HMAC-SHA256 when secret is configured', async () => {
  const body = JSON.stringify({ action: 'completed' });
  const secret = 'gh-secret-test';
  const digest = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

  const okReq = new Request('https://git.aiths.cloud/webhook/github', {
    method: 'POST',
    headers: { 'x-hub-signature-256': digest }
  });
  assert.equal(await verifyGithubSignature(okReq, body, { GITHUB_WEBHOOK_SECRET: secret }), true);

  const badReq = new Request('https://git.aiths.cloud/webhook/github', {
    method: 'POST',
    headers: { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }
  });
  assert.equal(await verifyGithubSignature(badReq, body, { GITHUB_WEBHOOK_SECRET: secret }), false);

  // Open when secret unset
  assert.equal(await verifyGithubSignature(badReq, body, {}), true);
});

test('cleanActionLogTail strips ANSI/timestamps and extracts error section safely', () => {
  const raw = [
    '2026-12-23T12:00:01.123456Z ##[group]Run npm test',
    '2026-12-23T12:00:02.000000Z \u001b[32mPASS\u001b[0m src/a.test.ts',
    '2026-12-23T12:00:03.000000Z \u001b[31mFAIL\u001b[0m src/b.test.ts',
    '2026-12-23T12:00:03.100000Z ##[error]Process completed with exit code 1.',
    '2026-12-23T12:00:03.200000Z ##[endgroup]'
  ].join('\n');

  const cleaned = cleanActionLogTail(raw);
  assert.doesNotMatch(cleaned, /\u001b\[/);
  assert.doesNotMatch(cleaned, /2026-12-23T/);
  assert.match(cleaned, /FAIL src\/b\.test\.ts/);
  assert.match(cleaned, /❌ Process completed with exit code 1\./);
});

test('formatWorkflowRunAlert renders PASS and FAIL with failed steps, escaped log tail and buttons', () => {
  const passPayload = {
    action: 'completed',
    repository: { full_name: 'aiThss/check-in-love' },
    workflow_run: {
      id: 991122,
      name: 'Android Patch Release',
      run_number: 42,
      head_branch: 'main',
      head_sha: 'abcdef1234567',
      head_commit: { message: 'fix(android): smooth scroll\nbody' },
      actor: { login: 'aiThss' },
      status: 'completed',
      conclusion: 'success',
      run_started_at: '2026-12-23T10:00:00Z',
      updated_at: '2026-12-23T10:02:15Z',
      html_url: 'https://github.com/aiThss/check-in-love/actions/runs/991122'
    }
  };
  const pass = formatWorkflowRunAlert(passPayload);
  assert.equal(pass.meta.label, 'PASS');
  assert.match(pass.text, /✅.*PASS.*check-in-love/);
  assert.match(pass.text, /2m 15s/);
  assert.equal(pass.replyMarkup.inline_keyboard[0][0].callback_data, 'gha:run:check-in-love:991122');

  const failPayload = {
    ...passPayload,
    workflow_run: { ...passPayload.workflow_run, conclusion: 'failure' }
  };
  const fail = formatWorkflowRunAlert(failPayload, {
    jobs: [
      {
        id: 5566,
        name: 'build-apk',
        status: 'completed',
        conclusion: 'failure',
        steps: [
          { name: 'Checkout', status: 'completed', conclusion: 'success' },
          { name: 'Assemble Release APK', status: 'completed', conclusion: 'failure' }
        ]
      }
    ],
    logTail: 'Error: <missing keystore>'
  });
  assert.equal(fail.meta.label, 'FAIL');
  assert.match(fail.text, /❌.*FAIL.*check-in-love/);
  assert.match(fail.text, /build-apk/);
  assert.match(fail.text, /Assemble Release APK/);
  assert.match(fail.text, /&lt;missing keystore&gt;/);
  assert.equal(fail.replyMarkup.inline_keyboard[0][1].callback_data, 'gha:log:check-in-love:5566');
  assert.equal(fail.replyMarkup.inline_keyboard[1][0].callback_data, 'gha:rerun:check-in-love:991122');
});

test('handleWorkflowRunWebhook ignores in_progress and skipped runs', async () => {
  const jsonResponse = (data, status = 200) => ({ status, data });
  const r1 = await handleWorkflowRunWebhook({}, { action: 'in_progress', workflow_run: { id: 1 } }, jsonResponse);
  assert.equal(r1.data.ignored, true);

  const r2 = await handleWorkflowRunWebhook(
    {},
    { action: 'completed', workflow_run: { id: 2, status: 'completed', conclusion: 'skipped' } },
    jsonResponse
  );
  assert.equal(r2.data.ignored, true);

  assert.equal(formatDuration('2026-12-23T10:00:00Z', '2026-12-23T10:00:45Z'), '45s');
  assert.equal(getRunStatusMeta('in_progress', null).icon, '🟡');
});
