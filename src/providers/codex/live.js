/**
 * Codex live account status.
 * @file Read the account's current rate limits and usage resets from the Codex app server, and use a reset.
 */

import { isWaiting, nextBackoff } from '../../usage/backoff.js'
import { emptyLimits, finiteOrNull, hasLimits as hasAnyLimit, keepLimit, makeLimit } from '../../usage/model.js'
import { programReason } from '../../usage/reasons.js'
import { createSourceTracker, readClock } from '../../usage/sources.js'
import { AppServerError, invalidRequestCode } from './app-server.js'
import { consumeResetRequest, readRateLimitsRequest, resetOutcomes } from './protocol.js'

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
 * @property {boolean} [isKept] - Whether the resets were kept after an answer whose resets couldn't be read.
 * @property {Date | null} [readAt] - When the resets were read, on the copy a usage reading shows.
 */

/**
 * What the Codex app server says about the account. The limits and the resets come in one answer
 * but are judged apart, so each has its own read time: a part that can't be read keeps its last
 * value and that value's time, while a part that reads well replaces it.
 * @typedef {object} LiveStatus
 * @property {import('../../usage/model.js').Limits | null} limits - The current rate limits, or null when not reported.
 * @property {Date | null} limitsReadAt - When the limits were read, or null when no answer has given limits Statumo can read.
 * @property {ResetCredits | null} resets - The usage resets, or null when not reported.
 * @property {Date | null} resetsReadAt - When the resets were read, or null when no answer has given resets Statumo can read.
 * @property {Date} readAt - When the latest answer came.
 * @property {string | null} [account] - A fingerprint of the account the status belongs to, never its ID, or null when none is known. A status an older Statumo shared has none.
 * @property {string | null} [accountId] - The account the answer belongs to, when the backend supplies one. Only `readLiveStatus` gives it, for the reset command and the account tracker, and nothing keeps it.
 * @property {Map<string, string>} [creditStatuses] - The status of every reset the answer lists, such as `available` or `redeemed`, by its ID. Only `readLiveStatus` gives it, for the reset command.
 */

/**
 * Sends one request to the Codex app server.
 * @callback AppServerRequest
 * @param {string} method - The request's method.
 * @param {object} params - The request's parameters.
 * @returns {Promise<any>} The request's result.
 */

/**
 * What using a reset can come back with, as the protocol schema names them.
 * @typedef {import('./protocol.js').ResetOutcome} ResetOutcome
 */

/**
 * How old a live reading's part may be and still show, in milliseconds: the longest window, the
 * cut-off the logs' limits use too.
 * @type {number}
 */
const liveMaxAgeMs = 7 * 86_400_000

/**
 * Turn one bucket's rate limits into the 5-hour and 7-day windows, telling them apart by length. A
 * window without a length is skipped, as the schema allows, but one without `usedPercent`, which the
 * schema requires, means the answer changed shape.
 * @param {any} snapshot - The bucket's rate limits.
 * @returns {import('../../usage/model.js').Limits | null | undefined} The windows, null when neither is reported, or undefined when they can't be read.
 */
function toWindows(snapshot) {
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) return undefined

  /** The windows found so far. */
  const limits = emptyLimits()

  for (const window of [snapshot.primary, snapshot.secondary]) {
    if (window === undefined || window === null) continue
    if (finiteOrNull(window?.usedPercent) === null) return undefined

    /** The window's length in minutes. */
    const minutes = finiteOrNull(window.windowDurationMins)
    if (minutes === null) continue

    /** When the window resets, from epoch seconds. */
    const resetsAt = Number.isFinite(window.resetsAt) ? new Date(window.resetsAt * 1000) : null
    limits[minutes <= 24 * 60 ? 'fiveHour' : 'sevenDay'] ??= makeLimit(window.usedPercent, resetsAt)
  }

  return limits.fiveHour || limits.sevenDay ? limits : null
}

/**
 * Read Codex's own rate limits from an answer: the `codex` bucket of `rateLimitsByLimitId` first,
 * then `rateLimits`, the schema's backward-compatible single-bucket view. The app server fills that
 * view from the first bucket when none is named `codex`, so one naming another bucket is an empty
 * reading.
 * @param {any} result - The app server's answer.
 * @returns {import('../../usage/model.js').Limits | null | undefined} The windows, null when none is reported, or undefined when the answer has neither view or a window can't be read.
 */
function toLiveLimits(result) {
  /** The `codex` bucket of the multi-bucket view. */
  const bucket = result.rateLimitsByLimitId?.codex

  if (bucket !== undefined && bucket !== null) return toWindows(bucket)

  /** The single-bucket view. */
  const single = result.rateLimits

  if (single === undefined || single === null) return undefined

  if (single.limitId !== undefined && single.limitId !== null && single.limitId !== 'codex') return null

  return toWindows(single)
}

/**
 * Turn the app server's reset credits into the resets that can be used, soonest to expire first.
 * The app server sends only the count when it couldn't fetch the details, such as on a slow connection.
 * @param {any} summary - The result's `rateLimitResetCredits`.
 * @returns {ResetCredits | null | undefined} The resets, null when not reported, or undefined when the summary lacks its count.
 */
function toResetCredits(summary) {
  if (summary === undefined || summary === null) return null

  /** How many resets the account has. */
  const availableCount = finiteOrNull(summary?.availableCount)

  if (availableCount === null) return undefined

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
 * Give the status of every reset a summary lists, available or not, so the reset command can tell
 * a reset that went through, `redeemed`, or one still in progress, `redeeming`.
 * @param {any} summary - The result's `rateLimitResetCredits`.
 * @returns {Map<string, string>} Each listed reset's status by its ID, `available` when it names none.
 */
function toCreditStatuses(summary) {
  /** The statuses found. */
  const statuses = new Map()

  if (!Array.isArray(summary?.credits)) return statuses

  for (const credit of summary.credits) {
    if (typeof credit?.id === 'string' && credit.id) statuses.set(credit.id, typeof credit.status === 'string' ? credit.status : 'available')
  }

  return statuses
}

/**
 * Whether a refusal comes from an account that has no ChatGPT limits at all: an API-key sign-in, or a
 * provider whose usage the app server can't read. Codex refuses those with the same code as no
 * sign-in and an unknown method, so the code alone never decides.
 * @param {unknown} error - What the request threw.
 * @param {(() => Promise<'subscription' | 'api' | null>) | null} readAccess - Reads how Codex signs in, from its sign-in file.
 * @returns {Promise<boolean>} True for an account with no limits to report.
 */
async function hasNoLimits(error, readAccess) {
  if (!(error instanceof AppServerError) || error.code !== invalidRequestCode) return false

  if (error.data?.reason === 'usageUnavailable') return true

  return (await readAccess?.().catch(() => null)) === 'api'
}

/**
 * Read the account's current rate limits and usage resets. A part whose shape can't be read comes
 * back as null with no read time, so the poller keeps its last value. An account with no ChatGPT
 * limits comes back as an answer with neither part. The answer's account ID and the status of every
 * listed reset come back too, for the reset command.
 * @param {AppServerRequest} request - Sends a request to the app server.
 * @param {Date} [now] - The time the status is dated by.
 * @param {(() => Promise<'subscription' | 'api' | null>) | null} [readAccess] - Reads how Codex signs in, to tell an API-key sign-in's refusal from a failure.
 * @returns {Promise<LiveStatus>} The status.
 * @throws {unknown} What the request threw, when it failed for any other reason.
 */
async function readLiveStatus(request, now = new Date(), readAccess = null) {
  /** The app server's answer. */
  let result

  try {
    result = await request(readRateLimitsRequest.method, readRateLimitsRequest.params())
  } catch (error) {
    if (await hasNoLimits(error, readAccess)) return { limits: null, limitsReadAt: now, resets: null, resetsReadAt: now, readAt: now, accountId: null, creditStatuses: new Map() }

    throw error
  }

  /** Whether the answer is an object at all, and its two parts. */
  const isObject = typeof result === 'object' && result !== null && !Array.isArray(result)
  const limits = isObject ? toLiveLimits(result) : undefined
  const resets = isObject ? toResetCredits(result.rateLimitResetCredits) : undefined

  return {
    limits: limits ?? null,
    limitsReadAt: limits === undefined ? null : now,
    resets: resets ?? null,
    resetsReadAt: resets === undefined ? null : now,
    readAt: now,
    accountId: isObject && typeof result.accountId === 'string' && result.accountId ? result.accountId : null,
    creditStatuses: isObject ? toCreditStatuses(result.rateLimitResetCredits) : new Map(),
  }
}

/**
 * Give a time to compare, counting a missing one as never.
 * @param {Date | null | undefined} time - A time.
 * @returns {number} The time in epoch milliseconds, or -Infinity when there's none.
 */
function timeOf(time) {
  return time?.getTime() ?? -Infinity
}

/**
 * Merge two statuses part by part, each part taking the newer of the two by its own read time, so
 * one window's kept, older limits never replace another window's newer ones because its resets are
 * newer. Two statuses for different accounts don't mix: the newer answer wins whole.
 * @param {LiveStatus | null} first - One status.
 * @param {LiveStatus | null} second - The other, which wins a tie.
 * @returns {LiveStatus | null} The merged status, or null when there's neither.
 */
function mergeLiveStatus(first, second) {
  if (!first || !second) return second ?? first ?? null

  if (first.account && second.account && first.account !== second.account) return timeOf(second.readAt) >= timeOf(first.readAt) ? second : first

  /** Which status each part comes from. */
  const limitsFrom = timeOf(second.limitsReadAt) >= timeOf(first.limitsReadAt) ? second : first
  const resetsFrom = timeOf(second.resetsReadAt) >= timeOf(first.resetsReadAt) ? second : first

  return {
    limits: limitsFrom.limits,
    limitsReadAt: limitsFrom.limitsReadAt,
    resets: resetsFrom.resets,
    resetsReadAt: resetsFrom.resetsReadAt,
    readAt: timeOf(second.readAt) >= timeOf(first.readAt) ? second.readAt : first.readAt,
    account: second.account ?? first.account ?? null,
  }
}

/**
 * Keep only what a status says of the signed-in account: nothing when it names another account, and
 * no part read before the last sign-in change. A status that names no account, as an older Statumo
 * shares it, is judged by its read times alone.
 * @param {LiveStatus | null} status - The status.
 * @param {import('./account.js').SignInIdentity} signIn - The current account and when the last sign-in change was noticed.
 * @returns {LiveStatus | null} The status, without the parts that may be another account's, or null when none is left.
 */
function forSignIn(status, { current, changedAt }) {
  if (!status || (status.account && current && status.account !== current)) return null

  /** When the last change was noticed, and which parts were read since. */
  const since = changedAt?.getTime() ?? -Infinity
  const hasLimits = timeOf(status.limitsReadAt) >= since
  const hasResets = timeOf(status.resetsReadAt) >= since

  if (hasLimits && hasResets) return status

  if (!hasLimits && !hasResets) return null

  return {
    ...status,
    limits: hasLimits ? status.limits : null,
    limitsReadAt: hasLimits ? status.limitsReadAt : null,
    resets: hasResets ? status.resets : null,
    resetsReadAt: hasResets ? status.resetsReadAt : null,
  }
}

/**
 * Whether a part's read time is recent enough to show: no older than the 7-day cut-off.
 * @param {Date | null | undefined} readAt - When the part was read.
 * @param {Date} now - The current time.
 * @returns {boolean} True when the part can show.
 */
function isLiveRecent(readAt, now) {
  return Boolean(readAt) && now.getTime() - readAt.getTime() <= liveMaxAgeMs
}

/**
 * Give the resets a usage reading shows: none once their reading is older than the 7-day cut-off,
 * and without a reset whose expiry has passed, with the count lowered to match. The copy carries
 * when the resets were read.
 * @param {ResetCredits | null | undefined} resets - The resets.
 * @param {Date | null | undefined} readAt - When they were read.
 * @param {Date} now - The current time.
 * @returns {ResetCredits | null} The resets to show, or null.
 */
function currentResets(resets, readAt, now) {
  if (!resets || !isLiveRecent(readAt, now)) return null

  if (!resets.credits) return { ...resets, readAt }

  /** The resets that haven't expired. */
  const credits = resets.credits.filter(credit => !credit.expiresAt || credit.expiresAt.getTime() > now.getTime())

  return { ...resets, availableCount: Math.max(0, resets.availableCount - (resets.credits.length - credits.length)), credits, readAt }
}

/**
 * Send one request to use a usage reset. The same key identifies one attempt, so sending it again
 * for the same reset can't use a second one.
 * @param {AppServerRequest} request - Sends a request to the app server.
 * @param {string} creditId - The reset's id.
 * @param {string} idempotencyKey - The attempt's key.
 * @returns {Promise<ResetOutcome | null>} What happened, or null for an answer whose outcome the schema doesn't name, which settles nothing.
 * @throws {unknown} What the request threw.
 */
async function consumeReset(request, creditId, idempotencyKey) {
  /** The app server's answer. */
  const result = await request(consumeResetRequest.method, consumeResetRequest.params(creditId, idempotencyKey))

  /** What happened. */
  const outcome = result?.outcome
  return resetOutcomes.includes(outcome) ? outcome : null
}

/**
 * Where the app server's requests go: a sender, and the Codex home folder it reads from.
 * @typedef {object} LiveTarget
 * @property {AppServerRequest} request - Sends a request to the app server.
 * @property {string} home - The Codex home folder, which names the account the status belongs to.
 * @property {() => Promise<'subscription' | 'api' | null>} [readAccess] - Reads how Codex signs in, from the home folder's sign-in file.
 * @property {() => Promise<string | null>} [identify] - Gives the fingerprint of the account the account tracker holds as current, before a read begins.
 * @property {(before: string | null, accountId: string | null | undefined, readAt: Date) => Promise<import('./account.js').AnswerVerdict>} [admit] - Decides whether an answer can show, by the account it names and the one current before its read began.
 */

/**
 * Why each part of the live status failed in the last read, or null for one that didn't.
 * @typedef {object} LiveFailures
 * @property {import('../../usage/reasons.js').ReasonCode | null} limits - The rate limits.
 * @property {import('../../usage/reasons.js').ReasonCode | null} resets - The usage resets.
 */

/**
 * The longest part of a failure's text the log keeps, since an app server error can run to several
 * kilobytes, as the one for an unknown method, which lists every method the server knows.
 * @type {number}
 */
const loggedTextLength = 300

/**
 * Shorten a failure's text to one line the log can show.
 * @param {string} text - The text.
 * @returns {string} The text on one line, cut short with an ellipsis when it's long.
 */
function logText(text) {
  /** The text on one line. */
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > loggedTextLength ? `${line.slice(0, loggedTextLength)}…` : line
}

/**
 * Give the reason code for a failed read.
 * @param {unknown} error - What the read threw.
 * @returns {import('../../usage/reasons.js').ReasonCode} The app server client's reason, or the launcher's, or `unexpected`.
 */
function liveReason(error) {
  return error instanceof AppServerError ? error.reason : programReason(error)
}

/**
 * Where the app server's wait after failures is kept for each Codex home, so every window waits.
 * @typedef {object} LiveWaits
 * @property {(home: string) => Promise<import('../../usage/backoff.js').Backoff | null>} read - Reads a home's wait, or null when it doesn't wait.
 * @property {(home: string, backoff: import('../../usage/backoff.js').Backoff | null) => Promise<void>} write - Saves a home's wait, or forgets it with null.
 */

/**
 * Keep waits in memory, for a poller with nowhere to share them.
 * @returns {LiveWaits} The waits.
 */
function memoryWaits() {
  /** Each home's wait. */
  const waits = new Map()

  return {
    /**
     * Read a home's wait.
     * @param {string} home - The Codex home folder.
     * @returns {Promise<import('../../usage/backoff.js').Backoff | null>} The wait, or null.
     */
    read: async home => waits.get(home) ?? null,

    /**
     * Save a home's wait, or forget it.
     * @param {string} home - The Codex home folder.
     * @param {import('../../usage/backoff.js').Backoff | null} backoff - The wait, or null.
     * @returns {Promise<void>} Resolves once saved.
     */
    write: async (home, backoff) => {
      if (backoff) waits.set(home, backoff)
      else waits.delete(home)
    },
  }
}

/**
 * Keep the latest live status for display, reading it again every few minutes while it's wanted.
 *
 * The status belongs to the Codex home folder it was read from, and is dropped when the folder changes.
 * A part of an answer that can't be read keeps the last value of that part, marked as kept, with its
 * own read time, while the other part still replaces its value.
 * A read without the reset details keeps the last ones on display while the folder and the count are unchanged.
 * The kept details are for display only: using a reset reads its own status first.
 *
 * While the app server keeps failing, the timer's reads and the reads on focus wait longer: each
 * failure after the first doubles the wait, up to an hour. A read the user asks for always runs, and
 * its outcome counts like any other. A Codex program that isn't found keeps the normal wait.
 * @param {object} options - How to read, and what to tell.
 * @param {() => LiveTarget | null} options.getTarget - Gives the current target, or null while Codex is off.
 * @param {() => boolean} options.isWanted - Whether a timed read should run now, such as while the window has focus.
 * @param {(status: LiveStatus, home: string) => void} options.onChange - Called after each read that the app server answers.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when a read starts or finishes.
 * @param {(message: string) => void} options.warn - Logs an answer in a shape Statumo can't read, once.
 * @param {(message: string) => void} [options.debug] - Logs a failed read once, with its own text, which can hold paths or the app server's messages. The refresh loop logs the failure's reason code.
 * @param {number} [options.intervalMs] - How often to read, in milliseconds.
 * @param {() => number} [options.clock] - Reads a clock that only moves forward, in milliseconds, which times each read.
 * @param {LiveWaits} [options.waits] - Where the wait after failures is kept for each home, by default in memory.
 * @param {() => Date} [options.now] - Gives the current time for each read and wait, which tests move.
 * @param {() => number} [options.random] - Gives the random part of a lengthened wait, from 0 up to 1, which tests fix.
 * @returns {{ latest: () => LiveStatus | null, read: (how?: { isAutomatic?: boolean }) => Promise<LiveStatus | null>, receive: (next: LiveStatus, target: LiveTarget, before: string | null, durationMs?: number | null) => Promise<boolean>, accept: (next: LiveStatus, home: string, durationMs?: number | null) => void, fail: (error: unknown, attemptedAt?: Date, durationMs?: number | null, home?: string | null) => void, failures: () => LiveFailures, sources: () => import('../../usage/sources.js').SourceState[], settled: () => Promise<void>, dispose: () => void }} The poller.
 */
function createLivePoller({ getTarget, isWanted, onChange, onFetchingChange = () => {}, warn, debug = () => {}, intervalMs = 5 * 60_000, clock = readClock, waits = memoryWaits(), now: currentTime = () => new Date(), random = Math.random }) {
  /** The status on display, the home folder it belongs to, the last failure logged, and the read in flight. */
  let status = null
  let statusHome = null
  let lastError = null
  let inFlight = null

  /**
   * Why each part failed in the last read.
   * @type {LiveFailures}
   */
  let lastFailures = { limits: null, resets: null }

  /** Each part's last attempt, success, reading, and failure, as `appServerLimits` and `appServerResets`. */
  const tracker = createSourceTracker(['appServerLimits', 'appServerResets'])

  /** The wait last read or saved, and the home it belongs to, and the saves in order. */
  let lastWait = { home: null, backoff: null }
  let waitWrites = Promise.resolve()

  /**
   * Save a home's wait after a read: longer after a failure that counts, and the normal one after
   * anything else. The count goes on from the wait saved by any window.
   * @param {string | null | undefined} home - The Codex home folder the read went to.
   * @param {Date} at - When the read began.
   * @param {import('../../usage/reasons.js').ReasonCode | null} reason - Why it failed, or null when it didn't.
   * @returns {void}
   */
  function recordWait(home, at, reason) {
    if (!home) return

    waitWrites = waitWrites
      .then(async () => {
        /** The wait after this read. */
        const backoff = nextBackoff(await waits.read(home), at, reason, intervalMs, random)

        lastWait = { home, backoff }
        await waits.write(home, backoff)
      })
      .catch(error => {
        warn('Couldn\'t save how long to wait before reading Codex\'s live usage again.')
        debug(`Couldn't save the wait before reading Codex's live usage again: ${error instanceof Error ? error.message : String(error)}`)
      })
  }

  /**
   * Whether a home's automatic reads wait after failures, by the wait any window saved.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<boolean>} True while they wait.
   */
  async function waitsFor(home) {
    await waitWrites

    /** The saved wait. */
    const backoff = await waits.read(home).catch(() => null)

    lastWait = { home, backoff }

    return isWaiting(backoff, currentTime())
  }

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
   * Log a failure once, until a different failure or a good read.
   * @param {string | null} key - What tells the failure apart from others, or null after a good read.
   * @param {string} [message] - The line to log.
   * @param {(message: string) => void} [level] - Where to log it: a warning, or the debug level for text that can hold paths or the app server's messages.
   * @returns {void}
   */
  function report(key, message, level = warn) {
    if (key !== null && key !== lastError) level(message)
    lastError = key
  }

  /**
   * Show a status read for a home folder, unless the folder has changed since. A part the answer
   * couldn't give keeps its last value, marked as kept, unless the status on display belongs to
   * another account.
   * @param {LiveStatus} next - The status read, with the account it belongs to.
   * @param {string} home - The home folder it was read from.
   * @param {number | null} [durationMs] - How long the read took, in milliseconds, or null when it wasn't timed.
   * @returns {void}
   */
  function accept(next, home, durationMs = null) {
    if (getTarget()?.home !== home) return

    syncHome(home)

    // What was kept for the previous account counts for nothing after a sign-in change.
    if (status?.account && next.account && status.account !== next.account) status = null

    /** The resets on display, and whether each part of the answer could be read. */
    const last = status?.resets ?? null
    const hasLimits = Boolean(next.limitsReadAt)
    const hasResets = Boolean(next.resetsReadAt)

    /** Whether the read left out the details, and the ones on display still describe the same resets. */
    const keepsDetails = Boolean(hasResets && next.resets && !next.resets.credits && next.resets.availableCount > 0 && last?.credits && last.availableCount === next.resets.availableCount)

    /** The limits kept from the last status, marked as kept with the time they were read. */
    const keptLimits = status?.limits && {
      ...status.limits,
      fiveHour: keepLimit(status.limits.fiveHour, status.limitsReadAt),
      sevenDay: keepLimit(status.limits.sevenDay, status.limitsReadAt),
    }

    status = {
      limits: hasLimits ? next.limits : (keptLimits ?? null),
      limitsReadAt: hasLimits ? next.limitsReadAt : (status?.limitsReadAt ?? null),
      resets: hasResets ? (keepsDetails ? { ...next.resets, credits: last.credits } : next.resets) : (last && { ...last, isKept: true }),
      resetsReadAt: hasResets ? next.resetsReadAt : (status?.resetsReadAt ?? null),
      readAt: next.readAt,
      account: next.account ?? null,
    }

    lastFailures = { limits: hasLimits ? null : 'invalidResponse', resets: hasResets ? null : 'invalidResponse' }
    tracker.record('appServerLimits', next.readAt, { reason: lastFailures.limits, hasReading: Boolean(next.limits && hasAnyLimit(next.limits)), durationMs })
    tracker.record('appServerResets', next.readAt, { reason: lastFailures.resets, hasReading: Boolean(next.resets), durationMs })

    // An answer counts as a failure only when neither part can be read.
    recordWait(home, next.readAt, hasLimits || hasResets ? null : 'invalidResponse')

    /** Which parts couldn't be read, those of them with a value kept from an earlier read, and the rest. */
    const unread = [!hasLimits && 'limits', !hasResets && 'usage resets'].filter(Boolean)
    const kept = [!hasLimits && keptLimits && 'limits', !hasResets && last && 'usage resets'].filter(Boolean)
    const none = unread.filter(part => !kept.includes(part))

    /** What Statumo does about each part it couldn't read. */
    const outcomes = [kept.length && `keeps the last ${kept.join(' and ')} it read`, none.length && `shows no ${none.join(' or ')} from the app server`].filter(Boolean)

    report(unread.length ? `shape:${unread.join()}` : null, `Codex answered with ${unread.join(' and ')} in a shape Statumo can't read, so it ${outcomes.join(' and ')}.`)
    onChange(status, home)
  }

  /**
   * Take an answer: drop it when it names another account than the one current before its read
   * began, and otherwise show it with the account it belongs to. A dropped answer isn't a failure.
   * @param {LiveStatus} next - The status read.
   * @param {LiveTarget} target - Where it was read.
   * @param {string | null} before - The current account's fingerprint when the read began.
   * @param {number | null} [durationMs] - How long the read took, in milliseconds, or null when it wasn't timed.
   * @returns {Promise<boolean>} Whether the answer shows.
   */
  async function receive(next, target, before, durationMs = null) {
    /** What the account tracker decided. */
    const verdict = target.admit ? await target.admit(before, next.accountId, next.readAt) : { isAdmitted: true, account: null }

    if (!verdict.isAdmitted) {
      recordWait(target.home, next.readAt, null)
      report('account', 'Codex answered for another account than the one signed in, so Statumo set the answer aside until the sign-in settles.')

      return false
    }

    accept({ ...next, account: verdict.account }, target.home, durationMs)

    return true
  }

  /**
   * Log a failed read, once for each new failure, and keep its reason code for both parts.
   * @param {unknown} error - The failure.
   * @param {Date} [attemptedAt] - When the read that failed began.
   * @param {number | null} [durationMs] - How long the read took, in milliseconds, or null when it wasn't timed.
   * @param {string | null} [home] - The Codex home folder the read went to, by default the current one.
   * @returns {void}
   */
  function fail(error, attemptedAt = currentTime(), durationMs = null, home = getTarget()?.home ?? null) {
    /** The failure's reason code and text. */
    const reason = liveReason(error)
    const text = error instanceof Error ? error.message : String(error)

    lastFailures = { limits: reason, resets: reason }
    tracker.record('appServerLimits', attemptedAt, { reason, durationMs })
    tracker.record('appServerResets', attemptedAt, { reason, durationMs })
    recordWait(home, attemptedAt, reason)
    report(`${reason}:${text}`, `Couldn't read Codex's live usage (${reason}): ${logText(text)}`, debug)
  }

  /**
   * Read the status now, sharing a read already in flight for the same home folder. An automatic
   * read, from the timer or on focus, doesn't run while the home waits after failures.
   * @param {object} [how] - What started the read.
   * @param {boolean} [how.isAutomatic] - Whether the timer or a focus started it, rather than the user.
   * @returns {Promise<LiveStatus | null>} This read's status, or null when it fails, waits, or Codex is off.
   */
  function read({ isAutomatic = false } = {}) {
    /** Where the read goes, or null while Codex is off. */
    const target = getTarget()

    syncHome(target?.home ?? null)

    if (!target) return Promise.resolve(null)

    if (inFlight?.home === target.home) return inFlight.promise

    if (!isAutomatic) return start(target)

    return waitsFor(target.home).then(waiting => {
      if (waiting || getTarget()?.home !== target.home) return null
      return inFlight?.home === target.home ? inFlight.promise : start(target)
    })
  }

  /**
   * Start a read for a target.
   * @param {LiveTarget} target - Where the read goes.
   * @returns {Promise<LiveStatus | null>} This read's status, or null when it fails.
   */
  function start(target) {
    /** When the read began, by the wall clock and on the poller's clock. */
    const startedAt = currentTime()
    const startedAtMs = clock()

    /** The read. */
    const promise = (async () => {
      try {
        /** The current account before the read, and the new status. */
        const before = await target.identify?.() ?? null
        const next = await readLiveStatus(target.request, startedAt, target.readAccess)

        return await receive(next, target, before, clock() - startedAtMs) ? next : null
      } catch (error) {
        fail(error, startedAt, clock() - startedAtMs, target.home)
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
    if (isWanted()) void read({ isAutomatic: true })
  }, intervalMs)

  return {
    /**
     * The status on display for the current home folder.
     * @returns {LiveStatus | null} The status, or null before the first read, while Codex is off, or after the folder changed.
     */
    latest: () => (statusHome !== null && getTarget()?.home === statusHome ? status : null),
    read,
    receive,
    accept,
    fail,

    /**
     * Give why each part failed in the last read.
     * @returns {LiveFailures} Each part's reason code, or null for one that didn't fail.
     */
    failures: () => ({ ...lastFailures }),

    /**
     * List each part's last attempt, success, reading, and failure, and when the next automatic read
     * is due while the current home waits after failures. An answer with no limits, as for an
     * API-key sign-in, succeeds and gives no reading.
     * @returns {import('../../usage/sources.js').SourceState[]} The states of `appServerLimits` and `appServerResets`.
     */
    sources: () => {
      /** When the next automatic read is due, by the wait last read or saved for the current home. */
      const nextAttemptAt = lastWait.home === getTarget()?.home && isWaiting(lastWait.backoff, currentTime()) ? new Date(lastWait.backoff.nextAt) : null

      return tracker.list().map(state => ({ ...state, nextAttemptAt }))
    },

    /**
     * Wait until every wait after failures is saved.
     * @returns {Promise<void>} Resolves once saved.
     */
    settled: () => waitWrites,

    /**
     * Stop reading.
     * @returns {void}
     */
    dispose: () => clearInterval(timer),
  }
}

export { consumeReset, createLivePoller, currentResets, forSignIn, isLiveRecent, liveMaxAgeMs, mergeLiveStatus, readLiveStatus }
