import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDokployNotification, verifyDokploySecret } from './dokploy.js';

test('verifyDokploySecret allows open access when secret is unset', () => {
  const req = new Request('https://git.aiths.cloud/webhook/dokploy', { method: 'POST' });
  assert.equal(verifyDokploySecret(req, {}), true);
});

test('verifyDokploySecret accepts matching X-Dokploy-Secret and Bearer token, rejects wrong', () => {
  const env = { DOKPLOY_WEBHOOK_SECRET: 'super-secret-123' };

  const okHeader = new Request('https://git.aiths.cloud/webhook/dokploy', {
    method: 'POST',
    headers: { 'x-dokploy-secret': 'super-secret-123' },
  });
  assert.equal(verifyDokploySecret(okHeader, env), true);

  const okBearer = new Request('https://git.aiths.cloud/webhook/dokploy', {
    method: 'POST',
    headers: { authorization: 'Bearer super-secret-123' },
  });
  assert.equal(verifyDokploySecret(okBearer, env), true);

  const badReq = new Request('https://git.aiths.cloud/webhook/dokploy', {
    method: 'POST',
    headers: { 'x-dokploy-secret': 'wrong' },
  });
  assert.equal(verifyDokploySecret(badReq, env), false);

  const missingReq = new Request('https://git.aiths.cloud/webhook/dokploy', { method: 'POST' });
  assert.equal(verifyDokploySecret(missingReq, env), false);
});

test('formatDokployNotification formats build success with domain and buildLog buttons', () => {
  const res = formatDokployNotification({
    title: 'Build Success',
    message: 'Build completed successfully',
    projectName: 'AITHS',
    applicationName: 'pinball-sql',
    applicationType: 'application',
    buildLink: 'https://dokploy.aiths.cloud/dashboard/project/1/services/application/2',
    domains: 'pinball.aiths.cloud',
    timestamp: '2026-12-18T10:00:00.000Z',
    status: 'success',
    type: 'build',
  });

  assert.equal(res.kind, 'build-success');
  assert.match(res.text, /Deploy Thành Công/);
  assert.match(res.text, /pinball-sql/);
  assert.match(res.text, /https:\/\/pinball\.aiths\.cloud/);
  assert.equal(res.replyMarkup.inline_keyboard[0].length, 2);
  assert.equal(res.replyMarkup.inline_keyboard[0][0].url, 'https://pinball.aiths.cloud');
});

test('formatDokployNotification formats build error and escapes HTML & truncates long logs', () => {
  const longError = 'A'.repeat(2000) + '<script>alert(1)</script> FATAL_TAIL';
  const res = formatDokployNotification({
    title: 'Build Error',
    message: 'Build failed with errors',
    projectName: 'AITHS',
    applicationName: 'food-check',
    applicationType: 'compose',
    errorMessage: longError,
    buildLink: '/dashboard/project/1/services/compose/2',
    timestamp: '2026-12-18T10:00:00.000Z',
    status: 'error',
    type: 'build',
  });

  assert.equal(res.kind, 'build-error');
  assert.match(res.text, /Lỗi Build/);
  assert.match(res.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(res.text, /FATAL_TAIL/);
  assert.ok(res.text.length < 3900);
  assert.equal(
    res.replyMarkup.inline_keyboard[0][0].url,
    'https://dokploy.aiths.cloud/dashboard/project/1/services/compose/2'
  );
});

test('formatDokployNotification formats server threshold alert', () => {
  const res = formatDokployNotification({
    title: 'Server CPU Alert',
    message: 'CPU usage exceeded threshold',
    serverName: 'aiths-oracle-4-24-sg2',
    type: 'CPU',
    currentValue: 88.5,
    threshold: 80,
    timestamp: '2026-12-18T10:00:00.000Z',
    status: 'alert',
    alertType: 'server-threshold',
  });

  assert.equal(res.kind, 'server-threshold');
  assert.match(res.text, /Cảnh Báo CPU Server/);
  assert.match(res.text, /88\.5%/);
  assert.match(res.text, /80\.0%/);
});

test('formatDokployNotification handles backup, restart, cleanup and test events', () => {
  assert.equal(
    formatDokployNotification({
      title: 'Database Backup Successful',
      projectName: 'AITHS',
      applicationName: 'pg',
      databaseType: 'postgres',
      databaseName: 'dokploy',
      status: 'success',
      type: 'success',
    }).kind,
    'database-backup'
  );

  assert.equal(
    formatDokployNotification({
      title: 'Volume Backup Failed',
      projectName: 'AITHS',
      applicationName: 'pinball-sql',
      volumeName: 'pinball_sql_data',
      serviceType: 'application',
      errorMessage: 'disk full',
      status: 'error',
      type: 'error',
    }).kind,
    'volume-backup'
  );

  assert.equal(
    formatDokployNotification({
      title: 'Dokploy Backup Successful',
      backupType: 'Complete Dokploy Instance',
      backupSize: '124 MB',
      status: 'success',
      type: 'dokploy-backup',
    }).kind,
    'dokploy-backup'
  );

  assert.equal(
    formatDokployNotification({
      title: 'Dokploy Server Restarted',
      status: 'success',
      type: 'dokploy-restart',
    }).kind,
    'dokploy-restart'
  );

  assert.equal(
    formatDokployNotification({
      title: 'Docker Cleanup',
      cleanupMessage: 'Freed 1.2 GB',
      status: 'success',
      type: 'docker-cleanup',
    }).kind,
    'docker-cleanup'
  );

  const testRes = formatDokployNotification({
    title: 'Test Notification',
    message: 'Hi, From Dokploy',
  });
  assert.equal(testRes.kind, 'test');
  assert.match(testRes.text, /Kết Nối Thành Công/);
});
