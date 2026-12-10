/**
 * Codex account.
 * @file Read how Codex signs in, with a ChatGPT subscription or an API key, and which account is signed in.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { createCachedJson } from '../../files/cached-json.js'

/**
 * How each `auth_mode` signs in.
 * @type {Record<string, 'subscription' | 'api'>}
 */
const accessModes = { chatgpt: 'subscription', apikey: 'api' }

/**
 * What Codex's sign-in file says about the account.
 * @typedef {object} CodexAccount
 * @property {'subscription' | 'api' | null} access - How Codex signs in, from `auth_mode`, or null when the file doesn't say.
 * @property {string | null} accountId - The signed-in account's ID, from `tokens.account_id`, kept in memory only.
 * @property {string | null} fingerprint - A fingerprint of the account ID, which names the account without holding its ID.
 * @property {boolean} hasFile - Whether the sign-in file is there. Codex writes none when it keeps its sign-in in the system keyring.
 */

/**
 * An account that the sign-in file says nothing about, as when the file is missing.
 * @type {Readonly<CodexAccount>}
 */
const unknownAccount = Object.freeze({ access: null, accountId: null, fingerprint: null, hasFile: false })

/**
 * Fingerprint a Codex account ID, so files and saved state can name the account without holding its ID.
 * @param {string} accountId - The account ID.
 * @returns {string} The fingerprint, 64 hexadecimal digits.
 */
function fingerprintAccount(accountId) {
  return createHash('sha256').update(accountId).digest('hex')
}

/**
 * Read the account from Codex's sign-in file: its `auth_mode`, `chatgpt` or `apikey`, and its
 * `tokens.account_id`. The file also holds sign-in tokens and an API key, which aren't kept.
 * @param {any} data - The sign-in file's parsed JSON.
 * @returns {CodexAccount} The account, with null for what the file doesn't say.
 */
function toAccount(data) {
  /** The file's sign-in mode and account ID. */
  const mode = data?.auth_mode
  const accountId = data?.tokens?.account_id

  /** The account ID, when it's a non-empty string. */
  const id = typeof accountId === 'string' && accountId ? accountId : null

  return {
    access: typeof mode === 'string' && Object.hasOwn(accessModes, mode) ? accessModes[mode] : null,
    accountId: id,
    fingerprint: id && fingerprintAccount(id),
    hasFile: true,
  }
}

/**
 * Create the Codex account tracker, which the usage reader and the live status share. It reuses the
 * last reading while the sign-in file is unchanged, and keeps the last good one while the file can't
 * be read or parsed, with the reason code beside it, so a caller that needs a sure account can tell
 * a kept one apart.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of the sign-in file that holds up other extensions.
 * @returns {{ read: (homeDirectory: string) => Promise<CodexAccount>, reason: () => import('../../usage/reasons.js').ReasonCode | null }} Reads the account from a Codex home folder, and gives why the last read of its sign-in file failed.
 */
function createCodexAccount({ log } = {}) {
  /** The sign-in file's reader. */
  const reader = createCachedJson(toAccount, undefined, { name: 'Codex’s auth.json', log })

  /** The sign-in file last read. */
  let lastPath = null

  /**
   * Read the signed-in account.
   * @param {string} homeDirectory - The Codex home folder.
   * @returns {Promise<CodexAccount>} The account, or one with every field null when the file is missing.
   */
  async function read(homeDirectory) {
    lastPath = path.join(homeDirectory, 'auth.json')
    reader.retain([lastPath])
    return (await reader.read(lastPath))?.value ?? unknownAccount
  }

  /**
   * Give why the last read of the sign-in file failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, or null.
   */
  const reason = () => (lastPath ? reader.reason(lastPath) : null)
  return { read, reason }
}

export { createCodexAccount, fingerprintAccount }
