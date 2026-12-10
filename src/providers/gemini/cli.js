/**
 * Antigravity account quota command.
 * @file Run the standalone, read-only quota command without starting a model turn.
 */

import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseJson } from '../../files/files.js'
import { runProgram } from '../../programs.js'
import { readUsageResult } from './readings.js'

/**
 * How long the quota command may run before it's stopped, in milliseconds.
 * @type {number}
 */
const usageTimeoutMs = 20_000

/**
 * Find Antigravity CLI the same way an installed command can be found by a graphical VS Code process.
 * @param {string | null} configured - The explicit executable path, if chosen.
 * @returns {Promise<string>} The configured or default executable.
 */
async function executable(configured) {
  if (configured) return configured

  /** The user's default Antigravity installation. */
  const standard = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy')

  try {
    await access(standard, constants.X_OK)
    return standard
  } catch {
    return 'agy'
  }
}

/**
 * Read the current CLI account's quota, retaining no raw output or command errors.
 * @param {string | null} configured - The explicit executable path, if chosen.
 * @param {AbortSignal} signal - Cancels a read when its settings or window change.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long the quota command may run.
 * @returns {Promise<ReturnType<typeof readUsageResult>>} The Gemini quotas when available.
 */
async function fetchGeminiLimits(configured, signal, { timeoutMs = usageTimeoutMs } = {}) {
  try {
    /** The quota command's structured response, from Statumo's private folder with no input. */
    const { stdout } = await runProgram(await executable(configured), ['usage', '--output-format', 'json'], { timeoutMs, maxOutputBytes: 512 * 1024, signal })

    return readUsageResult(parseJson(stdout))
  } catch {
    return null
  }
}

export { fetchGeminiLimits }
