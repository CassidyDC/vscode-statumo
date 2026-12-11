/**
 * Refresh loop.
 * @file Re-read every tool's usage and redraw its item on a timer and on demand, one pass at a time,
 * redrawing the last usage against the current clock when a read fails, keeping a failure to read
 * the settings or to draw an item from stopping the loop, timing each pass and each tool's read, and
 * logging each input's new failure by its name and reason code.
 */

import { keepUsage } from './usage/model.js'
import { createSourceTracker, readClock } from './usage/sources.js'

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
 * The last pass that read every tool.
 * @typedef {object} PassTiming
 * @property {Date} startedAt - When the pass began.
 * @property {number} durationMs - How long it took to read every tool and redraw its item, in milliseconds.
 */

/**
 * A running refresh loop.
 * @typedef {object} RefreshLoop
 * @property {(options?: { full?: boolean }) => Promise<void>} refresh - Re-reads every tool and redraws its item, folding overlapping calls into one more pass, and resolves once the items show what was asked for.
 * @property {(toolId: string) => ReadFailure | null} readFailure - Gives a tool's last read failure, or null once a read succeeds.
 * @property {(toolId: string, settings?: import('./settings.js').Settings) => import('./usage/sources.js').SourceState[]} sources - Lists what the tool last tried with each input: first its read as a whole, as `read`, then each input the tool reads.
 * @property {() => PassTiming | null} lastPass - Gives when the last pass that read the tools began and how long it took, or null before the first.
 * @property {(toolId: string) => import('./usage/model.js').ToolUsage | null} lastUsage - Gives the tool's last usage that a read gave, which a failed read redraws, or null when there's none, for the diagnostics report.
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
 * item is hidden. A throw while drawing is logged as a drawing failure, apart from read failures, and
 * hides the item. A pass that can't read the settings or the workspace folders is skipped, and the
 * next pass tries again. Each new failure, and each setting whose value was ignored, is logged once.
 * At the default levels the log names the tool or input and its reason code, never a failure's own
 * text, which can hold paths, and that text goes to the debug level.
 * @param {object} options - What to refresh, and where its inputs come from.
 * @param {import('./providers/index.js').Tool[]} options.tools - The tools.
 * @param {Map<string, import('./view/status-item.js').StatusItem>} options.items - Each tool's item, by tool id.
 * @param {() => import('./settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {() => string[]} options.readFolders - Reads the workspace folders' paths.
 * @param {{ warn: (message: string) => void, debug?: (message: string) => void }} options.log - Where failures and ignored settings are logged, with each failure's own text at the debug level.
 * @param {() => number} [options.clock] - Reads a clock that only moves forward, in milliseconds, which times each pass and each tool's read.
 * @returns {RefreshLoop} The loop.
 */
function startRefreshLoop({ tools, items, readSettings, readFolders, log, clock = readClock }) {
  /** The last read and drawing failure messages of each tool, by tool id. */
  const lastErrors = new Map()
  const lastDrawErrors = new Map()

  /** The settings whose ignored values were logged, and the last message of a pass that couldn't read its inputs. */
  const loggedSettings = new Set()
  let lastPassError = null

  /** Each tool's last usage, with the scope it was read for and when its read began, by tool id. */
  const kept = new Map()

  /** Each tool's last read failure, and when its last read that succeeded began, by tool id. */
  const failures = new Map()
  const succeededAt = new Map()

  /** The reason code each tool's input last failed with, as logged, by tool id and input name. */
  const loggedReasons = new Map()

  /** Each tool's read as a whole, as an input with its last attempt, how long it took, success, reading, and failure. */
  const reads = new Map(tools.map(tool => [tool.id, createSourceTracker(['read'])]))

  /**
   * The last pass that read the tools.
   * @type {PassTiming | null}
   */
  let lastPass = null

  /** The passes running, whether another was asked for meanwhile, whether the next pass reads in full, and whether the loop was disposed. */
  let running = null
  let isRefreshQueued = false
  let isFullQueued = false
  let isDisposed = false

  /**
   * List what a tool last tried with each input: its read as a whole, as `read`, then each input the tool reads.
   * @param {import('./providers/index.js').Tool} tool - The tool.
   * @param {import('./settings.js').Settings} settings - The settings that say which inputs are switched off.
   * @returns {import('./usage/sources.js').SourceState[]} Each input's state.
   */
  function toolSources(tool, settings) {
    return [...reads.get(tool.id).list(), ...(tool.sources?.(settings) ?? [])]
  }

  /**
   * Log each of a tool's inputs whose last attempt newly failed, once for each new reason, by the
   * input's name and the reason code. An input a setting switched off isn't failing, and the read as
   * a whole has its own line.
   * @param {import('./providers/index.js').Tool} tool - The tool.
   * @param {readonly import('./usage/sources.js').SourceState[]} sources - What the tool last tried with each input.
   * @returns {void}
   */
  function logInputFailures(tool, sources) {
    for (const state of sources) {
      if (state.id === 'read') continue

      /** The input's key, and the reason it fails with now. */
      const key = `${tool.id}.${state.id}`
      const reason = state.isOff ? null : state.reason

      if (reason && loggedReasons.get(key) !== reason) log.warn(`${tool.name} input ${state.id} failed: ${reason}.`)

      if (reason) loggedReasons.set(key, reason)
      else loggedReasons.delete(key)
    }
  }

  /**
   * Draw a tool's item with its sources, or hide it and log a new drawing failure message once when
   * preparing the usage, listing the sources, or drawing it throws. Each input's new failure is logged
   * once too.
   * @param {import('./providers/index.js').Tool} tool - The tool.
   * @param {import('./view/status-item.js').StatusItem} item - The tool's item.
   * @param {() => import('./usage/model.js').ToolUsage | null} prepare - Gives the usage to draw.
   * @param {import('./settings.js').Settings} settings - The current settings.
   * @param {Date} now - The current time.
   * @returns {void}
   */
  function draw(tool, item, prepare, settings, now) {
    try {
      /** What the tool last tried with each input. */
      const sources = toolSources(tool, settings)

      logInputFailures(tool, sources)
      item.render(prepare(), settings, now, sources)
      lastDrawErrors.delete(tool.id)
    } catch (error) {
      /** The failure's message. */
      const message = error instanceof Error ? error.message : String(error)

      if (lastDrawErrors.get(tool.id) !== message) {
        log.warn(`Couldn't draw ${tool.name} usage: unexpected.`)
        log.debug?.(`Couldn't draw ${tool.name} usage: ${message}`)
      }

      lastDrawErrors.set(tool.id, message)
      item.hide()
    }
  }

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
    /** The tool's item. */
    const item = items.get(tool.id)

    if (!settings.tools[tool.id].enabled) {
      item.hide()
      return
    }

    /** What the tool's read depends on, its usage, and when its read began on the loop's clock. */
    let scope = null
    let usage
    const startedAt = clock()

    try {
      scope = tool.scope?.(settings, folders) ?? null
      usage = await tool.read(settings, folders, now, { full })
    } catch (error) {
      /** The failure's message. */
      const message = error instanceof Error ? error.message : String(error)

      if (lastErrors.get(tool.id) !== message) {
        log.warn(`Couldn't read ${tool.name} usage: unexpected.`)
        log.debug?.(`Couldn't read ${tool.name} usage: ${message}`)
      }

      lastErrors.set(tool.id, message)
      failures.set(tool.id, { reason: 'unexpected', attemptedAt: now, succeededAt: succeededAt.get(tool.id) ?? null })
      reads.get(tool.id)?.record('read', now, { reason: 'unexpected', durationMs: clock() - startedAt })

      if (isDisposed) return

      /** The last usage, when it was read for the same folders and profile. */
      const last = kept.get(tool.id)

      if (!last || last.scope !== scope) {
        kept.delete(tool.id)
        item.hide()
        return
      }

      draw(tool, item, () => keepUsage(tool.age ? tool.age(last.usage, now) : last.usage, last.readAt), settings, now)

      return
    }

    /** How long the read took. */
    const durationMs = clock() - startedAt

    // A read that finishes after the loop was disposed draws nothing, since the item is gone.
    if (isDisposed) return

    // A read with nothing to show clears what was kept, so a later failure can't bring it back.
    if (usage) kept.set(tool.id, { usage, scope, readAt: now })
    else kept.delete(tool.id)

    lastErrors.delete(tool.id)
    failures.delete(tool.id)
    succeededAt.set(tool.id, now)
    reads.get(tool.id)?.record('read', now, { hasReading: Boolean(usage), durationMs })
    draw(tool, item, () => usage, settings, now)
  }

  /**
   * Read the settings and workspace folders a pass reads with, logging each newly ignored setting
   * once, or log a new failure message once when either read throws.
   * @returns {{ settings: import('./settings.js').Settings, folders: string[] } | null} What the pass reads with, or null to skip it.
   */
  function readPassInputs() {
    try {
      /** The settings and the workspace folders' paths. */
      const settings = readSettings()
      const folders = readFolders()

      /** The settings whose values were ignored. */
      const ignored = settings.invalidSettings ?? []

      for (const { key, isOff } of ignored) {
        if (!loggedSettings.has(key)) log.warn(`Statumo can't use the value of ${key}, so it ${isOff ? 'treats the setting as off' : 'uses the setting\'s default'}.`)
      }

      // A setting fixed and later broken again is logged again.
      loggedSettings.clear()

      for (const { key } of ignored) loggedSettings.add(key)

      lastPassError = null

      return { settings, folders }
    } catch (error) {
      /** The failure's message. */
      const message = error instanceof Error ? error.message : String(error)

      if (lastPassError !== message) {
        log.warn('Couldn\'t read the settings or the workspace folders, so the items weren\'t refreshed.')
        log.debug?.(`Couldn't read the settings or the workspace folders: ${message}`)
      }

      lastPassError = message

      return null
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

    /** The passes, which may finish without waiting when a pass can't read its settings. */
    const passes = (async () => {
      do {
        isRefreshQueued = false

        /** Whether this pass reads in full, and the settings, workspace folders, and time it reads with. */
        const isFull = isFullQueued
        const inputs = readPassInputs()
        const now = new Date()

        isFullQueued = false

        if (inputs) {
          /** When the pass began on the loop's clock. */
          const startedAt = clock()

          await Promise.all(tools.map(tool => refreshTool(tool, inputs.settings, inputs.folders, now, isFull)))
          lastPass = { startedAt: now, durationMs: clock() - startedAt }
        }
      } while (isRefreshQueued && !isDisposed)
    })()

    // Clear the running passes once they settle, after they're stored, even when they finish at once.
    running = passes.finally(() => {
      running = null
    })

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
     * List what a tool last tried with each input: its read as a whole, which carries `unexpected`
     * after a read rejects, then each input the tool reads.
     * @param {string} toolId - The tool's id.
     * @param {import('./settings.js').Settings} [settings] - The settings that say which inputs are switched off.
     * @returns {import('./usage/sources.js').SourceState[]} Each input's state, or none for a tool the loop doesn't refresh.
     */
    sources: (toolId, settings = readSettings()) => {
      /** The tool. */
      const tool = tools.find(candidate => candidate.id === toolId)

      return tool ? toolSources(tool, settings) : []
    },

    /**
     * Give when the last pass that read the tools began and how long it took.
     * @returns {PassTiming | null} The pass, or null before the first.
     */
    lastPass: () => lastPass && { ...lastPass },

    /**
     * Give a tool's last usage that a read gave, which a failed read redraws while the folders and
     * the tool's profile are unchanged.
     * @param {string} toolId - The tool's id.
     * @returns {import('./usage/model.js').ToolUsage | null} The usage, or null when the last read gave nothing or none has.
     */
    lastUsage: toolId => kept.get(toolId)?.usage ?? null,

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
