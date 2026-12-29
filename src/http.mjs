import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { HttpError } from './errors.mjs';

export const SESSION_COOKIE = '__Host-inbox_session';
export const FLOW_COOKIE = '__Host-inbox_flow';

const HTML_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

export function applySecurityHeaders(response) {
  for (const [name, value] of Object.entries(HTML_HEADERS)) response.setHeader(name, value);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

export function cookies(request) {
  const result = Object.create(null);
  for (const item of (request.headers.cookie || '').split(';')) {
    const index = item.indexOf('=');
    if (index > 0) {
      const key = item.slice(0, index).trim();
      if (Object.hasOwn(result, key)) {
        result[key] = '';
        continue;
      }
      result[key] = item.slice(index + 1).trim();
    }
  }
  return result;
}

export function cookie(name, value, age, path = '/') {
  return `${name}=${value}; Path=${path}; Max-Age=${Math.max(0, Math.floor(age / 1000))}; Secure; HttpOnly; SameSite=Lax`;
}

export function requestURL(request, config) {
  if (request.headers.host !== config.publicUrl.host || !request.url
      || !request.url.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
    throw new HttpError(400, 'bad_request', '请求地址无效。');
  }
  let url;
  try {
    url = new URL(request.url, config.publicUrl);
  } catch {
    throw new HttpError(400, 'bad_request', '请求地址无效。');
  }
  if (url.origin !== config.publicUrl.origin) throw new HttpError(400, 'bad_request', '请求地址无效。');
  return url;
}

export const originOK = (request, config) => request.headers.origin === config.publicUrl.origin;

export function json(response, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...extraHeaders,
  });
  response.end(response.req?.method === 'HEAD' ? undefined : data);
}

export function text(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(response.req?.method === 'HEAD' ? undefined : body);
}

export function html(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(response.req?.method === 'HEAD' ? undefined : body);
}

export function redirect(response, location, setCookies) {
  if (setCookies !== undefined) response.setHeader('Set-Cookie', setCookies);
  response.writeHead(303, { Location: location });
  response.end();
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export function errorPage(response, status, title, message, action = '/') {
  html(response, status, `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#f5f6f8">
  <title>${escapeHtml(title)} · DropFetch</title>
  <link rel="stylesheet" href="/assets/app.css">
</head>
<body class="message-page">
  <main class="message-card">
    <div class="message-brand">DropFetch</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a class="button primary" href="${escapeHtml(action)}">返回 DropFetch</a>
  </main>
</body>
</html>`);
}

export async function readJson(request, limit = 65_536) {
  const type = request.headers['content-type'] || '';
  if (!/^application\/json(?:\s*;|$)/i.test(type)) throw new HttpError(415, 'unsupported_media_type', '需要 JSON 请求体。');
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'request_too_large', '请求体过大。');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'request_too_large', '请求体过大。');
    chunks.push(chunk);
  }
  if (size === 0) throw new HttpError(400, 'invalid_json', '请求体为空。');
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', '请求体不是有效的 JSON。');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_json', '请求体必须是 JSON 对象。');
  }
  return value;
}

export async function readForm(request, limit = 65_536) {
  const type = request.headers['content-type'] || '';
  if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type)) {
    throw new HttpError(415, 'unsupported_media_type', '需要表单请求体。');
  }
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, 'request_too_large', '请求体过大。');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'request_too_large', '请求体过大。');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

export function drain(request) {
  if (!request.complete) request.resume();
}

export function contentDisposition(name) {
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, char =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="download.bin"; filename*=UTF-8''${encoded}`;
}

const BYTE_RANGE_PATTERN = /^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i;

export function parseRange(header, size) {
  if (typeof header !== 'string') return null;
  const value = header.trim();
  if (!value || value.includes(',')) return null;
  const match = BYTE_RANGE_PATTERN.exec(value);
  if (!match) return null;
  const [, first, last] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const suffix = Number(last);
    if (size <= 0 || suffix === 0) return { unsatisfiable: true };
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (size <= 0 || start >= size || end < start) return { unsatisfiable: true };
  return { start, end };
}

export function streamDownload(response, request, filePath, name, size, { throttle = null } = {}) {
  const range = parseRange(request.headers.range, size);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': contentDisposition(name),
    'Accept-Ranges': 'bytes',
  };
  let status = 200;
  let length = size;
  let streamOptions;
  if (range?.unsatisfiable) {
    status = 416;
    length = 0;
    headers['Content-Range'] = `bytes */${size}`;
  } else if (range) {
    status = 206;
    length = range.end - range.start + 1;
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
    streamOptions = { start: range.start, end: range.end };
  }
  headers['Content-Length'] = length;
  response.writeHead(status, headers);
  if (request.method === 'HEAD' || status === 416) {
    response.end();
    return;
  }
  const stream = createReadStream(filePath, streamOptions);
  const downstream = throttle
    ? stream.pipe(new Transform({
      transform(chunk, _encoding, callback) {
        throttle.wait(chunk.length).then(() => callback(null, chunk), callback);
      },
    }))
    : stream;
  stream.on('error', () => response.destroy());
  downstream.on('error', () => response.destroy());
  response.on('close', () => {
    stream.destroy();
    if (downstream !== stream) downstream.destroy();
  });
  downstream.pipe(response);
}
