/**
 * Saved waits.
 * @file Keep each source's failures in a row and next automatic attempt, and a provider's request to hold off, in global state for each machine and folder, so every window and a reload wait too.
 */

import { machineKey } from './machine.js'

/**
 * The global state key of the saved waits, followed by a dot and the machine key for this machine
 * and the folder they belong to, such as the Claude config folder.
 * @type {string}
 */
const waitsKey = 'statumo.waits'

/**
 * What's saved for one machine and folder.
 * @typedef {object} SavedWaits
 * @property {Record<string, import('../usage/backoff.js').Backoff>} sources - Each waiting source's failures in a row and next attempt, by its input's name.
 * @property {number | null} holdUntil - When a provider's request to hold off every automatic attempt ends, in epoch milliseconds, or null without one.
 */

/**
 * Global state, or a stand-in kept in memory.
 * @typedef {{ get: (key: string) => unknown, update: (key: string, value: unknown) => Thenable<void> }} WaitState
 */

/**
 * Make a stand-in for global state that keeps values in memory, for a controller created without
 * global state, as in tests.
 * @returns {WaitState} The stand-in.
 */
function memoryState() {
  /** The values. */
  const values = new Map()

  return {
    /**
     * Read a value.
     * @param {string} key - Its key.
     * @returns {unknown} The value.
     */
    get: key => values.get(key),

    /**
     * Store a value, or delete it when it's undefined.
     * @param {string} key - Its key.
     * @param {unknown} value - The value.
     * @returns {Promise<void>} Resolves at once.
     */
    update: (key, value) => {
      if (value === undefined) values.delete(key)
      else values.set(key, value)

      return Promise.resolve()
    },
  }
}

/**
 * Read one source's saved wait, or none when its shape is one this build doesn't know.
 * @param {unknown} value - The saved value.
 * @returns {import('../usage/backoff.js').Backoff | null} The wait, or null.
 */
function toBackoff(value) {
  if (!value || typeof value !== 'object') return null

  /** The saved fields. */
  const { failures, nextAt } = value

  return Number.isSafeInteger(failures) && failures > 0 && Number.isFinite(nextAt) ? { failures: Number(failures), nextAt: Number(nextAt) } : null
}

/**
 * Open the saved waits for each folder on this machine. Without global state or a machine ID, they
 * last only as long as the controller.
 * @param {object} [options] - Where the waits are kept.
 * @param {WaitState} [options.globalState] - Statumo's global state.
 * @param {string} [options.machineId] - The machine's ID, which keys the waits with the folder.
 * @returns {{ read: (folder: string) => SavedWaits, update: (folder: string, change: (current: SavedWaits) => SavedWaits) => Thenable<void> }} Reads the waits, and changes them.
 */
function createWaitStore({ globalState, machineId } = {}) {
  /** Where the waits are kept. */
  const state = globalState && machineId ? globalState : memoryState()

  /**
   * Name the global state key for a folder.
   * @param {string} folder - The folder.
   * @returns {string} The key.
   */
  const key = folder => `${waitsKey}.${machineKey(machineId ?? '', folder)}`

  /**
   * Read the waits saved for a folder. A value in a shape this build doesn't know, as from another
   * version of Statumo, reads as none.
   * @param {string} folder - The folder.
   * @returns {SavedWaits} The waits.
   */
  function read(folder) {
    /** The saved value. */
    const value = state.get(key(folder))

    /** The saved sources, by name. */
    const saved = value && typeof value === 'object' && 'sources' in value && value.sources && typeof value.sources === 'object' ? value.sources : {}

    /** Each source whose wait reads. */
    const sources = Object.fromEntries(Object.entries(saved).map(([id, entry]) => [id, toBackoff(entry)]).filter(([, backoff]) => backoff))

    /** The hold, when it reads. */
    const holdUntil = value && typeof value === 'object' && 'holdUntil' in value && Number.isFinite(value.holdUntil) ? Number(value.holdUntil) : null

    return { sources, holdUntil }
  }

  /**
   * Change the waits saved for a folder, and delete them once nothing waits.
   * @param {string} folder - The folder.
   * @param {(current: SavedWaits) => SavedWaits} change - Gives the new waits from the current ones. A source whose wait is null is dropped.
   * @returns {Thenable<void>} Resolves once saved.
   */
  function update(folder, change) {
    /** The new waits, without the sources that wait no longer. */
    const next = change(read(folder))
    const sources = Object.fromEntries(Object.entries(next.sources).filter(([, backoff]) => backoff))
    const holdUntil = next.holdUntil ?? null

    return state.update(key(folder), !Object.keys(sources).length && holdUntil === null ? undefined : { sources, holdUntil })
  }

  return { read, update }
}

export { createWaitStore, waitsKey }
