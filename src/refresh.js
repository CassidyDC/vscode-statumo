/**
 * Refresh loop.
 * @file Re-read every tool's usage and redraw its item on a timer and on demand, one pass at a time.
 */

/**
 * How often the items re-read usage, in milliseconds.
 * @type {number}
 */
const refreshIntervalMs = 3000

/**
 * A running refresh loop.
 * @typedef {object} RefreshLoop
 * @property {(options?: { full?: boolean }) => Promise<void>} refresh - Re-reads every tool and redraws its item, folding overlapping calls into one more pass, and resolves once the items show what was asked for.
 * @property {() => void} dispose - Stops the timer and any pass that's running, so nothing is redrawn afterward.
 */

/**
 * Start refreshing the items every few seconds while the window has focus.
 *
 * A refresh asked for while one runs waits and runs once after it, however many were asked for, and
 * each call resolves once that pass is done.
 * A tool whose read fails keeps its last drawing, and each new failure message is logged once.
 * @param {object} options - What to refresh, and where its inputs come from.
 * @param {import('./providers/index.js').Tool[]} options.tools - The tools.
 * @param {Map<string, import('./view/status-item.js').StatusItem>} options.items - Each tool's item, by tool id.
 * @param {() => import('./settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {() => string[]} options.readFolders - Reads the workspace folders' paths.
 * @param {() => boolean} options.isFocused - Whether the window has focus; timer passes are skipped without it, unless an item is animating.
 * @param {{ warn: (message: string) => void }} options.log - Where read failures are logged.
 * @param {(toolId: string, usage: import('./usage/model.js').ToolUsage | null, now: Date) => import('./host/collapsed-items.js').CollapsedState | null} [options.collapsedState] - Until when a tool's item is collapsed to its logo, and which limit it waits on, or null while it isn't.
 * @returns {RefreshLoop} The loop.
 */
function startRefreshLoop({ tools, items, readSettings, readFolders, isFocused, log, collapsedState = () => null }) {
  /** The last failure message of each tool, by tool id. */
  const lastErrors = new Map()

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
   * @returns {Promise<void>} Resolves once the item is redrawn or the failure logged.
   */
  async function refreshTool(tool, settings, folders, now, full) {
    /** The tool's item. */
    const item = items.get(tool.id)

    if (!settings.tools[tool.id].enabled) {
      item.hide()
      return
    }

    try {
      /** The tool's usage. */
      const usage = await tool.read(settings, folders, now, { full })

      // A read that finishes after the loop was disposed draws nothing, since the item is gone.
      if (isDisposed) return

      item.render(usage, settings, now, { collapsed: collapsedState(tool.id, usage, now) })
      lastErrors.delete(tool.id)
    } catch (error) {
      /** The failure's message. */
      const message = error instanceof Error ? error.message : String(error)
      if (lastErrors.get(tool.id) !== message) log.warn(`Couldn't read ${tool.name} usage: ${message}`)
      lastErrors.set(tool.id, message)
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

  /**
   * Whether any item is animating its logo, which needs passes to go on so it stops once the session goes idle.
   * @returns {boolean} True while an item animates.
   */
  const isAnimating = () => [...items.values()].some(item => item.isAnimating?.())

  /** The refresh timer, which skips passes while another window has focus, unless an item is animating. */
  const timer = setInterval(() => {
    if (isFocused() || isAnimating()) void refresh({ full: false })
  }, refreshIntervalMs)

  return {
    refresh,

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
