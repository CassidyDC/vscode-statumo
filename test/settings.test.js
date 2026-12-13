/**
 * Settings tests.
 * @file Check how Statumo reads its settings: the idle cut-off, the waiting accent, the Codex home folder, the Claude profile, the source switches, and values of the wrong type, with a fake VS Code API, and which settings Restricted Mode ignores and which only user settings can set.
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { readSettings } from '../src/settings.js'
import { reset, setConfiguration, setExtension } from './support/fake-vscode.js'

/**
 * The inherited `CLAUDE_CONFIG_DIR`, restored after each test.
 * @type {string | undefined}
 */
const inheritedConfigDir = process.env.CLAUDE_CONFIG_DIR

/**
 * Every setting the manifest declares, across its Settings editor sections.
 * @type {Record<string, { type: string, default?: unknown, scope?: string }>}
 */
const properties = Object.assign({}, ...manifest.contributes.configuration.map(section => section.properties))

/**
 * The default Claude config folder.
 * @type {string}
 */
const defaultClaudeFolder = path.join(os.homedir(), '.claude')

/**
 * The settings that switch something off, whose value of the wrong type counts as off.
 * @type {readonly string[]}
 */
const switchSettings = ['statumo.claude.enabled', 'statumo.codex.enabled', 'statumo.gemini.enabled', 'statumo.gemini.fetchQuotaAutomatically', 'statumo.claude.usageCheckInterval', 'statumo.claude.fetchAvailableUsageResets', 'statumo.codex.fetchLimitsFromAppServer']

/**
 * Values of the wrong type for each type a setting can declare.
 * @type {Record<string, unknown[]>}
 */
const wrongValues = {
  array: ['claude', 5, true, null, {}],
  boolean: ['false', 'true', 0, 1, null, [], {}],
  number: ['ten', true, false, null, [], {}],
  string: [5, true, false, null, [], {}],
}

beforeEach(() => reset())

afterEach(() => {
  if (inheritedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = inheritedConfigDir
})

test('groups the settings into a General section and one section per provider, in that order', () => {
  /** The manifest's Settings editor sections. */
  const sections = manifest.contributes.configuration

  assert.deepEqual(sections.map(section => [section.title, section.order]), [['General', 0], ['Claude Code', 1], ['Codex', 2], ['Gemini', 3]])

  for (const [index, prefix] of ['statumo.claude.', 'statumo.codex.', 'statumo.gemini.'].entries()) {
    assert.ok(Object.keys(sections[index + 1].properties).every(key => key.startsWith(prefix)), prefix)
  }

  assert.ok(Object.keys(sections[0].properties).every(key => key.split('.').length === 2))
})

test('uses the advertised alphabetical status bar order by default', () => {
  /** The setting exposed in VS Code. */
  const orderSetting = properties['statumo.statusBarOrder']

  assert.deepEqual(readSettings().statusBarOrder, ['claude', 'codex', 'gemini'])
  assert.deepEqual(orderSetting.default, readSettings().statusBarOrder)

  setConfiguration({ 'statumo.statusBarOrder': 'gemini' })

  assert.deepEqual(readSettings().statusBarOrder, orderSetting.default)
})

test('respects custom order and appends unlisted items in default order', () => {
  setConfiguration({ 'statumo.statusBarOrder': ['gemini', null, 'gemini', 'unknown'] })

  assert.deepEqual(readSettings().statusBarOrder, ['gemini', 'claude', 'codex'])

  setConfiguration({ 'statumo.statusBarOrder': ['claude', 'gemini', 'codex'] })

  assert.deepEqual(readSettings().statusBarOrder, ['claude', 'gemini', 'codex'])
})

test('reads status bar layouts and provider labels independently with the advertised defaults', () => {
  /** The default provider preferences. */
  const { tools: defaults } = readSettings()

  for (const [id, settings] of Object.entries(defaults)) {
    assert.equal(settings.statusBarLayout, 'standard')
    assert.equal(settings.statusBarLabel, 'text')
    assert.equal(properties[`statumo.${id}.statusBarLayout`].default, settings.statusBarLayout)
    assert.equal(properties[`statumo.${id}.statusBarLabel`].default, settings.statusBarLabel)
  }

  setConfiguration({
    'statumo.claude.statusBarLayout': 'expanded',
    'statumo.claude.statusBarLabel': 'iconAndText',
    'statumo.codex.statusBarLabel': 'icon',
    'statumo.gemini.statusBarLayout': 'unknown',
    'statumo.gemini.statusBarLabel': null,
  })

  /** Settings for each tool after changing only some of its preferences. */
  const { tools: { claude, codex, gemini } } = readSettings()

  assert.deepEqual([claude.statusBarLayout, claude.statusBarLabel], ['expanded', 'iconAndText'])
  assert.deepEqual([codex.statusBarLayout, codex.statusBarLabel], ['standard', 'icon'])
  assert.deepEqual(gemini, defaults.gemini)
})

test('reads a negative idle cut-off as 0, which always shows the context', () => {
  setConfiguration({ 'statumo.contextIdleHours': -3 })

  assert.equal(readSettings().contextIdleHours, 0)
})

test('leaves the waiting accent off unless it is turned on', () => {
  assert.equal(readSettings().highlightWaitingChats, false)

  setConfiguration({ 'statumo.highlightWaitingChats': true })

  assert.equal(readSettings().highlightWaitingChats, true)
})

test('expands a Codex home folder that starts with ~ to the home folder', () => {
  setConfiguration({ 'statumo.codex.homeDirectoryOverride': '~/codex-test' })

  assert.equal(readSettings().codexDirectory, path.join(os.homedir(), 'codex-test'))
})

test('reads the Gemini source and only assigns the default click when Antigravity is installed', () => {
  setConfiguration({
    'statumo.gemini.statusBarClickCommand': 'antigravity.panel.focus',
    'statumo.gemini.statusLineHelperDirectory': '~/gemini-fixtures',
    'statumo.gemini.fetchQuotaAutomatically': false,
  })

  assert.equal(readSettings().tools.gemini.clickCommand, '')
  assert.equal(readSettings().geminiStatusLineDirectory, path.join(os.homedir(), 'gemini-fixtures'))
  assert.equal(readSettings().geminiAutoFetch, false)

  setExtension('google.google-antigravity', '/extensions/antigravity')

  assert.equal(readSettings().tools.gemini.clickCommand, 'antigravity.panel.focus')
})

test('resolves the Claude profile from the setting and the inherited CLAUDE_CONFIG_DIR', () => {
  /**
   * Read the Claude profile for a setting and an inherited variable.
   * @param {string} setting - The `statumo.claude.configDirectoryOverride` setting.
   * @param {string | undefined} variable - The inherited `CLAUDE_CONFIG_DIR`.
   * @returns {import('../src/providers/claude/profile.js').ClaudeProfile} The profile.
   */
  const profileFor = (setting, variable) => {
    reset()
    setConfiguration({ 'statumo.claude.configDirectoryOverride': setting })

    if (variable === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = variable

    return readSettings().claudeProfile
  }

  assert.deepEqual(profileFor('', undefined), { configDirectory: defaultClaudeFolder, usesConfigDirVariable: false })
  assert.deepEqual(profileFor('', '/profiles/work'), { configDirectory: '/profiles/work', usesConfigDirVariable: true })
  assert.deepEqual(profileFor('', '~/.claude'), { configDirectory: defaultClaudeFolder, usesConfigDirVariable: true })
  assert.deepEqual(profileFor('~/.claude', '/profiles/work'), { configDirectory: defaultClaudeFolder, usesConfigDirVariable: false })
  assert.deepEqual(profileFor('/profiles/personal', '/profiles/work'), { configDirectory: '/profiles/personal', usesConfigDirVariable: true })
})

test('restricts the click commands and the enabled settings in Restricted Mode, and declares no virtual workspace support', () => {
  /** The workspace capabilities VS Code reads. */
  const { untrustedWorkspaces, virtualWorkspaces } = manifest.capabilities

  assert.equal(untrustedWorkspaces.supported, 'limited')
  assert.ok(untrustedWorkspaces.description)
  assert.deepEqual([...untrustedWorkspaces.restrictedConfigurations].sort(), [
    'statumo.claude.enabled',
    'statumo.claude.statusBarClickCommand',
    'statumo.codex.enabled',
    'statumo.codex.statusBarClickCommand',
    'statumo.gemini.enabled',
    'statumo.gemini.statusBarClickCommand',
  ])

  assert.ok(untrustedWorkspaces.restrictedConfigurations.every(key => properties[key]))
  assert.equal(virtualWorkspaces, false)
})

test('lets only user settings set the four switches that stop a source, for every profile and remote window', () => {
  /** The settings with the `application` scope. */
  const applicationSettings = Object.keys(properties).filter(key => properties[key].scope === 'application').sort()

  assert.deepEqual(applicationSettings, ['statumo.claude.fetchAvailableUsageResets', 'statumo.claude.usageCheckInterval', 'statumo.codex.fetchLimitsFromAppServer', 'statumo.gemini.fetchQuotaAutomatically'])

  for (const key of applicationSettings) assert.equal(properties[key].default, key.endsWith('Interval') ? 15 : true, key)
})

test('reads the two source switches as on by default, and off when set off', () => {
  assert.deepEqual([readSettings().claudeReadUsageResets, readSettings().codexReadAppServer], [true, true])

  setConfiguration({ 'statumo.claude.fetchAvailableUsageResets': false, 'statumo.codex.fetchLimitsFromAppServer': false })

  assert.deepEqual([readSettings().claudeReadUsageResets, readSettings().codexReadAppServer], [false, false])
})

test('reads a value of the wrong type as unset, or as off for a setting that switches something off, and lists it', () => {
  for (const [key, property] of Object.entries(properties)) {
    /** Whether the setting switches something off, and the value off is for its type. */
    const isSwitch = switchSettings.includes(key)
    const off = property.type === 'number' ? 0 : false

    assert.ok(wrongValues[property.type], `${key} has a type the test covers`)

    reset()
    setConfiguration({ [key]: isSwitch ? off : property.default })

    /** The settings with the default, or off, written out. */
    const { invalidSettings: noneIgnored, ...expected } = readSettings()

    assert.deepEqual(noneIgnored, [], key)

    for (const value of wrongValues[property.type]) {
      reset()
      setConfiguration({ [key]: value })

      /** The settings with the wrong value. */
      const { invalidSettings, ...actual } = readSettings()

      assert.deepEqual(actual, expected, `${key}: ${JSON.stringify(value)}`)
      assert.deepEqual(invalidSettings, [{ key, isOff: isSwitch }], `${key}: ${JSON.stringify(value)}`)
    }
  }
})

test('reads text that reads as a number as the Claude fetch interval, and true as off', () => {
  setConfiguration({ 'statumo.claude.usageCheckInterval': '15' })

  assert.equal(readSettings().claudeUsageRefreshMinutes, 15)
  assert.deepEqual(readSettings().invalidSettings, [])

  setConfiguration({ 'statumo.claude.usageCheckInterval': ' 30 ' })

  assert.equal(readSettings().claudeUsageRefreshMinutes, 30)

  setConfiguration({ 'statumo.claude.usageCheckInterval': true })

  assert.equal(readSettings().claudeUsageRefreshMinutes, 0)

  setConfiguration({ 'statumo.claude.usageCheckInterval': '' })

  assert.equal(readSettings().claudeUsageRefreshMinutes, 0)
})

test('lists a value that is not one of a setting\'s choices, and gives the default', () => {
  setConfiguration({ 'statumo.timeFormat': '36h', 'statumo.codex.statusBarLabel': 'emoji' })

  /** The settings read. */
  const settings = readSettings()

  assert.equal(settings.timeFormat, '12h')
  assert.equal(settings.tools.codex.statusBarLabel, 'text')
  assert.deepEqual(settings.invalidSettings, [{ key: 'statumo.codex.statusBarLabel', isOff: false }, { key: 'statumo.timeFormat', isOff: false }])
})

test('never throws for a number in a folder setting', () => {
  setConfiguration({ 'statumo.codex.homeDirectoryOverride': 5, 'statumo.claude.configDirectoryOverride': 7, 'statumo.gemini.executablePathOverride': 9 })

  /** The settings read. */
  const settings = readSettings()

  assert.equal(settings.codexDirectory, path.resolve(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')))
  assert.equal(settings.geminiCliPath, null)
  assert.equal(settings.invalidSettings.length, 3)
})
