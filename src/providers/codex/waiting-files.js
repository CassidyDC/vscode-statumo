/**
 * Codex waiting status files.
 * @file Share the private on-disk status format between the CLI wrapper and Statumo.
 */

import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

/** The format version accepted by this reader and writer. */
const statusVersion = 1

/** How often a connected writer confirms its snapshot, in milliseconds. */
const heartbeatMs = 5_000

/** How long a writer can go unconfirmed, in milliseconds. */
const statusExpiryMs = 15_000

/** The maximum number of threads and bytes in one snapshot. */
const maxThreads = 256

/** The byte limit for one snapshot, including its metadata. */
const maxSnapshotBytes = 64 * 1024

/** The largest number of writers to consider together. */
const maxWriters = 64

/** A writer's process ID and a random suffix that distinguishes it from reused process IDs. */
const writerName = /^(\d+)-[\da-f-]{36}\.json$/u

/** A thread ID that can be used as a key without storing arbitrary message data. */
const threadIdPattern = /^[\w-]{1,120}$/u

/**
 * Find the private status folder for a canonical Codex home.
 * @param {string} home - The verified Codex home.
 * @param {boolean} [create] - Whether the writer should create the folder.
 * @returns {Promise<string>} The private status folder.
 */
async function statusDirectory(home, create = false) {
  /** The status folder inside this profile. */
  const directory = path.join(home, 'statumo-waiting-v1')

  if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 })

  /** The folder's own metadata, without following symlinks. */
  const stat = await fs.lstat(directory)

  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('Codex waiting status requires a private folder')

  return directory
}

/**
 * Read and validate one writer's atomic snapshot.
 * @param {string} file - The snapshot path.
 * @param {string} home - The resolved Codex home for this read.
 * @returns {Promise<object|null>} A validated snapshot, if one could be read.
 */
async function readSnapshot(file, home) {
  try {
    /** The snapshot file, opened only if it is a regular path rather than a symlink. */
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

    try {
      /** The opened file's owner, size, and type. */
      const stat = await handle.stat()

      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > maxSnapshotBytes) return null

      /** A bounded buffer and the content actually read into it. */
      const buffer = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)

      if (bytesRead !== stat.size) return null

      /** The writer's version, profile, confirmation time, and thread states. */
      const { version, codexHome, confirmedAt, threads } = JSON.parse(buffer.toString('utf8', 0, bytesRead))

      if (version !== statusVersion || codexHome !== home || !Number.isSafeInteger(confirmedAt) || !Array.isArray(threads) || threads.length > maxThreads) return null

      /** The validated status by thread ID. */
      const statuses = new Map()

      for (const entry of threads) {
        if (!entry || typeof entry.threadId !== 'string' || !threadIdPattern.test(entry.threadId) || statuses.has(entry.threadId)) return null
        if (!['working', 'idle'].includes(entry.activity) || ![null, 'approval', 'input'].includes(entry.waiting) || (entry.activity === 'idle' && entry.waiting)) return null

        statuses.set(entry.threadId, { activity: entry.activity, waiting: entry.waiting })
      }

      return { confirmedAt, statuses }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/**
 * Read only the selected profile's private status snapshots.
 * @param {string} home - The configured Codex home.
 * @returns {Promise<object[]>} The readable writers, including their confirmation times.
 */
async function readWaitingSnapshots(home) {
  try {
    /** The canonical home, private folder, and writer filenames. */
    const resolved = await fs.realpath(home)
    const directory = await statusDirectory(resolved)
    const names = (await fs.readdir(directory)).filter(name => writerName.test(name))

    if (names.length > maxWriters) return []

    /** The independently readable snapshots. */
    const snapshots = await Promise.all(names.map(name => readSnapshot(path.join(directory, name), resolved)))

    return snapshots.filter(Boolean)
  } catch {
    return []
  }
}

export { heartbeatMs, maxSnapshotBytes, maxThreads, readWaitingSnapshots, statusDirectory, statusExpiryMs, statusVersion, threadIdPattern, writerName }
