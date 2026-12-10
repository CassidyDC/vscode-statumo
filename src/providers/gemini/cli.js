/**
 * Antigravity account quota command.
 * @file Run the standalone, read-only quota command without starting a model turn.
 */

import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseJson } from '../../files/files.js'
import { runProgram } from '../../programs.js'
import { programReason } from '../../usage/reasons.js'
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
 * Read the current CLI account's quota, retaining no raw output or command errors. A command that
 * exits with an error counts as failed: what Antigravity prints for a signed-out account isn't known
 * yet, so it can't be told from an outage, and the quota is kept until its windows reset.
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
    return { outcome: 'failed', reason: programReason(error) }
  }

  return judgeUsageAnswer(parseJson(stdout))
}

export { fetchGeminiLimits }
