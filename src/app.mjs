import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import * as oidc from 'openid-client';
import { Store, randomToken } from './store.mjs';
import { Inbox } from './inbox.mjs';
import { HttpError, errorBody } from './errors.mjs';
import {
  SESSION_COOKIE, FLOW_COOKIE, applySecurityHeaders, cookies, cookie, requestURL, originOK,
  json, text, html, redirect, errorPage, readJson, readForm, escapeHtml, drain, streamDownload,
  parseRange,
} from './http.mjs';
import {
  AttemptLimiter, ShareThrottle, ShareConcurrency, hashSharePassword, verifySharePassword,
  validateSharePassword, SHARE_PASSWORD_MIN, SHARE_PASSWORD_MAX,
} from './shares.mjs';

const ID_PATH = '([A-Za-z0-9_-]{16,64})';
const UPLOAD_BASE = new RegExp(`^/api/uploads/${ID_PATH}$`);
const UPLOAD_CHUNK = new RegExp(`^/api/uploads/${ID_PATH}/chunk$`);
const UPLOAD_COMPLETE = new RegExp(`^/api/uploads/${ID_PATH}/complete$`);
const FILE_BASE = new RegExp(`^/api/files/${ID_PATH}$`);
const FILE_DOWNLOAD = new RegExp(`^/api/files/${ID_PATH}/download$`);
const FOLDER_BASE = new RegExp(`^/api/folders/${ID_PATH}$`);
const SHARE_BASE = new RegExp(`^/api/shares/${ID_PATH}$`);
const TRASH_ITEM = new RegExp(`^/api/trash/(file|folder)/${ID_PATH}$`);
const TRASH_RESTORE = new RegExp(`^/api/trash/(file|folder)/${ID_PATH}/restore$`);
const SHARE_TOKEN = '([A-Za-z0-9_-]{24,128})';
const SHARE_PAGE = new RegExp(`^/s/${SHARE_TOKEN}$`);
const SHARE_UNLOCK = new RegExp(`^/s/${SHARE_TOKEN}/unlock$`);
const SHARE_FILE = new RegExp(`^/s/${SHARE_TOKEN}/file/${ID_PATH}$`);
const SHARE_RESUME_COOKIE = 'inbox_share_resume';
const SHARE_RESUME_TTL = 12 * 3600_000;

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function formatShareSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`;
}

function formatShareTime(ms) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

const SHARE_BRAND_MARK = `<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><rect width="32" height="32" rx="7" fill="#1677ff"/><path d="M9 12.5A1.5 1.5 0 0 1 10.5 11h4l2 2h5A1.5 1.5 0 0 1 23 14.5v7A1.5 1.5 0 0 1 21.5 23h-11A1.5 1.5 0 0 1 9 21.5v-9Z" fill="#fff"/></svg></span>`;
const SHARE_FOLDER_ICON = '<span class="file-icon folder" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M3.4 6.2A1.7 1.7 0 0 1 5.1 4.5h4.1l1.8 2h7.9a1.7 1.7 0 0 1 1.7 1.7v9.1a1.7 1.7 0 0 1-1.7 1.7H5.1a1.7 1.7 0 0 1-1.7-1.7V6.2Z" fill="currentColor"/></svg></span>';
const SHARE_FILE_ICON = '<span class="file-icon file" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M6 3.2h7.1L18.8 9v11.3c0 .6-.5 1.1-1.1 1.1H6c-.6 0-1.1-.5-1.1-1.1V4.3c0-.6.5-1.1 1.1-1.1Z" fill="currentColor" fill-opacity=".10" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M13 3.4V9h5.6" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></span>';

function shareIcon(kind) {
  return kind === 'folder' ? SHARE_FOLDER_ICON : SHARE_FILE_ICON;
}

const staticFiles = {
  '/assets/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/assets/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/robots.txt': ['robots.txt', 'text/plain; charset=utf-8'],
};

function event(name, fields = {}) {
  console.log(JSON.stringify({ event: name, at: new Date().toISOString(), ...fields }));
}

function boundedText(value, fallback, maxLength = 80) {
  const textValue = typeof value === 'string' ? value.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  return (textValue || fallback).slice(0, maxLength);
}

function methodNotAllowed() {
  return new HttpError(405, 'method_not_allowed', '方法不被允许。');
}

function apiError(request, response, error) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  if (error instanceof HttpError) {
    const headers = {};
    if (error.status === 413) headers.Connection = 'close';
    json(response, error.status, errorBody(error), headers);
    return;
  }
  event('request_failed', { code: error?.code || 'internal' });
  json(response, 500, { error: { code: 'internal', message: '服务器暂时无法完成请求。' } });
}

function llmErrorType(status) {
  if (status === 401) return 'authentication_error';
  if (status === 403) return 'permission_error';
  if (status === 429) return 'rate_limit_error';
  if (status >= 500) return 'server_error';
  return 'invalid_request_error';
}

function llmError(response, error) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const known = error instanceof HttpError;
  const status = known ? error.status : 500;
  const detail = {
    message: known ? error.message : 'The server had an error.',
    type: llmErrorType(status),
    code: known ? error.code : 'internal',
    param: null,
  };
  if (known && error.details !== undefined) detail.details = error.details;
  if (!known) event('request_failed', { code: error?.code || error?.name || 'internal' });
  if (status === 413) response.setHeader('Connection', 'close');
  json(response, status, { error: detail });
}

export async function createApplication(config) {
  const store = new Store(config);
  const inbox = new Inbox(config, store);
  await inbox.init();
  try {
    await inbox.cleanup();
  } catch (error) {
    event('startup_cleanup_failed', { code: error?.code || 'unknown' });
  }

  const publicDir = new URL('../public/', import.meta.url);
  const pages = {
    app: await readFile(new URL('index.html', publicDir), 'utf8'),
    landing: await readFile(new URL('landing.html', publicDir), 'utf8'),
  };
  const assets = new Map();
  for (const [route, [file, type]] of Object.entries(staticFiles)) {
    assets.set(route, { type, body: await readFile(new URL(file, publicDir)) });
  }

  let discoveryPromise = null;
  let discovered = null;
  function provider() {
    if (discovered) return discovered;
    if (!discoveryPromise) {
      discoveryPromise = oidc.discovery(config.issuer, config.clientId, config.clientSecret,
        oidc.ClientSecretBasic(config.clientSecret))
        .then(value => {
          discovered = value;
          return value;
        })
        .finally(() => {
          discoveryPromise = null;
        });
    }
    return discoveryPromise;
  }

  function currentSession(request, now = Date.now()) {
    const token = cookies(request)[SESSION_COOKIE];
    if (!token) return null;
    const session = store.sessionByToken(token, config.sessionIdleAge, now);
    if (!session) return null;
    if (!config.subjects.has(session.subject)) {
      store.revokeSession(session.id);
      return null;
    }
    return session;
  }

  let loginWindowStart = 0;
  let loginWindowCount = 0;
  const loginLimit = (now = Date.now()) => {
    if (now - loginWindowStart >= 60_000) {
      loginWindowStart = now;
      loginWindowCount = 0;
    }
    loginWindowCount += 1;
    return loginWindowCount <= 60;
  };

  const shareAttempts = new AttemptLimiter();
  const shareThrottles = new Map();
  const shareConcurrency = new ShareConcurrency(4);
  const shareResumeKey = store.getShareResumeKey();

  // A resume grant lets an already-counted download continue with byte ranges.
  // It is scoped to one share and file; the download cap is a usage guardrail.
  function issueShareResumeGrant(shareId, fileId, now) {
    const expiresAt = now + SHARE_RESUME_TTL;
    const payload = Buffer.from(`${shareId}:${fileId}:${expiresAt}`, 'utf8').toString('base64url');
    const signature = createHmac('sha256', shareResumeKey).update(payload).digest('base64url');
    return { value: `${payload}.${signature}`, expiresAt };
  }

  function hasShareResumeGrant(request, shareId, fileId, now) {
    const value = cookies(request)[SHARE_RESUME_COOKIE];
    if (typeof value !== 'string') return false;
    const separator = value.indexOf('.');
    if (separator <= 0 || separator === value.length - 1) return false;
    const payload = value.slice(0, separator);
    const signature = value.slice(separator + 1);
    const expected = createHmac('sha256', shareResumeKey).update(payload).digest('base64url');
    if (!sameSecret(signature, expected)) return false;
    const [grantShareId, grantFileId, rawExpiry] = Buffer.from(payload, 'base64url')
      .toString('utf8').split(':');
    if (grantShareId !== shareId || grantFileId !== fileId) return false;
    const expiresAt = Number(rawExpiry);
    return Number.isSafeInteger(expiresAt) && expiresAt > now;
  }

  function throttleForShare(share) {
    if (!share.rateLimitBytes) return null;
    let throttle = shareThrottles.get(share.id);
    if (!throttle) {
      throttle = new ShareThrottle(share.rateLimitBytes);
      shareThrottles.set(share.id, throttle);
    }
    return throttle;
  }

  function servePage(request, response, page) {
    html(response, 200, page);
  }

  function serveAsset(request, response, asset) {
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': asset.body.length,
    });
    response.end(request.method === 'HEAD' ? undefined : asset.body);
  }

  async function handleLogin(request, response) {
    const now = Date.now();
    if (!loginLimit(now)) {
      errorPage(response, 429, '稍后再试', '登录请求过多，请稍后再试。', '/');
      return;
    }
    const providerConfig = await provider();
    const state = randomToken(24);
    const binding = randomToken(32);
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    store.createFlow({ state, binding, verifier, nonce, expiresAt: now + 600_000, now });
    const target = oidc.buildAuthorizationUrl(providerConfig, {
      redirect_uri: new URL('/auth/callback', config.publicUrl).href,
      scope: 'openid profile email',
      response_type: 'code',
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      prompt: 'login',
    });
    redirect(response, target.href, cookie(FLOW_COOKIE, binding, 600_000));
  }

  async function handleCallback(request, response, url) {
    const now = Date.now();
    const state = url.searchParams.get('state');
    const binding = cookies(request)[FLOW_COOKIE];
    const flow = state && binding ? store.takeFlow(state, binding, now) : null;
    response.setHeader('Set-Cookie', cookie(FLOW_COOKIE, '', 0));
    if (!flow) {
      event('login_flow_invalid');
      errorPage(response, 401, '登录已过期', '登录流程已过期或浏览器绑定失败，请重新开始。', '/auth/login');
      return;
    }
    if (url.searchParams.has('error')) {
      event('login_provider_error');
      errorPage(response, 401, '登录没有完成', '登录没有完成，请重试。', '/auth/login');
      return;
    }
    let tokens;
    try {
      tokens = await oidc.authorizationCodeGrant(await provider(), url, {
        pkceCodeVerifier: flow.verifier,
        expectedState: state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      event('login_exchange_failed', { code: error?.code || error?.name || 'unknown' });
      errorPage(response, 401, '登录没有完成', '无法验证登录结果，请重试。', '/auth/login');
      return;
    }
    const claims = tokens.claims();
    if (!claims?.sub || !config.subjects.has(claims.sub)) {
      event('login_forbidden');
      errorPage(response, 403, '账户不在允许名单中', '这个账户没有访问 DropFetch 的权限。', '/');
      return;
    }
    const oldToken = cookies(request)[SESSION_COOKIE];
    if (oldToken) store.revokeSessionByToken(oldToken);
    const sessionToken = store.createSession({
      subject: claims.sub,
      displayName: boundedText(claims.name || claims.preferred_username, 'Owner'),
      userAgent: request.headers['user-agent'] || 'unknown',
      now,
      maxAge: config.sessionMaxAge,
    });
    event('login_ok');
    redirect(response, '/', [
      cookie(FLOW_COOKIE, '', 0),
      cookie(SESSION_COOKIE, sessionToken, config.sessionMaxAge),
    ]);
  }

  async function handleLogout(request, response) {
    if (!originOK(request, config)) {
      json(response, 403, { error: { code: 'origin_rejected', message: '请求来源不被允许。' } });
      return;
    }
    const session = currentSession(request);
    if (session) store.revokeSession(session.id);
    redirect(response, '/', cookie(SESSION_COOKIE, '', 0));
  }

  function stateFor(session) {
    const state = inbox.state(session.subject);
    return {
      user: { name: session.displayName },
      pending: state.pending,
      usage: {
        usedBytes: state.usage.used,
        fileCount: state.usage.count,
        limitBytes: config.maxTotalBytes,
        liveFileCount: state.usage.liveFileCount,
        trashFileCount: state.usage.trashFileCount,
        trashBytes: state.usage.trashBytes,
      },
      limits: {
        maxFileBytes: config.maxFileBytes,
        maxFileCount: config.maxFileCount,
        chunkBytes: config.chunkBytes,
        llmChunkBytes: config.llmChunkBytes,
        fileListLimit: config.fileListLimit,
      },
      counts: {
        folderCount: state.folderCount,
        shareCount: store.countShares(session.subject),
      },
    };
  }

  function shareHtml(title, body) {
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#f5f6f8">
  <meta name="robots" content="noindex,nofollow">
  <title>${escapeHtml(title)} · DropFetch</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/app.css">
</head>
<body class="share-page">
  <header class="share-header">
    <span class="brand">${SHARE_BRAND_MARK}<span class="brand-name">DropFetch</span></span>
  </header>
  <main class="share-main">${body}</main>
</body>
</html>`;
  }

  function renderSharePassword(request, response, token, { status = 401, error = null, rotate = false } = {}) {
    let csrf = rotate ? null : (cookies(request).inbox_share_csrf || null);
    if (typeof csrf !== 'string' || !/^[A-Za-z0-9_-]{24,128}$/.test(csrf)) {
      csrf = randomToken(24);
      response.setHeader('Set-Cookie',
        cookie('inbox_share_csrf', csrf, 2 * 3600_000, `/s/${token}`));
    }
    const errorHtml = error
      ? `<p class="form-error" role="alert">${escapeHtml(error)}</p>` : '';
    const page = shareHtml('请输入提取码', `
      <section class="share-unlock-card" aria-labelledby="share-unlock-title">
        <h1 id="share-unlock-title">请输入提取密码</h1>
        <p class="share-description">这个分享受密码保护，请输入分享者提供的提取密码。</p>
        <form class="share-unlock" method="post" action="/s/${encodeURIComponent(token)}/unlock">
          <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
          <label class="field-label" for="share-password">提取密码</label>
          <input class="field-input" id="share-password" name="password" type="password"
            autocomplete="current-password" placeholder="请输入提取密码"
            minlength="${SHARE_PASSWORD_MIN}" maxlength="${SHARE_PASSWORD_MAX}" required autofocus>
          ${errorHtml}
          <button class="button primary" type="submit">确定</button>
        </form>
      </section>
    `);
    html(response, status, page);
  }

  async function handleSharePage(request, response, url, token) {
    const now = Date.now();
    const share = inbox.findShareByToken(token);
    if (!share) {
      errorPage(response, 404, '分享不存在', '这个分享链接不存在或已被撤销。');
      return;
    }
    if (share.expiresAt <= now) {
      errorPage(response, 410, '分享已过期', '这个分享链接已经过期。');
      return;
    }
    const needsPassword = Boolean(share.passwordHash);
    if (needsPassword && !inbox.validateShareGrant(share, cookies(request).inbox_share_grant, now)) {
      renderSharePassword(request, response, token, { status: 401 });
      return;
    }
    const downloadLimitNote = share.downloadLimit > 0
      ? `下载次数上限 ${share.downloadLimit} 次。` : '';
    if (share.targetType === 'file') {
      const file = await inbox.shareFileForDownload(share, share.targetId);
      const page = shareHtml(`共享文件 · ${file.name}`, `
        <div class="share-titlebar">
          <p class="share-kicker">共享文件</p>
          <h1 class="share-title">${escapeHtml(file.name)}</h1>
        </div>
        <section class="share-file-card">
          <div class="share-file-meta">
            ${SHARE_FILE_ICON}
            <span>${formatShareSize(file.size)}</span>
          </div>
          <a class="button primary" href="/s/${encodeURIComponent(token)}/file/${encodeURIComponent(share.targetId)}">下载文件</a>
        </section>
        <p class="share-note">只读分享，有效期至 ${escapeHtml(formatShareTime(share.expiresAt))}。${downloadLimitNote}</p>
      `);
      html(response, 200, page);
      return;
    }
    if (share.targetType === 'folder') {
      const folderParam = url.searchParams.get('folder');
      const data = inbox.shareBrowse(share, folderParam || null);
      const base = `/s/${encodeURIComponent(token)}`;
      const crumbs = data.breadcrumb.map(crumb => {
        const href = crumb.id === data.target.id ? base : `${base}?folder=${encodeURIComponent(crumb.id)}`;
        return `<a href="${href}">${escapeHtml(crumb.name)}</a>`;
      }).join('<span class="share-crumb-sep" aria-hidden="true">/</span>');
      const folderRows = data.folders.map(folder => `
        <li class="share-row">
          <div class="share-name-cell">
            ${SHARE_FOLDER_ICON}
            <a class="share-name-link" href="${base}?folder=${encodeURIComponent(folder.id)}">${escapeHtml(folder.name)}</a>
          </div>
          <span class="share-size">—</span>
          <span class="share-action"><a class="mini-button" href="${base}?folder=${encodeURIComponent(folder.id)}">打开</a></span>
        </li>`).join('');
      const fileRows = data.files.map(file => `
        <li class="share-row">
          <div class="share-name-cell">
            ${SHARE_FILE_ICON}
            <span class="share-name-link">${escapeHtml(file.name)}</span>
          </div>
          <span class="share-size">${formatShareSize(file.size)}</span>
          <span class="share-action"><a class="mini-button" href="${base}/file/${encodeURIComponent(file.id)}">下载</a></span>
        </li>`).join('');
      const hasItems = Boolean(folderRows || fileRows);
      const empty = hasItems ? '' : '<p class="share-empty">这个文件夹里还没有文件。</p>';
      const hidden = data.truncated
        ? `<p class="share-note">内容较多，这里只显示前 ${config.fileListLimit} 项。</p>` : '';
      const page = shareHtml(`共享文件夹 · ${data.target.name}`, `
        <div class="share-titlebar">
          <p class="share-kicker">共享文件夹</p>
          <h1 class="share-title">${escapeHtml(data.target.name)}</h1>
        </div>
        <nav class="share-breadcrumbs" aria-label="共享文件夹路径">${crumbs}</nav>
        <section class="share-card">
          ${hasItems ? '<div class="share-table-head" aria-hidden="true"><span>名称</span><span>大小</span><span>操作</span></div>' : ''}
          <ul class="share-list">${folderRows}${fileRows}</ul>
          ${empty}
        </section>
        ${hidden}
        <p class="share-note">只读分享，范围仅限该文件夹及其子文件夹。有效期至 ${escapeHtml(formatShareTime(share.expiresAt))}。${downloadLimitNote}</p>
      `);
      html(response, 200, page);
      return;
    }
    errorPage(response, 404, '分享不存在', '这个分享链接不存在或已被撤销。');
  }

  async function handleShareUnlock(request, response, token) {
    const share = inbox.findShareByToken(token);
    const now = Date.now();
    if (!share) {
      errorPage(response, 404, '分享不存在', '这个分享链接不存在或已被撤销。');
      return;
    }
    if (share.expiresAt <= now) {
      errorPage(response, 410, '分享已过期', '这个分享链接已经过期。');
      return;
    }
    if (!share.passwordHash) {
      redirect(response, `/s/${encodeURIComponent(token)}`);
      return;
    }
    const origin = request.headers.origin;
    if (origin && origin !== 'null' && origin !== config.publicUrl.origin) {
      renderSharePassword(request, response, token, {
        status: 403, error: '请求来源不被允许。', rotate: true,
      });
      return;
    }
    let form;
    try {
      form = await readForm(request, 4096);
    } catch {
      renderSharePassword(request, response, token, {
        status: 400, error: '请求无法识别，请重试。', rotate: true,
      });
      return;
    }
    const sentCsrf = form.get('csrf');
    if (!sameSecret(cookies(request).inbox_share_csrf, sentCsrf)) {
      renderSharePassword(request, response, token, {
        status: 403, error: '页面校验失败，请重新输入密码。', rotate: true,
      });
      return;
    }
    const reservation = shareAttempts.begin(share.id, Date.now());
    if (!reservation.allowed) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil(reservation.retryAfter / 1000))));
      renderSharePassword(request, response, token, {
        status: 429, error: '密码尝试次数过多，请稍后再试。', rotate: true,
      });
      return;
    }
    let settled = false;
    const settle = action => {
      if (settled) return;
      settled = true;
      action();
    };
    try {
      const password = form.get('password');
      if (typeof password !== 'string' || !(await verifySharePassword(password, share.passwordHash))) {
        settle(() => reservation.attempt.fail(Date.now()));
        renderSharePassword(request, response, token, {
          status: 401, error: '密码不正确。', rotate: true,
        });
        return;
      }
      settle(() => reservation.attempt.success());
      let grant;
      try {
        grant = inbox.createShareGrant(share, Date.now());
      } catch {
        errorPage(response, 410, '分享已过期', '这个分享链接已经过期。');
        return;
      }
      response.setHeader('Set-Cookie', [
        cookie('inbox_share_csrf', '', 0, `/s/${token}`),
        cookie('inbox_share_grant', grant.token, grant.expiresAt - Date.now(), `/s/${token}`),
      ]);
      redirect(response, `/s/${encodeURIComponent(token)}`);
    } finally {
      if (!settled) reservation.attempt.release();
    }
  }

  async function handleShareDownload(request, response, token, fileId) {
    const now = Date.now();
    const share = inbox.findShareByToken(token);
    if (!share) {
      errorPage(response, 404, '分享不存在', '这个分享链接不存在或已被撤销。');
      return;
    }
    if (share.expiresAt <= now) {
      errorPage(response, 410, '分享已过期', '这个分享链接已经过期。');
      return;
    }
    if (share.passwordHash
        && !inbox.validateShareGrant(share, cookies(request).inbox_share_grant, now)) {
      redirect(response, `/s/${encodeURIComponent(token)}`);
      return;
    }
    const file = await inbox.shareFileForDownload(share, fileId);
    const release = shareConcurrency.acquire(share.id);
    if (!release) {
      errorPage(response, 429, '下载连接过多', '这个分享同时进行的下载过多，请稍后再试。');
      return;
    }
    if (request.method === 'GET') {
      const range = typeof request.headers.range === 'string'
        ? parseRange(request.headers.range, file.size) : null;
      const unsatisfiable = Boolean(range?.unsatisfiable);
      const continuation = Boolean(
        range && !range.unsatisfiable && range.start > 0
        && hasShareResumeGrant(request, share.id, fileId, now),
      );
      const countsAsDownload = !unsatisfiable && !continuation;
      if (countsAsDownload && !inbox.consumeShareDownload(share.id)) {
        release();
        errorPage(response, 403, '下载次数已用完', '这个分享的下载次数已经达到上限。');
        return;
      }
      if (countsAsDownload && share.downloadLimit > 0) {
        const resume = issueShareResumeGrant(share.id, fileId, now);
        response.setHeader('Set-Cookie', cookie(
          SHARE_RESUME_COOKIE, resume.value, resume.expiresAt - now,
          `/s/${encodeURIComponent(token)}/file/${encodeURIComponent(fileId)}`,
        ));
      }
    } else if (!inbox.shareDownloadAvailable(share.id)) {
      release();
      errorPage(response, 403, '下载次数已用完', '这个分享的下载次数已经达到上限。');
      return;
    }
    response.on('close', release);
    response.on('finish', release);
    streamDownload(response, request, file.filePath, file.name, file.size, {
      throttle: throttleForShare(share),
    });
  }

  async function streamLlmAck(response, model) {
    const id = `chatcmpl-${randomToken(18)}`;
    const created = Math.floor(Date.now() / 1000);
    const base = { id, object: 'chat.completion.chunk', created, model };
    const write = choices => response.write(`data: ${JSON.stringify({ ...base, choices })}\n\n`);
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    write([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]);
    await new Promise(resolve => setImmediate(resolve));
    write([{ index: 0, delta: { content: 'ok' }, finish_reason: null }]);
    await new Promise(resolve => setImmediate(resolve));
    write([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    response.write('data: [DONE]\n\n');
    response.end();
  }

  async function handleLlmChat(request, response, session) {
    const body = await readJson(request, config.llmBodyLimit);
    if (body.stream !== true) throw new HttpError(400, 'invalid_request', 'stream 必须为 true。');
    const match = /^([A-Za-z0-9_-]{16,64}):(\d+)$/.exec(typeof body.user === 'string' ? body.user : '');
    if (!match) throw new HttpError(400, 'invalid_request', 'user 字段无效。');
    const offset = Number(match[2]);
    if (!Number.isSafeInteger(offset)) throw new HttpError(400, 'invalid_request', '上传位置无效。');

    let dataUrl = null;
    if (Array.isArray(body.messages)) {
      for (const message of body.messages) {
        if (!message || message.role !== 'user' || !Array.isArray(message.content)) continue;
        for (const part of message.content) {
          const url = part?.type === 'image_url' && typeof part.image_url?.url === 'string'
            ? part.image_url.url : '';
          if (url.startsWith('data:image/')) {
            dataUrl = url;
            break;
          }
        }
        if (dataUrl) break;
      }
    }
    if (!dataUrl) throw new HttpError(400, 'invalid_request', 'messages 中缺少 base64 图片附件。');
    const comma = dataUrl.indexOf(',');
    if (comma < 0 || !/;base64$/i.test(dataUrl.slice(0, comma))) {
      throw new HttpError(400, 'invalid_request', '附件必须使用 base64 data URL。');
    }
    const encoded = dataUrl.slice(comma + 1);
    if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      throw new HttpError(400, 'invalid_request', '附件 base64 无效。');
    }
    if (encoded.length > Math.ceil(config.llmChunkBytes / 3) * 4) {
      throw new HttpError(413, 'chunk_too_large', '单个分块过大。');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length > config.llmChunkBytes) {
      throw new HttpError(413, 'chunk_too_large', '单个分块过大。');
    }
    await inbox.receiveChunk(session.subject, match[1], offset, bytes.length, Readable.from(bytes));
    await streamLlmAck(response, boundedText(body.model, 'dropfetch', 80));
  }

  async function handleApi(request, response, url, session) {
    const method = request.method;
    const path = url.pathname;

    if (method !== 'GET' && method !== 'HEAD' && !originOK(request, config)) {
      throw new HttpError(403, 'origin_rejected', '请求来源不被允许。');
    }

    if (path === '/api/state') {
      if (method !== 'GET') throw methodNotAllowed();
      json(response, 200, stateFor(session));
      return;
    }

    if (path === '/api/fs') {
      if (method !== 'GET') throw methodNotAllowed();
      const folderId = url.searchParams.get('folder');
      json(response, 200, await inbox.browse(session.subject, folderId || null));
      return;
    }

    if (path === '/api/folders') {
      if (method === 'GET') {
        json(response, 200, { folders: inbox.listFolders(session.subject) });
        return;
      }
      if (method === 'POST') {
        const body = await readJson(request, 16_384);
        const folder = await inbox.createFolder(session.subject, {
          name: body.name,
          parentId: Object.hasOwn(body, 'parentId') ? body.parentId : null,
        });
        json(response, 201, { folder });
        return;
      }
      throw methodNotAllowed();
    }

    if (path === '/api/trash') {
      if (method === 'GET') {
        json(response, 200, inbox.listTrash(session.subject));
        return;
      }
      if (method === 'DELETE') {
        json(response, 200, await inbox.emptyTrash(session.subject));
        return;
      }
      throw methodNotAllowed();
    }

    if (path === '/api/shares') {
      if (method === 'GET') {
        json(response, 200, { shares: inbox.listShares(session.subject) });
        return;
      }
      if (method === 'POST') {
        const body = await readJson(request, 16_384);
        const passwordEnabled = body.passwordEnabled === undefined
          ? (typeof body.password === 'string' && body.password.length > 0)
          : body.passwordEnabled === true;
        if (passwordEnabled && !validateSharePassword(body.password)) {
          throw new HttpError(400, 'invalid_password', `密码需要 ${SHARE_PASSWORD_MIN}–${SHARE_PASSWORD_MAX} 个字符。`);
        }
        if (!Number.isSafeInteger(body.expiresInHours) || body.expiresInHours < 1 || body.expiresInHours > 2160) {
          throw new HttpError(400, 'invalid_expiry', '有效期必须在 1 小时到 90 天之间。');
        }
        const rateLimitKib = body.rateLimitKib ?? 0;
        if (!Number.isSafeInteger(rateLimitKib) || rateLimitKib < 0 || rateLimitKib > 1_048_576) {
          throw new HttpError(400, 'invalid_rate_limit', '限速设置无效。');
        }
        const downloadLimit = body.downloadLimit ?? 0;
        if (!Number.isSafeInteger(downloadLimit) || downloadLimit < 0 || downloadLimit > 100000) {
          throw new HttpError(400, 'invalid_download_limit', '下载次数上限必须在 0 到 100000 之间。');
        }
        if (typeof body.targetType !== 'string' || typeof body.targetId !== 'string') {
          throw new HttpError(400, 'invalid_target', '分享目标无效。');
        }
        const passwordHash = passwordEnabled ? await hashSharePassword(body.password) : '';
        const share = await inbox.createShare(session.subject, {
          targetType: body.targetType,
          targetId: body.targetId,
          passwordHash,
          expiresAt: Date.now() + body.expiresInHours * 3600_000,
          rateLimitBytes: rateLimitKib * 1024,
          downloadLimit,
        });
        json(response, 201, {
          share: {
            id: share.id, targetType: share.targetType, targetId: share.targetId,
            createdAt: share.createdAt, expiresAt: share.expiresAt,
            rateLimitBytes: share.rateLimitBytes, hasPassword: share.hasPassword,
            downloadLimit: share.downloadLimit,
          },
          url: new URL(`/s/${share.token}`, config.publicUrl).href,
        });
        return;
      }
      throw methodNotAllowed();
    }

    const shareMatch = path.match(SHARE_BASE);
    if (shareMatch) {
      if (method !== 'DELETE') throw methodNotAllowed();
      const revoked = await inbox.revokeShare(session.subject, shareMatch[1]);
      if (!revoked) throw new HttpError(404, 'not_found', '分享不存在。');
      shareThrottles.delete(shareMatch[1]);
      shareAttempts.clear(shareMatch[1]);
      response.writeHead(204);
      response.end();
      return;
    }

    const folderMatch = path.match(FOLDER_BASE);
    if (folderMatch) {
      if (method === 'PATCH') {
        const body = await readJson(request, 16_384);
        const changes = {};
        if (Object.hasOwn(body, 'name')) changes.name = body.name;
        if (Object.hasOwn(body, 'parentId')) changes.parentId = body.parentId;
        if (!Object.keys(changes).length) {
          throw new HttpError(400, 'no_changes', '没有要修改的字段。');
        }
        json(response, 200, {
          folder: await inbox.updateFolder(session.subject, folderMatch[1], changes),
        });
        return;
      }
      if (method === 'DELETE') {
        await inbox.trashFolder(session.subject, folderMatch[1]);
        response.writeHead(204);
        response.end();
        return;
      }
      throw methodNotAllowed();
    }

    const trashRestoreMatch = path.match(TRASH_RESTORE);
    if (trashRestoreMatch) {
      if (method !== 'POST') throw methodNotAllowed();
      if ((request.headers['content-length'] && request.headers['content-length'] !== '0')
          || request.headers['transfer-encoding']) {
        drain(request);
        throw new HttpError(400, 'bad_request', '这个接口不需要请求体。');
      }
      if (trashRestoreMatch[1] === 'file') {
        await inbox.restoreTrashFile(session.subject, trashRestoreMatch[2]);
      } else {
        await inbox.restoreTrashFolder(session.subject, trashRestoreMatch[2]);
      }
      response.writeHead(204);
      response.end();
      return;
    }

    const trashItemMatch = path.match(TRASH_ITEM);
    if (trashItemMatch) {
      if (method !== 'DELETE') throw methodNotAllowed();
      if (trashItemMatch[1] === 'file') {
        await inbox.purgeTrashFile(session.subject, trashItemMatch[2]);
      } else {
        await inbox.purgeTrashFolder(session.subject, trashItemMatch[2]);
      }
      response.writeHead(204);
      response.end();
      return;
    }

    if (path === '/api/uploads') {
      if (method !== 'POST') throw methodNotAllowed();
      const body = await readJson(request, 16_384);
      const size = body.size;
      if (!Number.isSafeInteger(size) || size < 0) throw new HttpError(400, 'invalid_size', '文件大小无效。');
      if (size > config.maxFileBytes) throw new HttpError(413, 'file_too_large', '文件超过单文件大小上限。');
      const upload = await inbox.reserve(session.subject, {
        name: typeof body.name === 'string' ? body.name : '',
        size,
        mime: typeof body.type === 'string' ? body.type : '',
        folderId: body.folderId ?? null,
        sourceMtime: body.sourceMtime,
        prefixSha256: body.prefixSha256,
        prefixBytes: body.prefixBytes,
      });
      json(response, 201, upload);
      return;
    }

    let match = path.match(UPLOAD_CHUNK);
    if (match) {
      if (method !== 'PUT') throw methodNotAllowed();
      const contentType = (request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
      if (contentType !== 'application/octet-stream') {
        throw new HttpError(415, 'unsupported_media_type', '分块必须使用 application/octet-stream。');
      }
      const lengthHeader = request.headers['content-length'];
      if (!/^\d+$/.test(lengthHeader || '')) {
        throw new HttpError(411, 'length_required', '分块请求需要 Content-Length。');
      }
      const length = Number(lengthHeader);
      if (!Number.isSafeInteger(length) || length < 1) throw new HttpError(400, 'bad_length', '分块长度无效。');
      if (length > config.chunkBytes) throw new HttpError(413, 'chunk_too_large', '单个分块过大。');
      const offsetHeader = url.searchParams.get('offset');
      const offset = Number(offsetHeader);
      if (offsetHeader === null || !Number.isSafeInteger(offset) || offset < 0) {
        throw new HttpError(400, 'bad_offset', '上传位置无效。');
      }
      try {
        const result = await inbox.receiveChunk(session.subject, match[1], offset, length, request);
        json(response, 200, result);
      } catch (error) {
        drain(request);
        throw error;
      }
      return;
    }

    match = path.match(UPLOAD_COMPLETE);
    if (match) {
      if (method !== 'POST') throw methodNotAllowed();
      if ((request.headers['content-length'] && request.headers['content-length'] !== '0')
          || request.headers['transfer-encoding']) {
        drain(request);
        throw new HttpError(400, 'bad_request', '这个接口不需要请求体。');
      }
      const result = await inbox.complete(session.subject, match[1]);
      json(response, 200, result);
      return;
    }

    match = path.match(UPLOAD_BASE);
    if (match) {
      if (method === 'GET') {
        json(response, 200, inbox.getUpload(session.subject, match[1]));
        return;
      }
      if (method === 'DELETE') {
        await inbox.cancel(session.subject, match[1]);
        response.writeHead(204);
        response.end();
        return;
      }
      throw methodNotAllowed();
    }

    match = path.match(FILE_DOWNLOAD);
    if (match) {
      if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed();
      const file = await inbox.fileForDownload(session.subject, match[1]);
      streamDownload(response, request, file.filePath, file.name, file.size);
      return;
    }

    match = path.match(FILE_BASE);
    if (match) {
      if (method === 'PATCH') {
        const body = await readJson(request, 16_384);
        const changes = {};
        if (Object.hasOwn(body, 'name')) changes.name = body.name;
        if (Object.hasOwn(body, 'folderId')) changes.folderId = body.folderId;
        if (!Object.keys(changes).length) {
          throw new HttpError(400, 'no_changes', '没有要修改的字段。');
        }
        json(response, 200, {
          file: await inbox.updateFile(session.subject, match[1], changes),
        });
        return;
      }
      if (method === 'DELETE') {
        await inbox.trashFile(session.subject, match[1]);
        response.writeHead(204);
        response.end();
        return;
      }
      throw methodNotAllowed();
    }

    throw new HttpError(404, 'not_found', '接口不存在。');
  }

  async function handle(request, response) {
    const url = requestURL(request, config);
    const method = request.method;
    const now = Date.now();

    if (method === 'GET' && url.pathname === '/healthz') {
      json(response, 200, { status: 'running' });
      return;
    }

    if (url.pathname === '/auth/login') {
      if (method !== 'GET') throw methodNotAllowed();
      await handleLogin(request, response);
      return;
    }
    if (url.pathname === '/auth/callback') {
      if (method !== 'GET') throw methodNotAllowed();
      await handleCallback(request, response, url);
      return;
    }
    if (url.pathname === '/auth/logout') {
      if (method !== 'POST') throw methodNotAllowed();
      await handleLogout(request, response);
      return;
    }

    if (url.pathname === '/') {
      if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed();
      servePage(request, response, currentSession(request, now) ? pages.app : pages.landing);
      return;
    }

    const asset = assets.get(url.pathname);
    if (asset) {
      if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed();
      serveAsset(request, response, asset);
      return;
    }

    const shareFileMatch = url.pathname.match(SHARE_FILE);
    if (shareFileMatch) {
      if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed();
      await handleShareDownload(request, response, shareFileMatch[1], shareFileMatch[2]);
      return;
    }
    const shareUnlockMatch = url.pathname.match(SHARE_UNLOCK);
    if (shareUnlockMatch) {
      if (method !== 'POST') throw methodNotAllowed();
      await handleShareUnlock(request, response, shareUnlockMatch[1]);
      return;
    }
    const sharePageMatch = url.pathname.match(SHARE_PAGE);
    if (sharePageMatch) {
      if (method !== 'GET') throw methodNotAllowed();
      await handleSharePage(request, response, url, sharePageMatch[1]);
      return;
    }

    if (url.pathname === '/v1/chat/completions') {
      if (method !== 'POST') throw methodNotAllowed();
      if (!originOK(request, config)) throw new HttpError(403, 'origin_rejected', '请求来源不被允许。');
      const session = currentSession(request, now);
      if (!session) throw new HttpError(401, 'unauthorized', '请先登录。');
      await handleLlmChat(request, response, session);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      const session = currentSession(request, now);
      if (!session) {
        json(response, 401, { error: { code: 'unauthorized', message: '请先登录。' } });
        return;
      }
      await handleApi(request, response, url, session);
      return;
    }

    throw new HttpError(404, 'not_found', '页面不存在。');
  }

  const server = http.createServer({ requestTimeout: config.requestTimeout, maxHeaderSize: 16_384 },
    (request, response) => {
      applySecurityHeaders(response);
      handle(request, response).catch(error => {
        const isApi = Boolean(request.url?.startsWith('/api/'));
        const isLlm = Boolean(request.url?.startsWith('/v1/'));
        if (isLlm) {
          llmError(response, error);
          return;
        }
        if (isApi) {
          apiError(request, response, error);
          return;
        }
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof HttpError) {
          errorPage(response, error.status, error.status === 404 ? '没有找到' : '无法访问', error.message, '/');
          return;
        }
        event('request_failed', { code: error?.code || error?.name || 'internal' });
        errorPage(response, 500, '暂时不可用', '服务器暂时无法完成请求，请稍后再试。', '/');
      });
    });
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;
  server.maxHeadersCount = 100;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  if (config.trustedProxy) {
    server.on('connection', socket => {
      const peer = socket.remoteAddress?.replace(/^::ffff:/, '');
      if (peer !== config.trustedProxy) socket.destroy();
    });
  }

  const timer = setInterval(() => {
    inbox.cleanup().catch(error => event('cleanup_failed', { code: error?.code || 'unknown' }));
  }, 10 * 60_000);
  timer.unref();

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    if (server.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        const force = setTimeout(() => {
          server.closeAllConnections();
          resolve();
        }, 3000);
        force.unref();
      });
    }
    store.close();
  }

  return { server, store, inbox, config, close };
}
