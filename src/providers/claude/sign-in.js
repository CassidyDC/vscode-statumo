/**
 * Claude Code sign-in changes.
 * @file Notice when the account signed in to Claude Code changes, including to signed out, and keep when, so readings that carry no account from before the change can be ignored.
 */

import { createHash } from 'node:crypto'

/**
 * What's kept for one Claude config folder: a fingerprint of the account last seen, never its ID,
 * and when Statumo noticed the last change.
 * @typedef {object} SavedSignIn
 * @property {string | null} fingerprint - The account's fingerprint, or null while no account is signed in.
 * @property {number | null} changedAt - When the last sign-in change was noticed, in epoch milliseconds, or null before any.
 */

/**
 * Where the kept sign-in is saved for each Claude config folder.
 * @typedef {object} SignInStore
 * @property {(configDirectory: string) => unknown} read - Reads what's saved for a config folder.
 * @property {(configDirectory: string, value: SavedSignIn) => Thenable<void> | Promise<void>} write - Saves it.
 */

/**
 * Keep the sign-in in memory, for a reader created without global state, as in tests.
 * @returns {SignInStore} The store.
 */
function memorySignInStore() {
  /** What's saved, by config folder. */
  const saved = new Map()

  return {
    /**
     * Read what's saved for a config folder.
     * @param {string} configDirectory - The Claude config folder.
     * @returns {unknown} The saved value.
     */
    read: configDirectory => saved.get(configDirectory),

    /**
     * Save it.
     * @param {string} configDirectory - The Claude config folder.
     * @param {SavedSignIn} value - The value.
     * @returns {Promise<void>} Resolves at once.
     */
    write: async (configDirectory, value) => {
      saved.set(configDirectory, value)
    },
  }
}

/**
 * Read a saved sign-in, or none when its shape is one this build doesn't know, as from another
 * version of Statumo.
 * @param {unknown} value - The saved value.
 * @returns {SavedSignIn | null} The sign-in, or null.
 */
function toSavedSignIn(value) {
  if (!value || typeof value !== 'object' || !('fingerprint' in value) || !('changedAt' in value)) return null

  /** The saved fields. */
  const { fingerprint, changedAt } = value

  if (fingerprint !== null && (typeof fingerprint !== 'string' || !fingerprint)) return null
  if (changedAt !== null && !Number.isFinite(changedAt)) return null
  return { fingerprint, changedAt }
}

/**
 * Fingerprint a Claude account ID, so saved state can name the account without holding its ID.
 * @param {string} accountUuid - The account ID.
 * @returns {string} The fingerprint, 64 hexadecimal digits.
 */
function fingerprintClaudeAccount(accountUuid) {
  return createHash('sha256').update(accountUuid).digest('hex')
}

/**
 * Create the watch on Claude Code's signed-in account. It compares the account each read finds with
 * the one saved for the config folder, and keeps when a change was noticed. With nothing saved, as at
 * the first start, it saves the account and records no change. The time is when the change was
 * noticed, so a window that opens after the change applies it too.
 * @param {SignInStore} [store] - Where the sign-in is saved for each config folder, by default in memory.
 * @param {object} [options] - Where a failed save is logged.
 * @param {{ warn?: (message: string) => void, debug?: (message: string) => void }} [options.log] - Logs a save that failed.
 * @returns {{ observe: (configDirectory: string, account: { accountUuid: string | null } | null, now: Date) => Promise<Date | null> }} Compares a read's account with the saved one, and gives when the last change was noticed.
 */
function createSignInWatch(store = memorySignInStore(), { log } = {}) {
  /**
   * Save a sign-in, logging rather than failing.
   * @param {string} configDirectory - The Claude config folder.
   * @param {SavedSignIn} value - The sign-in.
   * @returns {Promise<void>} Resolves once saved or logged.
   */
  async function save(configDirectory, value) {
    try {
      await store.write(configDirectory, value)
    } catch (error) {
      log?.warn?.('Couldn\'t save the Claude Code account Statumo last saw (unexpected).')
      log?.debug?.(`Couldn't save the Claude Code account Statumo last saw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Compare the account a read found with the one saved for the config folder.
   * @param {string} configDirectory - The Claude config folder.
   * @param {{ accountUuid: string | null } | null} account - The account the read found, with a null ID while none is signed in, or null when the config file couldn't be read, which changes nothing.
   * @param {Date} now - When the read ran, which dates a change it notices.
   * @returns {Promise<Date | null>} When the last sign-in change was noticed, or null before any.
   */
  async function observe(configDirectory, account, now) {
    /** What's saved for the folder. */
    const saved = toSavedSignIn(store.read(configDirectory))

    /** When the saved change was noticed. */
    const changedAt = typeof saved?.changedAt === 'number' ? new Date(saved.changedAt) : null

    if (!account) return changedAt

    /** The account's fingerprint. */
    const fingerprint = account.accountUuid ? fingerprintClaudeAccount(account.accountUuid) : null

    if (!saved) {
      await save(configDirectory, { fingerprint, changedAt: null })
      return null
    }

    if (saved.fingerprint === fingerprint) return changedAt

    await save(configDirectory, { fingerprint, changedAt: now.getTime() })

    return now
  }

  return { observe }
}

export { createSignInWatch, fingerprintClaudeAccount, memorySignInStore }
