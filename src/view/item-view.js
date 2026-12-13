/**
 * Status bar item content.
 * @file Build what a tool's status bar item shows: its text, tooltip, warning level, and screen reader label.
 */

import { fetchUsageCommandIds } from '../commands.js'
import { resolveActivity, waitingLabel } from '../usage/activity.js'
import { collapseTarget } from '../usage/collapse.js'
import { getToolLevel, isContextStale, isLimitExpired } from '../usage/levels.js'
import { formatCompactReset, formatReset } from './format.js'
import { sourceNotes } from './notes.js'
import { compactFableRingIcon, compactRingIcon, compactWeeklyFableRingIcon, compactWeeklyRingIcon, spinnerIconId, waitingIconId } from './rings.js'
import { buildSegments, windowNames } from './segments.js'
import { buildTooltip } from './tooltip/index.js'

/**
 * Separates the parts of an item: one en space, a little wider than a plain space.
 * @type {string}
 */
const gap = ' '

/** VS Code's animated icon for a working chat. */
const workingIcon = `$(${spinnerIconId}~spin)`

/**
 * A tool's logo icons: one while idle, one the spinner draws over while working, and one with an arrow while waiting on the person.
 * @typedef {{ idle: string, working?: string, waiting?: string }} ToolIcons
 */

/**
 * The logo that starts a tool's item, inside a spinner while a session works or crossed by a still
 * arrow while it waits on the person.
 *
 * The working logo takes no width, so VS Code's `loading` icon after it draws over it, which VS Code
 * spins itself with `~spin`. VS Code spins only a few of its own icons, so the logo can't spin, and
 * animating the item's text instead redraws an open hover each time, which makes the hover flicker.
 * @param {ToolIcons} icons - The tool's logo icons.
 * @param {'working' | 'waiting' | 'idle' | null} state - What the session is doing.
 * @returns {string} The part's text.
 */
function toolIcon(icons, state) {
  if (state === 'working' && icons.working) return `$(${icons.working})${workingIcon}`
  if (state === 'waiting' && icons.waiting) return `$(${icons.waiting})`
  return `$(${icons.idle})`
}

/**
 * The standalone chat activity icon that follows a text-only provider label.
 * @param {import('../usage/activity.js').Activity['state']} state - What the session is doing.
 * @returns {string} The status icon, or an empty string when no activity is shown.
 */
function chatStatusIcon(state) {
  if (state === 'working') return workingIcon
  if (state === 'waiting') return `$(${waitingIconId})`
  return ''
}

/**
 * The standard layout's combined ring icons. A plan with a 5-hour limit shows the three-ring icon, followed by a
 * separate star-marked Fable ring when Fable usage is reported. A plan without one moves the weekly
 * ring to the middle and the Fable ring outside, with no separate Fable ring, or leaves the middle
 * empty when Fable usage isn't reported.
 * @param {import('./segments.js').ContextSegment} context - The context segment.
 * @param {import('./segments.js').WindowSegment[]} windows - The window segments.
 * @returns {string[]} The icons, in display order.
 */
function combinedRingIcons(context, windows) {
  /** Each window's segment, when the item shows it. */
  const [fiveHour, sevenDay, fable] = ['fiveHour', 'sevenDay', 'sevenDayFable'].map(key => windows.find(window => window.key === key))

  if (!fiveHour) return [fable ? compactWeeklyFableRingIcon(context.percent, sevenDay.percent, fable.percent) : compactWeeklyRingIcon(context.percent, sevenDay.percent)]

  return [compactRingIcon(context.percent, fiveHour.percent, sevenDay.percent), fable && compactFableRingIcon(fable.percent)].filter(Boolean)
}

/**
 * How a screen reader reads one window: its percent used, marked when it was inferred instead of
 * reported, unknown with when it was last read once a kept reading ran out, or not reported yet.
 * @param {import('./segments.js').WindowSegment} window - The window's segment.
 * @param {Date} now - The current time.
 * @param {'12h' | '24h'} [timeFormat] - Which clock to read the time on.
 * @returns {string} The window's part of the label.
 */
function windowLabel(window, now, timeFormat) {
  /** The window's name. */
  const name = windowNames[window.key]

  if (window.percent !== null) return `${name} ${window.percent}% used${window.limit?.isInferred && !window.isStale ? ' (inferred)' : ''}`

  if (!isLimitExpired(window.limit, window.key, now)) return `${name} not reported yet`

  return `${name} unknown${window.limit.observedAt ? `, last read ${formatCompactReset(window.limit.observedAt, now, timeFormat)}` : ''}`
}

/**
 * What a tool's status bar item shows.
 * @typedef {object} ItemView
 * @property {string} text - The provider label followed by its usage or reset time.
 * @property {boolean} isCollapsed - Whether to show just the provider and reset with an error foreground.
 * @property {boolean} isWorking - Whether a visible spinner marks a working session.
 * @property {boolean} isWaiting - Whether the session waits on the person.
 * @property {string} tooltip - The tooltip's Markdown, to render with `supportHtml` on.
 * @property {'error' | 'warning' | null} level - The item's rate-limit warning level.
 * @property {string} label - The screen reader label.
 */

/**
 * Build what a tool's item shows. Shared windows can warn or show an error, and the Fable window
 * can warn. A full shared limit collapses the item to its provider label and reset time, with an
 * error foreground. The tooltip has the full breakdown.
 * @param {{ id?: string, label: string, name: string, icons?: ToolIcons, collapseOnLimit?: boolean }} tool - The tool's names, icons, and limit behavior.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {import('./tooltip/index.js').TooltipSettings & { tools?: Record<string, import('../settings.js').ToolSettings> }} settings - The thresholds, reset times, and status bar display preferences.
 * @param {Date} now - The current time.
 * @param {boolean} [isRefreshing] - Whether this provider is currently fetching usage.
 * @param {readonly import('../usage/sources.js').SourceState[]} [sources] - What the tool last tried with each input, from which the hover and the label say when a reading is older because its source failed.
 * @returns {ItemView} The item's content.
 */
function buildItemView(tool, usage, settings, now, isRefreshing = false, sources = []) {
  /** What the session is doing, the full tooltip, and the limit that blocks usage, if any. */
  const activity = resolveActivity(usage.session, now)
  const refreshCommand = usage.canFetch === false ? null : fetchUsageCommandIds[tool.id] ?? null
  const tooltip = buildTooltip(tool.name, usage, settings, now, refreshCommand, isRefreshing, activity, sources)
  const target = tool.collapseOnLimit === false ? null : collapseTarget(usage.limits, now)

  /** The notes on the tool's sources, which the label reads after the usage. */
  const notes = sourceNotes(usage, sources, settings, now).map(note => ` ${note.text}`).join('')

  /** Whether the session waits on the person, and how a screen reader reads the wait. */
  const isWaiting = activity.state === 'waiting'
  const waiting = isWaiting ? waitingLabel(activity.reason).toLowerCase() : null

  /** The provider's display preferences and whether the selected label includes a spinner. */
  const { statusBarLayout, statusBarLabel } = settings.tools?.[tool.id] ?? {}
  const textOnly = statusBarLabel === 'text'
  const icons = tool.icons
  const iconState = target && !isWaiting ? null : activity.state
  const isWorking = textOnly ? activity.state === 'working' : iconState === 'working' && Boolean(icons?.working)

  /** The parts of the provider label in display order. */
  const provider = (textOnly
    ? [tool.label, chatStatusIcon(activity.state)]
    : [icons && toolIcon(icons, iconState), (!icons || statusBarLabel === 'iconAndText') && tool.label]).filter(Boolean)

  if (target) {
    /** The short reset label and the more descriptive screen reader text. */
    const reset = target.resetsAt ? `Resets ${formatCompactReset(target.resetsAt, now, settings.timeFormat)}` : 'Reset time unknown'
    const when = target.resetsAt ? `resets ${formatReset(target.resetsAt, now, { timeFormat: settings.timeFormat })}` : 'reset time unknown'

    /** How a screen reader reads the full limit, marked when it was inferred instead of reported. */
    const reached = `${windowNames[target.window]} reached${usage.limits[target.window]?.isInferred ? ' (inferred)' : ''}`

    return {
      text: [...provider, reset].join(gap),
      isCollapsed: true,
      isWorking,
      isWaiting,
      tooltip,
      level: 'error',
      label: `${tool.name} ${[waiting, isWorking && 'working', reached, when].filter(Boolean).join(', ')}${notes && `.${notes}`}`,
    }
  }

  /** The item's segments and their display in the selected layout. */
  const { context, windows } = buildSegments(usage, now, settings)
  const usageText = statusBarLayout === 'standard' ? combinedRingIcons(context, windows) : [context.text, ...windows.map(window => window.text)]

  /** How a screen reader reads the context when it shows no percent: an idle chat has reported, unlike a missing one. */
  const noContext = isContextStale(usage.session, now, settings.contextIdleHours) ? 'no recent chat' : 'no context yet'

  /** How a screen reader reads each segment. */
  const parts = [
    ...(waiting ? [waiting] : activity.state ? [activity.state] : []),
    context.percent === null ? noContext : `context ${context.percent}% used`,
    ...windows.map(window => windowLabel(window, now, settings.timeFormat)),
  ]

  return {
    text: [...provider, ...usageText].join(gap),
    isCollapsed: false,
    isWorking,
    isWaiting,
    tooltip,
    level: getToolLevel(usage.limits, settings, now),
    label: `${tool.name} ${parts.join(', ')}${notes && `.${notes}`}`,
  }
}

export { buildItemView }
