/**
 * Rate-limit level tests.
 * @file Check the per-window and per-tool warning levels, that a stale window never warns, and when a kept reading runs out.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getToolLevel, getWindowLevel, isLimitExpired } from '../../src/usage/levels.js'
import { keepLimit } from '../../src/usage/model.js'

/**
 * A fixed current time for every test.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The default warning and error thresholds.
 * @type {{ warningThreshold: number, errorThreshold: number }}
 */
const thresholds = { warningThreshold: 25, errorThreshold: 10 }

test('warns and errors per window', () => {
  /**
   * Build a current reading at a given percent used.
   * @param {number} percentUsed - Percent of the window used.
   * @returns {import('../../src/usage/model.js').LimitReading} The reading.
   */
  const limit = percentUsed => ({ percentUsed, resetsAt: null })
  assert.equal(getWindowLevel(limit(50), thresholds, now), null)
  assert.equal(getWindowLevel(limit(75), thresholds, now), 'warning')
  assert.equal(getWindowLevel(limit(95), thresholds, now), 'error')
  assert.equal(getWindowLevel(null, thresholds, now), null)
  assert.equal(getToolLevel({ fiveHour: limit(95), sevenDay: limit(80) }, thresholds, now), 'error')
  assert.equal(getToolLevel({ fiveHour: limit(10), sevenDay: limit(80) }, thresholds, now), 'warning')
  assert.equal(getToolLevel({ fiveHour: null, sevenDay: limit(10) }, thresholds, now), null)
  assert.equal(getToolLevel({ fiveHour: limit(10), sevenDay: limit(10), sevenDayFable: limit(80) }, thresholds, now), 'warning')
  assert.equal(getToolLevel({ fiveHour: limit(10), sevenDay: limit(10), sevenDayFable: limit(95) }, thresholds, now), 'warning')
  assert.equal(getToolLevel({ fiveHour: limit(10), sevenDay: limit(95), sevenDayFable: limit(100) }, thresholds, now), 'error')
})

test('never warns for a window whose reset has passed', () => {
  assert.equal(getWindowLevel({ percentUsed: 90, resetsAt: new Date(2026, 10, 22, 9, 0) }, thresholds, now), null)
})

test('runs a kept reading out at its reset, or one window length after it was observed', () => {
  /** An hour ago, and readings observed then, one with a reset in the past and one with none. */
  const hourAgo = new Date(now.getTime() - 3_600_000)
  const pastReset = { percentUsed: 40, resetsAt: new Date(now.getTime() - 1) }
  const noReset = { percentUsed: 40, resetsAt: null }

  assert.equal(isLimitExpired(pastReset, 'fiveHour', now), false)
  assert.equal(isLimitExpired(noReset, 'fiveHour', new Date(now.getTime() + 30 * 86_400_000)), false)
  assert.equal(isLimitExpired(keepLimit(pastReset, hourAgo), 'sevenDay', now), true)
  assert.equal(isLimitExpired(keepLimit(noReset, hourAgo), 'fiveHour', new Date(hourAgo.getTime() + 5 * 3_600_000 - 1)), false)
  assert.equal(isLimitExpired(keepLimit(noReset, hourAgo), 'fiveHour', new Date(hourAgo.getTime() + 5 * 3_600_000)), true)
  assert.equal(isLimitExpired(keepLimit(noReset, hourAgo), 'sevenDayFable', new Date(hourAgo.getTime() + 6 * 86_400_000)), false)
})

test('never warns for a kept reading that ran out', () => {
  /** A full weekly reading kept after its source failed, whose reset has passed. */
  const kept = keepLimit({ percentUsed: 100, resetsAt: new Date(now.getTime() - 1) }, new Date(now.getTime() - 86_400_000))

  assert.equal(getToolLevel({ fiveHour: null, sevenDay: kept, sevenDayFable: null }, thresholds, now), null)
})
