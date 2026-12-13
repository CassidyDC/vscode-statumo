/**
 * Statumo settings.
 * @file Read Statumo's settings and resolve each provider's local paths.
 */

import * as vscode from 'vscode'
import { resolveFolder } from './files/paths.js'
import { resolveClaudeProfile } from './providers/claude/profile.js'

/**
 * The default left-to-right order of Claude, Codex, and Gemini.
 * @type {readonly ('claude' | 'codex' | 'gemini')[]}
 */
const defaultStatusBarOrder = ['claude', 'codex', 'gemini']

/**
 * A setting whose value Statumo ignored, since it has the wrong type or isn't one of the allowed values.
 * @typedef {object} InvalidSetting
 * @property {string} key - The setting's full key, such as `statumo.codex.homeDirectoryOverride`.
 * @property {boolean} isOff - Whether it counts as off, as a setting that switches something off does, rather than as unset.
 */

/**
 * One tool's settings.
 * @typedef {object} ToolSettings
 * @property {boolean} enabled - Whether the tool's item shows.
 * @property {string} clickCommand - The command a click on the item runs, or empty for none.
 * @property {'standard' | 'expanded'} statusBarLayout - How the item shows usage: one combined ring icon, or separate rings and percentages.
 * @property {'icon' | 'text' | 'iconAndText'} statusBarLabel - How the item identifies its provider.
 */

/**
 * The settings Statumo reads.
 * @typedef {object} Settings
 * @property {number} warningThreshold - Percent left at or below which an item warns.
 * @property {number} errorThreshold - Percent left at or below which an item shows an error.
 * @property {'12h' | '24h'} timeFormat - Which clock the tooltip shows reset times on.
 * @property {boolean} showTimeUntilReset - Whether the tooltip shows a countdown beside each limit's percentage.
 * @property {number} contextIdleHours - How long a session may go unchanged before its context isn't shown, in hours, or 0 to always show it.
 * @property {boolean} highlightWaitingChats - Whether an item whose chat waits on the person takes the waiting color.
 * @property {('claude' | 'codex' | 'gemini')[]} statusBarOrder - The left-to-right order of the usage items.
 * @property {import('./providers/claude/profile.js').ClaudeProfile} claudeProfile - The Claude config folder, and whether Claude Code finds it through `CLAUDE_CONFIG_DIR`.
 * @property {number} claudeUsageRefreshMinutes - How often Claude Code is asked to fetch its usage, in minutes, or 0 for never.
 * @property {boolean} claudeReadUsageResets - Whether to ask Anthropic for the subscription's usage resets after each usage fetch.
 * @property {string} codexDirectory - The Codex home folder.
 * @property {boolean} codexReadAppServer - Whether to read Codex's live limits and usage resets from the Codex app server.
 * @property {string | null} geminiCliPath - The optional Antigravity CLI executable.
 * @property {string | null} geminiStatusLineDirectory - The opt-in status-line source, when selected.
 * @property {boolean} geminiAutoFetch - Whether to refresh Antigravity CLI quota while focused.
 * @property {Record<'claude' | 'codex' | 'gemini', ToolSettings>} tools - Each tool's settings.
 * @property {InvalidSetting[]} invalidSettings - The settings whose values were ignored, for the refresh loop to log.
 */

/**
 * The command a click on each item runs by default, as the manifest declares.
 * @type {Readonly<Record<'claude' | 'codex' | 'gemini', string>>}
 */
const defaultClickCommands = Object.freeze({ claude: 'claude-vscode.focus', codex: 'chatgpt.openSidebar', gemini: 'antigravity.panel.focus' })

/**
 * Whether a value is a boolean.
 * @param {unknown} value - The value.
 * @returns {boolean} True for `true` and `false`.
 */
const isBoolean = value => typeof value === 'boolean'

/**
 * Whether a value is a finite number.
 * @param {unknown} value - The value.
 * @returns {boolean} True for a finite number.
 */
const isNumber = value => typeof value === 'number' && Number.isFinite(value)

/**
 * Whether a value is a string.
 * @param {unknown} value - The value.
 * @returns {boolean} True for a string.
 */
const isString = value => typeof value === 'string'

/**
 * Build a check that a value is one of the allowed strings.
 * @param {...string} allowed - The allowed values.
 * @returns {(value: unknown) => boolean} The check.
 */
const isOneOf = (...allowed) => value => typeof value === 'string' && allowed.includes(value)

/**
 * Read text that reads as a number, such as `"15"`, as that number.
 * @param {unknown} value - The value.
 * @returns {number | null} The number, or null when the value isn't such text.
 */
function numberFromText(value) {
  if (typeof value !== 'string' || !value.trim()) return null

  /** The number the text reads as. */
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/**
 * Read Statumo's settings. This never throws: a setting of the wrong type counts as unset, so its
 * default applies, except that one that switches something off counts as off, since its default is on
 * and a value such as `"false"` or `"0"` means off. Each one is listed in `invalidSettings`.
 * @returns {Settings} The current settings.
 */
function readSettings() {
  /** Statumo's settings section, and the settings whose values were ignored. */
  const config = vscode.workspace.getConfiguration('statumo')
  const invalidSettings = []

  /**
   * Read one setting, giving the fallback when it's unset or its value can't be used.
   * @param {string} key - The key within the section.
   * @param {(value: unknown) => boolean} isValid - Whether a value can be used.
   * @param {unknown} fallback - The setting's default, which an unset or unusable value gives.
   * @param {object} [options] - How an unusable value reads.
   * @param {boolean} [options.isSwitch] - Whether the setting switches something off, so an unusable value gives `off`.
   * @param {unknown} [options.off] - The value that means off.
   * @returns {any} The value, the fallback, or off.
   */
  const read = (key, isValid, fallback, { isSwitch = false, off = false } = {}) => {
    /** The configured value. */
    const value = config.get(key)

    if (value === undefined) return fallback
    if (isValid(value)) return value

    invalidSettings.push({ key: `statumo.${key}`, isOff: isSwitch })
    return isSwitch ? off : fallback
  }

  /**
   * Read the Claude fetch interval, where text that reads as a number gives that number.
   * @returns {number} The interval in minutes, or 0 for never.
   */
  const readUsageRefreshMinutes = () => {
    /** The number the configured value reads as when it's text. */
    const fromText = numberFromText(config.get('claude.usageCheckInterval'))

    return fromText ?? read('claude.usageCheckInterval', isNumber, 15, { isSwitch: true, off: 0 })
  }

  /** The configured order, and the entries that name supported items. */
  const configuredOrder = read('statusBarOrder', Array.isArray, defaultStatusBarOrder)
  const listedItems = configuredOrder.filter(id => defaultStatusBarOrder.includes(id))

  /**
   * Read one tool's settings.
   * @param {'claude' | 'codex' | 'gemini'} id - The tool's settings key.
   * @returns {ToolSettings} The tool's settings.
   */
  const readTool = id => ({
    enabled: read(`${id}.enabled`, isBoolean, true, { isSwitch: true }),
    clickCommand: read(`${id}.statusBarClickCommand`, isString, defaultClickCommands[id]).trim(),
    statusBarLayout: read(`${id}.statusBarLayout`, isOneOf('standard', 'expanded'), 'standard'),
    statusBarLabel: read(`${id}.statusBarLabel`, isOneOf('icon', 'text', 'iconAndText'), 'text'),
  })

  /** Each tool's settings, the optional Antigravity executable and terminal source, and the folder settings. */
  const tools = { claude: readTool('claude'), codex: readTool('codex'), gemini: readTool('gemini') }
  const cliPath = read('gemini.executablePathOverride', isString, '').trim()
  const statusLineDirectory = read('gemini.statusLineHelperDirectory', isString, '').trim()
  const claudeDirectory = read('claude.configDirectoryOverride', isString, '')
  const codexDirectory = read('codex.homeDirectoryOverride', isString, '')

  if (tools.gemini.clickCommand === 'antigravity.panel.focus' && !vscode.extensions.getExtension('google.google-antigravity')) tools.gemini.clickCommand = ''

  return {
    warningThreshold: read('warningThreshold', isNumber, 25),
    errorThreshold: read('errorThreshold', isNumber, 10),
    timeFormat: read('timeFormat', isOneOf('12h', '24h'), '12h'),
    showTimeUntilReset: read('showTimeUntilReset', isBoolean, true),
    contextIdleHours: Math.max(0, read('contextIdleHours', isNumber, 4)),
    highlightWaitingChats: read('highlightWaitingChats', isBoolean, false),
    statusBarOrder: [...new Set([...listedItems, ...defaultStatusBarOrder])],
    claudeProfile: resolveClaudeProfile(claudeDirectory, process.env.CLAUDE_CONFIG_DIR),
    claudeUsageRefreshMinutes: readUsageRefreshMinutes(),
    claudeReadUsageResets: read('claude.fetchAvailableUsageResets', isBoolean, true, { isSwitch: true }),
    codexDirectory: resolveFolder(codexDirectory, process.env.CODEX_HOME, '.codex'),
    codexReadAppServer: read('codex.fetchLimitsFromAppServer', isBoolean, true, { isSwitch: true }),
    geminiCliPath: cliPath ? resolveFolder(cliPath, undefined, '') : null,
    geminiStatusLineDirectory: statusLineDirectory ? resolveFolder(statusLineDirectory, undefined, '') : null,
    geminiAutoFetch: read('gemini.fetchQuotaAutomatically', isBoolean, true, { isSwitch: true }),
    tools,
    invalidSettings,
  }
}

export { readSettings }
