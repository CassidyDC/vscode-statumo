/**
 * Wait after failures tests.
 * @file Check that a source that keeps failing waits longer each time up to an hour, that a success, a missing program, and a first failure keep the normal wait, and that a `Retry-After` header is read in both forms and cut to an hour.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isWaiting, longestWaitMs, nextBackoff, parseRetryAfter, waitAfterFailures } from '../../src/usage/backoff.js'

/**
 * Five minutes, the usual wait of `agy usage` and the Codex app server, in milliseconds.
 * @type {number}
 */
const fiveMinutes = 5 * 60_000

/**
 * Give no random part, so waits are exact.
 * @returns {number} Zero.
 */
const noRandom = () => 0

test('a source that fails three times waits 5, 10 and 20 minutes, the first failure holding off nothing beyond the normal wait, and a success brings back 5', () => {
  /** The time of the first attempt. */
  const at = new Date(Date.UTC(2026, 11, 11, 9))

  assert.deepEqual([1, 2, 3].map(failures => waitAfterFailures(fiveMinutes, failures, noRandom)), [fiveMinutes, 2 * fiveMinutes, 4 * fiveMinutes])

  /** The wait after the first failure, then after the next two, each tried when the one before ends. */
  const first = nextBackoff(null, at, 'timeout', fiveMinutes, noRandom)
  const second = nextBackoff(first, new Date(at.getTime() + fiveMinutes), 'timeout', fiveMinutes, noRandom)
  const third = nextBackoff(second, new Date(second.nextAt), 'unreachable', fiveMinutes, noRandom)

  assert.deepEqual(first, { failures: 1, nextAt: at.getTime() })
  assert.ok(!isWaiting(first, at))
  assert.equal(second.nextAt - at.getTime(), 3 * fiveMinutes)
  assert.ok(isWaiting(second, new Date(second.nextAt - 1)))
  assert.ok(!isWaiting(second, new Date(second.nextAt)))
  assert.deepEqual(third, { failures: 3, nextAt: at.getTime() + 7 * fiveMinutes })
  assert.equal(nextBackoff(third, new Date(third.nextAt), null, fiveMinutes, noRandom), null)
  assert.ok(!isWaiting(null, at))
})

test('a program that isn\'t found keeps the normal wait, whatever failed before', () => {
  /** A source that has failed four times. */
  const at = new Date(Date.UTC(2026, 11, 11, 9))
  const backoff = { failures: 4, nextAt: at.getTime() + 40 * 60_000 }

  assert.equal(nextBackoff(backoff, at, 'notFound', fiveMinutes, noRandom), null)
  assert.equal(nextBackoff(null, at, 'notFound', fiveMinutes, noRandom), null)
})

test('the wait stops doubling at an hour, adds up to 10% at random only once it\'s longer than normal, and never cuts a normal wait over an hour', () => {
  assert.equal(waitAfterFailures(fiveMinutes, 6, noRandom), longestWaitMs)
  assert.equal(waitAfterFailures(fiveMinutes, 60, noRandom), longestWaitMs)
  assert.equal(waitAfterFailures(fiveMinutes, 2, () => 0.999), 2 * fiveMinutes + 2 * fiveMinutes * 0.1 * 0.999)
  assert.equal(waitAfterFailures(fiveMinutes, 1, () => 0.999), fiveMinutes)
  assert.equal(waitAfterFailures(2 * longestWaitMs, 5, () => 0.999), 2 * longestWaitMs)
})

test('reads Retry-After as seconds or a date, cuts it to an hour, and ignores one it can\'t read', () => {
  /** The current time. */
  const now = new Date(Date.UTC(2026, 11, 11, 9))

  assert.equal(parseRetryAfter('3600', now), 3_600_000)
  assert.equal(parseRetryAfter(' 120 ', now), 120_000)
  assert.equal(parseRetryAfter('7200', now), longestWaitMs)
  assert.equal(parseRetryAfter(new Date(now.getTime() + 30 * 60_000).toUTCString(), now), 30 * 60_000)
  assert.equal(parseRetryAfter(new Date(now.getTime() + 3 * 3_600_000).toUTCString(), now), longestWaitMs)
  assert.equal(parseRetryAfter(new Date(now.getTime() - 60_000).toUTCString(), now), 0)

  for (const value of [null, undefined, '', 'soon']) assert.equal(parseRetryAfter(value, now), null)
})
