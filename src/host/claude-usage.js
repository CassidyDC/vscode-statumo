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
import { locateClaudeCli } from './claude-cli.js'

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
 * Create the fetcher that keeps Claude Code's usage cache current, and the command that fetches it now.
 * @param {object} options - What to tell.
 * @param {() => void} options.onChange - Called after a fetch succeeds, to redraw the items.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when the Claude usage fetch starts or finishes.
 * @param {{ warn: (message: string) => void }} options.log - Where failures are logged.
 * @param {ResetInventory | null} [options.resetInventory] - The reset read to start with, which tests use to seed the grants.
 * @param {typeof globalThis.fetch} [options.fetch] - Makes the reset request, which tests replace.
 * @param {import('../providers/claude/resets.js').KeychainOptions} [options.keychain] - Where the Keychain is read, which tests replace.
 * @returns {{ readResets: (state: import('../providers/claude/usage-fetch.js').CacheState, settings: import('../settings.js').Settings, now: Date, accountUuid?: string | null) => (import('../providers/claude/resets.js').ClaudeResets | null), summarizeResets: (owner: { accountUuid: string | null, configFile: string }, now: Date) => (import('../providers/claude/resets.js').ClaudeResets | null), fetchNow: () => Promise<void> }} The reset reader, the summary of the kept grants, and the fetch command.
 */
function createClaudeUsage({ onChange, onFetchingChange, log, resetInventory: initialInventory = null, fetch, keychain }) {
  /** Reads the account identity before and after a reset fetch. */
  const readAccount = createAccountReader()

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
      /** The selected profile, Claude Code command line, and environment. */
      const settings = readSettings()
      const { configDirectory, usesConfigDirVariable } = settings.claudeProfile
      const located = await locateClaudeCli(settings)

      if (!located) throw new Error('Claude Code’s command line wasn’t found.')

      await fetchClaudeUsage(located.cli, located.env)

      /** The account that Claude Code just fetched usage for. */
      const account = await readAccount(configDirectory, usesConfigDirVariable)

      /** How the reset read for this subscription ended, unless the reset read is off, and the identity after the request. */
      const result = settings.claudeReadUsageResets && account.accountUuid && account.access === 'subscription' ? await fetchClaudeResetGrants(settings.claudeProfile, located, { fetch, keychain }) : null
      const current = await readAccount(configDirectory, usesConfigDirVariable)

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
