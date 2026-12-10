/**
 * Program launcher tests.
 * @file Check that every program Statumo starts runs in its private folder, created with mode 0700, and that a run reports which way it failed and is stopped at its deadline, on its signal, and when the extension stops, with fake programs.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fetchClaudeUsage, findClaudeCli, readClaudeVersion, runClaudeJson } from '../src/providers/claude/cli.js'
import { readAccessToken } from '../src/providers/claude/resets.js'
import { requestAppServer } from '../src/providers/codex/app-server.js'
import { fetchGeminiLimits } from '../src/providers/gemini/cli.js'
import { runProgram, setProgramFolder, startProgram, stopPrograms } from '../src/programs.js'
import { readFakeLog, writeFakeAgy, writeFakeClaude, writeFakeCodex, writeFakeSecurity } from './support/fake-programs.js'

/**
 * A temporary folder for the fake programs, their logs, and the private folder.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-programs-'))

/**
 * The private folder programs run in, as the extension names one in its global storage.
 * @type {string}
 */
const privateFolder = path.join(root, 'storage', 'run')

/**
 * Whether the tests run on Windows, where folders have no Unix mode and fake programs need Node to start them.
 * @type {boolean}
 */
const isWindows = process.platform === 'win32'

/**
 * An environment that finds Node, which starts the fake programs, and nothing else Statumo runs.
 * @type {NodeJS.ProcessEnv}
 */
const env = { ...process.env, PATH: path.dirname(process.execPath) }

setProgramFolder(privateFolder)

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Give the private folder's real path, which a program sees as its working folder.
 * @returns {Promise<string>} The path, with links resolved.
 */
function realPrivateFolder() {
  return fs.realpath(privateFolder)
}

/**
 * Run a line of JavaScript as a program through the launcher.
 * @param {string} code - The JavaScript.
 * @param {object} [options] - How to run it.
 * @param {number} [options.timeoutMs] - Its deadline.
 * @param {AbortSignal} [options.signal] - Stops it early.
 * @param {number} [options.maxOutputBytes] - Its output limit.
 * @returns {Promise<{ stdout: string, stderr: string }>} What it printed.
 */
function runNode(code, { timeoutMs = 10_000, signal, maxOutputBytes } = {}) {
  return runProgram(process.execPath, ['-e', code], { timeoutMs, signal, maxOutputBytes })
}

/**
 * Tell whether a process is still running.
 * @param {number} pid - Its process ID.
 * @returns {boolean} True while it runs.
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('runs a program in the private folder, created with mode 0700, and tightens one that was left open', { skip: isWindows }, async () => {
  /** What the program reports as its working folder. */
  const { stdout } = await runNode('console.log(process.cwd())')

  assert.equal(stdout.trim(), await realPrivateFolder())
  assert.equal((await fs.stat(privateFolder)).mode & 0o777, 0o700)

  await fs.chmod(privateFolder, 0o755)
  await runNode('')

  assert.equal((await fs.stat(privateFolder)).mode & 0o777, 0o700)
})

test('runs each program Statumo starts in the private folder', { skip: isWindows }, async () => {
  /** The fake programs, and the file each logs its runs to. */
  const claude = await writeFakeClaude(path.join(root, 'claude'), { logPath: path.join(root, 'claude.jsonl') })
  const agy = await writeFakeAgy(path.join(root, 'agy'), { logPath: path.join(root, 'agy.jsonl') })
  const codex = await writeFakeCodex(path.join(root, 'codex'), { answers: { '*': { result: { ok: true } } }, logPath: path.join(root, 'codex.jsonl') })
  const password = JSON.stringify({ claudeAiOauth: { accessToken: 'keychain-token', expiresAt: Date.now() + 3_600_000 } })
  const security = await writeFakeSecurity(path.join(root, 'security'), { logPath: path.join(root, 'security.jsonl'), password })

  /** A folder holding only a `claude` on the PATH, for the search that finds it there. */
  const pathFolder = path.join(root, 'path')

  await fs.mkdir(pathFolder)
  await fs.copyFile(claude, path.join(pathFolder, 'claude'))

  assert.equal(await findClaudeCli({ extensionPath: undefined, env: { ...env, PATH: `${pathFolder}${path.delimiter}${env.PATH}` } }), 'claude')

  await fetchClaudeUsage(claude, env)
  assert.equal(await readClaudeVersion(claude, env), '9.9.9')
  assert.ok(Array.isArray(await runClaudeJson(claude, ['plugin', 'list'], env)))
  assert.ok((await fetchGeminiLimits(agy, new AbortController().signal))?.sevenDay)
  assert.deepEqual(await requestAppServer({ program: codex, codexHome: root, method: 'account/rateLimits/read', params: {} }), { ok: true })
  assert.equal(await readAccessToken({ configDirectory: root }, {}, { platform: 'darwin', securityPath: security }), 'keychain-token')

  /** The fake Claude Code's runs. */
  const claudeRuns = await readFakeLog(path.join(root, 'claude.jsonl'))

  /** Every run each fake logged. */
  const runs = [
    ...claudeRuns,
    ...await readFakeLog(path.join(root, 'agy.jsonl')),
    ...await readFakeLog(path.join(root, 'codex.jsonl')),
    ...await readFakeLog(path.join(root, 'security.jsonl')),
  ]

  assert.deepEqual(claudeRuns.map(run => run.args[0]), ['--version', '-p', '--version', 'plugin'])
  assert.equal(runs.length, 7)
  assert.deepEqual(new Set(runs.map(run => run.cwd)), new Set([await realPrivateFolder()]))
})

test('reads the Keychain only on macOS, and falls back to the credentials file when it has no item', { skip: isWindows }, async () => {
  /** The fake `security` with no item, its log, and a profile whose credentials file holds a token. */
  const logPath = path.join(root, 'security-empty.jsonl')
  const securityPath = await writeFakeSecurity(path.join(root, 'security-empty'), { logPath })
  const configDirectory = path.join(root, 'profile')

  await fs.mkdir(configDirectory, { recursive: true })
  await fs.writeFile(path.join(configDirectory, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'file-token', expiresAt: Date.now() + 3_600_000 } }))

  assert.equal(await readAccessToken({ configDirectory }, {}, { platform: 'linux', securityPath }), 'file-token')
  assert.deepEqual(await readFakeLog(logPath), [])

  assert.equal(await readAccessToken({ configDirectory }, {}, { platform: 'darwin', securityPath }), 'file-token')
  assert.deepEqual((await readFakeLog(logPath)).map(run => run.args), [['find-generic-password', '-s', 'Claude Code-credentials', '-w']])
})

test('reports a program that exits with an error with its code and what it printed', async () => {
  /** The failure. */
  const error = await runNode('process.stdout.write("out"); process.stderr.write("err"); process.exit(3)').catch(failure => failure)

  assert.equal(error.kind, 'exited')
  assert.equal(error.code, 3)
  assert.equal(error.stdout, 'out')
  assert.equal(error.stderr, 'err')
})

test('reports a program that can\'t be started as not found', async () => {
  await assert.rejects(runProgram(path.join(root, 'missing'), [], { timeoutMs: 5000 }), { kind: 'notFound' })
})

test('stops a program at its deadline, on its signal, and once it prints too much', async () => {
  await assert.rejects(runNode('setTimeout(() => {}, 60_000)', { timeoutMs: 200 }), { kind: 'timeout' })

  /** The cancel for the next run. */
  const controller = new AbortController()

  setTimeout(() => controller.abort(), 200)
  await assert.rejects(runNode('setTimeout(() => {}, 60_000)', { signal: controller.signal }), { kind: 'aborted' })
  await assert.rejects(runNode('process.stdout.write("x".repeat(4096)); setTimeout(() => {}, 60_000)', { maxOutputBytes: 1024 }), { kind: 'outputLimit' })
  await assert.rejects(runNode('', { signal: AbortSignal.abort() }), { kind: 'aborted' })
})

test('stops every program still running when the extension stops, and waits until each is stopped', { skip: isWindows }, async () => {
  /** A program that would run for a minute. */
  const { child } = await startProgram(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })

  /** When the stop started. */
  const startedAt = Date.now()

  assert.ok(isRunning(child.pid))
  await stopPrograms()

  assert.ok(Date.now() - startedAt >= 1900, 'the stop waits for the follow-up SIGKILL')
  assert.equal(isRunning(child.pid), false)
})

test('runs nothing without a private folder', async () => {
  setProgramFolder(null)

  try {
    await assert.rejects(runNode(''), /no private folder/)
  } finally {
    setProgramFolder(privateFolder)
  }
})
