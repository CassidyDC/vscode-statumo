/**
 * Antigravity account quota command.
 * @file Run the standalone, read-only quota command without starting a model turn.
 */

import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseJson } from '../../files/files.js'
import { readUsageResult } from './readings.js'

/** Run a program and collect its output without a shell. */
const runFile = promisify(execFile)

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
 * @returns {Promise<ReturnType<typeof readUsageResult>>} The Gemini quotas when available.
 */
async function fetchGeminiLimits(configured, signal) {
  try {
    /** The non-interactive quota command. */
    const pending = runFile(await executable(configured), ['usage', '--output-format', 'json'], {
      cwd: os.tmpdir(), timeout: 20_000, maxBuffer: 512 * 1024, windowsHide: true, signal,
    })

    pending.child.stdin?.end()

    /** The quota command's structured response. */
    const { stdout } = await pending
    return readUsageResult(parseJson(stdout))
  } catch {
    return null
  }
}

export { fetchGeminiLimits }
