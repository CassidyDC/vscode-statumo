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
import { activate, controllerFactories, deactivate } from '../src/extension.js'
import { emptyLimits } from '../src/usage/model.js'
import { callsTo, fakeContext, outputChannels, registeredCommands, reset, setConfiguration, statusBarItems } from './support/fake-vscode.js'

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
 * The contexts activated in the current test, whose subscriptions are disposed after it.
 * @type {Array<ReturnType<typeof fakeContext>>}
 */
const contexts = []

/**
 * What each stand-in controller was asked to do, by controller name.
 * @type {Map<string, string[]>}
 */
const controllerCalls = new Map()

/**
 * The Gemini usage the stand-in Gemini controller gives, which the Gemini item draws.
 * @type {import('../src/usage/model.js').ToolUsage}
 */
const geminiReading = { session: null, limits: { ...emptyLimits(), fiveHour: { percentUsed: 40, resetsAt: null } }, limitsUpdatedAt: new Date(), plan: null, access: null }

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
  Object.assign(controllerFactories, standInFactories)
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
})

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Activate Statumo with a fresh context that never offers the Usage mod, so no Claude Code runs.
 * @returns {Promise<ReturnType<typeof fakeContext>>} The context, once the first refresh has drawn.
 */
async function activateStatumo() {
  /** The context. */
  const context = fakeContext({ extensionPath: root, globalStoragePath: path.join(root, 'storage') })

  await context.globalState.update('statumo.claudeMod.dontAsk', true)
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
