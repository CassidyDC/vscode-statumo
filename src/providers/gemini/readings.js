/**
 * Antigravity readings.
 * @file Normalize the Gemini quota and context fields from Antigravity's CLI.
 */

import { dateOrNull, finiteOrNull } from '../../usage/model.js'

/** The Gemini quota buckets for Statumo's two supported windows. */
const bucketIds = { fiveHour: 'gemini-5h', sevenDay: 'gemini-weekly' }

/**
 * Accept a finite reading within an inclusive range.
 * @param {unknown} value - The value to validate.
 * @param {number} max - The largest accepted reading.
 * @returns {number | null} The validated reading.
 */
function boundedNumber(value, max) {
  /** The finite value, if any. */
  const number = finiteOrNull(value)
  return number !== null && number >= 0 && number <= max ? number : null
}

/**
 * Keep a short text field from a CLI reading.
 * @param {unknown} value - The CLI field.
 * @param {number} [maxLength] - The longest text to keep.
 * @returns {string | null} The text without control characters, or null.
 */
function readingText(value, maxLength = 256) {
  /** The trimmed field, with control characters removed. */
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : ''
  return text.slice(0, maxLength) || null
}

/**
 * Normalize a quota bucket with a percentage, dropping amount-only and disabled buckets.
 * @param {any} bucket - The Antigravity quota bucket.
 * @returns {{percentUsed: number, resetsAt: number | null} | null} The used percentage and reset time.
 */
function readBucket(bucket) {
  /** The fraction of quota left. */
  const fraction = boundedNumber(bucket?.remaining_fraction, 1)

  if (fraction === null || (bucket.disabled !== undefined && bucket.disabled !== false)) return null

  /** An absolute reset time, with Antigravity's epoch placeholder treated as unknown. */
  const reset = typeof bucket.reset_time === 'string' ? dateOrNull(bucket.reset_time)?.getTime() : null
  return { percentUsed: (1 - fraction) * 100, resetsAt: reset > 0 ? reset : null }
}

/**
 * Normalize the two Gemini windows from the CLI status-line quota map.
 * @param {any} quota - Antigravity's quota map.
 * @returns {{fiveHour: ReturnType<typeof readBucket>, sevenDay: ReturnType<typeof readBucket>} | null} The Gemini windows in the report, including unavailable ones.
 */
function readQuota(quota) {
  if (!quota || (!Object.hasOwn(quota, bucketIds.fiveHour) && !Object.hasOwn(quota, bucketIds.sevenDay))) return null

  return { fiveHour: readBucket(quota?.[bucketIds.fiveHour]), sevenDay: readBucket(quota?.[bucketIds.sevenDay]) }
}

/**
 * Read the structured result of the standalone quota command.
 * @param {any} result - The parsed CLI response.
 * @returns {ReturnType<typeof readQuota> | null} The reported Gemini limits, when the command succeeded.
 */
function readUsageResult(result) {
  if (result?.status !== 'SUCCESS' || result.command?.name !== 'usage' || !Array.isArray(result.command.data?.groups)) return null

  /** Quota buckets keyed by ID. */
  const quota = Object.create(null)

  for (const group of result.command.data.groups) {
    if (!Array.isArray(group?.buckets)) continue

    for (const bucket of group.buckets) {
      if (bucket?.id === bucketIds.fiveHour || bucket?.id === bucketIds.sevenDay) {
        quota[bucket.id] = Object.hasOwn(quota, bucket.id) ? null : bucket
      }
    }
  }

  return readQuota(quota)
}

/**
 * Read the reported context use for a conversation.
 * @param {any} context - The CLI's context window data.
 * @returns {import('../../usage/model.js').ContextReading | null} The context percentage and available token counts.
 */
function readContext(context) {
  /** The current context size and percentage. */
  const window = boundedNumber(context?.context_window_size, Number.MAX_SAFE_INTEGER) || null
  const percent = boundedNumber(context?.used_percentage, 100)

  if (percent === null || context.current_usage === null) return null

  // The CLI's total input and output count the whole session. The percentage measures the current window.
  return { window, percent, tokens: window === null ? null : Math.round(window * percent / 100) }
}

export { boundedNumber, readContext, readingText, readQuota, readUsageResult }
