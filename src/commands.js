/**
 * Command ids.
 * @file Name the commands Statumo contributes, which ones each tool's hover may run, and which one fetches each tool's usage.
 */

/**
 * The ids of the commands Statumo contributes.
 * @type {{ refresh: string, useCodexReset: string, fetchClaudeUsage: string, fetchCodexUsage: string, installClaudeMod: string, collapseItem: string, expandItem: string, showCollapsedItems: string }}
 */
const commandIds = {
  refresh: 'statumo.refresh',
  useCodexReset: 'statumo.useCodexReset',
  fetchClaudeUsage: 'statumo.fetchClaudeUsage',
  fetchCodexUsage: 'statumo.fetchCodexUsage',
  installClaudeMod: 'statumo.installClaudeMod',
  collapseItem: 'statumo.collapseItem',
  expandItem: 'statumo.expandItem',
  showCollapsedItems: 'statumo.showCollapsedItems',
}

/**
 * The command that fetches each tool's usage now, which the refresh icon on its hover's title runs.
 * @type {Record<'claude' | 'codex', string>}
 */
const fetchUsageCommandIds = { claude: commandIds.fetchClaudeUsage, codex: commandIds.fetchCodexUsage }

/**
 * The commands a hover's links may run.
 * @type {string[]}
 */
const hoverCommandIds = [commandIds.useCodexReset, commandIds.fetchClaudeUsage, commandIds.fetchCodexUsage, commandIds.collapseItem, commandIds.expandItem]
export { commandIds, fetchUsageCommandIds, hoverCommandIds }
