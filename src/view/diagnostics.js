/**
 * Integration diagnostics report.
 * @file Build the diagnostics report as Markdown from an allowlist of fields: Statumo's, VS Code's and each program's versions, the platform, and for each provider the source of each reading, what each input last tried, the Usage mod's state, and a recovery step. It never holds raw responses, transcripts, chat titles, paths, account or reset IDs, email addresses, or credentials.
 */

import { compareVersions, minimumClaudeVersion, newestCheckedClaudeVersion } from '../mod/plan.js'
import { newestCheckedCodexVersion } from '../providers/codex/app-server.js'
import { minimumAgyVersion, newestCheckedAgyVersion } from '../providers/gemini/cli.js'
import { isLimitExpired } from '../usage/levels.js'
import { reasonCodes } from '../usage/reasons.js'

/**
 * A program version the report shows: digits and dots, with an optional pre-release part. Anything
 * else a program printed is left out.
 * @type {RegExp}
 */
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.]{1,32})?$/

/**
 * The commands the recovery steps name, as the Command Palette shows them.
 * @type {Readonly<{ installMod: string, showDiagnostics: string }>}
 */
const commandTitles = Object.freeze({
  installMod: '**Statumo: Install or Update the Usage Mod for Claude Code**',
  showDiagnostics: '**Statumo: Show Integration Diagnostics**',
})

/**
 * Each program the report runs `--version` for: its name, the newest version Statumo was checked
 * with, and the oldest it works with, when there is one.
 * @type {Readonly<Record<'claude' | 'codex' | 'gemini', { name: string, newestChecked: string, minimum: string | null }>>}
 */
const programs = Object.freeze({
  claude: { name: 'Claude Code', newestChecked: newestCheckedClaudeVersion, minimum: minimumClaudeVersion },
  codex: { name: 'Codex CLI', newestChecked: newestCheckedCodexVersion, minimum: null },
  gemini: { name: 'Antigravity CLI', newestChecked: newestCheckedAgyVersion, minimum: minimumAgyVersion },
})

/**
 * What each input is, by its name.
 * @type {Readonly<Record<string, string>>}
 */
const inputDescriptions = Object.freeze({
  read: 'The whole read',
  sessions: 'Usage mod session files',
  statuses: 'Usage mod status files',
  limits: 'Usage mod limits file',
  account: 'Claude Code’s account file',
  usageCache: 'Claude Code’s usage cache',
  transcripts: 'Chat transcripts',
  usageFetch: '`claude -p /usage`',
  usageResets: 'Reset request to Anthropic',
  claudeUsage: 'Claude Code usage fetcher setup',
  logs: 'Codex session logs',
  titles: 'Codex session index',
  auth: 'Codex sign-in file',
  appServerLimits: 'Codex app server limits',
  appServerResets: 'Codex app server resets',
  sharedStatus: 'Another window’s live status',
  waiting: 'Codex waiting wrapper',
  codexResets: 'Codex live reader setup',
  codexWaiting: 'Codex waiting reader setup',
  cli: '`agy usage`',
  terminal: 'Gemini status-line readings',
  geminiUsage: 'Gemini reader setup',
})

/**
 * The inputs the Usage mod writes, which a file in another format leaves to the mod.
 * @type {readonly string[]}
 */
const modInputs = Object.freeze(['sessions', 'statuses', 'limits'])

/**
 * The setting that switches off each input a provider change can break, as the recovery step for an
 * input that keeps failing.
 * @type {Readonly<Record<string, string>>}
 */
const inputSwitches = Object.freeze({
  usageFetch: 'set `statumo.claude.usageCheckInterval` to `0`',
  usageResets: 'set `statumo.claude.fetchAvailableUsageResets` to `false`',
  appServerLimits: 'set `statumo.codex.fetchLimitsFromAppServer` to `false`',
  appServerResets: 'set `statumo.codex.fetchLimitsFromAppServer` to `false`',
  cli: 'set `statumo.gemini.fetchQuotaAutomatically` to `false`',
})

/**
 * What to do when each provider's program isn't found.
 * @type {Readonly<Record<'claude' | 'codex' | 'gemini', string>>}
 */
const notFoundSteps = Object.freeze({
  claude: 'Install Claude Code, or the Claude Code extension, so Statumo can find `claude`.',
  codex: 'Install the Codex extension, or put `codex` on the PATH that VS Code sees.',
  gemini: 'Install Antigravity CLI, or set `statumo.gemini.executablePathOverride` to where it is.',
})

/**
 * How the report names each window, and the other readings.
 * @type {Readonly<Record<'fiveHour' | 'sevenDay' | 'sevenDayFable' | 'context' | 'resets', string>>}
 */
const readingNames = Object.freeze({ fiveHour: '5-hour limit', sevenDay: 'Weekly limit', sevenDayFable: 'Weekly Fable limit', context: 'Context', resets: 'Usage resets' })

/**
 * How the report names where a reading came from.
 * @type {Readonly<Record<import('../usage/model.js').ReadingSource, string>>}
 */
const sourceNames = Object.freeze({ mod: 'Usage mod', cache: 'Claude Code’s usage cache', transcript: 'Transcript', log: 'Session logs', appServer: 'Codex app server', cli: '`agy usage`', terminal: 'Status-line readings' })

/**
 * A program version the report found, or why it found none.
 * @typedef {object} ProgramVersion
 * @property {'claude' | 'codex' | 'gemini'} toolId - Whose program it is.
 * @property {string | null} version - The version the program gave, or null when it gave none.
 * @property {import('../usage/reasons.js').ReasonCode | null} reason - Why there's no version, or null when there is one.
 */

/**
 * What the last Usage mod check found, with no paths and none of Claude Code's own text.
 * @typedef {object} ModReport
 * @property {{ version: string, readAt: Date } | null} claudeVersion - The Claude Code version Statumo found, and when, or null when it has none.
 * @property {{ at: Date, installed: boolean, loadError: boolean, marketplace: 'exists' | 'gone' | 'notAdded' } | null} finished - The last check that finished: whether the mod was installed, whether it failed to load, and whether the folder the `statumo` marketplace names exists now, or null before the first.
 * @property {{ at: Date, reason: import('../usage/reasons.js').ReasonCode } | null} attempt - The last check that didn't finish, when it came after the last one that did.
 * @property {boolean} removed - Whether the mod was removed with Statumo's command.
 */

/**
 * One provider's part of the report.
 * @typedef {object} ProviderReport
 * @property {'claude' | 'codex' | 'gemini'} id - The provider's settings key.
 * @property {string} name - Its full name.
 * @property {boolean} enabled - Whether its item is on.
 * @property {import('../usage/model.js').ToolUsage | null} usage - Its last usage, or null when it has none.
 * @property {import('../usage/sources.js').SourceState[]} sources - What it last tried with each input.
 * @property {ModReport} [mod] - The Usage mod's state, for Claude Code.
 */

/**
 * What the report is built from.
 * @typedef {object} ReportInput
 * @property {Date} now - When the report is made.
 * @property {string} statumoVersion - Statumo's version.
 * @property {string} vscodeVersion - VS Code's version.
 * @property {string} appName - The editor's name, such as Visual Studio Code or Cursor.
 * @property {string} platform - Node's name for the platform, such as `darwin`.
 * @property {string} arch - Node's name for the architecture, such as `arm64`.
 * @property {string | null} remoteName - The kind of remote the window runs in, such as `ssh-remote`, or null for a local window.
 * @property {import('../refresh.js').PassTiming | null} lastPass - The last refresh pass, or null before the first.
 * @property {ProgramVersion[]} programs - Each enabled provider's program version.
 * @property {ProviderReport[]} providers - Each provider.
 */

/**
 * Give a version when it looks like one, so nothing else a program printed reaches the report.
 * @param {unknown} value - The version.
 * @returns {string | null} The version, or null.
 */
function safeVersion(value) {
  return typeof value === 'string' && versionPattern.test(value) ? value : null
}

/**
 * Give a short word, such as an editor's or a remote's name, keeping only letters, digits, spaces,
 * dots and hyphens.
 * @param {unknown} value - The word.
 * @returns {string} The word, at most 40 characters, or `unknown`.
 */
function safeWord(value) {
  /** The word with only the characters kept. */
  const word = typeof value === 'string' ? value.replace(/[^\w .-]/g, '').slice(0, 40).trim() : ''

  return word || 'unknown'
}

/**
 * Give a reason code when it's one Statumo knows.
 * @param {unknown} reason - The reason.
 * @returns {import('../usage/reasons.js').ReasonCode | null} The reason, or null.
 */
function safeReason(reason) {
  return reasonCodes.find(code => code === reason) ?? null
}

/**
 * Format a time as UTC, to the second.
 * @param {Date | null | undefined} date - The time.
 * @returns {string} The time, such as `2026-12-11T10:23:45Z`, or a dash when there's none.
 */
function formatTime(date) {
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString().replace(/\.\d{3}Z$/, 'Z') : '—'
}

/**
 * Format how long something took.
 * @param {number | null | undefined} ms - How long, in milliseconds.
 * @returns {string} The time, such as `12 ms`, or a dash when it wasn't timed.
 */
function formatDuration(ms) {
  return Number.isFinite(ms) ? `${Math.round(Number(ms))} ms` : '—'
}

/**
 * Whether an installed version is newer than the newest one Statumo was checked with. A release is
 * newer than its own pre-release.
 * @param {string} installed - The installed version.
 * @param {string} checked - The newest version Statumo was checked with.
 * @returns {boolean} True when the installed one is newer.
 */
function isNewerVersion(installed, checked) {
  /** How the two compare without their pre-release parts. */
  const difference = compareVersions(installed, checked)

  if (difference) return difference > 0

  return !installed.includes('-') && checked.includes('-')
}

/**
 * Say how a program's version compares with the ones Statumo knows.
 * @param {string} version - The version.
 * @param {{ newestChecked: string, minimum: string | null }} program - The newest version Statumo was checked with, and the oldest it works with.
 * @returns {string} The note, or an empty string.
 */
function versionNote(version, { newestChecked, minimum }) {
  if (minimum && compareVersions(version, minimum) < 0) return `Older than the ${minimum} Statumo needs`
  return isNewerVersion(version, newestChecked) ? 'Newer than Statumo was checked with' : ''
}

/**
 * Say whether an input is available: off when a setting switched it off, not tried, failing, or available.
 * @param {import('../usage/sources.js').SourceState} state - What the input last tried.
 * @returns {string} The word.
 */
function availability(state) {
  if (state.isOff) return 'Off'
  if (!state.attemptedAt) return 'Not tried'
  return safeReason(state.reason) ? 'No' : 'Yes'
}

/**
 * Give the recovery step for an input whose last attempt failed, or none.
 * @param {'claude' | 'codex' | 'gemini'} toolId - The input's provider.
 * @param {import('../usage/sources.js').SourceState} state - What the input last tried.
 * @returns {string | null} The step, or null when there's none to give.
 */
function recoveryStep(toolId, state) {
  /** Why the input failed. */
  const reason = state.isOff ? null : safeReason(state.reason)

  if (!reason) return null

  /** The switch that stops the input while it keeps failing. */
  const switchStep = inputSwitches[state.id] ? ` If it keeps failing, ${inputSwitches[state.id]} to stop it until Statumo ships a fix.` : ''

  if (reason === 'notFound') return notFoundSteps[toolId]

  if (reason === 'unsupportedVersion') return `Update Claude Code to ${minimumClaudeVersion} or later.`

  if (reason === 'newerFormat') {
    return modInputs.includes(state.id)
      ? `Update Statumo in this VS Code build, or run ${commandTitles.installMod} to put this build’s Usage mod back.`
      : 'Update Statumo in this VS Code build, and reload its other windows.'
  }

  if (reason === 'olderFormat') return `Restart the Claude Code sessions that started before Statumo updated, or run ${commandTitles.installMod}.`

  if (reason === 'invalidResponse') return `The provider may have changed what it writes or answers. Report an issue with this report.${switchStep}`

  if (reason === 'unexpected') return `Report an issue with this report.${switchStep}`

  if (reason === 'unreachable') return `Check the network connection.${switchStep}`

  return switchStep.trim() || null
}

/**
 * Build a Markdown table.
 * @param {string[]} header - The column headings.
 * @param {string[][]} rows - The rows' cells.
 * @returns {string} The table.
 */
function table(header, rows) {
  return [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n')
}

/**
 * Build the table of the readings a provider's last usage holds: where each came from, when it was
 * observed, and whether it was kept after a failure, ran out, was inferred, or is estimated.
 * @param {import('../usage/model.js').ToolUsage} usage - The usage.
 * @param {Date} now - When the report is made.
 * @returns {string} The table.
 */
function readingsTable(usage, now) {
  /** Each window's row. */
  const windows = ['fiveHour', 'sevenDay', 'sevenDayFable'].map(key => {
    /** The window's reading. */
    const limit = usage.limits[key]

    if (key === 'fiveHour' && usage.limits.noFiveHour) return [readingNames[key], 'Not part of the plan', '—', '']
    if (!limit) return [readingNames[key], 'Not reported', '—', '']

    /** The reading's marks. */
    const marks = [limit.isKept && 'kept after a failure', isLimitExpired(limit, key, now) && 'ran out', limit.isInferred && 'inferred'].filter(Boolean)

    return [readingNames[key], sourceNames[limit.source] ?? 'Unknown', formatTime(limit.observedAt), marks.join(', ')]
  })

  /** The context's reading. */
  const context = usage.session?.context ?? null

  /** When the resets were read, from Claude's kept grants or Codex's answer. */
  const resetsAt = usage.resets ? (('observedAt' in usage.resets && usage.resets.observedAt) || ('readAt' in usage.resets && usage.resets.readAt) || null) : null

  return table(['Reading', 'Source', 'Observed', 'Marks'], [
    ...windows,
    context ? [readingNames.context, sourceNames[context.source] ?? 'Unknown', formatTime(context.observedAt), context.isTokenCountEstimated ? 'token count estimated' : ''] : [readingNames.context, 'None', '—', ''],
    ...(usage.resets ? [[readingNames.resets, 'Reported', formatTime(resetsAt), '']] : []),
  ])
}

/**
 * Build the table of what a provider last tried with each input.
 * @param {readonly import('../usage/sources.js').SourceState[]} sources - What it last tried with each input.
 * @returns {string} The table.
 */
function inputsTable(sources) {
  return table(['Input', 'What it is', 'Available', 'Last attempt', 'Took', 'Last success', 'Last reading', 'Reason', 'Next attempt'], sources.map(state => [
    `\`${state.id.replace(/[^\w]/g, '')}\``,
    inputDescriptions[state.id] ?? '',
    availability(state),
    formatTime(state.attemptedAt),
    formatDuration(state.durationMs),
    formatTime(state.succeededAt),
    formatTime(state.readingAt),
    state.isOff ? '—' : [safeReason(state.reason), state.reason === 'unsupportedVersion' && safeVersion(state.version)].filter(Boolean).join(', ') || '—',
    state.nextAttemptAt ? formatTime(state.nextAttemptAt) : '—',
  ]))
}

/**
 * Build the Usage mod's lines and its recovery steps.
 * @param {ModReport} mod - What the last mod check found.
 * @returns {{ lines: string[], steps: string[] }} The lines, and the recovery steps.
 */
function modPart(mod) {
  /** The Claude Code version Statumo found, and the last check that finished. */
  const version = mod.claudeVersion && safeVersion(mod.claudeVersion.version)
  const { finished, attempt } = mod

  /** The lines and the recovery steps. */
  const lines = [`- Claude Code version Statumo found: ${version ? `${version}, read ${formatTime(mod.claudeVersion.readAt)}` : 'none yet'}`]
  const steps = []

  if (finished) {
    /** What the marketplace names now. */
    const marketplace = { exists: 'names a folder that exists', gone: 'names a folder that’s gone', notAdded: 'isn’t added' }[finished.marketplace]

    lines.push(
      `- Last check that finished: ${formatTime(finished.at)}`,
      `- Installed at that check: ${finished.installed ? 'yes' : 'no'}`,
      `- Failed to load at that check: ${finished.loadError ? 'yes' : 'no'}`,
      `- The \`statumo\` marketplace ${marketplace}`,
    )
  } else {
    lines.push('- Last check that finished: none yet')
  }

  if (attempt && safeReason(attempt.reason)) lines.push(`- Last check that didn’t finish: ${formatTime(attempt.at)}, ${safeReason(attempt.reason)}`)

  if (mod.removed) lines.push('- Removed with **Statumo: Remove the Usage Mod for Claude Code**')

  if (version && compareVersions(version, minimumClaudeVersion) < 0) steps.push(`Update Claude Code to ${minimumClaudeVersion} or later, which the Usage mod needs.`)

  if (!mod.removed && finished && (finished.loadError || finished.marketplace !== 'exists') && finished.installed) steps.push(`Run ${commandTitles.installMod} to point the Usage mod at this Statumo’s copy.`)
  else if (!mod.removed && finished && !finished.installed) steps.push(`Run ${commandTitles.installMod} to install the Usage mod, which gives Claude’s context and chat status.`)

  return { lines, steps }
}

/**
 * Build one provider's part of the report: whether it has usage, the source of each reading, each
 * input, the Usage mod's state for Claude Code, and the recovery steps.
 * @param {ProviderReport} provider - The provider.
 * @param {ProgramVersion | undefined} program - Its program's version.
 * @param {Date} now - When the report is made.
 * @returns {string} The part.
 */
function providerPart(provider, program, now) {
  if (!provider.enabled) return `## ${provider.name}\n\nOff: \`statumo.${provider.id}.enabled\` is \`false\`.`

  /** The recovery steps for the inputs, the program, and the mod. */
  const steps = provider.sources.map(state => {
    /** The input's step. */
    const step = recoveryStep(provider.id, state)

    return step && `\`${state.id.replace(/[^\w]/g, '')}\`: ${step}`
  }).filter(Boolean)

  /** The program's version, and how it compares. */
  const version = program && safeVersion(program.version)

  if (version && programs[provider.id].minimum && compareVersions(version, programs[provider.id].minimum) < 0) steps.push(`Update ${programs[provider.id].name} to ${programs[provider.id].minimum} or later.`)

  /** The Usage mod's lines and steps. */
  const mod = provider.mod ? modPart(provider.mod) : null

  if (mod) steps.push(...mod.steps)

  /** When Statumo last noticed the signed-in account change, by its time alone, never the account. */
  const signInChangedAt = provider.sources.find(state => state.signInChangedAt instanceof Date)?.signInChangedAt

  return [
    `## ${provider.name}`,
    provider.usage ? 'The item has usage to show.' : 'The item has no usage to show.',
    ...(provider.usage ? ['### Readings', readingsTable(provider.usage, now)] : []),
    '### Inputs',
    provider.sources.length ? inputsTable(provider.sources) : 'No inputs listed.',
    ...(signInChangedAt ? [`The signed-in account changed at ${formatTime(signInChangedAt)}, so readings that name no account from before then are left out.`] : []),
    ...(mod ? ['### Usage mod', mod.lines.join('\n')] : []),
    ...(steps.length ? ['### What to try', [...new Set(steps)].map(step => `- ${step}`).join('\n')] : []),
  ].join('\n\n')
}

/**
 * Build the diagnostics report as Markdown, from an allowlist of fields. Versions are kept only when
 * they look like versions, reason codes only when Statumo knows them, and names only from its own
 * lists, so nothing a provider wrote or answered reaches the report.
 * @param {ReportInput} input - What the report is built from.
 * @returns {string} The report.
 */
function buildDiagnosticsReport(input) {
  /** Each program's row. */
  const programRows = input.programs.map(({ toolId, version, reason }) => {
    /** The program, and the version it gave. */
    const program = programs[toolId]
    const found = safeVersion(version)

    return [program.name, found ?? (safeReason(reason) ? `None: ${safeReason(reason)}` : 'None'), program.newestChecked, found ? versionNote(found, program) : '']
  })

  return [
    '# Statumo Integration Diagnostics',
    `Made ${formatTime(input.now)}. The report holds no paths, account or reset IDs, email addresses, chat titles, or credentials. Read it before you share it.`,
    '## Environment',
    table(['Part', 'Value'], [
      ['Statumo', safeVersion(input.statumoVersion) ?? 'unknown'],
      ['VS Code', `${safeVersion(input.vscodeVersion) ?? 'unknown'} (${safeWord(input.appName)})`],
      ['Platform', `${safeWord(input.platform)} ${safeWord(input.arch)}`],
      ['Remote', input.remoteName ? safeWord(input.remoteName) : 'None'],
      ['Last refresh', input.lastPass ? `${formatTime(input.lastPass.startedAt)}, took ${formatDuration(input.lastPass.durationMs)}` : 'None yet'],
    ]),
    '## Programs',
    programRows.length ? table(['Program', 'Version found', 'Newest checked', 'Note'], programRows) : 'No provider is on.',
    ...input.providers.map(provider => providerPart(provider, input.programs.find(program => program.toolId === provider.id), input.now)),
    '',
  ].join('\n\n')
}

/**
 * Find a version in what a program printed for `--version`, such as `codex-cli 0.174.0` or `2.1.333 (Claude Code)`.
 * @param {string} output - What the program printed.
 * @returns {string | null} The version, or null when there's none.
 */
function parseVersionOutput(output) {
  /** The first version in the output. */
  const match = /\b(\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.]{1,32})?)\b/.exec(output)

  return match ? safeVersion(match[1]) : null
}

export { buildDiagnosticsReport, isNewerVersion, parseVersionOutput, recoveryStep }
