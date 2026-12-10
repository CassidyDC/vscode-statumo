/**
 * Claude Code session transcripts.
 * @file Read a session's title from the custom-title and ai-title rows near the end of its transcript, and the latest turn Claude Code stopped at a usage limit.
 */

import { parseJson, statFile } from '../../files/files.js'
import { createTailScanner } from '../../files/tail-scan.js'
import { dateOrNull } from '../../usage/model.js'

/**
 * Bytes read from the end of a transcript on its first scan.
 * @type {number}
 */
const tailLength = 256 * 1024

/**
 * The most bytes a first scan reads looking for a title.
 * @type {number}
 */
const maxTailLength = 4 * 1024 * 1024

/**
 * A stopped turn and the reset time Claude gave, when it could be read.
 * @typedef {{ at: Date, resetsAt: Date | null }} LimitHit
 */

/**
 * When Claude Code last stopped a turn because the account reached each limit.
 * @typedef {object} LimitHits
 * @property {LimitHit | null} fiveHour - The latest stop at the 5-hour limit.
 * @property {LimitHit | null} sevenDay - The latest stop at the weekly limit.
 */

/**
 * What a transcript says: the latest title of each kind and the latest usage-limit stops.
 * @typedef {object} TranscriptScan
 * @property {string | null} custom - The title the user set.
 * @property {string | null} ai - The title Claude generated.
 * @property {LimitHits} limitHits - The latest turns stopped at the 5-hour and weekly limits.
 */

/**
 * Limit stops before any is found.
 * @type {LimitHits}
 */
const noLimitHits = Object.freeze({ fiveHour: null, sevenDay: null })

/**
 * A transcript's scan before any row is read.
 * @type {TranscriptScan}
 */
const emptyScan = Object.freeze({ custom: null, ai: null, limitHits: noLimitHits })

/**
 * Which limit each usage-limit message names, by how the message starts. Claude Code calls the
 * 5-hour limit the session limit in some messages; model limits, such as the Fable limit, are left out.
 * @type {ReadonlyArray<[string, keyof LimitHits]>}
 */
const limitMessages = Object.freeze([
  ['You\'ve hit your 5-hour limit', 'fiveHour'],
  ['You\'ve hit your session limit', 'fiveHour'],
  ['You\'ve hit your weekly limit', 'sevenDay'],
])

/**
 * Collapse whitespace and control characters to single spaces and trim, so a title stays on one line.
 * @param {unknown} value - The title as the transcript stores it.
 * @returns {string | null} The cleaned title, or null when it's empty or not text.
 */
function cleanTitle(value) {
  if (typeof value !== 'string') return null

  /** The title on one line. */
  // eslint-disable-next-line no-control-regex -- Control characters are what this removes.
  const title = value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
  return title || null
}

/**
 * Read the next reset from a 5-hour stop's clock time and time zone. Check the clock at both ends
 * of the window so a change of UTC offset can be accounted for, and verify the resulting local time.
 * @param {string} text - Claude Code's limit message.
 * @param {Date} at - When Claude stopped the turn.
 * @returns {Date | null} The next matching minute within the window, when the message gives one.
 */
function readSessionReset(text, at) {
  /** The clock time and zone in the message, such as `10:40am (Asia/Bangkok)`. */
  const match = / · resets (1[0-2]|[1-9])(?::([0-5]\d))?(am|pm) \(([^)]+)\)/i.exec(text)

  if (!match) return null

  /** The clock time as minutes after midnight, and the bounds of the search in epoch minutes. */
  const [, hour, minute = '0', period, timeZone] = match
  const target = (Number(hour) % 12 + (period.toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(minute)
  const start = Math.floor(at.getTime() / 60_000)
  const end = start + 5 * 60

  try {
    /** The clock Claude used, and the earliest matching reset found so far. */
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    let reset = null

    for (const reference of [start, end]) {
      /** How far to move from this reference, using the UTC offset at the reference. */
      const [localHour, localMinute] = clock.format(reference * 60_000).split(':').map(Number)
      const minutesToTarget = (target - localHour * 60 - localMinute + 1440) % 1440
      const next = reference + minutesToTarget
      const candidate = next > end ? next - 1440 : next

      if (candidate <= start || (reset !== null && candidate >= reset)) continue

      /** The actual local time at the candidate, which may have a different offset. */
      const [candidateHour, candidateMinute] = clock.format(candidate * 60_000).split(':').map(Number)
      if (candidateHour * 60 + candidateMinute === target) reset = candidate
    }

    return reset === null ? null : new Date(reset * 60_000)
  } catch {
    return null
  }
}

/**
 * Read the limit a transcript row says Claude Code stopped a turn at.
 * @param {any} row - The parsed row.
 * @returns {{ window: keyof LimitHits, hit: LimitHit } | null} The stopped limit and its timing, or null for other rows.
 */
function readLimitHit(row) {
  if (row?.type !== 'assistant' || row.apiError !== 'usage_limit_reached') return null

  /** The row's message and when it was written. */
  const content = row.message?.content
  const text = Array.isArray(content) ? content.find(part => typeof part?.text === 'string')?.text : content
  const at = dateOrNull(row.timestamp)

  /** The limit the message names. */
  const window = typeof text === 'string' ? limitMessages.find(([start]) => text.startsWith(start))?.[1] : null
  if (!window || !at) return null

  return { window, hit: { at, resetsAt: window === 'fiveHour' ? readSessionReset(text, at) : null } }
}

/**
 * Fold transcript rows into the latest title of each kind and the latest stop at each limit.
 *
 * Claude Code re-appends title rows near the end as the transcript grows. Other rows can be very
 * large, so only rows that mention a title type or a usage-limit error are parsed.
 * @param {string[]} lines - Transcript rows, oldest first.
 * @param {TranscriptScan} scan - The scan so far.
 * @returns {TranscriptScan} The updated scan.
 */
function foldTranscript(lines, scan) {
  /** The latest title of each kind and stop at each limit. */
  let { custom, ai, limitHits } = scan

  for (const line of lines) {
    /** Whether the row may be a usage-limit stop. */
    const isLimitRow = line.includes('"usage_limit_reached"')

    if (!isLimitRow && !line.includes('"custom-title"') && !line.includes('"ai-title"')) continue

    /** The row. */
    const row = parseJson(line)
    if (row?.type === 'custom-title') custom = cleanTitle(row.customTitle) ?? custom
    if (row?.type === 'ai-title') ai = cleanTitle(row.aiTitle) ?? ai

    /** The limit the row says a turn stopped at. */
    const stop = isLimitRow ? readLimitHit(row) : null
    if (stop) limitHits = { ...limitHits, [stop.window]: stop.hit }
  }

  return { custom, ai, limitHits }
}

/**
 * What a session's transcript shows.
 * @typedef {object} Transcript
 * @property {string | null} title - The latest title the user set, or else the latest one Claude generated.
 * @property {LimitHits} limitHits - The latest turns stopped at the 5-hour and weekly limits.
 * @property {boolean} [isKept] - Whether this is the transcript's last reading, kept after it couldn't be read.
 */

/**
 * Create a reader of session transcripts, which reads only what each transcript appended since the
 * last read, and keeps a transcript's last reading while it can't be read.
 * @returns {((transcriptPaths: readonly string[]) => Promise<Array<Transcript | null>>) & { reason: () => import('../../usage/reasons.js').ReasonCode | null }} Reads transcripts, forgetting any not listed, and gives why its last read failed.
 */
function createTranscriptReader() {
  /** The transcripts' scanner. */
  const scanner = createTailScanner({
    tailLength,
    maxTailLength,
    initial: emptyScan,
    fold: foldTranscript,

    /**
     * Whether a first scan has found a title of either kind.
     * @param {TranscriptScan} scan - The scan so far.
     * @returns {boolean} True once there is a title.
     */
    isSettled: scan => Boolean(scan.custom || scan.ai),
  })

  /** The transcripts last read. */
  let lastPaths = []

  /**
   * Read one transcript's title and latest stop at each limit.
   * @param {string} transcriptPath - The session's transcript.
   * @returns {Promise<Transcript | null>} What the transcript shows, or null when it's missing, or can't be read and wasn't read before.
   */
  async function readTranscript(transcriptPath) {
    /** The transcript's stats, and its scan. */
    let stats
    let scan

    try {
      stats = await statFile(transcriptPath)
    } catch {
      scan = scanner.fail(transcriptPath)
    }

    if (!scan && !stats) {
      scanner.forget(transcriptPath)
      return null
    }

    scan ??= await scanner.scan(transcriptPath, stats)

    /** Whether the scan is the last one, kept after the transcript couldn't be read. */
    const isKept = scanner.reason(transcriptPath) === 'unreadable'

    if (isKept && !scanner.has(transcriptPath)) return null

    return { title: scan.custom ?? scan.ai, limitHits: scan.limitHits, ...(isKept && { isKept }) }
  }

  /**
   * Read each transcript, and forget the scans of any other.
   * @param {readonly string[]} transcriptPaths - The transcripts.
   * @returns {Promise<Array<Transcript | null>>} What each transcript shows, in order, or null for each one that's missing.
   */
  async function readTranscripts(transcriptPaths) {
    lastPaths = [...transcriptPaths]
    scanner.retain(transcriptPaths)
    return Promise.all(transcriptPaths.map(readTranscript))
  }

  /**
   * Give why the last read of the transcripts failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, or null.
   */
  const reason = () => lastPaths.map(scanner.reason).find(Boolean) ?? null
  return Object.assign(readTranscripts, { reason })
}

export { createTranscriptReader, emptyScan, foldTranscript }
