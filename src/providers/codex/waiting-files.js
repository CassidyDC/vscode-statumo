/**
 * Codex waiting status files.
 * @file Share the private on-disk status format between the CLI wrapper and Statumo.
 */

import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { judgeFormat } from '../../files/formats.js'

/**
 * The formats of the waiting status files, by the rule in `formats.js`: a version changes only when a
 * reader of the previous one would misread the file, a reader accepts the newest format it knows and
 * the one before, and a change reaches every reader before the wrapper writes it. These files have
 * named their format from the start, so a file without one is refused. Keep the folder's `v1` name,
 * since a reader finds every format's files there.
 * @type {Readonly<import('../../files/formats.js').FileFormats>}
 */
const waitingFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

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
 * What one writer's snapshot holds:
 * - `read`: a valid snapshot, with when it was confirmed and each thread's status;
 * - `newer`: a snapshot in a format newer than this build reads, with when the file last changed;
 * - `skipped`: anything else, such as a file that can't be read or parsed, an older format, or another profile.
 * @typedef {{ state: 'read', snapshot: { confirmedAt: number, statuses: Map<string, { activity: string, waiting: string | null }> } } | { state: 'newer', mtimeMs: number } | { state: 'skipped' }} WaitingFile
 */

/**
 * Read and validate one writer's atomic snapshot.
 * @param {string} file - The snapshot path.
 * @param {string} home - The resolved Codex home for this read.
 * @param {import('../../files/formats.js').FileFormats} formats - The formats this build reads.
 * @returns {Promise<WaitingFile>} What the file holds.
 */
async function readSnapshot(file, home, formats) {
  try {
    /** The snapshot file, opened only if it is a regular path rather than a symlink. */
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

    try {
      /** The opened file's owner, size, and type. */
      const stat = await handle.stat()

      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > maxSnapshotBytes) return { state: 'skipped' }

      /** A bounded buffer and the content actually read into it. */
      const buffer = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)

      if (bytesRead !== stat.size) return { state: 'skipped' }

      /** The parsed snapshot, and how its format compares with what this build reads. */
      const data = JSON.parse(buffer.toString('utf8', 0, bytesRead))
      const format = judgeFormat(data, formats)

      if (format === 'newer') return { state: 'newer', mtimeMs: stat.mtimeMs }

      /** The writer's profile, confirmation time, and thread states. */
      const { codexHome, confirmedAt, threads } = data

      if (format !== 'current' || codexHome !== home || !Number.isSafeInteger(confirmedAt) || !Array.isArray(threads) || threads.length > maxThreads) return { state: 'skipped' }

      /** The validated status by thread ID. */
      const statuses = new Map()

      for (const entry of threads) {
        if (!entry || typeof entry.threadId !== 'string' || !threadIdPattern.test(entry.threadId) || statuses.has(entry.threadId)) return { state: 'skipped' }
        if (!['working', 'idle'].includes(entry.activity) || ![null, 'approval', 'input'].includes(entry.waiting) || (entry.activity === 'idle' && entry.waiting)) return { state: 'skipped' }

        statuses.set(entry.threadId, { activity: entry.activity, waiting: entry.waiting })
      }

      return { state: 'read', snapshot: { confirmedAt, statuses } }
    } finally {
      await handle.close()
    }
  } catch {
    return { state: 'skipped' }
  }
}

/**
 * The selected profile's readable snapshots, and why a writer's file was skipped.
 * @typedef {object} WaitingSnapshots
 * @property {Array<{ confirmedAt: number, statuses: Map<string, { activity: string, waiting: string | null }> }>} snapshots - The readable writers, with their confirmation times.
 * @property {import('../../usage/reasons.js').ReasonCode | null} reason - `newerFormat` when a writer confirmed lately wrote a format newer than this build reads, or null.
 */

/**
 * Read only the selected profile's private status snapshots. A file in a newer format counts only
 * when it changed within the time a writer can go unconfirmed, since only a live writer's file is current.
 * @param {string} home - The configured Codex home.
 * @param {object} [options] - What to accept.
 * @param {import('../../files/formats.js').FileFormats} [options.formats] - The formats this build reads.
 * @param {Date} [options.now] - The current time.
 * @returns {Promise<WaitingSnapshots>} The readable writers, and why one was skipped.
 */
async function readWaitingSnapshots(home, { formats = waitingFormats, now = new Date() } = {}) {
  try {
    /** The canonical home, private folder, and writer filenames. */
    const resolved = await fs.realpath(home)
    const directory = await statusDirectory(resolved)
    const names = (await fs.readdir(directory)).filter(name => writerName.test(name))

    if (names.length > maxWriters) return { snapshots: [], reason: null }

    /** What each writer's file holds. */
    const files = await Promise.all(names.map(name => readSnapshot(path.join(directory, name), resolved, formats)))

    /** Whether a live writer wrote a newer format. */
    const isNewer = files.some(file => file.state === 'newer' && now.getTime() - file.mtimeMs <= statusExpiryMs)

    return { snapshots: files.filter(file => file.state === 'read').map(file => file.snapshot), reason: isNewer ? 'newerFormat' : null }
  } catch {
    return { snapshots: [], reason: null }
  }
}

export { heartbeatMs, maxSnapshotBytes, maxThreads, readWaitingSnapshots, statusDirectory, statusExpiryMs, threadIdPattern, waitingFormats, writerName }
