/**
 * Collapsed item tests.
 * @file Check which full limit determines the compact reset label.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collapseTarget } from '../../src/usage/collapse.js'

/**
 * A fixed current time.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The 5-hour reset an hour after the fixed time.
 * @type {Date}
 */
const resetsAt = new Date(2026, 10, 22, 11, 0)

/**
 * The weekly reset two days after the fixed time.
 * @type {Date}
 */
const weeklyResetsAt = new Date(2026, 10, 24, 10, 0)

test('collapses until the later reset of the full 5-hour and weekly limits, ignoring the Fable limit', () => {
  /** A full 5-hour reading, a full weekly reading, and a reading that isn't full. */
  const fullFiveHour = { percentUsed: 100, resetsAt }
  const fullWeekly = { percentUsed: 100, resetsAt: weeklyResetsAt }
  const partial = { percentUsed: 40, resetsAt: weeklyResetsAt }

  assert.deepEqual(collapseTarget({ fiveHour: fullFiveHour, sevenDay: partial }, now), { window: 'fiveHour', resetsAt })
  assert.deepEqual(collapseTarget({ fiveHour: { percentUsed: 40, resetsAt }, sevenDay: fullWeekly }, now), { window: 'sevenDay', resetsAt: weeklyResetsAt })
  assert.deepEqual(collapseTarget({ fiveHour: fullFiveHour, sevenDay: fullWeekly }, now), { window: 'sevenDay', resetsAt: weeklyResetsAt })
  assert.equal(collapseTarget({ fiveHour: null, sevenDay: partial, sevenDayFable: { percentUsed: 100, resetsAt: weeklyResetsAt } }, now), null)
  assert.equal(collapseTarget({ fiveHour: { percentUsed: 100, resetsAt: new Date(now.getTime() - 1000) }, sevenDay: null }, now), null)
  assert.equal(collapseTarget({ fiveHour: null, sevenDay: null }, now), null)
  assert.equal(collapseTarget({}, now), null)
  assert.equal(collapseTarget({ fiveHour: { percentUsed: 99.9, resetsAt } }, now), null)
  assert.deepEqual(collapseTarget({ fiveHour: { percentUsed: 100, resetsAt: null }, sevenDay: fullWeekly }, now), { window: 'fiveHour', resetsAt: null })
})
