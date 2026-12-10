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
 * Restore the dates in a saved status. A status saved by an older Statumo has one `readAt` for the
 * whole answer, which both parts take.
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
  }
}

/**
 * Open the profile's shared Codex readings, in separate files for each Codex home.
 * @param {string} directory - The extension's global storage folder.
 * @returns {{ read: (home: string) => Promise<import('../providers/codex/live.js').LiveStatus | null>, write: (home: string, status: import('../providers/codex/live.js').LiveStatus) => Promise<void> }} The shared cache.
 */
function createSharedCodexStatus(directory) {
  /** The reader, which reuses unchanged readings. */
  const reader = createCachedJson(restoreStatus)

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
   * Publish a reading atomically so other windows never read a partial file. Each part keeps the
   * newer of this reading and the one another window may already have published, by its own read time.
   * @param {string} home - The Codex home folder.
   * @param {import('../providers/codex/live.js').LiveStatus} status - The reading.
   * @returns {Promise<void>} Resolves once the reading is available.
   */
  async function write(home, status) {
    /** The reading another window may already have published, and the two merged. */
    const previous = await read(home)
    const merged = mergeLiveStatus(previous, status)

    /** Whether the merged reading adds nothing to the published one. */
    const isUnchanged = previous && ['limitsReadAt', 'resetsReadAt', 'readAt'].every(key => merged[key]?.getTime() === previous[key]?.getTime())

    if (!isUnchanged) await writeJsonAtomically(file(home), merged)
  }

  return { read, write }
}

export { createSharedCodexStatus }
