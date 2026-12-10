/**
 * Collapsed items.
 * @file Decide whether a tool's item can collapse to its logo and reset time while a limit is full.
 */

import { isLimitStale, shownLimit } from './levels.js'

/**
 * A limit whose being full can collapse an item: the 5-hour or weekly limit. The weekly Fable limit
 * blocks only one model, so the tool is still usable and it doesn't count.
 * @typedef {'fiveHour' | 'sevenDay'} CollapseWindow
 */

/**
 * The limits whose being full can collapse an item.
 * @type {readonly CollapseWindow[]}
 */
const collapseWindows = Object.freeze(['fiveHour', 'sevenDay'])

/**
 * Whether a reading is fully used and current.
 * @param {import('./model.js').LimitReading | null} reading - The limit's reading.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the item can collapse.
 */
function canCollapse(reading, now) {
  return Boolean(reading && reading.percentUsed >= 100 && !isLimitStale(reading, now))
}

/**
 * Pick the limit an item would collapse until: of the full 5-hour and weekly limits, the one that
 * resets later, since the tool is blocked until both have reset.
 * @param {import('./model.js').Limits} limits - The tool's latest readings.
 * @param {Date} now - The current time.
 * @returns {{ window: CollapseWindow, resetsAt: Date | null } | null} The limit and when it resets, or null when neither is full.
 */
function collapseTarget(limits, now) {
  /** The target so far. */
  let target = null

  for (const window of collapseWindows) {
    /** The limit's reading. */
    const reading = shownLimit(limits[window], window, now)

    if (!canCollapse(reading, now)) continue

    // A full limit with no reported reset leaves the time when usage resumes unknown.
    if (!reading.resetsAt) return { window, resetsAt: null }

    if (!target || reading.resetsAt >= target.resetsAt) target = { window, resetsAt: reading.resetsAt }
  }

  return target
}

export { collapseTarget }
