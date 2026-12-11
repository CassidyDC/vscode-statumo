/**
 * Tooltip sections.
 * @file Build the tooltip's context, rate-limit, usage reset, and footer sections from a tool's readings.
 */

import { commandIds } from '../../commands.js'
import { tildify, truncatePath } from '../../files/paths.js'
import { waitingLabel } from '../../usage/activity.js'
import { getWindowLevel, isContextStale, isLimitExpired, isLimitStale, percentUsed } from '../../usage/levels.js'
import { limitsObservedAt } from '../../usage/model.js'
import { formatAge, formatCompactReset, formatDay, formatReset, formatResetCountdown, formatTokens } from '../format.js'
import { symbolIconId } from '../rings.js'
import { windowNames, windowRings } from '../segments.js'
import { amount, commandLink, countAmount, countSection, dim, escapeHtml, footerEndGap, footerRow, gapRow, progressBar, sectionLabel, statusSection, tooltipSection } from './html.js'

/**
 * Say how a limit worked out instead of reported was worked out, from where it came from.
 * @param {import('../../usage/model.js').LimitReading} limit - The inferred reading.
 * @returns {string} The sentence, unescaped.
 */
function inferredNote(limit) {
  if (limit.source === 'transcript') return 'Inferred: Claude Code stopped a turn at this limit.'
  if (limit.source === 'log' || limit.source === 'appServer') return 'Inferred: Codex reported a usage-limit error.'
  return 'Inferred, not reported.'
}

/**
 * Build a dimmed, italic line below a section, such as the note on an inferred limit.
 * @param {string} text - The line's text, unescaped.
 * @returns {string} The line's HTML.
 */
function sectionNote(text) {
  return `<p><em>${dim(escapeHtml(text))}</em></p>`
}

/**
 * Build a note on the tool's sources, with a link to the diagnostics report when the note asks for one.
 * @param {import('../notes.js').SourceNote} note - The note.
 * @returns {string} The note's HTML.
 */
function sourceNote(note) {
  if (!note.linksReport) return sectionNote(note.text)

  return `<p><em>${dim(escapeHtml(note.text))}</em> ${commandLink(commandIds.showDiagnostics, 'Show diagnostics', 'Open the integration diagnostics report, which you can attach to an issue')}</p>`
}

/**
 * Build the tooltip section for the session's context. A session idle for longer than the cut-off
 * shows no context, with how long ago it was last used.
 * @param {import('../../usage/model.js').SessionReading | null} session - The workspace's session.
 * @param {Date} [now] - The current time.
 * @param {{ contextIdleHours?: number }} [settings] - The context idle cut-off, in hours.
 * @returns {string} The section's HTML.
 */
function contextSection(session, now = new Date(), settings = {}) {
  /** The section's label, led by the context symbol. */
  const label = sectionLabel(symbolIconId('cx'), 'Context')

  if (!session) return statusSection(label, null, 'No session in this workspace yet', null)
  if (isContextStale(session, now, settings.contextIdleHours)) return statusSection(label, `Last chat ${formatAge(session.updatedAt, now).toLowerCase()}`, 'No recent chat in this workspace', null)
  if (!session.context) return statusSection(label, null, 'Not reported yet', null)

  /** The context reading's values, and the token counts across from the label, marked when the count is an estimate. */
  const { tokens = null, window = null, percent = null, isTokenCountEstimated = false } = session.context
  const note = `${isTokenCountEstimated ? 'About ' : ''}${formatTokens(tokens)} / ${formatTokens(window)} tokens`
  if (percent === null) return statusSection(label, note, 'Unknown', null)
  return tooltipSection(label, note, amount(Math.round(percent), 'used'), progressBar(percent))
}

/**
 * Build the tooltip section for one rate-limit window. A window whose reset has passed with no newer
 * reading has reset, so it shows 0% used and when it reset. A reading kept after its source failed
 * shows as unknown once it runs out instead, with when it was last read, since its reader couldn't
 * see new usage. A window with no reading shows as not reported yet, and an inferred reading says so.
 * @param {import('../segments.js').WindowKey} key - Which window.
 * @param {import('../../usage/model.js').LimitReading | null} limit - The window's reading.
 * @param {import('./index.js').TooltipSettings} settings - The thresholds and how to show reset times.
 * @param {Date} now - The current time.
 * @param {boolean} [sharedLimitReached] - Whether a shared limit also blocks other models.
 * @returns {string} The section's HTML.
 */
function limitSection(key, limit, settings, now, sharedLimitReached = false) {
  /** The window's name, capitalized and led by its symbol. */
  const label = sectionLabel(symbolIconId(windowRings[key]), windowNames[key].replace(/^./, letter => letter.toUpperCase()))

  if (!limit) return statusSection(label, null, 'Not reported yet', null)

  if (isLimitExpired(limit, key, now)) return statusSection(label, limit.observedAt ? `Last read ${formatCompactReset(limit.observedAt, now, settings.timeFormat)}` : null, 'Unknown', null)

  if (isLimitStale(limit, now)) {
    /** When the window reset. */
    const reset = `Last reset ${formatReset(limit.resetsAt, now, { timeFormat: settings.timeFormat })}`
    return tooltipSection(label, reset, amount(0, 'used'), progressBar(0))
  }

  /** The rounded percent used, the reset time, and its optional countdown. The 5-hour window skips the day. */
  const used = percentUsed(limit)
  const note = limit.resetsAt ? `Resets ${formatReset(limit.resetsAt, now, { timeFormat: settings.timeFormat, showDay: key !== 'fiveHour' })}` : null
  const countdown = limit.resetsAt && settings.showTimeUntilReset !== false ? formatResetCountdown(limit.resetsAt, now) : null

  /** The usage table and its progress bar. */
  const section = tooltipSection(label, note, amount(used, 'used'), progressBar(used, getWindowLevel(limit, settings, now)), countdown)

  /** The line below an inferred reading. */
  const inferred = limit.isInferred ? sectionNote(inferredNote(limit)) : ''

  if (key === 'sevenDayFable' && limit.percentUsed >= 100) {
    /** Model availability while Fable is at its limit. */
    const availability = sharedLimitReached ? 'A shared limit also blocks other Claude models.' : 'Other Claude models are still available.'
    return `${section}${inferred}\n${sectionNote(`Fable’s weekly limit reached. ${availability}`)}`
  }

  return `${section}${inferred}`
}

/**
 * Shorten a reset's title for the hover by dropping a trailing parenthesized part, so
 * `Full reset (Weekly + 5 hr)` shows as `Full reset`. A title that would be left empty stays whole.
 * @param {string} title - The reset's title from Codex.
 * @returns {string} The shortened title.
 */
function shortResetTitle(title) {
  return title.replace(/\s*\([^)]*\)$/, '') || title
}

/**
 * How old Codex's resets may be before the hover says when they were read, in milliseconds: two of
 * the live status's 5-minute reads.
 * @type {number}
 */
const resetsAgeNoteMs = 10 * 60_000

/**
 * Build the tooltip section for the account's usage resets: what the next one resets and when it
 * expires across from the label, then how many there are, with a link that uses one at the right edge across from the count.
 * Codex's resets also say when they were read, once that's more than 10 minutes ago.
 * @param {NonNullable<import('../../usage/model.js').ToolUsage['resets']>} resets - The account's resets.
 * @param {Date} now - The current time.
 * @returns {string} The section's HTML.
 */
function resetSection(resets, now) {
  /** The section's label. */
  const label = sectionLabel('gift', 'Usage Resets')

  if ('expiresAt' in resets) {
    /** The next expiry and the link to the account's reset settings. */
    const detail = resets.expiresAt ? `Next expires ${formatDay(resets.expiresAt, now, { showYear: true })}` : null
    const link = '<a href="https://claude.ai/settings/usage">Open Claude Usage</a>'
    return countSection(label, detail, countAmount(resets.availableCount, 'available'), link)
  }

  /** The reset that would be used next and the link that uses it. */
  const next = resets.credits?.[0] ?? null
  const link = resets.availableCount > 0 ? commandLink(commandIds.useCodexReset, 'Use reset') : null

  /** What the next reset resets and when it expires, and when the resets were read, once that's a while ago. */
  const detail = next ? `Next: ${shortResetTitle(next.title)}${next.expiresAt ? `, expires ${formatDay(next.expiresAt, now, { showYear: true })}` : ''}` : null
  const age = resets.readAt && now.getTime() - resets.readAt.getTime() > resetsAgeNoteMs ? `Read ${formatAge(resets.readAt, now)}` : null
  return countSection(label, [detail, age].filter(Boolean).join(' · ') || null, countAmount(resets.availableCount, 'available'), link)
}

/**
 * Describe the account's plan and how the tool signs in: the plan with `Subscription` after it,
 * `API` for an API key, which has no plan, or the plan alone when the sign-in isn't known.
 * @param {object} usage - The tool's readings.
 * @param {string | null} usage.plan - The account's plan.
 * @param {'subscription' | 'api' | null} [usage.access] - How the tool signs in.
 * @returns {string | null} The description, or null when neither is known.
 */
function planLabel({ plan, access = null }) {
  if (access === 'api') return 'API'
  if (access === 'subscription') return plan ? `${plan} Subscription` : 'Subscription'
  return plan
}

/**
 * Build the tooltip's footer: a table of the session's chat title, model, folder, plan,
 * when the limits were read, what a waiting chat waits for, and the chat's last activity, each labelled on the left. The limits'
 * read time is left out when it shows the same age as the chat's activity, since one turn usually
 * writes both. The Fable limit gets its own read time when it comes from an older reading than the
 * other limits. Each time is the one its reading was observed. Any notes on readings a failed source
 * left older follow the table, and one for a source that gave data Statumo can't read links to the
 * diagnostics report.
 * @param {import('../../usage/model.js').ToolUsage} usage - The tool's readings.
 * @param {Date} now - The current time.
 * @param {import('../../usage/activity.js').Activity} [activity] - What the session is doing.
 * @param {readonly import('../notes.js').SourceNote[]} [notes] - The notes on the tool's sources.
 * @returns {string} The footer's HTML, or an empty string when there are no details or notes.
 */
function footerSection(usage, now, activity = null, notes = []) {
  /** The workspace's session, the plan's description, and the footer's rows. */
  const { session } = usage
  const plan = planLabel(usage)
  const rows = []

  /** How long ago the session last changed, when the newer of the 5-hour and weekly readings was observed, and how long ago that was, or null when unknown. */
  const activityAge = session ? formatAge(session.updatedAt, now) : null
  const limitsAt = limitsObservedAt(usage.limits)
  const limitsAge = limitsAt ? formatAge(limitsAt, now) : null

  // Text inside an HTML block can't break it with a blank line, so whitespace runs become spaces.
  if (session?.title) rows.push(footerRow('Chat', session.title.replace(/\s+/g, ' ')))

  if (session?.model) rows.push(footerRow('Model', session.model))

  if (session?.cwd) rows.push(footerRow('Folder', truncatePath(tildify(session.cwd))))

  if (plan) rows.push(footerRow('Plan', plan))

  if (limitsAge && limitsAge !== activityAge) rows.push(footerRow('Limits Read', limitsAge))

  /** When the Fable limit was observed. */
  const fableAt = usage.limits.sevenDayFable?.observedAt

  if (fableAt && fableAt.getTime() !== limitsAt?.getTime()) rows.push(footerRow('Fable Read', formatAge(fableAt, now)))

  if (activity?.state === 'waiting') rows.push(footerRow('Chat Status', waitingLabel(activity.reason)))

  if (activityAge) rows.push(footerRow('Chat Activity', activityAge))

  /** The footer's table, when it has rows. */
  const table = rows.length ? `<table>${gapRow(3)}${rows.join('')}${gapRow(3, footerEndGap)}</table>` : ''

  return table + notes.map(sourceNote).join('')
}

export { contextSection, footerSection, limitSection, resetSection }
