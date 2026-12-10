/**
 * Program launcher.
 * @file Start every program Statumo runs in its private folder and its own process group, with a deadline, a cancel signal and an output limit, and stop each one with everything it started.
 */

import { spawn } from 'node:child_process'
import { chmod, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { resolveProgram } from './windows-programs.js'

/**
 * How long a stopped program's process group has between `SIGTERM` and `SIGKILL`, in milliseconds.
 * @type {number}
 */
const stopGraceMs = 2000

/**
 * How much a program may print to each of its output and error output before it's stopped, in bytes, as `execFile`'s default.
 * @type {number}
 */
const defaultOutputLimit = 1024 * 1024

/**
 * Whether programs run on Windows, which has no process groups to stop.
 * @type {boolean}
 */
const isWindows = process.platform === 'win32'

/**
 * The private folder programs run in, or null before the extension names one.
 * @type {string | null}
 */
let programFolder = null

/**
 * The programs still running, and those stopped whose process group hasn't been sent `SIGKILL` yet.
 * @type {Set<{ stop: () => void, done: Promise<void> }>}
 */
const running = new Set()

/**
 * Which way a run failed: `notFound` when the program couldn't be started, `timeout` past its deadline,
 * `aborted` when its signal fired, `outputLimit` when it printed too much, and `exited` when it exited
 * with a code other than 0 or was ended by a signal.
 * @typedef {'notFound' | 'timeout' | 'aborted' | 'outputLimit' | 'exited'} ProgramFailure
 */

/**
 * A run that failed, with which way it failed and, when it exited, its code or signal and what it printed.
 */
class ProgramError extends Error {
  /**
   * Which way the run failed.
   * @type {ProgramFailure}
   */
  kind

  /**
   * The exit code, or null.
   * @type {number | null}
   */
  code

  /**
   * The signal that ended the program, or null.
   * @type {string | null}
   */
  signal

  /**
   * What the program printed, when it exited.
   * @type {string}
   */
  stdout

  /**
   * What the program printed as errors, when it exited.
   * @type {string}
   */
  stderr

  /**
   * Describe a failed run.
   * @param {ProgramFailure} kind - Which way it failed.
   * @param {string} message - What happened.
   * @param {object} [details] - What an exited program left.
   * @param {number | null} [details.code] - Its exit code, or null when a signal ended it.
   * @param {string | null} [details.signal] - The signal that ended it, or null.
   * @param {string} [details.stdout] - What it printed.
   * @param {string} [details.stderr] - What it printed as errors.
   */
  constructor(kind, message, { code = null, signal = null, stdout = '', stderr = '' } = {}) {
    super(message)

    this.name = 'ProgramError'
    this.kind = kind
    this.code = code
    this.signal = signal
    this.stdout = stdout
    this.stderr = stderr
  }
}

/**
 * Name the private folder every program runs in, such as one in the extension's global storage. Each
 * run creates it when it's missing and limits it to the user, with mode `0700`, so no project's
 * `.claude/` or `.codex/` settings, and nothing another user plants, can load from it.
 * @param {string | null} folder - The folder, or null to run nothing.
 * @returns {void}
 */
function setProgramFolder(folder) {
  programFolder = folder
}

/**
 * Create the private folder when it's missing, and limit it to the user.
 * @returns {Promise<string>} The folder.
 * @throws {Error} When no folder was named, or it can't be created.
 */
async function preparedFolder() {
  /** The folder named when the run started. */
  const folder = programFolder

  if (!folder) throw new Error('Statumo has no private folder to run programs in.')

  await mkdir(folder, { recursive: true, mode: 0o700 })
  await chmod(folder, 0o700)

  return folder
}

/**
 * Send a signal to a process group, ignoring a group that's already gone.
 * @param {number} groupId - The group's ID, which is its first program's process ID.
 * @param {NodeJS.Signals} signal - The signal.
 * @returns {void}
 */
function signalGroup(groupId, signal) {
  try {
    process.kill(-groupId, signal)
  } catch {
    // The group has already exited.
  }
}

/**
 * A program started by `startProgram`.
 * @typedef {object} StartedProgram
 * @property {import('node:child_process').ChildProcess} child - The program.
 * @property {() => void} stop - Stops the program and everything it started.
 */

/**
 * Start a program in the private folder. On macOS and Linux it runs in its own process group, and a
 * stop sends `SIGTERM` to the group, then `SIGKILL` 2 seconds later, whether or not the program itself
 * has exited, so a program it started that ignores `SIGTERM` stops too. The program stays in the
 * registry `stopPrograms` reads until it exits, or until its group is sent `SIGKILL` after a stop.
 * On Windows, a program named without a folder, such as `claude`, is found as `resolveProgram` finds
 * it, so a tool installed with npm starts through what its `.cmd` shim runs.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {object} [options] - How to run it.
 * @param {NodeJS.ProcessEnv} [options.env] - Its environment.
 * @param {import('node:child_process').StdioOptions} [options.stdio] - Its standard input, output and error output.
 * @returns {Promise<StartedProgram>} The started program. A program that can't be started emits `error`.
 * @throws {Error} When the private folder isn't named or can't be created.
 */
async function startProgram(file, args, { env = process.env, stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
  /** The private folder. */
  const cwd = await preparedFolder()

  /**
   * What to start: on Windows, a program named without a folder may be an npm shim that Node can't run
   * itself. Elsewhere the program starts as given, with no extra wait before it's spawned.
   */
  const command = isWindows ? await resolveProgram(file, args, { env }) : { file, args }

  /** The program. On Windows it isn't detached, which would give it a console of its own. */
  const child = spawn(command.file, command.args, {
    cwd,
    env,
    stdio,
    detached: !isWindows,
    windowsHide: true,
    windowsVerbatimArguments: command.windowsVerbatimArguments ?? false,
  })

  /** Whether a stop has been sent. */
  let isStopping = false

  /** The program's place in the registry, with what the extension waits for when it stops. */
  const entry = { stop, done: Promise.resolve() }

  /**
   * Keep the program in the registry until a wait ends.
   * @param {Promise<void>} done - The wait.
   * @returns {void}
   */
  function track(done) {
    entry.done = done
    running.add(entry)

    void done.then(() => {
      if (entry.done === done) running.delete(entry)
    })
  }

  /**
   * Stop the program and everything it started. On Windows, which has no process groups, only the
   * program itself is stopped, as Node's `kill` does there.
   * @returns {void}
   */
  function stop() {
    if (isStopping || child.pid === undefined) return

    isStopping = true

    if (isWindows) {
      child.kill()
      return
    }

    signalGroup(child.pid, 'SIGTERM')

    /** The process group's ID. */
    const groupId = child.pid

    track(new Promise(resolve => {
      setTimeout(() => {
        signalGroup(groupId, 'SIGKILL')
        resolve()
      }, stopGraceMs)
    }))
  }

  track(new Promise(resolve => {
    child.once('exit', () => resolve())
    child.once('error', () => {
      if (child.pid === undefined) resolve()
    })
  }))

  return { child, stop }
}

/**
 * Run a program in the private folder and collect what it prints. It's stopped, with everything it
 * started, at its deadline, when its signal fires, or once it prints more than its output limit.
 * Statumo's own timers do this: `execFile`'s `timeout` and `signal` would stop only the program itself.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {object} options - How to run it.
 * @param {number} options.timeoutMs - How long it may run, in milliseconds.
 * @param {NodeJS.ProcessEnv} [options.env] - Its environment.
 * @param {AbortSignal} [options.signal] - Stops it early.
 * @param {number} [options.maxOutputBytes] - How much it may print to each of its output and error output.
 * @returns {Promise<{ stdout: string, stderr: string }>} What it printed.
 * @throws {ProgramError} When it couldn't start, timed out, was canceled, printed too much, or exited with an error.
 */
async function runProgram(file, args, { timeoutMs, env = process.env, signal, maxOutputBytes = defaultOutputLimit }) {
  if (!(timeoutMs > 0)) throw new TypeError('Every program needs a deadline.')

  /** The program's name in messages. */
  const name = path.basename(file)

  if (signal?.aborted) throw new ProgramError('aborted', `${name} was canceled before it started.`)

  /** The started program. */
  const { child, stop } = await startProgram(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })

  return new Promise((resolve, reject) => {
    /** What the program printed, and how much, on each stream. */
    const output = { stdout: [], stderr: [] }
    const sizes = { stdout: 0, stderr: 0 }

    /** Whether the run has settled. */
    let isSettled = false

    /**
     * Settle the run once, stopping the program when it's still running past its end.
     * @param {ProgramError | null} error - The failure, or null on success.
     * @param {{ stdout: string, stderr: string }} [result] - What it printed, on success.
     * @param {boolean} [shouldStop] - Whether to stop the program and everything it started.
     * @returns {void}
     */
    const settle = (error, result, shouldStop = false) => {
      if (isSettled) return

      isSettled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)

      if (shouldStop) stop()

      if (error) reject(error)
      else resolve(result)
    }

    /**
     * Stop the program when its signal fires.
     * @returns {void}
     */
    const onAbort = () => settle(new ProgramError('aborted', `${name} was canceled.`), undefined, true)

    /** The deadline. */
    const timer = setTimeout(() => settle(new ProgramError('timeout', `${name} didn't finish within ${timeoutMs / 1000} seconds.`), undefined, true), timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })

    for (const stream of ['stdout', 'stderr']) {
      child[stream].on('data', chunk => {
        sizes[stream] += chunk.length

        if (sizes[stream] > maxOutputBytes) {
          settle(new ProgramError('outputLimit', `${name} printed more than ${maxOutputBytes} bytes.`), undefined, true)
          return
        }

        output[stream].push(chunk)
      })
    }

    child.on('error', error => {
      if (child.pid === undefined) settle(new ProgramError('notFound', `Couldn't start ${name}: ${error.message}`))
    })

    child.on('close', (code, signalName) => {
      /** What the program printed. */
      const stdout = Buffer.concat(output.stdout).toString('utf8')
      const stderr = Buffer.concat(output.stderr).toString('utf8')

      if (code === 0) {
        settle(null, { stdout, stderr })
        return
      }

      /** How the program ended. */
      const ending = code === null ? `was ended by ${signalName}` : `exited with code ${code}`
      settle(new ProgramError('exited', `${name} ${ending}.`, { code, signal: signalName, stdout, stderr }))
    })
  })
}

/**
 * Stop every program still running, with everything each started, as the extension stops.
 * @returns {Promise<void>} Resolves once each has exited or its process group has been sent `SIGKILL`.
 */
async function stopPrograms() {
  /** The programs to stop. */
  const entries = [...running]

  for (const entry of entries) entry.stop()

  await Promise.all(entries.map(entry => entry.done))
}

export { ProgramError, runProgram, setProgramFolder, startProgram, stopGraceMs, stopPrograms }
