/**
 * Claude Code command line.
 * @file Find Claude Code's command line and run its plugin commands, reading their JSON results.
 */

import { access, constants } from 'node:fs/promises'
import path from 'node:path'
import { runProgram } from '../../programs.js'

/**
 * How long a Claude Code command may run before it's stopped, in milliseconds.
 * @type {number}
 */
const commandTimeoutMs = 120_000

/**
 * How long a usage fetch may run before it's stopped, in milliseconds.
 * @type {number}
 */
const usageTimeoutMs = 60_000

/**
 * How long a `claude --version` run may take before it's stopped, in milliseconds.
 * @type {number}
 */
const versionTimeoutMs = 5000

/**
 * The result of one Claude Code command.
 * @typedef {object} CliResult
 * @property {string} stdout - What it printed.
 * @property {string} stderr - What it printed as errors.
 */

/**
 * Run a program in Statumo's private folder and collect its output.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {NodeJS.ProcessEnv} env - Its environment.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long it may run.
 * @param {AbortSignal} [options.signal] - Stops it, with everything it started, before its deadline.
 * @returns {Promise<CliResult>} Its output.
 * @throws {Error} When it can't start, times out, is canceled, or exits with an error, as a `ProgramError` that says which, with the reason Claude Code gave when it gave one.
 */
async function runFile(file, args, env, { timeoutMs = commandTimeoutMs, signal } = {}) {
  try {
    return await runProgram(file, args, { env, timeoutMs, signal, maxOutputBytes: 4 * 1024 * 1024 })
  } catch (error) {
    error.message = describeFailure(error.stdout ?? '', error.stderr ?? '') ?? error.message
    throw error
  }
}

/**
 * Read the reason a failed command gave: the message in its last JSON line, or its last error line.
 * @param {string} stdout - What it printed.
 * @param {string} stderr - What it printed as errors.
 * @returns {string | null} The reason, or null when it gave none.
 */
function describeFailure(stdout, stderr) {
  /** The command's JSON result, when it printed one. */
  const result = parseLastJsonLine(stdout)
  if (typeof result?.message === 'string' && result.message) return result.message

  /** The last line it printed as an error. */
  const lastError = stderr.trim().split('\n').at(-1)?.trim()
  return lastError || null
}

/**
 * Parse the last line of output as JSON, where Claude Code's `--json` commands print their result.
 * @param {string} stdout - What the command printed.
 * @returns {any} The parsed result, or null when the last line isn't JSON.
 */
function parseLastJsonLine(stdout) {
  /** The last line with something on it. */
  const line = stdout.trim().split('\n').at(-1)?.trim()

  try {
    return line ? JSON.parse(line) : null
  } catch {
    return null
  }
}

/**
 * Check whether a file exists and can be run.
 * @param {string} file - The file.
 * @returns {Promise<boolean>} True when it can be run.
 */
async function isRunnable(file) {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Find a Claude Code command line: the one the Claude Code extension ships, or `claude` on the PATH.
 * @param {object} options - Where to look.
 * @param {string | undefined} options.extensionPath - The Claude Code extension's folder, when it's installed.
 * @param {NodeJS.ProcessEnv} options.env - The environment to run `claude` in.
 * @param {number} [options.timeoutMs] - How long `claude --version` may run when it's searched for on the PATH.
 * @returns {Promise<string | null>} The command line to run, or null when there's none.
 */
async function findClaudeCli({ extensionPath, env, timeoutMs = versionTimeoutMs }) {
  if (extensionPath) {
    /** The command line inside the Claude Code extension. */
    const bundled = path.join(extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude')
    if (await isRunnable(bundled)) return bundled
  }

  try {
    await runFile('claude', ['--version'], env, { timeoutMs })
    return 'claude'
  } catch {
    return null
  }
}

/**
 * Run a Claude Code command with `--json` and parse its result: the whole output for a list, or the last line otherwise.
 * @param {string} cli - The command line to run.
 * @param {string[]} args - The command's arguments.
 * @param {NodeJS.ProcessEnv} env - The environment to run it in.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long it may run.
 * @param {AbortSignal} [options.signal] - Stops it, with everything it started, before its deadline.
 * @returns {Promise<any>} The parsed result.
 * @throws {Error} When the command fails, is canceled, or prints something that isn't JSON.
 */
async function runClaudeJson(cli, args, env, { timeoutMs = commandTimeoutMs, signal } = {}) {
  /** What the command printed. */
  const { stdout } = await runFile(cli, [...args, '--json'], env, { timeoutMs, signal })

  try {
    return JSON.parse(stdout)
  } catch {
    /** The command's result on its last line. */
    const result = parseLastJsonLine(stdout)
    if (result === null) throw new Error(`Claude Code printed something unexpected for \`claude ${args.join(' ')}\`.`)
    return result
  }
}

/**
 * Have Claude Code fetch the account's usage by running `/usage` without a terminal, which rewrites its usage cache.
 *
 * The command uses no tokens. Hooks are off so the Usage mod doesn't record the run as a session,
 * and the run isn't saved as a session, so it leaves nothing behind but the fresh cache.
 * @param {string} cli - The command line to run.
 * @param {NodeJS.ProcessEnv} env - The environment to run it in.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long it may run.
 * @returns {Promise<void>} Resolves once Claude Code has fetched the usage.
 * @throws {Error} When the command fails or times out.
 */
async function fetchClaudeUsage(cli, env, { timeoutMs = usageTimeoutMs } = {}) {
  /** The command's arguments. */
  const args = ['-p', '--no-session-persistence', '--settings', JSON.stringify({ disableAllHooks: true }), '/usage']

  await runFile(cli, args, env, { timeoutMs })
}

/**
 * Read the release number of the Claude Code client selected for this profile.
 * @param {string} cli - The command line to run.
 * @param {NodeJS.ProcessEnv} env - The environment to run it in.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - How long it may run.
 * @param {AbortSignal} [options.signal] - Stops it, with everything it started, before its deadline.
 * @returns {Promise<string | null>} The release number, if recognized.
 */
async function readClaudeVersion(cli, env, { timeoutMs = versionTimeoutMs, signal } = {}) {
  /** The client's version banner. */
  const { stdout } = await runFile(cli, ['--version'], env, { timeoutMs, signal })
  return /^(\d+\.\d+\.\d+)\b/.exec(stdout.trim())?.[1] ?? null
}

/**
 * The environment to run Claude Code in: a copy of a base environment with `CLAUDE_CONFIG_DIR` set to
 * the profile's folder when Claude Code finds it through the variable, and removed otherwise, so an
 * inherited value can't point Claude Code at another profile than the one Statumo reads.
 * @param {import('./profile.js').ClaudeProfile} profile - The Claude profile.
 * @param {NodeJS.ProcessEnv} [baseEnv] - The environment to copy.
 * @returns {NodeJS.ProcessEnv} The environment.
 */
function claudeEnv({ configDirectory, usesConfigDirVariable }, baseEnv = process.env) {
  /** The copy. */
  const env = { ...baseEnv }

  if (usesConfigDirVariable) env.CLAUDE_CONFIG_DIR = configDirectory
  else delete env.CLAUDE_CONFIG_DIR

  return env
}

export { claudeEnv, fetchClaudeUsage, findClaudeCli, parseLastJsonLine, readClaudeVersion, runClaudeJson }
