/**
 * Gemini usage reader.
 * @file Select an Antigravity terminal conversation by workspace and quota by account.
 */

import { isInWorkspace } from '../../files/paths.js'
import { isLimitStale } from '../../usage/levels.js'
import { dateOrNull, emptyLimits, hasLimits } from '../../usage/model.js'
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
 * Add only the quota readings that still apply to their windows.
 * @param {object} reading - The session, normalized limits, and associated metadata.
 * @param {import('../../usage/model.js').SessionReading | null} [reading.session] - The selected conversation.
 * @param {object | null} [reading.limits] - The Antigravity quota windows.
 * @param {number | null} [reading.limitsUpdatedAt] - When the limits were observed.
 * @param {string | null} [reading.plan] - The plan if supplied by the source.
 * @param {Date} now - The current time.
 * @returns {import('../../usage/model.js').ToolUsage | null} The usable parts of this reading.
 */
function geminiUsage({ session = null, limits: rawLimits, limitsUpdatedAt, plan = null }, now) {
  /** Gemini's ordinary quota windows. */
  const fiveHour = readLimit(rawLimits?.fiveHour)
  const sevenDay = readLimit(rawLimits?.sevenDay)

  if (!session && !fiveHour && !sevenDay) return null

  /** Expired windows remain visible as empty rings until Antigravity confirms a new reading. */
  const limits = { ...emptyLimits(), fiveHour: isLimitStale(fiveHour, now) ? null : fiveHour, sevenDay: isLimitStale(sevenDay, now) ? null : sevenDay }
  return { session, limits, limitsUpdatedAt: hasLimits(limits) ? dateOrNull(limitsUpdatedAt) : null, plan, access: null }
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
  const usage = geminiUsage({ ...quota, session: current?.session, plan: quota?.plan ?? current?.plan }, now)
  return usage ? { ...usage, canFetch: false, plan: isTied ? null : usage.plan } : null
}

export { geminiUsage, selectSnapshotUsage }
