/**
 * Status bar item content.
 * @file Build what a tool's status bar item shows: its text, tooltip, warning level, and screen reader label.
 */

import { fetchUsageCommandIds } from '../commands.js'
import { resolveActivity, waitingLabel } from '../usage/activity.js'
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
 * A tool's logo icons: one while idle, one the spinner draws over while working, and one with an arrow while waiting on the person.
 * @typedef {{ idle: string, working?: string, waiting?: string }} ToolIcons
 */

/**
 * The part that starts a tool's item: its logo when it has one, inside a spinner while a session works,
 * crossed by a still arrow while it waits on the person, or else its name.
 *
 * The working logo takes no width, so VS Code's `loading` icon after it draws over it, which VS Code
 * spins itself with `~spin`. VS Code spins only a few of its own icons, so the logo can't spin, and
 * animating the item's text instead redraws an open hover each time, which makes the hover flicker.
 * @param {{ label: string, icons?: ToolIcons }} tool - The tool's short name and logo icons.
 * @param {'working' | 'waiting' | 'idle' | null} state - What the session is doing.
 * @returns {string} The part's text.
 */
function toolMark(tool, state) {
  if (!tool.icons) return tool.label
  if (state === 'working' && tool.icons.working) return `$(${tool.icons.working})$(${spinnerIconId}~spin)`
  if (state === 'waiting' && tool.icons.waiting) return `$(${tool.icons.waiting})`
  return `$(${tool.icons.idle})`
}

/**
 * What a tool's status bar item shows.
 * @typedef {object} ItemView
 * @property {string} text - The item's text: the tool's logo, inside a spinner while a session works, or else its name, then context and each window.
 * @property {boolean} isCompact - Whether to show just the provider and reset with an error foreground.
 * @property {boolean} isWorking - Whether the session is working, so the spinner turns.
 * @property {boolean} isWaiting - Whether the session waits on the person, so the logo shows the arrow.
 * @property {string} tooltip - The tooltip's Markdown, to render with `supportHtml` on.
 * @property {'error' | 'warning' | null} level - The warning level of the lowest window.
 * @property {string} label - The screen reader label.
 */

/**
 * Build what a tool's item shows. The item takes the warning or error color of its lowest window,
 * and its tooltip has the full breakdown. A full 5-hour or weekly limit compacts the item to its logo
 * and reset time, with an error foreground.
 * @param {{ id?: string, label: string, name: string, icons?: ToolIcons, collapseOnLimit?: boolean }} tool - The tool's names, icons, and limit behavior.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {import('./tooltip/index.js').TooltipSettings} settings - The thresholds and how to show reset times.
 * @param {Date} now - The current time.
 * @param {boolean} [isRefreshing] - Whether this provider is currently fetching usage.
 * @returns {ItemView} The item's content.
 */
function buildItemView(tool, usage, settings, now, isRefreshing = false) {
  /** What the session is doing, the full tooltip, and the limit that blocks usage, if any. */
  const activity = resolveActivity(usage.session, now)
  const refreshCommand = usage.canFetch === false ? null : fetchUsageCommandIds[tool.id] ?? null
  const tooltip = buildTooltip(tool.name, usage, settings, now, refreshCommand, isRefreshing, activity)
  const target = tool.collapseOnLimit === false ? null : collapseTarget(usage.limits, now)

  /** Whether the session waits on the person, and how a screen reader reads the wait. */
  const isWaiting = activity.state === 'waiting'
  const waiting = isWaiting ? waitingLabel(activity.reason).toLowerCase() : null

  if (target) {
    /** The short reset label and the more descriptive screen reader text. */
    const reset = target.resetsAt ? `Resets ${formatCompactReset(target.resetsAt, now, settings.timeFormat)}` : 'Reset time unknown'
    const when = target.resetsAt ? `resets ${formatReset(target.resetsAt, now, { timeFormat: settings.timeFormat })}` : 'reset time unknown'

    return {
      text: [toolMark(tool, isWaiting ? 'waiting' : null), reset].join(gap),
      isCompact: true,
      isWorking: false,
      isWaiting,
      tooltip,
      level: 'error',
      label: `${tool.name} ${[waiting, `${windowNames[target.window]} reached`, when].filter(Boolean).join(', ')}`,
    }
  }

  /** The item's segments. */
  const segments = buildSegments(usage, now, settings)

  /** How a screen reader reads the context when it shows no percent: an idle chat has reported, unlike a missing one. */
  const noContext = isContextStale(usage.session, now, settings.contextIdleHours) ? 'no recent chat' : 'no context yet'

  /** How a screen reader reads each segment. */
  const parts = [
    ...(waiting ? [waiting] : activity.state ? [activity.state] : []),
    segments.context.value === null ? noContext : `context ${segments.context.value} used`,
    ...segments.windows.map(window => `${windowNames[window.key]} ${window.value === null ? 'not reported yet' : `${window.value} used`}`),
  ]

  return {
    text: [toolMark(tool, activity.state), segments.context.text, ...segments.windows.map(window => window.text)].join(gap),
    isCompact: false,
    isWorking: activity.state === 'working',
    isWaiting,
    tooltip,
    level: getToolLevel(usage.limits, settings, now),
    label: `${tool.name} ${parts.join(', ')}`,
  }
}

export { buildItemView }
