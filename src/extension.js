/**
 * Statumo extension entry point.
 * @file Show Claude Code and Codex usage as two status bar items and keep them current.
 */

import * as vscode from 'vscode'
import { createCodexResets } from './codex-resets.js'
import { fetchClaudeUsage, findClaudeCli } from './mod/cli.js'
import { createTools } from './providers/index.js'
import { pruneClaudeSessions } from './providers/claude/index.js'
import { createUsageFetcher, fetchIntervalMs } from './providers/claude/usage-fetch.js'
import { startRefreshLoop } from './refresh.js'
import { claudeEnv, claudeExtensionId, installClaudeMod, offerClaudeMod } from './mod/prompt.js'
import { readSettings } from './settings.js'
import { createStatusItem } from './view/status-item.js'

/**
 * How old an unchanged Claude session file must be before it's deleted.
 * @type {number}
 */
const sessionFileMaxAgeMs = 30 * 86_400_000

/**
 * How often old Claude session files are pruned, in milliseconds.
 * @type {number}
 */
const pruneIntervalMs = 86_400_000

/**
 * Have Claude Code fetch its usage now, showing progress in the status bar and a warning when it fails.
 * @param {import('./providers/claude/usage-fetch.js').UsageFetcher} fetcher - The usage fetcher.
 * @returns {Promise<void>} Resolves once the fetch finishes or fails.
 */
async function fetchClaudeUsageNow(fetcher) {
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Fetching Claude Code usage' }, () => fetcher.fetchNow())
  } catch {
    void vscode.window.showWarningMessage('Couldn’t have Claude Code fetch its usage. See the Statumo output for details.')
  }
}

/**
 * Read Codex's live usage from its app server now, showing progress in the status bar and a warning when it fails.
 * @param {{ read: () => Promise<unknown> }} codexResets - The Codex live status poller.
 * @returns {Promise<void>} Resolves once the read finishes or fails.
 */
async function fetchCodexUsageNow(codexResets) {
  /** The status read, or null when it couldn't be read. */
  const status = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Reading Codex usage' }, () => codexResets.read())

  if (!status) void vscode.window.showWarningMessage('Couldn’t read Codex usage. See the Statumo output for details.')
}

/**
 * Activate the extension: create the items, then refresh them on a timer and on changes.
 * @param {vscode.ExtensionContext} context - The extension's context.
 * @returns {void}
 */
function activate(context) {
  /** The Statumo output channel. */
  const log = vscode.window.createOutputChannel('Statumo', { log: true })

  /** The Codex app server's live status and usage resets, which redraw the items after each read. */
  const codexResets = createCodexResets({
    readSettings,

    /**
     * Whether this window has focus.
     * @returns {boolean} True when focused.
     */
    isFocused: () => vscode.window.state.focused,

    /**
     * Redraw the items with the new live status.
     * @returns {void}
     */
    onChange: () => void loop.refresh(),
    log,
  })

  /** The fetcher that has Claude Code fetch its usage again once its cache is old. */
  const claudeUsageFetcher = createUsageFetcher({
    /**
     * Find Claude Code's command line and have it fetch the usage.
     * @returns {Promise<void>} Resolves once the usage is fetched.
     */
    fetch: async () => {
      /** The environment to run Claude Code in, and its command line. */
      const env = claudeEnv()
      const cli = await findClaudeCli({ extensionPath: vscode.extensions.getExtension(claudeExtensionId)?.extensionPath, env })

      if (!cli) throw new Error('Claude Code’s command line wasn’t found.')

      await fetchClaudeUsage(cli, env)
    },

    /**
     * Redraw the items with the fresh usage.
     * @returns {void}
     */
    onFetched: () => void loop.refresh(),

    /**
     * Log a failed fetch.
     * @param {string} message - The failure's message.
     * @returns {void}
     */
    warn: message => log.warn(message),
  })

  /** The tools. */
  const tools = createTools({
    getCodexLive: codexResets.latest,

    /**
     * Have Claude Code fetch its usage when this window has focus and the cache is due for a fetch.
     * @param {import('./providers/claude/usage-fetch.js').CacheState} state - What the Claude reader saw.
     * @param {import('./settings.js').Settings} settings - The current settings.
     * @param {Date} now - The current time.
     * @returns {void}
     */
    onClaudeCache: (state, settings, now) => {
      if (vscode.window.state.focused) claudeUsageFetcher.fetchIfDue(state, now, fetchIntervalMs(settings.claudeUsageRefreshMinutes))
    },
  })

  /** Each tool's item. */
  const items = new Map(tools.map(tool => [tool.id, createStatusItem(tool)]))

  /** The refresh loop. */
  const loop = startRefreshLoop({
    tools,
    items,
    readSettings,

    /**
     * Read the workspace folders' paths.
     * @returns {string[]} The paths.
     */
    readFolders: () => (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath),

    /**
     * Whether this window has focus.
     * @returns {boolean} True when focused.
     */
    isFocused: () => vscode.window.state.focused,
    log,
  })

  /**
   * Delete old Claude session files, logging rather than failing.
   * @returns {Promise<void>} Resolves once pruning finishes.
   */
  const prune = async () => {
    try {
      /** How many files were deleted. */
      const deleted = await pruneClaudeSessions({
        configDirectory: readSettings().claudeDirectory,
        maxAgeMs: sessionFileMaxAgeMs,
        now: new Date(),
      })
      if (deleted) log.info(`Deleted ${deleted} Claude session files older than 30 days.`)
    } catch (error) {
      log.warn(`Couldn't prune Claude session files: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The prune timer. */
  const pruneTimer = setInterval(() => void prune(), pruneIntervalMs)

  context.subscriptions.push(
    log,
    ...items.values(),
    loop,
    codexResets,
    {
      /**
       * Stop pruning old Claude session files.
       * @returns {void}
       */
      dispose: () => clearInterval(pruneTimer),
    },
    vscode.commands.registerCommand('statumo.refresh', () => loop.refresh()),
    vscode.commands.registerCommand('statumo.useCodexReset', () => codexResets.useReset()),
    vscode.commands.registerCommand('statumo.fetchClaudeUsage', () => fetchClaudeUsageNow(claudeUsageFetcher)),
    vscode.commands.registerCommand('statumo.fetchCodexUsage', () => fetchCodexUsageNow(codexResets)),
    vscode.commands.registerCommand('statumo.installClaudeMod', () => installClaudeMod(context, log)),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('statumo')) return

      void loop.refresh()
      void codexResets.read()
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void loop.refresh()),
    vscode.window.onDidChangeWindowState(state => {
      if (!state.focused) return

      void loop.refresh()
      codexResets.readIfOld()
    }),
  )

  void prune()
  void loop.refresh()
  void codexResets.read()
  void offerClaudeMod(context, log)
}

/**
 * Deactivate the extension. The context's subscriptions dispose the items and timers.
 * @returns {void}
 */
function deactivate() {}

export { activate, deactivate }
