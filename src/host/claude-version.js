/**
 * Saved Claude Code version.
 * @file Keep the version of the Claude Code command line Statumo last found, and when it read it, for each machine and Claude config folder.
 */

import { machineKey } from './machine.js'

/**
 * The global state key of the saved version, followed by a dot and the machine key for this machine
 * and Claude config folder.
 * @type {string}
 */
const claudeVersionKey = 'statumo.claudeVersion'

/**
 * The Claude Code version Statumo found, and when.
 * @typedef {object} SavedClaudeVersion
 * @property {string} version - The version, such as `2.1.333`.
 * @property {Date} readAt - When Statumo read it.
 */

/**
 * Open the saved Claude Code version for each Claude config folder on this machine. Statumo reads the
 * version when it checks the Usage mod and when it fetches usage, which can happen in another window,
 * so the version is kept in global state. It belongs to the command line Statumo uses, which isn't
 * always the one running the chat.
 * @param {object} options - Where the version is kept.
 * @param {{ get: (key: string) => unknown, update: (key: string, value: unknown) => Thenable<void> }} options.globalState - Statumo's global state.
 * @param {string} options.machineId - The machine's ID, which keys the version with the config folder.
 * @returns {{ read: (configDirectory: string) => SavedClaudeVersion | null, save: (configDirectory: string, version: string, readAt: Date) => Thenable<void> }} Reads and saves the version.
 */
function createClaudeVersionStore({ globalState, machineId }) {
  /**
   * Name the global state key for a Claude config folder.
   * @param {string} configDirectory - The Claude config folder.
   * @returns {string} The key.
   */
  const key = configDirectory => `${claudeVersionKey}.${machineKey(machineId, configDirectory)}`

  return {
    /**
     * Read the version saved for a Claude config folder. A value in a shape this build doesn't know,
     * as from another version of Statumo, reads as none.
     * @param {string} configDirectory - The Claude config folder.
     * @returns {SavedClaudeVersion | null} The version and when it was read, or null.
     */
    read: configDirectory => {
      /** The saved value. */
      const value = globalState.get(key(configDirectory))

      if (!value || typeof value !== 'object' || !('version' in value) || !('at' in value)) return null

      return typeof value.version === 'string' && Number.isFinite(value.at) ? { version: value.version, readAt: new Date(Number(value.at)) } : null
    },

    /**
     * Save the version read for a Claude config folder.
     * @param {string} configDirectory - The Claude config folder.
     * @param {string} version - The version.
     * @param {Date} readAt - When it was read.
     * @returns {Thenable<void>} Resolves once saved.
     */
    save: (configDirectory, version, readAt) => globalState.update(key(configDirectory), { version, at: readAt.getTime() }),
  }
}

export { claudeVersionKey, createClaudeVersionStore }
