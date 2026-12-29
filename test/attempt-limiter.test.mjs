import test from 'node:test';
import assert from 'node:assert/strict';
import { AttemptLimiter } from '../src/shares.mjs';

test('locks after maxFailures, grants one probe after the lock, and resets after the window', () => {
  const limiter = new AttemptLimiter({ maxFailures: 8, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-lock';
  const start = 1_000_000;

  for (let i = 0; i < 8; i += 1) {
    const reservation = limiter.begin(key, start);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(start);
  }

  const blocked = limiter.begin(key, start);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.attempt, null);
  assert.equal(blocked.retryAfter, 60_000);

  const lockExpiry = start + 60_000;
  const probe = limiter.begin(key, lockExpiry);
  assert.equal(probe.allowed, true);
  probe.attempt.fail(lockExpiry);

  const relocked = limiter.begin(key, lockExpiry);
  assert.equal(relocked.allowed, false);
  assert.equal(relocked.attempt, null);
  assert.equal(relocked.retryAfter, 60_000);

  const nextWindow = start + 600_000;
  for (let i = 0; i < 8; i += 1) {
    const reservation = limiter.begin(key, nextWindow);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(nextWindow);
  }
  const blockedAgain = limiter.begin(key, nextWindow);
  assert.equal(blockedAgain.allowed, false);
  assert.equal(blockedAgain.retryAfter, 60_000);
});

test('reserves capacity before verification and blocks excess concurrency immediately', () => {
  const limiter = new AttemptLimiter({ maxFailures: 8, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-concurrent';
  const now = 2_000_000;
  const reservations = [];

  for (let i = 0; i < 8; i += 1) {
    const reservation = limiter.begin(key, now);
    assert.equal(reservation.allowed, true);
    reservations.push(reservation);
  }

  const early = limiter.begin(key, now);
  assert.equal(early.allowed, false);
  assert.equal(early.attempt, null);
  assert.equal(early.retryAfter, 1000);

  for (let i = 0; i < 7; i += 1) reservations[i].attempt.fail(now);
  const waiting = limiter.begin(key, now);
  assert.equal(waiting.allowed, false);
  assert.equal(waiting.attempt, null);
  assert.equal(waiting.retryAfter, 1000);

  reservations[7].attempt.fail(now);
  const locked = limiter.begin(key, now);
  assert.equal(locked.allowed, false);
  assert.equal(locked.attempt, null);
  assert.equal(locked.retryAfter, 60_000);
});

test('success clears accumulated failures and a lock', () => {
  const limiter = new AttemptLimiter({ maxFailures: 3, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-success';
  const now = 3_000_000;

  for (let i = 0; i < 2; i += 1) {
    const reservation = limiter.begin(key, now);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(now);
  }
  const accepted = limiter.begin(key, now);
  assert.equal(accepted.allowed, true);
  accepted.attempt.success(now);

  for (let i = 0; i < 3; i += 1) {
    const reservation = limiter.begin(key, now);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(now);
  }
  assert.equal(limiter.begin(key, now).allowed, false);

  const probeAt = now + 60_000;
  const probe = limiter.begin(key, probeAt);
  assert.equal(probe.allowed, true);
  probe.attempt.success(probeAt);

  for (let i = 0; i < 3; i += 1) {
    const reservation = limiter.begin(key, probeAt);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(probeAt);
  }
  assert.equal(limiter.begin(key, probeAt).allowed, false);
});

test('release frees a slot without counting a failure', () => {
  const limiter = new AttemptLimiter({ maxFailures: 2, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-release';
  const now = 4_000_000;

  const first = limiter.begin(key, now);
  const second = limiter.begin(key, now);
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(limiter.begin(key, now).allowed, false);

  first.attempt.release();
  const freed = limiter.begin(key, now);
  assert.equal(freed.allowed, true);

  second.attempt.release();
  freed.attempt.release();
  for (let i = 0; i < 2; i += 1) {
    const reservation = limiter.begin(key, now);
    assert.equal(reservation.allowed, true);
    reservation.attempt.fail(now);
  }
  assert.equal(limiter.begin(key, now).allowed, false);
});

test('settling a reservation more than once is idempotent', () => {
  const limiter = new AttemptLimiter({ maxFailures: 2, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-idempotent';
  const now = 5_000_000;

  const first = limiter.begin(key, now);
  const second = limiter.begin(key, now);
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(limiter.begin(key, now).allowed, false);

  first.attempt.fail(now);
  first.attempt.fail(now);
  const afterDuplicateFail = limiter.begin(key, now);
  assert.equal(afterDuplicateFail.allowed, false);
  assert.equal(afterDuplicateFail.retryAfter, 1000);

  first.attempt.success(now);
  first.attempt.release();
  const afterExtraSettle = limiter.begin(key, now);
  assert.equal(afterExtraSettle.allowed, false);
  assert.equal(afterExtraSettle.retryAfter, 1000);

  second.attempt.fail(now);
  const locked = limiter.begin(key, now);
  assert.equal(locked.allowed, false);
  assert.equal(locked.retryAfter, 60_000);
});

test('clear removes attempts and stale reservations cannot write to a new entry', () => {
  const limiter = new AttemptLimiter({ maxFailures: 2, windowMs: 600_000, lockMs: 60_000 });
  const key = 'share-clear';
  const now = 6_000_000;

  const oldFirst = limiter.begin(key, now);
  const oldSecond = limiter.begin(key, now);
  assert.equal(oldFirst.allowed, true);
  assert.equal(oldSecond.allowed, true);
  assert.equal(limiter.begin(key, now).allowed, false);

  limiter.clear(key);
  const fresh = limiter.begin(key, now);
  assert.equal(fresh.allowed, true);

  oldFirst.attempt.fail(now);
  oldSecond.attempt.fail(now);
  fresh.attempt.fail(now);
  const second = limiter.begin(key, now);
  assert.equal(second.allowed, true);
  second.attempt.fail(now);

  const locked = limiter.begin(key, now);
  assert.equal(locked.allowed, false);
  assert.equal(locked.retryAfter, 60_000);

  limiter.clear(key);
  assert.equal(limiter.begin(key, now).allowed, true);
});

test('window expiry detaches stale in-flight reservations', () => {
  const limiter = new AttemptLimiter({ maxFailures: 2, windowMs: 1000, lockMs: 500 });
  const key = 'share-window';
  const start = 7_000_000;

  const failed = limiter.begin(key, start);
  failed.attempt.fail(start);
  const stale = limiter.begin(key, start);
  assert.equal(stale.allowed, true);

  const next = start + 1000;
  const fresh = limiter.begin(key, next);
  assert.equal(fresh.allowed, true);

  stale.attempt.fail(next);
  fresh.attempt.fail(next);
  const second = limiter.begin(key, next);
  assert.equal(second.allowed, true);
  second.attempt.fail(next);

  const locked = limiter.begin(key, next);
  assert.equal(locked.allowed, false);
  assert.equal(locked.retryAfter, 500);
});
