/**
 * Collapsed items.
 * @file Decide whether a tool's item can collapse to its logo until a full limit resets, and whether it stays collapsed.
 */

import { isLimitStale, percentUsed } from './levels.js'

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
 * Whether a reading is fully used and current, with a reset time, so its item can collapse until then.
 * @param {import('./model.js').LimitReading | null} reading - The limit's reading.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the item can collapse.
 */
function canCollapse(reading, now) {
  return Boolean(reading?.resetsAt && !isLimitStale(reading, now) && percentUsed(reading) >= 100)
}

/**
 * Pick the limit an item would collapse until: of the full 5-hour and weekly limits, the one that
 * resets later, since the tool is blocked until both have reset.
 * @param {import('./model.js').Limits} limits - The tool's latest readings.
 * @param {Date} now - The current time.
 * @returns {{ window: CollapseWindow, resetsAt: Date } | null} The limit and when it resets, or null when neither is full.
 */
function collapseTarget(limits, now) {
  /** The target so far. */
  let target = null

  for (const window of collapseWindows) {
    /** The limit's reading. */
    const reading = limits[window] ?? null

    if (canCollapse(reading, now) && (!target || reading.resetsAt.getTime() >= target.resetsAt.getTime())) target = { window, resetsAt: reading.resetsAt }
  }

  return target
}

/**
 * Whether a collapsed item stays collapsed: until the reset time stored when it collapsed, and only
 * while no current reading of the stored limit says otherwise. A reading below 100%, such as after a
 * usage reset, or one whose reset has passed, expands it. A reading's reset time doesn't need to match
 * the stored one, since each source reports a slightly different time. An entry stored before items
 * could collapse until the weekly reset names no limit, and waits on the 5-hour limit.
 * @param {{ resetsAt: number, window?: CollapseWindow } | null | undefined} entry - When the item was collapsed until, in epoch milliseconds, and which limit it waits on, or nothing when it isn't collapsed.
 * @param {Partial<import('./model.js').Limits>} limits - The tool's latest readings.
 * @param {Date} now - The current time.
 * @returns {boolean} True while the item stays collapsed.
 */
function isStillCollapsed(entry, limits, now) {
  if (!entry || !(now.getTime() < entry.resetsAt)) return false

  /** The latest reading of the limit the item waits on. */
  const reading = limits[entry.window ?? 'fiveHour'] ?? null

  if (!reading) return true

  return !isLimitStale(reading, now) && percentUsed(reading) >= 100
}

export { canCollapse, collapseTarget, collapseWindows, isStillCollapsed }
