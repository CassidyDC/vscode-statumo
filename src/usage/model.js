/**
 * Usage data shapes.
 * @file Describe the usage readings providers return and build their parts from raw values.
 */

/**
 * One rate-limit window.
 * @typedef {object} LimitReading
 * @property {number} percentUsed - Percent of the window used, 0 to 100.
 * @property {Date | null} resetsAt - When the window resets, if reported.
 */

/**
 * The 5-hour, 7-day, and 7-day Fable rate-limit windows.
 * @typedef {object} Limits
 * @property {LimitReading | null} fiveHour - The 5-hour window.
 * @property {LimitReading | null} sevenDay - The 7-day window.
 * @property {LimitReading | null} sevenDayFable - The 7-day window for the Fable model, which only Claude Code reports.
 * @property {boolean} [noFiveHour] - Whether the account's plan has no 5-hour window, such as Claude's Ultra plan, as opposed to one not read yet.
 */

/**
 * A session's context window use.
 * @typedef {object} ContextReading
 * @property {number | null} tokens - Tokens in the context window.
 * @property {number | null} window - The context window's size in tokens.
 * @property {number | null} percent - Percent of the window used.
 */

/**
 * What one process running a session last reported about its wait on the person.
 * @typedef {object} WaitStatus
 * @property {'approval' | 'input' | 'other' | null} waiting - What the session waits on the person for in that process: an approval, an answer, something without a recognized reason, or nothing.
 * @property {Date} statusAt - When the process last confirmed the status.
 */

/**
 * The workspace session a tool's item follows.
 * @typedef {object} SessionReading
 * @property {string | null} title - The session's title.
 * @property {string | null} [model] - The model used in this session, when reported.
 * @property {string | null} cwd - The session's working folder.
 * @property {ContextReading | null} context - The session's context use.
 * @property {'working' | 'idle' | null} [activity] - Whether a turn was running at the last reading, when the tool reports it.
 * @property {number} [workingStaleMs] - How long a working session may go without changing before it counts as idle, when it differs from the default.
 * @property {WaitStatus[]} [statuses] - Each process's status for the session, when the tool reports waits on the person.
 * @property {boolean} [isActivityLive] - Whether the provider confirmed the activity independently of the rollout age.
 * @property {Date} updatedAt - When the session's chat last changed.
 */

/**
 * Everything one tool's status bar item shows.
 * @typedef {object} ToolUsage
 * @property {SessionReading | null} session - The latest session in this workspace.
 * @property {Limits} limits - The account's latest rate-limit readings.
 * @property {Date | null} limitsUpdatedAt - When the 5-hour and 7-day limits were read.
 * @property {Date | null} [fableUpdatedAt] - When the Fable limit was read, when it's reported.
 * @property {string | null} plan - The account's plan, when the tool reports it.
 * @property {'subscription' | 'api' | null} access - Whether the tool signs in with a subscription or an API key, when known.
 * @property {boolean} [canFetch] - Whether the reading's source supports an on-demand quota fetch.
 * @property {import('../providers/codex/live.js').ResetCredits | import('../providers/claude/resets.js').ClaudeResets | null} [resets] - The account's usage resets, when reported.
 */

/**
 * Return a finite number, or null.
 * @param {unknown} value - The value to check.
 * @returns {number | null} The number, or null.
 */
function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Parse a date from an ISO string or epoch milliseconds, or return null.
 * @param {unknown} value - The value to parse.
 * @returns {Date | null} The date, or null when it isn't valid.
 */
function dateOrNull(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null

  /** The parsed date, which may be invalid. */
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

/**
 * Build a limit reading, or null when the percentage is missing.
 * @param {unknown} percentUsed - Percent of the window used.
 * @param {Date | null} resetsAt - When the window resets.
 * @returns {LimitReading | null} The reading, or null.
 */
function makeLimit(percentUsed, resetsAt) {
  /** The percent used as a finite number. */
  const percent = finiteOrNull(percentUsed)
  return percent === null ? null : { percentUsed: percent, resetsAt }
}

/**
 * An empty set of limit readings.
 * @returns {Limits} Limits with no window reported.
 */
function emptyLimits() {
  return { fiveHour: null, sevenDay: null, sevenDayFable: null }
}

/**
 * Whether the 5-hour or 7-day window has a reading.
 * @param {Limits} limits - The limits to check.
 * @returns {boolean} True when at least one of the two is reported.
 */
function hasLimits(limits) {
  return Boolean(limits.fiveHour || limits.sevenDay)
}

/**
 * Whether the account's plan has a 5-hour window to show. A reading of the window always counts,
 * even when the plan was last reported without one, since a later reading is the newer word.
 * @param {Limits} limits - The limits to check.
 * @returns {boolean} False only when the plan has no 5-hour window and none was read.
 */
function hasFiveHourWindow(limits) {
  return Boolean(limits.fiveHour) || !limits.noFiveHour
}

export { dateOrNull, emptyLimits, finiteOrNull, hasFiveHourWindow, hasLimits, makeLimit }
