/**
 * Program launcher tests.
 * @file Check that every program Statumo starts runs in its private folder, created with mode 0700, and that a run reports which way it failed and is stopped, with everything it started, at its deadline, on its signal, and when the extension stops, with fake programs.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { deactivate } from '../src/extension.js'
import { fetchClaudeUsage, findClaudeCli, readClaudeVersion, runClaudeJson } from '../src/providers/claude/cli.js'
import { readAccessToken } from '../src/providers/claude/resets.js'
import { requestAppServer } from '../src/providers/codex/app-server.js'
import { fetchGeminiLimits } from '../src/providers/gemini/cli.js'
import { runProgram, setProgramFolder, startProgram, stopPrograms } from '../src/programs.js'
import { readFakeLog, writeFakeAgy, writeFakeClaude, writeFakeCodex, writeFakeOrphaningProgram, writeFakeSecurity, writeFakeStubbornProgram } from './support/fake-programs.js'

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

/**
 * Wait until a check passes, polling it.
 * @param {() => Promise<boolean> | boolean} check - The check.
 * @param {number} timeoutMs - How long to wait before failing.
 * @param {string} what - What's awaited, for the failure's message.
 * @returns {Promise<void>} Resolves once the check passes.
 * @throws {Error} When the check still fails after the wait.
 */
async function waitFor(check, timeoutMs, what) {
  /** When to give up. */
  const giveUpAt = Date.now() + timeoutMs

  while (!await check()) {
    if (Date.now() > giveUpAt) throw new Error(`Gave up waiting for ${what}.`)

    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/**
 * Read the process IDs each run of a fake program with a stubborn child wrote, waiting until every run has written them.
 * @param {string} pidFolder - The folder the runs write them to.
 * @param {number} count - How many runs there are.
 * @returns {Promise<{ program: number, child: number, args: string[] }[]>} Each run's process IDs and arguments.
 */
async function readPids(pidFolder, count) {
  /** What the runs wrote so far. */
  let written = []

  await waitFor(async () => {
    written = await Promise.all((await fs.readdir(pidFolder)).map(async name => {
      try {
        return JSON.parse(await fs.readFile(path.join(pidFolder, name), 'utf8'))
      } catch {
        // The child is still writing.
        return null
      }
    }))

    return written.length === count && written.every(Boolean)
  }, 20_000, `${count} runs to write their process IDs to ${pidFolder}`)

  return written
}

/**
 * Each place Statumo starts a program, run with a fake one in its place. The fake is named `claude`,
 * so the search on the PATH finds it in its folder.
 * @type {{ name: string, run: (program: string, options: { timeoutMs: number, signal?: AbortSignal }) => Promise<unknown> }[]}
 */
const launchSites = [
  {
    name: 'the Claude Code usage fetch',

    /**
     * Fetch the usage through the program.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => fetchClaudeUsage(program, env, { timeoutMs }),
  },
  {
    name: 'a Claude Code plugin command',

    /**
     * List the plugins through the program, which a signal can cancel.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @param {AbortSignal} [options.signal] - Stops it early.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, options) => runClaudeJson(program, ['plugin', 'list'], env, options),
  },
  {
    name: 'the Claude Code version read',

    /**
     * Read the program's version.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => readClaudeVersion(program, env, { timeoutMs }),
  },
  {
    name: 'the search for `claude` on the PATH',

    /**
     * Search for `claude` on a PATH that starts with the program's folder.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => findClaudeCli({ extensionPath: undefined, env: { ...env, PATH: `${path.dirname(program)}${path.delimiter}${env.PATH}` }, timeoutMs }),
  },
  {
    name: 'the Antigravity quota command',

    /**
     * Read the Gemini quotas through the program.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => fetchGeminiLimits(program, new AbortController().signal, { timeoutMs }),
  },
  {
    name: 'the Codex app server',

    /**
     * Send the program a request as the Codex app server.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => requestAppServer({ program, codexHome: root, method: 'account/rateLimits/read', params: {}, timeoutMs }),
  },
  {
    name: 'the Keychain read',

    /**
     * Read the Keychain through the program as `security`.
     * @param {string} program - The fake program.
     * @param {object} options - How to run it.
     * @param {number} options.timeoutMs - Its deadline.
     * @returns {Promise<unknown>} What the site returns.
     */
    run: (program, { timeoutMs }) => readAccessToken({ configDirectory: root }, {}, { platform: 'darwin', securityPath: program, timeoutMs }),
  },
]

/**
 * The fake programs that leave a child behind that ignores `SIGTERM`: one that ignores it too, and one that exits on it.
 * @type {{ name: string, write: (filePath: string, options: { pidFolder: string }) => Promise<string> }[]}
 */
const stubbornPrograms = [
  { name: 'stubborn', write: writeFakeStubbornProgram },
  { name: 'orphaning', write: writeFakeOrphaningProgram },
]

/**
 * A run of a fake program with a stubborn child.
 * @typedef {object} StubbornRun
 * @property {string} name - Which fake ran, and with which arguments.
 * @property {{ program: number, child: number }} pids - The program's and its child's process IDs.
 */

/**
 * Start each stubborn fake program through each launch site at once, and wait until each run has
 * started its child. Each fake is written once, as macOS checks each new program the first time it runs.
 * @param {string} label - What the runs are for, which names their folder.
 * @param {object} options - How each site runs its program.
 * @param {number} options.timeoutMs - The deadline.
 * @param {AbortSignal} [options.signal] - Stops each run early, where the site takes a signal.
 * @param {typeof launchSites} [sites] - The launch sites.
 * @returns {Promise<{ runs: StubbornRun[], settled: Promise<void> }>} The runs, and when every site has given up on its run.
 */
async function startStubbornRuns(label, options, sites = launchSites) {
  /** Each fake's name and the folder its runs write to, and when each site gives up on its run, whether it throws or returns nothing. */
  const fakes = []
  const outcomes = []

  for (const fake of stubbornPrograms) {
    /** The fake's folder, the folder its runs write their process IDs to, and the fake. */
    const folder = path.join(root, label, fake.name)
    const pidFolder = path.join(folder, 'pids')
    const program = await fake.write(path.join(folder, 'claude'), { pidFolder })

    outcomes.push(...sites.map(site => site.run(program, options).then(() => {}, () => {})))
    fakes.push({ fake: fake.name, pidFolder })
  }

  /** Each fake's runs, once each has started its child. */
  const started = await Promise.all(fakes.map(async ({ fake, pidFolder }) => (await readPids(pidFolder, sites.length)).map(({ args, ...pids }) => ({ name: `the ${fake} program run with \`${args.join(' ')}\``, pids }))))
  return { runs: started.flat(), settled: Promise.all(outcomes).then(() => {}) }
}

/**
 * Check that neither a run's program nor its child is still running, waiting for them to be cleaned up.
 * @param {StubbornRun[]} runs - The runs.
 * @param {number} timeoutMs - How long to wait.
 * @returns {Promise<void>} Resolves once none is running.
 */
async function assertStopped(runs, timeoutMs) {
  for (const { name, pids } of runs) {
    await waitFor(() => !isRunning(pids.program) && !isRunning(pids.child), timeoutMs, `${name} to stop`)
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
  assert.ok((await fetchGeminiLimits(agy, new AbortController().signal)).limits?.sevenDay)
  assert.deepEqual(await requestAppServer({ program: codex, codexHome: root, method: 'account/rateLimits/read', params: {} }), { ok: true })
  assert.equal((await readAccessToken({ configDirectory: root }, {}, { platform: 'darwin', securityPath: security })).token, 'keychain-token')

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

  assert.equal((await readAccessToken({ configDirectory }, {}, { platform: 'linux', securityPath })).token, 'file-token')
  assert.deepEqual(await readFakeLog(logPath), [])

  assert.equal((await readAccessToken({ configDirectory }, {}, { platform: 'darwin', securityPath })).token, 'file-token')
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

test('stops a program and a child that ignore SIGTERM at each launch site\'s deadline', { skip: isWindows }, async () => {
  /**
   * Each run, with a deadline long enough for the fake to start its child, even on a busy machine
   * where starting seven Node programs at once takes seconds: a run stopped before it wrote its
   * process IDs would leave nothing to check.
   */
  const { runs, settled } = await startStubbornRuns('deadline', { timeoutMs: 10_000 })

  await settled
  await assertStopped(runs, 5000)
})

test('stops a Claude Code plugin command, and the programs it started, when its signal fires', { skip: isWindows }, async () => {
  /** The cancel, and the runs it stops. */
  const controller = new AbortController()
  const { runs, settled } = await startStubbornRuns('signal', { timeoutMs: 60_000, signal: controller.signal }, launchSites.filter(site => site.name === 'a Claude Code plugin command'))

  controller.abort()

  await settled
  await assertStopped(runs, 5000)
})

test('stops each launch site\'s program and the child it left behind when the extension stops', { skip: isWindows }, async () => {
  /** Each run, with a deadline it won't reach. */
  const { runs, settled } = await startStubbornRuns('deactivate', { timeoutMs: 60_000 })

  await deactivate()
  await assertStopped(runs, 1000)
  await settled
})

test('runs nothing without a private folder', async () => {
  setProgramFolder(null)

  try {
    await assert.rejects(runNode(''), /no private folder/)
  } finally {
    setProgramFolder(privateFolder)
  }
})
