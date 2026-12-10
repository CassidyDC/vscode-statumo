/**
 * Codex session logs.
 * @file Keep an index of recent Codex session logs, and read each log's session id and working folder from its head,
 * keeping what was known of a log or a folder that can't be read.
 */

import path from 'node:path'
import { listNamesOrNull, parseJson, readRange, statFile } from '../../files/files.js'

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
 * @returns {Promise<string[] | null>} The names, such as `2026` or `11`, or null when the folder can't be listed.
 */
async function listNumbered(folder) {
  return (await listNamesOrNull(folder))?.filter(name => /^\d+$/.test(name)).sort((a, b) => Number(b) - Number(a)) ?? null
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
 * @returns {Promise<string[] | null>} The paths, or null when the folder can't be listed.
 */
async function listDayLogPaths(folder) {
  return (await listNamesOrNull(folder))
    ?.filter(name => name.startsWith('rollout-') && name.endsWith('.jsonl'))
    .map(name => path.join(folder, name)) ?? null
}

/**
 * List the day folders under the sessions folder, with when each day ends, and the folders that
 * couldn't be listed, under which the logs already known are kept.
 * @param {string} sessionsFolder - Codex's `sessions` folder.
 * @returns {Promise<{ days: Array<{ folder: string, dayEnd: number }>, failed: string[] }>} The day folders, and the folders that couldn't be listed.
 */
async function listDayFolders(sessionsFolder) {
  /** The day folders found so far, and the folders that couldn't be listed. */
  const days = []
  const failed = []

  /**
   * List a folder's numeric names, noting a folder that can't be listed.
   * @param {string} folder - The folder.
   * @returns {Promise<string[]>} The names, or none when the folder can't be listed.
   */
  const listOrNote = async folder => {
    /** The names, or null. */
    const names = await listNumbered(folder)

    if (!names) failed.push(folder)

    return names ?? []
  }

  for (const year of await listOrNote(sessionsFolder)) {
    for (const month of await listOrNote(path.join(sessionsFolder, year))) {
      for (const day of await listOrNote(path.join(sessionsFolder, year, month))) {
        days.push({ folder: path.join(sessionsFolder, year, month, day), dayEnd: new Date(Number(year), Number(month) - 1, Number(day) + 1).getTime() })
      }
    }
  }

  return { days, failed }
}

/**
 * Whether a file lies inside one of a list of folders.
 * @param {string} filePath - The file.
 * @param {readonly string[]} folders - The folders.
 * @returns {boolean} True when the file is under one of them.
 */
function isUnder(filePath, folders) {
  return folders.some(folder => filePath.startsWith(folder + path.sep))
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
 *
 * A folder that can't be listed keeps the logs already known under it, and a log that can't be
 * stat-ed keeps its last stats, so one unreadable folder or log doesn't drop the logs it holds.
 * @param {object} [options] - How to stat.
 * @param {(filePath: string) => Promise<{ size: number, mtimeMs: number } | undefined>} [options.stat] - Stats a file, or resolves undefined when it's gone.
 * @returns {{ list: (sessionsFolder: string, now: Date, options?: { full?: boolean }) => Promise<{ logs: LogFile[], isFull: boolean, reason: 'unreadable' | null }>, track: (filePaths: Iterable<string>) => void }} The index.
 */
function createLogIndex({ stat = statFile } = {}) {
  /**
   * The sessions folder the index belongs to, each known log by path, and the known logs from old folders.
   * @type {{ folder: string | null, logs: Map<string, LogFile>, oldPaths: Set<string> }}
   */
  const state = { folder: null, logs: new Map(), oldPaths: new Set() }

  /** When the last full and old-folder passes ran, the logs always stat-ed, and whether this pass couldn't list a folder or stat a log. */
  let lastFullAt = -Infinity
  let lastOldAt = -Infinity
  let tracked = new Set()
  let isUnreadable = false

  /**
   * Stat logs in parallel, keeping those that still exist. A log that can't be stat-ed keeps its last
   * stats, or is left out when it has none.
   * @param {string[]} filePaths - The logs.
   * @returns {Promise<LogFile[]>} The logs' stats.
   */
  async function statLogs(filePaths) {
    /** Each log's stats, or its last stats when it can't be stat-ed. */
    const stats = await Promise.all(filePaths.map(async filePath => {
      try {
        return await stat(filePath)
      } catch {
        isUnreadable = true
        return state.logs.get(filePath)
      }
    }))
    return filePaths.flatMap((filePath, index) => (stats[index] ? [{ filePath, size: stats[index].size, mtimeMs: stats[index].mtimeMs }] : []))
  }

  /**
   * List the logs in day folders, keeping the logs already known under any folder that can't be listed.
   * @param {Array<{ folder: string }>} days - The day folders.
   * @param {string[]} failed - The folders above them that couldn't be listed.
   * @param {Iterable<string>} known - The logs already known that these folders hold.
   * @returns {Promise<string[]>} The logs' paths.
   */
  async function listLogPaths(days, failed, known) {
    /** Each day folder's logs, or null when it can't be listed. */
    const listings = await Promise.all(days.map(day => listDayLogPaths(day.folder)))

    /** Every folder that couldn't be listed. */
    const unlisted = [...failed, ...days.filter((_, index) => !listings[index]).map(day => day.folder)]

    if (unlisted.length) isUnreadable = true

    return [...new Set([...listings.flatMap(paths => paths ?? []), ...[...known].filter(filePath => isUnder(filePath, unlisted))])]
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
   * @returns {Promise<{ logs: LogFile[], isFull: boolean, reason: 'unreadable' | null }>} The logs, whether a full pass ran, and `unreadable` when a folder couldn't be listed or a log stat-ed.
   */
  async function list(sessionsFolder, now, { full = false } = {}) {
    isUnreadable = false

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
      /** Every day folder, split at the cutoff, and the folders above them that couldn't be listed. */
      const { days, failed } = await listDayFolders(sessionsFolder)

      if (isFull) {
        /** Every log in a recent folder, and their stats. */
        const recentPaths = await listLogPaths(days.filter(day => day.dayEnd >= cutoff), failed, [...state.logs.keys()].filter(filePath => !state.oldPaths.has(filePath)))
        const recent = await statLogs(recentPaths)

        for (const filePath of [...state.logs.keys()]) {
          if (!state.oldPaths.has(filePath)) state.logs.delete(filePath)
        }

        update(recentPaths, recent)
        lastFullAt = time
      }

      if (isOldDue) {
        /** Every log in an older folder, and those changed since the cutoff. */
        const oldPaths = await listLogPaths(days.filter(day => day.dayEnd < cutoff), failed, state.oldPaths)
        const resumed = (await statLogs(oldPaths)).filter(log => log.mtimeMs >= cutoff)

        update([...state.oldPaths], [])
        update([], resumed)
        state.oldPaths = new Set(resumed.map(log => log.filePath))
        lastOldAt = time
      }
    } else {
      /** Today's and yesterday's logs, or null for a folder that can't be listed, whose known logs stay. */
      const listings = await Promise.all([now, new Date(time - dayMs)].map(date => listDayLogPaths(dayFolderOf(sessionsFolder, date))))

      if (listings.includes(null)) isUnreadable = true

      /** New logs in those folders, and the known logs likely to have changed. */
      const newPaths = listings.flatMap(paths => paths ?? []).filter(filePath => !state.logs.has(filePath))
      const hotPaths = [...state.logs.values()].filter(log => log.mtimeMs >= time - hotMs || tracked.has(log.filePath)).map(log => log.filePath)

      update([...newPaths, ...hotPaths], await statLogs([...newPaths, ...hotPaths]))
    }

    return { logs: sortLogs([...state.logs.values()]), isFull, reason: isUnreadable ? 'unreadable' : null }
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
 * @returns {{ read: (filePath: string, size: number) => Promise<LogHead | null>, retain: (filePaths: Iterable<string>) => void }} The reader.
 */
function createHeadReader() {
  /**
   * Each log's head, and the log's size when it was read, by path.
   * @type {Map<string, { head: LogHead, size: number }>}
   */
  const heads = new Map()

  /**
   * Read a log's head, again only while it was incomplete and the log has grown since, such as a
   * log caught before Codex finished writing its first line. A log that can't be read keeps the
   * head read before.
   * @param {string} filePath - The log file.
   * @param {number} size - The log's size in bytes.
   * @returns {Promise<LogHead | null>} The log's head, or null when it can't be read and wasn't read before.
   */
  async function read(filePath, size) {
    /** The log's cached head. */
    const cached = heads.get(filePath)

    if (cached && (cached.head.isComplete || size <= cached.size)) return cached.head

    /** The head read now. */
    let head

    try {
      head = await readHead(filePath)
    } catch {
      return cached?.head ?? null
    }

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
