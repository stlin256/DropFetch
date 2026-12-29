import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { configuration } from '../src/config.mjs';
import { createApplication } from '../src/app.mjs';
import { sanitizeName, sanitizeMime } from '../src/inbox.mjs';

const SESSION_COOKIE = '__Host-inbox_session';
const ORIGIN = 'https://inbox.test';

function envFor(root) {
  return {
    PUBLIC_URL: ORIGIN,
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'test-client',
    OIDC_CLIENT_SECRET: 'test-secret',
    ALLOWED_SUBJECTS: 'subject-a,subject-b',
    LISTEN_HOST: '127.0.0.1',
    LISTEN_PORT: '4193',
    DATA_DIR: join(root, 'data'),
    INBOX_DIR: join(root, 'inbox'),
  };
}

async function boot(config) {
  const app = await createApplication(config);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  return app;
}

async function startApp(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dropfetch-test-'));
  const config = configuration(envFor(root));
  Object.assign(config, overrides);
  const app = await boot(config);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { app, config, root };
}

function sessionCookie(app, subject = 'subject-a') {
  const token = app.store.createSession({
    subject, displayName: '测试用户', userAgent: 'node-test', now: Date.now(), maxAge: 86_400_000,
  });
  return `${SESSION_COOKIE}=${token}`;
}

function call(app, {
  method = 'GET', path = '/', cookie, origin, headers = {}, body,
} = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { Host: app.config.publicUrl.host, Connection: 'close', ...headers };
    if (cookie) requestHeaders.Cookie = cookie;
    if (origin) requestHeaders.Origin = origin;
    let payload;
    if (body !== undefined) {
      payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
      if (requestHeaders['Content-Length'] === undefined && requestHeaders['Transfer-Encoding'] === undefined) {
        requestHeaders['Content-Length'] = payload.length;
      }
    }
    const request = http.request({
      host: '127.0.0.1', port: app.server.address().port, method, path, headers: requestHeaders,
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const raw = Buffer.concat(chunks);
        const type = String(response.headers['content-type'] || '');
        let json = null;
        if (type.includes('application/json')) {
          try { json = JSON.parse(raw.toString('utf8')); } catch { json = null; }
        }
        resolve({
          status: response.statusCode, headers: response.headers, raw,
          text: raw.toString('utf8'), json,
        });
      });
    });
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function createUpload(app, cookie, {
  name = 'hello.txt', size = 11, type = 'text/plain', folderId = null,
  sourceMtime, prefixSha256, prefixBytes,
} = {}) {
  const body = { name, size, type, folderId };
  if (sourceMtime !== undefined) body.sourceMtime = sourceMtime;
  if (prefixSha256 !== undefined) body.prefixSha256 = prefixSha256;
  if (prefixBytes !== undefined) body.prefixBytes = prefixBytes;
  return call(app, {
    method: 'POST', path: '/api/uploads', cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function putChunk(app, cookie, id, offset, data, { origin = ORIGIN, type = 'application/octet-stream' } = {}) {
  return call(app, {
    method: 'PUT', path: `/api/uploads/${id}/chunk?offset=${offset}`, cookie, origin,
    headers: { 'Content-Type': type }, body: data,
  });
}

function llmChunk(app, cookie, id, offset, data, {
  origin = ORIGIN, stream = true, includeImage = true,
} = {}) {
  const content = [{ type: 'text', text: '请描述这张图片。' }];
  if (includeImage) {
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:image/jpeg;base64,${Buffer.from(data).toString('base64')}`,
        detail: 'high',
      },
    });
  }
  return call(app, {
    method: 'POST', path: '/v1/chat/completions', cookie, origin,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'dropfetch',
      messages: [{ role: 'user', content }],
      max_tokens: 32,
      stream,
      temperature: 0.2,
      user: `${id}:${offset}`,
    }),
  });
}

function completeUpload(app, cookie, id) {
  return call(app, { method: 'POST', path: `/api/uploads/${id}/complete`, cookie, origin: ORIGIN });
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function responseSetCookies(response) {
  const value = response.headers['set-cookie'];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function cookiePair(setCookie) {
  return setCookie.split(';', 1)[0];
}

function findCookie(response, name) {
  const header = responseSetCookies(response).find(value => value.startsWith(`${name}=`));
  return header ? cookiePair(header) : null;
}

function csrfFromPage(text) {
  const match = /name="csrf" value="([^"]+)"/.exec(text);
  assert.ok(match, 'share password page should include a CSRF field');
  return match[1];
}

function jsonRequest(app, { method = 'POST', path, cookie, body }) {
  return call(app, {
    method, path, cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function createFolder(app, cookie, name, parentId = null) {
  return call(app, {
    method: 'POST', path: '/api/folders', cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, parentId }),
  });
}

async function uploadFile(app, cookie, {
  name = 'file.bin', data = Buffer.from('file'), type = 'application/octet-stream', folderId = null,
} = {}) {
  const created = await createUpload(app, cookie, { name, size: data.length, type, folderId });
  assert.equal(created.status, 201, created.text);
  const id = created.json.id;
  if (data.length) {
    const chunk = await putChunk(app, cookie, id, 0, data);
    assert.equal(chunk.status, 200, chunk.text);
  }
  const complete = await completeUpload(app, cookie, id);
  assert.equal(complete.status, 200, complete.text);
  return { id, file: complete.json.file, created: created.json, complete: complete.json };
}

async function createShare(app, cookie, {
  targetType, targetId, password = 'correct-horse-battery', passwordEnabled = true,
  expiresInHours = 1, rateLimitKib = 0, downloadLimit = 0,
} = {}) {
  const body = { targetType, targetId, passwordEnabled, expiresInHours, rateLimitKib, downloadLimit };
  if (passwordEnabled) body.password = password;
  return call(app, {
    method: 'POST', path: '/api/shares', cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function shareTokenFromUrl(value) {
  const url = new URL(value);
  const match = /^\/s\/([A-Za-z0-9_-]{24,128})$/.exec(url.pathname);
  assert.ok(match, 'share URL should carry a token under /s/');
  return match[1];
}

async function unlockShare(app, token, password, { origin = ORIGIN } = {}) {
  const page = await call(app, { path: `/s/${token}` });
  assert.equal(page.status, 401, page.text);
  const csrfCookie = findCookie(page, 'inbox_share_csrf');
  assert.ok(csrfCookie, 'share password page should set a CSRF cookie');
  const csrf = csrfFromPage(page.text);
  const response = await call(app, {
    method: 'POST', path: `/s/${token}/unlock`, origin,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: csrfCookie,
    },
    body: new URLSearchParams({ csrf, password }).toString(),
  });
  return { page, csrfCookie, response };
}

test('landing page, auth boundary, host checks and CSRF', async t => {
  const { app } = await startApp(t);

  const landing = await call(app, { path: '/' });
  assert.equal(landing.status, 200);
  assert.match(landing.text, /使用 Passkey 登录/);
  assert.match(landing.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(landing.headers['x-frame-options'], 'DENY');
  assert.equal(landing.headers['x-content-type-options'], 'nosniff');
  assert.equal(landing.headers['cache-control'], 'no-store');

  const anonymous = await call(app, { path: '/api/state' });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.json.error.code, 'unauthorized');

  const cookie = sessionCookie(app);
  const state = await call(app, { path: '/api/state', cookie });
  assert.equal(state.status, 200);
  assert.equal(state.json.user.name, '测试用户');
  assert.equal(state.json.pending.length, 0);
  assert.equal(state.json.usage.liveFileCount, 0);
  assert.equal(state.json.usage.trashFileCount, 0);
  assert.equal(state.json.counts.folderCount, 0);
  assert.equal(state.json.counts.shareCount, 0);
  assert.deepEqual(Object.keys(state.json).sort(), ['counts', 'limits', 'pending', 'usage', 'user']);

  const wrongHost = await call(app, { path: '/api/state', cookie, headers: { Host: 'evil.test' } });
  assert.equal(wrongHost.status, 400);
  assert.equal(wrongHost.json.error.code, 'bad_request');

  const noOrigin = await call(app, {
    method: 'POST', path: '/api/uploads', cookie,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'x', size: 1 }),
  });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.error.code, 'origin_rejected');

  const badOrigin = await call(app, {
    method: 'POST', path: '/api/uploads', cookie, origin: 'https://evil.test',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'x', size: 1 }),
  });
  assert.equal(badOrigin.status, 403);

  const badMethod = await call(app, { method: 'POST', path: '/api/state', cookie, origin: ORIGIN });
  assert.equal(badMethod.status, 405);

  const badCallback = await call(app, { path: '/auth/callback?state=not-a-flow' });
  assert.equal(badCallback.status, 401);
  assert.match(badCallback.text, /登录已过期/);
  assert.match(String(badCallback.headers['set-cookie']), /__Host-inbox_flow=;.*Max-Age=0/);

  const logout = await call(app, { method: 'POST', path: '/auth/logout', cookie, origin: ORIGIN });
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.location, '/');
  assert.match(String(logout.headers['set-cookie']), /__Host-inbox_session=;.*Max-Age=0/);
  const afterLogout = await call(app, { path: '/api/state', cookie });
  assert.equal(afterLogout.status, 401);

  const expiring = sessionCookie(app);
  app.store.db.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1000);
  const expired = await call(app, { path: '/api/state', cookie: expiring });
  assert.equal(expired.status, 401);

  const health = await call(app, { path: '/healthz' });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { status: 'running' });

  const asset = await call(app, { path: '/assets/app.js' });
  assert.equal(asset.status, 200);
  assert.match(String(asset.headers['content-type']), /javascript/);
});

test('OIDC issuers may include a path but must remain clean HTTPS URLs', () => {
  const root = join(tmpdir(), 'dropfetch-config-test');
  const config = configuration({
    ...envFor(root),
    OIDC_ISSUER: 'https://auth.test/realms/dropfetch',
  });
  assert.equal(config.issuer.pathname, '/realms/dropfetch');
  assert.throws(
    () => configuration({ ...envFor(root), PUBLIC_URL: 'https://inbox.test/path' }),
    /HTTPS origin without a path/,
  );
  assert.throws(
    () => configuration({ ...envFor(root), OIDC_ISSUER: 'https://auth.test/realms?tenant=1' }),
    /without credentials, query, or fragment/,
  );
});

test('trash directory is forced to 0700 during initialization', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dropfetch-trash-mode-'));
  const config = configuration(envFor(root));
  mkdirSync(join(root, 'inbox'), { recursive: true });
  mkdirSync(config.trashDir, { recursive: true, mode: 0o700 });
  chmodSync(config.trashDir, 0o600);
  let app;
  t.after(async () => {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  app = await boot(config);
  assert.equal(statSync(config.trashDir).mode & 0o777, 0o700);
});

test('resumable upload, isolation, download and recycle bin', async t => {
  const { app, config } = await startApp(t);
  const cookieA = sessionCookie(app, 'subject-a');
  const cookieB = sessionCookie(app, 'subject-b');
  const unsafeName = '../报告\r\nX-Evil: yes.txt';
  const payload = Buffer.from('hello world');

  const created = await createUpload(app, cookieA, { name: unsafeName, size: payload.length, type: 'text/plain' });
  assert.equal(created.status, 201);
  assert.equal(created.json.name, '.._报告X-Evil_ yes.txt');
  assert.equal(created.json.size, payload.length);
  const id = created.json.id;
  assert.match(id, /^[A-Za-z0-9_-]{16,64}$/);

  const first = await putChunk(app, cookieA, id, 0, payload.subarray(0, 6));
  assert.equal(first.status, 200);
  assert.equal(first.json.offset, 6);

  const pending = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(pending.json.pending.length, 1);
  assert.equal(pending.json.pending[0].offset, 6);

  const tooEarly = await completeUpload(app, cookieA, id);
  assert.equal(tooEarly.status, 409);
  assert.equal(tooEarly.json.error.code, 'incomplete');
  assert.equal(tooEarly.json.error.details.offset, 6);

  const stale = await putChunk(app, cookieA, id, 0, 'xxxxxx');
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'offset_mismatch');
  assert.equal(stale.json.error.details.offset, 6);

  const second = await putChunk(app, cookieA, id, 6, payload.subarray(6));
  assert.equal(second.status, 200);
  assert.equal(second.json.offset, 11);

  const complete = await completeUpload(app, cookieA, id);
  assert.equal(complete.status, 200);
  assert.equal(complete.json.file.sha256, hash(payload));
  assert.equal(complete.json.file.size, payload.length);
  assert.equal(complete.json.file.savedAs.endsWith('报告X-Evil_ yes.txt'), true);
  assert.equal(complete.json.file.savedAs.includes('/'), false);
  const savedPath = join(config.filesDir, complete.json.file.savedAs);
  assert.equal(readFileSync(savedPath, 'utf8'), payload.toString());
  assert.equal(statSync(savedPath).mode & 0o777, 0o640);

  const repeated = await completeUpload(app, cookieA, id);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.json.file.sha256, hash(payload));

  const stateAfterUpload = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(stateAfterUpload.json.usage.liveFileCount, 1);
  assert.equal(stateAfterUpload.json.usage.trashFileCount, 0);
  assert.equal(stateAfterUpload.json.pending.length, 0);

  const root = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.equal(root.status, 200);
  assert.equal(root.json.folder, null);
  assert.deepEqual(root.json.breadcrumb.map(crumb => crumb.name), ['我的文件']);
  assert.equal(root.json.folders.length, 0);
  assert.equal(root.json.files.length, 1);
  assert.equal(root.json.files[0].id, id);
  assert.equal(root.json.files[0].name, complete.json.file.name);
  assert.equal(root.json.files[0].folderId, null);
  assert.equal(root.json.totalFiles, 1);
  assert.equal(root.json.truncated, false);

  const index = JSON.parse(readFileSync(join(config.inboxDir, 'INDEX.json'), 'utf8'));
  assert.equal(index.fileCount, 1);
  assert.equal(index.files[0].sha256, hash(payload));
  assert.equal(index.files[0].folderId, null);
  assert.equal(index.files[0].folderPath, '');
  assert.equal(index.files[0].path, savedPath);
  assert.deepEqual(index.folders, []);
  assert.match(readFileSync(join(config.inboxDir, 'README.txt'), 'utf8'), /不可信内容/);

  const download = await call(app, { path: `/api/files/${id}/download`, cookie: cookieA });
  assert.equal(download.status, 200);
  assert.equal(download.raw.toString(), 'hello world');
  assert.equal(download.headers['content-type'], 'application/octet-stream');
  assert.equal(download.headers['x-content-type-options'], 'nosniff');
  assert.match(String(download.headers['content-disposition']), /^attachment; filename="download\.bin"; filename\*=UTF-8''/);
  assert.equal(/[\r\n]/.test(String(download.headers['content-disposition'])), false);
  assert.equal(download.headers['x-evil'], undefined);

  for (const request of [
    { path: `/api/files/${id}/download`, cookie: cookieB },
    { path: `/api/uploads/${id}`, cookie: cookieB },
  ]) {
    const denied = await call(app, request);
    assert.equal(denied.status, 404);
  }

  const foreignDelete = await call(app, { method: 'DELETE', path: `/api/files/${id}`, cookie: cookieB, origin: ORIGIN });
  assert.equal(foreignDelete.status, 404);
  assert.equal(readFileSync(savedPath, 'utf8'), 'hello world');
  const foreignInfo = await call(app, { path: `/api/uploads/${id}`, cookie: cookieB });
  assert.equal(foreignInfo.status, 404);

  const noOriginDelete = await call(app, { method: 'DELETE', path: `/api/files/${id}`, cookie: cookieA });
  assert.equal(noOriginDelete.status, 403);
  assert.equal(readFileSync(savedPath, 'utf8'), 'hello world');

  const trashed = await call(app, { method: 'DELETE', path: `/api/files/${id}`, cookie: cookieA, origin: ORIGIN });
  assert.equal(trashed.status, 204);
  assert.equal(statSync(savedPath, { throwIfNoEntry: false }), undefined);
  const trashPath = join(config.trashDir, complete.json.file.savedAs);
  assert.equal(readFileSync(trashPath, 'utf8'), 'hello world');

  const afterTrashState = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(afterTrashState.json.usage.fileCount, 1);
  assert.equal(afterTrashState.json.usage.liveFileCount, 0);
  assert.equal(afterTrashState.json.usage.trashFileCount, 1);
  assert.equal(afterTrashState.json.usage.trashBytes, payload.length);
  const afterTrashRoot = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.equal(afterTrashRoot.json.files.length, 0);
  assert.equal(afterTrashRoot.json.totalFiles, 0);
  const indexAfterTrash = JSON.parse(readFileSync(join(config.inboxDir, 'INDEX.json'), 'utf8'));
  assert.equal(indexAfterTrash.fileCount, 0);
  const missing = await call(app, { path: `/api/files/${id}/download`, cookie: cookieA });
  assert.equal(missing.status, 404);
  const missingInfo = await call(app, { path: `/api/uploads/${id}`, cookie: cookieA });
  assert.equal(missingInfo.status, 404);

  const trash = await call(app, { path: '/api/trash', cookie: cookieA });
  assert.equal(trash.status, 200);
  assert.equal(trash.json.total, 1);
  assert.equal(trash.json.items.length, 1);
  assert.equal(trash.json.items[0].kind, 'file');
  assert.equal(trash.json.items[0].id, id);
  assert.equal(trash.json.items[0].name, complete.json.file.name);
  assert.equal(trash.json.items[0].originalPath, complete.json.file.name);
  assert.equal(trash.json.items[0].originalFolderId, null);
  assert.equal(trash.json.items[0].size, payload.length);

  const foreignRestore = await call(app, {
    method: 'POST', path: `/api/trash/file/${id}/restore`, cookie: cookieB, origin: ORIGIN,
  });
  assert.equal(foreignRestore.status, 404);
  assert.equal(statSync(savedPath, { throwIfNoEntry: false }), undefined);

  const restored = await call(app, {
    method: 'POST', path: `/api/trash/file/${id}/restore`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(restored.status, 204);
  assert.equal(readFileSync(savedPath, 'utf8'), 'hello world');
  assert.equal(statSync(trashPath, { throwIfNoEntry: false }), undefined);
  const afterRestoreState = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(afterRestoreState.json.usage.liveFileCount, 1);
  assert.equal(afterRestoreState.json.usage.trashFileCount, 0);
  const afterRestoreRoot = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.equal(afterRestoreRoot.json.files.length, 1);
  assert.equal(afterRestoreRoot.json.files[0].id, id);
  assert.equal(afterRestoreRoot.json.files[0].folderId, null);
  const afterRestoreIndex = JSON.parse(readFileSync(join(config.inboxDir, 'INDEX.json'), 'utf8'));
  assert.equal(afterRestoreIndex.fileCount, 1);

  const trashedAgain = await call(app, { method: 'DELETE', path: `/api/files/${id}`, cookie: cookieA, origin: ORIGIN });
  assert.equal(trashedAgain.status, 204);
  const purged = await call(app, { method: 'DELETE', path: `/api/trash/file/${id}`, cookie: cookieA, origin: ORIGIN });
  assert.equal(purged.status, 204);
  assert.equal(statSync(trashPath, { throwIfNoEntry: false }), undefined);
  const trashAfterPurge = await call(app, { path: '/api/trash', cookie: cookieA });
  assert.deepEqual(trashAfterPurge.json, { items: [], total: 0 });
  const restorePurged = await call(app, {
    method: 'POST', path: `/api/trash/file/${id}/restore`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(restorePurged.status, 404);
  const afterPurgeState = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(afterPurgeState.json.usage.fileCount, 0);
  assert.equal(afterPurgeState.json.usage.usedBytes, 0);
  const afterPurgeRoot = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.equal(afterPurgeRoot.json.files.length, 0);
});

test('incomplete uploads survive a service restart', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dropfetch-restart-'));
  const config = configuration(envFor(root));
  let app;
  t.after(async () => {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  app = await boot(config);
  const token = app.store.createSession({
    subject: 'subject-a', displayName: '测试用户', userAgent: 'node-test', now: Date.now(), maxAge: 86_400_000,
  });
  const cookie = `${SESSION_COOKIE}=${token}`;
  const payload = Buffer.from('hello world');
  const created = await createUpload(app, cookie, { name: 'resume.txt', size: payload.length });
  const id = created.json.id;
  const partial = await putChunk(app, cookie, id, 0, payload.subarray(0, 5));
  assert.equal(partial.status, 200);

  await app.close();
  app = await boot(config);

  const state = await call(app, { path: '/api/state', cookie });
  assert.equal(state.status, 200);
  assert.equal(state.json.pending.length, 1);
  assert.equal(state.json.pending[0].offset, 5);

  // Simulate a stale row: the file on disk is authoritative for the resume offset.
  app.store.db.prepare('UPDATE uploads SET received_size = 0 WHERE id = ?').run(id);
  const stale = await putChunk(app, cookie, id, 0, payload.subarray(0, 5));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'offset_mismatch');
  assert.equal(stale.json.error.details.offset, 5);

  const info = await call(app, { path: `/api/uploads/${id}`, cookie });
  assert.equal(info.status, 200);
  assert.equal(info.json.offset, 0);

  const remainder = await putChunk(app, cookie, id, 5, payload.subarray(5));
  assert.equal(remainder.status, 200);
  assert.equal(remainder.json.offset, payload.length);
  const completed = await completeUpload(app, cookie, id);
  assert.equal(completed.status, 200);
  assert.equal(completed.json.file.sha256, hash(payload));
});

test('upload reservations persist source identity for resume validation', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app);
  const payload = Buffer.from('resume identity');
  const sourceMtime = 1_735_000_000_123;
  const prefixBytes = 5;
  const prefix = hash(payload.subarray(0, prefixBytes));

  const created = await createUpload(app, cookie, {
    name: 'identity.txt', size: payload.length, type: 'text/plain',
    sourceMtime, prefixSha256: prefix, prefixBytes,
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.sourceMtime, sourceMtime);
  assert.equal(created.json.prefixSha256, prefix);
  assert.equal(created.json.prefixBytes, prefixBytes);
  const id = created.json.id;

  const info = await call(app, { path: `/api/uploads/${id}`, cookie });
  assert.equal(info.status, 200);
  assert.equal(info.json.sourceMtime, sourceMtime);
  assert.equal(info.json.prefixSha256, prefix);
  assert.equal(info.json.prefixBytes, prefixBytes);

  const chunk = await putChunk(app, cookie, id, 0, payload.subarray(0, 5));
  assert.equal(chunk.status, 200);
  const state = await call(app, { path: '/api/state', cookie });
  assert.equal(state.json.pending[0].sourceMtime, sourceMtime);
  assert.equal(state.json.pending[0].prefixSha256, prefix);
  assert.equal(state.json.pending[0].prefixBytes, prefixBytes);
  const row = app.store.db.prepare(
    'SELECT source_mtime, prefix_sha256, prefix_bytes FROM uploads WHERE id = ?',
  ).get(id);
  assert.equal(row.source_mtime, sourceMtime);
  assert.equal(row.prefix_sha256, prefix);
  assert.equal(row.prefix_bytes, prefixBytes);

  const badMtime = await createUpload(app, cookie, { name: 'bad-mtime.txt', size: 1, sourceMtime: -1 });
  assert.equal(badMtime.status, 400);
  assert.equal(badMtime.json.error.code, 'invalid_source');
  const badHash = await createUpload(app, cookie, {
    name: 'bad-hash.txt', size: 1, prefixSha256: 'not-a-hash',
  });
  assert.equal(badHash.status, 400);
  assert.equal(badHash.json.error.code, 'invalid_source');
  const badType = await createUpload(app, cookie, {
    name: 'bad-type.txt', size: 1, sourceMtime: 'yesterday',
  });
  assert.equal(badType.status, 400);
  assert.equal(badType.json.error.code, 'invalid_source');
  const badPrefixBytes = await createUpload(app, cookie, {
    name: 'bad-prefix.txt', size: 1, prefixBytes: 2,
  });
  assert.equal(badPrefixBytes.status, 400);
  assert.equal(badPrefixBytes.json.error.code, 'invalid_source');
  const negativePrefixBytes = await createUpload(app, cookie, {
    name: 'bad-prefix.txt', size: 1, prefixBytes: -1,
  });
  assert.equal(negativePrefixBytes.status, 400);
  assert.equal(negativePrefixBytes.json.error.code, 'invalid_source');
});

test('startup reconciliation repairs orphaned parts and mislocated files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dropfetch-reconcile-'));
  const config = configuration(envFor(root));
  let app;
  t.after(async () => {
    if (app) await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  app = await boot(config);
  const cookie = sessionCookie(app);
  const live = await uploadFile(app, cookie, {
    name: 'live.txt', data: Buffer.from('live file'), type: 'text/plain',
  });
  const trashed = await uploadFile(app, cookie, {
    name: 'trashed.txt', data: Buffer.from('trashed file'), type: 'text/plain',
  });
  const pendingPayload = Buffer.from('still pending');
  const pending = await createUpload(app, cookie, { name: 'pending.bin', size: pendingPayload.length });
  assert.equal(pending.status, 201, pending.text);
  const pendingId = pending.json.id;
  const pendingChunk = await putChunk(app, cookie, pendingId, 0, pendingPayload.subarray(0, 4));
  assert.equal(pendingChunk.status, 200);
  const trashedResult = await call(app, {
    method: 'DELETE', path: `/api/files/${trashed.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashedResult.status, 204);
  const liveRel = app.store.db.prepare('SELECT rel_path FROM uploads WHERE id = ?').get(live.id).rel_path;
  const trashedRel = app.store.db.prepare('SELECT rel_path FROM uploads WHERE id = ?').get(trashed.id).rel_path;
  const resumeKeyBefore = app.store.getShareResumeKey();

  await app.close();
  app = null;

  // Crash windows: the filesystem has moved on, while SQLite still has the old state.
  renameSync(
    join(config.inboxDir, liveRel),
    join(config.trashDir, basename(liveRel)),
  );
  renameSync(
    join(config.trashDir, basename(trashedRel)),
    join(config.inboxDir, trashedRel),
  );
  rmSync(join(config.incomingDir, `${pendingId}.part`));
  writeFileSync(join(config.incomingDir, 'orphan.part'), 'orphan');

  app = await boot(config);
  assert.equal(app.store.getShareResumeKey(), resumeKeyBefore);

  const state = await call(app, { path: '/api/state', cookie });
  assert.equal(state.status, 200);
  assert.equal(state.json.pending.length, 0);
  assert.equal(existsSync(join(config.incomingDir, 'orphan.part')), false);
  const rootList = await call(app, { path: '/api/fs', cookie });
  assert.equal(rootList.status, 200);
  assert.deepEqual(rootList.json.files.map(file => file.name), ['live.txt']);
  const trashList = await call(app, { path: '/api/trash', cookie });
  assert.equal(trashList.status, 200);
  assert.deepEqual(trashList.json.items.map(item => item.name), ['trashed.txt']);
  const download = await call(app, { path: `/api/files/${live.id}/download`, cookie });
  assert.equal(download.status, 200);
  assert.equal(download.raw.toString(), 'live file');
  assert.equal(existsSync(join(config.trashDir, basename(trashedRel))), true);
});

test('quota, count limit and chunk length are enforced', async t => {
  const { app } = await startApp(t, {
    maxFileBytes: 16, maxTotalBytes: 24, maxFileCount: 2,
  });
  const cookie = sessionCookie(app);

  const a = await createUpload(app, cookie, { name: 'a.bin', size: 16 });
  assert.equal(a.status, 201);
  const b = await createUpload(app, cookie, { name: 'b.bin', size: 8 });
  assert.equal(b.status, 201);
  const tooMany = await createUpload(app, cookie, { name: 'c.bin', size: 0 });
  assert.equal(tooMany.status, 507);
  assert.equal(tooMany.json.error.code, 'too_many_files');

  const cancel = await call(app, {
    method: 'DELETE', path: `/api/uploads/${b.json.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(cancel.status, 204);
  const overQuota = await createUpload(app, cookie, { name: 'd.bin', size: 9 });
  assert.equal(overQuota.status, 507);
  assert.equal(overQuota.json.error.code, 'quota_exceeded');

  const fits = await createUpload(app, cookie, { name: 'e.bin', size: 8 });
  assert.equal(fits.status, 201);
  const tooBig = await createUpload(app, cookie, { name: 'f.bin', size: 17 });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.json.error.code, 'file_too_large');

  const oversizedChunk = await putChunk(app, cookie, fits.json.id, 0, Buffer.alloc(9));
  assert.equal(oversizedChunk.status, 413);
  assert.equal(oversizedChunk.json.error.code, 'file_too_large');
  const unchanged = await call(app, { path: `/api/uploads/${fits.json.id}`, cookie });
  assert.equal(unchanged.json.offset, 0);

  const wrongType = await putChunk(app, cookie, fits.json.id, 0, '12345678', { type: 'text/plain' });
  assert.equal(wrongType.status, 415);
  const noOriginChunk = await putChunk(app, cookie, fits.json.id, 0, '12345678', { origin: null });
  assert.equal(noOriginChunk.status, 403);
});

test('zero-byte files and argument validation', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app);
  const created = await createUpload(app, cookie, { name: 'empty.bin', size: 0, type: '' });
  assert.equal(created.status, 201);
  const done = await completeUpload(app, cookie, created.json.id);
  assert.equal(done.status, 200);
  assert.equal(done.json.file.size, 0);
  assert.equal(done.json.file.sha256, hash(Buffer.alloc(0)));
  const download = await call(app, { path: `/api/files/${created.json.id}/download`, cookie });
  assert.equal(download.status, 200);
  assert.equal(download.raw.length, 0);

  const badSize = await createUpload(app, cookie, { name: 'x.bin', size: -1 });
  assert.equal(badSize.status, 400);
  const wrongType = await call(app, {
    method: 'POST', path: '/api/uploads', cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ name: 'x', size: 1 }),
  });
  assert.equal(wrongType.status, 415);
  const unknown = await call(app, { path: '/api/nope', cookie });
  assert.equal(unknown.status, 404);
  const completeWithBody = await call(app, {
    method: 'POST', path: `/api/uploads/${created.json.id}/complete`, cookie, origin: ORIGIN,
    headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(completeWithBody.status, 400);
});

test('LLM-style chunk transport accepts a chat completions envelope and streams SSE', async t => {
  const { app, config } = await startApp(t);
  const cookie = sessionCookie(app);
  const state = await call(app, { path: '/api/state', cookie });
  assert.equal(state.json.limits.llmChunkBytes, config.llmChunkBytes);
  assert.equal(Number.isSafeInteger(state.json.limits.llmChunkBytes), true);

  const payload = Buffer.from('llm-shaped upload payload');
  const created = await createUpload(app, cookie, {
    name: 'llm-shape.txt', size: payload.length, type: 'text/plain',
  });
  assert.equal(created.status, 201);
  const id = created.json.id;

  const anonymous = await llmChunk(app, undefined, id, 0, payload.subarray(0, 5));
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.json.error.type, 'authentication_error');

  const noOrigin = await llmChunk(app, cookie, id, 0, payload.subarray(0, 5), { origin: null });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.error.code, 'origin_rejected');

  const notStreaming = await llmChunk(app, cookie, id, 0, payload.subarray(0, 5), { stream: false });
  assert.equal(notStreaming.status, 400);
  assert.equal(notStreaming.json.error.code, 'invalid_request');

  const noImage = await llmChunk(app, cookie, id, 0, payload.subarray(0, 5), { includeImage: false });
  assert.equal(noImage.status, 400);
  assert.equal(noImage.json.error.type, 'invalid_request_error');

  const firstData = payload.subarray(0, 5);
  const first = await llmChunk(app, cookie, id, 0, firstData);
  assert.equal(first.status, 200);
  assert.match(String(first.headers['content-type']), /^text\/event-stream/);
  assert.equal(first.json, null);
  assert.match(first.text, /"object":"chat\.completion\.chunk"/);
  assert.match(first.text, /"finish_reason":"stop"/);
  assert.match(first.text, /data: \[DONE\]\n\n$/);

  const info = await call(app, { path: `/api/uploads/${id}`, cookie });
  assert.equal(info.status, 200);
  assert.equal(info.json.offset, firstData.length);

  const stale = await llmChunk(app, cookie, id, 0, firstData);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'offset_mismatch');
  assert.equal(stale.json.error.details.offset, firstData.length);

  const secondData = payload.subarray(firstData.length);
  const second = await llmChunk(app, cookie, id, firstData.length, secondData);
  assert.equal(second.status, 200);
  assert.match(second.text, /data: \[DONE\]\n\n$/);

  const completed = await completeUpload(app, cookie, id);
  assert.equal(completed.status, 200);
  assert.equal(completed.json.file.sha256, hash(payload));
  assert.equal(readFileSync(join(config.filesDir, completed.json.file.savedAs), 'utf8'), payload.toString());
});

test('name and MIME sanitizers remove filesystem and header hazards', () => {
  assert.equal(sanitizeName('../a/b\\c'), '.._a_b_c');
  assert.equal(sanitizeName('  line\r\nbreak\u0000.txt  '), 'linebreak.txt');
  assert.equal(sanitizeName('\u202e\u2066'), '未命名文件');
  const long = '文'.repeat(200);
  const safe = sanitizeName(long);
  assert.equal(Buffer.byteLength(safe, 'utf8') <= 180, true);
  assert.equal(safe.length > 0, true);
  assert.equal(sanitizeName('a<>:"|?*.txt'), 'a_______.txt');
  assert.equal(sanitizeMime('text/plain\r\nX: y'), 'application/octet-stream');
  assert.equal(sanitizeMime('application/pdf'), 'application/pdf');
  assert.equal(sanitizeMime(''), 'application/octet-stream');
});

test('virtual folders support hierarchy, moves, scoping and INDEX metadata', async t => {
  const { app, config } = await startApp(t);
  const cookieA = sessionCookie(app, 'subject-a');
  const cookieB = sessionCookie(app, 'subject-b');

  const projects = await createFolder(app, cookieA, 'Projects');
  assert.equal(projects.status, 201, projects.text);
  const projectFolder = projects.json.folder;
  assert.match(projectFolder.id, /^folder-[A-Za-z0-9_-]{16,56}$/);
  assert.equal(projectFolder.parentId, null);
  assert.equal(projectFolder.name, 'Projects');

  const emptyName = await createFolder(app, cookieA, '   ');
  assert.equal(emptyName.status, 400);
  assert.equal(emptyName.json.error.code, 'invalid_name');

  const duplicate = await createFolder(app, cookieA, 'projects');
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.error.code, 'folder_exists');

  const alpha = await createFolder(app, cookieA, 'Alpha', projectFolder.id);
  assert.equal(alpha.status, 201, alpha.text);
  const beta = await createFolder(app, cookieA, 'Beta');
  assert.equal(beta.status, 201, beta.text);
  const alphaFolder = alpha.json.folder;
  const betaFolder = beta.json.folder;
  const betaAlpha = await createFolder(app, cookieA, 'Alpha', betaFolder.id);
  assert.equal(betaAlpha.status, 201, betaAlpha.text);

  const missingParent = await createFolder(app, cookieA, 'Orphan', 'folder-000000000000000000000000');
  assert.equal(missingParent.status, 404);
  assert.equal(missingParent.json.error.code, 'folder_not_found');

  const nested = await uploadFile(app, cookieA, {
    name: 'report.txt', data: Buffer.from('nested report'), type: 'text/plain', folderId: alphaFolder.id,
  });
  assert.equal(nested.file.folderId, alphaFolder.id);
  const rootFile = await uploadFile(app, cookieA, {
    name: 'root.txt', data: Buffer.from('root file'), type: 'text/plain',
  });
  assert.equal(rootFile.file.folderId, null);

  const root = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.equal(root.status, 200);
  assert.equal(root.json.folder, null);
  assert.deepEqual(root.json.folders.map(folder => folder.name), ['Beta', 'Projects']);
  assert.deepEqual(root.json.files.map(file => file.name), ['root.txt']);
  assert.deepEqual(root.json.breadcrumb.map(crumb => crumb.name), ['我的文件']);
  assert.equal(root.json.totalFolders, 2);
  assert.equal(root.json.totalFiles, 1);

  const projectBrowse = await call(app, { path: `/api/fs?folder=${projectFolder.id}`, cookie: cookieA });
  assert.deepEqual(projectBrowse.json.folders.map(folder => folder.name), ['Alpha']);
  assert.equal(projectBrowse.json.files.length, 0);
  assert.deepEqual(projectBrowse.json.breadcrumb.map(crumb => crumb.name), ['我的文件', 'Projects']);

  const alphaBrowse = await call(app, { path: `/api/fs?folder=${alphaFolder.id}`, cookie: cookieA });
  assert.deepEqual(alphaBrowse.json.files.map(file => file.name), ['report.txt']);
  assert.deepEqual(alphaBrowse.json.breadcrumb.map(crumb => crumb.name), ['我的文件', 'Projects', 'Alpha']);

  const folderList = await call(app, { path: '/api/folders', cookie: cookieA });
  assert.equal(folderList.status, 200);
  assert.equal(folderList.json.folders.length, 4);
  assert.equal(folderList.json.folders.find(folder => folder.id === projectFolder.id).name, 'Projects');

  const renameProject = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${projectFolder.id}`, cookie: cookieA, body: { name: 'Documents' },
  });
  assert.equal(renameProject.status, 200, renameProject.text);
  assert.equal(renameProject.json.folder.name, 'Documents');

  const renameAlpha = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieA, body: { name: 'Reports' },
  });
  assert.equal(renameAlpha.status, 200, renameAlpha.text);
  assert.equal(renameAlpha.json.folder.name, 'Reports');

  const moveAlpha = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieA,
    body: { parentId: betaFolder.id },
  });
  assert.equal(moveAlpha.status, 200, moveAlpha.text);
  assert.equal(moveAlpha.json.folder.parentId, betaFolder.id);

  const cycle = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${betaFolder.id}`, cookie: cookieA,
    body: { parentId: alphaFolder.id },
  });
  assert.equal(cycle.status, 400);
  assert.equal(cycle.json.error.code, 'invalid_move');

  const selfCycle = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieA,
    body: { parentId: alphaFolder.id },
  });
  assert.equal(selfCycle.status, 400);
  assert.equal(selfCycle.json.error.code, 'invalid_move');

  const conflictAfterMove = await createFolder(app, cookieA, 'Reports', betaFolder.id);
  assert.equal(conflictAfterMove.status, 409);

  const toRoot = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieA, body: { parentId: null },
  });
  assert.equal(toRoot.status, 200, toRoot.text);
  assert.equal(toRoot.json.folder.parentId, null);
  const backToBeta = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieA,
    body: { parentId: betaFolder.id },
  });
  assert.equal(backToBeta.status, 200, backToBeta.text);
  assert.equal(backToBeta.json.folder.parentId, betaFolder.id);

  const renameFile = await jsonRequest(app, {
    method: 'PATCH', path: `/api/files/${rootFile.id}`, cookie: cookieA,
    body: { name: 'root-renamed.txt', folderId: alphaFolder.id },
  });
  assert.equal(renameFile.status, 200, renameFile.text);
  assert.equal(renameFile.json.file.name, 'root-renamed.txt');
  assert.equal(renameFile.json.file.folderId, alphaFolder.id);

  const fileToRoot = await jsonRequest(app, {
    method: 'PATCH', path: `/api/files/${rootFile.id}`, cookie: cookieA, body: { folderId: null },
  });
  assert.equal(fileToRoot.status, 200, fileToRoot.text);
  assert.equal(fileToRoot.json.file.folderId, null);
  const rootWithMovedFile = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.deepEqual(rootWithMovedFile.json.files.map(file => file.name), ['root-renamed.txt']);

  const fileBack = await jsonRequest(app, {
    method: 'PATCH', path: `/api/files/${rootFile.id}`, cookie: cookieA, body: { folderId: alphaFolder.id },
  });
  assert.equal(fileBack.status, 200, fileBack.text);
  assert.equal(fileBack.json.file.folderId, alphaFolder.id);

  const finalRoot = await call(app, { path: '/api/fs', cookie: cookieA });
  assert.deepEqual(finalRoot.json.folders.map(folder => folder.name), ['Beta', 'Documents']);
  assert.equal(finalRoot.json.files.length, 0);

  const betaBrowse = await call(app, { path: `/api/fs?folder=${betaFolder.id}`, cookie: cookieA });
  assert.deepEqual(betaBrowse.json.folders.map(folder => folder.name), ['Alpha', 'Reports']);

  const reportsBrowse = await call(app, { path: `/api/fs?folder=${alphaFolder.id}`, cookie: cookieA });
  assert.deepEqual(reportsBrowse.json.files.map(file => file.name), ['report.txt', 'root-renamed.txt']);
  assert.deepEqual(reportsBrowse.json.breadcrumb.map(crumb => crumb.name), ['我的文件', 'Beta', 'Reports']);

  const index = JSON.parse(readFileSync(join(config.inboxDir, 'INDEX.json'), 'utf8'));
  assert.equal(index.folders.find(folder => folder.id === projectFolder.id).path, 'Documents');
  assert.equal(index.folders.find(folder => folder.id === alphaFolder.id).path, 'Beta/Reports');
  assert.equal(index.folders.find(folder => folder.id === betaAlpha.json.folder.id).path, 'Beta/Alpha');
  assert.equal(index.files.find(file => file.id === nested.id).folderPath, 'Beta/Reports');
  assert.equal(index.files.find(file => file.id === rootFile.id).folderPath, 'Beta/Reports');
  assert.equal(index.schemaVersion, 1);
  assert.equal(Number.isSafeInteger(index.revision), true);
  const indexedRootFile = index.files.find(file => file.id === rootFile.id);
  assert.equal(indexedRootFile.relPath.startsWith('files/'), true);
  assert.equal(indexedRootFile.path, join(config.inboxDir, indexedRootFile.relPath));
  const revisionBefore = index.revision;
  const revisionFolder = await createFolder(app, cookieA, 'Revision Trigger');
  assert.equal(revisionFolder.status, 201, revisionFolder.text);
  const nextIndex = JSON.parse(readFileSync(join(config.inboxDir, 'INDEX.json'), 'utf8'));
  assert.equal(nextIndex.revision, revisionBefore + 1);

  const foreignBrowse = await call(app, { path: `/api/fs?folder=${alphaFolder.id}`, cookie: cookieB });
  assert.equal(foreignBrowse.status, 404);
  const foreignFolders = await call(app, { path: '/api/folders', cookie: cookieB });
  assert.equal(foreignFolders.json.folders.length, 0);
  const foreignChild = await createFolder(app, cookieB, 'Stolen', alphaFolder.id);
  assert.equal(foreignChild.status, 404);
  const foreignUpload = await createUpload(app, cookieB, {
    name: 'foreign.bin', size: 1, folderId: alphaFolder.id,
  });
  assert.equal(foreignUpload.status, 404);
  assert.equal(foreignUpload.json.error.code, 'folder_not_found');
  const foreignFolderPatch = await jsonRequest(app, {
    method: 'PATCH', path: `/api/folders/${alphaFolder.id}`, cookie: cookieB, body: { name: 'Hijack' },
  });
  assert.equal(foreignFolderPatch.status, 404);
  const foreignFolderDelete = await call(app, {
    method: 'DELETE', path: `/api/folders/${alphaFolder.id}`, cookie: cookieB, origin: ORIGIN,
  });
  assert.equal(foreignFolderDelete.status, 404);
  const foreignFilePatch = await jsonRequest(app, {
    method: 'PATCH', path: `/api/files/${nested.id}`, cookie: cookieB, body: { name: 'hijack.txt' },
  });
  assert.equal(foreignFilePatch.status, 404);
  const foreignFileDelete = await call(app, {
    method: 'DELETE', path: `/api/files/${nested.id}`, cookie: cookieB, origin: ORIGIN,
  });
  assert.equal(foreignFileDelete.status, 404);
  const foreignShare = await createShare(app, cookieB, {
    targetType: 'folder', targetId: alphaFolder.id,
  });
  assert.equal(foreignShare.status, 404);

  const invalidFolderUpload = await createUpload(app, cookieA, {
    name: 'x.bin', size: 1, folderId: 'folder-000000000000000000000000',
  });
  assert.equal(invalidFolderUpload.status, 404);
  assert.equal(invalidFolderUpload.json.error.code, 'folder_not_found');
  const missingBrowse = await call(app, {
    path: '/api/fs?folder=folder-000000000000000000000000', cookie: cookieA,
  });
  assert.equal(missingBrowse.status, 404);

  const stillThere = await call(app, { path: `/api/files/${nested.id}/download`, cookie: cookieA });
  assert.equal(stillThere.status, 200);
  assert.equal(stillThere.raw.toString(), 'nested report');
});

test('folder trash merges descendants and restores the whole group', async t => {
  const { app, config } = await startApp(t);
  const cookieA = sessionCookie(app, 'subject-a');
  const cookieB = sessionCookie(app, 'subject-b');

  const projectFolder = (await createFolder(app, cookieA, 'Project')).json.folder;
  const subFolder = (await createFolder(app, cookieA, 'Sub', projectFolder.id)).json.folder;
  const otherFolder = (await createFolder(app, cookieA, 'Other')).json.folder;

  const fileProject = await uploadFile(app, cookieA, {
    name: 'project.txt', data: Buffer.from('project'), type: 'text/plain', folderId: projectFolder.id,
  });
  const fileSub = await uploadFile(app, cookieA, {
    name: 'sub.txt', data: Buffer.from('sub'), type: 'text/plain', folderId: subFolder.id,
  });
  const fileOther = await uploadFile(app, cookieA, {
    name: 'other.txt', data: Buffer.from('other'), type: 'text/plain', folderId: otherFolder.id,
  });

  const projectShare = await createShare(app, cookieA, {
    targetType: 'file', targetId: fileProject.id, password: 'share-password-1',
  });
  const subShare = await createShare(app, cookieA, {
    targetType: 'folder', targetId: subFolder.id, password: 'share-password-2',
  });
  assert.equal(projectShare.status, 201, projectShare.text);
  assert.equal(subShare.status, 201, subShare.text);
  const projectShareToken = shareTokenFromUrl(projectShare.json.url);
  const subShareToken = shareTokenFromUrl(subShare.json.url);

  const trashFile = await call(app, {
    method: 'DELETE', path: `/api/files/${fileProject.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(trashFile.status, 204);
  const sharesAfterFileTrash = await call(app, { path: '/api/shares', cookie: cookieA });
  assert.equal(sharesAfterFileTrash.json.shares.length, 1);
  assert.equal(sharesAfterFileTrash.json.shares[0].id, subShare.json.share.id);
  const revokedFileShare = await call(app, { path: `/s/${projectShareToken}` });
  assert.equal(revokedFileShare.status, 404);

  const trashSub = await call(app, {
    method: 'DELETE', path: `/api/folders/${subFolder.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(trashSub.status, 204);
  const sharesAfterSubTrash = await call(app, { path: '/api/shares', cookie: cookieA });
  assert.equal(sharesAfterSubTrash.json.shares.length, 0);
  const revokedSubShare = await call(app, { path: `/s/${subShareToken}` });
  assert.equal(revokedSubShare.status, 404);

  let trash = await call(app, { path: '/api/trash', cookie: cookieA });
  assert.equal(trash.status, 200);
  assert.equal(trash.json.total, 2);
  const fileItem = trash.json.items.find(item => item.kind === 'file' && item.id === fileProject.id);
  const subItem = trash.json.items.find(item => item.kind === 'folder' && item.id === subFolder.id);
  assert.ok(fileItem);
  assert.equal(fileItem.originalPath, 'Project/project.txt');
  assert.ok(subItem);
  assert.equal(subItem.fileCount, 1);
  assert.equal(subItem.folderCount, 0);
  assert.equal(subItem.size, 3);
  assert.equal(subItem.originalPath, 'Project/Sub');
  assert.equal(statSync(join(config.filesDir, fileSub.file.savedAs), { throwIfNoEntry: false }), undefined);
  assert.equal(readFileSync(join(config.trashDir, fileSub.file.savedAs), 'utf8'), 'sub');

  const trashProject = await call(app, {
    method: 'DELETE', path: `/api/folders/${projectFolder.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(trashProject.status, 204);
  trash = await call(app, { path: '/api/trash', cookie: cookieA });
  assert.equal(trash.json.total, 1);
  assert.equal(trash.json.items.length, 1);
  const projectItem = trash.json.items[0];
  assert.equal(projectItem.kind, 'folder');
  assert.equal(projectItem.id, projectFolder.id);
  assert.equal(projectItem.name, 'Project');
  assert.equal(projectItem.originalPath, 'Project');
  assert.equal(projectItem.fileCount, 2);
  assert.equal(projectItem.folderCount, 1);
  assert.equal(projectItem.size, 10);

  assert.equal(statSync(join(config.filesDir, fileProject.file.savedAs), { throwIfNoEntry: false }), undefined);
  assert.equal(statSync(join(config.filesDir, fileSub.file.savedAs), { throwIfNoEntry: false }), undefined);
  assert.equal(statSync(join(config.filesDir, fileOther.file.savedAs)).isFile(), true);
  assert.equal(readFileSync(join(config.trashDir, fileProject.file.savedAs), 'utf8'), 'project');

  const restoreChildFile = await call(app, {
    method: 'POST', path: `/api/trash/file/${fileProject.id}/restore`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(restoreChildFile.status, 409);
  assert.equal(restoreChildFile.json.error.code, 'not_trash_root');
  const restoreChildFolder = await call(app, {
    method: 'POST', path: `/api/trash/folder/${subFolder.id}/restore`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(restoreChildFolder.status, 409);
  assert.equal(restoreChildFolder.json.error.code, 'not_trash_root');
  const purgeChildFolder = await call(app, {
    method: 'DELETE', path: `/api/trash/folder/${subFolder.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(purgeChildFolder.status, 409);
  const foreignRestore = await call(app, {
    method: 'POST', path: `/api/trash/folder/${projectFolder.id}/restore`, cookie: cookieB, origin: ORIGIN,
  });
  assert.equal(foreignRestore.status, 404);

  const restoreProject = await call(app, {
    method: 'POST', path: `/api/trash/folder/${projectFolder.id}/restore`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(restoreProject.status, 204);
  const projectBrowse = await call(app, { path: `/api/fs?folder=${projectFolder.id}`, cookie: cookieA });
  assert.deepEqual(projectBrowse.json.folders.map(folder => folder.name), ['Sub']);
  assert.deepEqual(projectBrowse.json.files.map(file => file.name), ['project.txt']);
  const subBrowse = await call(app, { path: `/api/fs?folder=${subFolder.id}`, cookie: cookieA });
  assert.deepEqual(subBrowse.json.files.map(file => file.name), ['sub.txt']);
  const otherBrowse = await call(app, { path: `/api/fs?folder=${otherFolder.id}`, cookie: cookieA });
  assert.deepEqual(otherBrowse.json.files.map(file => file.name), ['other.txt']);
  assert.equal(statSync(join(config.filesDir, fileProject.file.savedAs)).isFile(), true);
  assert.equal(statSync(join(config.filesDir, fileSub.file.savedAs)).isFile(), true);
  assert.equal(statSync(join(config.trashDir, fileSub.file.savedAs), { throwIfNoEntry: false }), undefined);
  const stateAfterRestore = await call(app, { path: '/api/state', cookie: cookieA });
  assert.equal(stateAfterRestore.json.usage.liveFileCount, 3);
  assert.equal(stateAfterRestore.json.usage.trashFileCount, 0);
  assert.equal(stateAfterRestore.json.usage.trashBytes, 0);

  const sharesAfterRestore = await call(app, { path: '/api/shares', cookie: cookieA });
  assert.equal(sharesAfterRestore.json.shares.length, 0);

  const trashAgain = await call(app, {
    method: 'DELETE', path: `/api/folders/${projectFolder.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(trashAgain.status, 204);
  const purgeProject = await call(app, {
    method: 'DELETE', path: `/api/trash/folder/${projectFolder.id}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(purgeProject.status, 204);
  const missingSub = await call(app, { path: `/api/fs?folder=${subFolder.id}`, cookie: cookieA });
  assert.equal(missingSub.status, 404);
  const missingProject = await call(app, { path: `/api/fs?folder=${projectFolder.id}`, cookie: cookieA });
  assert.equal(missingProject.status, 404);
  assert.equal(statSync(join(config.filesDir, fileProject.file.savedAs), { throwIfNoEntry: false }), undefined);
  assert.equal(statSync(join(config.filesDir, fileSub.file.savedAs), { throwIfNoEntry: false }), undefined);
  assert.equal(statSync(join(config.filesDir, fileOther.file.savedAs)).isFile(), true);
  const finalTrash = await call(app, { path: '/api/trash', cookie: cookieA });
  assert.equal(finalTrash.json.total, 0);
});

test('trash counts toward quota and can be emptied', async t => {
  const { app } = await startApp(t, { maxFileBytes: 16, maxTotalBytes: 16, maxFileCount: 2 });
  const cookie = sessionCookie(app);

  const big = await uploadFile(app, cookie, { name: 'full.bin', data: Buffer.alloc(16, 65) });
  const trashBig = await call(app, {
    method: 'DELETE', path: `/api/files/${big.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashBig.status, 204);
  const stateWithTrash = await call(app, { path: '/api/state', cookie });
  assert.equal(stateWithTrash.json.usage.fileCount, 1);
  assert.equal(stateWithTrash.json.usage.liveFileCount, 0);
  assert.equal(stateWithTrash.json.usage.trashFileCount, 1);
  assert.equal(stateWithTrash.json.usage.trashBytes, 16);

  const blockedByQuota = await createUpload(app, cookie, { name: 'tiny.bin', size: 1 });
  assert.equal(blockedByQuota.status, 507);
  assert.equal(blockedByQuota.json.error.code, 'quota_exceeded');

  const purgeBig = await call(app, {
    method: 'DELETE', path: `/api/trash/file/${big.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(purgeBig.status, 204);

  const a = await uploadFile(app, cookie, { name: 'a.bin', data: Buffer.from('a') });
  const b = await uploadFile(app, cookie, { name: 'b.bin', data: Buffer.from('b') });
  const trashA = await call(app, {
    method: 'DELETE', path: `/api/files/${a.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashA.status, 204);
  const blockedByCount = await createUpload(app, cookie, { name: 'c.bin', size: 1 });
  assert.equal(blockedByCount.status, 507);
  assert.equal(blockedByCount.json.error.code, 'too_many_files');

  const purgeA = await call(app, {
    method: 'DELETE', path: `/api/trash/file/${a.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(purgeA.status, 204);
  const c = await uploadFile(app, cookie, { name: 'c.bin', data: Buffer.from('c') });
  const stateFull = await call(app, { path: '/api/state', cookie });
  assert.equal(stateFull.json.usage.fileCount, 2);
  assert.equal(stateFull.json.usage.liveFileCount, 2);

  const trashB = await call(app, {
    method: 'DELETE', path: `/api/files/${b.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashB.status, 204);
  const trashC = await call(app, {
    method: 'DELETE', path: `/api/files/${c.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashC.status, 204);
  const empty = await call(app, { method: 'DELETE', path: '/api/trash', cookie, origin: ORIGIN });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { files: 2, folders: 0 });
  const afterEmpty = await call(app, { path: '/api/trash', cookie });
  assert.deepEqual(afterEmpty.json, { items: [], total: 0 });
  const stateAfterEmpty = await call(app, { path: '/api/state', cookie });
  assert.equal(stateAfterEmpty.json.usage.fileCount, 0);
  assert.equal(stateAfterEmpty.json.usage.liveFileCount, 0);
});

test('folder shares support optional passwords, enforce CSRF and stay inside the shared scope', async t => {
  const { app } = await startApp(t);
  const cookieA = sessionCookie(app, 'subject-a');
  const cookieB = sessionCookie(app, 'subject-b');

  const sharedFolder = (await createFolder(app, cookieA, 'Shared Reports')).json.folder;
  const subFolder = (await createFolder(app, cookieA, 'Sub', sharedFolder.id)).json.folder;
  const outsideFolder = (await createFolder(app, cookieA, 'Private')).json.folder;
  const sharedFile = await uploadFile(app, cookieA, {
    name: 'inside.txt', data: Buffer.from('inside'), type: 'text/plain', folderId: sharedFolder.id,
  });
  const subFile = await uploadFile(app, cookieA, {
    name: 'sub.txt', data: Buffer.from('sub file'), type: 'text/plain', folderId: subFolder.id,
  });
  const outsideFile = await uploadFile(app, cookieA, {
    name: 'outside.txt', data: Buffer.from('outside'), type: 'text/plain', folderId: outsideFolder.id,
  });

  const folderShare = await createShare(app, cookieA, {
    targetType: 'folder', targetId: sharedFolder.id, password: 'secret-pass-1', expiresInHours: 24,
  });
  assert.equal(folderShare.status, 201, folderShare.text);
  const shareId = folderShare.json.share.id;
  const token = shareTokenFromUrl(folderShare.json.url);
  assert.equal(folderShare.json.url, `${ORIGIN}/s/${token}`);
  assert.equal(folderShare.json.share.targetType, 'folder');
  assert.equal(folderShare.json.share.targetId, sharedFolder.id);
  assert.equal(folderShare.json.share.rateLimitBytes, 0);
  assert.equal(Object.hasOwn(folderShare.json.share, 'passwordHash'), false);
  assert.equal(JSON.stringify(folderShare.json).includes('secret-pass-1'), false);

  const row = app.store.db.prepare(
    'SELECT password_hash, token_hash, target_type, target_id FROM shares WHERE id = ?',
  ).get(shareId);
  assert.equal(row.password_hash.startsWith('scrypt$16384$8$1$'), true);
  assert.equal(row.password_hash.includes('secret-pass-1'), false);
  assert.equal(row.token_hash.length, 64);
  assert.equal(row.token_hash.includes(token), false);
  assert.equal(row.target_type, 'folder');
  assert.equal(row.target_id, sharedFolder.id);

  const shares = await call(app, { path: '/api/shares', cookie: cookieA });
  assert.equal(shares.status, 200);
  assert.equal(shares.json.shares.length, 1);
  assert.equal(shares.json.shares[0].id, shareId);
  assert.equal(shares.json.shares[0].targetName, 'Shared Reports');
  assert.equal(shares.json.shares[0].targetPath, 'Shared Reports');
  assert.equal(shares.json.shares[0].available, true);
  assert.equal(shares.json.shares[0].expired, false);
  assert.equal('passwordHash' in shares.json.shares[0], false);
  assert.equal(JSON.stringify(shares.json).includes('passwordHash'), false);
  assert.equal(JSON.stringify(shares.json).includes(token), false);
  const sharesForB = await call(app, { path: '/api/shares', cookie: cookieB });
  assert.equal(sharesForB.json.shares.length, 0);

  const shortPassword = await createShare(app, cookieA, {
    targetType: 'folder', targetId: sharedFolder.id, password: 'abc',
  });
  assert.equal(shortPassword.status, 400);
  assert.equal(shortPassword.json.error.code, 'invalid_password');
  const badExpiry = await createShare(app, cookieA, {
    targetType: 'folder', targetId: sharedFolder.id, expiresInHours: 0,
  });
  assert.equal(badExpiry.status, 400);
  assert.equal(badExpiry.json.error.code, 'invalid_expiry');
  const badRate = await createShare(app, cookieA, {
    targetType: 'folder', targetId: sharedFolder.id, rateLimitKib: -1,
  });
  assert.equal(badRate.status, 400);
  assert.equal(badRate.json.error.code, 'invalid_rate_limit');
  const badType = await createShare(app, cookieA, {
    targetType: 'bogus', targetId: sharedFile.id,
  });
  assert.equal(badType.status, 400);
  assert.equal(badType.json.error.code, 'invalid_target');
  const badTarget = await createShare(app, cookieA, {
    targetType: 'folder', targetId: 'folder-000000000000000000000000',
  });
  assert.equal(badTarget.status, 404);
  const foreignTarget = await createShare(app, cookieB, {
    targetType: 'folder', targetId: sharedFolder.id,
  });
  assert.equal(foreignTarget.status, 404);
  const noOriginShare = await call(app, {
    method: 'POST', path: '/api/shares', cookie: cookieA,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetType: 'folder', targetId: sharedFolder.id, password: 'secret-pass-1', expiresInHours: 1 }),
  });
  assert.equal(noOriginShare.status, 403);

  const passwordPage = await call(app, { path: `/s/${token}` });
  assert.equal(passwordPage.status, 401);
  assert.match(passwordPage.text, /请输入提取密码/);
  assert.equal(passwordPage.text.includes('Shared Reports'), false);
  assert.equal(passwordPage.text.includes('inside.txt'), false);
  assert.equal(passwordPage.text.includes('sub.txt'), false);
  assert.equal(passwordPage.text.includes('outside.txt'), false);
  const pageCookies = responseSetCookies(passwordPage);
  const csrfHeader = pageCookies.find(value => value.startsWith('inbox_share_csrf='));
  assert.ok(csrfHeader);
  assert.match(csrfHeader, new RegExp(`Path=/s/${token}(?:;|$)`));
  assert.match(csrfHeader, /; Secure;/);
  assert.match(csrfHeader, /HttpOnly/);
  assert.equal(pageCookies.some(value => value.startsWith('inbox_share_grant=')), false);
  const csrfCookie = cookiePair(csrfHeader);
  const csrf = csrfFromPage(passwordPage.text);

  const noCsrf = await call(app, {
    method: 'POST', path: `/s/${token}/unlock`, origin: ORIGIN,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
    body: new URLSearchParams({ password: 'secret-pass-1' }).toString(),
  });
  assert.equal(noCsrf.status, 403);
  const badOrigin = await call(app, {
    method: 'POST', path: `/s/${token}/unlock`, origin: 'https://evil.test',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
    body: new URLSearchParams({ csrf, password: 'secret-pass-1' }).toString(),
  });
  assert.equal(badOrigin.status, 403);
  assert.match(badOrigin.text, /请求来源不被允许/);

  const wrongPassword = await unlockShare(app, token, 'wrong-password');
  assert.equal(wrongPassword.response.status, 401);
  assert.match(wrongPassword.response.text, /密码不正确/);
  assert.equal(responseSetCookies(wrongPassword.response).some(value => value.startsWith('inbox_share_grant=')), false);

  const nullOrigin = await unlockShare(app, token, 'secret-pass-1', { origin: 'null' });
  assert.equal(nullOrigin.response.status, 303);

  const unlocked = await unlockShare(app, token, 'secret-pass-1');
  assert.equal(unlocked.response.status, 303);
  assert.equal(unlocked.response.headers.location, `/s/${token}`);
  const unlockCookies = responseSetCookies(unlocked.response);
  const grantHeader = unlockCookies.find(value => value.startsWith('inbox_share_grant='));
  assert.ok(grantHeader);
  assert.match(grantHeader, new RegExp(`Path=/s/${token}(?:;|$)`));
  assert.match(grantHeader, /; Secure;/);
  assert.match(grantHeader, /HttpOnly/);
  assert.ok(unlockCookies.some(value => value.startsWith('inbox_share_csrf=;') && /Max-Age=0/.test(value)));
  const grantCookie = cookiePair(grantHeader);

  const rootPage = await call(app, { path: `/s/${token}`, cookie: grantCookie });
  assert.equal(rootPage.status, 200);
  assert.match(rootPage.text, /共享文件夹/);
  assert.match(rootPage.text, /Shared Reports/);
  assert.match(rootPage.text, /inside\.txt/);
  assert.equal(rootPage.text.includes('sub.txt'), false);
  assert.ok(rootPage.text.includes(`?folder=${subFolder.id}`));
  assert.equal(rootPage.text.includes('outside.txt'), false);
  assert.equal(rootPage.text.includes('Private'), false);

  const subPage = await call(app, { path: `/s/${token}?folder=${subFolder.id}`, cookie: grantCookie });
  assert.equal(subPage.status, 200);
  assert.match(subPage.text, /Shared Reports/);
  assert.match(subPage.text, /Sub/);
  assert.match(subPage.text, /sub\.txt/);
  assert.equal(subPage.text.includes('inside.txt'), false);
  assert.equal(subPage.text.includes('outside.txt'), false);

  const outsideBrowse = await call(app, {
    path: `/s/${token}?folder=${outsideFolder.id}`, cookie: grantCookie,
  });
  assert.equal(outsideBrowse.status, 404);

  const directInside = await call(app, {
    path: `/s/${token}/file/${sharedFile.id}`, cookie: grantCookie,
  });
  assert.equal(directInside.status, 200);
  assert.equal(directInside.raw.toString(), 'inside');
  assert.match(String(directInside.headers['content-disposition']), /^attachment;/);
  const directSub = await call(app, { path: `/s/${token}/file/${subFile.id}`, cookie: grantCookie });
  assert.equal(directSub.status, 200);
  assert.equal(directSub.raw.toString(), 'sub file');
  const directOutside = await call(app, {
    path: `/s/${token}/file/${outsideFile.id}`, cookie: grantCookie,
  });
  assert.equal(directOutside.status, 404);
  const noGrantDownload = await call(app, { path: `/s/${token}/file/${sharedFile.id}` });
  assert.equal(noGrantDownload.status, 303);
  assert.equal(noGrantDownload.headers.location, `/s/${token}`);

  const apiWithGrant = await call(app, { path: '/api/state', cookie: grantCookie });
  assert.equal(apiWithGrant.status, 401);
  const apiFolderWithGrant = await call(app, {
    path: `/api/fs?folder=${sharedFolder.id}`, cookie: grantCookie,
  });
  assert.equal(apiFolderWithGrant.status, 401);

  const revoked = await call(app, {
    method: 'DELETE', path: `/api/shares/${shareId}`, cookie: cookieA, origin: ORIGIN,
  });
  assert.equal(revoked.status, 204);
  const afterRevoke = await call(app, { path: `/s/${token}` });
  assert.equal(afterRevoke.status, 404);
  const afterRevokeDownload = await call(app, {
    path: `/s/${token}/file/${sharedFile.id}`, cookie: grantCookie,
  });
  assert.equal(afterRevokeDownload.status, 404);
  const sharesAfterRevoke = await call(app, { path: '/api/shares', cookie: cookieA });
  assert.equal(sharesAfterRevoke.json.shares.length, 0);
});

test('share passwords are optional, accept four characters, and downloads can be capped', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app, 'subject-a');
  const file = await uploadFile(app, cookie, {
    name: 'capped.txt', data: Buffer.from('capped content'), type: 'text/plain',
  });

  const noPassword = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 2,
  });
  assert.equal(noPassword.status, 201, noPassword.text);
  assert.equal(noPassword.json.share.hasPassword, false);
  assert.equal(noPassword.json.share.downloadLimit, 2);
  const token = shareTokenFromUrl(noPassword.json.url);

  const directPage = await call(app, { path: `/s/${token}` });
  assert.equal(directPage.status, 200);
  assert.match(directPage.text, /capped\.txt/);
  assert.equal(directPage.text.includes('请输入提取密码'), false);
  assert.equal(directPage.text.includes('下载次数上限 2 次。'), true);
  assert.equal(responseSetCookies(directPage).some(value => value.startsWith('inbox_share_grant=')), false);

  const firstDownload = await call(app, { path: `/s/${token}/file/${file.id}` });
  assert.equal(firstDownload.status, 200);
  assert.equal(firstDownload.raw.toString(), 'capped content');
  const secondDownload = await call(app, { path: `/s/${token}/file/${file.id}` });
  assert.equal(secondDownload.status, 200);
  const exhausted = await call(app, { path: `/s/${token}/file/${file.id}` });
  assert.equal(exhausted.status, 403);
  assert.match(exhausted.text, /下载次数已用完/);

  const listed = await call(app, { path: '/api/shares', cookie });
  const listedShare = listed.json.shares.find(share => share.id === noPassword.json.share.id);
  assert.equal(listedShare.hasPassword, false);
  assert.equal(listedShare.downloadLimit, 2);
  assert.equal(listedShare.downloadCount, 2);

  const headShare = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 1,
  });
  assert.equal(headShare.status, 201, headShare.text);
  const headToken = shareTokenFromUrl(headShare.json.url);
  const head = await call(app, { method: 'HEAD', path: `/s/${headToken}/file/${file.id}` });
  assert.equal(head.status, 200);
  const afterHead = await call(app, { path: `/s/${headToken}/file/${file.id}` });
  assert.equal(afterHead.status, 200);
  const afterSecond = await call(app, { path: `/s/${headToken}/file/${file.id}` });
  assert.equal(afterSecond.status, 403);

  const shortPassword = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'abc',
  });
  assert.equal(shortPassword.status, 400);
  assert.equal(shortPassword.json.error.code, 'invalid_password');
  const fourCharacterPassword = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'abcd',
  });
  assert.equal(fourCharacterPassword.status, 201, fourCharacterPassword.text);
  assert.equal(fourCharacterPassword.json.share.hasPassword, true);
  const fourToken = shareTokenFromUrl(fourCharacterPassword.json.url);
  const passwordPage = await call(app, { path: `/s/${fourToken}` });
  assert.equal(passwordPage.status, 401);
  assert.match(passwordPage.text, /请输入提取密码/);
  const passwordRow = app.store.db.prepare(
    'SELECT password_hash FROM shares WHERE id = ?',
  ).get(fourCharacterPassword.json.share.id);
  assert.equal(passwordRow.password_hash.startsWith('scrypt$16384$8$1$'), true);

  const badLimit = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: -1,
  });
  assert.equal(badLimit.status, 400);
  assert.equal(badLimit.json.error.code, 'invalid_download_limit');
  const tooHighLimit = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 100001,
  });
  assert.equal(tooHighLimit.status, 400);
  assert.equal(tooHighLimit.json.error.code, 'invalid_download_limit');
});

test('file shares are scope-bound, expire, and are revoked when the file is trashed', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app, 'subject-a');
  const file = await uploadFile(app, cookie, {
    name: 'shared.txt', data: Buffer.from('shared file'), type: 'text/plain',
  });
  const other = await uploadFile(app, cookie, {
    name: 'other.txt', data: Buffer.from('other file'), type: 'text/plain',
  });

  const created = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'file-pass-123',
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.share.targetType, 'file');
  assert.equal(created.json.share.targetId, file.id);
  const token = shareTokenFromUrl(created.json.url);
  const unlock = await unlockShare(app, token, 'file-pass-123');
  assert.equal(unlock.response.status, 303);
  const grantHeader = responseSetCookies(unlock.response)
    .find(value => value.startsWith('inbox_share_grant='));
  assert.ok(grantHeader);
  const grantCookie = cookiePair(grantHeader);

  const page = await call(app, { path: `/s/${token}`, cookie: grantCookie });
  assert.equal(page.status, 200);
  assert.match(page.text, /共享文件/);
  assert.match(page.text, /shared\.txt/);
  assert.equal(page.text.includes('other.txt'), false);
  assert.ok(page.text.includes(`/s/${token}/file/${file.id}`));
  const direct = await call(app, { path: `/s/${token}/file/${file.id}`, cookie: grantCookie });
  assert.equal(direct.status, 200);
  assert.equal(direct.raw.toString(), 'shared file');
  const otherFile = await call(app, { path: `/s/${token}/file/${other.id}`, cookie: grantCookie });
  assert.equal(otherFile.status, 404);

  const expiring = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'expiring-pass-123',
  });
  assert.equal(expiring.status, 201);
  const expiringToken = shareTokenFromUrl(expiring.json.url);
  app.store.db.prepare('UPDATE shares SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1, expiring.json.share.id);
  const expiredPage = await call(app, { path: `/s/${expiringToken}` });
  assert.equal(expiredPage.status, 410);
  const expiredUnlock = await call(app, {
    method: 'POST', path: `/s/${expiringToken}/unlock`, origin: ORIGIN,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf: 'not-a-csrf', password: 'expiring-pass-123' }).toString(),
  });
  assert.equal(expiredUnlock.status, 410);
  const expiredDownload = await call(app, { path: `/s/${expiringToken}/file/${file.id}` });
  assert.equal(expiredDownload.status, 410);

  const list = await call(app, { path: '/api/shares', cookie });
  assert.equal(list.json.shares.length, 2);
  assert.equal(list.json.shares.find(share => share.id === created.json.share.id).expired, false);
  assert.equal(list.json.shares.find(share => share.id === expiring.json.share.id).expired, true);

  const trashed = await call(app, {
    method: 'DELETE', path: `/api/files/${file.id}`, cookie, origin: ORIGIN,
  });
  assert.equal(trashed.status, 204);
  const sharesAfterTrash = await call(app, { path: '/api/shares', cookie });
  assert.equal(sharesAfterTrash.json.shares.length, 0);
  const pageAfterTrash = await call(app, { path: `/s/${token}`, cookie: grantCookie });
  assert.equal(pageAfterTrash.status, 404);
  const downloadAfterTrash = await call(app, { path: `/s/${token}/file/${file.id}`, cookie: grantCookie });
  assert.equal(downloadAfterTrash.status, 404);
});

test('downloads support byte ranges without charging extra share credits for continuations', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app);
  const payload = Buffer.from('0123456789abcdef');
  const file = await uploadFile(app, cookie, {
    name: 'range.txt', data: payload, type: 'text/plain',
  });

  const full = await call(app, { path: `/api/files/${file.id}/download`, cookie });
  assert.equal(full.status, 200);
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.equal(full.headers['content-length'], String(payload.length));
  assert.deepEqual(full.raw, payload);

  const partial = await call(app, {
    path: `/api/files/${file.id}/download`, cookie, headers: { Range: 'bytes=2-5' },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers['content-range'], `bytes 2-5/${payload.length}`);
  assert.equal(partial.headers['content-length'], '4');
  assert.equal(partial.raw.toString(), '2345');

  const headRange = await call(app, {
    method: 'HEAD', path: `/api/files/${file.id}/download`, cookie, headers: { Range: 'bytes=2-5' },
  });
  assert.equal(headRange.status, 206);
  assert.equal(headRange.raw.length, 0);
  const unsatisfiable = await call(app, {
    path: `/api/files/${file.id}/download`, cookie, headers: { Range: 'bytes=99-' },
  });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers['content-range'], `bytes */${payload.length}`);

  const share = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 1,
  });
  assert.equal(share.status, 201, share.text);
  const token = shareTokenFromUrl(share.json.url);
  const first = await call(app, {
    path: `/s/${token}/file/${file.id}`, headers: { Range: 'bytes=0-3' },
  });
  assert.equal(first.status, 206);
  assert.equal(first.raw.toString(), '0123');
  const resumeCookie = findCookie(first, 'inbox_share_resume');
  assert.ok(resumeCookie, 'a counted range download should issue a resume grant');
  const resumeHeader = responseSetCookies(first)
    .find(value => value.startsWith('inbox_share_resume='));
  assert.match(resumeHeader, new RegExp(`Path=/s/${token}/file/${file.id}(?:;|$)`));
  const continuation = await call(app, {
    path: `/s/${token}/file/${file.id}`,
    headers: { Range: 'bytes=4-', Cookie: resumeCookie },
  });
  assert.equal(continuation.status, 206);
  assert.equal(continuation.raw.toString(), '456789abcdef');
  const bypass = await call(app, {
    path: `/s/${token}/file/${file.id}`, headers: { Range: 'bytes=-999999999' },
  });
  assert.equal(bypass.status, 403);
  const exhausted = await call(app, { path: `/s/${token}/file/${file.id}` });
  assert.equal(exhausted.status, 403);
  const listed = await call(app, { path: '/api/shares', cookie });
  const shareRow = listed.json.shares.find(item => item.id === share.json.share.id);
  assert.equal(shareRow.downloadCount, 1);

  const suffixShare = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 1,
  });
  assert.equal(suffixShare.status, 201, suffixShare.text);
  const suffixToken = shareTokenFromUrl(suffixShare.json.url);
  const suffixFirst = await call(app, {
    path: `/s/${suffixToken}/file/${file.id}`, headers: { Range: 'bytes=-999999999' },
  });
  assert.equal(suffixFirst.status, 206);
  assert.deepEqual(suffixFirst.raw, payload);
  const suffixAgain = await call(app, {
    path: `/s/${suffixToken}/file/${file.id}`, headers: { Range: 'bytes=-999999999' },
  });
  assert.equal(suffixAgain.status, 403);

  const grantShare = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, passwordEnabled: false, downloadLimit: 2,
  });
  assert.equal(grantShare.status, 201, grantShare.text);
  const grantToken = shareTokenFromUrl(grantShare.json.url);
  const initialGrant = await call(app, {
    path: `/s/${grantToken}/file/${file.id}`, headers: { Range: 'bytes=0-0' },
  });
  assert.equal(initialGrant.status, 206);
  const grantCookie = findCookie(initialGrant, 'inbox_share_resume');
  assert.ok(grantCookie);
  const tamperedGrant = grantCookie.replace(/.$/, char => (char === 'a' ? 'b' : 'a'));
  const forged = await call(app, {
    path: `/s/${grantToken}/file/${file.id}`,
    headers: { Range: 'bytes=1-', Cookie: tamperedGrant },
  });
  assert.equal(forged.status, 206);
  assert.equal(forged.raw.toString(), '123456789abcdef');
  const sharesAfterForged = await call(app, { path: '/api/shares', cookie });
  const grantRow = sharesAfterForged.json.shares.find(item => item.id === grantShare.json.share.id);
  assert.equal(grantRow.downloadCount, 2);
});

test('share downloads are throttled and password attempts are limited', async t => {
  const { app } = await startApp(t);
  const cookie = sessionCookie(app);
  const payload = Buffer.alloc(512, 66);
  const file = await uploadFile(app, cookie, { name: 'slow.bin', data: payload });

  const limited = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'rate-pass-123', rateLimitKib: 1,
  });
  assert.equal(limited.status, 201, limited.text);
  const limitedToken = shareTokenFromUrl(limited.json.url);
  const unlockLimited = await unlockShare(app, limitedToken, 'rate-pass-123');
  assert.equal(unlockLimited.response.status, 303);
  const limitedGrant = responseSetCookies(unlockLimited.response)
    .find(value => value.startsWith('inbox_share_grant='));
  assert.ok(limitedGrant);
  const started = Date.now();
  const download = await call(app, {
    path: `/s/${limitedToken}/file/${file.id}`, cookie: cookiePair(limitedGrant),
  });
  const elapsed = Date.now() - started;
  assert.equal(download.status, 200);
  assert.equal(download.raw.length, 512);
  assert.equal(elapsed >= 400, true, `expected throttled download, took ${elapsed}ms`);

  const lockTarget = await createShare(app, cookie, {
    targetType: 'file', targetId: file.id, password: 'lock-pass-123',
  });
  assert.equal(lockTarget.status, 201);
  const lockToken = shareTokenFromUrl(lockTarget.json.url);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const wrong = await unlockShare(app, lockToken, 'wrong-password');
    assert.equal(wrong.response.status, 401);
  }
  const locked = await unlockShare(app, lockToken, 'lock-pass-123');
  assert.equal(locked.response.status, 429);
  assert.equal(Number(locked.response.headers['retry-after']) > 0, true);
  assert.match(locked.response.text, /尝试次数过多/);
  assert.equal(responseSetCookies(locked.response).some(value => value.startsWith('inbox_share_grant=')), false);
});
