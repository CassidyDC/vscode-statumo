/**
 * Usage mod check tests.
 * @file Check how Statumo keeps the Usage mod running: when the check runs, how it points the marketplace at this Statumo's copy and updates the mod without asking, what it saves for each machine and Claude config folder, how it offers the install, and what the install command says, with a fake VS Code API and a fake Claude Code that keeps its plugins in a state file.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { createClaudeVersionStore } from '../../src/host/claude-version.js'
import { machineKey } from '../../src/host/machine.js'
import { dayMs } from '../../src/mod/plan.js'
import { createModCheck, openModState } from '../../src/mod/prompt.js'
import { setProgramFolder } from '../../src/programs.js'
import { readFakeClaudeState, readFakeLog, writeFakeClaude, writeFakeClaudeState, writeFakeExtension } from '../support/fake-programs.js'
import { ExtensionMode, answerWith, callsTo, fakeContext, reset, setConfiguration, setExtension, window } from '../support/fake-vscode.js'

/**
 * A temporary folder for each test's extensions, fake Claude Code, and logs.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-mod-check-'))

setProgramFolder(path.join(root, 'run'))

/**
 * The Claude config folder the tests use.
 * @type {string}
 */
const configDirectory = path.join(root, 'profile')

/**
 * How many test worlds have been set up, so each gets its own folder.
 * @type {{ count: number }}
 */
const worlds = { count: 0 }

beforeEach(() => {
  reset()
  setConfiguration({ 'statumo.claude.configDirectoryOverride': configDirectory })
})

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Write a Statumo folder holding a copy of the mod.
 * @param {string} folder - The folder, such as `…/extensions/jacobcassidy.statumo-0.2.0`.
 * @param {string} modVersion - The mod's version.
 * @returns {Promise<string>} The folder.
 */
async function writeStatumo(folder, modVersion) {
  /** The mod's manifest folder. */
  const manifests = path.join(folder, 'claude-mod', '.claude-plugin')

  await fs.mkdir(manifests, { recursive: true })
  await fs.writeFile(path.join(manifests, 'plugin.json'), JSON.stringify({ name: 'usage', version: modVersion }))
  await fs.writeFile(path.join(manifests, 'marketplace.json'), JSON.stringify({ name: 'statumo', plugins: [{ name: 'usage', source: './' }] }))

  return folder
}

/**
 * Create a log that records its messages, and its debug lines apart from them.
 * @returns {{ messages: string[], debugs: string[], debug: (message: string) => void, info: (message: string) => void, warn: (message: string) => void, error: (message: string) => void, show: () => void }} The log.
 */
function recordingLog() {
  /** The messages logged at the default levels, and at the debug level. */
  const messages = []
  const debugs = []

  return {
    messages,
    debugs,

    /**
     * Record a debug line.
     * @param {string} message - The line.
     * @returns {void}
     */
    debug: message => debugs.push(message),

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

/**
 * Set up one test's world: an extensions folder with this Statumo, 0.2.0 with mod 2.0.0, other
 * folders of the mod, and a fake Claude Code extension whose command line keeps its plugins and
 * marketplaces in a state file.
 * @param {object} options - What the world holds.
 * @param {(folders: { folder: string, extensions: string, own: string }) => Promise<{ plugins?: object[], marketplaces?: object[], version?: string, state?: object }>} [options.claude] - Writes any other folders, and gives what the fake Claude Code starts with.
 * @returns {Promise<ReturnType<typeof makeWorld>>} The world.
 */
async function setUp({ claude = async () => ({}) } = {}) {
  worlds.count += 1

  /** The world's folder, its extensions folder, and this Statumo's folder. */
  const folder = path.join(root, String(worlds.count))
  const extensions = path.join(folder, 'extensions')
  const own = await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.2.0'), '2.0.0')

  /** What the fake Claude Code starts with, its log, and its state file. */
  const start = await claude({ folder, extensions, own })
  const logPath = path.join(folder, 'runs.jsonl')
  const holder = { statePath: '' }

  /** The fake Claude Code extension's folder. */
  const extensionPath = await writeFakeExtension(folder, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => {
    holder.statePath = `${filePath}.state.json`
    return writeFakeClaude(filePath, { logPath, plugins: [], ...start })
  })

  setExtension('anthropic.claude-code', extensionPath)

  return makeWorld({ folder, extensions, own, logPath, statePath: holder.statePath })
}

/**
 * Give a test world its context, clock, log and helpers.
 * @param {object} paths - The world's paths.
 * @param {string} paths.folder - The world's folder.
 * @param {string} paths.extensions - Its extensions folder.
 * @param {string} paths.own - This Statumo's folder.
 * @param {string} paths.logPath - The fake Claude Code's log.
 * @param {string} paths.statePath - The fake Claude Code's state file.
 * @returns {object} The world.
 */
function makeWorld({ folder, extensions, own, logPath, statePath }) {
  /** Statumo's context, the clock, and the log. */
  const context = fakeContext({ extensionPath: own })
  const clock = { now: Date.parse('2026-12-11T09:00:00Z') }
  const log = recordingLog()

  /** How many runs the fake Claude Code had logged when `newRuns` last read them. */
  const seen = { count: 0 }

  return {
    folder,
    extensions,
    own,
    ownMod: path.join(own, 'claude-mod'),
    context,
    clock,
    log,

    /**
     * Create the mod check for a window of this world.
     * @param {object} [options] - What differs.
     * @param {object} [options.context] - Another context.
     * @param {string} [options.machineId] - Another machine.
     * @param {number} [options.deadlineMs] - Another deadline.
     * @returns {ReturnType<typeof createModCheck>} The check.
     */
    window: ({ context: windowContext = context, machineId = 'machine-a', deadlineMs } = {}) => createModCheck({
      context: windowContext,
      log,
      machineId,

      /**
       * Read the test's clock.
       * @returns {number} The time.
       */
      now: () => clock.now,
      ...(deadlineMs && { deadlineMs }),
    }),

    /**
     * Open the state the check keeps for a machine and the Claude config folder.
     * @param {string} [machineId] - The machine.
     * @param {object} [stateContext] - The context whose state to open.
     * @returns {ReturnType<typeof openModState>} The state.
     */
    state: (machineId = 'machine-a', stateContext = context) => openModState(stateContext.globalState, machineKey(machineId, configDirectory)),

    /**
     * Read the commands the fake Claude Code ran since the last call, without `--json`.
     * @returns {Promise<string[]>} The commands.
     */
    newRuns: async () => {
      /** Every run so far. */
      const runs = await readFakeLog(logPath)

      /** The runs since the last call. */
      const fresh = runs.slice(seen.count)

      seen.count = runs.length

      return fresh.map(run => run.args.filter(arg => arg !== '--json').join(' '))
    },

    /**
     * Read what the fake Claude Code keeps.
     * @returns {Promise<import('../support/fake-programs.js').FakeClaudeState>} The state.
     */
    claude: () => readFakeClaudeState(statePath),

    /**
     * Change what the fake Claude Code keeps.
     * @param {Partial<import('../support/fake-programs.js').FakeClaudeState>} changes - The changes.
     * @returns {Promise<void>} Resolves once written.
     */
    changeClaude: async changes => writeFakeClaudeState(statePath, { ...(await readFakeClaudeState(statePath)), ...changes }),
  }
}

/**
 * The Usage mod as Claude Code keeps it installed.
 * @param {string} version - Its version.
 * @param {string} [scope] - Its scope.
 * @returns {{ id: string, version: string, scope: string }} The plugin.
 */
function usageMod(version, scope = 'user') {
  return { id: 'usage@statumo', version, scope }
}

/**
 * The `statumo` marketplace as Claude Code keeps it.
 * @param {string} statumoFolder - The Statumo folder whose copy of the mod it reads from.
 * @returns {{ name: string, source: string, path: string }} The marketplace.
 */
function marketplaceIn(statumoFolder) {
  return { name: 'statumo', source: 'directory', path: path.join(statumoFolder, 'claude-mod') }
}

/**
 * The commands a check runs to look at the mod.
 * @type {readonly string[]}
 */
const lookCommands = Object.freeze(['--version', 'plugin list', 'plugin marketplace list'])

test('with a newer mod in Statumo, points the marketplace at it and updates the mod without asking, also after Don\'t Ask Again', async () => {
  /** A world where the mod 1.0.0 runs from this build's other version. */
  const world = await setUp({
    /**
     * Write the other version, and install the mod from it.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => ({
      plugins: [usageMod('1.0.0')],
      marketplaces: [marketplaceIn(await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.1.0'), '1.0.0'))],
    }),
  })

  await world.state().set('dontAsk', true)
  await world.window().check('start')

  /** What Claude Code keeps afterward. */
  const claude = await world.claude()

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'])
  assert.deepEqual(claude.plugins, [usageMod('2.0.0')])
  assert.equal(claude.marketplaces[0].path, world.ownMod)
  assert.deepEqual(callsTo('showInformationMessage'), [])
  assert.deepEqual({ ...world.state().finished(), at: 0 }, { statumoFolder: world.own, marketplaceFolder: world.ownMod, marketplaceFolderExisted: true, installed: true, loadError: false, at: 0 })
  assert.ok(world.log.messages.includes('Updated the Usage mod to 2.0.0.'))
})

test('points the marketplace away from this build\'s other version at the first check after Statumo\'s folder changed, even with the same mod, and not at later checks', async () => {
  /** This build's other version, which holds the same mod. */
  let sibling = ''

  /** A world where the mod 2.0.0 runs from this build's other version. */
  const world = await setUp({
    /**
     * Write the other version, and install the mod from it.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => {
      sibling = await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.1.0'), '2.0.0')
      return { plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(sibling)] }
    },
  })

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin list'])

  await world.changeClaude({ marketplaces: [marketplaceIn(sibling)] })
  world.clock.now += dayMs + 1
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands, 'another profile\'s version is left alone at a later check')
})

test('points a marketplace outside any extensions folder at Statumo\'s copy, and runs no check from a development folder', async () => {
  /** A world where the mod runs from a repository. */
  const world = await setUp({
    /**
     * Write the repository, and install the mod from it.
     * @param {{ folder: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ folder }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(await writeStatumo(path.join(folder, 'repos', 'statumo'), '2.0.0'))] }),
  })

  await world.window({ context: fakeContext({ extensionPath: world.own, extensionMode: ExtensionMode.Development }) }).check('start')

  assert.deepEqual(await world.newRuns(), [])

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin list'])
})

test('leaves the marketplace alone when it names another build\'s folder that holds the same mod or a newer one', async () => {
  for (const [version, modVersion] of [['0.2.0', '2.0.0'], ['0.3.0', '3.0.0']]) {
    /** Another build's folder. */
    let otherBuild = ''

    /** A world where the mod runs from another build's folder. */
    const world = await setUp({
      /**
       * Write the other build's folder, and install the mod from it.
       * @param {{ folder: string }} folders - The world's folders.
       * @returns {Promise<object>} What the fake Claude Code starts with.
       */
      claude: async ({ folder }) => {
        otherBuild = await writeStatumo(path.join(folder, 'insiders', `jacobcassidy.statumo-${version}-darwin-arm64`), modVersion)
        return { plugins: [usageMod(modVersion)], marketplaces: [marketplaceIn(otherBuild)] }
      },
    })

    await world.window().check('start')

    assert.deepEqual(await world.newRuns(), lookCommands, modVersion)
    assert.equal(world.state().finished().marketplaceFolder, path.join(otherBuild, 'claude-mod'))
  }
})

test('updates a mod whose installed version differs from its folder\'s, with its installed scope', async () => {
  /** A world where the marketplace names Statumo's copy, and the installed version lags it. */
  const world = await setUp({
    /**
     * Install the older mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('1.0.0', 'project')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, 'plugin update usage@statumo --scope project', 'plugin list'])
  assert.deepEqual((await world.claude()).plugins, [usageMod('2.0.0', 'project')])
})

test('points a marketplace whose folder is gone, and so fails to load, at Statumo\'s copy, and saves the load error after the repair as a yes or no', async () => {
  /** A world where the marketplace names a folder that's gone. */
  const world = await setUp({
    /**
     * Install the mod from a folder that isn't there.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(path.join(extensions, 'jacobcassidy.statumo-0.1.0'))] }),
  })

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'], 'a list with a load failure gives no folder version, so the update follows the repoint')
  assert.equal(world.state().finished().loadError, false)
  assert.ok(world.log.messages.includes('Claude Code reports that the Usage mod’s marketplace failed to load.'))
  assert.ok(world.log.debugs.includes('Claude Code reports a problem with the Usage mod: Marketplace statumo failed to load: cache-miss'))
  assert.equal(world.log.messages.some(message => message.includes('cache-miss') || message.includes(world.ownMod)), false, 'Claude Code\'s text and the folder stay at the debug level')
  assert.doesNotMatch(JSON.stringify([...world.context.globalState.values]), /cache-miss/)
})

test('logs an update whose new list still shows the old version as failed, once', async () => {
  /** A world where `plugin update` fails with exit code 0. */
  const world = await setUp({
    /**
     * Install the older mod from Statumo's copy, with updates failing.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('1.0.0')], marketplaces: [marketplaceIn(own)], state: { fails: ['plugin update'] } }),
  })

  /** One window's check. */
  const check = world.window()

  await check.check('start')
  world.clock.now += dayMs + 1
  await check.check('start')

  assert.deepEqual((await world.newRuns()).filter(command => command.startsWith('plugin update')).length, 2)
  assert.deepEqual(world.log.messages.filter(message => message.startsWith('Couldn\'t update the Usage mod')), ['Couldn\'t update the Usage mod: `claude plugin update` failed with refused.'])
  assert.ok(world.log.debugs.includes('`claude plugin update` failed: Plugin not found'))
  assert.equal(world.state().finished().installed, true, 'the check still finished')
})

test('changes nothing for a Claude Code older than the mod\'s minimum, saves no finished check, and waits a day, while the install command refuses too, saving the version it found', async () => {
  /** A world with an old Claude Code and an old mod. */
  const world = await setUp({
    /**
     * Install the older mod from this build's other version.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => ({ plugins: [usageMod('1.0.0')], marketplaces: [marketplaceIn(await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.1.0'), '1.0.0'))], version: '2.1.325' }),
  })

  /** One window's check. */
  const check = world.window()

  await check.check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
  assert.equal(world.state().finished(), null)
  assert.equal(world.state().attempt().reason, 'unsupportedVersion')
  assert.deepEqual(createClaudeVersionStore({ globalState: world.context.globalState, machineId: 'machine-a' }).read(configDirectory), { version: '2.1.325', readAt: new Date(world.clock.now) })
  assert.equal(createClaudeVersionStore({ globalState: world.context.globalState, machineId: 'machine-b' }).read(configDirectory), null)

  world.clock.now += 3_600_000
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [])

  await check.install()

  /** The warnings shown. */
  const warnings = callsTo('showWarningMessage').map(([message]) => String(message))

  assert.equal(warnings.length, 2)
  assert.ok(warnings.every(message => /needs Claude Code 2\.1\.326 or later, and Statumo found 2\.1\.325/.test(message)))
  assert.deepEqual(await world.newRuns(), lookCommands)
  assert.deepEqual((await world.claude()).plugins, [usageMod('1.0.0')])
})

test('with the mod up to date, runs no Claude Code at a second start on the same day, and checks once at a start the next day', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)

  world.clock.now += 3_600_000
  await world.window().check('start')
  await world.window().check('focus')

  assert.deepEqual(await world.newRuns(), [])

  world.clock.now += dayMs
  await world.window().check('start')
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
})

test('runs the check at once when the saved marketplace folder is gone, after Don\'t Ask Again, at a start and on focus at most every 10 minutes', async () => {
  for (const trigger of ['start', 'focus']) {
    /** Another build's folder. */
    let otherBuild = ''

    /** A world where the mod runs from another build's folder. */
    const world = await setUp({
      /**
       * Write the other build's folder, and install the mod from it.
       * @param {{ folder: string }} folders - The world's folders.
       * @returns {Promise<object>} What the fake Claude Code starts with.
       */
      claude: async ({ folder }) => {
        otherBuild = await writeStatumo(path.join(folder, 'insiders', 'jacobcassidy.statumo-0.2.0'), '2.0.0')
        return { plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(otherBuild)] }
      },
    })

    /** The window that runs the first check. */
    const check = world.window()

    await world.state().set('dontAsk', true)
    await check.check('start')
    await world.newRuns()
    await fs.rm(otherBuild, { recursive: true })
    world.clock.now += 60_000

    if (trigger === 'focus') {
      await check.check('focus')

      assert.deepEqual(await world.newRuns(), [], 'a focus within 10 minutes of the last look runs nothing')

      world.clock.now += 600_000
      await check.check('focus')
    } else await world.window().check('start')

    assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'], trigger)
  }
})

test('with Don\'t Ask Again, runs the check otherwise only at a start after Statumo\'s folder changed', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.state().set('dontAsk', true)
  await world.window().check('start')
  await world.newRuns()
  world.clock.now += 2 * dayMs
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [])

  /** Statumo after an update, with the same mod. */
  const updated = await writeStatumo(path.join(world.extensions, 'jacobcassidy.statumo-0.3.0'), '2.0.0')

  await world.window({ context: { ...world.context, extensionPath: updated } }).check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${path.join(updated, 'claude-mod')}`, 'plugin list'])
})

test('with Don\'t Ask Again, checks again the next day for a mod left installed with its folder gone after a failed repoint, or after a check that didn\'t finish', async () => {
  /** A world where the marketplace names a folder that's gone, and pointing it elsewhere fails. */
  const world = await setUp({
    /**
     * Install the mod from a folder that isn't there.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(path.join(extensions, 'jacobcassidy.statumo-0.1.0'))], state: { fails: ['plugin marketplace add'] } }),
  })

  await world.state().set('dontAsk', true)
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`])
  assert.equal(world.state().finished().marketplaceFolderExisted, false)
  assert.equal(world.state().finished().loadError, true)

  world.clock.now += 3_600_000
  await world.window().check('start')
  await world.window().check('focus')

  assert.deepEqual(await world.newRuns(), [], 'a folder already gone at the last finished check waits for the daily check')

  world.clock.now += dayMs
  await world.changeClaude({ fails: [] })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'])

  /** When the last check finished. */
  const finishedAt = world.state().finished().at

  await world.state().set('attempt', { statumoFolder: world.own, reason: 'timeout', at: finishedAt + 60_000 })
  world.clock.now = finishedAt + 60_000 + dayMs + 1
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
})

test('keeps what the check saved for one Claude config folder or machine apart from another', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.window().check('start')
  await world.window({ machineId: 'machine-b' }).check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, ...lookCommands])

  setConfiguration({ 'statumo.claude.configDirectoryOverride': path.join(world.folder, 'other-profile') })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)

  setConfiguration({ 'statumo.claude.configDirectoryOverride': configDirectory })
  await world.window().check('start')
  await world.window({ machineId: 'machine-b' }).check('start')

  assert.deepEqual(await world.newRuns(), [])
})

test('with no folder version in the list, updates after every repoint and confirms the update by the version', async () => {
  /** This build's other version, which holds the same mod. */
  let sibling = ''

  /** A world with a Claude Code that doesn't report the folder's version. */
  const world = await setUp({
    /**
     * Write the other version, and install the mod from it.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => {
      sibling = await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.1.0'), '1.0.0')
      return { plugins: [usageMod('1.0.0')], marketplaces: [marketplaceIn(sibling)], state: { reportsFolder: false } }
    },
  })

  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'])
  assert.deepEqual((await world.claude()).plugins, [usageMod('2.0.0')])
  assert.equal(world.log.messages.some(message => message.startsWith('Couldn\'t update')), false)

  await world.changeClaude({ marketplaces: [marketplaceIn(sibling)] })
  await writeStatumo(sibling, '2.0.0')
  await world.window({ context: { ...world.context, extensionPath: await writeStatumo(path.join(world.extensions, 'jacobcassidy.statumo-0.3.0'), '2.0.0') } }).check('start')

  assert.ok((await world.newRuns()).includes('plugin update usage@statumo --scope user'), 'a repoint with the same version still updates')
})

test('stops the whole check at its deadline, saves no finished check, and waits a day before the next from any trigger', async () => {
  /** A world whose Claude Code never answers the plugin list. */
  const world = await setUp({
    /**
     * Install the mod, with the plugin list hanging.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)], state: { hangs: ['plugin list'] } }),
  })

  /** When the check started. */
  const started = Date.now()

  await world.window({ deadlineMs: 300 }).check('start')

  assert.ok(Date.now() - started < 20_000)
  assert.equal(world.state().finished(), null)
  assert.equal(world.state().attempt().reason, 'timeout')
  assert.equal(world.state().startedAt(), null)
  assert.ok(world.log.messages.includes('The Usage mod check didn\'t finish in 0 minutes, so Statumo tries again later.'))

  await world.newRuns()
  world.clock.now += 3_600_000
  await world.changeClaude({ hangs: [] })
  await world.window().check('start')
  await world.window().check('focus')

  assert.deepEqual(await world.newRuns(), [])

  world.clock.now += dayMs
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
})

test('waits a day or a change of Statumo\'s folder before looking for Claude Code again when it isn\'t found', async t => {
  /** A world with no Claude Code extension and nothing on the PATH, and the inherited PATH. */
  const world = await setUp()
  const inheritedPath = process.env.PATH

  t.after(() => {
    process.env.PATH = inheritedPath
  })

  /** One window's check. */
  const check = world.window()

  setExtension('anthropic.claude-code', null)
  process.env.PATH = path.join(world.folder, 'empty')
  await check.check('start')

  /** The first attempt. */
  const first = world.state().attempt()

  assert.equal(first.reason, 'notFound')
  assert.equal(world.state().finished(), null)

  world.clock.now += 3_600_000
  await check.check('start')

  assert.equal(world.state().attempt().at, first.at)

  await world.window({ context: { ...world.context, extensionPath: await writeStatumo(path.join(world.extensions, 'jacobcassidy.statumo-0.3.0'), '2.0.0') } }).check('start')

  assert.equal(world.state().attempt().at, world.clock.now)

  world.clock.now += dayMs
  await check.check('start')

  assert.equal(world.state().attempt().at, world.clock.now)
  assert.equal(world.log.messages.filter(message => /wasn't found/.test(message)).length, 2, 'once in each window')
})

test('makes no offer and no change for either list in a shape Statumo can\'t read, logs it once, and waits a day', async () => {
  for (const output of [{ pluginListOutput: { plugins: [] } }, { marketplaceListOutput: 'Marketplaces: statumo' }]) {
    /** A world where Claude Code lists something Statumo can't read, with the mod not installed. */
    const world = await setUp({
      /**
       * Have Claude Code print a list Statumo can't read.
       * @returns {Promise<object>} What the fake Claude Code starts with.
       */
      claude: async () => ({ plugins: [], state: output }),
    })

    /** One window's check. */
    const check = world.window()

    await check.check('start')
    world.clock.now += 3_600_000
    await check.check('start')
    world.clock.now += dayMs
    await check.check('start')

    assert.deepEqual(await world.newRuns(), [...lookCommands, ...lookCommands], JSON.stringify(output))
    assert.deepEqual(callsTo('showInformationMessage'), [])
    assert.equal(world.state().attempt().reason, 'invalidResponse')
    assert.equal(world.log.messages.filter(message => /couldn't read Claude Code's plugin list/.test(message)).length, 1)
  }
})

test('the install command judges the mod up to date by the version Claude Code runs, not the installed version alone', async () => {
  /** A world where the installed version is current, but Claude Code runs an older one from this build's other version. */
  const world = await setUp({
    /**
     * Write the other version, and point the marketplace at it.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.1.0'), '1.0.0'))] }),
  })

  /** One window's check. */
  const check = world.window()

  await world.state().set('finished', { statumoFolder: world.own, marketplaceFolder: null, marketplaceFolderExisted: false, installed: true, loadError: false, at: world.clock.now })
  await check.install()
  await check.install()

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin list', ...lookCommands])
  assert.deepEqual(callsTo('showInformationMessage').map(([message]) => message), [
    'Updated the Usage mod for Claude Code to 2.0.0. New Claude Code sessions will use it; restart any that are running.',
    'The Usage mod for Claude Code is up to date (2.0.0).',
  ])
})

test('the install command asks before putting this version\'s mod in place of a newer one Claude Code runs from another build, then points the marketplace at it and moves the installed mod back', async () => {
  /** Another build's folder, which holds a newer mod. */
  let otherBuild = ''

  /** A world where Claude Code runs the mod 3.0.0 from another build's newer Statumo. */
  const world = await setUp({
    /**
     * Write the other build's folder, and install the mod from it.
     * @param {{ folder: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ folder }) => {
      otherBuild = await writeStatumo(path.join(folder, 'insiders', 'jacobcassidy.statumo-0.3.0'), '3.0.0')
      return { plugins: [usageMod('3.0.0')], marketplaces: [marketplaceIn(otherBuild)] }
    },
  })

  /** One window's check. */
  const check = world.window()

  answerWith('showWarningMessage', undefined, 'Use This Version')
  await check.install()

  assert.deepEqual(await world.newRuns(), lookCommands, 'declining changes nothing')
  assert.deepEqual(callsTo('showInformationMessage'), [])

  /** The question asked. */
  const [message, options, button] = callsTo('showWarningMessage')[0]

  assert.equal(message, 'Claude Code runs the Usage mod 3.0.0, which is newer than the 2.0.0 that this version of Statumo ships. Use this version\'s mod?')
  assert.equal(options.modal, true)
  assert.match(options.detail, /another VS Code build runs a newer Statumo, it puts its newer mod back at its next check/)
  assert.equal(button, 'Use This Version')

  await check.install()

  /** What Claude Code keeps afterward. */
  const claude = await world.claude()

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'])
  assert.deepEqual(claude.plugins, [usageMod('2.0.0')])
  assert.equal(claude.marketplaces[0].path, world.ownMod)
  assert.deepEqual(callsTo('showInformationMessage').map(([text]) => text), ['Claude Code now runs the Usage mod 2.0.0 that this version of Statumo ships. New Claude Code sessions will use it; restart any that are running.'])

  world.clock.now += dayMs + 1
  await check.check('start')

  assert.deepEqual(await world.newRuns(), lookCommands, 'this build\'s next check keeps its own mod')
})

test('after going back a version, the check leaves this build\'s newer folder alone while it exists, and points the marketplace away from it once it\'s gone', async () => {
  /** This build's newer version, which Statumo went back from. */
  let newer = ''

  /** A world where Claude Code runs the mod 3.0.0 from this build's newer version. */
  const world = await setUp({
    /**
     * Write the newer version, and install the mod from it.
     * @param {{ extensions: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ extensions }) => {
      newer = await writeStatumo(path.join(extensions, 'jacobcassidy.statumo-0.3.0'), '3.0.0')
      return { plugins: [usageMod('3.0.0')], marketplaces: [marketplaceIn(newer)] }
    },
  })

  await world.state().set('finished', { statumoFolder: newer, marketplaceFolder: path.join(newer, 'claude-mod'), marketplaceFolderExisted: true, installed: true, loadError: false, at: world.clock.now - 2 * dayMs })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [])

  await fs.rm(newer, { recursive: true })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [...lookCommands, `plugin marketplace add ${world.ownMod}`, 'plugin update usage@statumo --scope user', 'plugin list'])
  assert.deepEqual((await world.claude()).plugins, [usageMod('2.0.0')])
  assert.deepEqual(callsTo('showInformationMessage'), [])
})

test('runs no check while another window\'s start is under 10 minutes old, and runs it once that start is older', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.state().set('startedAt', world.clock.now - 60_000)
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [])

  world.clock.now += 540_000
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
  assert.equal(world.state().startedAt(), null)
})

test('counts a check that shows the install offer as finished before the offer is answered, and installs the mod on Install', async t => {
  /** A world with the mod not installed. */
  const world = await setUp()

  /** The real dialog. */
  const showInformationMessage = window.showInformationMessage

  /**
   * Answers the offer and says it showed, once each is set.
   * @type {{ answer: ((choice: string) => void) | null, shown: (() => void) | null }}
   */
  const offer = { answer: null, shown: null }

  /** Resolves once the offer shows. */
  const shown = new Promise(resolve => {
    offer.shown = resolve
  })

  t.after(() => {
    window.showInformationMessage = showInformationMessage
  })

  /**
   * Show the offer and wait for the test's answer, or show any later message at once.
   * @param {string} message - The message.
   * @returns {Promise<string | undefined>} The answer.
   */
  window.showInformationMessage = message => {
    if (!/Install it\?/.test(message)) return Promise.resolve(undefined)

    offer.shown()

    return new Promise(resolve => {
      offer.answer = resolve
    })
  }

  /** The check, which waits for the answer. */
  const checking = world.window().check('start')

  await shown

  assert.deepEqual({ ...world.state().finished(), at: 0 }, { statumoFolder: world.own, marketplaceFolder: null, marketplaceFolderExisted: false, installed: false, loadError: false, at: 0 })
  assert.equal(world.state().startedAt(), null)

  offer.answer('Install')
  await checking

  assert.deepEqual((await world.claude()).plugins, [usageMod('2.0.0')])
  assert.equal(world.state().finished().installed, true)
})

test('remembers Don\'t Ask Again for this machine and Claude config folder, and offers nothing after it', async () => {
  /** A world with the mod not installed. */
  const world = await setUp()

  answerWith('showInformationMessage', 'Don\'t Ask Again')
  await world.window().check('start')

  assert.equal(world.state().dontAsk(), true)
  assert.equal(world.state('machine-b').dontAsk(), false)

  world.clock.now += 2 * dayMs
  await world.window({ context: { ...world.context, extensionPath: await writeStatumo(path.join(world.extensions, 'jacobcassidy.statumo-0.3.0'), '2.0.0') } }).check('start')

  assert.equal(callsTo('showInformationMessage').length, 1)
  assert.equal((await world.newRuns()).some(command => command.startsWith('plugin install')), false)
})

test('runs no Claude Code while the Claude item is off, including through the text "false", and checks when it\'s turned on', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  for (const enabled of [false, 'false']) {
    setConfiguration({ 'statumo.claude.enabled': enabled })
    await world.window().check('start')
  }

  assert.deepEqual(await world.newRuns(), [])

  setConfiguration({ 'statumo.claude.enabled': true })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
})

test('makes no repair after the mod was removed, and clears the removal once a check finds the mod installed and loading', async () => {
  /** A world where removing the mod left the plugin behind without its marketplace. */
  const world = await setUp({
    /**
     * Leave the plugin installed with no marketplace.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async () => ({ plugins: [usageMod('2.0.0')], marketplaces: [] }),
  })

  await world.state().set('removed', true)
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
  assert.equal(world.state().removed(), true)

  await world.changeClaude({ marketplaces: [marketplaceIn(world.own)] })
  world.clock.now += dayMs + 1
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands)
  assert.equal(world.state().removed(), false)
})

test('runs no check in a window whose Statumo is older than the last finished check\'s while that folder exists', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  /** Statumo after an update. */
  const updated = await writeStatumo(path.join(world.extensions, 'jacobcassidy.statumo-0.3.0'), '3.0.0')

  await world.state().set('finished', { statumoFolder: updated, marketplaceFolder: path.join(updated, 'claude-mod'), marketplaceFolderExisted: true, installed: true, loadError: false, at: world.clock.now - 2 * dayMs })
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), [])
  assert.equal(world.state().finished().statumoFolder, updated, 'it saves nothing')
})

/**
 * The commands the remove command runs to list the mod and its marketplace.
 * @type {readonly string[]}
 */
const listCommands = Object.freeze(['plugin list', 'plugin marketplace list'])

test('the remove command asks first, then uninstalls the mod with its installed scope, removes the marketplace, confirms both are gone, and saves the removal and Don\'t Ask Again for this machine and Claude config folder', async () => {
  /** A world where the current mod runs from Statumo's copy, installed for the project. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy at project scope.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0', 'project')], marketplaces: [marketplaceIn(own)] }),
  })

  await world.window().remove()

  assert.deepEqual(await world.newRuns(), listCommands, 'nothing is removed without a confirmation')
  assert.equal(world.state().removed(), false)
  assert.equal(world.state().dontAsk(), false)
  assert.match(String(callsTo('showWarningMessage')[0][1].detail), /Another VS Code build or profile running Statumo will offer to install it again; choose Don't Ask Again there too\./)

  answerWith('showWarningMessage', 'Remove')
  await world.window().remove()

  /** What Claude Code keeps afterward. */
  const claude = await world.claude()

  assert.deepEqual(await world.newRuns(), [...listCommands, 'plugin uninstall usage@statumo --scope project', 'plugin marketplace remove statumo', ...listCommands])
  assert.deepEqual(claude.plugins, [])
  assert.deepEqual(claude.marketplaces, [])
  assert.equal(world.state().removed(), true)
  assert.equal(world.state().dontAsk(), true)
  assert.equal(world.state('machine-b').dontAsk(), false)
  assert.match(String(callsTo('showInformationMessage').at(-1)[0]), /^Removed the Usage mod for Claude Code\./)

  world.clock.now += dayMs + 1
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands, 'a later check neither repairs nor offers the install')
  assert.equal(callsTo('showInformationMessage').length, 1)
})

test('the remove command says the mod is still there when Claude Code leaves it installed, and the check then makes no repair', async () => {
  /** A world whose Claude Code answers the uninstall but keeps the plugin. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy, with an uninstall that changes nothing.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)], state: { keeps: ['plugin uninstall'] } }),
  })

  answerWith('showWarningMessage', 'Remove')
  await world.window().remove()

  assert.deepEqual((await world.claude()).plugins, [usageMod('2.0.0')])
  assert.equal(callsTo('showWarningMessage').at(-1)[0], 'Claude Code still lists the Usage mod. To remove it, run `claude plugin uninstall usage@statumo --scope user` in a terminal.')
  assert.equal(callsTo('showInformationMessage').length, 0)
  assert.equal(world.state().removed(), true)

  await world.newRuns()
  world.clock.now += dayMs + 1
  await world.window().check('start')

  assert.deepEqual(await world.newRuns(), lookCommands, 'the marketplace isn\'t added back')
  assert.equal(world.state().removed(), true)
})

test('the remove command says there\'s nothing to remove when neither the mod nor its marketplace is there, and turns off the offer only when asked', async () => {
  /** A world with the mod not installed. */
  const world = await setUp()

  await world.window().remove()

  assert.deepEqual(await world.newRuns(), listCommands)
  assert.equal(callsTo('showWarningMessage').length, 0)
  assert.equal(world.state().dontAsk(), false)

  answerWith('showInformationMessage', 'Don\'t Offer It Again')
  await world.window().remove()

  assert.equal(world.state().dontAsk(), true)
  assert.equal(world.state().removed(), false)
})

test('after removing the mod, deletes the statumo folder in the Claude config folder only once asked and confirmed, and never through a link', async () => {
  /** A world where the current mod runs from Statumo's copy. */
  const world = await setUp({
    /**
     * Install the current mod from Statumo's copy.
     * @param {{ own: string }} folders - The world's folders.
     * @returns {Promise<object>} What the fake Claude Code starts with.
     */
    claude: async ({ own }) => ({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(own)] }),
  })

  /** The world's Claude config folder, the mod's folder in it, and a file beside it. */
  const profile = path.join(world.folder, 'profile')
  const dataFolder = path.join(profile, 'statumo')
  const beside = path.join(profile, 'settings.json')

  setConfiguration({ 'statumo.claude.configDirectoryOverride': profile })
  await fs.mkdir(path.join(dataFolder, 'sessions'), { recursive: true })
  await fs.writeFile(path.join(dataFolder, 'limits.json'), '{}')
  await fs.writeFile(beside, '{}')

  answerWith('showWarningMessage', 'Remove', undefined)
  answerWith('showInformationMessage', 'Delete Its Files…')
  await world.window().remove()

  assert.equal(callsTo('showWarningMessage').at(-1)[0], `Delete ${dataFolder}?`)
  assert.ok(await fs.stat(dataFolder), 'a dismissed confirmation deletes nothing')

  await world.changeClaude({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(world.own)] })
  answerWith('showWarningMessage', 'Remove', 'Delete')
  answerWith('showInformationMessage', 'Delete Its Files…')
  await world.window().remove()

  await assert.rejects(fs.stat(dataFolder), { code: 'ENOENT' })
  assert.ok(await fs.stat(beside), 'only the statumo folder goes')

  /** A folder the link points at. */
  const elsewhere = path.join(world.folder, 'elsewhere')

  await fs.mkdir(elsewhere)
  await fs.symlink(elsewhere, dataFolder)
  await world.changeClaude({ plugins: [usageMod('2.0.0')], marketplaces: [marketplaceIn(world.own)] })
  answerWith('showWarningMessage', 'Remove')
  await world.window().remove()

  assert.deepEqual(callsTo('showInformationMessage').at(-1), ['Removed the Usage mod for Claude Code. Restart any running Claude Code sessions to stop it there.'])
  assert.ok(await fs.stat(elsewhere))
})
