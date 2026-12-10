/**
 * Gemini status snapshots.
 * @file Share bounded, private status-line readings between Antigravity CLI and Statumo.
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { judgeFormat } from '../../files/formats.js'
import { boundedNumber, readContext, readingText, readQuota } from './readings.js'

/** The Antigravity CLI profile subdirectory for Statumo's readings, whose `v1` name stays for every format, since the helper's path names it. */
const snapshotFolder = '.gemini/antigravity-cli/statumo-v1'

/**
 * The formats of the stored readings, by the rule in `formats.js`: a version changes only when a
 * reader of the previous one would misread the file, a reader accepts the newest format it knows and
 * the one before, and a change reaches every reader before the helper writes it. These files have
 * named their format from the start, so a file without one is refused. Each write is a whole reading,
 * so the helper writes over a file in a format it can't read, dropping only the plan it carries
 * forward until Antigravity reports it again.
 * @type {Readonly<import('../../files/formats.js').FileFormats>}
 */
const snapshotFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

/** The maximum bytes in a stored reading. */
const maxSnapshotBytes = 16 * 1024

/** The format of a snapshot filename or account fingerprint. */
const fingerprintPattern = /^[a-f0-9]{64}$/u

/**
 * Find or create a private snapshot directory.
 * @param {string} directory - The selected snapshot directory.
 * @param {boolean} [create] - Whether to create it.
 * @returns {Promise<boolean>} Whether the directory is private to the current user.
 */
async function isPrivateDirectory(directory, create = false) {
  if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 })

  /** The folder's own metadata, without following a symlink. */
  const stat = await fs.lstat(directory)
  return stat.isDirectory() && isPrivate(stat)
}

/**
 * Check that a file or directory belongs to the current user alone.
 * @param {import('node:fs').Stats} stat - The path's metadata.
 * @returns {boolean} Whether the owner and mode are private.
 */
function isPrivate(stat) {
  return stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0
}

/**
 * Fingerprint an identifier without storing it in plain text.
 * @param {string} value - The identifier to fingerprint.
 * @returns {string} Its SHA-256 digest.
 */
function fingerprint(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * What one stored reading holds:
 * - `read`: a reading in a format this build reads, with when the file last changed;
 * - `newer`: a reading in a format newer than this build reads, with when the file last changed;
 * - `skipped`: anything else, such as a file that's missing, not private, can't be parsed, or in an older format.
 * @typedef {{ state: 'read', data: any, mtimeMs: number } | { state: 'newer', mtimeMs: number } | { state: 'skipped' }} SnapshotFile
 */

/**
 * Read the metadata and contents of one private snapshot without following a symlink.
 * @param {string} file - The snapshot path.
 * @param {import('../../files/formats.js').FileFormats} formats - The formats this build reads.
 * @returns {Promise<SnapshotFile>} What the file holds.
 */
async function readSnapshot(file, formats) {
  try {
    /** The already-open file, which must be regular, owned by the user, and small. */
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

    try {
      /** The open file's metadata. */
      const stat = await handle.stat()

      if (!stat.isFile() || !isPrivate(stat) || stat.size > maxSnapshotBytes) return { state: 'skipped' }

      /** A bounded buffer that can detect a file growing after the stat. */
      const buffer = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)

      if (bytesRead !== stat.size) return { state: 'skipped' }

      /** The parsed snapshot, and how its format compares with what this build reads. */
      const data = JSON.parse(buffer.toString('utf8', 0, bytesRead))
      const format = judgeFormat(data, formats)

      if (format === 'newer') return { state: 'newer', mtimeMs: stat.mtimeMs }
      return format === 'current' ? { state: 'read', data, mtimeMs: stat.mtimeMs } : { state: 'skipped' }
    } finally {
      await handle.close()
    }
  } catch {
    return { state: 'skipped' }
  }
}

/**
 * Publish only the fields Statumo needs from one CLI status-line update.
 * @param {string} directory - The selected snapshot directory.
 * @param {any} payload - The CLI status-line JSON.
 * @param {number} [now] - The observation time in epoch milliseconds.
 * @param {import('../../files/formats.js').FileFormats} [formats] - The formats this build reads and writes.
 * @returns {Promise<void>} Resolves once the snapshot was atomically updated.
 */
async function writeReading(directory, payload, now = Date.now(), formats = snapshotFormats) {
  if (payload?.product !== 'antigravity') return

  /** A bounded identity and workspace path, plus the current context and grouped quotas. */
  const conversation = readingText(payload.conversation_id, 128)
  const cwd = readingText(payload.cwd, 4096)
  const email = readingText(payload.email, 320)
  const account = email ? fingerprint(email.toLowerCase()) : null
  const context = readContext(payload.context_window)
  const limits = account ? readQuota(payload.quota) : null
  const reportedPlan = account ? readingText(payload.plan_tier, 80) : null

  if ((!conversation || !cwd || !path.isAbsolute(cwd)) && !limits) return

  if (!await isPrivateDirectory(directory, true)) return

  /** Only named conversations with absolute paths are eligible for the workspace context. */
  const sessionDetails = conversation && cwd && path.isAbsolute(cwd) ? {
    cwd,
    title: readingText(payload.conversation_title),
    model: readingText(payload.model?.display_name ?? payload.model?.id),
    context,
  } : null

  /** The snapshot for this conversation/account and its previous contents. */
  const key = fingerprint(JSON.stringify([account, conversation, sessionDetails?.cwd ?? null]))
  const file = path.join(directory, key + '.json')
  const stored = await readSnapshot(file, formats)
  const previous = stored.state === 'read' ? stored.data : null

  /** The plan, kept from the last reading for this account when Antigravity leaves it out, as it does while a session starts. */
  const plan = reportedPlan ?? (account && previous?.account === account ? readingText(previous.plan, 80) : null)

  /** Preserve the chat and limit timestamps independently when the reported values repeat. */
  const session = sessionDetails && {
    ...sessionDetails,
    updatedAt: JSON.stringify(previous?.session && { ...previous.session, updatedAt: undefined }) === JSON.stringify(sessionDetails)
      && validTime(previous.session.updatedAt, now) ? previous.session.updatedAt : now,
  }

  /** Update the quota timestamp only when the reported windows change. */
  const limitsUpdatedAt = limits && JSON.stringify(previous?.limits) === JSON.stringify(limits) && validTime(previous.limitsUpdatedAt, now)
    ? previous.limitsUpdatedAt
    : limits && now

  if (JSON.stringify(previous?.session) === JSON.stringify(session) && JSON.stringify(previous?.limits) === JSON.stringify(limits)
    && previous?.limitsUpdatedAt === limitsUpdatedAt && previous?.plan === plan) return

  /** The allowlisted snapshot and unique staging filename. */
  const snapshot = { version: formats.write, account, session, limits, limitsUpdatedAt, plan }
  const staged = path.join(directory, '.' + randomUUID() + '.tmp')

  try {
    await fs.writeFile(staged, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' })
    await fs.rename(staged, file)
  } finally {
    await fs.rm(staged, { force: true })
  }
}

/**
 * Check a stored timestamp before using it for selection or display.
 * @param {unknown} value - The timestamp.
 * @param {number} now - The observation time.
 * @returns {boolean} Whether it is a valid, plausible epoch millisecond value.
 */
function validTime(value, now) {
  return Number.isSafeInteger(value) && value > 0 && value <= now + 1_000
}

/**
 * Validate a normalized snapshot before any of its fields reach the status bar.
 * @param {any} data - The parsed on-disk reading.
 * @param {number} now - The current time.
 * @returns {object | null} The reading, with malformed portions omitted.
 */
function validateSnapshot(data, now) {
  if (!data) return null

  /** The saved account and independently validated session and limit timestamps. */
  const account = typeof data.account === 'string' && fingerprintPattern.test(data.account) ? data.account : null
  const session = data.session
  const cwd = readingText(session?.cwd, 4096)
  const sessionAt = session && validTime(session.updatedAt, now) ? session.updatedAt : null
  const limitsUpdatedAt = account && validTime(data.limitsUpdatedAt, now) ? data.limitsUpdatedAt : null

  if (!sessionAt && !limitsUpdatedAt) return null

  /** The context fields saved by the helper, when present and valid. */
  const context = session?.context
  const percent = boundedNumber(context?.percent, 100)
  const window = boundedNumber(context?.window, Number.MAX_SAFE_INTEGER) || null

  return {
    account,
    limits: limitsUpdatedAt ? data.limits : null,
    limitsUpdatedAt,
    plan: account ? readingText(data.plan, 80) : null,
    session: sessionAt && cwd && path.isAbsolute(cwd) ? {
      cwd,
      title: readingText(session.title),
      model: readingText(session.model),
      context: percent === null ? null : { percent, window, tokens: window === null ? null : Math.round(window * percent / 100) },
      updatedAt: new Date(sessionAt),
    } : null,
  }
}

/**
 * The usable readings in a folder, and why one was skipped.
 * @typedef {object} GeminiSnapshots
 * @property {object[]} readings - The usable readings.
 * @property {Map<string, object>} byFile - Each usable reading by its file's name, to pass to the next read.
 * @property {import('../../usage/reasons.js').ReasonCode | null} reason - `newerFormat` when the newest file in the folder is in a format newer than this build reads, or null.
 */

/**
 * Read the available snapshots from the configured profile. A folder that's missing, or isn't private
 * to the user, has no snapshots. A folder that can't be read throws, so its last snapshots can be kept.
 * A file in a newer format is skipped, keeping its last reading, and counts only when it's the newest
 * file in the folder, since older files can stay from a version that's no longer running.
 * @param {string} directory - The selected snapshot directory.
 * @param {Date} now - The current time.
 * @param {object} [options] - What to accept and keep.
 * @param {import('../../files/formats.js').FileFormats} [options.formats] - The formats this build reads.
 * @param {Map<string, object>} [options.kept] - The last read's readings by file, kept for a file now in a newer format.
 * @returns {Promise<GeminiSnapshots>} The usable readings, and why one was skipped.
 * @throws {Error} When the folder is there but can't be checked or listed.
 */
async function readSnapshots(directory, now, { formats = snapshotFormats, kept = new Map() } = {}) {
  try {
    if (!await isPrivateDirectory(directory)) return { readings: [], byFile: new Map(), reason: null }
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { readings: [], byFile: new Map(), reason: null }
    throw error
  }

  /** Snapshot files reported by the directory itself, the usable readings by file, and the newest file's state. */
  const files = await fs.readdir(directory, { withFileTypes: true })
  const byFile = new Map()
  let newest = null

  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json') || !fingerprintPattern.test(file.name.slice(0, -5))) continue

    /** What the file holds. */
    const stored = await readSnapshot(path.join(directory, file.name), formats)

    if (stored.state !== 'skipped' && (!newest || stored.mtimeMs > newest.mtimeMs)) newest = stored

    /** The normalized snapshot, or the file's last one while it's in a newer format. */
    const reading = stored.state === 'read' ? validateSnapshot(stored.data, now.getTime()) : (stored.state === 'newer' && kept.get(file.name)) || null

    if (reading) byFile.set(file.name, reading)
  }

  return { readings: [...byFile.values()], byFile, reason: newest?.state === 'newer' ? 'newerFormat' : null }
}

export { readSnapshots, snapshotFolder, snapshotFormats, writeReading }
