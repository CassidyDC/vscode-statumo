/**
 * Tooltip builder.
 * @file Assemble a tool's hover tooltip from its title, context, rate-limit, and footer sections.
 */

import { commandLink, tooltipTitle } from './html.js'
import { contextSection, footerSection, limitSection, resetSection } from './sections.js'

/**
 * The settings a tooltip reads.
 * @typedef {object} TooltipSettings
 * @property {number} warningThreshold - Percent left at or below which a window warns.
 * @property {number} errorThreshold - Percent left at or below which a window shows an error.
 * @property {'12h' | '24h'} [timeFormat] - Which clock to show reset times on, 12-hour by default.
 * @property {boolean} [showTimeUntilReset] - Whether to add how long until each reset, off by default.
 * @property {number} [contextIdleHours] - How long a session may go unchanged before its context isn't shown, in hours, or 0 to always show it.
 */

/**
 * A tool's id, and until when its item is collapsed to its logo, for the 5-hour section's link.
 * @typedef {object} CollapseState
 * @property {string} toolId - The tool's id, which the link passes to its command.
 * @property {Date | null} collapsedUntil - When the item expands again, or null while it isn't collapsed.
 */

/**
 * Build a tool's hover tooltip as Markdown with HTML: a title with an optional **Refresh** link, then context and each window
 * in sections divided by rules, each with a progress bar, and the session and reading details at the bottom.
 * The Fable window only has a section once it's reported, and the usage resets only once they're read.
 *
 * Render it with `supportHtml` on.
 * @param {string} name - The tool's full name.
 * @param {import('../../usage/model.js').ToolUsage} usage - The tool's readings.
 * @param {TooltipSettings} settings - The thresholds and how to show reset times.
 * @param {Date} now - The current time.
 * @param {string | null} [refreshCommand] - The command the **Refresh** link on the title runs, or null for no link.
 * @param {CollapseState | null} [collapse] - The tool's id and whether its item is collapsed, or null for no link to collapse it.
 * @returns {string} The tooltip's Markdown.
 */
function buildTooltip(name, usage, settings, now, refreshCommand = null, collapse = null) {
  /** The **Refresh** link on the title. */
  const refresh = refreshCommand ? commandLink(refreshCommand, 'Refresh', `Fetch ${name} usage now`) : null

  return [
    tooltipTitle(`${name} - Statumo`, refresh),
    contextSection(usage.session, now, settings),
    limitSection('fiveHour', usage.limits.fiveHour, settings, now, collapse),
    limitSection('sevenDay', usage.limits.sevenDay, settings, now),
    usage.limits.sevenDayFable && limitSection('sevenDayFable', usage.limits.sevenDayFable, settings, now),
    usage.resets && resetSection(usage.resets, now),
    footerSection(usage, now),
  ].filter(Boolean).join('\n\n---\n\n')
}

export { buildTooltip }
