/**
 * Opt-in launcher tests.
 * @file Run the Codex and Gemini launchers Statumo writes against fake Codex CLIs and the real wrapper and helper, with the wrapper, the helper, Node or the named Codex CLI missing, with a newer Codex CLI beside it, with folders VS Code lists in `.obsolete`, and with no Node on the PATH.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { codexLauncherScript, geminiLauncherScript } from '../../src/host/launchers.js'
import { codexPlatform, writeFakeExtension } from '../support/fake-programs.js'

/**
 * A temporary folder for the launchers, the fake extensions and their logs.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo launchers '))

/**
 * The repository's waiting wrapper and status-line helper.
 * @type {{ wrapper: string, helper: string }}
 */
const sources = {
  wrapper: path.join(import.meta.dirname, '../../src/providers/codex/waiting-wrapper.js'),
  helper: path.join(import.meta.dirname, '../../src/providers/gemini/statusline.js'),
}

/**
 * The Codex CLI's path inside a fake Codex extension.
 * @type {string}
 */
const codexProgram = path.join('bin', codexPlatform, 'codex')

/**
 * A folder whose PATH holds only the programs the launchers need, and no Node.
 * @type {string}
 */
const toolsFolder = path.join(root, 'tools')

/**
 * How many test folders have been made, so each test gets its own.
 * @type {{ count: number }}
 */
const made = { count: 0 }

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Link the programs the launchers need into a folder, so a PATH can hold them without Node.
 * @returns {Promise<void>} Resolves once they're linked.
 */
async function linkTools() {
  await fs.mkdir(toolsFolder, { recursive: true })

  for (const name of ['sh', 'ls', 'grep', 'sort', 'cat']) {
    /** Where the program is on this system. */
    const found = ['/bin', '/usr/bin'].map(folder => path.join(folder, name)).find(candidate => existsSync(candidate))

    await fs.symlink(found, path.join(toolsFolder, name))
  }
}

if (process.platform !== 'win32') await linkTools()

/**
 * Make a test's own folder.
 * @returns {Promise<string>} The folder.
 */
async function makeFolder() {
  made.count += 1

  /** The folder. */
  const folder = path.join(root, `case ${made.count}`)

  await fs.mkdir(folder, { recursive: true })

  return folder
}

/**
 * Write a fake Codex CLI in `sh`, so it runs without Node, that logs the path it ran from and its arguments.
 * @param {string} logPath - The log, one JSON-free record a run: `run <path>`, an `arg <value>` line for each argument, then `end`.
 * @returns {(filePath: string) => Promise<void>} Writes the program.
 */
function fakeShellCodex(logPath) {
  return async filePath => {
    await fs.writeFile(filePath, `#!/bin/sh
{
  printf 'run %s\\n' "$0"
  for argument in "$@"; do printf 'arg %s\\n' "$argument"; done
  printf 'end\\n'
} >> '${logPath}'
`)

    await fs.chmod(filePath, 0o755)
  }
}

/**
 * Read the runs a fake Codex CLI logged.
 * @param {string} logPath - The log.
 * @returns {Promise<Array<{ program: string, args: string[] }>>} Each run's program and arguments.
 */
async function readRuns(logPath) {
  /** The log's text, or nothing before the first run. */
  const text = await fs.readFile(logPath, 'utf8').catch(() => '')

  /** The runs, as they're read. */
  const runs = []

  for (const line of text.split('\n')) {
    if (line.startsWith('run ')) runs.push({ program: line.slice(4), args: [] })
    else if (line.startsWith('arg ')) runs.at(-1).args.push(line.slice(4))
  }

  return runs
}

/**
 * Run a launcher and collect what it prints.
 * @param {string} launcher - The launcher.
 * @param {string[]} args - Its arguments.
 * @param {object} [options] - How to run it.
 * @param {string} [options.input] - What it reads.
 * @param {boolean} [options.withoutNode] - Whether the PATH holds only the programs the launchers need, and no Node.
 * @param {NodeJS.ProcessEnv} [options.env] - More of its environment.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>} How it exited, and what it printed.
 */
function runLauncher(launcher, args, { input = '', withoutNode = false, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    /** The launcher's process. */
    const child = spawn(launcher, args, { env: { ...process.env, ...(withoutNode ? { PATH: toolsFolder } : {}), ...env }, stdio: ['pipe', 'pipe', 'pipe'] })

    /** What it printed. */
    const output = { stdout: '', stderr: '' }

    child.stdout.on('data', chunk => (output.stdout += chunk))
    child.stderr.on('data', chunk => (output.stderr += chunk))
    child.on('error', reject)
    child.on('close', code => resolve({ code, ...output }))
    child.stdin.end(input)
  })
}

/**
 * Set up a Codex launcher with fake Codex extensions of the given versions.
 * @param {object} options - What the launcher names, and what's installed.
 * @param {string[]} options.versions - The fake Codex extensions' versions.
 * @param {string} options.named - The version the launcher names, whose folder may be missing.
 * @param {string[]} [options.obsolete] - The versions VS Code lists in `.obsolete`.
 * @param {boolean} [options.hasNode] - Whether the Node the launcher names exists.
 * @param {boolean} [options.hasWrapper] - Whether the wrapper the launcher names exists.
 * @returns {Promise<{ launcher: string, logPath: string, extensionsFolder: string }>} The launcher, the fake CLIs' log, and the extensions folder.
 */
async function setUpCodexLauncher({ versions, named, obsolete = [], hasNode = true, hasWrapper = true }) {
  /** The test's folder, its extensions folder, the fake CLIs' log, and the launcher. */
  const folder = await makeFolder()
  const extensionsFolder = path.join(folder, 'extensions')
  const logPath = path.join(folder, 'codex.log')
  const launcher = path.join(folder, 'statumo-codex')

  for (const version of versions) await writeFakeExtension(extensionsFolder, 'openai.chatgpt', codexProgram, fakeShellCodex(logPath), version)

  if (obsolete.length) await fs.writeFile(path.join(extensionsFolder, '.obsolete'), JSON.stringify(Object.fromEntries(obsolete.map(version => [`openai.chatgpt-${version}`, true]))))

  await fs.writeFile(launcher, codexLauncherScript({
    nodePath: hasNode ? process.execPath : path.join(folder, 'missing-node'),
    wrapperPath: hasWrapper ? sources.wrapper : path.join(folder, 'missing-wrapper.js'),
    extensionsFolder,
    codexFolderName: `openai.chatgpt-${named}`,
    codexProgram,
  }), { mode: 0o700 })

  return { launcher, logPath, extensionsFolder }
}

/**
 * The fake CLI's path in a version's folder.
 * @param {string} extensionsFolder - The extensions folder.
 * @param {string} version - The version.
 * @returns {string} The CLI's path.
 */
function codexAt(extensionsFolder, version) {
  return path.join(extensionsFolder, `openai.chatgpt-${version}`, codexProgram)
}

/**
 * Arguments with spaces, quotes and an empty one, which must reach the CLI unchanged.
 * @type {string[]}
 */
const originalArgs = ['exec', '--analytics-default-enabled', 'it\'s "quoted" text', '']

/**
 * The cases that run the Codex launcher with Node and the wrapper, or without one of them.
 * @type {Array<{ name: string, hasNode: boolean, hasWrapper: boolean, withoutNode: boolean }>}
 */
const startCases = [
  { name: 'through the wrapper', hasNode: true, hasWrapper: true, withoutNode: false },
  { name: 'directly when the wrapper is missing', hasNode: true, hasWrapper: false, withoutNode: false },
  { name: 'directly when Node is missing, with no Node on the PATH', hasNode: false, hasWrapper: true, withoutNode: true },
]

for (const { name, hasNode, hasWrapper, withoutNode } of startCases) {
  test(`the Codex launcher runs the named Codex CLI with the original arguments ${name}`, { skip: process.platform === 'win32' }, async () => {
    /** The launcher and its log. */
    const { launcher, logPath, extensionsFolder } = await setUpCodexLauncher({ versions: ['1.0.0'], named: '1.0.0', hasNode, hasWrapper })

    /** How the launcher ended. */
    const result = await runLauncher(launcher, originalArgs, { withoutNode })

    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(await readRuns(logPath), [{ program: codexAt(extensionsFolder, '1.0.0'), args: originalArgs }])
  })

  test(`the Codex launcher runs the newest Codex CLI when the named one is missing or older, ${name}`, { skip: process.platform === 'win32' }, async () => {
    /** A launcher naming a folder that's gone, and one naming an older folder beside a newer one. */
    const missing = await setUpCodexLauncher({ versions: ['1.2.0'], named: '1.1.0', hasNode, hasWrapper })
    const older = await setUpCodexLauncher({ versions: ['1.1.0', '1.2.3', '1.2.30'], named: '1.1.0', hasNode, hasWrapper })

    for (const { launcher } of [missing, older]) assert.equal((await runLauncher(launcher, ['exec', 'hi'], { withoutNode })).code, 0)

    assert.deepEqual(await readRuns(missing.logPath), [{ program: codexAt(missing.extensionsFolder, '1.2.0'), args: ['exec', 'hi'] }])
    assert.deepEqual(await readRuns(older.logPath), [{ program: codexAt(older.extensionsFolder, '1.2.30'), args: ['exec', 'hi'] }])
  })

  test(`the Codex launcher skips folders listed in .obsolete, matching whole names, ${name}`, { skip: process.platform === 'win32' }, async () => {
    /** A launcher where VS Code will delete 1.2.30, whose name starts with 1.2.3's, after going back to 1.2.3. */
    const { launcher, logPath, extensionsFolder } = await setUpCodexLauncher({ versions: ['1.0.0', '1.2.3', '1.2.30'], named: '1.2.30', obsolete: ['1.2.30'], hasNode, hasWrapper })

    assert.equal((await runLauncher(launcher, ['--version'], { withoutNode })).code, 0)
    assert.deepEqual(await readRuns(logPath), [{ program: codexAt(extensionsFolder, '1.2.3'), args: ['--version'] }])
  })
}

test('the Codex launcher exits with a failure code when it finds no Codex CLI', { skip: process.platform === 'win32' }, async () => {
  /** A launcher whose Codex extension is gone. */
  const { launcher } = await setUpCodexLauncher({ versions: [], named: '1.0.0' })

  /** How it ended, with and without Node. */
  const results = [await runLauncher(launcher, ['app-server']), await runLauncher(launcher, ['app-server'], { withoutNode: true })]

  for (const result of results) {
    assert.equal(result.code, 127)
    assert.match(result.stderr, /found no Codex CLI/)
  }
})

test('the wrapper exits with a failure code when it can\'t start Codex', { skip: process.platform === 'win32' }, async () => {
  /** The test's folder. */
  const folder = await makeFolder()

  for (const args of [['--version'], ['app-server']]) {
    /** How the wrapper ended. */
    const result = await runLauncher(process.execPath, [sources.wrapper, path.join(folder, 'missing-codex'), ...args], { env: { CODEX_HOME: folder } })

    assert.equal(result.code, 127)
    assert.match(result.stderr, /Could not launch Codex/)
  }
})

/**
 * Set up a Gemini launcher.
 * @param {object} options - What the launcher names.
 * @param {boolean} [options.hasNode] - Whether the Node it names exists.
 * @param {boolean} [options.hasHelper] - Whether the helper it names exists.
 * @returns {Promise<{ launcher: string, statusFolder: string }>} The launcher, and the folder the helper writes its readings to.
 */
async function setUpGeminiLauncher({ hasNode = true, hasHelper = true }) {
  /** The test's folder, and the launcher. */
  const folder = await makeFolder()
  const launcher = path.join(folder, 'statumo-gemini-statusline')

  await fs.writeFile(launcher, geminiLauncherScript({
    nodePath: hasNode ? process.execPath : path.join(folder, 'missing-node'),
    helperPath: hasHelper ? sources.helper : path.join(folder, 'missing-statusline.js'),
  }), { mode: 0o700 })

  return { launcher, statusFolder: path.join(folder, 'status') }
}

/**
 * What Antigravity passes a status-line command.
 * @type {string}
 */
const statusInput = '{"session_id":"s1","cwd":"/tmp","model":{"display_name":"Gemini"}}'

/**
 * The cases that run the Gemini launcher without the helper, or without Node.
 * @type {Array<{ name: string, hasNode: boolean, hasHelper: boolean, withoutNode: boolean }>}
 */
const missingCases = [
  { name: 'the helper is missing', hasNode: true, hasHelper: false, withoutNode: false },
  { name: 'Node is missing, with no Node on the PATH', hasNode: false, hasHelper: true, withoutNode: true },
]

for (const { name, hasNode, hasHelper, withoutNode } of missingCases) {
  test(`the Gemini launcher copies its input with --passthrough and prints nothing without it when ${name}`, { skip: process.platform === 'win32' }, async () => {
    /** The launcher. */
    const { launcher } = await setUpGeminiLauncher({ hasNode, hasHelper })

    /** How it ended with and without `--passthrough`. */
    const passthrough = await runLauncher(launcher, ['--passthrough'], { input: statusInput, withoutNode })
    const plain = await runLauncher(launcher, [], { input: statusInput, withoutNode })

    assert.deepEqual(passthrough, { code: 0, stdout: statusInput, stderr: '' })
    assert.deepEqual(plain, { code: 0, stdout: '', stderr: '' })
  })
}

test('the Gemini launcher runs the helper, which copies its input with --passthrough', { skip: process.platform === 'win32' }, async () => {
  /** The launcher, and where the helper writes. */
  const { launcher, statusFolder } = await setUpGeminiLauncher({})

  /** How it ended. */
  const result = await runLauncher(launcher, ['--passthrough'], { input: statusInput, env: { STATUMO_GEMINI_STATUS_DIRECTORY: statusFolder } })

  assert.deepEqual(result, { code: 0, stdout: statusInput, stderr: '' })
})
