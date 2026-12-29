import { isIP } from 'node:net';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export class ConfigError extends Error {}

function required(env, name) {
  const value = env[name]?.trim();
  if (!value || value.includes('CHANGE_ME')) throw new ConfigError(`Configure ${name}`);
  return value;
}

function httpsUrl(env, name) {
  const raw = required(env, name);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be a URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ConfigError(`${name} must be an HTTPS URL without credentials, query, or fragment`);
  }
  return url;
}

function secureOrigin(env, name) {
  const url = httpsUrl(env, name);
  if (url.pathname !== '/') throw new ConfigError(`${name} must be an HTTPS origin without a path`);
  return url;
}

function integer(env, name, fallback, min, max) {
  const raw = env[name] ?? String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new ConfigError(`Invalid ${name}`);
  return value;
}

function absolutePath(env, name) {
  const value = required(env, name);
  if (!value.startsWith('/') || value.includes('\0')) throw new ConfigError(`${name} must be an absolute path`);
  return value.replace(/\/+$/, '') || '/';
}

function privateIPv4(value) {
  if (isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function configuration(env = process.env) {
  const publicUrl = secureOrigin(env, 'PUBLIC_URL');
  const issuer = httpsUrl(env, 'OIDC_ISSUER');
  const host = (env.LISTEN_HOST || '127.0.0.1').trim();
  const loopback = ['127.0.0.1', '::1'].includes(host);
  if (!loopback && !privateIPv4(host)) throw new ConfigError('LISTEN_HOST must be loopback or a private IPv4 address');

  const trustedProxy = env.TRUSTED_PROXY_IP?.trim() || null;
  if (trustedProxy && !privateIPv4(trustedProxy)) {
    throw new ConfigError('TRUSTED_PROXY_IP must be a private IPv4 address');
  }
  if (!loopback && !trustedProxy) throw new ConfigError('A non-loopback LISTEN_HOST requires TRUSTED_PROXY_IP');

  const subjects = new Set(required(env, 'ALLOWED_SUBJECTS').split(',').map(x => x.trim()).filter(Boolean));
  if (!subjects.size) throw new ConfigError('An explicit subject allowlist is required');

  const dataDir = absolutePath(env, 'DATA_DIR');
  const inboxDir = absolutePath(env, 'INBOX_DIR');
  if (dataDir === inboxDir) throw new ConfigError('DATA_DIR and INBOX_DIR must be different');

  const maxFileMib = integer(env, 'MAX_FILE_MIB', 4096, 1, 16384);
  const maxTotalGib = integer(env, 'MAX_TOTAL_GIB', 30, 1, 1024);
  const chunkMib = integer(env, 'CHUNK_MIB', 8, 1, 64);
  const chunkBytes = chunkMib * MiB;
  const llmChunkKib = integer(env, 'LLM_CHUNK_KIB', 512, 64, 8192);
  const llmChunkBytes = llmChunkKib * 1024;
  if (llmChunkBytes > chunkBytes) throw new ConfigError('LLM_CHUNK_KIB cannot exceed CHUNK_MIB');
  const maxFileBytes = maxFileMib * MiB;
  const maxTotalBytes = maxTotalGib * GiB;
  if (maxFileBytes < 1) throw new ConfigError('MAX_FILE_MIB is too small');

  const maxDays = integer(env, 'SESSION_MAX_DAYS', 30, 1, 90);
  const idleDays = integer(env, 'SESSION_IDLE_DAYS', 14, 1, maxDays);

  return {
    publicUrl,
    issuer,
    clientId: required(env, 'OIDC_CLIENT_ID'),
    clientSecret: required(env, 'OIDC_CLIENT_SECRET'),
    subjects,
    host,
    port: integer(env, 'LISTEN_PORT', 4193, 1024, 65535),
    trustedProxy,
    dataDir,
    inboxDir,
    filesDir: `${inboxDir}/files`,
    incomingDir: `${inboxDir}/.incoming`,
    trashDir: `${inboxDir}/.trash`,
    indexPath: `${inboxDir}/INDEX.json`,
    readmePath: `${inboxDir}/README.txt`,
    maxFileBytes,
    maxTotalBytes,
    chunkBytes,
    llmChunkBytes,
    llmBodyLimit: Math.ceil(llmChunkBytes * 4 / 3) + 65_536,
    maxFileCount: integer(env, 'MAX_FILE_COUNT', 5000, 1, 100000),
    sessionMaxAge: maxDays * 86400_000,
    sessionIdleAge: idleDays * 86400_000,
    partialTtl: integer(env, 'PARTIAL_TTL_HOURS', 24, 1, 720) * 3600_000,
    requestTimeout: 600_000,
    fileListLimit: 500,
  };
}
