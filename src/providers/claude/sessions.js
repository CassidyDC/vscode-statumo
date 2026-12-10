/**
 * Claude Code session files.
 * @file Read the session files the Usage mod writes to `statumo/sessions/`, newest first, read each process's status for a session, and delete old files.
 * A folder or file that can't be read keeps its last listing or reading, and a file in a format Statumo doesn't read is skipped.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { createCachedJson } from '../../files/cached-json.js'
import { listNames, listNamesOrNull, statFile } from '../../files/files.js'
import { defaultWorkingStaleMs, statusStaleMs } from '../../usage/activity.js'
import { dateOrNull, finiteOrNull } from '../../usage/model.js'

/**
 * The formats of the Usage mod's session, status, and limits files that this build reads, and the one
 * its mod writes, by the rule in `formats.js`: a version changes only when a reader of the previous
 * one would misread the file, a reader accepts the newest format it knows and the one before, and a
 * change reaches every reader before the mod writes it. Files from a mod older than 0.6.0 name no
 * format, which is format 0. The mod's `register.js` names the same version it writes, and
 * `claude-mod/README.md` the rule.
 * @type {Readonly<import('../../files/formats.js').FileFormats>}
 */
const modFileFormats = Object.freeze({ write: 1, oldest: 0, newest: 1 })

/**
 * The reason codes for a file skipped for its format, which count only for a session that's live.
 * @type {readonly string[]}
 */
const formatCodes = Object.freeze(['newerFormat', 'olderFormat'])

/**
 * One session file, dated by when its chat last changed.
 * @typedef {object} ClaudeSession
 * @property {string} id - The session's id, from its file's name.
 * @property {string | null} cwd - The session's project root.
 * @property {string | null} transcriptPath - The session's transcript, or null when it keeps none.
 * @property {import('../../usage/model.js').ContextReading | null} context - The session's context use.
 * @property {'working' | 'idle' | null} activity - Whether a turn was running when the mod last wrote, or null from a mod too old to say.
 * @property {Date} updatedAt - When the chat last changed: the time the mod wrote with it, or for a mod too old to write one, when the file last changed.
 */

/**
 * What one Claude Code process last reported about a session's wait on the person.
 * @typedef {object} ClaudeProcessStatus
 * @property {'approval' | 'input' | 'other' | null} waiting - What the session waits on in that process, or null.
 * @property {Date} statusAt - When the process last confirmed its status.
 */

/**
 * The suffix of the folder beside a session's file that holds each process's status file.
 * @type {string}
 */
const statusFolderSuffix = '.status'

/**
 * The folder the Usage mod writes session files to.
 * @param {string} configDirectory - The Claude config folder.
 * @returns {string} The session files' folder.
 */
function sessionsFolder(configDirectory) {
  return path.join(configDirectory, 'statumo', 'sessions')
}

/**
 * Turn a session file's JSON into its fields, or reject it when it isn't a session file.
 * @param {any} data - The parsed JSON.
 * @returns {Omit<ClaudeSession, 'id' | 'updatedAt'> & { chatAt: Date | null } | undefined} The fields, with the chat's time when the mod wrote one, or undefined.
 */
function toSession(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined

  /** The file's context reading, when it has one. */
  const context = data.context && typeof data.context === 'object' ? data.context : null

  return {
    cwd: typeof data.cwd === 'string' && data.cwd ? data.cwd : null,
    transcriptPath: typeof data.transcriptPath === 'string' && data.transcriptPath ? data.transcriptPath : null,
    context: context && {
      tokens: finiteOrNull(context.tokens),
      window: finiteOrNull(context.window),
      percent: finiteOrNull(context.percent),
    },
    activity: data.activity === 'working' || data.activity === 'idle' ? data.activity : null,
    chatAt: dateOrNull(data.chatAt),
  }
}

/**
 * Turn a status file's JSON into a process's status, or reject it when it isn't one or its process has ended.
 * A wait whose reason Statumo doesn't know is kept as a wait without a reason.
 * @param {any} data - The parsed JSON.
 * @returns {Omit<ClaudeProcessStatus, 'statusAt'> & { statusAt: Date | null } | null | undefined} The status, null for an ended process, or undefined.
 */
function toStatus(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  if (data.isEnded === true) return null

  /** What the process waits on. */
  const waiting = typeof data.waiting === 'string' && data.waiting ? (['approval', 'input'].includes(data.waiting) ? data.waiting : 'other') : null

  return { waiting, statusAt: dateOrNull(data.statusAt) }
}

/**
 * List the session files in the folder.
 * @param {string} folder - The session files' folder.
 * @returns {Promise<string[]>} The files' paths.
 */
async function listSessionFiles(folder) {
  return (await listNames(folder)).filter(name => name.endsWith('.json')).map(name => path.join(folder, name))
}

/**
 * Create a lister of one folder's JSON files at a time that keeps the last listing of a folder that
 * can't be listed.
 * @returns {{ list: (folder: string) => Promise<string[]>, isKept: () => boolean }} Lists a folder's JSON files, and tells whether the last list was kept after the folder couldn't be listed.
 */
function createJsonLister() {
  /** The folder last listed, its files, and whether that listing was kept after a failure. */
  let last = { folder: null, filePaths: [] }
  let isLastKept = false

  /**
   * List a folder's JSON files, or its last listing when it can't be listed.
   * @param {string} folder - The folder.
   * @returns {Promise<string[]>} The files' paths.
   */
  async function list(folder) {
    /** The folder's names, or null when it can't be listed. */
    const names = await listNamesOrNull(folder)

    isLastKept = !names

    if (!names) return last.folder === folder ? last.filePaths : []

    last = { folder, filePaths: names.filter(name => name.endsWith('.json')).map(name => path.join(folder, name)) }
    return last.filePaths
  }

  /**
   * Whether the last list was kept after the folder couldn't be listed.
   * @returns {boolean} True when the folder couldn't be listed.
   */
  const isKept = () => isLastKept
  return { list, isKept }
}

/**
 * Give why a read of some files failed: the listing, or the first file that failed. A file skipped for
 * its format counts only when it's current, since the files of ended sessions stay for days.
 * @param {boolean} isListingKept - Whether the folder couldn't be listed.
 * @param {import('../../files/cached-json.js').CachedJsonReader<unknown>} reader - The files' reader.
 * @param {readonly string[]} filePaths - The files read.
 * @param {(filePath: string) => Promise<boolean>} isCurrent - Whether a file skipped for its format belongs to a live session.
 * @returns {Promise<import('../../usage/reasons.js').ReasonCode | null>} `unreadable`, `invalidResponse`, `newerFormat`, `olderFormat`, or null.
 */
async function filesReason(isListingKept, reader, filePaths, isCurrent) {
  if (isListingKept) return 'unreadable'

  for (const filePath of filePaths) {
    /** Why the file's last read failed. */
    const reason = reader.reason(filePath)

    if (reason && (!formatCodes.includes(reason) || await isCurrent(filePath))) return reason
  }

  return null
}

/**
 * Whether a file changed within a cut-off. A file skipped for its format can't be read, so its
 * modified time stands in for the time inside it.
 * @param {string} filePath - The file.
 * @param {number} cutoffMs - How long ago it may have changed.
 * @param {Date} now - The current time.
 * @returns {Promise<boolean>} True when it changed within the cut-off.
 */
async function isRecent(filePath, cutoffMs, now) {
  /** The file's stats, or undefined when it's gone or can't be read. */
  const stats = await statFile(filePath).catch(() => undefined)

  return Boolean(stats) && now.getTime() - stats.mtimeMs <= cutoffMs
}

/**
 * The folder that holds each process's status file for a session.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @returns {string} The status files' folder.
 */
function statusFolder(configDirectory, id) {
  return path.join(sessionsFolder(configDirectory), `${id}${statusFolderSuffix}`)
}

/**
 * Whether a session file skipped for its format belongs to a live session: one whose file changed
 * within the cut-off for a working session, or with a process whose status file changed within the
 * cut-off for a status, by the rules in `activity.js`.
 * @param {string} filePath - The session file.
 * @param {Date} now - The current time.
 * @returns {Promise<boolean>} True when the session is live.
 */
async function isLiveSession(filePath, now) {
  if (await isRecent(filePath, defaultWorkingStaleMs, now)) return true

  /** The session's status files' folder, and their names. */
  const statuses = filePath.replace(/\.json$/u, statusFolderSuffix)
  const names = (await listNamesOrNull(statuses)) ?? []

  for (const name of names.filter(entry => entry.endsWith('.json'))) {
    if (await isRecent(path.join(statuses, name), statusStaleMs, now)) return true
  }

  return false
}

/**
 * Create a reader of the session files, reusing each file's reading while it's unchanged.
 * @param {import('../../files/formats.js').FileFormats} [formats] - The formats it reads.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of a session file that holds up other extensions.
 * @returns {((configDirectory: string, now?: Date) => Promise<ClaudeSession[]>) & { reason: () => import('../../usage/reasons.js').ReasonCode | null }} Reads the valid session files, newest first, and gives why its last read failed.
 */
function createSessionReader(formats = modFileFormats, { log } = {}) {
  /** The session files' reader, the folder's lister, and why the last read failed. */
  const reader = createCachedJson(toSession, formats, { name: 'a Usage mod session file', log })
  const lister = createJsonLister()
  let lastReason = null

  /**
   * Read every valid session file, newest first.
   * @param {string} configDirectory - The Claude config folder.
   * @param {Date} [now] - The current time, which tells a live session's file from an ended one's.
   * @returns {Promise<ClaudeSession[]>} The sessions.
   */
  async function readSessions(configDirectory, now = new Date()) {
    /** The session files. */
    const filePaths = await lister.list(sessionsFolder(configDirectory))

    reader.retain(filePaths)

    /** Each file's reading, or null for a file that's gone or invalid. */
    const readings = await Promise.all(filePaths.map(reader.read))

    lastReason = await filesReason(lister.isKept(), reader, filePaths, filePath => isLiveSession(filePath, now))

    return readings
      .map((reading, index) => reading && { id: path.basename(filePaths[index], '.json'), reading })
      .filter(Boolean)
      .map(({ id, reading: { value: { chatAt, ...value }, mtimeMs } }) => ({ id, ...value, updatedAt: chatAt ?? new Date(mtimeMs) }))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
  }

  /**
   * Give why the last read of the session files failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, `newerFormat`, `olderFormat`, or null.
   */
  const reason = () => lastReason
  return Object.assign(readSessions, { reason })
}

/**
 * Create a reader of a session's status files, one from each Claude Code process that reports the
 * session, reusing each file's reading while it's unchanged.
 * @param {import('../../files/formats.js').FileFormats} [formats] - The formats it reads.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of a status file that holds up other extensions.
 * @returns {((configDirectory: string, id: string, now?: Date) => Promise<ClaudeProcessStatus[]>) & { reason: () => import('../../usage/reasons.js').ReasonCode | null }} Reads the statuses of the processes that haven't ended, and gives why its last read failed.
 */
function createStatusReader(formats = modFileFormats, { log } = {}) {
  /** The status files' reader, the folder's lister, and why the last read failed. */
  const reader = createCachedJson(toStatus, formats, { name: 'a Usage mod status file', log })
  const lister = createJsonLister()
  let lastReason = null

  /**
   * Read the session's status from each process that hasn't ended.
   * @param {string} configDirectory - The Claude config folder.
   * @param {string} id - The session's id.
   * @param {Date} [now] - The current time, which tells a live process's status file from one whose process quit.
   * @returns {Promise<ClaudeProcessStatus[]>} The statuses, each dated by when its process last confirmed it.
   */
  async function readStatuses(configDirectory, id, now = new Date()) {
    /** The session's status files. */
    const filePaths = await lister.list(statusFolder(configDirectory, id))

    reader.retain(filePaths)

    /** Each file's reading, or null for a file that's gone, invalid, or from an ended process. */
    const readings = await Promise.all(filePaths.map(reader.read))

    lastReason = await filesReason(lister.isKept(), reader, filePaths, filePath => isRecent(filePath, statusStaleMs, now))

    return readings
      .filter(reading => reading?.value)
      .map(({ value, mtimeMs }) => ({ waiting: value.waiting, statusAt: value.statusAt ?? new Date(mtimeMs) }))
  }

  /**
   * Give why the last read of the status files failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, `newerFormat`, `olderFormat`, or null.
   */
  const reason = () => lastReason
  return Object.assign(readStatuses, { reason })
}

/**
 * Delete session files that haven't changed in `maxAgeMs`, and process status files that haven't changed
 * in `statusMaxAgeMs`, with any status folder left empty.
 *
 * The mod can't delete files on every Claude Code version, so the folder would otherwise keep one file for
 * every session ever run, and one status file for every process that died without ending its session. A
 * live process rewrites its status file every minute, so a day without a change means it's gone.
 * @param {object} options - What to prune.
 * @param {string} options.configDirectory - The Claude config folder.
 * @param {number} options.maxAgeMs - How old a session file must be to delete it.
 * @param {number} [options.statusMaxAgeMs] - How old a status file must be to delete it.
 * @param {Date} options.now - The current time.
 * @returns {Promise<number>} How many files were deleted.
 */
async function pruneClaudeSessions({ configDirectory, maxAgeMs, statusMaxAgeMs = 86_400_000, now }) {
  /** The session files' folder, and how many files were deleted so far. */
  const folder = sessionsFolder(configDirectory)
  let deleted = 0

  /**
   * Delete a file when it's older than an age.
   * @param {string} filePath - The file.
   * @param {number} ageMs - How old it must be.
   * @returns {Promise<void>} Resolves once deleted or kept.
   */
  const pruneFile = async (filePath, ageMs) => {
    /** The file's stats. */
    const stats = await statFile(filePath)
    if (!stats?.isFile() || now.getTime() - stats.mtimeMs < ageMs) return
    await fs.rm(filePath, { force: true })
    deleted += 1
  }

  for (const filePath of await listSessionFiles(folder)) await pruneFile(filePath, maxAgeMs)

  for (const name of (await listNames(folder)).filter(entry => entry.endsWith(statusFolderSuffix))) {
    /** The session's status folder. */
    const statuses = path.join(folder, name)

    for (const statusPath of await listSessionFiles(statuses)) await pruneFile(statusPath, statusMaxAgeMs)

    // Removing a folder only works once it's empty, which leaves a live process's folder in place.
    await fs.rmdir(statuses).catch(() => {})
  }

  return deleted
}

export { createSessionReader, createStatusReader, modFileFormats, pruneClaudeSessions }
