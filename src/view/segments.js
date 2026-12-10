/**
 * Status bar segments.
 * @file Build the context and rate-limit parts of a tool's status bar item, each led by a progress ring.
 */

import { isContextStale, isLimitStale, percentUsed, shownLimit } from '../usage/levels.js'
import { hasFiveHourWindow } from '../usage/model.js'
import { ringIcon } from './rings.js'

/**
 * Which rate-limit window a segment or section shows.
 * @typedef {'fiveHour' | 'sevenDay' | 'sevenDayFable'} WindowKey
 */

/**
 * The full names of the rate-limit windows.
 * @type {Record<WindowKey, string>}
 */
const windowNames = { fiveHour: '5-hour limit', sevenDay: 'weekly limit', sevenDayFable: 'weekly Fable limit' }

/**
 * The ring each rate-limit window's icons draw.
 * @type {Record<WindowKey, import('./rings.js').RingKind>}
 */
const windowRings = { fiveHour: '5h', sevenDay: '7d', sevenDayFable: 'fb' }

/**
 * One rate-limit window's part of the status bar.
 * @typedef {object} WindowSegment
 * @property {WindowKey} key - Which window.
 * @property {string} text - The window's ring icon and percent used, such as `$(statumo-5h-15) 16%`, `0%` once it has reset with no newer reading, or the empty ring alone when unreported.
 * @property {number | null} percent - The rounded percent used, or null when unreported.
 * @property {boolean} isStale - Whether the reading predates the window's reset.
 * @property {import('../usage/model.js').LimitReading | null} limit - The window's reading.
 */

/**
 * The context part of the status bar.
 * @typedef {object} ContextSegment
 * @property {string} text - The context ring icon and percent used, such as `$(statumo-cx-10) 12%`, or the empty ring alone when unknown.
 * @property {number | null} percent - The rounded percent used, or null when unknown.
 */

/**
 * Draw a standard segment's ring and append its exact displayed percentage when known.
 * @param {import('./rings.js').RingKind} ring - The segment's ring.
 * @param {number | null} percent - The rounded percent used, or null when unknown.
 * @returns {string} The segment's text.
 */
function segmentText(ring, percent) {
  return ringIcon(ring, percent) + (percent === null ? '' : ` ${percent}%`)
}

/**
 * Build one window's segment. A window whose reset has passed with no newer reading has reset, so it
 * shows 0%, unless the reading was kept after its source failed, which then shows the empty ring alone,
 * as an unknown window, and keeps its reading for the label.
 * @param {WindowKey} key - Which window.
 * @param {import('./rings.js').RingKind} ring - The window's ring.
 * @param {import('../usage/model.js').LimitReading | null} limit - The window's reading.
 * @param {Date} now - The current time.
 * @returns {WindowSegment} The segment.
 */
function buildWindowSegment(key, ring, limit, now) {
  if (!shownLimit(limit, key, now)) return { key, text: segmentText(ring, null), percent: null, isStale: false, limit }

  /** Whether the reading predates the window's reset, and the rounded percent used. */
  const isStale = isLimitStale(limit, now)
  const percent = isStale ? 0 : percentUsed(limit)
  return { key, text: segmentText(ring, percent), percent, isStale, limit }
}

/**
 * Build a tool's status bar segments: the percent of context used, then of each window used,
 * each percent led by a ring that fills to match it. The Fable window only appears once it's reported,
 * and the 5-hour window is left out when the plan has none. A session idle for longer than the
 * cut-off shows just an empty context ring.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's readings.
 * @param {Date} now - The current time.
 * @param {{ contextIdleHours?: number }} [settings] - The context idle cut-off, in hours.
 * @returns {{ context: ContextSegment, windows: WindowSegment[] }} The context and the windows.
 */
function buildSegments(usage, now, settings = {}) {
  /** The session's context percent, unless it's too old to show, and its rounded value. */
  const percent = isContextStale(usage.session, now, settings.contextIdleHours) ? null : usage.session?.context?.percent ?? null
  const used = percent === null ? null : Math.round(percent)

  return {
    context: { text: segmentText('cx', used), percent: used },
    windows: [
      ...(hasFiveHourWindow(usage.limits) ? [buildWindowSegment('fiveHour', windowRings.fiveHour, usage.limits.fiveHour, now)] : []),
      buildWindowSegment('sevenDay', windowRings.sevenDay, usage.limits.sevenDay, now),
      ...(usage.limits.sevenDayFable ? [buildWindowSegment('sevenDayFable', windowRings.sevenDayFable, usage.limits.sevenDayFable, now)] : []),
    ],
  }
}

export { buildSegments, windowNames, windowRings }
