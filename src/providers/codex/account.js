/**
 * Codex account.
 * @file Read how Codex signs in, with a ChatGPT subscription or an API key, and which account is signed in, and notice when the account changes.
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
 * What the account tracker keeps for a Codex home, as fingerprints, never account IDs.
 * @typedef {object} SignInState
 * @property {string | null} signInFile - The sign-in file's last account, which the file is compared with, or null before the file has named one.
 * @property {string | null} current - The current account, from the sign-in file or the live answers, which live answers are dropped against, or null before either has named one.
 * @property {number | null} changedAt - When the last sign-in change was noticed, in epoch milliseconds, or null before any.
 */

/**
 * Where the account tracker keeps its state for each Codex home, so other windows and a restart apply
 * a change too.
 * @typedef {object} SignInStore
 * @property {(home: string) => Promise<SignInState | null>} read - Reads a home's state, or null when there's none this build reads.
 * @property {(home: string, state: SignInState) => Promise<void>} write - Saves a home's state.
 */

/**
 * The account and the last change the tracker knows for a Codex home.
 * @typedef {object} SignInIdentity
 * @property {string | null} current - The current account's fingerprint, or null when no account is known.
 * @property {Date | null} changedAt - When the last sign-in change was noticed, or null before any. Readings from before it may be another account's.
 */

/**
 * What the tracker decided about a live answer.
 * @typedef {object} AnswerVerdict
 * @property {boolean} isAdmitted - Whether the answer can show. One for another account than the one recorded before the read began is dropped, since the sign-in changed while it was in flight.
 * @property {string | null} account - The fingerprint of the account an admitted answer belongs to, or null when none is known.
 */

/**
 * The state of a home the tracker has seen nothing of.
 * @type {Readonly<SignInState>}
 */
const emptySignIn = Object.freeze({ signInFile: null, current: null, changedAt: null })

/**
 * Compare the sign-in file's account with the one it named before. A change from one account to
 * another is a sign-in change, noticed now, and makes the file's account the current one. The file's
 * first account is no change, and becomes the current one only when none is known, so a window that
 * opens beside a leftover sign-in file keeps the account the live answers settled on.
 * @param {SignInState} state - The home's state.
 * @param {string} fingerprint - The sign-in file's account.
 * @param {Date} now - When the file was read.
 * @returns {SignInState} The new state, or the same one when nothing changed.
 */
function noticeSignInFile(state, fingerprint, now) {
  if (state.signInFile === fingerprint) return state
  if (state.signInFile === null) return { ...state, signInFile: fingerprint, current: state.current ?? fingerprint }
  return { signInFile: fingerprint, current: fingerprint, changedAt: now.getTime() }
}

/**
 * Create the Codex account tracker, which the usage reader and the live status share. It reuses the
 * last reading while the sign-in file is unchanged, and keeps the last good one while the file can't
 * be read or parsed, with the reason code beside it, so a caller that needs a sure account can tell
 * a kept one apart.
 *
 * It also notices sign-in changes, keeping for each Codex home the sign-in file's last account, the
 * current account, and when the last change was noticed:
 * - The sign-in file is compared only with its own previous account, never with an account from the
 *   live answers, or a leftover file and the keyring would trade places at every pass. A file that
 *   disappears, or names no account, is no change: Codex deletes it whenever it saves the sign-in to
 *   the keyring, and at a sign-out, which shows in the live answers instead.
 * - A change is dated when it's noticed, not by the file's modified time, which a sign-in file moved
 *   back into place keeps from long ago.
 * - A live answer for another account than the one recorded before its read began is dropped. Two in
 *   a row for the same other account are a sign-in change instead, since in Codex's `auto` mode the
 *   keyring wins and a leftover `auth.json` can name another account. With no sign-in file account,
 *   the live answers name the account.
 * @param {object} [options] - Where a slow parse is logged, and where the state is kept.
 * @param {{ info: (message: string) => void, warn?: (message: string) => void, debug?: (message: string) => void }} [options.log] - Logs the first parse of the sign-in file that holds up other extensions, and a state that couldn't be saved.
 * @param {SignInStore | null} [options.signInStore] - Where the state is kept for each home, beside the shared Codex status, or null to keep it in memory.
 * @returns {{ read: (homeDirectory: string, now?: Date) => Promise<CodexAccount>, reason: () => import('../../usage/reasons.js').ReasonCode | null, identity: (homeDirectory: string) => Promise<SignInIdentity>, admit: (homeDirectory: string, before: string | null, accountId: string | null | undefined, readAt: Date) => Promise<AnswerVerdict> }} Reads the account from a Codex home folder, gives why the last read of its sign-in file failed, gives the home's current account and last change, and decides whether a live answer can show.
 */
function createCodexAccount({ log, signInStore = null } = {}) {
  /** The sign-in file's reader. */
  const reader = createCachedJson(toAccount, undefined, { name: 'Codex’s auth.json', log })

  /** The sign-in file last read. */
  let lastPath = null

  /**
   * Each home's state as this window last knew it, which stands in when the store has none it can read.
   * @type {Map<string, SignInState>}
   */
  const known = new Map()

  /**
   * Each home's last live answer for another account than the current one, by its fingerprint.
   * @type {Map<string, string>}
   */
  const otherAnswers = new Map()

  /** The state changes, in order, so two never interleave. */
  let updates = Promise.resolve()

  /** Whether a failed save was logged, so it's logged once. */
  let isSaveFailureLogged = false

  /**
   * Load a home's state: the store's, or else this window's.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<SignInState>} The state.
   */
  async function load(home) {
    /** The store's state, or null when it has none it can read. */
    let saved = null

    try {
      saved = signInStore ? await signInStore.read(home) : null
    } catch {
      // A file that can't be read holds no state this window can use.
    }

    return saved ?? known.get(home) ?? emptySignIn
  }

  /**
   * Change a home's state after the changes before it, saving it when it changed.
   * @param {string} home - The Codex home folder.
   * @param {(state: SignInState) => SignInState} change - Gives the new state, or the same one for no change.
   * @returns {Promise<SignInState>} The state after the change.
   */
  function update(home, change) {
    /** The change. */
    const run = updates.then(async () => {
      /** The state before, and after. */
      const state = await load(home)
      const next = change(state)

      known.set(home, next)

      if (next === state || !signInStore) return next

      try {
        await signInStore.write(home, next)
      } catch (error) {
        if (!isSaveFailureLogged) log?.warn?.('Couldn\'t save which Codex account is signed in (unreadable), so other windows can\'t apply a sign-in change.')
        isSaveFailureLogged = true
        log?.debug?.(`Couldn't save which Codex account is signed in: ${error instanceof Error ? error.message : String(error)}`)
      }

      return next
    })

    updates = run.catch(() => {})

    return run
  }

  /**
   * Read the signed-in account, and notice a change of the sign-in file's account.
   * @param {string} homeDirectory - The Codex home folder.
   * @param {Date} [now] - When the read runs, which dates a change it notices.
   * @returns {Promise<CodexAccount>} The account, or one with every field null when the file is missing.
   */
  async function read(homeDirectory, now = new Date()) {
    lastPath = path.join(homeDirectory, 'auth.json')
    reader.retain([lastPath])

    /** The account, and the file it came from. */
    const account = (await reader.read(lastPath))?.value ?? unknownAccount
    const filePath = lastPath

    // A file that can't be read keeps an earlier account, which says nothing about a change.
    if (account.fingerprint && !reader.reason(filePath)) await update(homeDirectory, state => noticeSignInFile(state, account.fingerprint, now))

    return account
  }

  /**
   * Give why the last read of the sign-in file failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, or null.
   */
  const reason = () => (lastPath ? reader.reason(lastPath) : null)

  /**
   * Give a home's current account and when its last sign-in change was noticed.
   * @param {string} homeDirectory - The Codex home folder.
   * @returns {Promise<SignInIdentity>} The account and the change's time.
   */
  async function identity(homeDirectory) {
    await updates

    /** The home's state. */
    const state = await load(homeDirectory)

    return { current: state.current, changedAt: state.changedAt === null ? null : new Date(state.changedAt) }
  }

  /**
   * Decide whether a live answer can show, by the account it names. An answer that names none shows,
   * as before. One for the account recorded before its read began shows. With no account recorded,
   * the answer's becomes the current one. One for another account is dropped, unless the answer before
   * it named the same other account, which makes that the current account, changed when this answer's
   * read began.
   * @param {string} homeDirectory - The Codex home folder.
   * @param {string | null} before - The current account's fingerprint when the read began.
   * @param {string | null | undefined} accountId - The account ID the answer names.
   * @param {Date} readAt - When the answer's read began.
   * @returns {Promise<AnswerVerdict>} Whether it shows, and the account it belongs to.
   */
  async function admit(homeDirectory, before, accountId, readAt) {
    /** The answer's account. */
    const fingerprint = typeof accountId === 'string' && accountId ? fingerprintAccount(accountId) : null

    if (!fingerprint) return { isAdmitted: true, account: (await identity(homeDirectory)).current }

    /** Whether the answer shows. */
    let isAdmitted = true

    await update(homeDirectory, state => {
      /** The account the answer is judged against. */
      const expected = before ?? state.current

      if (expected === null) return { ...state, current: fingerprint }

      if (fingerprint === expected) {
        otherAnswers.delete(homeDirectory)
        return state
      }

      if (otherAnswers.get(homeDirectory) === fingerprint) {
        otherAnswers.delete(homeDirectory)
        return { ...state, current: fingerprint, changedAt: readAt.getTime() }
      }

      otherAnswers.set(homeDirectory, fingerprint)
      isAdmitted = false

      return state
    })

    return { isAdmitted, account: isAdmitted ? fingerprint : null }
  }

  return { read, reason, identity, admit }
}

export { createCodexAccount, fingerprintAccount }
