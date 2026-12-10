/**
 * Refresh loop.
 * @file Re-read every tool's usage and redraw its item on a timer and on demand, one pass at a time,
 * redrawing the last usage against the current clock when a read fails.
 */

import { keepUsage } from './usage/model.js'

/**
 * How often the items re-read usage, in milliseconds.
 * @type {number}
 */
const refreshIntervalMs = 3000

/**
 * A tool's read that rejected, kept until a read succeeds.
 * @typedef {object} ReadFailure
 * @property {import('./usage/reasons.js').ReasonCode} reason - Why the read failed: `unexpected`, since the readers handle every failure they plan for.
 * @property {Date} attemptedAt - When the read that failed began.
 * @property {Date | null} succeededAt - When the last read that succeeded began, or null when none has.
 */

/**
 * A running refresh loop.
 * @typedef {object} RefreshLoop
 * @property {(options?: { full?: boolean }) => Promise<void>} refresh - Re-reads every tool and redraws its item, folding overlapping calls into one more pass, and resolves once the items show what was asked for.
 * @property {(toolId: string) => ReadFailure | null} readFailure - Gives a tool's last read failure, or null once a read succeeds.
 * @property {() => void} dispose - Stops the timer and any pass that's running, so nothing is redrawn afterward.
 */

/**
 * Start refreshing the items every few seconds in every window.
 *
 * A refresh asked for while one runs waits and runs once after it, however many were asked for, and
 * each call resolves once that pass is done.
 * When a tool's read rejects, its last usage is redrawn with the current settings and clock, as long
 * as the workspace folders and the tool's profile are unchanged, with its limits marked as kept, so
 * waits, working chats, idle context, and limits past their reset expire as they would. Otherwise the
 * item is hidden. Each new failure message is logged once.
 * @param {object} options - What to refresh, and where its inputs come from.
 * @param {import('./providers/index.js').Tool[]} options.tools - The tools.
 * @param {Map<string, import('./view/status-item.js').StatusItem>} options.items - Each tool's item, by tool id.
 * @param {() => import('./settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {() => string[]} options.readFolders - Reads the workspace folders' paths.
 * @param {{ warn: (message: string) => void }} options.log - Where read failures are logged.
 * @returns {RefreshLoop} The loop.
 */
function startRefreshLoop({ tools, items, readSettings, readFolders, log }) {
  /** The last failure message of each tool, by tool id. */
  const lastErrors = new Map()

  /** Each tool's last usage, with the scope it was read for and when its read began, by tool id. */
  const kept = new Map()

  /** Each tool's last read failure, and when its last read that succeeded began, by tool id. */
  const failures = new Map()
  const succeededAt = new Map()

  /** The passes running, whether another was asked for meanwhile, whether the next pass reads in full, and whether the loop was disposed. */
  let running = null
  let isRefreshQueued = false
  let isFullQueued = false
  let isDisposed = false

  /**
   * Read one tool's usage and redraw its item, logging a new failure message once.
   * @param {import('./providers/index.js').Tool} tool - The tool.
   * @param {import('./settings.js').Settings} settings - The current settings.
   * @param {string[]} folders - The workspace folders' paths.
   * @param {Date} now - The current time.
   * @param {boolean} full - Whether the tool checks every file, not only the ones likely to have changed.
   * @returns {Promise<void>} Resolves once the item is redrawn or hidden, and the failure logged.
   */
  async function refreshTool(tool, settings, folders, now, full) {
    /** The tool's item, and what its read depends on. */
    const item = items.get(tool.id)
    const scope = tool.scope?.(settings, folders) ?? null

    if (!settings.tools[tool.id].enabled) {
      item.hide()
      return
    }

    try {
      /** The tool's usage. */
      const usage = await tool.read(settings, folders, now, { full })

      // A read that finishes after the loop was disposed draws nothing, since the item is gone.
      if (isDisposed) return

      // A read with nothing to show clears what was kept, so a later failure can't bring it back.
      if (usage) kept.set(tool.id, { usage, scope, readAt: now })
      else kept.delete(tool.id)

      item.render(usage, settings, now)
      lastErrors.delete(tool.id)
      failures.delete(tool.id)
      succeededAt.set(tool.id, now)
    } catch (error) {
      /** The failure's message. */
      const message = error instanceof Error ? error.message : String(error)

      if (lastErrors.get(tool.id) !== message) log.warn(`Couldn't read ${tool.name} usage: ${message}`)

      lastErrors.set(tool.id, message)
      failures.set(tool.id, { reason: 'unexpected', attemptedAt: now, succeededAt: succeededAt.get(tool.id) ?? null })

      if (isDisposed) return

      /** The last usage, when it was read for the same folders and profile. */
      const last = kept.get(tool.id)

      if (!last || last.scope !== scope) {
        kept.delete(tool.id)
        item.hide()
        return
      }

      try {
        item.render(keepUsage(tool.age ? tool.age(last.usage, now) : last.usage, last.readAt), settings, now)
      } catch {
        // A kept usage that can't be drawn hides the item, since the read's failure is already logged.
        item.hide()
      }
    }
  }

  /**
   * Re-read every tool's usage and redraw its item, folding overlapping calls into one more pass.
   * @param {object} [options] - How thoroughly to read.
   * @param {boolean} [options.full] - Whether the tools check every file, such as when the window gets focus.
   * @returns {Promise<void>} Resolves once the items are redrawn, including the pass a call made while one ran asked for.
   */
  function refresh({ full = false } = {}) {
    if (isDisposed) return Promise.resolve()

    if (full) isFullQueued = true

    if (running) {
      isRefreshQueued = true
      return running
    }

    running = (async () => {
      try {
        do {
          isRefreshQueued = false

          /** Whether this pass reads in full, and the settings, workspace folders, and time it reads with. */
          const isFull = isFullQueued
          const settings = readSettings()
          const folders = readFolders()
          const now = new Date()

          isFullQueued = false

          await Promise.all(tools.map(tool => refreshTool(tool, settings, folders, now, isFull)))
        } while (isRefreshQueued && !isDisposed)
      } finally {
        running = null
      }
    })()

    return running
  }

  /** The timer that keeps usage and visibility current even while the window is inactive. */
  const timer = setInterval(() => void refresh(), refreshIntervalMs)

  return {
    refresh,

    /**
     * Give a tool's last read failure.
     * @param {string} toolId - The tool's id.
     * @returns {ReadFailure | null} The failure, or null when the last read succeeded or none ran.
     */
    readFailure: toolId => failures.get(toolId) ?? null,

    /**
     * Stop the refresh timer, and keep a pass that's running from drawing.
     * @returns {void}
     */
    dispose: () => {
      isDisposed = true
      clearInterval(timer)
    },
  }
}

export { refreshIntervalMs, startRefreshLoop }
