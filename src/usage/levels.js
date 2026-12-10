/**
 * Rate-limit levels.
 * @file Decide whether a limit reading is still current, how much of it is used or left, and whether it warns.
 */

import { isWaiting } from './activity.js'

/**
 * How long each rate-limit window lasts, in milliseconds.
 * @type {Record<import('../view/segments.js').WindowKey, number>}
 */
const windowLengthsMs = { fiveHour: 5 * 3_600_000, sevenDay: 7 * 86_400_000, sevenDayFable: 7 * 86_400_000 }

/**
 * Whether a window's reset time has passed with no newer reading.
 * @param {import('./model.js').LimitReading | null} limit - The window's reading.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the reading predates the window's reset.
 */
function isLimitStale(limit, now) {
  return Boolean(limit?.resetsAt && limit.resetsAt.getTime() <= now.getTime())
}

/**
 * Whether a kept reading has run out: its window has reset, or, when it carries no reset time, a
 * window's length has passed since it was observed. Only kept readings run out this way. A reading a
 * successful read returns shows 0% after its reset, since its reader would have seen new usage, and a
 * reading with no reset time, such as Claude's idle 5-hour window, keeps showing.
 * @param {import('./model.js').LimitReading | null} limit - The window's reading.
 * @param {import('../view/segments.js').WindowKey} key - Which window, for its length.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the reading was kept after its source failed and no longer applies.
 */
function isLimitExpired(limit, key, now) {
  if (!limit?.isKept) return false

  /** When the reading stops applying, or never when it carries neither a reset time nor an observed time. */
  const endsAt = limit.resetsAt?.getTime() ?? (limit.observedAt ? limit.observedAt.getTime() + windowLengthsMs[key] : -Infinity)
  return endsAt <= now.getTime()
}

/**
 * The reading a window shows: none once a kept reading has run out, so the view shows the window as
 * unknown, not as 0%, while the reading itself and its observed time stay in the usage for the
 * hover and the label to say when it was last read.
 * @param {import('./model.js').LimitReading | null | undefined} limit - The window's reading.
 * @param {import('../view/segments.js').WindowKey} key - Which window.
 * @param {Date} now - The current time.
 * @returns {import('./model.js').LimitReading | null} The reading to show, or null.
 */
function shownLimit(limit, key, now) {
  return !limit || isLimitExpired(limit, key, now) ? null : limit
}

/**
 * Percent of a window used, rounded and kept between 0 and 100.
 * @param {import('./model.js').LimitReading} limit - The window's reading.
 * @returns {number} The percent used.
 */
function percentUsed(limit) {
  return Math.max(0, Math.min(100, Math.round(limit.percentUsed)))
}

/**
 * Percent of a window left, rounded and kept between 0 and 100.
 * @param {import('./model.js').LimitReading} limit - The window's reading.
 * @returns {number} The percent left.
 */
function percentLeft(limit) {
  return Math.max(0, Math.min(100, Math.round(100 - limit.percentUsed)))
}

/**
 * Decide a window's warning level from its percent left.
 * @param {import('./model.js').LimitReading | null} limit - The window's reading.
 * @param {object} thresholds - Percent-left thresholds.
 * @param {number} thresholds.warningThreshold - At or below this, warn.
 * @param {number} thresholds.errorThreshold - At or below this, show an error.
 * @param {Date} now - The current time.
 * @returns {'error' | 'warning' | null} The level, or null when the window isn't low or isn't current.
 */
function getWindowLevel(limit, { warningThreshold, errorThreshold }, now) {
  if (!limit || isLimitStale(limit, now)) return null

  /** Percent of the window left. */
  const remaining = percentLeft(limit)
  if (remaining <= errorThreshold) return 'error'
  if (remaining <= warningThreshold) return 'warning'
  return null
}

/**
 * Decide a tool's warning level from its shared windows. A low or full Fable window can warn
 * because it affects one model.
 * @param {import('./model.js').Limits} limits - The tool's windows.
 * @param {object} thresholds - Percent-left thresholds.
 * @param {number} thresholds.warningThreshold - At or below this, warn.
 * @param {number} thresholds.errorThreshold - At or below this, show an error.
 * @param {Date} now - The current time.
 * @returns {'error' | 'warning' | null} The status bar level, or null when no window is low.
 */
function getToolLevel(limits, thresholds, now) {
  /** The levels of the windows shared by all models. */
  const sharedLevels = ['fiveHour', 'sevenDay'].map(key => getWindowLevel(shownLimit(limits[key], key, now), thresholds, now))
  if (sharedLevels.includes('error')) return 'error'
  if (sharedLevels.includes('warning') || getWindowLevel(shownLimit(limits.sevenDayFable, 'sevenDayFable', now), thresholds, now)) return 'warning'
  return null
}

/**
 * Whether a session's context is too old to show: the session hasn't changed in longer than the
 * idle cut-off, so the chat it belongs to has likely ended, even though nothing marks it closed. A
 * session waiting on the person is still open, so its context shows however long the wait lasts.
 * @param {import('./model.js').SessionReading | null} session - The session.
 * @param {Date} now - The current time.
 * @param {number | undefined} idleHours - The cut-off in hours, or 0 or less to always show the context.
 * @returns {boolean} True when the context should not be shown.
 */
function isContextStale(session, now, idleHours) {
  if (!session || !(idleHours > 0) || isWaiting(session, now)) return false
  if (session.isActivityLive && session.activity === 'working') return false
  return now.getTime() - session.updatedAt.getTime() > idleHours * 3_600_000
}

export { getToolLevel, getWindowLevel, isContextStale, isLimitExpired, isLimitStale, percentUsed, shownLimit, windowLengthsMs }
