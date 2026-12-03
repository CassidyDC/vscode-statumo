/**
 * Session activity tests.
 * @file Check how a session's turn and each process's wait resolve to working, waiting, or idle, and how stale or ambiguous waits are left out.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isWaiting, resolveActivity, statusStaleMs, waitingLabel } from '../../src/usage/activity.js'
import { isContextStale } from '../../src/usage/levels.js'

/**
 * A fixed current time for every test.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * A time some minutes before now.
 * @param {number} minutes - How many minutes ago.
 * @returns {Date} The time.
 */
function minutesAgo(minutes) {
  return new Date(now.getTime() - minutes * 60_000)
}

/**
 * Build a session with a turn and some process statuses.
 * @param {'working' | 'idle' | null} activity - The session's turn.
 * @param {Array<{ waiting: string | null, statusAt: Date }>} [statuses] - Each process's status.
 * @param {Date} [updatedAt] - When the chat last changed.
 * @returns {import('../../src/usage/model.js').SessionReading} The session.
 */
function sessionWith(activity, statuses, updatedAt = now) {
  return { title: null, cwd: '/work/project', context: { tokens: 1, window: 10, percent: 10 }, activity, statuses, updatedAt }
}

test('shows a fresh wait from the one live process over the turn, by its reason', () => {
  assert.deepEqual(resolveActivity(sessionWith('working', [{ waiting: 'approval', statusAt: minutesAgo(1) }]), now), { state: 'waiting', reason: 'approval' })
  assert.deepEqual(resolveActivity(sessionWith('idle', [{ waiting: 'input', statusAt: now }]), now), { state: 'waiting', reason: 'input' })
  assert.deepEqual(resolveActivity(sessionWith('idle', [{ waiting: 'other', statusAt: now }]), now), { state: 'waiting', reason: null })
})

test('restores the turn once the wait clears', () => {
  assert.deepEqual(resolveActivity(sessionWith('working', [{ waiting: null, statusAt: now }]), now), { state: 'working', reason: null })
  assert.deepEqual(resolveActivity(sessionWith('idle', [{ waiting: null, statusAt: now }]), now), { state: 'idle', reason: null })
  assert.deepEqual(resolveActivity(sessionWith(null, undefined), now), { state: null, reason: null })
})

test('drops a wait three minutes after its status was last confirmed', () => {
  /** A wait confirmed right at the limit, and one just past it. */
  const atLimit = sessionWith('idle', [{ waiting: 'approval', statusAt: new Date(now.getTime() - statusStaleMs) }])
  const pastLimit = sessionWith('idle', [{ waiting: 'approval', statusAt: new Date(now.getTime() - statusStaleMs - 1) }])

  assert.equal(resolveActivity(atLimit, now).state, 'waiting')
  assert.equal(resolveActivity(pastLimit, now).state, 'idle')
})

test('shows no wait while two live processes report the session, and the wait again once the other goes quiet', () => {
  /** A waiting process and an idle one on the same chat. */
  const both = sessionWith('working', [{ waiting: 'approval', statusAt: now }, { waiting: null, statusAt: minutesAgo(2) }], minutesAgo(1))
  const otherGone = sessionWith('working', [{ waiting: 'approval', statusAt: now }, { waiting: null, statusAt: minutesAgo(4) }], minutesAgo(1))

  assert.deepEqual(resolveActivity(both, now), { state: 'working', reason: null })
  assert.equal(isWaiting(both, now), false)
  assert.equal(resolveActivity(otherGone, now).state, 'waiting')
})

test('counts a working session gone quiet as idle', () => {
  assert.equal(resolveActivity(sessionWith('working', [], minutesAgo(4)), now).state, 'idle')
  assert.equal(resolveActivity({ ...sessionWith('working', [], minutesAgo(4)), workingStaleMs: 10 * 60_000 }, now).state, 'working')
})

test('names what a wait is for', () => {
  assert.equal(waitingLabel('approval'), 'Waiting for approval')
  assert.equal(waitingLabel('input'), 'Waiting for your answer')
  assert.equal(waitingLabel(null), 'Waiting for you')
})

test('keeps a waiting chat\'s context past the idle cut-off, and applies the cut-off once the wait clears or expires', () => {
  /** A chat last active five hours ago, waiting, cleared, and with an expired wait. */
  const waiting = sessionWith('idle', [{ waiting: 'input', statusAt: now }], new Date(now.getTime() - 5 * 3_600_000))
  const cleared = sessionWith('idle', [{ waiting: null, statusAt: now }], new Date(now.getTime() - 5 * 3_600_000))
  const expired = sessionWith('idle', [{ waiting: 'input', statusAt: minutesAgo(10) }], new Date(now.getTime() - 5 * 3_600_000))

  assert.equal(isContextStale(waiting, now, 4), false)
  assert.equal(isContextStale(cleared, now, 4), true)
  assert.equal(isContextStale(expired, now, 4), true)
})
