/**
 * Codex log scanning.
 * @file Fold the token count events of a Codex session log into its latest context use and the `codex`
 * bucket's rate limits, counting a usage-limit error after the latest limits as the fullest window running out.
 */

import { parseJson } from '../../files/files.js'
import { createTailScanner } from '../../files/tail-scan.js'
import { dateOrNull, emptyLimits, finiteOrNull, hasLimits, makeLimit } from '../../usage/model.js'
import { recordShape } from '../../usage/reasons.js'

/**
 * Bytes read from the end of a log on its first scan.
 * @type {number}
 */
const tailLength = 1024 * 1024

/**
 * The most bytes a first scan reads looking for context use.
 * @type {number}
 */
const maxTailLength = 4 * 1024 * 1024

/**
 * What a log's latest token counts said.
 * @typedef {object} LogScan
 * @property {import('../../usage/model.js').ContextReading | null} context - The latest context use.
 * @property {import('../../usage/model.js').Limits | null} limits - The latest rate limits.
 * @property {Date | null} limitsAt - When those limits were reported.
 * @property {string | null} plan - The plan those limits came with.
 * @property {'working' | 'idle' | null} activity - Whether the latest turn had started without ending, or null before any turn.
 * @property {unknown} bucket - The limit bucket the latest token count names in `limit_id`, such as `codex`, or null when it names none or there's none yet.
 * @property {'invalidResponse' | null} limitsReason - `invalidResponse` when the latest `codex` rate limits had a shape Statumo can't read, so the limits are the ones before them.
 */

/**
 * A log's scan before any line is read.
 * @type {LogScan}
 */
const emptyScan = Object.freeze({ context: null, limits: null, limitsAt: null, plan: null, activity: null, bucket: null, limitsReason: null })

/**
 * The keys a token count's `rate_limits` holds its windows in.
 * @type {readonly string[]}
 */
const windowKeys = Object.freeze(['primary', 'secondary'])

/**
 * Read the limit bucket a token count's rate limits belong to.
 * @param {any} rateLimits - The event's `rate_limits`.
 * @returns {unknown} The bucket's `limit_id`, such as `codex` or `premium`, or null when it names none.
 */
function readBucket(rateLimits) {
  return rateLimits && typeof rateLimits === 'object' ? (rateLimits.limit_id ?? null) : null
}

/**
 * Whether a bucket is the one whose limits Codex shows: `codex`, or none named, as in logs from a
 * Codex too old to name it. Another bucket, such as a per-model `premium` one, has its own limits.
 * @param {unknown} bucket - The bucket's `limit_id`, or null.
 * @returns {boolean} True for the `codex` bucket or none.
 */
function isCodexBucket(bucket) {
  return bucket === null || bucket === 'codex'
}

/**
 * Whether a token count's rate limits have a shape Statumo can't read: an object with neither a
 * `primary` nor a `secondary` key, or with a window that has no `used_percent`. Both keys present and
 * null is an empty reading, which a bucket without windows reports.
 * @param {any} rateLimits - The event's `rate_limits`.
 * @returns {boolean} True when the shape changed.
 */
function isChangedShape(rateLimits) {
  /** Whether the record is empty, holds a known key, or changed shape. */
  const shape = recordShape(rateLimits, windowKeys)

  if (shape !== 'known') return shape === 'changed'

  return windowKeys.some(key => {
    /** The window. */
    const window = rateLimits[key]
    return window !== null && window !== undefined && (typeof window !== 'object' || !Object.hasOwn(window, 'used_percent'))
  })
}

/**
 * Turn a token count event's rate limits into the 5-hour and 7-day windows, telling them apart
 * by their length. A window that doesn't give its length is skipped.
 * @param {any} rateLimits - The event's `rate_limits`.
 * @returns {import('../../usage/model.js').Limits} The windows.
 */
function toLimits(rateLimits) {
  /** The windows found so far. */
  const limits = emptyLimits()

  for (const window of [rateLimits?.primary, rateLimits?.secondary]) {
    /** The window's length in minutes. */
    const minutes = finiteOrNull(window?.window_minutes)
    if (minutes === null) continue

    /** When the window resets, from epoch seconds. */
    const resetsAt = Number.isFinite(window.resets_at) ? new Date(window.resets_at * 1000) : null
    limits[minutes <= 24 * 60 ? 'fiveHour' : 'sevenDay'] ??= makeLimit(window.used_percent, resetsAt)
  }

  return limits
}

/**
 * Whether a log event is a turn that Codex ended because the account hit a usage limit.
 * @param {any} event - The parsed event.
 * @returns {boolean} True for a usage-limit error.
 */
function isUsageLimitError(event) {
  return event?.type === 'event_msg' && event.payload?.error?.codex_error_info === 'usage_limit_exceeded'
}

/**
 * Mark the fullest window as fully used, since Codex stops before it logs the reading that reaches
 * 100%. That window's reading is inferred from the usage-limit error.
 * @param {import('../../usage/model.js').Limits} limits - The latest limits.
 * @returns {import('../../usage/model.js').Limits} The limits with the fullest window at 100%.
 */
function markFullestUsed(limits) {
  /** The windows that have readings, the fullest first. */
  const keys = ['fiveHour', 'sevenDay']
    .filter(key => limits[key])
    .sort((a, b) => limits[b].percentUsed - limits[a].percentUsed)

  if (!keys.length) return limits

  return { ...limits, [keys[0]]: { ...limits[keys[0]], percentUsed: 100, isInferred: true } }
}

/**
 * The activity each turn event leaves a session in: working once a turn starts, and idle once it completes or is aborted.
 * @type {Record<string, 'working' | 'idle'>}
 */
const turnActivities = { task_started: 'working', task_complete: 'idle', turn_aborted: 'idle' }

/**
 * Read the activity a log line's turn event leaves the session in.
 * @param {string} line - The log line.
 * @returns {'working' | 'idle' | null} The activity, or null when the line isn't a turn event.
 */
function readTurnActivity(line) {
  if (!line.includes('"task_') && !line.includes('"turn_aborted"')) return null

  /** The line's event type. */
  const type = parseJson(line)?.payload?.type
  return Object.hasOwn(turnActivities, type) ? turnActivities[type] : null
}

/**
 * Format a plan type such as `plus` as `Plus`.
 * @param {unknown} plan - The plan type.
 * @returns {string | null} The plan's name, or null.
 */
function formatPlan(plan) {
  return typeof plan === 'string' && plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null
}

/**
 * Fold log lines into a scan, newer lines replacing older readings, including whether the latest turn
 * is still running. Only the `codex` bucket's events, or events that name no bucket, give limits, and
 * an event whose limits have a shape Statumo can't read is skipped, so the earlier limits stay. An
 * event for another bucket still gives context.
 *
 * A usage-limit error newer than the latest limits marks the fullest window as fully used, dated by
 * the error, when the token count just before the error is for the `codex` bucket or names none. Codex
 * raises the same error for a per-model limit, after a token count for that model's bucket, and still
 * works with another model then. The token count can be in an earlier batch of lines than the error,
 * so the scan keeps the latest one's bucket.
 * @param {string[]} lines - Log lines, oldest first.
 * @param {LogScan} scan - The scan so far.
 * @returns {LogScan} The updated scan.
 */
function foldTokenCounts(lines, scan) {
  /** The readings so far, and whether these lines replaced each. */
  let { context, limits, limitsAt, plan, activity, bucket, limitsReason } = scan
  let hasNewContext = false
  let hasNewLimits = false
  let hasNewActivity = false
  let hasNewBucket = false
  let hasNewShape = false

  /**
   * The newest usage-limit error whose token count before it hasn't been found yet, with its time, and
   * whether Codex stopped a turn at the `codex` limit after the latest limits, and when.
   */
  let pendingHit = null
  let isLimitHit = false
  let limitHitAt = null

  for (let index = lines.length - 1; index >= 0 && !(hasNewContext && hasNewLimits && hasNewActivity); index -= 1) {
    /** The line being read. */
    const line = lines[index]

    if (!hasNewActivity) {
      /** The activity the line's turn event leaves the session in. */
      const lineActivity = readTurnActivity(line)

      // A turn event can also carry a usage-limit error, so the line is read on below.
      if (lineActivity) {
        activity = lineActivity
        hasNewActivity = true
      }
    }

    if (!hasNewLimits && !isLimitHit && !pendingHit && line.includes('"usage_limit_exceeded"')) {
      /** The line's event. */
      const event = parseJson(line)

      if (isUsageLimitError(event)) pendingHit = { at: dateOrNull(event.timestamp) }

      continue
    }

    if (!line.includes('"token_count"')) continue

    /** The line's event, and its payload. */
    const event = parseJson(line)
    const payload = event?.payload

    if (event?.type !== 'event_msg' || payload?.type !== 'token_count') continue

    /** The token use of the event's last turn. */
    const usage = payload.info?.last_token_usage

    if (!hasNewContext && usage) {
      /** The turn's tokens, the model's window, and the percent of it used. */
      const tokens = finiteOrNull(usage.total_tokens)
      const window = finiteOrNull(payload.info.model_context_window)
      const percent = tokens !== null && window ? Math.round((tokens / window) * 100) : null
      context = { tokens, window, percent }
      hasNewContext = true
    }

    /** The event's rate limits, and the bucket they belong to. */
    const rateLimits = payload.rate_limits
    const eventBucket = readBucket(rateLimits)
    const isCodex = isCodexBucket(eventBucket)

    if (!hasNewBucket) {
      bucket = eventBucket
      hasNewBucket = true
    }

    // This is the token count just before the newest pending error, so its bucket says which limit the error was for.
    if (pendingHit) {
      if (isCodex) {
        isLimitHit = true
        limitHitAt = pendingHit.at
      }

      pendingHit = null
    }

    if (!isCodex || hasNewLimits) continue

    /** Whether the event's limits changed shape, and its windows. */
    const isChanged = isChangedShape(rateLimits)
    const eventLimits = isChanged ? emptyLimits() : toLimits(rateLimits)

    if (!hasNewShape && (isChanged || hasLimits(eventLimits))) {
      limitsReason = isChanged ? 'invalidResponse' : null
      hasNewShape = true
    }

    if (hasLimits(eventLimits)) {
      limits = eventLimits
      limitsAt = dateOrNull(event.timestamp)
      plan = formatPlan(rateLimits?.plan_type)
      hasNewLimits = true
    }
  }

  // An error with no token count before it in these lines follows the latest one in the scan so far.
  if (pendingHit && isCodexBucket(scan.bucket)) {
    isLimitHit = true
    limitHitAt = pendingHit.at
  }

  if (isLimitHit && limits) {
    limits = markFullestUsed(limits)
    limitsAt = limitHitAt ?? limitsAt
  }

  return { context, limits, limitsAt, plan, activity, bucket, limitsReason }
}

/**
 * Create a scanner that keeps each log's latest token counts, reading further back on a first
 * scan only while the latest context reading is still missing.
 * @returns {import('../../files/tail-scan.js').TailScanner<LogScan>} The scanner.
 */
function createLogScanner() {
  return createTailScanner({
    tailLength,
    maxTailLength,
    initial: emptyScan,
    fold: foldTokenCounts,

    /**
     * Whether a first scan has found the latest context reading.
     * @param {LogScan} scan - The scan so far.
     * @returns {boolean} True once the scan has a context reading.
     */
    isSettled: scan => scan.context !== null,
  })
}

export { createLogScanner, emptyScan, foldTokenCounts }
