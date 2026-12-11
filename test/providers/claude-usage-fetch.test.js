/**
 * Claude Code usage fetch tests.
 * @file Check when Statumo has Claude Code fetch its usage again, and that fetches run one at a time, once per interval, logging each new failure once.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUsageFetcher, fetchIntervalMs, isFetchDue } from '../../src/providers/claude/usage-fetch.js'

/**
 * Fifteen minutes, in milliseconds.
 * @type {number}
 */
const interval = 15 * 60_000

/**
 * The time the checks run at.
 * @type {Date}
 */
const now = new Date('2026-11-29T00:30:00.000Z')

/**
 * Build a time some minutes before `now`.
 * @param {number} minutes - How many minutes earlier.
 * @returns {Date} The time.
 */
function minutesAgo(minutes) {
  return new Date(now.getTime() - minutes * 60_000)
}

test('Claude usage fetch: turns the setting into an interval of at least 5 minutes, or off', () => {
  assert.equal(fetchIntervalMs(15), interval)
  assert.equal(fetchIntervalMs(1), 5 * 60_000)
  assert.equal(fetchIntervalMs(0), 0)
  assert.equal(fetchIntervalMs(-3), 0)
  assert.equal(fetchIntervalMs(Number.NaN), 0)
})

test('Claude usage fetch: is due once the cache is old and Claude Code was used since', () => {
  /** A subscription account's state. */
  const state = { cachedAt: minutesAgo(20), activeAt: minutesAgo(2), access: 'subscription' }

  assert.equal(isFetchDue(state, now, interval), true)
  assert.equal(isFetchDue({ ...state, cachedAt: minutesAgo(10) }, now, interval), false, 'cache still fresh')
  assert.equal(isFetchDue({ ...state, activeAt: minutesAgo(30) }, now, interval), false, 'no use since the fetch')
  assert.equal(isFetchDue({ ...state, activeAt: null }, now, interval), false, 'never used')
  assert.equal(isFetchDue({ ...state, access: 'api' }, now, interval), false, 'API key')
  assert.equal(isFetchDue(state, now, 0), false, 'turned off')
  assert.equal(isFetchDue({ ...state, cachedAt: null }, now, interval), true, 'no cache yet')
})

test('Claude usage fetch: runs one fetch at a time, once per interval, and logs a new failure once', async () => {
  /** The fetches started, the redraws, the warnings, and the pending fetch's settlers. */
  const calls = []
  const redraws = []
  const warnings = []
  const fetching = []
  let settle = null

  /** The fetcher under test. */
  const { fetchIfDue, fetchNow } = createUsageFetcher({
    /**
     * Record the fetch and wait to be settled.
     * @returns {Promise<void>} Settles when the test says.
     */
    fetch: () => {
      calls.push(true)

      return new Promise((resolve, reject) => {
        settle = { resolve, reject }
      })
    },

    /**
     * Record the redraw.
     * @returns {void}
     */
    onFetched: () => redraws.push(true),

    /**
     * Record whether the request is in flight.
     * @param {boolean} active - Whether usage is being fetched.
     * @returns {void}
     */
    onFetchingChange: active => fetching.push(active),

    /**
     * Record the failure, logged at the debug level.
     * @param {string} message - The failure.
     * @returns {void}
     */
    debug: message => warnings.push(message),
  })

  /** A state that's due for a fetch. */
  const due = { cachedAt: minutesAgo(20), activeAt: minutesAgo(1), access: 'subscription' }

  fetchIfDue(due, now, interval)
  fetchIfDue(due, now, interval)
  assert.equal(calls.length, 1, 'a running fetch blocks another')

  settle.reject(new Error('signed out'))
  await new Promise(resolve => setImmediate(resolve))
  fetchIfDue(due, new Date(now.getTime() + 60_000), interval)
  assert.equal(calls.length, 1, 'a fetch within the interval waits')

  fetchIfDue(due, new Date(now.getTime() + interval), interval)
  settle.reject(new Error('signed out'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.deepEqual(warnings, ['Couldn\'t have Claude Code fetch its usage: signed out'])

  fetchIfDue(due, new Date(now.getTime() + 2 * interval), interval)
  settle.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 3)
  assert.equal(redraws.length, 1)

  /** Two asks to fetch now, made while the first runs. */
  const first = fetchNow()
  const second = fetchNow()

  assert.equal(first, second, 'a second ask joins the running fetch')
  assert.equal(calls.length, 4, 'fetching now skips the interval')
  assert.deepEqual(fetching, [true, false, true, false, true, false, true])
  settle.reject(new Error('timed out'))
  await assert.rejects(first, /timed out/)
  assert.equal(fetching.at(-1), false)
  assert.equal(warnings.at(-1), 'Couldn\'t have Claude Code fetch its usage: timed out')
})
