/**
 * Collapsed item state.
 * @file Remember which tools' items are collapsed to their logo until a full limit resets, shared by every window.
 */

import path from 'node:path'
import { createCachedJson } from '../files/cached-json.js'
import { writeJsonAtomically } from '../files/files.js'
import { collapseWindows, isStillCollapsed } from '../usage/collapse.js'

/**
 * Until when a tool's item is collapsed, and which limit it waits on.
 * @typedef {object} CollapsedState
 * @property {Date} until - When the item expands again.
 * @property {import('../usage/collapse.js').CollapseWindow} window - The limit whose reset expands it.
 */

/**
 * The value stored for a tool that is collapsed.
 * @typedef {{ resetsAt: number, window?: import('../usage/collapse.js').CollapseWindow }} CollapseEntry
 */

/**
 * Create the store of collapsed items, shared by windows in a VS Code profile.
 * @param {object} options - Where the state lives, and which tools there are.
 * @param {string} options.storageDirectory - The extension's global storage folder.
 * @param {import('vscode').Memento} options.globalState - The store used by earlier versions.
 * @param {() => boolean} [options.isFocused] - Whether this window can clear a collapse based on its usage reading.
 * @param {readonly string[]} options.toolIds - The tools' ids.
 * @returns {{ collapse: (toolId: unknown, resetsAt: unknown, window: unknown, now?: Date) => Promise<CollapsedState | null>, expand: (toolId: unknown) => Promise<void>, expandAll: () => Promise<void>, collapsedState: (toolId: string, usage: import('../usage/model.js').ToolUsage | null, now: Date) => Promise<CollapsedState | null> }} The store.
 */
function createCollapsedItems({ storageDirectory, globalState, toolIds, isFocused = () => true }) {
  /**
   * Read a tool's explicit state, where null records an expansion and prevents fallback to old state.
   * @param {unknown} value - The saved state.
   * @returns {CollapseEntry | null | undefined} The state, or undefined when invalid.
   */
  const convert = value => value === null || Number.isFinite(value?.resetsAt) ? value : undefined

  /** The reader and the last write queued in this window. */
  const reader = createCachedJson(convert)
  let lastWrite = Promise.resolve()

  /**
   * Find the file for a known tool.
   * @param {string} toolId - The tool's id.
   * @returns {string} The file's path.
   */
  const file = toolId => path.join(storageDirectory, `collapsed-${toolId}.json`)

  /**
   * Read the current visibility, falling back to old global state until the first write.
   * @param {string} toolId - The tool's id.
   * @returns {Promise<CollapseEntry | null>} The saved collapse.
   */
  async function read(toolId) {
    /** The file's reading, including an explicitly expanded state. */
    const saved = await reader.read(file(toolId))
    return saved ? saved.value : globalState.get(`statumo.collapsedUntil.${toolId}`, null)
  }

  /**
   * Save a new visibility choice after this window's earlier writes.
   * @param {string} toolId - The tool's id.
   * @param {CollapseEntry | null} value - The collapse, or null to expand.
   * @param {CollapseEntry} [expected] - Clear only if the same collapse is still current and the window has focus.
   * @returns {Promise<void>} Resolves once the choice is available to other windows.
   */
  function write(toolId, value, expected) {
    /** The write queued after earlier ones. */
    const next = lastWrite.then(async () => {
      if (expected) {
        /** The current collapse, which may have changed since it was drawn. */
        const current = await read(toolId)

        if (!isFocused() || current?.resetsAt !== expected.resetsAt || current?.window !== expected.window) return
      }

      await writeJsonAtomically(file(toolId), value)
    })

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
    if (typeof toolId === 'string' && toolIds.includes(toolId)) await write(toolId, null)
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
   * @returns {Promise<CollapsedState | null>} Until when the item is collapsed, or null when it isn't.
   */
  async function collapsedState(toolId, usage, now) {
    if (!toolIds.includes(toolId)) return null

    /** The stored collapse. */
    const entry = await read(toolId)

    if (!entry) return null

    /** Only the focused window can end a collapse early, since background readings can trail it. */
    const limits = isFocused() ? usage?.limits ?? {} : {}

    if (isStillCollapsed(entry, limits, now)) return { until: new Date(entry.resetsAt), window: entry.window ?? 'fiveHour' }

    if (isFocused()) await write(toolId, null, entry)

    return null
  }

  return { collapse, expand, expandAll, collapsedState }
}

export { createCollapsedItems }
