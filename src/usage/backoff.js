/**
 * Waits after failures.
 * @file Work out how long a source waits before its next automatic attempt while it keeps failing, and how long a provider asks Statumo to hold off.
 */

/**
 * The longest a source waits after failures, before its random part, in milliseconds.
 * @type {number}
 */
const longestWaitMs = 60 * 60_000

/**
 * The largest random part added to a lengthened wait, as a share of the wait.
 * @type {number}
 */
const randomShare = 0.1

/**
 * A source's failures in a row and when its next automatic attempt is due.
 * @typedef {object} Backoff
 * @property {number} failures - How many attempts in a row failed in a way that lengthens the wait.
 * @property {number} nextAt - When the next automatic attempt is due, in epoch milliseconds.
 */

/**
 * Work out how long a source waits after its failures in a row. The first failure keeps the normal
 * wait, so one bad attempt changes nothing. Each further one doubles it, up to an hour, and adds up
 * to 10% at random, so many machines don't all try again at once after an outage. A normal wait
 * longer than an hour is never cut.
 * @param {number} intervalMs - The source's normal wait, in milliseconds.
 * @param {number} failures - The failures in a row.
 * @param {() => number} [random] - Gives a number from 0 up to 1, which tests fix.
 * @returns {number} The wait, in milliseconds.
 */
function waitAfterFailures(intervalMs, failures, random = Math.random) {
  if (failures <= 1 || intervalMs <= 0) return Math.max(intervalMs, 0)

  /** The normal wait doubled for each failure after the first, up to an hour. */
  const doubled = Math.min(intervalMs * 2 ** Math.min(failures - 1, 30), longestWaitMs)

  if (doubled <= intervalMs) return intervalMs
  return doubled + doubled * randomShare * random()
}

/**
 * Whether a failure lengthens a source's wait. A program that isn't found doesn't: trying a missing
 * program again costs nothing, and a longer wait would keep one just installed from showing.
 * @param {import('./reasons.js').ReasonCode | null | undefined} reason - Why the attempt failed, or none when it didn't.
 * @returns {boolean} True for a failure that counts.
 */
function lengthensWait(reason) {
  return Boolean(reason) && reason !== 'notFound'
}

/**
 * Work out a source's wait after an attempt. A success, an attempt that sent nothing, an answer
 * that the account is signed out, and a program that isn't found all bring back the normal wait,
 * and give none. A first failure is counted but holds nothing off, so one bad attempt changes
 * nothing: the source's own interval still applies, and a newly focused window tries as before.
 * @param {Backoff | null | undefined} previous - The source's wait before the attempt.
 * @param {Date} at - When the attempt began.
 * @param {import('./reasons.js').ReasonCode | null | undefined} reason - Why it failed, or none when it didn't.
 * @param {number} intervalMs - The source's normal wait, in milliseconds.
 * @param {() => number} [random] - Gives a number from 0 up to 1, which tests fix.
 * @returns {Backoff | null} The wait after the attempt, or null for the normal one.
 */
function nextBackoff(previous, at, reason, intervalMs, random = Math.random) {
  if (!lengthensWait(reason)) return null

  /** The failures in a row, this one included. */
  const failures = (previous?.failures ?? 0) + 1

  return { failures, nextAt: at.getTime() + (failures > 1 ? waitAfterFailures(intervalMs, failures, random) : 0) }
}

/**
 * Whether a source still waits after failures.
 * @param {Backoff | null | undefined} backoff - The source's wait.
 * @param {Date} now - The current time.
 * @returns {boolean} True until its next attempt is due.
 */
function isWaiting(backoff, now) {
  return Boolean(backoff) && now.getTime() < backoff.nextAt
}

/**
 * Read an HTTP `Retry-After` header: a number of seconds, or a date. A wait longer than an hour is
 * cut to an hour, and a date already past gives none.
 * @param {string | null | undefined} value - The header's value.
 * @param {Date} now - The current time, which a date is measured from.
 * @returns {number | null} How long to wait, in milliseconds, or null when the header is missing or can't be read.
 */
function parseRetryAfter(value, now) {
  /** The header's value without spaces around it. */
  const text = typeof value === 'string' ? value.trim() : ''

  if (!text) return null

  /** When the wait ends, in epoch milliseconds. */
  const until = /^\d+$/.test(text) ? now.getTime() + Number(text) * 1000 : Date.parse(text)

  if (!Number.isFinite(until)) return null
  return Math.min(Math.max(until - now.getTime(), 0), longestWaitMs)
}

export { isWaiting, lengthensWait, longestWaitMs, nextBackoff, parseRetryAfter, waitAfterFailures }
