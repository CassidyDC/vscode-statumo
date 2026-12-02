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
 * When Claude Code last stopped a turn because the account reached each limit.
 * @typedef {object} LimitHits
 * @property {Date | null} fiveHour - The latest stop at the 5-hour limit.
 * @property {Date | null} sevenDay - The latest stop at the weekly limit.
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
 * Read the limit a transcript row says Claude Code stopped a turn at.
 * @param {any} row - The parsed row.
 * @returns {{ window: keyof LimitHits, at: Date } | null} The limit and when, or null when the row isn't a 5-hour or weekly limit stop.
 */
function readLimitHit(row) {
  if (row?.type !== 'assistant' || row.apiError !== 'usage_limit_reached') return null

  /** The row's message and when it was written. */
  const content = row.message?.content
  const text = Array.isArray(content) ? content.find(part => typeof part?.text === 'string')?.text : content
  const at = dateOrNull(row.timestamp)

  /** The limit the message names. */
  const window = typeof text === 'string' ? limitMessages.find(([start]) => text.startsWith(start))?.[1] : null
  return window && at ? { window, at } : null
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
    const hit = isLimitRow ? readLimitHit(row) : null
    if (hit) limitHits = { ...limitHits, [hit.window]: hit.at }
  }

  return { custom, ai, limitHits }
}

/**
 * What a session's transcript shows.
 * @typedef {object} Transcript
 * @property {string | null} title - The latest title the user set, or else the latest one Claude generated.
 * @property {LimitHits} limitHits - The latest turns stopped at the 5-hour and weekly limits.
 */

/**
 * Create a reader of session transcripts, which reads only what each transcript appended since the last read.
 * @returns {(transcriptPaths: readonly string[]) => Promise<Array<Transcript | null>>} Reads transcripts, forgetting any not listed.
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

  /**
   * Read one transcript's title and latest stop at each limit.
   * @param {string} transcriptPath - The session's transcript.
   * @returns {Promise<Transcript | null>} What the transcript shows, or null when it's missing.
   */
  async function readTranscript(transcriptPath) {
    /** The transcript's stats. */
    const stats = await statFile(transcriptPath)
    if (!stats) return null

    /** The transcript's scan. */
    const scan = await scanner.scan(transcriptPath, stats)
    return { title: scan.custom ?? scan.ai, limitHits: scan.limitHits }
  }

  /**
   * Read each transcript, and forget the scans of any other.
   * @param {readonly string[]} transcriptPaths - The transcripts.
   * @returns {Promise<Array<Transcript | null>>} What each transcript shows, in order, or null for each one that's missing.
   */
  async function readTranscripts(transcriptPaths) {
    scanner.retain(transcriptPaths)
    return Promise.all(transcriptPaths.map(readTranscript))
  }

  return readTranscripts
}

export { createTranscriptReader }
