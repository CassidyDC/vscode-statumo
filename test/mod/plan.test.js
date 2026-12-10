/**
 * Usage mod plan tests.
 * @file Check how versions compare, how the installed mod and its marketplace are read from Claude Code's lists, where a folder of the mod sits, how an installed mod is repaired, and when the check runs.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareVersions, dayMs, isCheckDue, isClaudeTooOld, isModCurrent, isRunningNewer, isWindowBehind, placeModFolder, planRepair, readMarketplaceAdded, readMarketplaceList, readPluginList, startExpiryMs, statumoFolderVersion } from '../../src/mod/plan.js'

/**
 * This Statumo's folder in the tests.
 * @type {string}
 */
const statumoFolder = '/ext/jacobcassidy.statumo-0.2.0'

/**
 * Build an installed mod as `readPluginList` gives it.
 * @param {Partial<import('../../src/mod/plan.js').InstalledMod>} [overrides] - What differs from a current, loading 2.0.0.
 * @returns {import('../../src/mod/plan.js').InstalledMod} The mod.
 */
function installedMod(overrides = {}) {
  return { version: '2.0.0', folderVersion: '2.0.0', scope: 'user', loadFailed: false, otherErrors: [], errors: [], ...overrides }
}

test('compares versions part by part', () => {
  assert.ok(compareVersions('0.2.0', '0.3.0') < 0)
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0)
  assert.ok(compareVersions('1.0', '1.0.1') < 0)
  assert.equal(compareVersions('0.3.0', '0.3.0'), 0)
  assert.equal(compareVersions('0.3.0-beta', '0.3.0'), 0)
})

test('reads the Usage mod, the folder Claude Code runs it from, and a marketplace that failed to load from Claude Code\'s plugin list', () => {
  /** A plugin list with the mod as Claude Code 2.1.333 prints it, and another plugin. */
  const plugins = [
    { id: 'swift-lsp@claude-plugins-official', version: '1.0.0', scope: 'user' },
    { id: 'usage@statumo', version: '0.6.0', scope: 'project', enabled: true, readFromFolder: '/ext/jacobcassidy.statumo-0.2.0/claude-mod', folderVersion: '0.7.0' },
  ]

  assert.deepEqual(readPluginList(plugins), { value: installedMod({ version: '0.6.0', folderVersion: '0.7.0', scope: 'project' }) })
  assert.deepEqual(readPluginList([{ id: 'usage@statumo', version: '0.6.0', scope: 'user' }]), { value: installedMod({ version: '0.6.0', folderVersion: null }) })

  /** The mod with its marketplace's folder gone. */
  const failed = readPluginList([{
    id: 'usage@statumo',
    version: '0.7.0',
    scope: 'user',
    errors: ['Marketplace statumo failed to load: cache-miss'],
    errorDetails: [{ type: 'marketplace-load-failed', marketplace: 'statumo' }],
  }])

  /** The mod with another error. */
  const other = readPluginList([{ id: 'usage@statumo', version: '0.7.0', scope: 'user', errorDetails: [{ type: 'version-unsupported' }, { type: 'marketplace-load-failed', marketplace: 'other' }] }])

  assert.equal(failed.value.loadFailed, true)
  assert.deepEqual(failed.value.errors, ['Marketplace statumo failed to load: cache-miss'])
  assert.equal(other.value.loadFailed, false)
  assert.deepEqual(other.value.otherErrors, ['version-unsupported', 'marketplace-load-failed'])
  assert.deepEqual(readPluginList([]), { value: null })
  assert.deepEqual(readPluginList(plugins.slice(0, 1)), { value: null })
})

test('reads a plugin list in a shape Statumo doesn\'t know as invalidResponse, not as a mod that isn\'t installed', () => {
  for (const plugins of [{ plugins: [] }, null, 'usage@statumo', [{ name: 'usage@statumo', version: '0.6.0' }], [{ id: 'usage@statumo', release: '0.6.0' }]]) {
    assert.deepEqual(readPluginList(plugins), { reason: 'invalidResponse' }, JSON.stringify(plugins))
  }
})

test('reads the folder the statumo marketplace reads from, and a marketplace list in another shape as invalidResponse', () => {
  /** A marketplace list with the statumo folder and a GitHub marketplace. */
  const marketplaces = [
    { name: 'claude-plugins-official', source: 'github', repo: 'anthropics/claude-plugins-official' },
    { name: 'statumo', source: 'directory', path: '/ext/jacobcassidy.statumo-0.1.0/claude-mod' },
  ]

  assert.deepEqual(readMarketplaceList(marketplaces), { value: '/ext/jacobcassidy.statumo-0.1.0/claude-mod' })
  assert.deepEqual(readMarketplaceList(marketplaces.slice(0, 1)), { value: null })
  assert.deepEqual(readMarketplaceList([]), { value: null })
  assert.deepEqual(readMarketplaceList([{ name: 'statumo', source: 'github', repo: 'someone/statumo' }]), { value: null })

  for (const list of [{ error: 'not a list' }, [{ id: 'statumo', path: '/x' }], [{ name: 'statumo', folder: '/x' }]]) {
    assert.deepEqual(readMarketplaceList(list), { reason: 'invalidResponse' }, JSON.stringify(list))
  }
})

test('reads whether the statumo marketplace is added whatever its source, with the same shape checks', () => {
  assert.deepEqual(readMarketplaceAdded([{ name: 'statumo', source: 'directory', path: '/ext/jacobcassidy.statumo-0.1.0/claude-mod' }]), { value: true })
  assert.deepEqual(readMarketplaceAdded([{ name: 'statumo', source: 'github', repo: 'someone/statumo' }]), { value: true })
  assert.deepEqual(readMarketplaceAdded([{ name: 'claude-plugins-official', source: 'github', repo: 'anthropics/claude-plugins-official' }]), { value: false })
  assert.deepEqual(readMarketplaceAdded([]), { value: false })
  assert.deepEqual(readMarketplaceAdded({ error: 'not a list' }), { reason: 'invalidResponse' })
  assert.deepEqual(readMarketplaceAdded([{ name: 'statumo', folder: '/x' }]), { reason: 'invalidResponse' })
})

test('counts a folder named like Statumo\'s extension folder as another build\'s wherever it sits, except beside Statumo\'s own, and any other folder as outside', () => {
  assert.equal(statumoFolderVersion('/ext/jacobcassidy.statumo-0.1.0-darwin-arm64'), '0.1.0')
  assert.equal(statumoFolderVersion('/repos/statumo'), null)
  assert.equal(placeModFolder('/ext/jacobcassidy.statumo-0.2.0/claude-mod/', statumoFolder), 'own')
  assert.equal(placeModFolder('/ext/jacobcassidy.statumo-0.1.0/claude-mod', statumoFolder), 'sibling')
  assert.equal(placeModFolder('/ext/jacobcassidy.statumo-0.3.0-darwin-arm64/claude-mod', statumoFolder), 'sibling')
  assert.equal(placeModFolder('/home/me/.vscode-insiders/extensions/jacobcassidy.statumo-0.2.0/claude-mod', statumoFolder), 'otherBuild')
  assert.equal(placeModFolder('/anywhere/jacobcassidy.statumo-0.1.0-linux-x64/claude-mod', statumoFolder), 'otherBuild')
  assert.equal(placeModFolder('/repos/statumo/claude-mod', statumoFolder), 'outside')
  assert.equal(placeModFolder('/insiders/jacobcassidy.statumo-0.2.0/other', statumoFolder), 'outside')
})

/**
 * Plan the repair of an installed mod from a marketplace folder that exists, at a later check.
 * @param {string | null} marketplaceFolder - The folder the marketplace names.
 * @param {Partial<import('../../src/mod/plan.js').InstalledMod>} [mod] - What differs from a current, loading 2.0.0.
 * @param {object} [options] - What else the check found.
 * @param {boolean} [options.folderExists] - Whether the folder exists.
 * @param {boolean} [options.folderChanged] - Whether Statumo's folder changed since the last finished check.
 * @returns {import('../../src/mod/plan.js').Repair} The repair.
 */
function repair(marketplaceFolder, mod = {}, { folderExists = true, folderChanged = false } = {}) {
  return planRepair({ installed: installedMod(mod), marketplaceFolder, folderExists, statumoFolder, bundledVersion: '2.0.0', folderChanged })
}

test('points the marketplace at this Statumo\'s copy when its folder is gone, fails to load, sits outside any build, holds an older mod, or is this build\'s other version just after an update', () => {
  /** This build's other version, and another build's folder. */
  const sibling = '/ext/jacobcassidy.statumo-0.1.0/claude-mod'
  const otherBuild = '/insiders/jacobcassidy.statumo-0.3.0/claude-mod'

  assert.deepEqual(repair('/ext/jacobcassidy.statumo-0.2.0/claude-mod'), { repoint: null, update: false })
  assert.deepEqual(repair(sibling, {}, { folderExists: false }), { repoint: 'gone', update: false })
  assert.deepEqual(repair(null), { repoint: 'gone', update: false })
  assert.deepEqual(repair(sibling, {}, { folderChanged: true }), { repoint: 'sibling', update: false })
  assert.deepEqual(repair(sibling), { repoint: null, update: false }, 'this build\'s other version with the same mod is left alone at a later check')
  assert.deepEqual(repair('/repos/statumo/claude-mod'), { repoint: 'outside', update: false })
  assert.deepEqual(repair(otherBuild), { repoint: null, update: false }, 'another build\'s folder with the same mod is left alone')
  assert.deepEqual(repair(otherBuild, { version: '3.0.0', folderVersion: '3.0.0' }), { repoint: null, update: false }, 'another build\'s folder with a newer mod is left alone')
  assert.deepEqual(repair(otherBuild, { version: '1.0.0', folderVersion: '1.0.0' }), { repoint: 'older', update: true })
  assert.deepEqual(repair(otherBuild, { version: '3.0.0', folderVersion: '3.0.0', loadFailed: true }), { repoint: 'loadFailed', update: true }, 'a load failure is repointed even from another build\'s newer folder')
  assert.deepEqual(repair(otherBuild, { otherErrors: ['version-unsupported'] }), { repoint: null, update: false }, 'only a marketplace-load-failed entry leads to a repoint')
})

test('updates the installed version to the folder\'s, and with no folder version reported, after every repoint', () => {
  /** Another build's folder. */
  const otherBuild = '/insiders/jacobcassidy.statumo-0.3.0/claude-mod'

  assert.deepEqual(repair(otherBuild, { version: '1.0.0', folderVersion: '3.0.0' }), { repoint: null, update: true })
  assert.deepEqual(repair(otherBuild, { version: '1.0.0', folderVersion: null }), { repoint: 'older', update: true })
  assert.deepEqual(repair(otherBuild, { version: '2.0.0', folderVersion: null }), { repoint: null, update: false })
  assert.deepEqual(repair('/gone/jacobcassidy.statumo-0.1.0/claude-mod', { version: '2.0.0', folderVersion: null }, { folderExists: false }), { repoint: 'gone', update: true })
  assert.equal(isModCurrent(installedMod({ version: '1.0.0', folderVersion: '1.0.0' }), '2.0.0'), true)
  assert.equal(isModCurrent(installedMod({ version: '1.0.0', folderVersion: '2.0.0' }), '2.0.0'), false)
  assert.equal(isModCurrent(installedMod({ version: '2.0.0', folderVersion: null }), '2.0.0'), true)
  assert.equal(isModCurrent(installedMod({ loadFailed: true }), '2.0.0'), false)
})

test('tells a newer mod Claude Code runs from a folder that loads, and points the marketplace at this Statumo\'s copy only when the person asks for it', () => {
  /** Another build's folder. */
  const otherBuild = '/insiders/jacobcassidy.statumo-0.3.0/claude-mod'

  assert.equal(isRunningNewer({ installed: installedMod({ version: '3.0.0', folderVersion: '3.0.0' }), folderExists: true, bundledVersion: '2.0.0' }), true)
  assert.equal(isRunningNewer({ installed: installedMod({ version: '2.0.0', folderVersion: '3.0.0' }), folderExists: true, bundledVersion: '2.0.0' }), true, 'it goes by the version Claude Code runs')
  assert.equal(isRunningNewer({ installed: installedMod({ version: '3.0.0', folderVersion: null }), folderExists: true, bundledVersion: '2.0.0' }), true)
  assert.equal(isRunningNewer({ installed: installedMod({ version: '3.0.0', folderVersion: '3.0.0' }), folderExists: false, bundledVersion: '2.0.0' }), false)
  assert.equal(isRunningNewer({ installed: installedMod({ version: '3.0.0', folderVersion: '3.0.0', loadFailed: true }), folderExists: true, bundledVersion: '2.0.0' }), false)
  assert.equal(isRunningNewer({ installed: installedMod(), folderExists: true, bundledVersion: '2.0.0' }), false)

  /** The plan for a newer mod in another build's folder, when the person asks for this Statumo's. */
  const asked = planRepair({ installed: installedMod({ version: '3.0.0', folderVersion: '3.0.0' }), marketplaceFolder: otherBuild, folderExists: true, statumoFolder, bundledVersion: '2.0.0', folderChanged: false, useBundled: true })

  assert.deepEqual(asked, { repoint: 'requested', update: true })
  assert.deepEqual(planRepair({ installed: installedMod(), marketplaceFolder: `${statumoFolder}/claude-mod`, folderExists: true, statumoFolder, bundledVersion: '2.0.0', folderChanged: false, useBundled: true }), { repoint: null, update: false }, 'it already names this Statumo\'s copy')
})

test('holds only a known Claude Code older than 2.1.326 against the mod', () => {
  assert.equal(isClaudeTooOld('2.1.325'), true)
  assert.equal(isClaudeTooOld('2.1.326'), false)
  assert.equal(isClaudeTooOld('2.2.0'), false)
  assert.equal(isClaudeTooOld(null), false)
})

/**
 * Decide whether the check runs, from a finished check an hour old with Statumo's folder unchanged.
 * @param {Partial<Parameters<typeof isCheckDue>[0]>} [overrides] - What differs.
 * @returns {boolean} Whether the check runs.
 */
function due(overrides = {}) {
  /** The current time. */
  const now = 10 * dayMs

  return isCheckDue({
    trigger: 'start',
    finished: { statumoFolder, marketplaceFolder: `${statumoFolder}/claude-mod`, marketplaceFolderExisted: true, installed: true, loadError: false, at: now - 3_600_000 },
    attempt: null,
    startedAt: null,
    dontAsk: false,
    statumoFolder,
    folderGone: false,
    now,
    ...overrides,
  })
}

test('runs the check after a folder change, once a day, and at once when the saved folder is gone, also after Don\'t Ask Again', () => {
  /** The current time, and a finished check two days old. */
  const now = 10 * dayMs
  const old = { statumoFolder, marketplaceFolder: `${statumoFolder}/claude-mod`, marketplaceFolderExisted: true, installed: true, loadError: false, at: now - 2 * dayMs }

  assert.equal(due(), false)
  assert.equal(due({ finished: null }), true)
  assert.equal(due({ finished: { ...old, at: now - 3_600_000, statumoFolder: '/ext/jacobcassidy.statumo-0.1.0' } }), true)
  assert.equal(due({ finished: old }), true)
  assert.equal(due({ finished: old, dontAsk: true }), false)
  assert.equal(due({ finished: { ...old, statumoFolder: '/ext/jacobcassidy.statumo-0.1.0' }, dontAsk: true }), true)
  assert.equal(due({ folderGone: true, dontAsk: true }), true)
  assert.equal(due({ folderGone: true, trigger: 'focus' }), true)
  assert.equal(due({ finished: old, trigger: 'focus' }), false, 'focus runs the check only for a folder that\'s gone')
})

test('keeps the daily check after Don\'t Ask Again only for a mod left installed with its folder gone, or before a check that didn\'t finish', () => {
  /** The current time, and finished checks two days old. */
  const now = 10 * dayMs
  const installedGone = { statumoFolder, marketplaceFolder: '/gone/claude-mod', marketplaceFolderExisted: false, installed: true, loadError: true, at: now - 2 * dayMs }
  const notInstalled = { ...installedGone, installed: false }
  const installed = { ...installedGone, marketplaceFolderExisted: true, loadError: false }
  const attempt = { statumoFolder, reason: 'timeout', at: now - dayMs - 1 }

  assert.equal(due({ finished: installedGone, dontAsk: true }), true)
  assert.equal(due({ finished: notInstalled, dontAsk: true }), false)
  assert.equal(due({ finished: installed, attempt, dontAsk: true }), true)
  assert.equal(due({ finished: notInstalled, attempt, dontAsk: true }), false)
})

test('holds the check off a day after one that didn\'t finish, from any trigger, unless Statumo\'s folder changed, and while another window\'s start is under 10 minutes old', () => {
  /** The current time, and an attempt half an hour old, after the last finished check. */
  const now = 10 * dayMs
  const attempt = { statumoFolder, reason: 'notFound', at: now - 1_800_000 }

  assert.equal(due({ finished: null, attempt }), false)
  assert.equal(due({ attempt, folderGone: true }), false)
  assert.equal(due({ finished: null, attempt: { ...attempt, statumoFolder: '/ext/jacobcassidy.statumo-0.1.0' } }), true)
  assert.equal(due({ finished: null, attempt: { ...attempt, at: now - dayMs } }), true)
  assert.equal(due({ attempt: { ...attempt, at: now - 2 * dayMs }, folderGone: true }), true, 'an attempt older than the last finished check doesn\'t count')
  assert.equal(due({ finished: null, startedAt: now - 60_000 }), false)
  assert.equal(due({ finished: null, startedAt: now - startExpiryMs }), true)
})

test('runs no check in a window whose Statumo is older than the saved one while that folder still exists', () => {
  assert.equal(isWindowBehind('/ext/jacobcassidy.statumo-0.1.0', '/ext/jacobcassidy.statumo-0.2.0', true), true)
  assert.equal(isWindowBehind('/ext/jacobcassidy.statumo-0.1.0', '/ext/jacobcassidy.statumo-0.2.0', false), false)
  assert.equal(isWindowBehind('/ext/jacobcassidy.statumo-0.2.0', '/ext/jacobcassidy.statumo-0.1.0-darwin-arm64', true), false)
  assert.equal(isWindowBehind('/repos/statumo', '/ext/jacobcassidy.statumo-0.2.0', true), false)
})
