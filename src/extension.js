/**
 * Statumo extension entry point.
 * @file Show Claude Code and Codex usage as two status bar items and keep them current.
 */

import * as vscode from 'vscode'
import { createClaudeUsage } from './host/claude-usage.js'
import { createCodexResets } from './host/codex-resets.js'
import { createCollapsedItems } from './host/collapsed-items.js'
import { commandIds } from './commands.js'
import { createTools } from './providers/index.js'
import { pruneClaudeSessions } from './providers/claude/index.js'
import { startRefreshLoop } from './refresh.js'
import { installClaudeMod, offerClaudeMod } from './mod/prompt.js'
import { readSettings } from './settings.js'
import { formatReset } from './view/format.js'
import { windowNames } from './view/segments.js'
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
 * What the extension gives the extension host smoke test, and nothing else: a way to read which items
 * are hidden until reset, which tests can't otherwise read.
 * @typedef {object} TestApi
 * @property {(toolId: string, usage: import('./usage/model.js').ToolUsage | null, now: Date) => Promise<import('./host/collapsed-items.js').CollapsedState | null>} collapsedState - Until when a tool's item is collapsed, and which limit it waits on.
 */

/**
 * Activate the extension: create the items, then refresh them on a timer and on changes.
 * @param {vscode.ExtensionContext} context - The extension's context.
 * @returns {TestApi | undefined} The test API while VS Code runs the extension's tests, or nothing otherwise, so other extensions see nothing.
 */
function activate(context) {
  /** The Statumo output channel. */
  const log = vscode.window.createOutputChannel('Statumo', { log: true })

  /** The Codex app server's live status and usage resets, which redraw the items after each read. */
  const codexResets = createCodexResets({
    readSettings,
    storageDirectory: context.globalStorageUri.fsPath,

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

  /** The fetcher that keeps Claude Code's usage cache current, which redraws the items after each fetch. */
  const claudeUsage = createClaudeUsage({
    /**
     * Redraw the items with the fresh usage.
     * @returns {void}
     */
    onChange: () => void loop.refresh(),
    log,
  })

  /** The tools. */
  const tools = createTools({
    getCodexLive: codexResets.latest,
    onClaudeCache: claudeUsage.fetchIfDue,
  })

  /** Each tool's status bar item. */
  const items = new Map(tools.map(tool => [tool.id, createStatusItem(tool)]))

  /** The profile's user-selected visibility for each tool. */
  const collapsed = createCollapsedItems({
    storageDirectory: context.globalStorageUri.fsPath,
    globalState: context.globalState,
    toolIds: tools.map(tool => tool.id),

    /**
     * Let the focused window decide whether a collapse should end before its reset time.
     * @returns {boolean} True when focused.
     */
    isFocused: () => vscode.window.state.focused,
  })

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

    log,
    collapsedState: collapsed.collapsedState,
  })

  /**
   * Collapse a tool's item until a full limit resets, from the hover's link, and say how to bring it back.
   * @param {unknown} toolId - The tool's id.
   * @param {unknown} resetsAt - When the limit resets, in epoch milliseconds.
   * @param {unknown} window - The limit, `fiveHour` or `sevenDay`.
   * @returns {Promise<void>} Resolves once the item is redrawn and the message answered.
   */
  const collapseItem = async (toolId, resetsAt, window) => {
    /** Until when the item is collapsed, and which limit it waits on, or null when the link was stale. */
    const state = await collapsed.collapse(toolId, resetsAt, window)

    if (!state) return

    await loop.refresh()

    /** The tool's name, and the button that expands the item right away. */
    const name = tools.find(tool => tool.id === toolId)?.name ?? 'The item'
    const show = 'Show Now'

    /** The button chosen. */
    const choice = await vscode.window.showInformationMessage(`${name} usage is hidden until its ${windowNames[state.window]} resets ${formatReset(state.until, new Date(), { timeFormat: readSettings().timeFormat })}. Its logo stays in the status bar; hover it to show the usage again.`, show)

    if (choice === show) await expandItem(toolId)
  }

  /**
   * Show a collapsed item in full again.
   * @param {unknown} toolId - The tool's id.
   * @returns {Promise<void>} Resolves once the item is redrawn.
   */
  const expandItem = async toolId => {
    await collapsed.expand(toolId)
    await loop.refresh()
  }

  /**
   * Delete old Claude session files, logging rather than failing.
   * @returns {Promise<void>} Resolves once pruning finishes.
   */
  const prune = async () => {
    try {
      /** How many files were deleted. */
      const deleted = await pruneClaudeSessions({
        configDirectory: readSettings().claudeProfile.configDirectory,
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
    vscode.commands.registerCommand(commandIds.refresh, () => loop.refresh({ full: true })),
    vscode.commands.registerCommand(commandIds.useCodexReset, () => codexResets.useReset()),
    vscode.commands.registerCommand(commandIds.fetchClaudeUsage, () => claudeUsage.fetchNow()),
    vscode.commands.registerCommand(commandIds.fetchCodexUsage, () => codexResets.fetchNow()),
    vscode.commands.registerCommand(commandIds.installClaudeMod, () => installClaudeMod(context, log)),
    vscode.commands.registerCommand(commandIds.collapseItem, collapseItem),
    vscode.commands.registerCommand(commandIds.expandItem, expandItem),
    vscode.commands.registerCommand(commandIds.showCollapsedItems, async () => {
      await collapsed.expandAll()
      await loop.refresh()
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('statumo')) return

      void loop.refresh({ full: true })
      void codexResets.readIfOld()
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void loop.refresh({ full: true })),
    vscode.window.onDidChangeWindowState(state => {
      if (!state.focused) return

      void loop.refresh({ full: true })
      void codexResets.readIfOld()
    }),
  )

  void prune()
  void loop.refresh()
  void codexResets.readIfOld()
  void offerClaudeMod(context, log)

  return context.extensionMode === vscode.ExtensionMode.Test ? { collapsedState: collapsed.collapsedState } : undefined
}

/**
 * Deactivate the extension. The context's subscriptions dispose the items and timers.
 * @returns {void}
 */
function deactivate() {}

export { activate, deactivate }
