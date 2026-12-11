/**
 * Integration diagnostics command.
 * @file Show the integration diagnostics report in a read-only document, running each enabled provider's program for its version, and open VS Code's issue reporter with the report, or copy it to the clipboard when the reporter can't take it.
 */

import { access } from 'node:fs/promises'
import * as vscode from 'vscode'
import { locateClaudeCli } from './claude-cli.js'
import { machineKey } from './machine.js'
import { openModState } from '../mod/prompt.js'
import { findCodexProgram } from '../providers/codex/app-server.js'
import { findAgyProgram } from '../providers/gemini/cli.js'
import { runProgram } from '../programs.js'
import { programReason } from '../usage/reasons.js'
import { buildDiagnosticsReport, parseVersionOutput } from '../view/diagnostics.js'

/**
 * The scheme of the read-only documents the report opens in.
 * @type {string}
 */
const diagnosticsScheme = 'statumo-diagnostics'

/**
 * VS Code's command that opens its issue reporter.
 * @type {string}
 */
const issueReporterCommand = 'workbench.action.openIssueReporter'

/**
 * Where Statumo's issues are filed, which the clipboard fallback names.
 * @type {string}
 */
const issuesUrl = 'https://github.com/CassidyDC/vscode-statumo/issues'

/**
 * How long each program's `--version` may run, in milliseconds.
 * @type {number}
 */
const versionTimeoutMs = 5000

/**
 * How many reports a window keeps for their open documents and the **Report an Issue** button.
 * @type {number}
 */
const keptReports = 10

/**
 * The Codex extension's id.
 * @type {string}
 */
const codexExtensionId = 'openai.chatgpt'

/**
 * A program to run `--version` for, and the environment to run it in.
 * @typedef {object} ProgramLocation
 * @property {string} file - The program.
 * @property {NodeJS.ProcessEnv} [env] - Its environment.
 */

/**
 * Where each provider's program is, as Statumo finds it to read usage. Tests replace them.
 * @type {Record<'claude' | 'codex' | 'gemini', (settings: import('../settings.js').Settings) => Promise<ProgramLocation | null>>}
 */
const programLocators = {
  /**
   * Find Claude Code's command line, with its profile's environment.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @returns {Promise<ProgramLocation | null>} The command line, or null when there's none.
   */
  claude: async settings => {
    /** The command line and its environment. */
    const located = await locateClaudeCli(settings)

    return located && { file: located.cli, env: located.env }
  },

  /**
   * Find the Codex program the Codex extension ships, or `codex` on the PATH.
   * @returns {Promise<ProgramLocation>} The program.
   */
  codex: async () => ({ file: findCodexProgram(vscode.extensions.getExtension(codexExtensionId)?.extensionPath) }),

  /**
   * Find Antigravity CLI where Statumo runs `agy usage` from.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @returns {Promise<ProgramLocation>} The program.
   */
  gemini: async settings => ({ file: await findAgyProgram(settings.geminiCliPath) }),
}

/**
 * Run a program's `--version` in the private folder, through the launcher that stops it with
 * everything it started at its deadline, and keep only the version it gives.
 * @param {ProgramLocation | null} location - The program, or null when there's none.
 * @returns {Promise<{ version: string | null, reason: import('../usage/reasons.js').ReasonCode | null }>} The version, or why there's none.
 */
async function readProgramVersion(location) {
  if (!location) return { version: null, reason: 'notFound' }

  try {
    /** What the program printed. */
    const { stdout } = await runProgram(location.file, ['--version'], { timeoutMs: versionTimeoutMs, env: location.env, maxOutputBytes: 64 * 1024 })

    /** The version it gave. */
    const version = parseVersionOutput(stdout)

    return version ? { version, reason: null } : { version: null, reason: 'invalidResponse' }
  } catch (error) {
    return { version: null, reason: programReason(error) }
  }
}

/**
 * Check whether a folder exists, without keeping its path.
 * @param {string} folder - The folder.
 * @returns {Promise<boolean>} True when it exists.
 */
async function folderExists(folder) {
  try {
    await access(folder)
    return true
  } catch {
    return false
  }
}

/**
 * Set up the diagnostics report: the read-only documents it opens in, the command that shows it, and
 * the **Report an Issue** button's command.
 * @param {object} options - What the report reads.
 * @param {vscode.ExtensionContext} options.context - The extension's context, for its version, id, and global state.
 * @param {import('../refresh.js').RefreshLoop} options.loop - The refresh loop, which gives each tool's last usage, inputs, and last pass.
 * @param {ReadonlyArray<{ id: 'claude' | 'codex' | 'gemini', name: string }>} options.tools - The tools, in order.
 * @param {() => import('../settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {(settings: import('../settings.js').Settings) => (import('./claude-version.js').SavedClaudeVersion | null)} options.claudeVersion - Gives the Claude Code version Statumo last found for the selected config folder.
 * @param {string} options.machineId - The machine's ID, which keys the Usage mod's state.
 * @param {{ debug?: (message: string) => void }} options.log - Where a failure to open the issue reporter is logged.
 * @returns {{ show: () => Promise<void>, reportIssue: (uri?: vscode.Uri) => Promise<void>, build: () => Promise<string>, dispose: () => void }} Shows the report, opens the issue reporter with it, builds it, and removes the document provider.
 */
function createDiagnostics({ context, loop, tools, readSettings, claudeVersion, machineId, log }) {
  /**
   * The reports this window made, by their document's URI, newest last.
   * @type {Map<string, string>}
   */
  const reports = new Map()

  /** How many reports this window made, which names each one's document. */
  let count = 0

  /** The provider of the report documents, which are read-only and never saved. */
  const registration = vscode.workspace.registerTextDocumentContentProvider(diagnosticsScheme, {
    /**
     * Give a report's text.
     * @param {vscode.Uri} uri - The report's document.
     * @returns {string} The report, or an empty text for one this window no longer keeps.
     */
    provideTextDocumentContent: uri => reports.get(uri.toString()) ?? '',
  })

  /**
   * Read what the last Usage mod check found for the selected Claude config folder, with whether the
   * folder the marketplace names exists now, keeping no path.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @returns {Promise<import('../view/diagnostics.js').ModReport>} The mod's state.
   */
  async function readMod(settings) {
    /** The mod check's state, and its last finished and unfinished checks. */
    const state = openModState(context.globalState, machineKey(machineId, settings.claudeProfile.configDirectory))
    const finished = state.finished()
    const attempt = state.attempt()

    /** What the marketplace names now. */
    const marketplace = !finished?.marketplaceFolder ? 'notAdded' : await folderExists(finished.marketplaceFolder) ? 'exists' : 'gone'

    return {
      claudeVersion: claudeVersion(settings),
      finished: finished && { at: new Date(finished.at), installed: Boolean(finished.installed), loadError: Boolean(finished.loadError), marketplace },
      attempt: attempt && (!finished || attempt.at > finished.at) ? { at: new Date(attempt.at), reason: attempt.reason } : null,
      removed: state.removed(),
    }
  }

  /**
   * List what a tool last tried with each input, or nothing when listing them throws, which logs at
   * the debug level.
   * @param {string} toolId - The tool's id.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @returns {import('../usage/sources.js').SourceState[]} Each input's state.
   */
  function listSources(toolId, settings) {
    try {
      return loop.sources(toolId, settings)
    } catch (error) {
      log.debug?.(`Couldn't list the inputs of ${toolId} for the diagnostics report: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /**
   * Build the report from what each enabled provider last tried and the versions of their programs.
   * @returns {Promise<string>} The report.
   */
  async function build() {
    /** The settings, and the providers whose items are on. */
    const settings = readSettings()
    const enabled = tools.filter(tool => settings.tools[tool.id].enabled)

    /** Each enabled provider's program version, read at once. */
    const programs = await Promise.all(enabled.map(async tool => ({ toolId: tool.id, ...await readProgramVersion(await programLocators[tool.id](settings).catch(() => null)) })))

    /** Each provider's part, which lists no inputs when listing them throws, so the report still opens. */
    const providers = await Promise.all(tools.map(async tool => ({
      id: tool.id,
      name: tool.name,
      enabled: settings.tools[tool.id].enabled,
      usage: loop.lastUsage(tool.id),
      sources: listSources(tool.id, settings),
      ...(tool.id === 'claude' && settings.tools.claude.enabled && { mod: await readMod(settings) }),
    })))

    return buildDiagnosticsReport({
      now: new Date(),
      statumoVersion: context.extension?.packageJSON?.version,
      vscodeVersion: vscode.version,
      appName: vscode.env.appName,
      platform: process.platform,
      arch: process.arch,
      remoteName: vscode.env.remoteName ?? null,
      lastPass: loop.lastPass(),
      programs,
      providers,
    })
  }

  /**
   * Build the report and show it in a read-only document of its own.
   * @returns {Promise<void>} Resolves once it shows.
   */
  async function show() {
    /** The report, and its document's URI. */
    const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Building the Statumo diagnostics report' }, build)
    const uri = vscode.Uri.from({ scheme: diagnosticsScheme, path: '/Statumo Diagnostics.md', query: String(++count) })

    reports.set(uri.toString(), report)

    for (const key of [...reports.keys()].slice(0, -keptReports)) reports.delete(key)

    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false })
  }

  /**
   * Open VS Code's issue reporter for Statumo with a report as the issue's body, where the person
   * reads it before sending. When feedback is off, the reporter isn't in this build, or opening it
   * fails, copy the report to the clipboard and say where to paste it.
   * @param {vscode.Uri} [uri] - The report's document, from the button on its title bar, or none to build a report.
   * @returns {Promise<void>} Resolves once the reporter opens or the report is copied.
   */
  async function reportIssue(uri) {
    /** The report. */
    const report = (uri && reports.get(uri.toString())) ?? await build()

    /** Whether feedback is on, since with it off the reporter only says feedback is disabled, and whether this build has the reporter. */
    const isFeedbackOn = vscode.workspace.getConfiguration('telemetry').get('feedback.enabled', true) !== false
    const hasReporter = isFeedbackOn && (await vscode.commands.getCommands(true)).includes(issueReporterCommand)

    if (hasReporter) {
      try {
        await vscode.commands.executeCommand(issueReporterCommand, { extensionId: context.extension.id, issueBody: report })
        return
      } catch (error) {
        log.debug?.(`Couldn't open the issue reporter: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    await vscode.env.clipboard.writeText(report)

    /** The button the person chose. */
    const choice = await vscode.window.showInformationMessage(`Statumo copied the diagnostics report to the clipboard. Paste it into a new issue at ${issuesUrl}.`, 'Open New Issue')
    if (choice === 'Open New Issue') await vscode.env.openExternal(vscode.Uri.parse(`${issuesUrl}/new`))
  }

  /**
   * Remove the report documents' provider.
   * @returns {void}
   */
  const dispose = () => registration.dispose()
  return { show, reportIssue, build, dispose }
}

export { createDiagnostics, diagnosticsScheme, issueReporterCommand, issuesUrl, programLocators }
