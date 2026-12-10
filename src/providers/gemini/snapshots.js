/**
 * Gemini status snapshots.
 * @file Share bounded, private status-line readings between Antigravity CLI and Statumo.
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { boundedNumber, readContext, readingText, readQuota } from './readings.js'

/** The Antigravity CLI profile subdirectory for Statumo's readings. */
const snapshotFolder = '.gemini/antigravity-cli/statumo-v1'

/** The schema version stored in each reading. */
const snapshotVersion = 1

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
 * Read the metadata and contents of one private snapshot without following a symlink.
 * @param {string} file - The snapshot path.
 * @returns {Promise<any>} The parsed reading, or null when missing or invalid.
 */
async function readSnapshot(file) {
  try {
    /** The already-open file, which must be regular, owned by the user, and small. */
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

    try {
      /** The open file's metadata. */
      const stat = await handle.stat()

      if (!stat.isFile() || !isPrivate(stat) || stat.size > maxSnapshotBytes) return null

      /** A bounded buffer that can detect a file growing after the stat. */
      const buffer = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)

      if (bytesRead !== stat.size) return null

      /** The parsed snapshot. */
      const data = JSON.parse(buffer.toString('utf8', 0, bytesRead))
      return data?.version === snapshotVersion ? data : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/**
 * Publish only the fields Statumo needs from one CLI status-line update.
 * @param {string} directory - The selected snapshot directory.
 * @param {any} payload - The CLI status-line JSON.
 * @param {number} [now] - The observation time in epoch milliseconds.
 * @returns {Promise<void>} Resolves once the snapshot was atomically updated.
 */
async function writeReading(directory, payload, now = Date.now()) {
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
  const previous = await readSnapshot(file)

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
  const snapshot = { version: snapshotVersion, account, session, limits, limitsUpdatedAt, plan }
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
 * Read the available snapshots from the configured profile. A folder that's missing, or isn't private
 * to the user, has no snapshots. A folder that can't be read throws, so its last snapshots can be kept.
 * @param {string} directory - The selected snapshot directory.
 * @param {Date} now - The current time.
 * @returns {Promise<object[]>} The usable readings.
 * @throws {Error} When the folder is there but can't be checked or listed.
 */
async function readSnapshots(directory, now) {
  try {
    if (!await isPrivateDirectory(directory)) return []
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }

  /** Snapshot files reported by the directory itself. */
  const files = await fs.readdir(directory, { withFileTypes: true })
  const readings = []

  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json') || !fingerprintPattern.test(file.name.slice(0, -5))) continue

    /** The normalized snapshot, if available. */
    const reading = validateSnapshot(await readSnapshot(path.join(directory, file.name)), now.getTime())

    if (reading) readings.push(reading)
  }

  return readings
}

export { readSnapshots, snapshotFolder, writeReading }
