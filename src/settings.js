/**
 * Statumo settings.
 * @file Read Statumo's settings and resolve each provider's local paths.
 */

import * as vscode from 'vscode'
import { resolveFolder } from './files/paths.js'
import { resolveClaudeProfile } from './providers/claude/profile.js'

/**
 * The default left-to-right order of ChatGPT, Claude, and Gemini.
 * @type {readonly ('codex' | 'claude' | 'gemini')[]}
 */
const defaultStatusBarOrder = ['codex', 'claude', 'gemini']

/**
 * One tool's settings.
 * @typedef {object} ToolSettings
 * @property {boolean} enabled - Whether the tool's item shows.
 * @property {string} clickCommand - The command a click on the item runs, or empty for none.
 * @property {'standard' | 'compact'} statusBarLayout - How the item shows usage.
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
 * @property {('codex' | 'claude' | 'gemini')[]} statusBarOrder - The left-to-right order of the usage items.
 * @property {import('./providers/claude/profile.js').ClaudeProfile} claudeProfile - The Claude config folder, and whether Claude Code finds it through `CLAUDE_CONFIG_DIR`.
 * @property {number} claudeUsageRefreshMinutes - How often Claude Code is asked to fetch its usage, in minutes, or 0 for never.
 * @property {string} codexDirectory - The Codex home folder.
 * @property {string | null} geminiCliPath - The optional Antigravity CLI executable.
 * @property {string | null} geminiStatusLineDirectory - The opt-in status-line source, when selected.
 * @property {boolean} geminiAutoFetch - Whether to refresh Antigravity CLI quota while focused.
 * @property {Record<'claude' | 'codex' | 'gemini', ToolSettings>} tools - Each tool's settings.
 */

/**
 * Read Statumo's settings.
 * @returns {Settings} The current settings.
 */
function readSettings() {
  /** Statumo's settings section. */
  const config = vscode.workspace.getConfiguration('statumo')

  /** The configured order and the entries that name supported items. */
  const configuredOrder = config.get('statusBarOrder')
  const listedItems = Array.isArray(configuredOrder) ? configuredOrder.filter(id => defaultStatusBarOrder.includes(id)) : []

  /**
   * Read one tool's settings.
   * @param {'claude' | 'codex' | 'gemini'} id - The tool's settings key.
   * @returns {ToolSettings} The tool's settings.
   */
  const readTool = id => {
    /** The configured provider label, checked against the supported styles. */
    const label = config.get(`${id}.statusBarLabel`)

    return {
      enabled: config.get(`${id}.enabled`, true),
      clickCommand: String(config.get(`${id}.clickCommand`, '') ?? '').trim(),
      statusBarLayout: config.get(`${id}.statusBarLayout`) === 'compact' ? 'compact' : 'standard',
      statusBarLabel: label === 'text' || label === 'iconAndText' ? label : 'icon',
    }
  }

  /** The Gemini item settings and the optional executable and terminal source. */
  const gemini = readTool('gemini')
  const cliPath = String(config.get('gemini.cliPath', '') ?? '').trim()
  const statusLineDirectory = String(config.get('gemini.statusLineDirectory', '') ?? '').trim()

  if (gemini.clickCommand === 'antigravity.panel.focus' && !vscode.extensions.getExtension('google.google-antigravity')) gemini.clickCommand = ''

  return {
    warningThreshold: config.get('warningThreshold', 25),
    errorThreshold: config.get('errorThreshold', 10),
    timeFormat: config.get('timeFormat') === '24h' ? '24h' : '12h',
    showTimeUntilReset: config.get('showTimeUntilReset', true) === true,
    contextIdleHours: Math.max(0, Number(config.get('contextIdleHours', 4)) || 0),
    highlightWaitingChats: config.get('highlightWaitingChats', false) === true,
    statusBarOrder: [...new Set([...listedItems, ...defaultStatusBarOrder])],
    claudeProfile: resolveClaudeProfile(config.get('claude.configDirectory'), process.env.CLAUDE_CONFIG_DIR),
    claudeUsageRefreshMinutes: Number(config.get('claude.usageRefreshMinutes', 15)) || 0,
    codexDirectory: resolveFolder(config.get('codex.homeDirectory'), process.env.CODEX_HOME, '.codex'),
    geminiCliPath: cliPath ? resolveFolder(cliPath, undefined, '') : null,
    geminiStatusLineDirectory: statusLineDirectory ? resolveFolder(statusLineDirectory, undefined, '') : null,
    geminiAutoFetch: config.get('gemini.autoFetch', true),
    tools: { claude: readTool('claude'), codex: readTool('codex'), gemini },
  }
}

export { readSettings }
