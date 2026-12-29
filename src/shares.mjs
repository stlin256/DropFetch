import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_BYTES = 32;
const MAX_MEMORY = 64 * 1024 * 1024;

export const SHARE_PASSWORD_MIN = 4;
export const SHARE_PASSWORD_MAX = 128;

export function validateSharePassword(value) {
  if (typeof value !== 'string') return false;
  const length = Array.from(value.normalize('NFC')).length;
  return length >= SHARE_PASSWORD_MIN && length <= SHARE_PASSWORD_MAX;
}

export async function hashSharePassword(password) {
  const normalized = password.normalize('NFC');
  const salt = randomBytes(16);
  const derived = await scryptAsync(normalized, salt, KEY_BYTES, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAX_MEMORY,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${Buffer.from(derived).toString('base64url')}`;
}

export async function verifySharePassword(password, encoded) {
  if (typeof password !== 'string' || typeof encoded !== 'string') return false;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const params = parts.slice(1, 4).map(Number);
  if (params[0] !== SCRYPT_N || params[1] !== SCRYPT_R || params[2] !== SCRYPT_P) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 16 || expected.length !== KEY_BYTES) return false;
  try {
    const actual = Buffer.from(await scryptAsync(password.normalize('NFC'), salt, KEY_BYTES, {
      N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAX_MEMORY,
    }));
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export class AttemptLimiter {
  constructor({ maxFailures = 8, windowMs = 10 * 60_000, lockMs = 60_000 } = {}) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.lockMs = lockMs;
    this.entries = new Map();
  }

  check(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true };
    if (entry.lockedUntil > now) return { allowed: false, retryAfter: entry.lockedUntil - now };
    if (entry.firstAt + this.windowMs <= now) {
      this.entries.delete(key);
      return { allowed: true };
    }
    return { allowed: true };
  }

  fail(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry || entry.firstAt + this.windowMs <= now) {
      entry = { firstAt: now, failures: 0, lockedUntil: 0 };
    }
    entry.failures += 1;
    if (entry.failures >= this.maxFailures) entry.lockedUntil = now + this.lockMs;
    this.entries.set(key, entry);
  }

  success(key) {
    this.entries.delete(key);
  }

  clear(key) {
    this.entries.delete(key);
  }
}

export class ShareThrottle {
  constructor(rateBytesPerSecond) {
    this.rate = Number(rateBytesPerSecond) || 0;
    this.nextAvailable = 0;
  }

  async wait(bytes) {
    if (this.rate <= 0) return;
    const now = performance.now();
    const start = Math.max(now, this.nextAvailable);
    this.nextAvailable = start + (bytes / this.rate) * 1000;
    const delayMs = this.nextAvailable - now;
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
}

export class ShareConcurrency {
  constructor(limit = 4) {
    this.limit = limit;
    this.active = new Map();
  }

  acquire(key) {
    const count = this.active.get(key) || 0;
    if (count >= this.limit) return null;
    this.active.set(key, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = (this.active.get(key) || 1) - 1;
      if (current <= 0) this.active.delete(key);
      else this.active.set(key, current);
    };
  }
}
