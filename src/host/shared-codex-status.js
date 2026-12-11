/**
 * Shared Codex status.
 * @file Keep the app server's latest reading available to windows in the same VS Code profile.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { createCachedJson } from '../files/cached-json.js'
import { writeJsonAtomically } from '../files/files.js'
import { mergeLiveStatus } from '../providers/codex/live.js'
import { dateOrNull } from '../usage/model.js'

/**
 * The formats of the shared Codex status file, by the rule in `formats.js`: a version changes only
 * when a reader of the previous one would misread the file, a reader accepts the newest format it
 * knows and the one before, and a change reaches every reader before any writer. Files from before
 * 0.1.0 name no format, which is format 0. Each write is a whole, fresh reading, so a window that
 * can't read a file in a newer format writes its own reading over it.
 * @type {Readonly<import('../files/formats.js').FileFormats>}
 */
const sharedStatusFormats = Object.freeze({ write: 1, oldest: 0, newest: 1 })

/**
 * A fingerprint as the account tracker writes it: 64 hexadecimal digits.
 * @type {RegExp}
 */
const fingerprintPattern = /^[0-9a-f]{64}$/

/**
 * Restore the dates in a saved status. A status saved by an older Statumo has one `readAt` for the
 * whole answer, which both parts take, and no account fingerprint, so it's judged by its read times
 * alone.
 * @param {any} data - The stored status.
 * @returns {import('../providers/codex/live.js').LiveStatus | undefined} The status, if valid.
 */
function restoreStatus(data) {
  /** When the latest answer came. */
  const readAt = dateOrNull(data?.readAt)

  if (!readAt) return undefined

  /** Whether the status dates each part, as this version writes it. */
  const datesParts = Object.hasOwn(data, 'limitsReadAt') || Object.hasOwn(data, 'resetsReadAt')

  /** The limits and reset credits, with their dates restored. */
  const limits = data.limits && Object.fromEntries(Object.entries(data.limits).map(([id, limit]) => [
    id, limit && typeof limit === 'object' ? { ...limit, resetsAt: dateOrNull(limit.resetsAt), ...(limit.observedAt !== undefined && { observedAt: dateOrNull(limit.observedAt) }) } : limit,
  ]))

  /** The reset credits, with their expiration dates restored. */
  const resets = data.resets && {
    ...data.resets,
    credits: data.resets.credits?.map(credit => ({ ...credit, expiresAt: dateOrNull(credit.expiresAt) })) ?? null,
  }

  return {
    limits: limits ?? null,
    limitsReadAt: datesParts ? dateOrNull(data.limitsReadAt) : readAt,
    resets: resets ?? null,
    resetsReadAt: datesParts ? dateOrNull(data.resetsReadAt) : readAt,
    readAt,
    account: typeof data.account === 'string' && fingerprintPattern.test(data.account) ? data.account : null,
  }
}

/**
 * Open the profile's shared Codex readings, in separate files for each Codex home.
 * @param {string} directory - The extension's global storage folder.
 * @param {import('../files/formats.js').FileFormats} [formats] - The formats it reads and writes.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of a shared reading that holds up other extensions.
 * @returns {{ read: (home: string) => Promise<import('../providers/codex/live.js').LiveStatus | null>, write: (home: string, status: import('../providers/codex/live.js').LiveStatus) => Promise<void>, reason: (home: string) => import('../usage/reasons.js').ReasonCode | null }} The shared cache.
 */
function createSharedCodexStatus(directory, formats = sharedStatusFormats, { log } = {}) {
  /** The reader, which reuses unchanged readings. */
  const reader = createCachedJson(restoreStatus, formats, { name: 'the shared Codex usage file', log })

  /**
   * Find the file for a Codex home.
   * @param {string} home - The Codex home folder.
   * @returns {string} The status file's path.
   */
  const file = home => path.join(directory, `codex-status-${createHash('sha256').update(home).digest('hex')}.json`)

  /**
   * Read the latest status saved for a Codex home.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<import('../providers/codex/live.js').LiveStatus | null>} The saved status.
   */
  async function read(home) {
    return (await reader.read(file(home)))?.value ?? null
  }

  /**
   * Give why the last read of a Codex home's file failed. A file in an older format than this build
   * reads counts as none, since the next write replaces it.
   * @param {string} home - The Codex home folder.
   * @returns {import('../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, `newerFormat`, or null.
   */
  function reason(home) {
    /** Why the file's last read failed. */
    const failure = reader.reason(file(home))

    return failure === 'olderFormat' ? null : failure
  }

  /**
   * Publish a reading atomically so other windows never read a partial file. Each part keeps the
   * newer of this reading and the one another window may already have published, by its own read
   * time, unless the two belong to different accounts, when the newer answer replaces the other whole.
   * The reading keeps a fingerprint of its account, never the ID. A file in a format this build can't
   * read counts as none, so this reading replaces it.
   * @param {string} home - The Codex home folder.
   * @param {import('../providers/codex/live.js').LiveStatus} status - The reading.
   * @returns {Promise<void>} Resolves once the reading is available.
   */
  async function write(home, status) {
    /** The reading another window may already have published, unless it's in a format this build can't read. */
    const published = await read(home)
    const isOtherFormat = ['newerFormat', 'olderFormat'].includes(reader.reason(file(home)))
    const previous = isOtherFormat ? null : published

    /** The two readings merged. */
    const merged = mergeLiveStatus(previous, status)

    /** Whether the merged reading adds nothing to the published one. */
    const isUnchanged = previous && ['limitsReadAt', 'resetsReadAt', 'readAt'].every(key => merged[key]?.getTime() === previous[key]?.getTime()) && (merged.account ?? null) === previous.account

    if (isUnchanged) return

    /** The fields it keeps, which never include an account ID. */
    const { limits, limitsReadAt, resets, resetsReadAt, readAt, account = null } = merged

    await writeJsonAtomically(file(home), { version: formats.write, limits, limitsReadAt, resets, resetsReadAt, readAt, account })
  }

  return { read, write, reason }
}

export { createSharedCodexStatus, sharedStatusFormats }
