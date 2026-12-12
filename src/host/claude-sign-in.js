/**
 * Saved Claude Code sign-in.
 * @file Keep a fingerprint of the Claude Code account Statumo last saw, and when it noticed the last change, in global state for each machine and Claude config folder.
 */

import { machineKey } from './machine.js'

/**
 * The global state key of the saved sign-in, followed by a dot and the machine key for this machine
 * and Claude config folder.
 * @type {string}
 */
const claudeSignInKey = 'statumo.claudeSignIn'

/**
 * Open the saved Claude Code sign-in for each Claude config folder on this machine. It's kept in
 * global state, so a window that reloads or opens after a change applies it too, and by machine and
 * folder, so a remote window beside a local one, or a switch of `statumo.claude.configDirectoryOverride`,
 * isn't a change.
 * @param {object} options - Where the sign-in is kept.
 * @param {{ get: (key: string) => unknown, update: (key: string, value: unknown) => Thenable<void> }} options.globalState - Statumo's global state.
 * @param {string} options.machineId - The machine's ID, which keys the sign-in with the config folder.
 * @returns {import('../providers/claude/sign-in.js').SignInStore} Reads and saves the sign-in.
 */
function createClaudeSignInStore({ globalState, machineId }) {
  /**
   * Name the global state key for a Claude config folder.
   * @param {string} configDirectory - The Claude config folder.
   * @returns {string} The key.
   */
  const key = configDirectory => `${claudeSignInKey}.${machineKey(machineId, configDirectory)}`

  return {
    /**
     * Read what's saved for a Claude config folder.
     * @param {string} configDirectory - The Claude config folder.
     * @returns {unknown} The saved value.
     */
    read: configDirectory => globalState.get(key(configDirectory)),

    /**
     * Save the sign-in for a Claude config folder.
     * @param {string} configDirectory - The Claude config folder.
     * @param {import('../providers/claude/sign-in.js').SavedSignIn} value - The sign-in.
     * @returns {Thenable<void>} Resolves once saved.
     */
    write: (configDirectory, value) => globalState.update(key(configDirectory), value),
  }
}

export { claudeSignInKey, createClaudeSignInStore }
