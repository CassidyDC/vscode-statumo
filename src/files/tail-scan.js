/**
 * Incremental tail scanner.
 * @file Fold the lines of growing JSON Lines files into a state, reading the tail first and then only what was appended,
 * and keep a file's last state when it can't be read or a line can't be folded.
 */

import { readLines } from './files.js'

/**
 * What a scanner is told about a file before scanning it.
 * @typedef {object} FileState
 * @property {number} size - The file's size in bytes.
 * @property {number} mtimeMs - The file's modified time, in epoch milliseconds.
 */

/**
 * Scans files, each file's state cached until it changes.
 * @template S
 * @typedef {object} TailScanner
 * @property {(filePath: string, stats: FileState) => Promise<S>} scan - Brings a file's state up to date, or gives its last state, or the initial one, when it can't be read.
 * @property {(filePath: string) => S} fail - Records that a file couldn't be stat-ed, and gives its last state, or the initial one.
 * @property {(filePath: string) => import('../usage/reasons.js').ReasonCode | null} reason - Gives why a file's last scan failed, `unreadable` or `invalidResponse`, or null when it didn't.
 * @property {(filePath: string) => boolean} has - Whether a file has a state from an earlier scan.
 * @property {(filePaths: Iterable<string>) => void} retain - Forgets every scanned file not in the list.
 * @property {(filePath: string) => void} forget - Forgets one scanned file, such as one that's gone.
 */

/**
 * Create a scanner that folds a file's lines into a state.
 *
 * The first scan of a file, or a scan after the file shrank, reads its last `tailLength` bytes,
 * doubling the length until `isSettled` accepts the state, the read reaches the start of the file,
 * or the length reaches `maxTailLength`. Later scans read only the complete lines appended since,
 * at most the last `maxTailLength` bytes of them, and an unchanged file returns the state it had.
 * A file rewritten in place, which keeps its size but not its modified time, is scanned again from its tail.
 *
 * A file that can't be read keeps its last state, with `unreadable`, and is read again at the next scan.
 * When the fold throws, the same lines are folded again one at a time, and only the lines that throw
 * are skipped, with `invalidResponse`. How far the file was read is still recorded, so those lines
 * aren't read again. A file that's gone by the time it's read gives the initial state at once.
 * @template S
 * @param {object} options - How to read and fold.
 * @param {number} options.tailLength - Bytes read from the end of a file on its first scan.
 * @param {number} options.maxTailLength - The most bytes a first scan reads.
 * @param {S} options.initial - The state before any line is folded in.
 * @param {(lines: string[], state: S) => S} options.fold - Folds lines, oldest first, into a state, returning a new state without changing the one it was given.
 * @param {(state: S) => boolean} options.isSettled - Whether a first scan has read far enough back.
 * @returns {TailScanner<S>} The scanner.
 */
function createTailScanner({ tailLength, maxTailLength, initial, fold, isSettled }) {
  /**
   * Each file's size and modified time when last scanned, the offset after its last complete line, its
   * state, and whether a line was skipped because it couldn't be folded.
   * @type {Map<string, { size: number, mtimeMs: number, end: number, state: S, reason: import('../usage/reasons.js').ReasonCode | null }>}
   */
  const entries = new Map()

  /**
   * The files whose last scan couldn't stat or read them, which isn't recorded against their stats.
   * @type {Set<string>}
   */
  const unreadable = new Set()

  /**
   * Fold lines into a state. When the fold throws, fold them again one at a time and skip only the
   * lines that throw, which leave the state as it was since the fold doesn't change its input.
   * @param {string[]} lines - The lines, oldest first.
   * @param {S} state - The state so far.
   * @returns {{ state: S, reason: import('../usage/reasons.js').ReasonCode | null }} The new state, and `invalidResponse` when a line was skipped.
   */
  function foldSafely(lines, state) {
    try {
      return { state: fold(lines, state), reason: null }
    } catch {
      /** The state with each line that folds. */
      let next = state

      for (const line of lines) {
        try {
          next = fold([line], next)
        } catch {
          // A line that can't be folded is skipped.
        }
      }

      return { state: next, reason: 'invalidResponse' }
    }
  }

  /**
   * Read a file's tail, further back while the state isn't settled.
   * @param {string} filePath - The file to read.
   * @param {number} size - The file's size.
   * @returns {Promise<{ end: number, state: S, reason: import('../usage/reasons.js').ReasonCode | null }>} The offset after the last complete line, the state, and whether a line was skipped.
   */
  async function scanTail(filePath, size) {
    for (let length = tailLength; ; length *= 2) {
      /** Where this read starts. */
      const start = Math.max(0, size - length)

      /** The complete lines in the tail, and the offset after the last one. */
      const { lines, end } = await readLines(filePath, { start, end: size, skipPartialStart: true })

      /** The tail's lines folded into the initial state. */
      const { state, reason } = foldSafely(lines, initial)
      if (isSettled(state) || start === 0 || length >= maxTailLength) return { end, state, reason }
    }
  }

  /**
   * Record that a file couldn't be stat-ed or read, keeping its last state.
   * @param {string} filePath - The file.
   * @returns {S} The file's last state, or the initial one when it has none.
   */
  function fail(filePath) {
    unreadable.add(filePath)
    return entries.get(filePath)?.state ?? initial
  }

  /**
   * Bring a file's state up to date.
   * @param {string} filePath - The file to scan.
   * @param {FileState} stats - The file's current size and modified time.
   * @returns {Promise<S>} The up-to-date state, or the last state when the file can't be read.
   */
  async function scan(filePath, { size, mtimeMs }) {
    /** The file's last scan. */
    const entry = entries.get(filePath)

    if (entry && entry.size === size && entry.mtimeMs === mtimeMs) {
      unreadable.delete(filePath)
      return entry.state
    }

    /**
     * Where reading the appended lines starts, when the file grew: right after the last
     * complete line, or `maxTailLength` from the end when more than that was appended, so a file
     * that grew a lot between scans isn't read whole. Folding newer lines into the kept state
     * still leaves its latest readings current.
     */
    const appendStart = entry && size > entry.size && size >= entry.end ? Math.max(entry.end, size - maxTailLength) : null

    /** The new offset and state, and whether a line was skipped. */
    let next

    try {
      /** The complete lines appended since the last scan, skipping a partial first line when reading starts mid-file. */
      const appended = appendStart === null
        ? null
        : await readLines(filePath, { start: appendStart, end: size, skipPartialStart: appendStart > entry.end })

      next = appended
        ? { end: appended.end, ...foldSafely(appended.lines, entry.state) }
        : await scanTail(filePath, size)
    } catch (error) {
      if (error?.code !== 'ENOENT') return fail(filePath)

      forget(filePath)
      return initial
    }

    entries.set(filePath, { size, mtimeMs, ...next })
    unreadable.delete(filePath)

    return next.state
  }

  /**
   * Give why a file's last scan failed.
   * @param {string} filePath - The file.
   * @returns {import('../usage/reasons.js').ReasonCode | null} `unreadable` for a file that couldn't be stat-ed or read, `invalidResponse` for one with a line that couldn't be folded, or null.
   */
  function reason(filePath) {
    return unreadable.has(filePath) ? 'unreadable' : (entries.get(filePath)?.reason ?? null)
  }

  /**
   * Whether a file has a state from an earlier scan.
   * @param {string} filePath - The file.
   * @returns {boolean} True when the file was scanned before.
   */
  function has(filePath) {
    return entries.has(filePath)
  }

  /**
   * Forget every scanned file not in a list, such as files that no longer exist.
   * @param {Iterable<string>} filePaths - The files to keep.
   * @returns {void}
   */
  function retain(filePaths) {
    /** The files to keep. */
    const kept = new Set(filePaths)

    for (const filePath of [...entries.keys(), ...unreadable]) {
      if (!kept.has(filePath)) forget(filePath)
    }
  }

  /**
   * Forget one scanned file, such as one that's gone, so it's scanned from its tail if it comes back.
   * @param {string} filePath - The file to forget.
   * @returns {void}
   */
  function forget(filePath) {
    entries.delete(filePath)
    unreadable.delete(filePath)
  }

  return { scan, fail, reason, has, retain, forget }
}

export { createTailScanner }
