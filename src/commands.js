/**
 * Command ids.
 * @file Name the commands Statumo contributes, which ones each tool's hover may run, and which one fetches each tool's usage.
 */

/**
 * The ids of the commands Statumo contributes.
 * @type {{ openSettings: string, refresh: string, useCodexReset: string, fetchClaudeUsage: string, fetchCodexUsage: string, fetchGeminiUsage: string, installClaudeMod: string, removeClaudeMod: string, setUpLaunchers: string, showDiagnostics: string, reportIssue: string }}
 */
const commandIds = {
  openSettings: 'statumo.openSettings',
  refresh: 'statumo.refresh',
  useCodexReset: 'statumo.useCodexReset',
  fetchClaudeUsage: 'statumo.fetchClaudeUsage',
  fetchCodexUsage: 'statumo.fetchCodexUsage',
  fetchGeminiUsage: 'statumo.fetchGeminiUsage',
  installClaudeMod: 'statumo.installClaudeMod',
  removeClaudeMod: 'statumo.removeClaudeMod',
  setUpLaunchers: 'statumo.setUpLaunchers',
  showDiagnostics: 'statumo.showDiagnostics',
  reportIssue: 'statumo.reportIssue',
}

/**
 * The command that fetches each tool's usage now, which the refresh icon on its hover's title runs.
 * @type {Record<'claude' | 'codex' | 'gemini', string>}
 */
const fetchUsageCommandIds = { claude: commandIds.fetchClaudeUsage, codex: commandIds.fetchCodexUsage, gemini: commandIds.fetchGeminiUsage }

/**
 * The commands a hover's links may run.
 * @type {string[]}
 */
const hoverCommandIds = [commandIds.useCodexReset, commandIds.fetchClaudeUsage, commandIds.fetchCodexUsage, commandIds.fetchGeminiUsage, commandIds.showDiagnostics]
export { commandIds, fetchUsageCommandIds, hoverCommandIds }
