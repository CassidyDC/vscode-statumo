/**
 * Codex app server client.
 * @file Find the Codex program and send one request to its app server over standard input and output.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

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
 * Find the Codex program the Codex extension ships, falling back to `codex` on the path.
 * @param {string | undefined} extensionPath - The Codex extension's folder, when it's installed.
 * @returns {string} The program's path, or `codex`.
 */
function findCodexProgram(extensionPath) {
  if (!extensionPath) return 'codex'

  /** The folder that holds a folder of programs for each platform. */
  const binFolder = path.join(extensionPath, 'bin')

  /** The program's file name on this platform. */
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'

  try {
    for (const platform of fs.readdirSync(binFolder)) {
      /** Where this platform's program would be. */
      const candidate = path.join(binFolder, platform, name)
      if (fs.existsSync(candidate)) return candidate
    }
  } catch {
    // An extension without a bin folder falls back to the path.
  }

  return 'codex'
}

/**
 * Start the Codex app server, send it one request after the handshake, and stop it once it answers.
 * @param {object} options - What to run and send.
 * @param {string} options.program - The Codex program.
 * @param {string} options.codexHome - The Codex home folder, passed as `CODEX_HOME`.
 * @param {string} options.method - The request's method, such as `account/rateLimits/read`.
 * @param {object} options.params - The request's parameters.
 * @param {number} [options.timeoutMs] - How long to wait for the answer.
 * @returns {Promise<any>} The request's result.
 * @throws {Error} When the program can't start, the server answers with an error, or the request times out.
 */
function requestAppServer({ program, codexHome, method, params, timeoutMs = requestTimeoutMs }) {
  return new Promise((resolve, reject) => {
    /** The app server. */
    const child = spawn(program, ['app-server'], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })

    /** Output not yet split into lines, and whether the request has settled. */
    let pending = ''
    let isSettled = false

    /**
     * Settle the request once and stop the server.
     * @param {Error | null} error - The failure, or null on success.
     * @param {any} [result] - The result on success.
     * @returns {void}
     */
    const settle = (error, result) => {
      if (isSettled) return

      isSettled = true
      clearTimeout(timer)
      child.kill()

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
          settle(new Error(message.error.message ?? 'The Codex app server refused to start'))
          return
        }

        send({ method: 'initialized' })
        send({ id: requestIds.request, method, params })

        return
      }

      if (message?.id !== requestIds.request) return

      if (message.error) settle(new Error(message.error.message ?? `${method} failed`))
      else settle(null, message.result)
    }

    /** The timer that gives up on a request the server doesn't answer. */
    const timer = setTimeout(() => settle(new Error(`The Codex app server didn't answer ${method} in time`)), timeoutMs)

    child.on('error', error => settle(error))
    child.on('exit', () => settle(new Error('The Codex app server stopped before it answered')))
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

    send({ id: requestIds.initialize, method: 'initialize', params: { clientInfo: { name: 'statumo', version: '1' } } })
  })
}

export { findCodexProgram, requestAppServer }
