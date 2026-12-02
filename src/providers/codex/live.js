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
 * Where the app server's requests go: a sender, and the Codex home folder it reads from.
 * @typedef {object} LiveTarget
 * @property {AppServerRequest} request - Sends a request to the app server.
 * @property {string} home - The Codex home folder, which names the account the status belongs to.
 */

/**
 * Keep the latest live status for display, reading it again every few minutes while it's wanted.
 *
 * The status belongs to the Codex home folder it was read from, and is dropped when the folder changes.
 * A read without the reset details keeps the last ones on display while the folder and the count are unchanged.
 * The kept details are for display only: using a reset reads its own status first.
 * @param {object} options - How to read, and what to tell.
 * @param {() => LiveTarget | null} options.getTarget - Gives the current target, or null while Codex is off.
 * @param {() => boolean} options.isWanted - Whether a timed read should run now, such as while the window has focus.
 * @param {(status: LiveStatus, home: string) => void} options.onChange - Called after each read that succeeds.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when a read starts or finishes.
 * @param {(message: string) => void} options.warn - Logs a new failure message once.
 * @param {number} [options.intervalMs] - How often to read, in milliseconds.
 * @returns {{ latest: () => LiveStatus | null, read: () => Promise<LiveStatus | null>, accept: (next: LiveStatus, home: string) => void, fail: (error: unknown) => void, dispose: () => void }} The poller.
 */
function createLivePoller({ getTarget, isWanted, onChange, onFetchingChange = () => {}, warn, intervalMs = 5 * 60_000 }) {
  /** The status on display, the home folder it belongs to, the last failure message, and the read in flight. */
  let status = null
  let statusHome = null
  let lastError = null
  let inFlight = null

  /**
   * Drop the status on display when it belongs to another home folder.
   * @param {string | null} home - The current home folder, or null while Codex is off.
   * @returns {void}
   */
  function syncHome(home) {
    if (home === statusHome) return

    status = null
    statusHome = home
  }

  /**
   * Show a status read for a home folder, unless the folder has changed since.
   * @param {LiveStatus} next - The status read.
   * @param {string} home - The home folder it was read from.
   * @returns {void}
   */
  function accept(next, home) {
    if (getTarget()?.home !== home) return

    syncHome(home)

    /** The resets on display. */
    const last = status?.resets ?? null

    /** Whether the read left out the details, and the ones on display still describe the same resets. */
    const keepsDetails = Boolean(next.resets && !next.resets.credits && next.resets.availableCount > 0 && last?.credits && last.availableCount === next.resets.availableCount)

    status = keepsDetails ? { ...next, resets: { ...next.resets, credits: last.credits } } : next
    lastError = null
    onChange(status, home)
  }

  /**
   * Log a failed read, once for each new message.
   * @param {unknown} error - The failure.
   * @returns {void}
   */
  function fail(error) {
    /** The failure's message. */
    const message = error instanceof Error ? error.message : String(error)
    if (message !== lastError) warn(`Couldn't read Codex usage resets: ${message}`)
    lastError = message
  }

  /**
   * Read the status now, sharing a read already in flight for the same home folder.
   * @returns {Promise<LiveStatus | null>} This read's status, or null when it fails or Codex is off.
   */
  function read() {
    /** Where the read goes, or null while Codex is off. */
    const target = getTarget()

    syncHome(target?.home ?? null)

    if (!target) return Promise.resolve(null)

    if (inFlight?.home === target.home) return inFlight.promise

    /** The read. */
    const promise = (async () => {
      try {
        /** The new status. */
        const next = await readLiveStatus(target.request)

        accept(next, target.home)

        return next
      } catch (error) {
        fail(error)
        return null
      }
    })().finally(() => {
      if (inFlight?.promise !== promise) return

      inFlight = null
      onFetchingChange(false)
    })

    inFlight = { home: target.home, promise }
    onFetchingChange(true)

    return promise
  }

  /** The timer that reads the status again. */
  const timer = setInterval(() => {
    if (isWanted()) void read()
  }, intervalMs)

  return {
    /**
     * The status on display for the current home folder.
     * @returns {LiveStatus | null} The status, or null before the first read, while Codex is off, or after the folder changed.
     */
    latest: () => (statusHome !== null && getTarget()?.home === statusHome ? status : null),
    read,
    accept,
    fail,

    /**
     * Stop reading.
     * @returns {void}
     */
    dispose: () => clearInterval(timer),
  }
}

export { consumeReset, createLivePoller, readLiveStatus }
