/**
 * Fake Codex app server.
 * @file Write a fake Codex program that answers the app server's handshake, then each request from a table of replies, logging the requests it gets.
 */

import fs from 'node:fs/promises'

/**
 * Write a fake Codex program. Its `app-server` answers `initialize`, ignores notifications, and
 * answers each other request with the reply for its method, or the `*` reply, echoing the request
 * and `CODEX_HOME` back. With a log file, it appends each request it answers there as a JSON line.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - How the program answers.
 * @param {Record<string, object>} options.answers - The reply for each method, such as `{ result }` or `{ error }`, with `*` for any other.
 * @param {string} [options.logPath] - The file the program logs requests to.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeCodex(filePath, { answers, logPath }) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
const answers = ${JSON.stringify(answers)}
const logPath = ${JSON.stringify(logPath ?? null)}
const lines = readline.createInterface({ input: process.stdin })
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') return console.log(JSON.stringify({ id: message.id, result: {} }))
  if (message.id === undefined) return
  const echo = { method: message.method, params: message.params, home: process.env.CODEX_HOME }
  if (logPath) fs.appendFileSync(logPath, JSON.stringify(echo) + '\\n')
  console.log(JSON.stringify({ id: message.id, ...(answers[message.method] ?? answers['*'] ?? { result: null }), echo }))
})
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

export { writeFakeCodex }
