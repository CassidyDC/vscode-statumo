/**
 * Codex session logs.
 * @file Keep an index of recent Codex session logs, and read each log's session id and working folder from its head.
 */

import path from 'node:path'
import { listNames, parseJson, readRange, statFile } from '../../files/files.js'

/**
 * Bytes read from the start of a log to find its working folder.
 * @type {number}
 */
const headLength = 64 * 1024

/**
 * How many days of session folders to look through.
 * @type {number}
 */
const lookbackDays = 30

/**
 * One day in milliseconds.
 * @type {number}
 */
const dayMs = 86_400_000

/**
 * A session log's path, size, and modified time.
 * @typedef {object} LogFile
 * @property {string} filePath - The log file.
 * @property {number} size - The log's size in bytes.
 * @property {number} mtimeMs - The log's modified time, in epoch milliseconds.
 */

/**
 * A session log's session id and working folder.
 * @typedef {object} LogHead
 * @property {string | null} id - The session's id.
 * @property {string | null} cwd - The session's working folder.
 * @property {boolean} isComplete - Whether the head was read in full: its first line ended, or the read filled the head's length.
 */

/**
 * List numeric folder names, highest first.
 * @param {string} folder - The folder to list.
 * @returns {Promise<string[]>} The names, such as `2026` or `11`.
 */
async function listNumbered(folder) {
  return (await listNames(folder)).filter(name => /^\d+$/.test(name)).sort((a, b) => Number(b) - Number(a))
}

/**
 * How long ago a log may have changed and still be stat-ed on every refresh, in milliseconds.
 * @type {number}
 */
const hotMs = 3_600_000

/**
 * How often the index stats every log in a folder from the last `lookbackDays` days, in milliseconds.
 * @type {number}
 */
const fullIntervalMs = 2 * 60_000

/**
 * How often the index looks through folders older than `lookbackDays` days for sessions resumed since, in milliseconds.
 * @type {number}
 */
const oldIntervalMs = 15 * 60_000

/**
 * List one day folder's session log paths.
 * @param {string} folder - The day folder.
 * @returns {Promise<string[]>} The paths.
 */
async function listDayLogPaths(folder) {
  return (await listNames(folder))
    .filter(name => name.startsWith('rollout-') && name.endsWith('.jsonl'))
    .map(name => path.join(folder, name))
}

/**
 * List the day folders under the sessions folder, with when each day ends.
 * @param {string} sessionsFolder - Codex's `sessions` folder.
 * @returns {Promise<Array<{ folder: string, dayEnd: number }>>} The day folders.
 */
async function listDayFolders(sessionsFolder) {
  /** The day folders found so far. */
  const days = []

  for (const year of await listNumbered(sessionsFolder)) {
    for (const month of await listNumbered(path.join(sessionsFolder, year))) {
      for (const day of await listNumbered(path.join(sessionsFolder, year, month))) {
        days.push({ folder: path.join(sessionsFolder, year, month, day), dayEnd: new Date(Number(year), Number(month) - 1, Number(day) + 1).getTime() })
      }
    }
  }

  return days
}

/**
 * The folder Codex files a day's logs in.
 * @param {string} sessionsFolder - Codex's `sessions` folder.
 * @param {Date} date - A time on the day.
 * @returns {string} The day folder, such as `sessions/2026/11/29`.
 */
function dayFolderOf(sessionsFolder, date) {
  return path.join(sessionsFolder, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
}

/**
 * Sort logs by modification time, newest first.
 * @param {LogFile[]} logs - The logs to sort.
 * @returns {LogFile[]} The same list, sorted.
 */
function sortLogs(logs) {
  return logs.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/**
 * Create an index of recent session logs that keeps each log's stats between refreshes, so a
 * refresh stats only the logs likely to have changed.
 *
 * Codex files logs under `sessions/YYYY/MM/DD/` by the day a session started, and a resumed
 * session keeps writing there. Three passes keep the index current:
 *
 * - A full pass stats every log in a folder from the last `lookbackDays` days. It runs first, every
 *   `fullIntervalMs`, and when asked for.
 * - An old-folder pass looks through older folders for logs changed in the last `lookbackDays` days,
 *   which belong to resumed sessions. It runs first and every `oldIntervalMs`.
 * - Every other refresh lists today's and yesterday's folders for new logs, and stats only logs
 *   changed in the last hour and the logs `track` names, such as the workspace's.
 * @param {object} [options] - How to stat.
 * @param {(filePath: string) => Promise<{ size: number, mtimeMs: number } | undefined>} [options.stat] - Stats a file, or resolves undefined when it's gone.
 * @returns {{ list: (sessionsFolder: string, now: Date, options?: { full?: boolean }) => Promise<{ logs: LogFile[], isFull: boolean }>, track: (filePaths: Iterable<string>) => void }} The index.
 */
function createLogIndex({ stat = statFile } = {}) {
  /**
   * The sessions folder the index belongs to, each known log by path, and the known logs from old folders.
   * @type {{ folder: string | null, logs: Map<string, LogFile>, oldPaths: Set<string> }}
   */
  const state = { folder: null, logs: new Map(), oldPaths: new Set() }

  /** When the last full and old-folder passes ran, and the logs always stat-ed. */
  let lastFullAt = -Infinity
  let lastOldAt = -Infinity
  let tracked = new Set()

  /**
   * Stat logs in parallel, keeping those that still exist.
   * @param {string[]} filePaths - The logs.
   * @returns {Promise<LogFile[]>} The logs' stats.
   */
  async function statLogs(filePaths) {
    /** Each log's stats. */
    const stats = await Promise.all(filePaths.map(stat))
    return filePaths.flatMap((filePath, index) => (stats[index] ? [{ filePath, size: stats[index].size, mtimeMs: stats[index].mtimeMs }] : []))
  }

  /**
   * Replace some known logs with fresh stats, forgetting the ones that are gone.
   * @param {string[]} filePaths - The logs stat-ed.
   * @param {LogFile[]} fresh - Their stats.
   * @returns {void}
   */
  function update(filePaths, fresh) {
    for (const filePath of filePaths) state.logs.delete(filePath)

    for (const log of fresh) state.logs.set(log.filePath, log)
  }

  /**
   * List the recent logs, most recently modified first.
   * @param {string} sessionsFolder - Codex's `sessions` folder.
   * @param {Date} now - The current time.
   * @param {object} [options] - How thoroughly to look.
   * @param {boolean} [options.full] - Whether to stat every recent log now.
   * @returns {Promise<{ logs: LogFile[], isFull: boolean }>} The logs, and whether a full pass ran.
   */
  async function list(sessionsFolder, now, { full = false } = {}) {
    if (sessionsFolder !== state.folder) {
      state.folder = sessionsFolder
      state.logs = new Map()
      state.oldPaths = new Set()
      tracked = new Set()
      lastFullAt = -Infinity
      lastOldAt = -Infinity
    }

    /** The current time, the oldest day end still looked at, and whether each pass is due. */
    const time = now.getTime()
    const cutoff = time - lookbackDays * dayMs
    const isFull = full || time - lastFullAt >= fullIntervalMs
    const isOldDue = time - lastOldAt >= oldIntervalMs

    if (isFull || isOldDue) {
      /** Every day folder, split at the cutoff. */
      const days = await listDayFolders(sessionsFolder)

      if (isFull) {
        /** Every log in a recent folder. */
        const recentPaths = (await Promise.all(days.filter(day => day.dayEnd >= cutoff).map(day => listDayLogPaths(day.folder)))).flat()

        for (const filePath of [...state.logs.keys()]) {
          if (!state.oldPaths.has(filePath)) state.logs.delete(filePath)
        }

        update(recentPaths, await statLogs(recentPaths))
        lastFullAt = time
      }

      if (isOldDue) {
        /** Every log in an older folder, and those changed since the cutoff. */
        const oldPaths = (await Promise.all(days.filter(day => day.dayEnd < cutoff).map(day => listDayLogPaths(day.folder)))).flat()
        const resumed = (await statLogs(oldPaths)).filter(log => log.mtimeMs >= cutoff)

        update([...state.oldPaths], [])
        update([], resumed)
        state.oldPaths = new Set(resumed.map(log => log.filePath))
        lastOldAt = time
      }
    } else {
      /** New logs in today's and yesterday's folders, and the known logs likely to have changed. */
      const latestPaths = (await Promise.all([now, new Date(time - dayMs)].map(date => listDayLogPaths(dayFolderOf(sessionsFolder, date))))).flat()
      const newPaths = latestPaths.filter(filePath => !state.logs.has(filePath))
      const hotPaths = [...state.logs.values()].filter(log => log.mtimeMs >= time - hotMs || tracked.has(log.filePath)).map(log => log.filePath)

      update([...newPaths, ...hotPaths], await statLogs([...newPaths, ...hotPaths]))
    }

    return { logs: sortLogs([...state.logs.values()]), isFull }
  }

  /**
   * Name the logs every refresh stats, whatever their age, replacing the last list.
   * @param {Iterable<string>} filePaths - The logs.
   * @returns {void}
   */
  function track(filePaths) {
    tracked = new Set(filePaths)
  }

  return { list, track }
}

/**
 * Read a log's session id and working folder from its first line.
 * @param {string} filePath - The log file.
 * @returns {Promise<LogHead>} The session's id and folder.
 */
async function readHead(filePath) {
  /** The log's first bytes, its first line, and the session id in its file name. */
  const head = (await readRange(filePath, 0, headLength)).toString('utf8')
  const firstLine = head.split('\n', 1)[0]
  const idMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(filePath)
  const isComplete = head.includes('\n') || Buffer.byteLength(head) >= headLength
  if (!firstLine.includes('"session_meta"')) return { id: idMatch?.[1] ?? null, cwd: null, isComplete }

  /**
   * The quoted `cwd` value, and that value parsed. The first line can be far longer than the
   * head, so this takes `cwd` without parsing the line whole.
   */
  const cwdMatch = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(firstLine)
  const cwd = cwdMatch ? parseJson(cwdMatch[1]) : undefined
  return { id: idMatch?.[1] ?? null, cwd: typeof cwd === 'string' ? cwd : null, isComplete }
}

/**
 * Create a reader that reads each log's head once it's complete and keeps it.
 * @returns {{ read: (filePath: string, size: number) => Promise<LogHead>, retain: (filePaths: Iterable<string>) => void }} The reader.
 */
function createHeadReader() {
  /**
   * Each log's head, and the log's size when it was read, by path.
   * @type {Map<string, { head: LogHead, size: number }>}
   */
  const heads = new Map()

  /**
   * Read a log's head, again only while it was incomplete and the log has grown since, such as a
   * log caught before Codex finished writing its first line.
   * @param {string} filePath - The log file.
   * @param {number} size - The log's size in bytes.
   * @returns {Promise<LogHead>} The log's head.
   */
  async function read(filePath, size) {
    /** The log's cached head. */
    const cached = heads.get(filePath)

    if (cached && (cached.head.isComplete || size <= cached.size)) return cached.head

    /** The head read now. */
    const head = await readHead(filePath)

    heads.set(filePath, { head, size })

    return head
  }

  /**
   * Forget every log not in a list, such as logs that no longer exist or are too old.
   * @param {Iterable<string>} filePaths - The logs to keep.
   * @returns {void}
   */
  function retain(filePaths) {
    /** The logs to keep. */
    const kept = new Set(filePaths)

    for (const filePath of heads.keys()) {
      if (!kept.has(filePath)) heads.delete(filePath)
    }
  }

  return { read, retain }
}

export { createHeadReader, createLogIndex }
