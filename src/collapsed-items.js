/**
 * Collapsed item state.
 * @file Remember which tools' items are collapsed to their logo until their 5-hour limit resets, shared by every window.
 */

import { isStillCollapsed } from './usage/collapse.js'

/**
 * The global state key that records until when a tool's item is collapsed.
 * @param {string} toolId - The tool's id.
 * @returns {string} The key.
 */
function stateKey(toolId) {
  return `statumo.collapsedUntil.${toolId}`
}

/**
 * Create the store of collapsed items, kept in global state so every window collapses an item, since
 * the limit belongs to the account.
 * @param {object} options - Where the state lives, and which tools there are.
 * @param {import('vscode').Memento} options.globalState - The extension's global state.
 * @param {readonly string[]} options.toolIds - The tools' ids.
 * @returns {{ collapse: (toolId: unknown, resetsAt: unknown, now?: Date) => Promise<Date | null>, expand: (toolId: unknown) => Promise<void>, expandAll: () => Promise<void>, collapsedUntil: (toolId: string, usage: import('./usage/model.js').ToolUsage | null, now: Date) => Date | null }} The store.
 */
function createCollapsedItems({ globalState, toolIds }) {
  /**
   * Collapse a tool's item until a reset time, ignoring an unknown tool or a time that isn't in the future.
   * @param {unknown} toolId - The tool's id, as a hover link gives it.
   * @param {unknown} resetsAt - When the 5-hour limit resets, in epoch milliseconds.
   * @param {Date} [now] - The current time.
   * @returns {Promise<Date | null>} When the item expands again, or null when nothing was collapsed.
   */
  async function collapse(toolId, resetsAt, now = new Date()) {
    if (typeof toolId !== 'string' || !toolIds.includes(toolId)) return null

    if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= now.getTime()) return null

    await globalState.update(stateKey(toolId), { resetsAt })

    return new Date(resetsAt)
  }

  /**
   * Expand a tool's item.
   * @param {unknown} toolId - The tool's id, as a hover link gives it.
   * @returns {Promise<void>} Resolves once the state is saved.
   */
  async function expand(toolId) {
    if (typeof toolId === 'string' && toolIds.includes(toolId)) await globalState.update(stateKey(toolId), undefined)
  }

  /**
   * Expand every tool's item.
   * @returns {Promise<void>} Resolves once the state is saved.
   */
  async function expandAll() {
    await Promise.all(toolIds.map(expand))
  }

  /**
   * Tell until when a tool's item stays collapsed, forgetting a collapse that has ended.
   * @param {string} toolId - The tool's id.
   * @param {import('./usage/model.js').ToolUsage | null} usage - The tool's latest usage.
   * @param {Date} now - The current time.
   * @returns {Date | null} When the item expands, or null when it isn't collapsed.
   */
  function collapsedUntil(toolId, usage, now) {
    /** The stored collapse. */
    const entry = globalState.get(stateKey(toolId))

    if (!entry) return null

    if (isStillCollapsed(entry, usage?.limits.fiveHour ?? null, now)) return new Date(entry.resetsAt)

    void expand(toolId)

    return null
  }

  return { collapse, expand, expandAll, collapsedUntil }
}

export { createCollapsedItems }
