/**
 * Codex app server client.
 * @file Find the Codex program and send one request to its app server over standard input and output.
 */

import fs from 'node:fs'
import path from 'node:path'
import { startProgram } from '../../programs.js'
import { programReason } from '../../usage/reasons.js'
import { initializedNotification, initializeRequest } from './protocol.js'

/**
 * How long a request may take before it's given up on, in milliseconds.
 * @type {number}
 */
const requestTimeoutMs = 30_000

/**
 * The request id of the app server's handshake, and of the request it's started for.
 * @type {{ initialize: number, request: number }}
 */
const requestIds = { initialize: 1, request: 2 }

/**
 * The JSON-RPC code the app server refuses a request with before it forwards anything: an API-key
 * sign-in, a provider with no ChatGPT usage, no sign-in at all, an empty parameter, or a method it
 * doesn't know.
 * @type {number}
 */
const invalidRequestCode = -32600

/**
 * The newest Codex CLI Statumo was checked with, which ships with the Codex extension. Statumo needs
 * no minimum version, since it reads only the app server methods every build it was checked with
 * offers. The diagnostics report shows the installed version beside this one. Update it in the commit
 * that checks a newer version.
 * @type {string}
 */
const newestCheckedCodexVersion = '0.176.0-alpha.10'

/**
 * How far a failed request got:
 * - `notSent`: the program didn't start, or the handshake failed, so the request never went out;
 * - `unanswered`: the request went out, and no answer came back by the deadline or before the server stopped;
 * - `refused`: the server answered the request with an error.
 * @typedef {'notSent' | 'unanswered' | 'refused'} AppServerDelivery
 */

/**
 * A request to the Codex app server that failed, with its reason code, how far it got, and, when the
 * server answered with an error, that error's JSON-RPC code and `data`. The message keeps the
 * server's own text, which can run to several kilobytes, for the log.
 */
class AppServerError extends Error {
  /**
   * Why the request failed: `notFound` when the program couldn't start, `timeout` when no answer came
   * by the deadline, and `refused` when the server answered with an error or stopped before it answered.
   * @type {import('../../usage/reasons.js').ReasonCode}
   */
  reason

  /**
   * How far the request got, which tells a request that reached nobody from one whose outcome is unknown.
   * @type {AppServerDelivery}
   */
  delivery

  /**
   * The error's JSON-RPC code, such as `-32600`, or null when the server sent no error.
   * @type {number | null}
   */
  code

  /**
   * The error's `data`, such as `{ reason: 'usageUnavailable' }`, or null when it has none.
   * @type {unknown}
   */
  data

  /**
   * Describe a failed request.
   * @param {import('../../usage/reasons.js').ReasonCode} reason - Why it failed.
   * @param {string} message - What happened, with the server's own text when it sent an error.
   * @param {object} [details] - How far the request got, and the server's error, when it sent one.
   * @param {AppServerDelivery} [details.delivery] - How far the request got.
   * @param {number | null} [details.code] - The error's JSON-RPC code.
   * @param {unknown} [details.data] - The error's `data`.
   */
  constructor(reason, message, { delivery = 'refused', code = null, data = null } = {}) {
    super(message)

    this.name = 'AppServerError'
    this.reason = reason
    this.delivery = delivery
    this.code = code
    this.data = data
  }
}

/**
 * Turn the server's error answer into a failure that keeps its code and `data`.
 * @param {any} error - The answer's `error`.
 * @param {string} fallback - The message when the error has none.
 * @param {AppServerDelivery} delivery - How far the request got: `notSent` for a refused handshake.
 * @returns {AppServerError} The failure, with `refused`.
 */
function refusal(error, fallback, delivery) {
  return new AppServerError('refused', typeof error?.message === 'string' ? error.message : fallback, {
    delivery,
    code: Number.isInteger(error?.code) ? error.code : null,
    data: error?.data ?? null,
  })
}

/**
 * The first part of the Codex extension's folder name for each of Node's platform names.
 * @type {Record<string, string>}
 */
const codexPlatforms = { darwin: 'macos', linux: 'linux', win32: 'windows' }

/**
 * The second part of the Codex extension's folder name for each of Node's architecture names.
 * @type {Record<string, string>}
 */
const codexArchitectures = { arm64: 'aarch64', x64: 'x86_64' }

/**
 * Find the Codex program the Codex extension ships, falling back to `codex` on the path.
 *
 * A platform-specific build of the extension ships one folder of programs, for its own platform,
 * which is used whatever it's named. An extension with folders for several platforms uses the one
 * named for this platform, such as `macos-aarch64`, and never another platform's program.
 * @param {string | undefined} extensionPath - The Codex extension's folder, when it's installed.
 * @param {object} [host] - The platform to find the program for.
 * @param {string} [host.platform] - Node's name for the platform, such as `darwin`.
 * @param {string} [host.arch] - Node's name for the architecture, such as `arm64`.
 * @returns {string} The program's path, or `codex`.
 */
function findCodexProgram(extensionPath, { platform = process.platform, arch = process.arch } = {}) {
  if (!extensionPath) return 'codex'

  /** The folder that holds a folder of programs for each platform, and the program's file name on this platform. */
  const binFolder = path.join(extensionPath, 'bin')
  const name = platform === 'win32' ? 'codex.exe' : 'codex'

  /** The folders that hold the program. */
  let folders

  try {
    folders = fs.readdirSync(binFolder).filter(folder => fs.existsSync(path.join(binFolder, folder, name)))
  } catch {
    // An extension without a bin folder falls back to the path.
    return 'codex'
  }

  /** The folder named for this platform. */
  const wanted = `${codexPlatforms[platform] ?? platform}-${codexArchitectures[arch] ?? arch}`

  /** The folder to use. */
  const folder = folders.length === 1 ? folders[0] : folders.find(candidate => candidate === wanted)
  return folder ? path.join(binFolder, folder, name) : 'codex'
}

/**
 * Start the Codex app server in Statumo's private folder, send it one request after the handshake,
 * and stop it, with everything it started, once it answers. A failure says how far the request got,
 * since the request goes out only after the handshake is answered.
 * @param {object} options - What to run and send.
 * @param {string} options.program - The Codex program.
 * @param {string} options.codexHome - The Codex home folder, passed as `CODEX_HOME`.
 * @param {string} options.method - The request's method, such as `account/rateLimits/read`.
 * @param {object} options.params - The request's parameters.
 * @param {number} [options.timeoutMs] - How long to wait for the answer.
 * @returns {Promise<any>} The request's result.
 * @throws {AppServerError} When the program can't start, the server answers with an error, or the request times out.
 */
async function requestAppServer({ program, codexHome, method, params, timeoutMs = requestTimeoutMs }) {
  /** The app server, and what stops it. */
  let started

  try {
    started = await startProgram(program, ['app-server'], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
  } catch (error) {
    throw new AppServerError(programReason(error), `Couldn't start the Codex app server: ${error instanceof Error ? error.message : String(error)}`, { delivery: 'notSent' })
  }

  /** The started program, and what stops it. */
  const { child, stop } = started

  return new Promise((resolve, reject) => {
    /** Output not yet split into lines, whether the request has gone out, and whether it has settled. */
    let pending = ''
    let isSent = false
    let isSettled = false

    /**
     * Settle the request once and stop the server.
     * @param {AppServerError | null} error - The failure, or null on success.
     * @param {any} [result] - The result on success.
     * @returns {void}
     */
    const settle = (error, result) => {
      if (isSettled) return

      isSettled = true
      clearTimeout(timer)
      stop()

      if (error) reject(error)
      else resolve(result)
    }

    /**
     * Send one message as a line of JSON.
     * @param {object} message - The message.
     * @returns {void}
     */
    const send = message => {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    }

    /**
     * Handle one line of the server's output.
     * @param {string} line - The line.
     * @returns {void}
     */
    const handleLine = line => {
      /** The parsed message. */
      let message

      try {
        message = JSON.parse(line)
      } catch {
        return
      }

      if (message?.id === requestIds.initialize) {
        if (message.error) {
          settle(refusal(message.error, 'The Codex app server refused to start', 'notSent'))
          return
        }

        send({ method: initializedNotification })
        send({ id: requestIds.request, method, params })
        isSent = true

        return
      }

      if (message?.id !== requestIds.request) return

      if (message.error) settle(refusal(message.error, `${method} failed`, 'refused'))
      else settle(null, message.result)
    }

    /** The timer that gives up on a request the server doesn't answer. */
    const timer = setTimeout(() => settle(new AppServerError('timeout', `The Codex app server didn't answer ${method} in time`, { delivery: isSent ? 'unanswered' : 'notSent' })), timeoutMs)

    child.on('error', error => settle(new AppServerError('notFound', `Couldn't start the Codex app server: ${error.message}`, { delivery: 'notSent' })))
    child.on('exit', () => settle(new AppServerError('refused', 'The Codex app server stopped before it answered', { delivery: isSent ? 'unanswered' : 'notSent' })))
    child.stdin.on('error', () => {})

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      pending += chunk

      /** Where the next complete line ends. */
      let end = pending.indexOf('\n')

      while (end >= 0) {
        handleLine(pending.slice(0, end))
        pending = pending.slice(end + 1)
        end = pending.indexOf('\n')
      }
    })

    send({ id: requestIds.initialize, method: initializeRequest.method, params: initializeRequest.params() })
  })
}

export { AppServerError, findCodexProgram, invalidRequestCode, newestCheckedCodexVersion, requestAppServer }
