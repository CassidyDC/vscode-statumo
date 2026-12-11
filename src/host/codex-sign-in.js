/**
 * Codex sign-in file.
 * @file Keep the Codex account tracker's fingerprints and the time of the last sign-in change in a file of their own for each Codex home, beside the shared Codex status, so every window and a restart apply a change.
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { writeJsonAtomically } from '../files/files.js'
import { judgeFormat } from '../files/formats.js'

/**
 * The formats of the Codex sign-in file, by the rule in `formats.js`. The file was added with format
 * 1. It lives apart from the shared Codex status, which older windows rewrite whole, so they'd drop
 * what this file holds at their next write.
 * @type {Readonly<import('../files/formats.js').FileFormats>}
 */
const codexSignInFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

/**
 * A fingerprint as the account tracker writes it: 64 hexadecimal digits.
 * @type {RegExp}
 */
const fingerprintPattern = /^[0-9a-f]{64}$/

/**
 * Read a saved fingerprint.
 * @param {unknown} value - The saved value.
 * @returns {string | null | undefined} The fingerprint, null for none, or undefined when it isn't one.
 */
function toFingerprint(value) {
  if (value === null) return null
  return typeof value === 'string' && fingerprintPattern.test(value) ? value : undefined
}

/**
 * Turn a parsed file into the tracker's state, or none when a field has a shape this build doesn't know.
 * @param {any} data - The parsed file, in a format this build reads.
 * @returns {import('../providers/codex/account.js').SignInState | null} The state, or null.
 */
function toState(data) {
  /** The saved fields. */
  const signInFile = toFingerprint(data.signInFile)
  const current = toFingerprint(data.current)
  const changedAt = data.changedAt === null || Number.isFinite(data.changedAt) ? data.changedAt : undefined

  return signInFile === undefined || current === undefined || changedAt === undefined ? null : { signInFile, current, changedAt }
}

/**
 * Open the Codex sign-in files in Statumo's global storage folder, one for each Codex home, named for
 * the home like the shared Codex status. Each holds the sign-in file's last fingerprint, the current
 * account's fingerprint, and when the last change was noticed, never an account ID.
 * @param {string} directory - Statumo's global storage folder, where the shared Codex status lives.
 * @param {import('../files/formats.js').FileFormats} [formats] - The formats it reads and writes.
 * @returns {import('../providers/codex/account.js').SignInStore} Reads and saves each home's state.
 */
function createCodexSignInFile(directory, formats = codexSignInFormats) {
  /**
   * Find the file for a Codex home.
   * @param {string} home - The Codex home folder.
   * @returns {string} The file's path.
   */
  const file = home => path.join(directory, `codex-sign-in-${createHash('sha256').update(home).digest('hex')}.json`)

  /**
   * Read a home's file. A file that isn't JSON, or holds fields in a shape this build doesn't know,
   * holds no state.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<{ format: 'none' | import('../files/formats.js').FormatJudgment, state: import('../providers/codex/account.js').SignInState | null }>} The file's format and state.
   * @throws {Error} When the file is there but can't be read.
   */
  async function load(home) {
    /** The file's text. */
    let text

    try {
      text = await fs.readFile(file(home), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { format: 'none', state: null }
      throw error
    }

    /** The parsed file, or null when it isn't JSON. */
    let data = null

    try {
      data = JSON.parse(text)
    } catch {
      // Caught mid-write or damaged; the next save replaces it.
    }

    /** How the file's format compares with what this build reads. */
    const format = judgeFormat(data, formats)
    return { format, state: format === 'current' ? toState(data) : null }
  }

  return {
    /**
     * Read a home's state.
     * @param {string} home - The Codex home folder.
     * @returns {Promise<import('../providers/codex/account.js').SignInState | null>} The state, or null when there's none this build reads.
     */
    read: async home => (await load(home)).state,

    /**
     * Save a home's state. A file in a newer format is left alone, since a newer Statumo may keep
     * something there a later write wouldn't bring back.
     * @param {string} home - The Codex home folder.
     * @param {import('../providers/codex/account.js').SignInState} state - The state.
     * @returns {Promise<void>} Resolves once saved.
     */
    write: async (home, state) => {
      if ((await load(home)).format === 'newer') return

      await writeJsonAtomically(file(home), { version: formats.write, signInFile: state.signInFile, current: state.current, changedAt: state.changedAt })
    },
  }
}

export { codexSignInFormats, createCodexSignInFile }
