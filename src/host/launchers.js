/**
 * Opt-in launchers.
 * @file Write the launchers that the Codex extension and Antigravity's status line run, in a folder whose path stays the same across versions, and rewrite them when Statumo or the Codex extension updates.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as vscode from 'vscode'
import { compareVersions } from '../mod/plan.js'
import { findCodexProgram } from '../providers/codex/app-server.js'
import { runProgram } from '../programs.js'

/**
 * The Codex extension's id, whose folder holds the Codex CLI.
 * @type {string}
 */
const codexExtensionId = 'openai.chatgpt'

/**
 * The folder in Statumo's global storage that holds the launchers.
 * @type {string}
 */
const launcherFolderName = 'launchers'

/**
 * Which launcher: the one `chatgpt.cliExecutable` names, or the one Antigravity's `statusLine` runs.
 * @typedef {'codex' | 'gemini'} LauncherKind
 */

/**
 * Each launcher's file name.
 * @type {Record<LauncherKind, string>}
 */
const launcherFileNames = { codex: 'statumo-codex', gemini: 'statumo-gemini-statusline' }

/**
 * Every launcher.
 * @type {LauncherKind[]}
 */
const launcherKinds = ['codex', 'gemini']

/**
 * The format of the launchers this build writes, which the marker line names. A launcher is
 * rewritten only when its marker names its kind, so a file Statumo didn't write is left alone.
 * @type {number}
 */
const launcherFormat = 1

/**
 * The global state key that holds the Node path the setup command was given.
 * @type {string}
 */
const nodePathKey = 'statumo.launchers.nodePath'

/**
 * The oldest Node that runs the Codex wrapper and the Gemini status-line helper.
 * @type {string}
 */
const minimumNodeVersion = '22.15'

/**
 * How long `node --version` may run, in milliseconds.
 * @type {number}
 */
const nodeVersionTimeoutMs = 10_000

/**
 * The setting the Codex extension runs its CLI from.
 * @type {string}
 */
const codexSetting = 'chatgpt.cliExecutable'

/**
 * Quote text for a POSIX shell, so it's one word with no expansions.
 * @param {string} text - The text.
 * @returns {string} The quoted text.
 */
function shellQuote(text) {
  return `'${text.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * The marker line that names a launcher's kind and format.
 * @param {LauncherKind} kind - The launcher.
 * @returns {string} The line.
 */
function markerLine(kind) {
  return `# statumo-launcher: ${kind} ${launcherFormat}`
}

/**
 * Whether a file's text is a launcher of this kind that Statumo wrote.
 * @param {string} text - The file's text.
 * @param {LauncherKind} kind - The launcher.
 * @returns {boolean} True when its second line is the marker for this kind, in any format.
 */
function isOwnLauncher(text, kind) {
  return new RegExp(`^# statumo-launcher: ${kind} \\d+$`).test(text.split('\n')[1] ?? '')
}

/**
 * Write the Codex launcher's script. It runs the newest Codex CLI in the extensions folder that VS
 * Code isn't about to delete, through Statumo's waiting wrapper, or directly when Node or the wrapper
 * is missing. It needs only `sh`, `ls`, `grep` and `sort`.
 * @param {object} options - What the launcher names.
 * @param {string} options.nodePath - The Node that runs the wrapper.
 * @param {string} options.wrapperPath - The waiting wrapper in Statumo's folder.
 * @param {string} options.extensionsFolder - The extensions folder the Codex extension is installed in.
 * @param {string} options.codexFolderName - The Codex extension's folder name, such as `openai.chatgpt-26.1123.101703-darwin-arm64`.
 * @param {string} options.codexProgram - The CLI's path inside the Codex extension's folder, such as `bin/macos-aarch64/codex`.
 * @returns {string} The script.
 */
function codexLauncherScript({ nodePath, wrapperPath, extensionsFolder, codexFolderName, codexProgram }) {
  return `#!/bin/sh
${markerLine('codex')}
# Statumo wrote this launcher for the Codex extension's chatgpt.cliExecutable setting, and rewrites it
# when Statumo or the Codex extension updates, so changes to it don't last. Run "Statumo: Set Up the
# Codex Wrapper and Gemini Status-Line Helper" to write it again.
set -f
node=${shellQuote(nodePath)}
wrapper=${shellQuote(wrapperPath)}
extensions=${shellQuote(extensionsFolder)}
named=${shellQuote(codexFolderName)}
program=${shellQuote(codexProgram)}
prefix=${shellQuote(`${codexExtensionId}-`)}

# The newest Codex extension folder that holds the CLI, leaving out the folders VS Code lists in
# .obsolete, a JSON object keyed by folder name, since it deletes those.
newest=$(
  IFS='
'
  for name in $(ls "$extensions" 2>/dev/null); do
    case $name in ("$prefix"*) ;; (*) continue ;; esac
    [ -x "$extensions/$name/$program" ] || continue
    if [ -f "$extensions/.obsolete" ] && grep -F -q -e "\\"$name\\"" "$extensions/.obsolete"; then continue; fi
    printf '%s\\n' "$name"
  done | sort -V | {
    last=
    while IFS= read -r name; do last=$name; done
    printf '%s' "$last"
  }
)

codex="$extensions/$named/$program"
if [ -n "$newest" ]; then codex="$extensions/$newest/$program"; fi

if [ ! -x "$codex" ]; then
  echo "Statumo's Codex launcher found no Codex CLI in $extensions." >&2
  exit 127
fi

if [ -x "$node" ] && [ -f "$wrapper" ]; then exec "$node" "$wrapper" "$codex" "$@"; fi
exec "$codex" "$@"
`
}

/**
 * Write the Gemini launcher's script. It runs Statumo's status-line helper, or does what the helper
 * would have printed when Node or the helper is missing: with `--passthrough` it copies its input
 * to its output, and without it, it prints nothing. Either way it exits quietly.
 * @param {object} options - What the launcher names.
 * @param {string} options.nodePath - The Node that runs the helper.
 * @param {string} options.helperPath - The status-line helper in Statumo's folder.
 * @returns {string} The script.
 */
function geminiLauncherScript({ nodePath, helperPath }) {
  return `#!/bin/sh
${markerLine('gemini')}
# Statumo wrote this launcher for Antigravity's statusLine command, and rewrites it when Statumo
# updates, so changes to it don't last. Run "Statumo: Set Up the Codex Wrapper and Gemini Status-Line
# Helper" to write it again.
node=${shellQuote(nodePath)}
helper=${shellQuote(helperPath)}

if [ -x "$node" ] && [ -f "$helper" ]; then exec "$node" "$helper" "$@"; fi

for argument in "$@"; do
  if [ "$argument" = --passthrough ]; then exec cat; fi
done

exec cat >/dev/null
`
}

/**
 * Find where each launcher goes.
 * @param {string} storageFolder - Statumo's global storage folder.
 * @param {LauncherKind} kind - The launcher.
 * @returns {string} The launcher's path.
 */
function launcherPath(storageFolder, kind) {
  return path.join(storageFolder, launcherFolderName, launcherFileNames[kind])
}

/**
 * Build a launcher's script from what's installed now.
 * @param {LauncherKind} kind - The launcher.
 * @param {object} options - What's installed.
 * @param {string} options.nodePath - The Node the setup command was given.
 * @param {string} options.statumoFolder - Statumo's own folder.
 * @param {string | undefined} options.codexFolder - The Codex extension's folder, when it's installed.
 * @returns {string | null} The script, or null when the Codex extension, or the CLI in it, is missing.
 */
function buildLauncher(kind, { nodePath, statumoFolder, codexFolder }) {
  if (kind === 'gemini') return geminiLauncherScript({ nodePath, helperPath: path.join(statumoFolder, 'src', 'providers', 'gemini', 'statusline.js') })

  /** The Codex CLI the extension ships for this platform, or `codex` when it ships none. */
  const program = findCodexProgram(codexFolder)

  if (!codexFolder || !path.isAbsolute(program)) return null

  return codexLauncherScript({
    nodePath,
    wrapperPath: path.join(statumoFolder, 'src', 'providers', 'codex', 'waiting-wrapper.js'),
    extensionsFolder: path.dirname(codexFolder),
    codexFolderName: path.basename(codexFolder),
    codexProgram: path.relative(codexFolder, program),
  })
}

/**
 * Write a launcher under a temporary name and rename it into place, so it's never run half-written.
 * @param {string} filePath - The launcher's path.
 * @param {string} script - Its script.
 * @returns {Promise<void>} Resolves once it's in place.
 * @throws {Error} When it can't be written.
 */
async function writeLauncher(filePath, script) {
  /** The temporary file beside it. */
  const temporary = `${filePath}.${randomUUID()}.tmp`

  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })

  try {
    await fs.writeFile(temporary, script, { mode: 0o700 })
    await fs.chmod(temporary, 0o700)
    await fs.rename(temporary, filePath)
  } catch (error) {
    await fs.rm(temporary, { force: true })
    throw error
  }
}

/**
 * Read a file's text.
 * @param {string} filePath - The file.
 * @returns {Promise<string | null>} Its text, or null when it can't be read.
 */
async function readText(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * Rewrite each launcher the setup command wrote when what it names has changed, as after Statumo or
 * the Codex extension updates. A file at a launcher's path without its marker is left alone, and so
 * is everything when Statumo runs from a development folder.
 * @param {vscode.ExtensionContext} context - Statumo's context.
 * @param {vscode.LogOutputChannel} log - Statumo's log.
 * @returns {Promise<void>} Resolves once each launcher is current, or its failure logged.
 */
async function repairLaunchers(context, log) {
  if (context.extensionMode === vscode.ExtensionMode.Development) return

  /** The Node the setup command was given, or nothing when it never ran. */
  const nodePath = context.globalState.get(nodePathKey)

  if (typeof nodePath !== 'string' || !nodePath) return

  /** What's installed now. */
  const installed = { nodePath, statumoFolder: context.extensionPath, codexFolder: vscode.extensions.getExtension(codexExtensionId)?.extensionPath }

  for (const kind of launcherKinds) {
    /** The launcher's path, its text, and what it should hold now. */
    const filePath = launcherPath(context.globalStorageUri.fsPath, kind)
    const text = await readText(filePath)
    const script = text !== null && isOwnLauncher(text, kind) ? buildLauncher(kind, installed) : null

    if (script === null || script === text) continue

    try {
      await writeLauncher(filePath, script)
      log.info(`Rewrote the ${kind === 'codex' ? 'Codex' : 'Gemini'} launcher for the installed extensions.`)
      log.debug?.(`Rewrote the launcher at ${filePath}.`)
    } catch (error) {
      log.warn(`Couldn't rewrite the ${kind === 'codex' ? 'Codex' : 'Gemini'} launcher.`)
      log.debug?.(`Couldn't rewrite the launcher at ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * Find `node` on the PATH, to suggest it.
 * @returns {Promise<string>} Its path, or nothing when it isn't there.
 */
async function findNodeOnPath() {
  for (const folder of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue

    /** Where `node` would be in this folder. */
    const candidate = path.join(folder, 'node')

    try {
      await fs.access(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Not in this folder.
    }
  }

  return ''
}

/**
 * Read a Node's version and say what's wrong with it, if anything.
 * @param {string} nodePath - The Node.
 * @returns {Promise<string | null>} Why it can't be used, or null when it can.
 */
async function checkNode(nodePath) {
  /** What `node --version` printed. */
  let version

  try {
    version = (await runProgram(nodePath, ['--version'], { timeoutMs: nodeVersionTimeoutMs })).stdout.trim()
  } catch {
    return `Statumo couldn't run ${nodePath}. Choose the path to Node ${minimumNodeVersion} or later.`
  }

  if (!/^v\d+\.\d+/.test(version) || compareVersions(version.slice(1), minimumNodeVersion) < 0) return `The Codex wrapper and the Gemini status-line helper need Node ${minimumNodeVersion} or later, and ${nodePath} is ${version || 'an unknown version'}.`

  return null
}

/**
 * Offer to keep `chatgpt.cliExecutable` out of Settings Sync, which would otherwise carry it to
 * machines where the launcher doesn't exist and Codex couldn't start its CLI.
 * @returns {Promise<void>} Resolves once the offer is answered, or at once when the setting is already kept out.
 */
async function offerSyncException() {
  /** The Settings Sync section, and the settings it already leaves out. */
  const section = vscode.workspace.getConfiguration('settingsSync')
  const ignored = section.get('ignoredSettings', [])
  const current = Array.isArray(ignored) ? ignored : []

  if (current.includes(codexSetting)) return

  /** The button the user chose. */
  const choice = await vscode.window.showInformationMessage(`Settings Sync carries ${codexSetting} to your other machines, where this launcher doesn't exist and Codex couldn't start. Keep ${codexSetting} out of Settings Sync?`, 'Keep Out of Sync', 'Not Now')

  if (choice === 'Keep Out of Sync') await section.update('ignoredSettings', [...current, codexSetting], vscode.ConfigurationTarget.Global)
}

/**
 * Set up the opt-in launchers: ask for the Node that runs the Codex wrapper and the Gemini
 * status-line helper, write both launchers in Statumo's global storage, and show their paths. The
 * Codex launcher needs the Codex extension. They're shell scripts, so this doesn't run on Windows.
 * @param {vscode.ExtensionContext} context - Statumo's context.
 * @param {vscode.LogOutputChannel} log - Statumo's log.
 * @returns {Promise<void>} Resolves once the launchers are written, or the reason they weren't is shown.
 */
async function setUpLaunchers(context, log) {
  if (process.platform === 'win32') {
    void vscode.window.showErrorMessage('The Codex wrapper and the Gemini status-line helper run on macOS and Linux only.')
    return
  }

  /** The Node path from an earlier setup, or one on the PATH. */
  const suggested = context.globalState.get(nodePathKey) || await findNodeOnPath()

  /** The Node path the user chose. */
  const nodePath = await vscode.window.showInputBox({
    title: 'Set Up the Codex Wrapper and Gemini Status-Line Helper',
    prompt: `The absolute path to Node ${minimumNodeVersion} or later, which runs the Codex wrapper and the Gemini status-line helper`,
    value: suggested,
    ignoreFocusOut: true,

    /**
     * Ask for an absolute path.
     * @param {string} value - What the user typed.
     * @returns {string | null} Why it can't be used, or null when it's absolute.
     */
    validateInput: value => (path.isAbsolute(value.trim()) ? null : 'Enter an absolute path, such as /opt/homebrew/bin/node.'),
  })

  if (nodePath === undefined) return

  /** The chosen path, and why it can't be used, if it can't. */
  const chosen = nodePath.trim()
  const problem = path.isAbsolute(chosen) ? await checkNode(chosen) : 'Enter an absolute path to Node.'

  if (problem) {
    void vscode.window.showErrorMessage(problem)
    return
  }

  await context.globalState.update(nodePathKey, chosen)

  /** What's installed now, and the launchers' paths. */
  const installed = { nodePath: chosen, statumoFolder: context.extensionPath, codexFolder: vscode.extensions.getExtension(codexExtensionId)?.extensionPath }
  const paths = { codex: launcherPath(context.globalStorageUri.fsPath, 'codex'), gemini: launcherPath(context.globalStorageUri.fsPath, 'gemini') }
  const codexScript = buildLauncher('codex', installed)

  try {
    if (codexScript) await writeLauncher(paths.codex, codexScript)

    await writeLauncher(paths.gemini, buildLauncher('gemini', installed))
  } catch (error) {
    log.error('Couldn\'t write the launchers.')
    log.debug?.(`Couldn't write the launchers: ${error instanceof Error ? error.message : String(error)}`)
    void vscode.window.showErrorMessage(`Statumo couldn't write the launchers: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  /** The Gemini `statusLine` command. */
  const geminiCommand = shellQuote(paths.gemini)

  if (codexScript) log.info(`Wrote the Codex launcher. Set ${codexSetting} to the path Statumo shows.`)
  else log.info('Didn\'t write the Codex launcher, since the Codex extension, or the Codex CLI in it, isn\'t installed.')

  log.info('Wrote the Gemini launcher. Set Antigravity\'s statusLine command to the command Statumo shows.')
  log.debug?.(`Wrote the launchers: ${codexScript ? `${codexSetting} ${paths.codex}, ` : ''}statusLine ${geminiCommand}`)

  if (codexScript) await offerSyncException()

  /** The message, and its buttons. */
  const message = codexScript
    ? `Statumo wrote the launchers. Set ${codexSetting} to ${paths.codex}, and Antigravity's statusLine command to ${geminiCommand}.`
    : `Statumo wrote the Gemini launcher. Set Antigravity's statusLine command to ${geminiCommand}. The Codex launcher needs the Codex extension.`
  const buttons = codexScript ? ['Copy Codex Path', 'Copy Gemini Command'] : ['Copy Gemini Command']

  /** The button the user chose. */
  const choice = await vscode.window.showInformationMessage(message, ...buttons)

  if (choice === 'Copy Codex Path') await vscode.env.clipboard.writeText(paths.codex)
  else if (choice === 'Copy Gemini Command') await vscode.env.clipboard.writeText(geminiCommand)
}

export { codexLauncherScript, geminiLauncherScript, isOwnLauncher, launcherFileNames, launcherPath, nodePathKey, repairLaunchers, setUpLaunchers }
