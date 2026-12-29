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

  begin(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (entry) {
      if (entry.lockedUntil > now) {
        return { allowed: false, retryAfter: entry.lockedUntil - now, attempt: null };
      }
      if (entry.firstAt !== null && entry.firstAt + this.windowMs <= now) {
        this.entries.delete(key);
        entry = null;
      } else if (entry.failures >= this.maxFailures) {
        // The lock elapsed: give back one failure slot for a single probe.
        // If the probe fails it consumes the slot and locks again immediately.
        entry.lockedUntil = 0;
        entry.failures = Math.max(0, this.maxFailures - 1);
      }
    }
    if (!entry) {
      entry = { firstAt: null, failures: 0, lockedUntil: 0, inFlight: 0 };
      this.entries.set(key, entry);
    }
    if (entry.failures + entry.inFlight >= this.maxFailures) {
      return { allowed: false, retryAfter: 1000, attempt: null };
    }
    entry.inFlight += 1;
    const reserved = entry;
    let settled = false;
    const isCurrent = () => this.entries.get(key) === reserved;

    return {
      allowed: true,
      attempt: {
        fail: (failedAt = Date.now()) => {
          if (settled) return;
          settled = true;
          reserved.inFlight -= 1;
          if (!isCurrent()) return;
          if (reserved.firstAt !== null && reserved.firstAt + this.windowMs <= failedAt) {
            const next = {
              firstAt: failedAt, failures: 1, lockedUntil: 0, inFlight: 0,
            };
            if (next.failures >= this.maxFailures) next.lockedUntil = failedAt + this.lockMs;
            this.entries.set(key, next);
            return;
          }
          if (reserved.firstAt === null) reserved.firstAt = failedAt;
          reserved.failures += 1;
          if (reserved.failures >= this.maxFailures) {
            reserved.lockedUntil = failedAt + this.lockMs;
          }
        },
        success: () => {
          if (settled) return;
          settled = true;
          reserved.inFlight -= 1;
          if (isCurrent()) this.entries.delete(key);
        },
        release: () => {
          if (settled) return;
          settled = true;
          reserved.inFlight -= 1;
          if (!isCurrent()) return;
          if (reserved.inFlight === 0 && reserved.failures === 0 && reserved.lockedUntil === 0) {
            this.entries.delete(key);
          }
        },
      },
    };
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
