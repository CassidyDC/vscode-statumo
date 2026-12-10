/**
 * Cached JSON file reader.
 * @file Read small JSON files, reusing each file's last reading while it's unchanged, keeping the last good one while it's broken or can't be read, and noting a parse slow enough to hold up other extensions.
 */

import fs from 'node:fs/promises'
import { readClock } from '../usage/sources.js'
import { parseJson, statFile } from './files.js'
import { judgeFormat } from './formats.js'

/**
 * How long a parse can take, in milliseconds, before the reader logs it. A parse runs on the
 * extension host's thread, which every extension shares, so a slow one holds them all up.
 * @type {number}
 */
const slowParseMs = 50

/**
 * A file's converted value, and the file's modified time when that value was read.
 * @template T
 * @typedef {object} JsonReading
 * @property {T} value - The converted value.
 * @property {number} mtimeMs - The file's modified time, in epoch milliseconds.
 */

/**
 * Reads JSON files through one converter, each file cached until it changes.
 * @template T
 * @typedef {object} CachedJsonReader
 * @property {(filePath: string) => Promise<JsonReading<T> | null>} read - Reads a file, or resolves null when it's missing or has never held a valid value.
 * @property {(filePath: string) => import('../usage/reasons.js').ReasonCode | null} reason - Gives why a file's last read failed, `unreadable`, `invalidResponse`, `newerFormat` or `olderFormat`, or null when it didn't.
 * @property {(filePaths: Iterable<string>) => void} retain - Forgets every cached file not in the list.
 * @property {(filePath: string) => void} forget - Forgets one cached file.
 */

/**
 * Create a reader that turns JSON files into values, reusing a file's reading while its modified
 * time and size are unchanged.
 *
 * A file caught mid-write fails to parse. Then, or when the converter rejects the file by returning
 * undefined or throws, the reader keeps the last good reading, with `invalidResponse`, until the file
 * changes. A file that can't be stat-ed or read keeps it too, with `unreadable`, and is read again at
 * the next call, since a fixed permission doesn't change the file's modified time. A missing file
 * reads as null at once.
 *
 * With `formats`, a file in a format the reader doesn't accept is skipped the same way, keeping the
 * last good reading until it changes, with `newerFormat` for a newer format or `olderFormat` for an
 * older one.
 *
 * With `log`, the first parse that takes longer than 50 milliseconds is logged, naming the input.
 * @template T
 * @param {(data: any) => T | undefined} convert - Turns the parsed JSON into a value, or returns undefined to reject it.
 * @param {import('./formats.js').FileFormats} [formats] - The formats the reader accepts, for a file that names its format.
 * @param {object} [timing] - How the reader times its parses.
 * @param {string} [timing.name] - The input, as the log names it, such as `.claude.json`.
 * @param {{ info: (message: string) => void }} [timing.log] - Where a slow parse is logged.
 * @param {() => number} [timing.clock] - Reads a clock that only moves forward, in milliseconds.
 * @returns {CachedJsonReader<T>} The reader.
 */
function createCachedJson(convert, formats, { name = 'a JSON file', log, clock = readClock } = {}) {
  /**
   * Each file's size and modified time when last read, the reading kept for it, and why that read failed.
   * @type {Map<string, { mtimeMs: number, size: number, reading: JsonReading<T> | null, reason: import('../usage/reasons.js').ReasonCode | null }>}
   */
  const cache = new Map()

  /**
   * The files whose last read couldn't stat or read them, which isn't cached against their stats.
   * @type {Set<string>}
   */
  const unreadable = new Set()

  /** Whether a slow parse was logged, which happens once for each reader. */
  let isSlowParseLogged = false

  /**
   * Parse a file's text, and log the first parse that takes longer than the limit.
   * @param {string} text - The file's text.
   * @returns {any} The parsed JSON, or undefined when the text isn't valid JSON.
   */
  function timeParse(text) {
    /** When the parse began, the parsed JSON, and how long the parse took. */
    const startedAt = clock()
    const data = parseJson(text)
    const durationMs = clock() - startedAt

    if (log && !isSlowParseLogged && durationMs > slowParseMs) {
      isSlowParseLogged = true
      log.info(`Parsing ${name} took ${Math.round(durationMs)} ms, which holds up other extensions while it runs. Statumo logs this once.`)
    }

    return data
  }

  /**
   * Keep a file's last good reading after it couldn't be stat-ed or read.
   * @param {string} filePath - The file.
   * @returns {JsonReading<T> | null} The last good reading, or null when there's none.
   */
  function keep(filePath) {
    unreadable.add(filePath)
    return cache.get(filePath)?.reading ?? null
  }

  /**
   * Forget a file that's gone, so it reads as null at once.
   * @param {string} filePath - The file.
   * @returns {null} Always null.
   */
  function clear(filePath) {
    cache.delete(filePath)
    unreadable.delete(filePath)
    return null
  }

  /**
   * The reason code for each format judgment that skips a file.
   * @type {Readonly<Record<string, import('../usage/reasons.js').ReasonCode>>}
   */
  const formatReasons = Object.freeze({ newer: 'newerFormat', older: 'olderFormat', invalid: 'invalidResponse' })

  /**
   * Convert parsed JSON, counting a converter that throws as one that rejects the file, and skipping
   * a file in a format the reader doesn't accept.
   * @param {any} data - The parsed JSON, or undefined when the file isn't valid JSON.
   * @returns {{ value: T | undefined, reason: import('../usage/reasons.js').ReasonCode | null }} The value, or undefined with why the file was rejected.
   */
  function convertSafely(data) {
    if (data === undefined) return { value: undefined, reason: 'invalidResponse' }

    /** How the file's format compares with what the reader accepts. */
    const format = formats ? judgeFormat(data, formats) : 'current'

    if (format !== 'current') return { value: undefined, reason: formatReasons[format] }

    try {
      /** The converted value. */
      const value = convert(data)
      return { value, reason: value === undefined ? 'invalidResponse' : null }
    } catch {
      return { value: undefined, reason: 'invalidResponse' }
    }
  }

  /**
   * Read a file, reusing its cached reading while it's unchanged.
   * @param {string} filePath - The file to read.
   * @returns {Promise<JsonReading<T> | null>} The reading, or null when the file is missing or has never held a valid value.
   */
  async function read(filePath) {
    /** The file's current stats. */
    let stats

    try {
      stats = await statFile(filePath)
    } catch {
      return keep(filePath)
    }

    if (!stats) return clear(filePath)

    /** The file's cached entry. */
    const cached = cache.get(filePath)

    if (cached?.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      unreadable.delete(filePath)
      return cached.reading
    }

    /** The file's text. */
    let text

    try {
      text = await fs.readFile(filePath, 'utf8')
    } catch (error) {
      return error?.code === 'ENOENT' ? clear(filePath) : keep(filePath)
    }

    /** The converted value, or undefined with why the file is broken or rejected. */
    const { value, reason: failure } = convertSafely(timeParse(text))

    /** The new reading, or the last good one when the file is broken or rejected. */
    const reading = value === undefined ? (cached?.reading ?? null) : { value, mtimeMs: stats.mtimeMs }

    cache.set(filePath, { mtimeMs: stats.mtimeMs, size: stats.size, reading, reason: failure })
    unreadable.delete(filePath)

    return reading
  }

  /**
   * Give why a file's last read failed.
   * @param {string} filePath - The file.
   * @returns {import('../usage/reasons.js').ReasonCode | null} `unreadable` for a file that couldn't be stat-ed or read, `invalidResponse` for one that's broken or rejected, `newerFormat` or `olderFormat` for one skipped for its format, or null.
   */
  function reason(filePath) {
    return unreadable.has(filePath) ? 'unreadable' : (cache.get(filePath)?.reason ?? null)
  }

  /**
   * Forget every cached file not in a list, such as files that no longer exist.
   * @param {Iterable<string>} filePaths - The files to keep.
   * @returns {void}
   */
  function retain(filePaths) {
    /** The files to keep. */
    const kept = new Set(filePaths)

    for (const filePath of [...cache.keys(), ...unreadable]) {
      if (!kept.has(filePath)) clear(filePath)
    }
  }

  /**
   * Forget one cached file.
   * @param {string} filePath - The file to forget.
   * @returns {void}
   */
  function forget(filePath) {
    clear(filePath)
  }

  return { read, reason, retain, forget }
}

export { createCachedJson }
