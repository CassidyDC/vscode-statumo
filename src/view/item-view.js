/**
 * Status bar item content.
 * @file Build what a tool's status bar item shows: its text, tooltip, warning level, and screen reader label.
 */

import { fetchUsageCommandIds } from '../commands.js'
import { collapseTarget } from '../usage/collapse.js'
import { getToolLevel, isContextStale } from '../usage/levels.js'
import { formatCompactReset, formatReset } from './format.js'
import { spinnerIconId } from './rings.js'
import { buildSegments, windowNames } from './segments.js'
import { buildTooltip } from './tooltip/index.js'

/**
 * Separates the parts of an item: one en space, a little wider than a plain space.
 * @type {string}
 */
const gap = ' '

/**
 * How long a working session may go without a write before it counts as idle, in milliseconds, unless
 * the session says otherwise. Claude Code's Usage mod rewrites a working session's file every minute,
 * so a quieter one has stopped mid-turn.
 * @type {number}
 */
const defaultWorkingStaleMs = 3 * 60_000


/**
 * Tell whether the session is working or idle, counting a working session gone quiet as idle.
 * @param {import('../usage/model.js').SessionReading | null} session - The session.
 * @param {Date} now - The current time.
 * @returns {'working' | 'idle' | null} The session's activity, or null when the tool doesn't report it.
 */
function getActivity(session, now) {
  /** What the session last reported. */
  const activity = session?.activity ?? null

  if (activity === 'working' && now.getTime() - session.updatedAt.getTime() > (session.workingStaleMs ?? defaultWorkingStaleMs)) return 'idle'

  return activity
}

/**
 * The part that starts a tool's item: its logo when it has one, inside a spinner while a session works, or else its name.
 *
 * The working logo takes no width, so VS Code's `loading` icon after it draws over it, which VS Code
 * spins itself with `~spin`. VS Code spins only a few of its own icons, so the logo can't spin, and
 * animating the item's text instead redraws an open hover each time, which makes the hover flicker.
 * @param {{ label: string, icons?: { idle: string, working: string } }} tool - The tool's short name and logo icons.
 * @param {'working' | 'idle' | null} activity - Whether the session is working or idle.
 * @returns {string} The part's text.
 */
function toolMark(tool, activity) {
  if (!tool.icons) return tool.label
  return activity === 'working' ? `$(${tool.icons.working})$(${spinnerIconId}~spin)` : `$(${tool.icons.idle})`
}

/**
 * What a tool's status bar item shows.
 * @typedef {object} ItemView
 * @property {string} text - The item's text: the tool's logo, inside a spinner while a session works, or else its name, then context and each window.
 * @property {boolean} isCompact - Whether to show just the provider and reset with an error foreground.
 * @property {boolean} isWorking - Whether the session is working, so the spinner turns.
 * @property {string} tooltip - The tooltip's Markdown, to render with `supportHtml` on.
 * @property {'error' | 'warning' | null} level - The warning level of the lowest window.
 * @property {string} label - The screen reader label.
 */

/**
 * Build what a tool's item shows. The item takes the warning or error color of its lowest window,
 * and its tooltip has the full breakdown. A full 5-hour or weekly limit compacts the item to its logo
 * and reset time, with an error foreground.
 * @param {{ id?: string, label: string, name: string, icons?: { idle: string, working: string } }} tool - The tool's id, which picks its tooltip's refresh command, its short and full names, and its logo icons when it has them.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {import('./tooltip/index.js').TooltipSettings} settings - The thresholds and how to show reset times.
 * @param {Date} now - The current time.
 * @param {boolean} [isRefreshing] - Whether this provider is currently fetching usage.
 * @returns {ItemView} The item's content.
 */
function buildItemView(tool, usage, settings, now, isRefreshing = false) {
  /** The full tooltip and the limit that blocks usage, if any. */
  const tooltip = buildTooltip(tool.name, usage, settings, now, fetchUsageCommandIds[tool.id] ?? null, isRefreshing)
  const target = collapseTarget(usage.limits, now)

  if (target) {
    /** The short reset label and the more descriptive screen reader text. */
    const reset = target.resetsAt ? `Resets ${formatCompactReset(target.resetsAt, now, settings.timeFormat)}` : 'Reset time unknown'
    const when = target.resetsAt ? `resets ${formatReset(target.resetsAt, now, { timeFormat: settings.timeFormat })}` : 'reset time unknown'

    return {
      text: [toolMark(tool, null), reset].join(gap),
      isCompact: true,
      isWorking: false,
      tooltip,
      level: 'error',
      label: `${tool.name} ${windowNames[target.window]} reached, ${when}`,
    }
  }

  /** The item's segments. */
  const segments = buildSegments(usage, now, settings)

  /** Whether the session is working or idle. */
  const activity = getActivity(usage.session, now)

  /** How a screen reader reads the context when it shows no percent: an idle chat has reported, unlike a missing one. */
  const noContext = isContextStale(usage.session, now, settings.contextIdleHours) ? 'no recent chat' : 'no context yet'

  /** How a screen reader reads each segment. */
  const parts = [
    ...(activity ? [activity] : []),
    segments.context.value === null ? noContext : `context ${segments.context.value} used`,
    ...segments.windows.map(window => `${windowNames[window.key]} ${window.value === null ? 'not reported yet' : `${window.value} used`}`),
  ]

  return {
    text: [toolMark(tool, activity), segments.context.text, ...segments.windows.map(window => window.text)].join(gap),
    isCompact: false,
    isWorking: activity === 'working',
    tooltip,
    level: getToolLevel(usage.limits, settings, now),
    label: `${tool.name} ${parts.join(', ')}`,
  }
}

export { buildItemView }
