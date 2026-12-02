/**
 * Shared Codex status.
 * @file Keep the app server's latest reading available to windows in the same VS Code profile.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { createCachedJson } from '../files/cached-json.js'
import { writeJsonAtomically } from '../files/files.js'
import { dateOrNull } from '../usage/model.js'

/**
 * Restore the dates in a saved status.
 * @param {any} data - The stored status.
 * @returns {import('../providers/codex/live.js').LiveStatus | undefined} The status, if valid.
 */
function restoreStatus(data) {
  /** When the status was read. */
  const readAt = dateOrNull(data?.readAt)

  if (!readAt) return undefined

  /** The limits and reset credits, with their dates restored. */
  const limits = data.limits && Object.fromEntries(Object.entries(data.limits).map(([id, limit]) => [
    id, limit && { ...limit, resetsAt: dateOrNull(limit.resetsAt) },
  ]))

  /** The reset credits, with their expiration dates restored. */
  const resets = data.resets && {
    ...data.resets,
    credits: data.resets.credits?.map(credit => ({ ...credit, expiresAt: dateOrNull(credit.expiresAt) })) ?? null,
  }
  return { readAt, limits, resets }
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
   * Publish a reading atomically so other windows never read a partial file.
   * @param {string} home - The Codex home folder.
   * @param {import('../providers/codex/live.js').LiveStatus} status - The reading.
   * @returns {Promise<void>} Resolves once the reading is available.
   */
  async function write(home, status) {
    /** The reading another window may already have published. */
    const previous = await read(home)

    if (!previous || status.readAt >= previous.readAt) await writeJsonAtomically(file(home), status)
  }

  return { read, write }
}

export { createSharedCodexStatus }
