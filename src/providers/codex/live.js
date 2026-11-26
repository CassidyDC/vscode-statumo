/**
 * Codex live account status.
 * @file Read the account's current rate limits and usage resets from the Codex app server, and use a reset.
 */

import crypto from 'node:crypto'
import { emptyLimits, finiteOrNull, makeLimit } from '../../usage/model.js'

/**
 * One usage reset the account can use.
 * @typedef {object} ResetCredit
 * @property {string} id - The reset's id, which using it needs.
 * @property {string} title - What the reset resets, such as `Full reset (Weekly + 5 hr)`.
 * @property {Date | null} expiresAt - When the reset expires, if it does.
 */

/**
 * The account's usage resets.
 * @typedef {object} ResetCredits
 * @property {number} availableCount - How many resets the account has.
 * @property {ResetCredit[] | null} credits - The resets, soonest to expire first, or null when the app server left out their details.
 */

/**
 * What the Codex app server says about the account right now.
 * @typedef {object} LiveStatus
 * @property {import('../../usage/model.js').Limits | null} limits - The current rate limits, or null when not reported.
 * @property {ResetCredits | null} resets - The usage resets, or null when not reported.
 * @property {Date} readAt - When the status was read.
 */

/**
 * Sends one request to the Codex app server.
 * @callback AppServerRequest
 * @param {string} method - The request's method.
 * @param {object} params - The request's parameters.
 * @returns {Promise<any>} The request's result.
 */

/**
 * What using a reset can come back with, and the message each shows.
 * @type {Record<string, string>}
 */
const consumeMessages = {
  reset: 'Your Codex usage limits were reset.',
  nothingToReset: 'Your Codex usage doesn’t need a reset right now, so the reset wasn’t used.',
  noCredit: 'No Codex usage resets are available.',
  alreadyRedeemed: 'That Codex usage reset was already used.',
}

/**
 * Turn the app server's rate limits into the 5-hour and 7-day windows, telling them apart by length.
 * @param {any} rateLimits - The result's `rateLimits`.
 * @returns {import('../../usage/model.js').Limits | null} The windows, or null when neither is reported.
 */
function toLiveLimits(rateLimits) {
  /** The windows found so far. */
  const limits = emptyLimits()

  for (const window of [rateLimits?.primary, rateLimits?.secondary]) {
    /** The window's length in minutes. */
    const minutes = finiteOrNull(window?.windowDurationMins)
    if (minutes === null) continue

    /** When the window resets, from epoch seconds. */
    const resetsAt = Number.isFinite(window.resetsAt) ? new Date(window.resetsAt * 1000) : null
    limits[minutes <= 24 * 60 ? 'fiveHour' : 'sevenDay'] ??= makeLimit(window.usedPercent, resetsAt)
  }

  return limits.fiveHour || limits.sevenDay ? limits : null
}

/**
 * Turn the app server's reset credits into the resets that can be used, soonest to expire first.
 * The app server sends only the count when it couldn't fetch the details, such as on a slow connection.
 * @param {any} summary - The result's `rateLimitResetCredits`.
 * @returns {ResetCredits | null} The resets, or null when not reported.
 */
function toResetCredits(summary) {
  /** How many resets the account has. */
  const availableCount = finiteOrNull(summary?.availableCount)

  if (availableCount === null) return null

  if (!Array.isArray(summary.credits)) return { availableCount, credits: null }

  /** The resets that can still be used. */
  const credits = summary.credits
    .filter(credit => typeof credit?.id === 'string' && credit.id && (credit.status ?? 'available') === 'available')
    .map(credit => ({
      id: credit.id,
      title: typeof credit.title === 'string' && credit.title ? credit.title : 'Usage reset',
      expiresAt: Number.isFinite(credit.expiresAt) ? new Date(credit.expiresAt * 1000) : null,
    }))
    .sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity))
  return { availableCount, credits }
}

/**
 * Read the account's current rate limits and usage resets.
 * @param {AppServerRequest} request - Sends a request to the app server.
 * @param {Date} [now] - The time the status is dated by.
 * @returns {Promise<LiveStatus>} The status.
 */
async function readLiveStatus(request, now = new Date()) {
  /** The app server's answer. */
  const result = await request('account/rateLimits/read', { excludeResetCreditDetails: false })

  return {
    limits: toLiveLimits(result?.rateLimits),
    resets: toResetCredits(result?.rateLimitResetCredits),
    readAt: now,
  }
}

/**
 * Use one usage reset.
 * @param {AppServerRequest} request - Sends a request to the app server.
 * @param {string} creditId - The reset's id.
 * @returns {Promise<{ outcome: string, message: string }>} What happened, and a message that says so.
 */
async function consumeReset(request, creditId) {
  /** The app server's answer. */
  const result = await request('account/rateLimitResetCredit/consume', { creditId, idempotencyKey: crypto.randomUUID() })

  /** What happened. */
  const outcome = String(result?.outcome ?? result?.code ?? 'unknown')
  return { outcome, message: consumeMessages[outcome] ?? `Codex answered the reset with “${outcome}”.` }
}

/**
 * Keep the latest live status, reading it again every few minutes while it's wanted.
 * @param {object} options - How to read, and what to tell.
 * @param {() => AppServerRequest | null} options.getRequest - Gives the current request sender, or null while Codex is off.
 * @param {() => boolean} options.isWanted - Whether a timed read should run now, such as while the window has focus.
 * @param {() => void} options.onChange - Called after each read that succeeds.
 * @param {(message: string) => void} options.warn - Logs a new failure message once.
 * @param {number} [options.intervalMs] - How often to read, in milliseconds.
 * @returns {{ latest: () => LiveStatus | null, read: () => Promise<LiveStatus | null>, dispose: () => void }} The poller.
 */
function createLivePoller({ getRequest, isWanted, onChange, warn, intervalMs = 5 * 60_000 }) {
  /** The latest status, the last failure message, and the read in flight. */
  let status = null
  let lastError = null
  let inFlight = null

  /**
   * Read the status now, sharing a read already in flight.
   * @returns {Promise<LiveStatus | null>} The latest status, or null when it can't be read.
   */
  function read() {
    inFlight ??= (async () => {
      /** The request sender, or null while Codex is off. */
      const request = getRequest()

      if (!request) {
        status = null
        return null
      }

      try {
        /** The new status, and the last reset details read. */
        const next = await readLiveStatus(request)
        const lastCredits = status?.resets?.credits ?? null

        // A read without the details keeps the last ones, while the account still has resets.
        if (next.resets && !next.resets.credits && lastCredits && next.resets.availableCount > 0) {
          next.resets = { ...next.resets, credits: lastCredits }
        }

        status = next
        lastError = null
        onChange()
      } catch (error) {
        /** The failure's message. */
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastError) warn(`Couldn't read Codex usage resets: ${message}`)
        lastError = message
      }

      return status
    })().finally(() => {
      inFlight = null
    })

    return inFlight
  }

  /** The timer that reads the status again. */
  const timer = setInterval(() => {
    if (isWanted()) void read()
  }, intervalMs)

  return {
    /**
     * The latest status.
     * @returns {LiveStatus | null} The status, or null before the first read.
     */
    latest: () => status,
    read,

    /**
     * Stop reading.
     * @returns {void}
     */
    dispose: () => clearInterval(timer),
  }
}

export { consumeReset, createLivePoller, readLiveStatus, toLiveLimits, toResetCredits }
