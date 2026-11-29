/**
 * Collapsed items.
 * @file Decide whether a tool's item stays collapsed to its logo until its 5-hour limit resets.
 */

import { isLimitStale, percentUsed } from './levels.js'

/**
 * Whether a 5-hour reading is fully used and current, with a reset time, so its item can collapse until then.
 * @param {import('./model.js').LimitReading | null} fiveHour - The 5-hour reading.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the item can collapse.
 */
function canCollapse(fiveHour, now) {
  return Boolean(fiveHour?.resetsAt && !isLimitStale(fiveHour, now) && percentUsed(fiveHour) >= 100)
}

/**
 * Whether a collapsed item stays collapsed: until the reset time stored when it collapsed, and only
 * while no current 5-hour reading says otherwise. A reading below 100%, such as after a usage reset,
 * or one whose reset has passed, expands it. A reading's reset time doesn't need to match the stored
 * one, since each source reports a slightly different time.
 * @param {{ resetsAt: number } | null | undefined} entry - When the item was collapsed until, in epoch milliseconds, or nothing when it isn't collapsed.
 * @param {import('./model.js').LimitReading | null} fiveHour - The latest 5-hour reading.
 * @param {Date} now - The current time.
 * @returns {boolean} True while the item stays collapsed.
 */
function isStillCollapsed(entry, fiveHour, now) {
  if (!entry || !(now.getTime() < entry.resetsAt)) return false
  if (!fiveHour) return true
  return !isLimitStale(fiveHour, now) && percentUsed(fiveHour) >= 100
}

export { canCollapse, isStillCollapsed }
