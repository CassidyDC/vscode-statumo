/**
 * Antigravity account quota command.
 * @file Run the standalone, read-only quota command without starting a model turn.
 */

import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseJson } from '../../files/files.js'
import { ProgramError, runProgram } from '../../programs.js'
import { programReason } from '../../usage/reasons.js'
import { readUsageResult } from './readings.js'

/**
 * How long the quota command may run before it's stopped, in milliseconds.
 * @type {number}
 */
const usageTimeoutMs = 20_000

/**
 * The oldest Antigravity CLI whose `agy usage` command Statumo reads.
 * @type {string}
 */
const minimumAgyVersion = '1.5.22'

/**
 * The newest Antigravity CLI Statumo was checked with. The diagnostics report shows the installed
 * version beside this one. Update it in the commit that checks a newer version.
 * @type {string}
 */
const newestCheckedAgyVersion = '1.5.25'

/**
 * Find Antigravity CLI the same way an installed command can be found by a graphical VS Code process:
 * the standalone install under `~/.local/bin`, then the copy an Antigravity editor extension installs
 * under `~/.gemini/bin`, then `agy` on the PATH.
 * @param {string | null} configured - The explicit executable path, if chosen.
 * @returns {Promise<string>} The configured or default executable.
 */
async function executable(configured) {
  if (configured) return configured

  /** The program's file name on this platform. */
  const name = process.platform === 'win32' ? 'agy.exe' : 'agy'

  for (const folder of [['.local', 'bin'], ['.gemini', 'bin']]) {
    /** Where one default installation puts the program. */
    const candidate = path.join(os.homedir(), ...folder, name)

    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Try the next installation.
    }
  }

  return 'agy'
}

/**
 * The outcome of one quota command, with no raw output or command errors.
 * @typedef {object} GeminiFetch
 * @property {import('../../usage/reasons.js').FetchOutcome} outcome - How the command ended.
 * @property {ReturnType<typeof readUsageResult>} [limits] - The Gemini windows when it answered, or null when the account reports none.
 * @property {import('../../usage/reasons.js').ReasonCode} [reason] - Why it failed.
 */

/**
 * Judge the quota command's parsed answer. A success with a list of groups is an answer, with no
 * limits when the account has no Gemini quota. A status other than success is an error answer, and
 * anything else has a shape Statumo can't read.
 * @param {any} result - The parsed answer, or undefined when it wasn't JSON.
 * @returns {GeminiFetch} The outcome.
 */
function judgeUsageAnswer(result) {
  if (result?.status !== 'SUCCESS') return { outcome: 'failed', reason: typeof result?.status === 'string' ? 'refused' : 'invalidResponse' }
  if (result.command?.name !== 'usage' || !Array.isArray(result.command.data?.groups)) return { outcome: 'failed', reason: 'invalidResponse' }
  return { outcome: 'answered', limits: readUsageResult(result) }
}

/**
 * What Antigravity CLI prints as an error, and exits with 1, when no account is signed in, as
 * 1.5.25 does: `Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.`
 * @type {RegExp}
 */
const signedOutPattern = /please sign in to view account usage/iu

/**
 * Read the current CLI account's quota, retaining no raw output or command errors. A command that
 * exits with Antigravity's signed-out error is `signedOut`, which clears the quota. Any other error
 * exit counts as failed, and the quota is kept until its windows reset.
 * @param {string | null} configured - The explicit executable path, if chosen.
 * @param {AbortSignal} signal - Cancels a read when its settings or window change.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long the quota command may run.
 * @returns {Promise<GeminiFetch>} How the command ended, with the Gemini quotas when it answered.
 */
async function fetchGeminiLimits(configured, signal, { timeoutMs = usageTimeoutMs } = {}) {
  /** What the quota command printed, from Statumo's private folder with no input. */
  let stdout

  try {
    ({ stdout } = await runProgram(await executable(configured), ['usage', '--output-format', 'json'], { timeoutMs, maxOutputBytes: 512 * 1024, signal }))
  } catch (error) {
    if (error instanceof ProgramError && error.kind === 'exited' && signedOutPattern.test(error.stderr)) return { outcome: 'signedOut' }
    return { outcome: 'failed', reason: programReason(error) }
  }

  return judgeUsageAnswer(parseJson(stdout))
}

export { executable as findAgyProgram, fetchGeminiLimits, minimumAgyVersion, newestCheckedAgyVersion }
