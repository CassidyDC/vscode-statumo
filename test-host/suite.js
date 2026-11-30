/**
 * Extension host smoke test.
 * @file Activate Statumo inside VS Code, run its refresh command, cancel a Codex usage reset, checking nothing was consumed, hide and show usage, and check the Usage mod with the test profile.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import * as vscode from 'vscode'

/**
 * Read the requests the fake Codex app server logged.
 * @returns {Promise<Array<{ method: string, params: any, home: string }>>} The requests.
 */
async function readCodexRequests() {
  /** The log's text, or nothing before the first request. */
  const text = await fs.readFile(process.env.STATUMO_SMOKE_CODEX_LOG, 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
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

  /** Statumo's test API, the message dialog, replaced while usage is hidden so it answers nothing, and an hour from now. */
  const api = extension.exports
  const showInformationMessage = vscode.window.showInformationMessage
  const inAnHour = Date.now() + 3_600_000

  assert.equal(typeof api?.collapsedState, 'function', 'Statumo gives its test API in the test host')

  /**
   * Answer the dialog as if it were dismissed.
   * @returns {Promise<undefined>} No choice.
   */
  vscode.window.showInformationMessage = async () => undefined

  try {
    await vscode.commands.executeCommand('statumo.collapseItem', 'codex', inAnHour, 'sevenDay')
    assert.deepEqual(await api.collapsedState('codex', null, new Date()), { until: new Date(inAnHour), window: 'sevenDay' })
    console.log('✔ hides Codex usage until its weekly reset')

    await vscode.commands.executeCommand('statumo.expandItem', 'codex')
    assert.equal(await api.collapsedState('codex', null, new Date()), null)
    console.log('✔ shows hidden Codex usage again')

    // The fake Codex reports its 5-hour limit at 40%, so the next refresh shows the item again.
    await vscode.commands.executeCommand('statumo.collapseItem', 'codex', inAnHour, 'fiveHour')
    await vscode.commands.executeCommand('statumo.refresh')
    assert.equal(await api.collapsedState('codex', null, new Date()), null)
    console.log('✔ shows usage again once a refresh finds the limit no longer full')

    await vscode.commands.executeCommand('statumo.collapseItem', 'claude', inAnHour, 'sevenDay')
    await vscode.commands.executeCommand('statumo.collapseItem', 'codex', inAnHour, 'sevenDay')
    assert.ok(await api.collapsedState('claude', null, new Date()) && await api.collapsedState('codex', null, new Date()), 'both tools are hidden')
    await vscode.commands.executeCommand('statumo.showCollapsedItems')
    assert.equal(await api.collapsedState('claude', null, new Date()), null)
    assert.equal(await api.collapsedState('codex', null, new Date()), null)
    console.log('✔ shows all hidden usage again')
  } finally {
    vscode.window.showInformationMessage = showInformationMessage
  }

  await vscode.commands.executeCommand('statumo.installClaudeMod')

  /** What the fake Claude Code was asked to run. */
  const claudeRuns = (await fs.readFile(process.env.STATUMO_SMOKE_CLAUDE_LOG, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))

  assert.ok(claudeRuns.some(run => run.args.join(' ') === 'plugin list --json'), 'checking the Usage mod ran the fake Claude Code')
  assert.ok(claudeRuns.every(run => run.configDir === process.env.CLAUDE_CONFIG_DIR), 'every Claude Code run used the test profile')
  console.log('✔ checks the Usage mod with the bundled Claude Code and the test profile')
}

export { run }
