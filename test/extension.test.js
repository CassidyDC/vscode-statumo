/**
 * Extension activation tests.
 * @file Check that `activate` starts every item and command when one provider's controller throws at setup, with a fake VS Code API and stand-in controllers that run no program.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, beforeEach, test } from 'node:test'
import { commandIds } from '../src/commands.js'
import { activate, controllerFactories, deactivate, startupTasks } from '../src/extension.js'
import { isOwnLauncher, launcherPath, nodePathKey } from '../src/host/launchers.js'
import { emptyLimits } from '../src/usage/model.js'
import { codexPlatform, writeFakeExtension } from './support/fake-programs.js'
import { ConfigurationTarget, ExtensionMode, answerWith, callsTo, fakeContext, fire, outputChannels, registeredCommands, reset, setConfiguration, setExtension, statusBarItems } from './support/fake-vscode.js'

/**
 * A temporary folder for the Claude and Codex profiles and Statumo's storage.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-activate-'))

/**
 * The real controller factories, put back after each test.
 * @type {typeof controllerFactories}
 */
const realFactories = { ...controllerFactories }

/**
 * The real startup tasks, put back after each test.
 * @type {typeof startupTasks}
 */
const realStartupTasks = { ...startupTasks }

/**
 * The contexts activated in the current test, whose subscriptions are disposed after it.
 * @type {Array<ReturnType<typeof fakeContext>>}
 */
const contexts = []

/**
 * What each Usage mod check was asked for, by trigger, in order.
 * @type {string[]}
 */
const modChecks = []

/**
 * What each stand-in controller was asked to do, by controller name.
 * @type {Map<string, string[]>}
 */
const controllerCalls = new Map()

/**
 * The Gemini usage the stand-in Gemini controller gives, which the Gemini item draws.
 * @type {import('../src/usage/model.js').ToolUsage}
 */
const geminiReading = { session: null, limits: { ...emptyLimits(), fiveHour: { percentUsed: 40, resetsAt: null, observedAt: new Date() } }, plan: null, access: null }

/**
 * Record a call to a stand-in controller.
 * @param {string} name - The controller's name.
 * @param {string} method - The method called.
 * @returns {void}
 */
function recordCall(name, method) {
  controllerCalls.set(name, [...(controllerCalls.get(name) ?? []), method])
}

/**
 * Stand-in controllers that run no program and read nothing, recording each call.
 * @type {Record<keyof typeof controllerFactories, () => object>}
 */
const standInFactories = {
  /**
   * Create a stand-in Claude usage fetcher.
   * @returns {object} The controller.
   */
  createClaudeUsage: () => ({
    /**
     * Give no reset summary.
     * @returns {null} Nothing.
     */
    readResets: () => null,

    /**
     * Give no reset summary.
     * @returns {null} Nothing.
     */
    summarizeResets: () => null,

    /**
     * Record the fetch.
     * @returns {Promise<void>} Resolves at once.
     */
    fetchNow: async () => recordCall('claudeUsage', 'fetchNow'),
  }),

  /**
   * Create a stand-in Codex live usage reader.
   * @returns {object} The controller.
   */
  createCodexResets: () => ({
    /**
     * Give no live status.
     * @returns {Promise<null>} Nothing.
     */
    latest: async () => null,

    /**
     * Record the read.
     * @returns {Promise<void>} Resolves at once.
     */
    readIfOld: async () => recordCall('codexResets', 'readIfOld'),

    /**
     * Record the fetch.
     * @returns {Promise<void>} Resolves at once.
     */
    fetchNow: async () => recordCall('codexResets', 'fetchNow'),

    /**
     * Record the reset.
     * @returns {Promise<void>} Resolves at once.
     */
    useReset: async () => recordCall('codexResets', 'useReset'),

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  }),

  /**
   * Create a stand-in Codex waiting status reader.
   * @returns {object} The controller.
   */
  createCodexWaiting: () => ({
    /**
     * Record the profile watched.
     * @returns {void}
     */
    setHome: () => recordCall('codexWaiting', 'setHome'),

    /**
     * Give no wrapper status.
     * @returns {null} Nothing.
     */
    latest: () => null,

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  }),

  /**
   * Create a stand-in Gemini usage reader, which gives one reading.
   * @returns {object} The controller.
   */
  createGeminiUsage: () => ({
    /**
     * Record the configuration.
     * @returns {void}
     */
    configure: () => recordCall('geminiUsage', 'configure'),

    /**
     * Give the Gemini reading.
     * @returns {import('../src/usage/model.js').ToolUsage} The reading.
     */
    latest: () => geminiReading,

    /**
     * Read nothing.
     * @returns {Promise<null>} Nothing.
     */
    reread: async () => null,

    /**
     * Record the fetch.
     * @returns {Promise<{ outcome: 'answered', hasQuota: true }>} An answer with a quota.
     */
    fetchNow: async () => {
      recordCall('geminiUsage', 'fetchNow')
      return { outcome: 'answered', hasQuota: true }
    },

    /**
     * Fetch nothing.
     * @returns {Promise<void>} Resolves at once.
     */
    refreshIfDue: async () => {},

    /**
     * Do nothing.
     * @returns {void}
     */
    dispose: () => {},
  }),
}

beforeEach(() => {
  reset()
  controllerCalls.clear()
  modChecks.length = 0
  Object.assign(controllerFactories, standInFactories)

  /**
   * Record the Usage mod check's trigger, and run no Claude Code.
   * @param {unknown} modCheck - The window's mod check.
   * @param {string} trigger - What asks for the check.
   * @returns {Promise<void>} Resolves at once.
   */
  startupTasks.checkClaudeMod = async (modCheck, trigger) => {
    modChecks.push(trigger)
  }

  /**
   * Delete nothing from the helper's default folder, which is in the user's home folder.
   * @returns {Promise<number>} No files deleted.
   */
  startupTasks.pruneGeminiReadings = async () => 0

  setConfiguration({
    'statumo.claude.configDirectory': path.join(root, 'claude'),
    'statumo.codex.homeDirectory': path.join(root, 'codex'),
    'statumo.gemini.cliPath': path.join(root, 'missing-agy'),
  })
})

afterEach(async () => {
  for (const context of contexts.splice(0)) {
    for (const subscription of context.subscriptions) subscription.dispose()
  }

  await deactivate()
  Object.assign(controllerFactories, realFactories)
  Object.assign(startupTasks, realStartupTasks)
})

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Activate Statumo with a fresh context. The Usage mod check is replaced, so no Claude Code runs.
 * @param {object} [options] - Where Statumo runs from, and how it was started.
 * @param {string} [options.extensionPath] - Statumo's folder.
 * @param {string} [options.globalStoragePath] - Its global storage folder.
 * @param {number} [options.extensionMode] - How it was started, an `ExtensionMode`.
 * @param {Record<string, unknown>} [options.state] - What its global state holds from before.
 * @returns {Promise<ReturnType<typeof fakeContext>>} The context, once the first refresh has drawn.
 */
async function activateStatumo({ extensionPath = root, globalStoragePath = path.join(root, 'storage'), extensionMode, state = {} } = {}) {
  /** The context. */
  const context = fakeContext({ extensionPath, globalStoragePath, extensionMode })

  for (const [key, value] of Object.entries(state)) await context.globalState.update(key, value)

  contexts.push(context)
  activate(context)
  await registeredCommands.get(commandIds.refresh)()

  return context
}

for (const failing of Object.keys(standInFactories)) {
  test(`starts the other items and every command when ${failing} throws at setup`, async () => {
    /**
     * Throw at setup.
     * @returns {never} Nothing, since it throws.
     */
    controllerFactories[failing] = () => {
      throw new Error('setup broke')
    }

    await activateStatumo()

    /** The Statumo log, and the Gemini item, the third created. */
    const [log] = outputChannels
    const geminiItem = statusBarItems[2]

    assert.deepEqual([...registeredCommands.keys()].sort(), Object.values(commandIds).sort())
    assert.equal(statusBarItems.length, 3)
    assert.equal(log.lines.filter(([level]) => level === 'error').length, 1)
    assert.match(log.lines.find(([level]) => level === 'error')[1], /^Couldn't set up .+, so it reports nothing until Statumo restarts: setup broke$/)

    if (failing !== 'createCodexWaiting') assert.ok(controllerCalls.get('codexWaiting')?.includes('setHome'))

    if (failing !== 'createGeminiUsage') assert.ok(controllerCalls.get('geminiUsage')?.includes('configure'))

    assert.equal(geminiItem.isShown, failing !== 'createGeminiUsage')

    for (const id of [commandIds.fetchClaudeUsage, commandIds.fetchCodexUsage, commandIds.fetchGeminiUsage, commandIds.useCodexReset, commandIds.openSettings]) {
      await registeredCommands.get(id)()
    }

    if (failing !== 'createClaudeUsage') assert.deepEqual(controllerCalls.get('claudeUsage'), ['fetchNow'])

    if (failing !== 'createCodexResets') assert.ok(controllerCalls.get('codexResets').includes('useReset'))

    if (failing !== 'createGeminiUsage') assert.ok(controllerCalls.get('geminiUsage').includes('fetchNow'))

    assert.deepEqual(callsTo('executeCommand').at(-1), ['workbench.action.openSettings2', { query: '@ext:jacobcassidy.statumo' }])
  })
}

test('starts with a number in the Codex home folder setting and text in the warning threshold, and logs each once', async t => {
  /** The inherited `CODEX_HOME`, which the Codex home falls back to, pointed at the test's folder. */
  const inheritedCodexHome = process.env.CODEX_HOME

  t.after(() => {
    if (inheritedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = inheritedCodexHome
  })

  process.env.CODEX_HOME = path.join(root, 'codex')
  setConfiguration({ 'statumo.codex.homeDirectory': 5, 'statumo.warningThreshold': 'high' })

  await activateStatumo()
  await registeredCommands.get(commandIds.refresh)()

  /** The Statumo log's warnings. */
  const warnings = outputChannels[0].lines.filter(([level]) => level === 'warn').map(([, message]) => message)

  assert.deepEqual([...registeredCommands.keys()].sort(), Object.values(commandIds).sort())
  assert.equal(statusBarItems[2].isShown, true)
  assert.deepEqual(warnings.filter(message => message.startsWith('Statumo can\'t use')), [
    'Statumo can\'t use the value of statumo.codex.homeDirectory, so it uses the setting\'s default.',
    'Statumo can\'t use the value of statumo.warningThreshold, so it uses the setting\'s default.',
  ])
})

test('says a manual Gemini fetch failed when an earlier quota still shows, and that the quota is unavailable when none does', async () => {
  /** What each manual fetch ends with, in turn. */
  const results = [{ outcome: 'answered', hasQuota: true }, { outcome: 'failed', hasQuota: true }, { outcome: 'failed', hasQuota: false }]

  /**
   * Create a stand-in Gemini controller whose manual fetch gives the next result.
   * @returns {object} The controller.
   */
  controllerFactories.createGeminiUsage = () => ({
    ...standInFactories.createGeminiUsage(),

    /**
     * Give the next result.
     * @returns {Promise<object>} How the fetch ended.
     */
    fetchNow: async () => results.shift(),
  })

  await activateStatumo()

  for (let run = 0; run < 3; run++) await registeredCommands.get(commandIds.fetchGeminiUsage)()

  assert.deepEqual(callsTo('showInformationMessage'), [
    ['Couldn’t refresh the Gemini quota. The quota shown is from an earlier reading.'],
    ['Gemini quota is unavailable. Sign in to Antigravity CLI 1.5.22 or later and check its executable path.'],
  ])
})

/**
 * Install a fake Codex extension of a version, whose CLI is an empty script.
 * @param {string} extensionsFolder - The extensions folder.
 * @param {string} version - The version.
 * @returns {Promise<string>} The extension's folder.
 */
async function installCodex(extensionsFolder, version) {
  /** The extension's folder. */
  const folder = await writeFakeExtension(extensionsFolder, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => fs.writeFile(filePath, '#!/bin/sh\n', { mode: 0o755 }), version)

  setExtension('openai.chatgpt', folder)

  return folder
}

/**
 * Activate Statumo and wait for its launcher check to finish.
 * @param {Parameters<typeof activateStatumo>[0]} options - Where Statumo runs from, and how it was started.
 * @returns {Promise<void>} Resolves once the launchers are checked.
 */
async function activateAndRepair(options) {
  /** The launcher checks started. */
  const repairs = []

  /**
   * Run the real check, keeping its promise.
   * @param {...unknown} args - The check's arguments.
   * @returns {Promise<void>} The check.
   */
  startupTasks.repairLaunchers = (...args) => {
    /** The check. */
    const repair = realStartupTasks.repairLaunchers(...args)

    repairs.push(repair)

    return repair
  }

  await activateStatumo(options)
  await Promise.all(repairs)
}

test('writes both launchers, and rewrites only those it wrote once Statumo or the Codex extension updates, except from a development folder', { skip: process.platform === 'win32' }, async () => {
  /** The extensions folder, the two Statumo versions, the storage folder, and each launcher's path. */
  const extensionsFolder = path.join(root, 'launcher-extensions')
  const [statumoOld, statumoNew, statumoDev] = ['0.1.0', '0.2.0', 'dev'].map(version => path.join(extensionsFolder, `jacobcassidy.statumo-${version}`))
  const globalStoragePath = path.join(root, 'launcher-storage')
  const paths = { codex: launcherPath(globalStoragePath, 'codex'), gemini: launcherPath(globalStoragePath, 'gemini') }

  await installCodex(extensionsFolder, '1.0.0')
  await activateAndRepair({ extensionPath: statumoOld, globalStoragePath })
  answerWith('showInputBox', process.execPath)
  answerWith('showInformationMessage', 'Keep Out of Sync', 'Copy Codex Path')
  await registeredCommands.get(commandIds.setUpLaunchers)()

  /** The launchers the command wrote. */
  const written = { codex: await fs.readFile(paths.codex, 'utf8'), gemini: await fs.readFile(paths.gemini, 'utf8') }

  assert.ok(isOwnLauncher(written.codex, 'codex') && isOwnLauncher(written.gemini, 'gemini'))
  assert.match(written.codex, /openai\.chatgpt-1\.0\.0/)
  assert.ok(written.codex.includes(path.join(statumoOld, 'src', 'providers', 'codex', 'waiting-wrapper.js')))
  assert.ok(written.gemini.includes(path.join(statumoOld, 'src', 'providers', 'gemini', 'statusline.js')))
  assert.equal((await fs.stat(paths.codex)).mode & 0o777, 0o700)
  assert.deepEqual(callsTo('configuration.update'), [['settingsSync.ignoredSettings', ['chatgpt.cliExecutable'], ConfigurationTarget.Global]])
  assert.deepEqual(callsTo('clipboard.writeText'), [[paths.codex]])

  /** The Node path the command saved, which a later activation reads. */
  const state = { [nodePathKey]: process.execPath }

  /** A file of the user's own at the Gemini launcher's path. */
  const ownFile = '#!/bin/sh\necho mine\n'

  await fs.writeFile(paths.gemini, ownFile)
  await installCodex(extensionsFolder, '1.1.0')
  await activateAndRepair({ extensionPath: statumoDev, globalStoragePath, extensionMode: ExtensionMode.Development, state })

  assert.equal(await fs.readFile(paths.codex, 'utf8'), written.codex, 'a development folder leaves the launchers alone')

  await activateAndRepair({ extensionPath: statumoNew, globalStoragePath, state })

  /** The Codex launcher after the update. */
  const rewritten = await fs.readFile(paths.codex, 'utf8')

  assert.match(rewritten, /openai\.chatgpt-1\.1\.0/)
  assert.ok(rewritten.includes(path.join(statumoNew, 'src', 'providers', 'codex', 'waiting-wrapper.js')))
  assert.equal(await fs.readFile(paths.gemini, 'utf8'), ownFile, 'a file Statumo didn\'t write is left alone')
  assert.deepEqual((await fs.readdir(path.dirname(paths.codex))).sort(), ['statumo-codex', 'statumo-gemini-statusline'])
})

test('the launcher setup refuses a Node older than 22.15 and writes nothing', { skip: process.platform === 'win32' }, async () => {
  /** A fake Node that reports an old version, and the storage folder. */
  const oldNode = path.join(root, 'old-node')
  const globalStoragePath = path.join(root, 'old-node-storage')

  await fs.writeFile(oldNode, '#!/bin/sh\necho v20.11.0\n', { mode: 0o755 })
  await activateStatumo({ globalStoragePath })
  answerWith('showInputBox', oldNode)
  await registeredCommands.get(commandIds.setUpLaunchers)()

  assert.deepEqual(callsTo('showErrorMessage'), [[`The Codex wrapper and the Gemini status-line helper need Node 22.15 or later, and ${oldNode} is v20.11.0.`]])
  assert.equal(await fs.stat(path.join(globalStoragePath, 'launchers')).catch(() => null), null)
})

test('checks the Usage mod at the start, when a window gains focus, and when the Claude item is turned on or its config folder changes, and keeps a machine ID in global storage', async () => {
  /** The storage folder. */
  const globalStoragePath = path.join(root, 'machine-storage')

  await activateStatumo({ globalStoragePath })

  /**
   * Build a settings change event for the keys given.
   * @param {...string} keys - The settings that changed.
   * @returns {{ affectsConfiguration: (section: string) => boolean }} The event.
   */
  const changeOf = (...keys) => ({
    /**
     * Whether the change affects a section.
     * @param {string} section - The section, such as `statumo`.
     * @returns {boolean} True when a changed key is in it.
     */
    affectsConfiguration: section => keys.some(key => key === section || key.startsWith(`${section}.`)),
  })

  fire('window.onDidChangeWindowState', { focused: true })
  fire('window.onDidChangeWindowState', { focused: false })
  fire('workspace.onDidChangeConfiguration', changeOf('statumo.warningThreshold'))
  fire('workspace.onDidChangeConfiguration', changeOf('statumo.claude.enabled'))
  fire('workspace.onDidChangeConfiguration', changeOf('statumo.claude.configDirectory'))

  /** The machine ID file, read as JSON. */
  const machineFile = JSON.parse(await fs.readFile(path.join(globalStoragePath, 'machine.json'), 'utf8'))

  assert.deepEqual(modChecks, ['start', 'focus', 'start', 'start'])
  assert.equal(machineFile.version, 1)
  assert.match(machineFile.id, /^[0-9a-f-]{36}$/)
})
