/**
 * Usage mod offer tests.
 * @file Check how Statumo offers the Usage mod: skipping it while the Claude Code item is off, remembering Don't Ask Again, skipping an offer another window just made, pointing a stale marketplace at the new copy without asking, and refusing a Claude Code too old for the mod, with a fake VS Code API and a fake Claude Code.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { installClaudeMod, offerClaudeMod } from '../../src/mod/prompt.js'
import { setProgramFolder } from '../../src/programs.js'
import { readFakeLog, writeFakeClaude, writeFakeExtension } from '../support/fake-programs.js'
import { answerWith, callsTo, fakeContext, reset, setConfiguration, setExtension } from '../support/fake-vscode.js'

/**
 * A temporary folder for the fake extensions, their logs, and Statumo's copy of the mod.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-mod-prompt-'))

setProgramFolder(path.join(root, 'run'))

/**
 * Statumo's folder, which holds its copy of the mod at version 2.0.0.
 * @type {string}
 */
const statumoFolder = path.join(root, 'statumo')

/**
 * How many fake Claude Code extensions have been written, so each test gets its own.
 * @type {{ count: number }}
 */
const written = { count: 0 }

await fs.mkdir(path.join(statumoFolder, 'claude-mod', '.claude-plugin'), { recursive: true })
await fs.writeFile(path.join(statumoFolder, 'claude-mod', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'usage', version: '2.0.0' }))

beforeEach(() => {
  reset()
  setConfiguration({ 'statumo.claude.configDirectory': path.join(root, 'profile') })
})

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Install a fake Claude Code extension whose command line lists the plugins and marketplaces given, and logs each run.
 * @param {object} lists - What the command line lists.
 * @param {object[]} lists.plugins - What `claude plugin list` prints.
 * @param {object[]} [lists.marketplaces] - What `claude plugin marketplace list` prints.
 * @param {string} [lists.version] - The version `claude --version` prints.
 * @returns {Promise<string>} The log of the command line's runs.
 */
async function installFakeClaude({ plugins, marketplaces = [], version }) {
  written.count += 1

  /** The test's own folder, and the command line's log. */
  const folder = path.join(root, String(written.count))
  const logPath = path.join(folder, 'runs.jsonl')

  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(folder, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath, plugins, marketplaces, version }))

  setExtension('anthropic.claude-code', extensionPath)

  return logPath
}

/**
 * Create a log that records its messages.
 * @returns {{ messages: string[], info: (message: string) => void, warn: (message: string) => void, error: (message: string) => void, show: () => void }} The log.
 */
function recordingLog() {
  /** The messages logged. */
  const messages = []

  return {
    messages,

    /**
     * Record a note.
     * @param {string} message - The note.
     * @returns {void}
     */
    info: message => messages.push(message),

    /**
     * Record a warning.
     * @param {string} message - The warning.
     * @returns {void}
     */
    warn: message => messages.push(message),

    /**
     * Record an error.
     * @param {string} message - The error.
     * @returns {void}
     */
    error: message => messages.push(message),

    /**
     * Do nothing.
     * @returns {void}
     */
    show: () => {},
  }
}

test('remembers Don\'t Ask Again, and offers nothing after it', async () => {
  /** The command line's log, and Statumo's context. */
  const logPath = await installFakeClaude({ plugins: [] })
  const context = fakeContext({ extensionPath: statumoFolder })

  answerWith('showInformationMessage', 'Don\'t Ask Again')
  await offerClaudeMod(context, recordingLog())

  assert.equal(context.globalState.values.get('statumo.claudeMod.dontAsk'), true)
  assert.equal(callsTo('showInformationMessage').length, 1)
  assert.match(String(callsTo('showInformationMessage')[0][0]), /Install it\?/)

  await context.globalState.update('statumo.claudeMod.offeredAt', undefined)
  await offerClaudeMod(context, recordingLog())

  assert.equal(callsTo('showInformationMessage').length, 1)
  assert.equal((await readFakeLog(logPath)).some(run => run.args.includes('install')), false)
})

test('offers nothing and runs no Claude Code when the Claude Code item is off, including through the text "false"', async () => {
  /** The command line's log. */
  const logPath = await installFakeClaude({ plugins: [] })

  for (const enabled of [false, 'false']) {
    setConfiguration({ 'statumo.claude.enabled': enabled })
    await offerClaudeMod(fakeContext({ extensionPath: statumoFolder }), recordingLog())
  }

  assert.deepEqual(callsTo('showInformationMessage'), [])
  assert.deepEqual(await readFakeLog(logPath), [])
})

test('skips the offer when another window made one within the last day', async () => {
  /** The command line's log, and Statumo's context. */
  const logPath = await installFakeClaude({ plugins: [] })
  const context = fakeContext({ extensionPath: statumoFolder })

  await context.globalState.update('statumo.claudeMod.offeredAt', Date.now() - 60_000)
  await offerClaudeMod(context, recordingLog())

  assert.deepEqual(callsTo('showInformationMessage'), [])
  assert.deepEqual(await readFakeLog(logPath), [])
})

test('points a stale marketplace at the new copy of the mod without asking', async () => {
  /** The command line's log, with the current mod installed from an older Statumo's marketplace. */
  const logPath = await installFakeClaude({
    plugins: [{ id: 'usage@statumo', version: '2.0.0', scope: 'user' }],
    marketplaces: [{ name: 'statumo', path: path.join(root, 'statumo-0.0.9', 'claude-mod') }],
  })

  /** Statumo's context, its log, and the folder of its copy of the mod. */
  const context = fakeContext({ extensionPath: statumoFolder })
  const log = recordingLog()
  const modFolder = path.join(statumoFolder, 'claude-mod')

  await offerClaudeMod(context, log)

  assert.deepEqual(callsTo('showInformationMessage'), [])
  assert.ok((await readFakeLog(logPath)).some(run => run.args.join(' ') === `plugin marketplace add ${modFolder} --json`))
  assert.ok(log.messages.includes(`Pointed the Statumo marketplace at ${modFolder}.`))
  assert.equal(context.globalState.values.has('statumo.claudeMod.offeredAt'), false)
})

test('refuses to install or update the mod for a Claude Code too old to run it, from the offer and the command', async () => {
  /** The command line's log, Statumo's context, and the log of Statumo's notes. */
  const logPath = await installFakeClaude({ plugins: [{ id: 'usage@statumo', version: '1.0.0', scope: 'user' }], version: '2.1.325' })
  const context = fakeContext({ extensionPath: statumoFolder })
  const log = recordingLog()

  await offerClaudeMod(context, log)
  await installClaudeMod(context, log)

  /** The warnings shown. */
  const warnings = callsTo('showWarningMessage').map(([message]) => String(message))

  assert.equal(warnings.length, 2)
  assert.ok(warnings.every(message => /needs Claude Code 2\.1\.326 or later, and Statumo found 2\.1\.325/.test(message)))
  assert.deepEqual(callsTo('showInformationMessage'), [])
  assert.equal((await readFakeLog(logPath)).some(run => run.args.includes('update') || run.args.includes('install')), false)
  assert.ok(log.messages.some(message => /older than 2\.1\.326/.test(message)))
})
