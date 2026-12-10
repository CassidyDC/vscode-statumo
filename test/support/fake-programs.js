/**
 * Fake programs.
 * @file Write fake Claude Code, Codex, Antigravity and Keychain programs, programs that leave a child behind that ignores `SIGTERM`, and fake extensions that hold them, so tests never run the real ones. Each fake of a real program logs its arguments and working folder.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * What a fake Codex answers the live status read with: the account, one window, and one reset with its details.
 * @type {object}
 */
const rateLimitsAnswer = {
  result: {
    accountId: 'smoke-account',
    rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'smoke-credit', status: 'available', title: 'Full reset' }] },
  },
}

/**
 * The folder Codex's program goes in on this platform, inside the Codex extension's `bin` folder.
 * @type {string}
 */
const codexPlatform = `${{ darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]}-${{ arm64: 'aarch64', x64: 'x86_64' }[process.arch]}`

/**
 * Write a fake Codex program. Its `app-server` answers `initialize`, ignores notifications, and
 * answers each other request with the reply for its method, or the `*` reply, echoing the request
 * and `CODEX_HOME` back. With a file of answers, each request instead takes the next reply from it:
 * from the one list whatever its method, or from its method's list, or the `*` list, when the file
 * holds lists by method. A reply of `{ hangs: true }` leaves the request unanswered until the
 * program is stopped. The handshake takes its reply from an `initialize` list only when the file
 * holds one, so a test can have it refuse to start. With a log file, it appends each request it receives there as a JSON line,
 * with its arguments and working folder.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - How the program answers.
 * @param {Record<string, object>} [options.answers] - The reply for each method, such as `{ result }` or `{ error }`, with `*` for any other.
 * @param {string} [options.answersPath] - A file of replies, written with `writeFakeAnswers`, that each request takes the next one from instead.
 * @param {string} [options.logPath] - The file the program logs requests to.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeCodex(filePath, { answers = {}, answersPath, logPath }) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
${answersPath ? takeAnswerCode(answersPath) : ''}
const answers = ${JSON.stringify(answers)}
const logPath = ${JSON.stringify(logPath ?? null)}
const lines = readline.createInterface({ input: process.stdin })
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') return console.log(JSON.stringify({ id: message.id, ...${answersPath ? "takeAnswer('initialize', { result: {} })" : '{ result: {} }'} }))
  if (message.id === undefined) return
  const echo = { method: message.method, params: message.params, home: process.env.CODEX_HOME }
  if (logPath) fs.appendFileSync(logPath, JSON.stringify({ ...echo, args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
  const reply = ${answersPath ? 'takeAnswer(message.method)' : "answers[message.method] ?? answers['*'] ?? { result: null }"}
  if (reply.hangs) return setInterval(() => {}, 60_000)
  console.log(JSON.stringify({ id: message.id, ...reply, echo }))
})
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

/**
 * Write a fake Claude Code command line that logs each run, lists the plugins and marketplaces it's
 * given, and answers every other command with nothing.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - What the program logs and lists.
 * @param {string} options.logPath - The file the program logs its arguments, working folder and `CLAUDE_CONFIG_DIR` to.
 * @param {object[]} [options.plugins] - What `claude plugin list` prints, by default the Usage mod, installed and newer than any copy.
 * @param {object[]} [options.marketplaces] - What `claude plugin marketplace list` prints, by default none.
 * @param {string} [options.version] - The version `claude --version` prints.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeClaude(filePath, { logPath, plugins = [{ id: 'usage@statumo', version: '999.0.0', scope: 'user' }], marketplaces = [], version = '9.9.9' }) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\\n')
if (args[0] === '--version') console.log(${JSON.stringify(`${version} (Claude Code)`)})
else if (args[0] === 'plugin' && args[1] === 'list') console.log(${JSON.stringify(JSON.stringify(plugins))})
else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'list') console.log(${JSON.stringify(JSON.stringify(marketplaces))})
else if (args[0] === 'plugin') console.log('[]')
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

/**
 * What a fake Antigravity CLI answers `agy usage` with: a weekly Gemini limit a quarter used.
 * @type {object}
 */
const geminiUsageAnswer = {
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [{ buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.75, reset_time: '2099-01-01T00:00:00Z' }] }] } },
}

/**
 * One answer a fake program gives a run: what it prints and how it exits, or that it never answers.
 * @typedef {object} FakeAnswer
 * @property {unknown} [stdout] - What it prints: text as it is, and anything else as JSON.
 * @property {string} [stderr] - What it prints as errors.
 * @property {number} [exitCode] - The code it exits with, by default 0.
 * @property {boolean} [hangs] - Whether it prints nothing and runs until it's stopped.
 */

/**
 * The code a fake program runs to take its next answer from a file of answers: a JSON list, or an
 * object of lists by request method, with `*` for any other method. Each run starts a new process,
 * so each takes the first answer of its list and writes the rest back, and a list's last answer
 * stays for every later run.
 * @param {string} answersPath - The file of answers.
 * @returns {string} Code that defines `takeAnswer(method, fallback)`, which returns the answer for a run or a request's method, or the fallback, when one is given, for a method the file has no list for.
 */
function takeAnswerCode(answersPath) {
  return `function takeAnswer(method, fallback) {
  const all = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(answersPath)}, 'utf8'))
  if (fallback !== undefined && (Array.isArray(all) || !Object.hasOwn(all, method))) return fallback
  const key = Array.isArray(all) ? null : (Object.hasOwn(all, method) ? method : '*')
  const answers = key === null ? all : (all[key] ?? [{ result: null }])
  if (answers.length > 1) require('node:fs').writeFileSync(${JSON.stringify(answersPath)}, JSON.stringify(key === null ? answers.slice(1) : { ...all, [key]: answers.slice(1) }))
  return answers[0]
}`
}

/**
 * Write the answers a fake program gives its runs in turn.
 * @param {string} answersPath - The file of answers.
 * @param {FakeAnswer[] | Record<string, object[]>} answers - The answers, in order, or a list of them for each request method. The last one of a list stays for every later run.
 * @returns {Promise<string>} The file's path.
 */
async function writeFakeAnswers(answersPath, answers) {
  await fs.writeFile(answersPath, JSON.stringify(answers))

  return answersPath
}

/**
 * Write a fake Antigravity CLI that logs each run and answers it: with the same JSON every time, or
 * with the next answer from a file of answers, so one test can have it answer, hang, fail and recover.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - What the program logs and answers.
 * @param {string} options.logPath - The file the program logs its arguments and working folder to.
 * @param {object} [options.answer] - What it prints, by default a successful `agy usage` answer.
 * @param {string} [options.answersPath] - A file of answers, written with `writeFakeAnswers`, that each run takes the next one from instead.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeAgy(filePath, { logPath, answer = geminiUsageAnswer, answersPath }) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
${answersPath ? takeAnswerCode(answersPath) : ''}
const answer = ${answersPath ? 'takeAnswer()' : JSON.stringify({ stdout: answer })}
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
if (answer.hangs) setInterval(() => {}, 60_000)
else {
  if (answer.stdout !== undefined) console.log(typeof answer.stdout === 'string' ? answer.stdout : JSON.stringify(answer.stdout))
  if (answer.stderr !== undefined) console.error(answer.stderr)
  process.exitCode = answer.exitCode ?? 0
}
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

/**
 * Write a fake macOS `security` program that logs each run and prints the password it's given, or
 * exits with 44, as `security` does for an item it can't find. It can also exit with another code, as
 * for a read that's denied, or hang until it's stopped.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - What the program logs and prints.
 * @param {string} options.logPath - The file the program logs its arguments and working folder to.
 * @param {string | null} [options.password] - What `find-generic-password -w` prints, or null for no item.
 * @param {number} [options.exitCode] - A code to exit with instead, printing nothing, such as 51 for a read that's denied.
 * @param {boolean} [options.hangs] - Whether it prints nothing and runs until it's stopped.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeSecurity(filePath, { logPath, password = null, exitCode, hangs = false }) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
const password = ${JSON.stringify(password)}
if (${JSON.stringify(hangs)}) setInterval(() => {}, 60_000)
else if (${JSON.stringify(exitCode ?? null)} !== null) {
  console.error('security: SecKeychainSearchCopyNext: The user name or passphrase you entered is not correct.')
  process.exit(${JSON.stringify(exitCode ?? null)})
} else if (password === null) {
  console.error('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.')
  process.exit(44)
} else console.log(password)
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

/**
 * Write a fake program that starts a child that ignores `SIGTERM`, and runs until it's stopped. Once
 * the child is ready, it writes a file named for its process ID to a folder, holding JSON
 * `{ program, child, args }`: both process IDs and the program's arguments.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - Where it writes and how it stops.
 * @param {string} options.pidFolder - The folder the process IDs go in, which is created.
 * @param {boolean} options.ignoresTerm - Whether the program, too, ignores `SIGTERM`, or exits on it.
 * @returns {Promise<string>} The program's path.
 */
async function writeProgramWithStubbornChild(filePath, { pidFolder, ignoresTerm }) {
  /** The child's code: ignore `SIGTERM`, write both process IDs and the program's arguments, and wait. */
  const childCode = `process.on('SIGTERM', () => {})
require('node:fs').writeFileSync(require('node:path').join(${JSON.stringify(pidFolder)}, process.pid + '.json'), JSON.stringify({ program: process.ppid, child: process.pid, args: JSON.parse(process.argv[1]) }))
setInterval(() => {}, 60_000)`

  await fs.mkdir(pidFolder, { recursive: true })
  await fs.writeFile(filePath, `#!/usr/bin/env node
${ignoresTerm ? "process.on('SIGTERM', () => {})" : ''}
require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}, JSON.stringify(process.argv.slice(2))], { stdio: 'ignore' })
setInterval(() => {}, 60_000)
`)

  await fs.chmod(filePath, 0o755)

  return filePath
}

/**
 * Write a fake program that ignores `SIGTERM` and starts a child that ignores it too. Each run's
 * child writes both process IDs and the program's arguments to a file in a folder once it's ready.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - Where it writes.
 * @param {string} options.pidFolder - The folder the process IDs go in, one JSON file `{ program, child, args }` a run.
 * @returns {Promise<string>} The program's path.
 */
function writeFakeStubbornProgram(filePath, { pidFolder }) {
  return writeProgramWithStubbornChild(filePath, { pidFolder, ignoresTerm: true })
}

/**
 * Write a fake program that exits on `SIGTERM` and leaves behind a child that ignores it. Each run's
 * child writes both process IDs and the program's arguments to a file in a folder once it's ready.
 * @param {string} filePath - Where to write the program.
 * @param {object} options - Where it writes.
 * @param {string} options.pidFolder - The folder the process IDs go in, one JSON file `{ program, child, args }` a run.
 * @returns {Promise<string>} The program's path.
 */
function writeFakeOrphaningProgram(filePath, { pidFolder }) {
  return writeProgramWithStubbornChild(filePath, { pidFolder, ignoresTerm: false })
}

/**
 * Write a fake extension: a manifest with no code, and a program inside it.
 * @param {string} extensionsFolder - The extensions folder.
 * @param {string} id - The extension's id, such as `openai.chatgpt`.
 * @param {string} programPath - Where the program goes, inside the extension's folder.
 * @param {(filePath: string) => Promise<unknown>} writeProgram - Writes the program.
 * @param {string} [version] - The extension's version, which names its folder, such as `openai.chatgpt-1.2.3`.
 * @returns {Promise<string>} The extension's folder.
 */
async function writeFakeExtension(extensionsFolder, id, programPath, writeProgram, version = '0.0.1') {
  /** The extension's publisher and name, and its folder. */
  const [publisher, name] = id.split('.')
  const folder = path.join(extensionsFolder, `${id}-${version}`)

  await fs.mkdir(path.dirname(path.join(folder, programPath)), { recursive: true })
  await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ name, publisher, version, engines: { vscode: '*' } }))
  await writeProgram(path.join(folder, programPath))

  return folder
}

/**
 * Read the JSON lines a fake program logged.
 * @param {string} logPath - The log file.
 * @returns {Promise<any[]>} Each logged line, parsed, or none before the first.
 */
async function readFakeLog(logPath) {
  /** The log's text, or nothing before the first line. */
  const text = await fs.readFile(logPath, 'utf8').catch(() => '')

  return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

export { codexPlatform, geminiUsageAnswer, rateLimitsAnswer, readFakeLog, takeAnswerCode, writeFakeAgy, writeFakeAnswers, writeFakeClaude, writeFakeCodex, writeFakeExtension, writeFakeOrphaningProgram, writeFakeSecurity, writeFakeStubbornProgram }
