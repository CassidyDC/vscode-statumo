/**
 * Collapsed item state.
 * @file Remember which tools' items are collapsed to their logo until a full limit resets, shared by every window.
 */

import { collapseWindows, isStillCollapsed } from '../usage/collapse.js'

/**
 * Until when a tool's item is collapsed, and which limit it waits on.
 * @typedef {object} CollapsedState
 * @property {Date} until - When the item expands again.
 * @property {import('../usage/collapse.js').CollapseWindow} window - The limit whose reset expands it.
 */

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
 * @returns {{ collapse: (toolId: unknown, resetsAt: unknown, window: unknown, now?: Date) => Promise<CollapsedState | null>, expand: (toolId: unknown) => Promise<void>, expandAll: () => Promise<void>, collapsedState: (toolId: string, usage: import('../usage/model.js').ToolUsage | null, now: Date) => CollapsedState | null }} The store.
 */
function createCollapsedItems({ globalState, toolIds }) {
  /**
   * The last write to global state, which the next one waits for.
   * @type {Promise<void>}
   */
  let lastWrite = Promise.resolve()

  /**
   * Save a tool's collapse, or clear it, once every earlier write is saved.
   *
   * VS Code's global state replaces what an extension wrote but hasn't saved yet with the saved value
   * each time an earlier write is saved, so writes that overlap, such as a collapse made while a
   * refresh is clearing another tool's ended one, can lose the later write.
   * @param {string} toolId - The tool's id.
   * @param {{ resetsAt: number, window: string } | undefined} value - The collapse, or undefined to clear it.
   * @returns {Promise<void>} Resolves once this write is saved.
   */
  function write(toolId, value) {
    /** This write, after the earlier ones. */
    const next = lastWrite.then(() => globalState.update(stateKey(toolId), value))

    lastWrite = next.catch(() => {})

    return next
  }

  /**
   * Collapse a tool's item until a limit resets, ignoring an unknown tool or limit, or a time that isn't in the future.
   * @param {unknown} toolId - The tool's id, as a hover link gives it.
   * @param {unknown} resetsAt - When the limit resets, in epoch milliseconds.
   * @param {unknown} window - The limit, `fiveHour` or `sevenDay`.
   * @param {Date} [now] - The current time.
   * @returns {Promise<CollapsedState | null>} Until when the item is collapsed, or null when nothing was collapsed.
   */
  async function collapse(toolId, resetsAt, window, now = new Date()) {
    if (typeof toolId !== 'string' || !toolIds.includes(toolId)) return null

    if (typeof window !== 'string' || !collapseWindows.includes(window)) return null

    if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= now.getTime()) return null

    await write(toolId, { resetsAt, window })

    return { until: new Date(resetsAt), window }
  }

  /**
   * Expand a tool's item.
   * @param {unknown} toolId - The tool's id, as a hover link gives it.
   * @returns {Promise<void>} Resolves once the state is saved.
   */
  async function expand(toolId) {
    if (typeof toolId === 'string' && toolIds.includes(toolId)) await write(toolId, undefined)
  }

  /**
   * Expand every tool's item.
   * @returns {Promise<void>} Resolves once the state is saved.
   */
  async function expandAll() {
    await Promise.all(toolIds.map(expand))
  }

  /**
   * Tell until when a tool's item stays collapsed, and which limit it waits on, forgetting a collapse that has ended.
   * @param {string} toolId - The tool's id.
   * @param {import('../usage/model.js').ToolUsage | null} usage - The tool's latest usage.
   * @param {Date} now - The current time.
   * @returns {CollapsedState | null} Until when the item is collapsed, or null when it isn't.
   */
  function collapsedState(toolId, usage, now) {
    /** The stored collapse. */
    const entry = globalState.get(stateKey(toolId))

    if (!entry) return null

    if (isStillCollapsed(entry, usage?.limits ?? {}, now)) return { until: new Date(entry.resetsAt), window: entry.window ?? 'fiveHour' }

    void expand(toolId)

    return null
  }

  return { collapse, expand, expandAll, collapsedState }
}

export { createCollapsedItems }
