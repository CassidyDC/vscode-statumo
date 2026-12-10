/**
 * Claude Code usage fetches.
 * @file Have Claude Code fetch the account's usage again once its cache is old, or right away when asked.
 */

import * as vscode from 'vscode'
import { createAccountReader, globalConfigPath } from '../providers/claude/account.js'
import { fetchClaudeUsage } from '../providers/claude/cli.js'
import { fetchClaudeResetGrants, summarizeResetGrants } from '../providers/claude/resets.js'
import { createUsageFetcher, fetchIntervalMs } from '../providers/claude/usage-fetch.js'
import { readSettings } from '../settings.js'
import { programReason } from '../usage/reasons.js'
import { createSourceTracker, readClock } from '../usage/sources.js'
import { locateClaudeCli } from './claude-cli.js'
import { createClaudeVersionStore } from './claude-version.js'

/**
 * The latest reset read, kept for the account and config file it was made for. A read that answers,
 * or says the account is signed out, replaces the grants. One that fails, or is skipped for an
 * expired token, keeps the grants last read for the same account and config file, with their read time.
 * @typedef {object} ResetInventory
 * @property {import('../providers/claude/resets.js').ClaudeResetGrant[] | null} grants - The grants, or null when the account's inventory was unavailable.
 * @property {string} configFile - The config file of the profile the read was made for.
 * @property {string} accountUuid - The account the read was made for.
 * @property {Date | null} [readAt] - When the grants were read.
 * @property {boolean} [isKept] - Whether the grants were kept after a later read failed or was skipped.
 * @property {import('../usage/reasons.js').ReasonCode | null} [failure] - Why the last read failed, or null when it didn't.
 */

/**
 * The inputs the fetcher tries, as `sources()` lists them: `claude -p /usage`, and the reset request.
 * @type {readonly string[]}
 */
const fetchInputs = Object.freeze(['usageFetch', 'usageResets'])

/**
 * Create the fetcher that keeps Claude Code's usage cache current, and the command that fetches it now.
 * @param {object} options - What to tell.
 * @param {() => void} options.onChange - Called after a fetch succeeds, to redraw the items.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when the Claude usage fetch starts or finishes.
 * @param {{ warn: (message: string) => void }} options.log - Where failures are logged.
 * @param {ResetInventory | null} [options.resetInventory] - The reset read to start with, which tests use to seed the grants.
 * @param {typeof globalThis.fetch} [options.fetch] - Makes the reset request, which tests replace.
 * @param {import('../providers/claude/resets.js').KeychainOptions} [options.keychain] - Where the Keychain is read, which tests replace.
 * @param {{ get: (key: string) => unknown, update: (key: string, value: unknown) => Thenable<void> }} [options.globalState] - Statumo's global state, where the Claude Code version a fetch reads is saved.
 * @param {string} [options.machineId] - The machine's ID, which keys the saved version with the Claude config folder.
 * @returns {{ readResets: (state: import('../providers/claude/usage-fetch.js').CacheState, settings: import('../settings.js').Settings, now: Date, accountUuid?: string | null) => (import('../providers/claude/resets.js').ClaudeResets | null), summarizeResets: (owner: { accountUuid: string | null, configFile: string }, now: Date) => (import('../providers/claude/resets.js').ClaudeResets | null), fetchNow: () => Promise<void>, sources: (settings: import('../settings.js').Settings) => import('../usage/sources.js').SourceState[], claudeVersion: (settings: import('../settings.js').Settings) => (import('./claude-version.js').SavedClaudeVersion | null) }} The reset reader, the summary of the kept grants, the fetch command, what the fetches last tried, and the Claude Code version last found.
 */
function createClaudeUsage({ onChange, onFetchingChange, log, resetInventory: initialInventory = null, fetch, keychain, globalState, machineId }) {
  /** Reads the account identity before and after a reset fetch. */
  const readAccount = createAccountReader()

  /** Each fetch input's last attempt, success, reading, and failure. */
  const tracker = createSourceTracker(fetchInputs)

  /** The Claude Code version last found for each config folder, kept for this machine, or null without global state. */
  const versions = globalState && machineId ? createClaudeVersionStore({ globalState, machineId }) : null

  /** The latest reset read, including when the account's inventory was unavailable. */
  let resetInventory = initialInventory

  /**
   * Work out the reset summary from the grants last read for an account and config file, without
   * starting a fetch, so a kept usage can drop grants that expired since. While
   * `statumo.claude.readUsageResets` is off, there's none.
   * @param {{ accountUuid: string | null, configFile: string }} owner - The account and config file the resets belong to.
   * @param {Date} now - The current time.
   * @returns {import('../providers/claude/resets.js').ClaudeResets | null} The summary, or null when no grants were read for them.
   */
  function summarizeResets({ accountUuid, configFile }, now) {
    if (!readSettings().claudeReadUsageResets) return null

    /** Whether the last reset read belongs to this account and config file. */
    const isOwner = Boolean(accountUuid) && resetInventory?.accountUuid === accountUuid && resetInventory.configFile === configFile

    if (!isOwner || !resetInventory.grants) return null

    /** The active grants' count and next expiry. */
    const summary = summarizeResetGrants(resetInventory.grants, now)

    return resetInventory.isKept ? { ...summary, isKept: true, observedAt: resetInventory.readAt ?? null } : summary
  }

  /**
   * Work out what to store after a reset read for an account and config file. Whatever the outcome,
   * the read is recorded, so the account's first reset read isn't due again at every interval.
   * @param {import('../providers/claude/resets.js').ResetFetch} result - How the read ended.
   * @param {{ accountUuid: string, configFile: string }} owner - The account and config file it was made for.
   * @returns {ResetInventory} What to store.
   */
  function nextInventory(result, owner) {
    if (result.outcome === 'answered' || result.outcome === 'signedOut') {
      return { ...owner, grants: result.grants ?? null, readAt: new Date(), isKept: false, failure: null }
    }

    /** The grants last read for the same account and config file. */
    const previous = resetInventory?.accountUuid === owner.accountUuid && resetInventory.configFile === owner.configFile ? resetInventory : null

    return {
      ...owner,
      grants: previous?.grants ?? null,
      readAt: previous?.readAt ?? null,
      isKept: Boolean(previous?.grants),
      failure: result.outcome === 'failed' ? result.reason ?? null : previous?.failure ?? null,
    }
  }

  /** The fetcher, which runs one fetch at a time. */
  const fetcher = createUsageFetcher({
    /**
     * Find Claude Code's command line and have it fetch the usage.
     * @returns {Promise<void>} Resolves once the usage is fetched.
     * @throws {Error} When there's no command line, or the fetch fails.
     */
    fetch: async () => {
      /** When the fetch began, by the wall clock and on the read clock, and the selected profile, Claude Code command line, and environment. */
      const startedAt = new Date()
      const startedAtMs = readClock()
      const settings = readSettings()
      const { configDirectory, usesConfigDirVariable } = settings.claudeProfile
      const located = await locateClaudeCli(settings)

      if (!located) {
        tracker.record('usageFetch', startedAt, { reason: 'notFound', durationMs: readClock() - startedAtMs })
        throw new Error('Claude Code’s command line wasn’t found.')
      }

      try {
        await fetchClaudeUsage(located.cli, located.env)
      } catch (error) {
        tracker.record('usageFetch', startedAt, { reason: programReason(error), durationMs: readClock() - startedAtMs })
        throw error
      }

      // The fetch rewrites Claude Code's usage cache, which the reader reads as its own input.
      tracker.record('usageFetch', startedAt, { hasReading: true, durationMs: readClock() - startedAtMs })

      /** The account that Claude Code just fetched usage for. */
      const account = await readAccount(configDirectory, usesConfigDirVariable)

      /**
       * Save the Claude Code version the reset read found, with when it was found.
       * @param {string} version - The version.
       * @returns {void}
       */
      const onVersion = version => void versions?.save(configDirectory, version, new Date())

      /** When the reset read began, by the wall clock and on the read clock, how it ended for this subscription, unless the reset read is off, how long it took, and the identity after the request. */
      const resetReadAt = new Date()
      const resetStartedAt = readClock()
      const result = settings.claudeReadUsageResets && account.accountUuid && account.access === 'subscription' ? await fetchClaudeResetGrants(settings.claudeProfile, located, { fetch, keychain, onVersion }) : null
      const resetMs = readClock() - resetStartedAt
      const current = await readAccount(configDirectory, usesConfigDirVariable)

      // A read that sent nothing, as for a token Claude Code renews the next time it runs, isn't an attempt.
      if (result && result.outcome !== 'skipped') tracker.record('usageResets', resetReadAt, { reason: result.outcome === 'failed' ? result.reason ?? 'unexpected' : null, hasReading: Boolean(result.grants), durationMs: resetMs })

      resetInventory = result && account.accountUuid === current.accountUuid && current.access === 'subscription'
        ? nextInventory(result, { configFile: globalConfigPath(configDirectory, usesConfigDirVariable), accountUuid: account.accountUuid })
        : null
    },
    onFetched: onChange,
    onFetchingChange,

    /**
     * Log a failed fetch.
     * @param {string} message - The failure's message.
     * @returns {void}
     */
    warn: message => log.warn(message),
  })

  return {
    /**
     * List what the fetches last tried: `claude -p /usage`, as `usageFetch`, switched off while
     * `statumo.claude.usageRefreshMinutes` is 0, and the reset request, as `usageResets`, switched off
     * while `statumo.claude.readUsageResets` is. An answer without an eligible reset program gives no
     * reading, as for an account outside the program.
     * @param {import('../settings.js').Settings} settings - The current settings.
     * @returns {import('../usage/sources.js').SourceState[]} Each input's state.
     */
    sources: settings => tracker.list().map(state => ({ ...state, isOff: state.id === 'usageFetch' ? fetchIntervalMs(settings.claudeUsageRefreshMinutes) === 0 : !settings.claudeReadUsageResets })),

    /**
     * Give the Claude Code version Statumo last found for the selected config folder on this machine,
     * by the mod check or a usage fetch in any window.
     * @param {import('../settings.js').Settings} settings - The current settings.
     * @returns {import('./claude-version.js').SavedClaudeVersion | null} The version and when it was read, or null.
     */
    claudeVersion: settings => versions?.read(settings.claudeProfile.configDirectory) ?? null,

    /**
     * Give the hover the current account's resets and refresh usage when the focused window is due.
     * While `statumo.claude.readUsageResets` is off, no first reset read is due and there are no resets.
     * @param {import('../providers/claude/usage-fetch.js').CacheState} state - What the Claude reader saw.
     * @param {import('../settings.js').Settings} settings - The current settings.
     * @param {Date} now - The current time.
     * @param {string | null} [accountUuid] - The signed-in account's identifier.
     * @returns {import('../providers/claude/resets.js').ClaudeResets | null} The current account's reset summary.
     */
    readResets: (state, settings, now, accountUuid = null) => {
      /** The config file identifying the selected profile. */
      const { configDirectory, usesConfigDirVariable } = settings.claudeProfile
      const configFile = globalConfigPath(configDirectory, usesConfigDirVariable)

      // With the reset read off, forget the grants, so turning it back on reads them first.
      if (!settings.claudeReadUsageResets) resetInventory = null

      /** Whether this subscription has already had a reset read in this window. */
      const subscription = Boolean(accountUuid && state.access === 'subscription')
      const hasRead = subscription && resetInventory?.accountUuid === accountUuid && resetInventory.configFile === configFile

      if (vscode.window.state.focused) {
        fetcher.fetchIfDue(state, now, fetchIntervalMs(settings.claudeUsageRefreshMinutes), subscription && !hasRead && settings.claudeReadUsageResets)
      }

      return hasRead ? summarizeResets({ accountUuid, configFile }, now) : null
    },

    summarizeResets,

    /**
     * Fetch the usage now, showing progress in the status bar and a warning when it fails.
     * @returns {Promise<void>} Resolves once the fetch finishes or fails.
     */
    fetchNow: async () => {
      try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Fetching Claude Code usage' }, () => fetcher.fetchNow())
      } catch {
        void vscode.window.showWarningMessage('Couldn’t have Claude Code fetch its usage. See the Statumo output for details.')
      }
    },
  }
}

export { createClaudeUsage }
