/**
 * Claude Code session files.
 * @file Read the session files the Usage mod writes to `statumo/sessions/`, newest first, read each process's status for a session, and delete old files.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { createCachedJson } from '../../files/cached-json.js'
import { listNames, statFile } from '../../files/files.js'
import { dateOrNull, finiteOrNull } from '../../usage/model.js'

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
 * The folder that holds each process's status file for a session.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @returns {string} The status files' folder.
 */
function statusFolder(configDirectory, id) {
  return path.join(sessionsFolder(configDirectory), `${id}${statusFolderSuffix}`)
}

/**
 * Create a reader of the session files, reusing each file's reading while it's unchanged.
 * @returns {(configDirectory: string) => Promise<ClaudeSession[]>} Reads the valid session files, newest first.
 */
function createSessionReader() {
  /** The session files' reader. */
  const reader = createCachedJson(toSession)

  /**
   * Read every valid session file, newest first.
   * @param {string} configDirectory - The Claude config folder.
   * @returns {Promise<ClaudeSession[]>} The sessions.
   */
  async function readSessions(configDirectory) {
    /** The session files. */
    const filePaths = await listSessionFiles(sessionsFolder(configDirectory))

    reader.retain(filePaths)

    /** Each file's reading, or null for a file that's gone or invalid. */
    const readings = await Promise.all(filePaths.map(reader.read))

    return readings
      .map((reading, index) => reading && { id: path.basename(filePaths[index], '.json'), reading })
      .filter(Boolean)
      .map(({ id, reading: { value: { chatAt, ...value }, mtimeMs } }) => ({ id, ...value, updatedAt: chatAt ?? new Date(mtimeMs) }))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
  }

  return readSessions
}

/**
 * Create a reader of a session's status files, one from each Claude Code process that reports the
 * session, reusing each file's reading while it's unchanged.
 * @returns {(configDirectory: string, id: string) => Promise<ClaudeProcessStatus[]>} Reads the statuses of the processes that haven't ended.
 */
function createStatusReader() {
  /** The status files' reader. */
  const reader = createCachedJson(toStatus)

  /**
   * Read the session's status from each process that hasn't ended.
   * @param {string} configDirectory - The Claude config folder.
   * @param {string} id - The session's id.
   * @returns {Promise<ClaudeProcessStatus[]>} The statuses, each dated by when its process last confirmed it.
   */
  async function readStatuses(configDirectory, id) {
    /** The session's status files. */
    const folder = statusFolder(configDirectory, id)
    const filePaths = (await listNames(folder)).filter(name => name.endsWith('.json')).map(name => path.join(folder, name))

    reader.retain(filePaths)

    /** Each file's reading, or null for a file that's gone, invalid, or from an ended process. */
    const readings = await Promise.all(filePaths.map(reader.read))

    return readings
      .filter(reading => reading?.value)
      .map(({ value, mtimeMs }) => ({ waiting: value.waiting, statusAt: value.statusAt ?? new Date(mtimeMs) }))
  }

  return readStatuses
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

export { createSessionReader, createStatusReader, pruneClaudeSessions }
