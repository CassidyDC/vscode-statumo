/**
 * Statumo extension entry point.
 * @file Show Claude Code, Codex, and Gemini usage in the status bar and keep it current.
 */

import os from 'node:os'
import path from 'node:path'
import * as vscode from 'vscode'
import { createClaudeSignInStore } from './host/claude-sign-in.js'
import { createClaudeUsage } from './host/claude-usage.js'
import { createCodexResets } from './host/codex-resets.js'
import { createCodexSignInFile } from './host/codex-sign-in.js'
import { createDiagnostics } from './host/diagnostics.js'
import { createGeminiUsage } from './host/gemini-usage.js'
import { commandIds } from './commands.js'
import { createTools } from './providers/index.js'
import { pruneClaudeSessions } from './providers/claude/index.js'
import { createCodexAccount } from './providers/codex/account.js'
import { createCodexWaiting } from './providers/codex/waiting.js'
import { minimumAgyVersion } from './providers/gemini/cli.js'
import { pruneSnapshots, snapshotFolder } from './providers/gemini/snapshots.js'
import { startRefreshLoop } from './refresh.js'
import { createModCheck } from './mod/prompt.js'
import { repairLaunchers, setUpLaunchers } from './host/launchers.js'
import { readMachineId } from './host/machine.js'
import { setProgramFolder, stopPrograms } from './programs.js'
import { readSettings } from './settings.js'
import { createStatusItem } from './view/status-item.js'

/**
 * How old an unchanged Claude session file must be before it's deleted.
 * @type {number}
 */
const sessionFileMaxAgeMs = 30 * 86_400_000

/**
 * How often old Claude session files and Gemini readings are pruned, in milliseconds.
 * @type {number}
 */
const pruneIntervalMs = 86_400_000

/**
 * The private folder in the extension's global storage that every program Statumo starts runs in.
 * @type {string}
 */
const programFolderName = 'run'

/**
 * The factories `activate` sets up each provider's controllers with. Tests replace them.
 */
const controllerFactories = { createClaudeUsage, createCodexResets, createCodexWaiting, createGeminiUsage }

/**
 * The work `activate` starts in the background besides the controllers. Tests wrap it to wait for it,
 * or replace it so no Claude Code runs and nothing in the user's home folder is deleted.
 */
const startupTasks = {
  repairLaunchers,
  pruneGeminiReadings: pruneSnapshots,

  /**
   * Check the Usage mod when it's due.
   * @param {ReturnType<typeof createModCheck>} modCheck - The window's mod check.
   * @param {'start' | 'focus'} trigger - What asks for the check: a start, which includes turning the Claude item on, or the window gaining focus.
   * @returns {Promise<void>} Resolves once the check is done.
   */
  checkClaudeMod: (modCheck, trigger) => modCheck.check(trigger),
}

/**
 * Describe an error for the log's debug level, where its own text, which can hold paths, belongs.
 * @param {unknown} error - The error.
 * @returns {string} Its message.
 */
const describeError = error => (error instanceof Error ? error.message : String(error))

/**
 * A controller that failed to set up, kept for the diagnostics that report it.
 * @typedef {object} SetupFailure
 * @property {import('./usage/reasons.js').ReasonCode} reason - Why it failed: `unexpected`, since setup plans for no failure.
 * @property {Date} attemptedAt - When the setup ran.
 */

/**
 * List no inputs, for a stand-in whose setup failure `activate` lists in its place.
 * @returns {import('./usage/sources.js').SourceState[]} No inputs.
 */
const noSources = () => []

/**
 * Stand-ins for controllers that failed to set up, which report nothing and do nothing, so the other
 * providers and every command still work. `activate` lists each one's setup failure as its inputs.
 */
const inertControllers = {
  claudeUsage: {
    /**
     * Give no reset summary.
     * @returns {null} Nothing.
     */
    readResets: () => null,

    /**
     * Give no Claude Code version.
     * @returns {null} Nothing.
     */
    claudeVersion: () => null,
    sources: noSources,

    /**
     * Give no reset summary.
     * @returns {null} Nothing.
     */
    summarizeResets: () => null,

    /**
     * Fetch nothing.
     * @returns {Promise<void>} Resolves at once.
     */
    fetchNow: async () => {},
  },
  codexResets: {
    /**
     * Give no live status.
     * @returns {Promise<null>} Nothing.
     */
    latest: async () => null,

    /**
     * Read nothing.
     * @returns {Promise<void>} Resolves at once.
     */
    readIfOld: async () => {},

    /**
     * Fetch nothing.
     * @returns {Promise<void>} Resolves at once.
     */
    fetchNow: async () => {},

    /**
     * Use no reset.
     * @returns {Promise<void>} Resolves at once.
     */
    useReset: async () => {},
    sources: noSources,

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  },
  codexWaiting: {
    /**
     * Watch nothing.
     * @returns {void}
     */
    setHome: () => {},

    /**
     * Give no wrapper status.
     * @returns {null} Nothing.
     */
    latest: () => null,
    sources: noSources,

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  },
  geminiUsage: {
    /**
     * Watch nothing.
     * @returns {void}
     */
    configure: () => {},

    /**
     * Give no Gemini usage.
     * @returns {null} Nothing.
     */
    latest: () => null,

    /**
     * Read nothing.
     * @returns {Promise<null>} Nothing, since nothing was read.
     */
    reread: async () => null,

    /**
     * Fetch nothing.
     * @returns {Promise<null>} Nothing, since no quota command ran.
     */
    fetchNow: async () => null,

    /**
     * Fetch nothing.
     * @returns {Promise<void>} Resolves at once.
     */
    refreshIfDue: async () => {},
    sources: noSources,

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  },
}

/**
 * Activate the extension: create the items, then refresh them on a timer and on changes.
 * @param {vscode.ExtensionContext} context - The extension's context.
 * @returns {void}
 */
function activate(context) {
  setProgramFolder(path.join(context.globalStorageUri.fsPath, programFolderName))

  /** The Statumo output channel. */
  const log = vscode.window.createOutputChannel('Statumo', { log: true })

  /** The ID of the machine the extension host runs on, which keys the state kept for each machine. */
  const machineId = readMachineId(context.globalStorageUri.fsPath, {
    /**
     * Log why the machine ID lasts only for this session.
     * @param {string} message - The note.
     * @returns {void}
     */
    warn: message => log.warn(message),

    /**
     * Log the failure's own text.
     * @param {string} message - The text.
     * @returns {void}
     */
    debug: message => log.debug(message),
  })

  /** The Usage mod check, which keeps its state for each machine and Claude config folder. */
  const modCheck = createModCheck({ context, log, machineId })

  /**
   * Check the Usage mod in the background, logging rather than failing.
   * @param {'start' | 'focus'} trigger - What asks for the check.
   * @returns {void}
   */
  const checkClaudeMod = trigger => void startupTasks.checkClaudeMod(modCheck, trigger).catch(error => {
    log.warn('Couldn\'t check the Usage mod: unexpected.')
    log.debug(`Couldn't check the Usage mod: ${describeError(error)}`)
  })

  /**
   * The controllers that failed to set up, by name, for the diagnostics to report.
   * @type {Map<string, SetupFailure>}
   */
  const setupFailures = new Map()

  /**
   * Set up one controller, or log its failure, keep it as `unexpected`, and give a stand-in that
   * reports nothing, so one that throws leaves the others and every command working. The stand-in
   * lists the failure as an input named for the controller, in place of the inputs it would list.
   * @template T
   * @param {keyof typeof inertControllers} name - The controller's name.
   * @param {string} label - What the controller does, as the log names it.
   * @param {() => T} create - Sets it up.
   * @returns {T} The controller, or its stand-in.
   */
  const setUp = (name, label, create) => {
    try {
      return create()
    } catch (error) {
      log.error(`Couldn't set up ${label}, so it reports nothing until Statumo restarts: unexpected.`)
      log.debug(`Couldn't set up ${label}: ${describeError(error)}`)

      /** The setup failure. */
      const failure = { reason: 'unexpected', attemptedAt: new Date() }

      setupFailures.set(name, failure)

      return {
        ...inertControllers[name],

        /**
         * List the setup failure as the controller's one input.
         * @returns {import('./usage/sources.js').SourceState[]} The failure.
         */
        sources: () => [{ id: name, attemptedAt: failure.attemptedAt, durationMs: null, succeededAt: null, readingAt: null, reason: failure.reason }],
      }
    }
  }

  /** The Codex account tracker, which the live status and the usage reader share, and which keeps sign-in changes beside the shared Codex status. */
  const codexAccount = createCodexAccount({ log, signInStore: createCodexSignInFile(context.globalStorageUri.fsPath) })

  /** The Codex app server's live status and usage resets, which redraw the items after each read. */
  const codexResets = setUp('codexResets', 'the Codex live usage reader', () => controllerFactories.createCodexResets({
    readSettings,
    account: codexAccount,
    storageDirectory: context.globalStorageUri.fsPath,
    machineId,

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

    /**
     * Update the Codex hover when usage starts or finishes loading.
     * @param {boolean} fetching - Whether Codex usage is loading.
     * @returns {void}
     */
    onFetchingChange: fetching => items.get('codex').setRefreshing(fetching),
    log,
  }))

  /** The fetcher that keeps Claude Code's usage cache current, which redraws the items after each fetch. */
  const claudeUsage = setUp('claudeUsage', 'the Claude Code usage fetcher', () => controllerFactories.createClaudeUsage({
    globalState: context.globalState,
    machineId,

    /**
     * Redraw the items with the fresh usage.
     * @returns {void}
     */
    onChange: () => void loop.refresh(),

    /**
     * Update the Claude hover when usage starts or finishes loading.
     * @param {boolean} fetching - Whether Claude usage is loading.
     * @returns {void}
     */
    onFetchingChange: fetching => items.get('claude').setRefreshing(fetching),
    log,
  }))

  /** The background reader for status files written by the optional Codex wrapper. */
  const codexWaiting = setUp('codexWaiting', 'the Codex waiting status reader', () => controllerFactories.createCodexWaiting({
    /** Refresh the displayed chat when its live state changes. */
    onChange: () => void loop.refresh(),
  }))

  /** Antigravity quota and terminal usage, read outside the common refresh loop. */
  const geminiUsage = setUp('geminiUsage', 'the Gemini usage reader', () => controllerFactories.createGeminiUsage({
    globalState: context.globalState,
    machineId,

    /** Whether this VS Code window is focused. */
    isFocused: () => vscode.window.state.focused,

    /** Refresh the displayed usage after Antigravity supplies a reading. */
    onChange: () => void loop.refresh(),

    /**
     * Swap the Gemini hover's refresh control while the CLI runs.
     * @param {boolean} fetching - Whether the quota command is running.
     */
    onFetchingChange: fetching => items.get('gemini').setRefreshing(fetching),
  }))

  /** The tools. */
  const tools = createTools({
    getCodexLive: codexResets.latest,
    getCodexWaiting: codexWaiting.latest,
    readClaudeResets: claudeUsage.readResets,
    summarizeClaudeResets: claudeUsage.summarizeResets,
    readGeminiUsage: geminiUsage.latest,
    codexAccount,
    savedClaudeVersion: claudeUsage.claudeVersion,
    claudeSignInStore: createClaudeSignInStore({ globalState: context.globalState, machineId }),
    log,
    controllerSources: {
      claude: claudeUsage.sources,

      /**
       * List what the Codex app server reads and the wrapper's status reads last tried.
       * @param {import('./settings.js').Settings} settings - The current settings.
       * @returns {import('./usage/sources.js').SourceState[]} Each input's state.
       */
      codex: settings => [...codexResets.sources(settings), ...codexWaiting.sources()],
      gemini: geminiUsage.sources,
    },
  })

  /** Each tool's status bar item. */
  const { statusBarOrder } = readSettings()
  const items = new Map(tools.map(tool => [tool.id, createStatusItem(tool, statusBarOrder.indexOf(tool.id))]))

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
  })

  /** The diagnostics report, which reads what the loop and the Usage mod check last found. */
  const diagnostics = createDiagnostics({ context, loop, tools, readSettings, claudeVersion: claudeUsage.claudeVersion, machineId, log })

  /**
   * Delete old Claude session files and Gemini status-line readings, logging rather than failing,
   * and pruning each even when the other fails.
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
      if (deleted) log.info(`Deleted ${deleted} old Claude session and status files.`)
    } catch (error) {
      log.warn('Couldn\'t prune Claude session files.')
      log.debug(`Couldn't prune Claude session files: ${describeError(error)}`)
    }

    try {
      /** How many readings were deleted from the configured folder and the helper's default one. */
      const deleted = await startupTasks.pruneGeminiReadings({
        directories: [readSettings().geminiStatusLineDirectory, path.join(os.homedir(), snapshotFolder)].filter(Boolean),
        now: new Date(),
      })
      if (deleted) log.info(`Deleted ${deleted} old Gemini status-line readings.`)
    } catch (error) {
      log.warn('Couldn\'t prune Gemini status-line readings.')
      log.debug(`Couldn't prune Gemini status-line readings: ${describeError(error)}`)
    }
  }

  /** The prune timer. */
  const pruneTimer = setInterval(() => void prune(), pruneIntervalMs)

  /** Apply the current profile and stop watching when Codex is disabled. */
  function configureCodexWaiting() {
    /** The Codex profile and visibility settings. */
    const { codexDirectory, tools: visibility } = readSettings()
    codexWaiting.setHome(visibility.codex.enabled ? codexDirectory : null)
  }

  /** Re-read each provider's local usage on demand. */
  async function refreshUsage() {
    await Promise.all([geminiUsage.reread(), loop.refresh({ full: true })])
  }

  /** Fetch quota for the CLI account, or explain how to refresh the terminal source. */
  async function fetchGeminiUsage() {
    /** The Gemini source and visibility for this window. */
    const settings = readSettings()

    if (!settings.tools.gemini.enabled) return

    if (settings.geminiStatusLineDirectory) {
      await refreshUsage()
      void vscode.window.showInformationMessage('Run /usage in Antigravity CLI to refresh the quota for that terminal session.')
      return
    }

    /** How the quota command ended, and whether a quota shows after it. */
    const result = await geminiUsage.fetchNow()

    if (result?.outcome === 'answered' && result.hasQuota) return

    /** The current settings, which may have changed during the fetch. */
    const current = readSettings()

    if (settings.geminiCliPath !== current.geminiCliPath || current.geminiStatusLineDirectory || !current.tools.gemini.enabled) return

    if (result?.outcome === 'failed' && result.hasQuota) {
      void vscode.window.showInformationMessage('Couldn’t refresh the Gemini quota. The quota shown is from an earlier reading.')
      return
    }

    void vscode.window.showInformationMessage(`Gemini quota is unavailable. Sign in to Antigravity CLI ${minimumAgyVersion} or later and check its executable path.`)
  }

  context.subscriptions.push(
    log,
    ...items.values(),
    loop,
    codexResets,
    codexWaiting,
    geminiUsage,
    diagnostics,
    {
      /**
       * Stop pruning old Claude session files.
       * @returns {void}
       */
      dispose: () => clearInterval(pruneTimer),
    },
    vscode.commands.registerCommand(commandIds.openSettings, () => vscode.commands.executeCommand('workbench.action.openSettings2', { query: `@ext:${context.extension.id}` })),
    vscode.commands.registerCommand(commandIds.refresh, refreshUsage),
    vscode.commands.registerCommand(commandIds.useCodexReset, () => codexResets.useReset()),
    vscode.commands.registerCommand(commandIds.fetchClaudeUsage, () => claudeUsage.fetchNow()),
    vscode.commands.registerCommand(commandIds.fetchCodexUsage, () => codexResets.fetchNow()),
    vscode.commands.registerCommand(commandIds.fetchGeminiUsage, fetchGeminiUsage),
    vscode.commands.registerCommand(commandIds.installClaudeMod, () => modCheck.install()),
    vscode.commands.registerCommand(commandIds.removeClaudeMod, () => modCheck.remove()),
    vscode.commands.registerCommand(commandIds.setUpLaunchers, () => setUpLaunchers(context, log)),
    vscode.commands.registerCommand(commandIds.showDiagnostics, () => diagnostics.show()),
    vscode.commands.registerCommand(commandIds.reportIssue, uri => diagnostics.reportIssue(uri)),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('statumo')) return

      configureCodexWaiting()
      geminiUsage.configure(readSettings())
      void loop.refresh({ full: true })
      void codexResets.readIfOld()

      if (event.affectsConfiguration('statumo.claude.enabled') || event.affectsConfiguration('statumo.claude.configDirectoryOverride')) checkClaudeMod('start')
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void loop.refresh({ full: true })),
    vscode.window.onDidChangeWindowState(state => {
      if (!state.focused) return

      void loop.refresh({ full: true })
      void codexResets.readIfOld()
      void geminiUsage.refreshIfDue()
      checkClaudeMod('focus')
    }),
  )

  configureCodexWaiting()
  geminiUsage.configure(readSettings())
  void prune()
  void loop.refresh()
  void codexResets.readIfOld()
  checkClaudeMod('start')
  void startupTasks.repairLaunchers(context, log).catch(error => {
    log.warn('Couldn\'t check the launchers.')
    log.debug(`Couldn't check the launchers: ${describeError(error)}`)
  })
}

/**
 * Deactivate the extension. The context's subscriptions dispose the items and timers, and every
 * program still running is stopped with everything it started. VS Code waits up to 5 seconds.
 * @returns {Promise<void>} Resolves once each program has exited or been sent `SIGKILL`.
 */
function deactivate() {
  return stopPrograms()
}

export { activate, controllerFactories, deactivate, startupTasks }
