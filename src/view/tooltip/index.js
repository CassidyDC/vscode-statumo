/**
 * Tooltip builder.
 * @file Assemble a tool's hover tooltip from its title, context, rate-limit, and footer sections.
 */

import { resolveActivity } from '../../usage/activity.js'
import { collapseTarget } from '../../usage/collapse.js'
import { hasFiveHourWindow } from '../../usage/model.js'
import { sourceNotes } from '../notes.js'
import { geminiIconIds } from '../rings.js'
import { commandIconLink, tooltipTitle } from './html.js'
import { contextSection, footerSection, limitSection, resetSection } from './sections.js'

/**
 * The settings a tooltip reads.
 * @typedef {object} TooltipSettings
 * @property {number} warningThreshold - Percent left at or below which a window warns.
 * @property {number} errorThreshold - Percent left at or below which a window shows an error.
 * @property {'12h' | '24h'} [timeFormat] - Which clock to show reset times on, 12-hour by default.
 * @property {boolean} [showTimeUntilReset] - Whether to show a countdown beside each limit's percentage, on by default.
 * @property {number} [contextIdleHours] - How long a session may go unchanged before its context isn't shown, in hours, or 0 to always show it.
 */

/**
 * Build a tool's hover tooltip as Markdown with HTML: a title with an optional refresh icon, then context and each window
 * in sections divided by rules, each with a progress bar, and the session and reading details at the bottom,
 * followed by a note for each reading a failed source left older, and for a Claude Code too old for the Usage mod.
 * The Fable window only has a section once it's reported, the 5-hour window has none when the plan
 * has no such window, and the usage resets only have one once they're read.
 *
 * Render it with `supportHtml` on.
 * @param {string} name - The tool's full name.
 * @param {import('../../usage/model.js').ToolUsage} usage - The tool's readings.
 * @param {TooltipSettings} settings - The thresholds and how to show reset times.
 * @param {Date} now - The current time.
 * @param {string | null} [refreshCommand] - The command the refresh icon on the title runs, or null for no icon.
 * @param {boolean} [isRefreshing] - Whether the refresh command's provider is currently fetching usage.
 * @param {import('../../usage/activity.js').Activity} [activity] - What the session is doing, as the item shows it.
 * @param {readonly import('../../usage/sources.js').SourceState[]} [sources] - What the tool last tried with each input, which the notes come from.
 * @returns {string} The tooltip's Markdown.
 */
function buildTooltip(name, usage, settings, now, refreshCommand = null, isRefreshing = false, activity = resolveActivity(usage.session, now), sources = []) {
  /** The refresh control's content, shown in the same cell while fetching. */
  const refresh = refreshCommand && (isRefreshing
    ? '<span class="codicon codicon-loading codicon-modifier-spin" title="Refreshing usage"></span>'
    : commandIconLink(refreshCommand, 'refresh', `Fetch ${name} usage now`))

  /** The provider icon shown beside its usage title. */
  const icon = { 'Claude Code': 'statumo-claude', Codex: 'statumo-codex', Gemini: geminiIconIds.idle }[name] ?? null

  /** The provider name used in the usage title. */
  const titleName = name === 'Claude Code' ? 'Claude' : name

  return [
    tooltipTitle(`${titleName} Usage`, refresh, icon),
    contextSection(usage.session, now, settings),
    hasFiveHourWindow(usage.limits) && limitSection('fiveHour', usage.limits.fiveHour, settings, now),
    limitSection('sevenDay', usage.limits.sevenDay, settings, now),
    usage.limits.sevenDayFable && limitSection('sevenDayFable', usage.limits.sevenDayFable, settings, now, Boolean(collapseTarget(usage.limits, now))),
    usage.resets && resetSection(usage.resets, now),
    footerSection(usage, now, activity, sourceNotes(usage, sources, settings, now)),
  ].filter(Boolean).join('\n\n---\n\n')
}

export { buildTooltip }
