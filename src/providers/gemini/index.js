/**
 * Gemini usage reader.
 * @file Select an Antigravity terminal conversation by workspace and quota by account.
 */

import { isInWorkspace } from '../../files/paths.js'
import { isLimitStale } from '../../usage/levels.js'
import { dateOrNull, emptyLimits, keepLimit, sourceLimit } from '../../usage/model.js'
import { boundedNumber } from './readings.js'

/**
 * Accept a normalized bucket with a valid percentage.
 * @param {any} reading - The normalized quota reading.
 * @returns {import('../../usage/model.js').LimitReading | null} The reading, or null.
 */
function readLimit(reading) {
  /** The validated percentage and reset, if known. */
  const percentUsed = boundedNumber(reading?.percentUsed, 100)
  const resetsAt = Number.isSafeInteger(reading?.resetsAt) && reading.resetsAt > 0 ? dateOrNull(reading.resetsAt) : null

  return percentUsed === null ? null : { percentUsed, resetsAt }
}

/**
 * Add only the quota readings that still apply to their windows, each naming its source and when it
 * was observed.
 * @param {object} reading - The session, normalized limits, and associated metadata.
 * @param {import('../../usage/model.js').SessionReading | null} [reading.session] - The selected conversation.
 * @param {object | null} [reading.limits] - The Antigravity quota windows.
 * @param {number | null} [reading.limitsUpdatedAt] - When the limits were observed.
 * @param {boolean} [reading.isKept] - Whether the limits were kept after a fetch failed, so a window with no reset time runs out one window length after it was observed.
 * @param {string | null} [reading.plan] - The plan if supplied by the source.
 * @param {'cli' | 'terminal'} reading.source - Where the limits came from: `agy usage`, or the status-line helper's readings.
 * @param {Date} now - The current time.
 * @returns {import('../../usage/model.js').ToolUsage | null} The usable parts of this reading.
 */
function geminiUsage({ session = null, limits: rawLimits, limitsUpdatedAt, isKept = false, plan = null, source }, now) {
  /** When the limits were observed. */
  const observedAt = dateOrNull(limitsUpdatedAt)

  /** Gemini's ordinary quota windows. */
  const fiveHour = sourceLimit(isKept ? keepLimit(readLimit(rawLimits?.fiveHour), observedAt) : readLimit(rawLimits?.fiveHour), source, observedAt)
  const sevenDay = sourceLimit(isKept ? keepLimit(readLimit(rawLimits?.sevenDay), observedAt) : readLimit(rawLimits?.sevenDay), source, observedAt)

  if (!session && !fiveHour && !sevenDay) return null

  /** Expired windows remain visible as empty rings until Antigravity confirms a new reading. */
  const limits = { ...emptyLimits(), fiveHour: isLimitStale(fiveHour, now) ? null : fiveHour, sevenDay: isLimitStale(sevenDay, now) ? null : sevenDay }
  return { session, limits, plan, access: null }
}

/**
 * Name a terminal session's context as the status-line helper's, observed when the session last
 * changed. Antigravity reports the percentage, and the helper works the token count out from it.
 * @param {import('../../usage/model.js').SessionReading | null | undefined} session - The session.
 * @returns {import('../../usage/model.js').SessionReading | null} The session with its context's source.
 */
function sourceSession(session) {
  if (!session?.context) return session ?? null

  return { ...session, context: { ...session.context, source: 'terminal', observedAt: session.updatedAt, isTokenCountEstimated: session.context.tokens !== null } }
}

/**
 * How long ago a status-line reading may have been observed and still give the plan shown beside
 * `agy usage` quota, in milliseconds: the length of Gemini's weekly window.
 * @type {number}
 */
const planMaxAgeMs = 7 * 86_400_000

/**
 * Give when a status-line reading was last observed: its session's last change or its quota's
 * reading, whichever is newer.
 * @param {object} entry - The reading.
 * @returns {number} The time in epoch milliseconds, or 0 when it carries none.
 */
function snapshotObservedAt(entry) {
  return Math.max(entry.session?.updatedAt.getTime() ?? 0, entry.limitsUpdatedAt ?? 0)
}

/**
 * Find the newest plan the status-line helper saw for one account.
 * @param {object[]} snapshots - The available status-line observations.
 * @param {string | null} account - The account's fingerprint.
 * @returns {string | null} The plan as Antigravity reported it, or null when none was reported.
 */
function accountPlan(snapshots, account) {
  /** The newest plan so far and when its snapshot was observed. */
  let plan = null
  let planAt = -Infinity

  for (const entry of snapshots) {
    if (!account || entry.account !== account || !entry.plan) continue

    /** The snapshot's newest observation. */
    const observedAt = snapshotObservedAt(entry)

    if (observedAt > planAt) {
      plan = entry.plan
      planAt = observedAt
    }
  }

  return plan
}

/**
 * Find the plan for quota that names no account, as `agy usage` gives, which the snapshots can supply
 * only when the ones observed in the last 7 days all describe one account. An older reading counts
 * for neither, so after a switch in the CLI the previous account's plan shows for at most 7 days,
 * until a terminal session reports the new account, and an old account's reading stops hiding the
 * plan once it's 7 days old.
 * @param {object[]} snapshots - The available status-line observations.
 * @param {Date} now - The current time.
 * @returns {string | null} That account's newest plan, or null when there is none or the account is unclear.
 */
function soleAccountPlan(snapshots, now) {
  /** The readings recent enough to count, and the accounts they identify. */
  const recent = snapshots.filter(entry => now.getTime() - snapshotObservedAt(entry) <= planMaxAgeMs)
  const accounts = new Set(recent.map(entry => entry.account).filter(Boolean))

  return accounts.size === 1 ? accountPlan(recent, accounts.values().next().value) : null
}

/**
 * Read the most recent conversation for this workspace and the newest quota for its account.
 * @param {object[]} snapshots - The available status-line observations.
 * @param {readonly string[]} folders - The workspace folders.
 * @param {Date} now - The current time.
 * @returns {import('../../usage/model.js').ToolUsage | null} The combined usage, if any.
 */
function selectSnapshotUsage(snapshots, folders, now) {
  /** Matching workspace conversations, newest first. */
  const chats = snapshots.filter(entry => isInWorkspace(entry.session?.cwd, folders))
    .sort((left, right) => right.session.updatedAt - left.session.updatedAt)
  const [current] = chats

  /** All identified accounts, and the selected account when it is unambiguous. */
  const accounts = new Set(snapshots.map(entry => entry.account).filter(Boolean))
  const isTied = current && chats.some(chat => chat.session.updatedAt.getTime() === current.session.updatedAt.getTime() && chat.account !== current.account)
  const account = current ? (!isTied ? current.account : null) : (accounts.size === 1 ? accounts.values().next().value : null)

  /** The newest quota reading for just that account. */
  const quota = account && snapshots.filter(entry => entry.account === account && entry.limitsUpdatedAt)
    .sort((left, right) => right.limitsUpdatedAt - left.limitsUpdatedAt)[0]

  /** Usage from the local status feed, where the terminal itself refreshes quota. */
  const usage = geminiUsage({ ...quota, session: sourceSession(current?.session), plan: accountPlan(snapshots, account), source: 'terminal' }, now)
  return usage ? { ...usage, canFetch: false } : null
}

export { geminiUsage, selectSnapshotUsage, soleAccountPlan }
