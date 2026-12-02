/**
 * Claude Code usage fetches.
 * @file Have Claude Code fetch the account's usage again once its cache is old, or right away when asked.
 */

import * as vscode from 'vscode'
import { fetchClaudeUsage } from '../providers/claude/cli.js'
import { locateClaudeCli } from './claude-cli.js'
import { createUsageFetcher, fetchIntervalMs } from '../providers/claude/usage-fetch.js'

/**
 * Create the fetcher that keeps Claude Code's usage cache current, and the command that fetches it now.
 * @param {object} options - What to tell.
 * @param {() => void} options.onChange - Called after a fetch succeeds, to redraw the items.
 * @param {{ warn: (message: string) => void }} options.log - Where failures are logged.
 * @returns {{ fetchIfDue: (state: import('../providers/claude/usage-fetch.js').CacheState, settings: import('../settings.js').Settings, now: Date) => void, fetchNow: () => Promise<void> }} The fetcher and command.
 */
function createClaudeUsage({ onChange, log }) {
  /** The fetcher, which runs one fetch at a time. */
  const fetcher = createUsageFetcher({
    /**
     * Find Claude Code's command line and have it fetch the usage.
     * @returns {Promise<void>} Resolves once the usage is fetched.
     * @throws {Error} When there's no command line, or the fetch fails.
     */
    fetch: async () => {
      /** Claude Code's command line and its environment. */
      const located = await locateClaudeCli()

      if (!located) throw new Error('Claude Code’s command line wasn’t found.')

      await fetchClaudeUsage(located.cli, located.env)
    },
    onFetched: onChange,

    /**
     * Log a failed fetch.
     * @param {string} message - The failure's message.
     * @returns {void}
     */
    warn: message => log.warn(message),
  })

  return {
    /**
     * Fetch the usage when this window has focus and the cache is due, by the interval in the settings.
     * @param {import('../providers/claude/usage-fetch.js').CacheState} state - What the Claude reader saw.
     * @param {import('../settings.js').Settings} settings - The current settings.
     * @param {Date} now - The current time.
     * @returns {void}
     */
    fetchIfDue: (state, settings, now) => {
      if (vscode.window.state.focused) fetcher.fetchIfDue(state, now, fetchIntervalMs(settings.claudeUsageRefreshMinutes))
    },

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
