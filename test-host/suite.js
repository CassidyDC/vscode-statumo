/**
 * Extension host smoke test.
 * @file Exercise Statumo's usage commands and the Claude Usage mod inside VS Code with test profiles.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import * as vscode from 'vscode'

/**
 * Read the JSON lines a fake program logged.
 * @param {string} logPath - The log file.
 * @returns {Promise<any[]>} Each logged line, parsed, or none before the first.
 */
async function readLog(logPath) {
  /** The log's text, or nothing before the first line. */
  const text = await fs.readFile(logPath, 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

/**
 * Read the requests the fake Codex app server logged.
 * @returns {Promise<Array<{ method: string, params: any, home: string, cwd: string }>>} The requests.
 */
function readCodexRequests() {
  return readLog(process.env.STATUMO_SMOKE_CODEX_LOG)
}

/**
 * Run each check in order, stopping at the first failure.
 * @returns {Promise<void>} Resolves once every check passes.
 * @throws {Error} When a check fails.
 */
async function run() {
  /** Statumo, as VS Code loaded it. */
  const extension = vscode.extensions.getExtension('jacobcassidy.statumo')

  assert.ok(extension, 'Statumo is installed in the test host')
  await extension.activate()
  assert.equal(extension.isActive, true)
  console.log('✔ activates')

  /** The commands VS Code knows. */
  const commands = await vscode.commands.getCommands(true)

  for (const id of extension.packageJSON.contributes.commands.map(command => command.command)) assert.ok(commands.includes(id), id)

  await vscode.commands.executeCommand('statumo.refresh')
  console.log('✔ registers its commands and refreshes')

  await vscode.commands.executeCommand('statumo.fetchGeminiUsage')

  /** The runs of the fake Antigravity CLI. */
  const geminiRuns = await readLog(process.env.STATUMO_SMOKE_GEMINI_LOG)

  assert.deepEqual(geminiRuns.map(run => run.args), [['usage', '--output-format', 'json']])
  console.log('✔ fetches Gemini usage without a model prompt')

  /** The warning dialog, replaced while the reset runs so it answers Cancel, and the dialogs it was asked to show. */
  const showWarningMessage = vscode.window.showWarningMessage
  const asked = []

  /**
   * Record the dialog, and answer as if Cancel were chosen.
   * @param {...any} args - The dialog's message and options.
   * @returns {Promise<undefined>} No choice.
   */
  vscode.window.showWarningMessage = async (...args) => {
    asked.push(args[0])
    return undefined
  }

  try {
    await vscode.commands.executeCommand('statumo.useCodexReset')
  } finally {
    vscode.window.showWarningMessage = showWarningMessage
  }

  /** What the fake Codex app server was asked. */
  const requests = await readCodexRequests()

  assert.deepEqual(asked, ['Use a Codex usage reset?'])
  assert.ok(requests.some(request => request.method === 'account/rateLimits/read'), 'the reset read the live status first')
  assert.equal(requests.filter(request => request.method === 'account/rateLimitResetCredit/consume').length, 0)
  assert.ok(requests.every(request => request.home === process.env.CODEX_HOME), 'every request used the test Codex home')
  console.log('✔ cancels a Codex usage reset without consuming it')

  await vscode.commands.executeCommand('statumo.installClaudeMod')

  /** What the fake Claude Code was asked to run. */
  const claudeRuns = await readLog(process.env.STATUMO_SMOKE_CLAUDE_LOG)

  assert.ok(claudeRuns.some(run => run.args.join(' ') === 'plugin list --json'), 'checking the Usage mod ran the fake Claude Code')
  assert.ok(claudeRuns.every(run => run.configDir === process.env.CLAUDE_CONFIG_DIR), 'every Claude Code run used the test profile')
  console.log('✔ checks the Usage mod with the bundled Claude Code and the test profile')

  /** Every run of a fake program. */
  const runs = [...geminiRuns, ...requests, ...claudeRuns]

  assert.ok(runs.every(run => run.cwd === process.env.STATUMO_SMOKE_PROGRAM_FOLDER), 'every program ran in the private folder')
  assert.equal((await fs.stat(process.env.STATUMO_SMOKE_PROGRAM_FOLDER)).mode & 0o777, 0o700)
  console.log('✔ runs every program in the private folder')
}

export { run }
