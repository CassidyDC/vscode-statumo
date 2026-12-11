/**
 * Tooltip tests.
 * @file Check the tooltip's title and its logo, sections, footer rows, plan label, escaping, and progress bars.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseResetGrants, summarizeResetGrants } from '../../src/providers/claude/resets.js'
import { buildTooltip } from '../../src/view/tooltip/index.js'

/**
 * A fixed current time for every test.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The default warning and error thresholds.
 * @type {{ warningThreshold: number, errorThreshold: number }}
 */
const thresholds = { warningThreshold: 25, errorThreshold: 10 }

/**
 * Build a usage reading with a session and both windows.
 * @param {object} [overrides] - Fields to replace.
 * @param {Date | null} [overrides.limitsAt] - When the two windows' readings were observed.
 * @returns {import('../../src/usage/model.js').ToolUsage} The usage.
 */
function makeUsage({ limitsAt = new Date(2026, 10, 22, 9, 58), ...overrides } = {}) {
  return {
    session: {
      title: 'Refactor parser',
      cwd: '/work/project',
      context: { tokens: 48_300, window: 400_000, percent: 12 },
      updatedAt: new Date(2026, 10, 22, 9, 58),
    },
    limits: {
      fiveHour: { percentUsed: 16, resetsAt: new Date(2026, 10, 22, 14, 30), observedAt: limitsAt },
      sevenDay: { percentUsed: 39, resetsAt: new Date(2026, 10, 27, 9, 0), observedAt: limitsAt },
    },
    plan: null,
    access: null,
    ...overrides,
  }
}

/**
 * Read one labelled detail from a tooltip's footer table.
 * @param {string} tooltip - The tooltip, or its footer.
 * @param {string} label - The row's label.
 * @returns {string | undefined} The row's detail, or undefined when there is no such row.
 */
function footerDetail(tooltip, label) {
  return new RegExp(`>${label}</span></td><td width="12"></td><td><span[^>]*>([^<]*)<`).exec(tooltip)?.[1]
}

test('shows a window whose reset has passed at 0% with when it reset', () => {
  /** Usage whose 5-hour window reset an hour ago. */
  const usage = makeUsage({
    limits: {
      fiveHour: { percentUsed: 90, resetsAt: new Date(2026, 10, 22, 9, 0) },
      sevenDay: { percentUsed: 39, resetsAt: new Date(2026, 10, 27, 9, 0) },
    },
  })

  /** The usage's tooltip, with countdowns enabled by default. */
  const tooltip = buildTooltip('Codex', usage, thresholds, now)

  assert.match(tooltip, /<b><span class="codicon codicon-statumo-five-hour-symbol"><\/span>\u00a05-hour limit<\/b><\/td><td align="right">.*>Last reset today at 9:00 AM<.*<\/tr><tr><td colspan="2"><h2>0% .*used/)
  assert.doesNotMatch(tooltip, /Inactive|No reading since the reset/)
})

test('names a reset from yesterday as yesterday', () => {
  /** Usage whose 5-hour window reset last night. */
  const usage = makeUsage({ limits: { ...makeUsage().limits, fiveHour: { percentUsed: 90, resetsAt: new Date(2026, 10, 21, 23, 0) } } })

  assert.match(buildTooltip('Codex', usage, thresholds, now), />Last reset yesterday at 11:00 PM</)
})

test('adds a Weekly Fable limit section only once it is reported', () => {
  /** Usage with a Fable reading, and its tooltip's sections. */
  const usage = makeUsage({ limits: { ...makeUsage().limits, sevenDayFable: { percentUsed: 3, resetsAt: new Date(2026, 10, 24, 2, 0) } } })
  const sections = buildTooltip('Claude Code', usage, thresholds, now).split('\n\n---\n\n')

  assert.equal(sections.length, 6)
  assert.match(sections[4], /<b><span class="codicon codicon-statumo-fable-symbol"><\/span>\u00a0Weekly Fable limit<\/b>.*Resets Nov 24 at 2:00 AM<\/span><\/td><\/tr><tr><td><h2>3% .*used.*<\/h2><\/td><td align="right"><span style="color:var\(--vscode-descriptionForeground\);">1d 16h<\/span><\/td><\/tr>/)
  assert.doesNotMatch(sections[4], /command:/)
  assert.doesNotMatch(buildTooltip('Codex', makeUsage(), thresholds, now), /Fable/)
})

test('leaves out the 5-hour section when the plan has none', () => {
  /** Usage on a plan without a 5-hour window, and its tooltip. */
  const usage = makeUsage({ limits: { fiveHour: null, sevenDay: makeUsage().limits.sevenDay, sevenDayFable: { percentUsed: 3, resetsAt: new Date(2026, 10, 24, 2, 0) }, noFiveHour: true } })
  const tooltip = buildTooltip('Claude Code', usage, thresholds, now)

  assert.doesNotMatch(tooltip, /5-hour|Not reported yet/)
  assert.match(tooltip, /Weekly limit.*Weekly Fable limit/s)
  assert.match(buildTooltip('Codex', makeUsage({ limits: { fiveHour: null, sevenDay: null } }), thresholds, now), /5-hour limit.*Not reported yet/s)
})

test('shows when the Fable limit was read only when it differs from the other limits', () => {
  /** A Fable reading, and usage with it read with the other limits and on its own. */
  const sevenDayFable = { percentUsed: 3, resetsAt: new Date(2026, 10, 24, 2, 0) }
  const together = makeUsage({ limits: { ...makeUsage().limits, sevenDayFable: { ...sevenDayFable, observedAt: new Date(2026, 10, 22, 9, 58) } } })
  const apart = makeUsage({ limits: { ...makeUsage().limits, sevenDayFable: { ...sevenDayFable, observedAt: new Date(2026, 10, 22, 8, 0) } } })

  assert.equal(footerDetail(buildTooltip('Claude Code', together, thresholds, now), 'Fable Read'), undefined)
  assert.equal(footerDetail(buildTooltip('Claude Code', apart, thresholds, now), 'Fable Read'), '2h ago')

  /** The tooltip with the Fable limit read apart. */
  const tooltip = buildTooltip('Claude Code', apart, thresholds, now)

  assert.ok(tooltip.indexOf('Fable Read') < tooltip.indexOf('Chat Activity'))
})

test('lays out each tooltip section as one table of label and note, heading-sized amount, then bar', () => {
  /** Usage with a plan and a title full of Markdown. */
  const usage = makeUsage({ plan: 'Plus', access: 'subscription' })

  usage.session.title = 'Fix [link](https://example.com) *now*'

  /** The tooltip, and its sections. */
  const tooltip = buildTooltip('Codex', usage, thresholds, now)
  const sections = tooltip.split('\n\n---\n\n')

  assert.equal(sections.length, 5)
  assert.equal(sections[0], `<table width="100%"><tr><td><h2><span class="codicon codicon-statumo-codex"></span>\u00a0Codex Usage</h2></td><td align="right"><h2><small><span style="color:var(--vscode-descriptionForeground);">Statumo</span></small></h2></td></tr></table>`)
  assert.match(sections[1], /^<table width="100%"><tr><td colspan="2" height="8" width="325"><\/td><\/tr><tr><td><b><span class="codicon codicon-statumo-context-symbol"><\/span>\u00a0Context<\/b><\/td><td align="right">.*48\.3k \/ 400k tokens.*<\/td><\/tr><tr><td colspan="2"><h2>12% .*used.*<\/h2><h6>(<small>){4}<span.*<\/h6><\/td><\/tr><\/table>/)
  assert.match(sections[2], /^<table width="100%"><tr><td colspan="2" height="8" width="325"><\/td><\/tr><tr><td><b><span class="codicon codicon-statumo-five-hour-symbol"><\/span>\u00a05-hour limit<\/b><\/td><td align="right">.*Resets at 2:30 PM<\/span><\/td><\/tr><tr><td><h2>16% .*used.*<\/h2><\/td><td align="right"><span style="color:var\(--vscode-descriptionForeground\);">4h 30m<\/span><\/td><\/tr><tr><td colspan="2"><h6>/)
  assert.match(sections[3], /<b><span class="codicon codicon-statumo-weekly-symbol"><\/span>\u00a0Weekly limit<\/b>.*Resets Nov 27 at 9:00 AM<\/span><\/td><\/tr><tr><td><h2>39% .*used.*<\/h2><\/td><td align="right"><span style="color:var\(--vscode-descriptionForeground\);">4d 23h<\/span><\/td><\/tr>/)
  assert.match(sections[4], /^<table><tr><td colspan="3" height="8"><\/td><\/tr><tr><td><span[^>]*>Chat<.*Folder<.*Plan<.*Chat Activity<.*<\/table>$/)
  assert.doesNotMatch(sections[4], /Provided by Statumo/)
  assert.equal(footerDetail(sections[4], 'Chat'), 'Fix [link](https://example.com) *now*')
  assert.equal(footerDetail(sections[4], 'Plan'), 'Plus Subscription')
  assert.equal(footerDetail(sections[4], 'Folder'), '/work/project')
  assert.equal(footerDetail(sections[4], 'Chat Activity'), '2m ago')
})

test('shows reset times on the chosen clock and can hide the countdowns', () => {
  /** The default tooltip, and one on a 24-hour clock with countdowns disabled. */
  const tooltip = buildTooltip('Codex', makeUsage(), thresholds, now)
  const withoutCountdowns = buildTooltip('Codex', makeUsage(), { ...thresholds, timeFormat: '24h', showTimeUntilReset: false }, now)

  assert.match(tooltip, />Resets at 2:30 PM</)
  assert.match(withoutCountdowns, />Resets at 14:30</)
  assert.match(withoutCountdowns, />Resets Nov 27 at 09:00</)
  assert.doesNotMatch(withoutCountdowns, /4h 30m|4d 23h/)
})

test('leaves only a gap after the Chat Activity row', () => {
  /** The tooltip's footer. */
  const footer = buildTooltip('Codex', makeUsage(), thresholds, now).split('\n\n---\n\n').at(-1)

  assert.match(footer, />Chat Activity<\/span><\/td><td width="12"><\/td><td><span[^>]*>2m ago<\/span><\/td><\/tr><tr><td colspan="3" height="1"><\/td><\/tr><\/table>$/)
})

test('omits the footer when there are no details to show', () => {
  /** Usage without a session, plan, or limits read time, and its tooltip's sections. */
  const usage = makeUsage({ session: null, limitsAt: null })
  const sections = buildTooltip('Codex', usage, thresholds, now).split('\n\n---\n\n')

  assert.equal(sections.length, 4)
  assert.match(sections[3], /Weekly limit/)
})

test('shows the chat activity and when the limits were read in their own rows', () => {
  /** Usage whose limits were read over three hours ago, and its tooltip. */
  const usage = makeUsage({ limitsAt: new Date(2026, 10, 22, 6, 45) })
  const tooltip = buildTooltip('Codex', usage, thresholds, now)

  assert.equal(footerDetail(tooltip, 'Chat Activity'), '2m ago')
  assert.equal(footerDetail(tooltip, 'Limits Read'), '3h 15m ago')
  assert.ok(tooltip.indexOf('Limits Read') < tooltip.indexOf('Chat Activity'))
})

test('leaves out when the limits were read when it shows the same age as the chat activity', () => {
  /** Usage whose limits were read seconds apart from the session's last change, and usage with no session. */
  const together = makeUsage({ limitsAt: new Date(2026, 10, 22, 9, 57, 30) })
  const sessionless = makeUsage({ session: null })

  assert.equal(footerDetail(buildTooltip('Codex', together, thresholds, now), 'Limits Read'), undefined)
  assert.equal(footerDetail(buildTooltip('Codex', together, thresholds, now), 'Chat Activity'), '2m ago')
  assert.equal(footerDetail(buildTooltip('Codex', sessionless, thresholds, now), 'Limits Read'), '2m ago')
})

test('shows a reading from the last minute as Just now', () => {
  /** A tooltip whose limits were read this minute. */
  const tooltip = buildTooltip('Codex', makeUsage({ limitsAt: now }), thresholds, now)

  assert.equal(footerDetail(tooltip, 'Limits Read'), 'Just now')
})

test('names the plan with how the tool signs in', () => {
  /**
   * Read the Plan row's detail from a tooltip built with the given plan and access.
   * @param {string | null} plan - The account's plan.
   * @param {'subscription' | 'api' | null} access - How the tool signs in.
   * @returns {string | undefined} The Plan row's detail, or undefined when there is none.
   */
  const planLine = (plan, access) => footerDetail(buildTooltip('Codex', makeUsage({ plan, access }), thresholds, now), 'Plan')
  assert.equal(planLine('Plus', 'subscription'), 'Plus Subscription')
  assert.equal(planLine(null, 'subscription'), 'Subscription')
  assert.equal(planLine('Plus', 'api'), 'API')
  assert.equal(planLine('Plus', null), 'Plus')
  assert.equal(planLine(null, null), undefined)
})

test('escapes HTML in session titles', () => {
  /** Usage whose title is an HTML tag. */
  const usage = makeUsage()
  usage.session.title = '<img src=x onerror=alert(1)>'

  /** The rendered chat title. */
  const title = footerDetail(buildTooltip('Codex', usage, thresholds, now), 'Chat')

  assert.equal(title, '&lt;img src=x onerror=alert(1)&gt;')
})

test('sizes the fill and track to the row width and uses theme colors for low windows', () => {
  /** Usage whose 5-hour window is nearly used up. */
  const usage = makeUsage({
    limits: {
      fiveHour: { percentUsed: 95, resetsAt: new Date(2026, 10, 22, 14, 30) },
      sevenDay: { percentUsed: 39, resetsAt: new Date(2026, 10, 27, 9, 0) },
    },
  })

  /** The usage's tooltip. */
  const tooltip = buildTooltip('Codex', usage, thresholds, now)

  assert.match(tooltip, /<span style="background-color:var\(--vscode-editorHoverWidget-border\);border-radius:2px;"><span style="background-color:var\(--vscode-editorError-foreground\);border-radius:2px;"><img [^>]*width="95%"[^>]*><\/span><img [^>]*width="5%"[^>]*><\/span>/)
  assert.match(tooltip, /<span style="background-color:var\(--vscode-button-background\);border-radius:2px;"><img [^>]*width="39%"[^>]*><\/span><img [^>]*width="61%"[^>]*><\/span>/)
})

test('draws an empty bar as the track alone and a full bar as the fill alone', () => {
  /** Usage whose 5-hour window is unused and whose weekly window is used up. */
  const usage = makeUsage({
    limits: {
      fiveHour: { percentUsed: 0, resetsAt: new Date(2026, 10, 22, 14, 30) },
      sevenDay: { percentUsed: 100, resetsAt: new Date(2026, 10, 27, 9, 0) },
    },
  })

  /** The usage's tooltip. */
  const tooltip = buildTooltip('Codex', usage, thresholds, now)

  assert.match(tooltip, /<span style="background-color:var\(--vscode-editorHoverWidget-border\);border-radius:2px;"><img [^>]*width="100%"[^>]*><\/span>/)
  assert.match(tooltip, /border-radius:2px;"><span style="background-color:var\(--vscode-editorError-foreground\);border-radius:2px;"><img [^>]*width="100%"[^>]*><\/span><\/span>/)
})

test('shows active Claude reset credits and links to Claude Usage', () => {
  /** Reset grants in the response, including ones that are no longer or not yet active. */
  const grants = parseResetGrants({
    eligible: true,
    grants: [
      { resets_left: 1, paused: false, ends_at: '2026-12-12T12:00:00' },
      { resets_left: 2, paused: false, usable_now: false, ends_at: '2026-12-02T12:00:00' },
      { resets_left: 1, paused: true },
      { resets_left: 0, paused: false },
      { resets_left: 1, paused: false, ends_at: '2026-11-22T10:00:00' },
      { resets_left: 1, paused: false, starts_at: '2026-11-23T10:00:00' },
      { resets_left: 1, paused: false, ends_at: 'invalid' },
    ],
  })

  /** The tooltip for a Claude account with reset credits. */
  const tooltip = buildTooltip('Claude Code', makeUsage({ resets: summarizeResetGrants(grants, now) }), thresholds, now)

  assert.match(tooltip, /Usage Resets/)
  assert.match(tooltip, /Next expires Dec 2/)
  assert.match(tooltip, /<h2>3 .*available/)
  assert.match(tooltip, /href="https:\/\/claude\.ai\/settings\/usage">Open Claude Usage/)
  assert.doesNotMatch(tooltip, /useCodexReset/)
  assert.equal(parseResetGrants({ eligible: false, grants: [] }), null)
  assert.equal(parseResetGrants(null), null)
  assert.deepEqual(summarizeResetGrants([], now), { availableCount: 0, expiresAt: null })
})

test('shows the usage resets with a link that uses the next one, and no link when none are left', () => {
  /** Usage with two resets. */
  const usage = makeUsage({
    resets: {
      availableCount: 2,
      credits: [{ id: 'sooner', title: 'Full reset (Weekly + 5 hr)', expiresAt: new Date(2026, 11, 2, 3, 59) }],
    },
  })

  /** Usage with no resets left. */
  const spent = makeUsage({ resets: { availableCount: 0, credits: [] } })

  /** The tooltips. */
  const tooltip = buildTooltip('Codex', usage, thresholds, now)
  const spentTooltip = buildTooltip('Codex', spent, thresholds, now)

  assert.match(tooltip, /codicon-gift"><\/span>\u00a0Usage Resets/)
  assert.match(tooltip, /<td align="right"><span style="[^"]*">Next: Full reset, expires Dec 2<\/span><\/td>/)
  assert.doesNotMatch(tooltip, /Weekly \+ 5 hr/)
  assert.match(tooltip, /<tr><td><h2>2 <span[^>]*><small><small>available<\/small><\/small><\/span><\/h2><\/td><td align="right"><a href="command:statumo\.useCodexReset">Use reset<\/a><\/td><\/tr><\/table>/)
  assert.doesNotMatch(tooltip, /<h2>[^]*?Use reset[^]*?<\/h2>/)
  assert.doesNotMatch(tooltip, / · <\/span><a href="command:statumo\.useCodexReset">/)
  assert.match(spentTooltip, /<tr><td colspan="1"><h2>0 <span[^>]*><small><small>available<\/small><\/small><\/span><\/h2><\/td><\/tr><\/table>/)
  assert.doesNotMatch(spentTooltip, /command:/)
  assert.doesNotMatch(buildTooltip('Codex', makeUsage(), thresholds, now), /Usage Resets/)

  /** The tooltip of resets that came without their details. */
  const countOnly = buildTooltip('Codex', makeUsage({ resets: { availableCount: 3, credits: null } }), thresholds, now)

  assert.match(countOnly, /<td><h2>3 .*<\/h2><\/td><td align="right"><a href="command:statumo\.useCodexReset">Use reset<\/a><\/td>/)
  assert.doesNotMatch(countOnly, /Next:/)
  assert.doesNotMatch(countOnly, /Usage Resets<\/b><\/td><td/)

  /**
   * Build the Codex tooltip for one reset with a title.
   * @param {string} title - The reset's title.
   * @returns {string} The tooltip.
   */
  const titled = title => buildTooltip('Codex', makeUsage({ resets: { availableCount: 1, credits: [{ id: 'one', title, expiresAt: null }] } }), thresholds, now)

  assert.match(titled('(Weekly + 5 hr)'), />Next: \(Weekly \+ 5 hr\)</)
  assert.match(titled('Weekly reset'), />Next: Weekly reset</)
})

test('right-aligns the Statumo label with the refresh control or spinner in its own cell, centered on the row', () => {
  /** Tooltips with a refresh icon, a spinner, and no refresh control. */
  const withRefresh = buildTooltip('Claude Code', makeUsage(), thresholds, now, 'statumo.fetchClaudeUsage')
  const refreshing = buildTooltip('Gemini', makeUsage(), thresholds, now, 'statumo.fetchGeminiUsage', true)
  const without = buildTooltip('Codex', makeUsage(), thresholds, now)

  /** The label one step below heading size. */
  const label = '<h2><small><span style="color:var(--vscode-descriptionForeground);">Statumo</span></small></h2>'

  assert.ok(withRefresh.includes(`Claude Usage</h2></td><td align="right" width="1">${label}</td><td width="1"><a href="command:statumo.fetchClaudeUsage" title="Fetch Claude Code usage now"><span class="codicon codicon-refresh"></span></a></td></tr></table>`))
  assert.ok(refreshing.includes(`Gemini Usage</h2></td><td align="right" width="1">${label}</td><td width="1"><span class="codicon codicon-loading codicon-modifier-spin" title="Refreshing usage"></span></td></tr></table>`))
  assert.ok(without.includes(`Codex Usage</h2></td><td align="right">${label}</td></tr></table>`))
})

test('says when Codex\'s resets were read once that\'s more than 10 minutes ago', () => {
  /**
   * Build the Codex tooltip for resets read some minutes ago.
   * @param {number} minutes - How many minutes ago they were read.
   * @returns {string} The tooltip.
   */
  const readAgo = minutes => buildTooltip('Codex', makeUsage({
    resets: { availableCount: 1, credits: [{ id: 'one', title: 'Full reset', expiresAt: new Date(2026, 11, 2, 3, 59) }], readAt: new Date(now.getTime() - minutes * 60_000) },
  }), thresholds, now)

  assert.doesNotMatch(readAgo(10), /Read /)
  assert.match(readAgo(25), />Next: Full reset, expires Dec 2 · Read 25m ago</)
  assert.match(buildTooltip('Codex', makeUsage({ resets: { availableCount: 2, credits: null, readAt: new Date(now.getTime() - 3_600_000) } }), thresholds, now), />Read 1h ago</)
})

/**
 * Build what a tool last tried with one input.
 * @param {string} id - The input's name.
 * @param {Date} attemptedAt - When the last attempt ran.
 * @param {import('../../src/usage/reasons.js').ReasonCode | null} reason - Why it failed, or null when it didn't.
 * @param {object} [fields] - Other fields to add, such as `isOff` or `version`.
 * @returns {import('../../src/usage/sources.js').SourceState} The input's state.
 */
function source(id, attemptedAt, reason, fields = {}) {
  return { id, attemptedAt, durationMs: null, succeededAt: reason ? null : attemptedAt, readingAt: null, reason, ...fields }
}

/**
 * Find a tooltip's section for one rate-limit window.
 * @param {string} tooltip - The tooltip.
 * @param {string} name - The window's name, such as `5-hour limit`.
 * @returns {string} The section's HTML, or an empty string when there is none.
 */
function windowSection(tooltip, name) {
  return tooltip.split('\n\n---\n\n').find(section => section.includes(`\u00a0${name}<`)) ?? ''
}

test('gives each state of a window its own text', () => {
  /** A kept reading that ran out at its reset, read at 8:30. */
  const expired = { percentUsed: 40, resetsAt: new Date(2026, 10, 22, 9, 30), observedAt: new Date(2026, 10, 22, 8, 30), isKept: true }

  /** A 100% inferred from a turn Claude Code stopped at the limit. */
  const inferred = { percentUsed: 100, resetsAt: new Date(2026, 10, 27, 9, 0), observedAt: new Date(2026, 10, 22, 9, 50), source: 'transcript', isInferred: true }

  /** The tooltip with the 5-hour window unknown and the weekly window inferred. */
  const tooltip = buildTooltip('Claude Code', makeUsage({ limits: { fiveHour: expired, sevenDay: inferred } }), thresholds, now)

  /** A window never reported, a reported window at 0% after its reset, and a reported one. */
  const missing = windowSection(buildTooltip('Codex', makeUsage({ limits: { fiveHour: null, sevenDay: null } }), thresholds, now), '5-hour limit')
  const reset = windowSection(buildTooltip('Codex', makeUsage({ limits: { ...makeUsage().limits, fiveHour: { ...expired, isKept: false } } }), thresholds, now), '5-hour limit')
  const reported = windowSection(buildTooltip('Codex', makeUsage(), thresholds, now), '5-hour limit')

  assert.match(windowSection(tooltip, '5-hour limit'), />Last read 8:30 AM<.*>Unknown</)
  assert.doesNotMatch(windowSection(tooltip, '5-hour limit'), /Not reported yet|<h2>/)
  assert.match(windowSection(tooltip, 'Weekly limit'), /<h2>100% .*Inferred: Claude Code stopped a turn at this limit\./)
  assert.match(missing, />Not reported yet</)
  assert.doesNotMatch(missing, /Unknown|Last read/)
  assert.match(reset, />Last reset today at 9:30 AM<.*<h2>0% /)
  assert.match(reported, /<h2>16% /)
  assert.doesNotMatch(reported, /Inferred|Unknown|Not reported/)

  /** A Codex limit inferred from a usage-limit error. */
  const codexInferred = makeUsage({ limits: { ...makeUsage().limits, sevenDay: { ...inferred, source: 'log' } } })

  assert.match(windowSection(buildTooltip('Codex', codexInferred, thresholds, now), 'Weekly limit'), /Inferred: Codex reported a usage-limit error\./)
})

test('notes a reading older than a failed attempt at its source, with the reading’s own time', () => {
  /** Codex usage whose limits and context come from the logs, read at 9:45. */
  const logsAt = new Date(2026, 10, 22, 9, 45)
  const usage = makeUsage({ limits: { fiveHour: { ...makeUsage().limits.fiveHour, source: 'log', observedAt: logsAt }, sevenDay: { ...makeUsage().limits.sevenDay, source: 'log', observedAt: logsAt } } })

  /** The live refresh timed out at 9:58, after the logs' reading. */
  const timedOut = [source('logs', now, null), source('appServerLimits', new Date(2026, 10, 22, 9, 58), 'timeout')]
  const footer = buildTooltip('Codex', usage, thresholds, now, null, false, undefined, timedOut).split('\n\n---\n\n').at(-1)

  assert.match(footer, /<p><em><span[^>]*>Using session-log limits from 9:45 AM\. Live refresh timed out\.<\/span><\/em><\/p>$/)
  assert.doesNotMatch(footer, /9:58/)

  /** A failed attempt before the logs' reading, one switched off, and one that succeeded leave no note. */
  const earlier = [source('appServerLimits', new Date(2026, 10, 22, 9, 40), 'timeout')]
  const off = [source('appServerLimits', now, 'timeout', { isOff: true })]
  const succeeded = [source('appServerLimits', now, null)]

  for (const sources of [earlier, off, succeeded, []]) assert.doesNotMatch(buildTooltip('Codex', usage, thresholds, now, null, false, undefined, sources), /Using /)
})

test('combines readings from one source and time into one note, and names a changed format', () => {
  /** When the logs' limits and context were read. */
  const logsAt = new Date(2026, 10, 22, 9, 45)

  /** Usage whose limits and context both come from the logs. */
  const usage = makeUsage({
    session: { ...makeUsage().session, context: { ...makeUsage().session.context, source: 'log', observedAt: logsAt } },
    limits: { fiveHour: { ...makeUsage().limits.fiveHour, source: 'log', observedAt: logsAt }, sevenDay: { ...makeUsage().limits.sevenDay, source: 'log', observedAt: logsAt } },
  })

  /** The tooltip after the logs couldn't be read, and after another window's status came in a newer format. */
  const unreadable = buildTooltip('Codex', usage, thresholds, now, null, false, undefined, [source('logs', now, 'unreadable')])
  const newer = buildTooltip('Codex', usage, thresholds, now, null, false, undefined, [source('sharedStatus', now, 'newerFormat')])

  assert.equal(unreadable.match(/Using /g).length, 1)
  assert.match(unreadable, />Using session-log limits and context from 9:45 AM\. The session logs couldn’t be opened\.</)
  assert.match(newer, />Using session-log limits from 9:45 AM\. Another window’s live status is from a newer Statumo or Usage mod\.</)
})

test('links a note on data Statumo can’t read to the diagnostics report, and no other note', () => {
  /** Usage whose limits come from the Usage mod, read at 9:45. */
  const modAt = new Date(2026, 10, 22, 9, 45)
  const usage = makeUsage({ limits: { fiveHour: { ...makeUsage().limits.fiveHour, source: 'mod', observedAt: modAt }, sevenDay: { ...makeUsage().limits.sevenDay, source: 'mod', observedAt: modAt } } })

  /** The tooltip after the limits file changed shape, and after it couldn't be opened. */
  const changed = buildTooltip('Claude Code', usage, thresholds, now, null, false, undefined, [source('limits', now, 'invalidResponse')])
  const unreadable = buildTooltip('Claude Code', usage, thresholds, now, null, false, undefined, [source('limits', now, 'unreadable')])

  assert.match(changed, />Using Usage mod limits from 9:45 AM\. The Usage mod’s limits file gave data Statumo can’t read\.<\/span><\/em> <a href="command:statumo\.showDiagnostics" title="[^"]+">Show diagnostics<\/a><\/p>/)
  assert.doesNotMatch(unreadable, /showDiagnostics/)
})

test('names the Claude Code version when it is too old for the Usage mod', () => {
  /** The mod's inputs, marked with the version Statumo found. */
  const sources = ['sessions', 'statuses', 'limits'].map(id => source(id, now, 'unsupportedVersion', { version: '2.1.300' }))

  /** The tooltip with no session, as the mod reports nothing. */
  const tooltip = buildTooltip('Claude Code', makeUsage({ session: null }), thresholds, now, null, false, undefined, sources)

  assert.equal(tooltip.match(/2\.1\.300/g).length, 1)
  assert.match(tooltip, />No context: the Claude Code Statumo found, 2\.1\.300, is older than the 2\.1\.326 the Usage mod needs\.</)
  assert.doesNotMatch(tooltip, /Using /)
})

test('marks an estimated token count', () => {
  /** A Gemini session whose token count was worked out from its percentage. */
  const usage = makeUsage({ session: { ...makeUsage().session, context: { tokens: 48_300, window: 1_000_000, percent: 4.83, isTokenCountEstimated: true } } })

  assert.match(buildTooltip('Gemini', usage, thresholds, now), />About 48\.3k \/ 1m tokens</)
  assert.doesNotMatch(buildTooltip('Codex', makeUsage(), thresholds, now), /About /)
})
