/**
 * Remembered Codex usage reset.
 * @file Keep a Codex usage reset's ID, key and request times in the Codex home until its outcome is known, so a retry from any window or VS Code build reuses the same key, and decide which account's file applies.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fingerprintAccount } from './account.js'

/**
 * The formats of the remembered reset's file: the one this build writes, and the oldest and newest
 * it reads.
 *
 * A format's version changes only when a reader of the previous format would misread the file, such
 * as a field renamed or given a new meaning; an added field leaves it alone. A reader accepts the
 * newest format it knows, which can be one ahead of what its build writes, and the one before that.
 * A format change ships in two versions: the first teaches every reader the new format while its
 * writer keeps the old one, and only a later version switches the writer. This file has named its
 * format from the start, so a file without one is damaged. A file in a newer format holds a reset
 * whose outcome a newer Statumo is waiting on, so no window replaces or deletes it.
 * @typedef {object} ResetFileFormats
 * @property {number} write - The version this build writes.
 * @property {number} oldest - The oldest version it reads.
 * @property {number} newest - The newest version it reads.
 */

/**
 * The formats this build writes and reads.
 * @type {Readonly<ResetFileFormats>}
 */
const resetFileFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

/**
 * One request sent for a remembered reset.
 * @typedef {object} ResetRequest
 * @property {Date} sentAt - When it was sent.
 * @property {string} window - The random ID of the window that sent it.
 * @property {'first' | 'resend' | 'check'} kind - The attempt's first request, the one resend after an unclear failure, or a later run's check.
 */

/**
 * A usage reset whose outcome isn't known yet.
 * @typedef {object} RememberedReset
 * @property {string} creditId - The reset's ID.
 * @property {string} idempotencyKey - The attempt's key, which every request for it reuses.
 * @property {Date | null} expiresAt - When the reset expires, if it does.
 * @property {ResetRequest[]} requests - Each request sent for it, oldest first.
 */

/**
 * What the remembered reset's file holds:
 * - `none`: no file, so no reset is remembered;
 * - `remembered`: a reset whose outcome isn't known yet;
 * - `damaged`: a file that can't be read or parsed, or that names no reset or key, which still counts as a reset whose outcome is unknown;
 * - `newer`: a file in a format newer than this build reads.
 * @typedef {{ state: 'none' } | { state: 'remembered', reset: RememberedReset, text: string } | { state: 'damaged', text: string | null } | { state: 'newer', text: string }} RememberedFile
 */

/**
 * Give the file a reset is remembered in for a Codex home and account. Its name never changes
 * between versions, so a later version can find a file in a newer format.
 * @param {string} home - The Codex home folder.
 * @param {string | null} fingerprint - The account's fingerprint, or null for a sign-in with no account, as with an API key.
 * @returns {string} The file's path.
 */
function rememberedResetPath(home, fingerprint) {
  return path.join(home, `statumo-reset-${fingerprint ?? 'no-account'}.json`)
}

/**
 * Whether a value is a non-empty string.
 * @param {unknown} value - The value.
 * @returns {boolean} True for a non-empty string.
 */
function isFilled(value) {
  return typeof value === 'string' && value !== ''
}

/**
 * Turn a parsed file into a remembered reset, skipping requests it can't read.
 * @param {any} data - The parsed file.
 * @returns {RememberedReset | null} The reset, or null when it names no reset or key.
 */
function toReset(data) {
  if (!isFilled(data?.creditId) || !isFilled(data?.idempotencyKey)) return null

  /** The requests the file lists. */
  const requests = Array.isArray(data.requests) ? data.requests : []

  return {
    creditId: data.creditId,
    idempotencyKey: data.idempotencyKey,
    expiresAt: Number.isFinite(data.expiresAt) ? new Date(data.expiresAt) : null,
    requests: requests
      .filter(request => Number.isFinite(request?.sentAt) && typeof request.window === 'string')
      .map(request => ({ sentAt: new Date(request.sentAt), window: request.window, kind: ['first', 'resend', 'check'].includes(request.kind) ? request.kind : 'check' })),
  }
}

/**
 * Turn a remembered reset into the file's text.
 * @param {RememberedReset} reset - The reset.
 * @param {number} version - The format to write.
 * @returns {string} The file's JSON.
 */
function toText(reset, version) {
  return JSON.stringify({
    version,
    creditId: reset.creditId,
    idempotencyKey: reset.idempotencyKey,
    expiresAt: reset.expiresAt?.getTime() ?? null,
    requests: reset.requests.map(request => ({ sentAt: request.sentAt.getTime(), window: request.window, kind: request.kind })),
  })
}

/**
 * Read the remembered reset's file.
 * @param {string} filePath - The file.
 * @param {ResetFileFormats} [formats] - The formats this build reads.
 * @returns {Promise<RememberedFile>} What the file holds.
 */
async function readRememberedReset(filePath, formats = resetFileFormats) {
  /** The file's text. */
  let text

  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? { state: 'none' } : { state: 'damaged', text: null }
  }

  /** The parsed file. */
  let data

  try {
    data = JSON.parse(text)
  } catch {
    return { state: 'damaged', text }
  }

  /** The file's format. */
  const version = data?.version

  if (Number.isInteger(version) && version > formats.newest) return { state: 'newer', text }

  if (!Number.isInteger(version) || version < formats.oldest) return { state: 'damaged', text }

  /** The reset the file names. */
  const reset = toReset(data)
  return reset ? { state: 'remembered', reset, text } : { state: 'damaged', text }
}

/**
 * Write a file under a temporary name beside it, readable only by the user, and hand the temporary
 * name to a step that puts it in place.
 * @param {string} filePath - The file.
 * @param {string} text - What it holds.
 * @param {(temporary: string) => Promise<void>} place - Puts the temporary file in place.
 * @returns {Promise<void>} Resolves once it's in place.
 */
async function writeThenPlace(filePath, text, place) {
  /** A unique temporary file in the same folder. */
  const temporary = `${filePath}.${randomUUID()}.tmp`

  try {
    await fs.writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
    await place(temporary)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

/**
 * Remember a reset only when no file is there. The file is written under a temporary name and linked
 * into place, which fails when a file is already there, so no window ever reads a half-written file
 * and two windows never both remember a reset.
 * @param {string} filePath - The file.
 * @param {RememberedReset} reset - The reset.
 * @param {ResetFileFormats} [formats] - The format to write.
 * @returns {Promise<boolean>} True once it's remembered, or false when another file was already there.
 * @throws {Error} When the file can't be written.
 */
async function createRememberedReset(filePath, reset, formats = resetFileFormats) {
  try {
    await writeThenPlace(filePath, toText(reset, formats.write), temporary => fs.link(temporary, filePath))
  } catch (error) {
    if (error?.code === 'EEXIST') return false

    throw error
  }

  return true
}

/**
 * Rewrite the remembered reset, as when a request's time is added, only while the file still holds
 * the same key in a format this build reads. It's written under a temporary name and renamed into place.
 * @param {string} filePath - The file.
 * @param {RememberedReset} reset - The reset, with its new requests.
 * @param {ResetFileFormats} [formats] - The formats this build reads and writes.
 * @returns {Promise<boolean>} True once it's rewritten, or false when the file holds another key or none.
 * @throws {Error} When the file can't be written.
 */
async function rewriteRememberedReset(filePath, reset, formats = resetFileFormats) {
  /** What the file holds now. */
  const current = await readRememberedReset(filePath, formats)

  if (current.state !== 'remembered' || current.reset.idempotencyKey !== reset.idempotencyKey) return false

  await writeThenPlace(filePath, toText(reset, formats.write), temporary => fs.rename(temporary, filePath))

  return true
}

/**
 * Delete a file, counting one that's already gone as deleted.
 * @param {string} filePath - The file.
 * @returns {Promise<void>} Resolves once it's gone.
 * @throws {Error} When it can't be deleted.
 */
async function deleteFile(filePath) {
  try {
    await fs.unlink(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

/**
 * Forget a reset whose outcome is known, only while the file still holds its key. Another window may
 * have remembered a newer reset since.
 * @param {string} filePath - The file.
 * @param {string} idempotencyKey - The reset's key.
 * @param {ResetFileFormats} [formats] - The formats this build reads.
 * @returns {Promise<boolean>} True once it's forgotten, or false when the file holds another key.
 * @throws {Error} When the file can't be deleted.
 */
async function forgetRememberedReset(filePath, idempotencyKey, formats = resetFileFormats) {
  /** What the file holds now. */
  const current = await readRememberedReset(filePath, formats)

  if (current.state === 'none') return true

  if (current.state !== 'remembered' || current.reset.idempotencyKey !== idempotencyKey) return false

  await deleteFile(filePath)

  return true
}

/**
 * Forget a damaged file, only while it holds what it held when it was read.
 * @param {string} filePath - The file.
 * @param {string | null} text - What it held, or null when it couldn't be read.
 * @returns {Promise<boolean>} True once it's forgotten, or false when it has changed since.
 * @throws {Error} When the file can't be deleted.
 */
async function forgetDamagedReset(filePath, text) {
  /** What the file holds now, or null when it can't be read. */
  let current

  try {
    current = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return true

    current = null
  }

  if (current !== text) return false

  await deleteFile(filePath)

  return true
}

/**
 * Which account a reset is remembered for, or why it can't be told.
 * @typedef {{ fingerprint: string | null } | { problem: 'unreadable' | 'unknown' | 'mismatch' }} ResetAccount
 */

/**
 * Decide which account a reset belongs to, from Codex's sign-in file and the fresh read's answer.
 * - A sign-in file that can't be read or parsed leaves the account unknown, even when the tracker
 *   keeps an earlier reading, since that account's remembered reset could be missed.
 * - A sign-in file's account ID that differs from the answer's names two accounts. In Codex's
 *   `auto` storage mode the keyring wins, and a leftover `auth.json` can name another account.
 * - A ChatGPT sign-in file with no account ID, or no file at all, as when Codex keeps its sign-in
 *   in the system keyring, takes the answer's account ID, and with none the account is unknown.
 * - Any other sign-in file with no account ID, as with an API key, has no account.
 * @param {import('./account.js').CodexAccount} signIn - What the sign-in file says.
 * @param {import('../../usage/reasons.js').ReasonCode | null} signInReason - Why the sign-in file's last read failed, or null.
 * @param {string | null | undefined} liveAccountId - The account ID in the fresh read's answer.
 * @returns {ResetAccount} The account's fingerprint, null for no account, or the problem.
 */
function resolveResetAccount(signIn, signInReason, liveAccountId) {
  if (signInReason) return { problem: 'unreadable' }

  /** The answer's account ID, when it has one. */
  const live = isFilled(liveAccountId) ? liveAccountId : null

  if (signIn.hasFile && signIn.accountId) return live && live !== signIn.accountId ? { problem: 'mismatch' } : { fingerprint: signIn.fingerprint }

  if (signIn.hasFile && signIn.access !== 'subscription') return { fingerprint: null }

  return live ? { fingerprint: fingerprintAccount(live) } : { problem: 'unknown' }
}

export { createRememberedReset, forgetDamagedReset, forgetRememberedReset, readRememberedReset, rememberedResetPath, resetFileFormats, resolveResetAccount, rewriteRememberedReset }
