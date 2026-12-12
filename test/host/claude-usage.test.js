/**
 * Claude Code usage fetch tests.
 * @file Check that Statumo has Claude Code fetch its usage only while the window has focus, and says when a fetch fails, with a fake VS Code API and a fake Claude Code.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'
import { createClaudeUsage } from '../../src/host/claude-usage.js'
import { setProgramFolder } from '../../src/programs.js'
import { fetchClaudeResetGrants, readAccessToken } from '../../src/providers/claude/resets.js'
import { readFakeLog, writeFakeClaude, writeFakeExtension, writeFakeSecurity } from '../support/fake-programs.js'
import { callsTo, fakeContext, reset, setConfiguration, setExtension, window } from '../support/fake-vscode.js'
import { withEmptyPath } from '../support/temp-path.js'

/**
 * A temporary folder for the fake extension, its log, and the Claude profile.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-claude-usage-'))

setProgramFolder(path.join(root, 'run'))

/**
 * Where the fake Claude Code logs its runs.
 * @type {string}
 */
const logPath = path.join(root, 'runs.jsonl')

/**
 * Settings that fetch every 15 minutes and read the usage resets, with a Claude profile in the temporary folder.
 * @type {object}
 */
const settings = { claudeUsageRefreshMinutes: 15, claudeReadUsageResets: true, claudeProfile: { configDirectory: path.join(root, 'profile'), usesConfigDirVariable: true } }

/**
 * What the Claude reader sees after reloading with a fresh cache and Claude Code idle.
 * @type {import('../../src/providers/claude/usage-fetch.js').CacheState}
 */
const idleState = { cachedAt: new Date(), activeAt: null, access: 'subscription' }

beforeEach(() => {
  reset()
  setConfiguration({ 'statumo.claude.configDirectoryOverride': path.join(root, 'profile') })
})

after(() => fs.rm(root, { recursive: true, force: true }))

test('fetches initial resets on focus even with a fresh cache and no Claude activity', async () => {
  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(root, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath }))

  setExtension('anthropic.claude-code', extensionPath)

  /** Resolves once a fetch succeeds. */
  const { promise: fetched, resolve } = Promise.withResolvers()

  /** The fetcher under test. */
  const usage = createClaudeUsage({
    onChange: resolve,
    log: {
      /**
       * Ignore a warning.
       * @returns {void}
       */
      warn: () => {},
    },
  })

  window.state.focused = false
  usage.readResets(idleState, settings, new Date(), 'account-a')
  await delay(200)

  assert.deepEqual(await readFakeLog(logPath), [])

  window.state.focused = true
  usage.readResets(idleState, settings, new Date(), 'account-a')
  await fetched

  /** The runs the fetch made. */
  const runs = await readFakeLog(logPath)
  assert.equal(runs.at(-1).args.at(-1), '/usage')
})

test('says a failed fetch couldn\'t have Claude Code fetch its usage', async () => {
  /** The warnings logged. */
  const warnings = []

  /** The fetcher under test, with no Claude Code to find. */
  const usage = createClaudeUsage({
    /**
     * Fail the test if a fetch succeeds.
     * @returns {void}
     */
    onChange: () => assert.fail('No fetch should succeed'),
    log: {
      /**
       * Record a failure logged at the debug level.
       * @param {string} message - The failure.
       * @returns {void}
       */
      debug: message => warnings.push(message),
    },
  })

  await withEmptyPath(() => usage.fetchNow())

  assert.deepEqual(callsTo('showWarningMessage'), [['Couldn’t have Claude Code fetch its usage. See the Statumo output for details.']])
  assert.match(warnings[0], /command line wasn’t found/)
  assert.deepEqual(usage.sources(settings).map(state => [state.id, state.reason, state.succeededAt]), [['usageFetch', 'notFound', null], ['usageResets', null, null]])
})

/**
 * The environment variables that make Claude Code skip the reset request, cleared while the reset tests run.
 * @type {string[]}
 */
const overrideVariables = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_CUSTOM_OAUTH_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']

/**
 * The account and config file the reset tests read for.
 * @type {{ accountUuid: string, configFile: string }}
 */
const owner = { accountUuid: 'account-a', configFile: path.join(root, 'profile', '.claude.json') }

/**
 * An answer from Anthropic's usage request with one grant of two resets.
 * @type {object}
 */
const grantsAnswer = { cedar_ember: { eligible: true, grants: [{ paused: false, resets_left: 2, starts_at: null, ends_at: '2099-01-01T00:00:00Z' }] } }

/**
 * Write the profile's subscription account, and a credentials file with a current token unless told not to.
 * @param {object} [options] - What to write.
 * @param {boolean} [options.credentials] - Whether to write `.credentials.json`.
 * @param {number} [options.expiresAt] - When the stored token expires.
 * @returns {Promise<void>} Resolves once written.
 */
async function writeProfile({ credentials = true, expiresAt = Date.now() + 3_600_000 } = {}) {
  /** The profile's folder. */
  const folder = path.join(root, 'profile')

  await fs.rm(folder, { recursive: true, force: true })
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(owner.configFile, JSON.stringify({ oauthAccount: { accountUuid: owner.accountUuid, billingType: 'stripe_subscription' } }))

  if (credentials) await fs.writeFile(path.join(folder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'file-token', expiresAt } }))
}

/**
 * Make a stub of `fetch` that answers each request with the next answer: a status, body and headers, or an error it throws.
 * @param {({ status: number, body?: unknown, headers?: Record<string, string> } | Error)[]} answers - The answers, in order.
 * @returns {{ fetch: typeof globalThis.fetch, requests: string[] }} The stub, and the token each request sent.
 */
function stubFetch(answers) {
  /** The token each request sent. */
  const requests = []

  return {
    requests,

    /**
     * Answer a request with the next answer.
     * @param {string} url - The request's address.
     * @param {RequestInit} init - The request's options.
     * @returns {Promise<Response>} The answer.
     */
    fetch: async (url, init) => {
      requests.push(init.headers.Authorization)

      /** The answer to give. */
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: answer.headers })
    },
  }
}

/**
 * Create the controller with a fake Claude Code, a stub of `fetch`, and optionally a fake `security`.
 * @param {object} options - What it uses.
 * @param {typeof globalThis.fetch} options.fetch - Makes the reset request.
 * @param {import('../../src/providers/claude/resets.js').KeychainOptions} [options.keychain] - Where the Keychain is read.
 * @param {import('../../src/host/claude-usage.js').ResetInventory | null} [options.resetInventory] - The grants to start with.
 * @param {() => void} [options.onChange] - Called after each fetch.
 * @param {object} [options.globalState] - Statumo's global state, where the Claude Code version is saved.
 * @param {string} [options.version] - The version the fake Claude Code prints.
 * @param {() => Date} [options.now] - Gives the time the fetches and their waits go by.
 * @returns {Promise<ReturnType<typeof createClaudeUsage>>} The controller.
 */
async function createResetController({ fetch, keychain = { platform: 'linux' }, resetInventory = null, onChange = () => {}, globalState, version, now }) {
  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(root, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath, ...(version && { version }) }))

  setExtension('anthropic.claude-code', extensionPath)

  return createClaudeUsage({
    onChange,
    log: {
      /**
       * Ignore a warning.
       * @returns {void}
       */
      warn: () => {},
    },
    fetch,
    keychain,
    resetInventory,
    globalState,
    machineId: 'machine-a',
    now,

    /**
     * Give no random part, so waits are exact.
     * @returns {number} Zero.
     */
    random: () => 0,
  })
}

/**
 * Run a test with the environment variables that skip the reset request cleared, and restore them after.
 * @param {import('node:test').TestContext} t - The test.
 * @returns {void}
 */
function clearOverrides(t) {
  /** The variables' values to restore. */
  const saved = Object.fromEntries(overrideVariables.map(name => [name, process.env[name]]))

  for (const name of overrideVariables) delete process.env[name]

  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
}

test('keeps Claude’s reset grants with their read time when a reset request fails, or gets a 429 or a 500, and clears them on a 401', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()

  /** The answers, in order: two resets, then no connection, a 429, a 500, and a 401. */
  const stub = stubFetch([{ status: 200, body: grantsAnswer }, new TypeError('fetch failed'), { status: 429 }, { status: 500 }, { status: 401 }])
  const usage = await createResetController({ fetch: stub.fetch })

  await usage.fetchNow()

  /** The first summary, and when its grants were read. */
  const first = usage.summarizeResets(owner, new Date())

  assert.deepEqual(first, { availableCount: 2, expiresAt: new Date('2099-01-01T00:00:00Z') })

  /** When the grants were read, at most now. */
  const readBefore = new Date()

  for (let attempt = 0; attempt < 3; attempt++) {
    await usage.fetchNow()

    /** The summary kept after the failed request. */
    const kept = usage.summarizeResets(owner, new Date())

    assert.equal(kept.availableCount, 2)
    assert.equal(kept.isKept, true)
    assert.ok(kept.observedAt <= readBefore)
  }

  await usage.fetchNow()

  assert.equal(usage.summarizeResets(owner, new Date()), null)
  assert.deepEqual(stub.requests, Array(5).fill('Bearer file-token'))
})

test('lists each fetch’s last attempt, success, reading and failure, switched off by its setting, and saves the Claude Code version the reset read finds', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()

  /** Statumo's global state, the answers in order: two resets, an answer without the reset program, and a 500, and the controller. */
  const { globalState } = fakeContext()
  const stub = stubFetch([{ status: 200, body: grantsAnswer }, { status: 200, body: {} }, { status: 500 }])
  const usage = await createResetController({ fetch: stub.fetch, globalState, version: '2.1.330' })

  assert.deepEqual(usage.sources(settings), [
    { id: 'usageFetch', attemptedAt: null, durationMs: null, succeededAt: null, readingAt: null, reason: null, nextAttemptAt: null, isOff: false },
    { id: 'usageResets', attemptedAt: null, durationMs: null, succeededAt: null, readingAt: null, reason: null, nextAttemptAt: null, isOff: false },
  ])

  /** When the first fetch began, at the earliest. */
  const before = new Date()

  await usage.fetchNow()

  /** The two inputs after the first fetch. */
  const [fetched, answered] = usage.sources(settings)

  assert.ok(fetched.succeededAt >= before)
  assert.ok(fetched.durationMs >= 0 && answered.durationMs >= 0)
  assert.deepEqual([answered.reason, answered.readingAt, answered.succeededAt], [null, answered.attemptedAt, answered.attemptedAt])
  assert.equal(usage.claudeVersion(settings).version, '2.1.330')
  assert.ok(usage.claudeVersion(settings).readAt >= before)

  await usage.fetchNow()

  /** The reset request after an answer without the reset program, which succeeds and gives no reading. */
  const empty = usage.sources(settings)[1]

  assert.ok(empty.succeededAt > answered.succeededAt)
  assert.equal(empty.readingAt, answered.readingAt)

  await usage.fetchNow()

  /** The reset request after a 500. */
  const failed = usage.sources(settings)[1]

  assert.deepEqual([failed.reason, failed.succeededAt, failed.readingAt], ['unreachable', empty.succeededAt, answered.readingAt])
  assert.deepEqual(usage.sources({ ...settings, claudeUsageRefreshMinutes: 0, claudeReadUsageResets: false }).map(state => state.isOff), [true, true])
})

test('with a fake `security`, a missing Keychain item clears the grants, a denied or timed-out read keeps them, and an expired token keeps them without a request', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)

  /** The grants to start each case with, read an hour ago. */
  const readAt = new Date(Date.now() - 3_600_000)
  const seeded = { ...owner, grants: [{ count: 1, startsAt: null, expiresAt: new Date('2099-01-01T00:00:00Z') }], readAt }

  /** Each case: its fake `security`, whether a credentials file is there, and whether the grants are kept. */
  const cases = [
    { name: 'a missing item', security: {}, credentials: false, kept: false },
    { name: 'a denied read', security: { exitCode: 51 }, credentials: false, kept: true },
    { name: 'a read past its deadline', security: { hangs: true }, credentials: false, kept: true },
    { name: 'an expired token', security: { password: JSON.stringify({ claudeAiOauth: { accessToken: 'old-token', expiresAt: Date.now() - 1000 } }) }, credentials: false, kept: true },
  ]

  for (const entry of cases) {
    await writeProfile({ credentials: entry.credentials })

    /** The fake `security`, the stub of `fetch`, and the controller. */
    const securityPath = await writeFakeSecurity(path.join(root, `security-${cases.indexOf(entry)}`), { logPath: path.join(root, 'security.jsonl'), ...entry.security })
    const stub = stubFetch([{ status: 200, body: grantsAnswer }])
    const usage = await createResetController({ fetch: stub.fetch, keychain: { platform: 'darwin', securityPath, timeoutMs: entry.security.hangs ? 1000 : 30_000 }, resetInventory: seeded })

    await usage.fetchNow()

    /** The summary after the read. */
    const summary = usage.summarizeResets(owner, new Date())

    assert.deepEqual(stub.requests, [], entry.name)

    if (entry.kept) assert.deepEqual(summary, { availableCount: 1, expiresAt: new Date('2099-01-01T00:00:00Z'), isKept: true, observedAt: readAt }, entry.name)
    else assert.equal(summary, null, entry.name)
  }
})

test('after a reset request that fails, no fetch starts at the next interval until Claude Code is used again', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()
  await fs.rm(logPath, { force: true })

  /** Resolves after each fetch. */
  let fetched = Promise.withResolvers()

  /** The stub, whose every reset request fails. */
  const stub = stubFetch([new TypeError('fetch failed'), new TypeError('fetch failed')])

  /** The controller. */
  const usage = await createResetController({
    fetch: stub.fetch,

    /**
     * Note that a fetch finished.
     * @returns {void}
     */
    onChange: () => fetched.resolve(),
  })

  /**
   * Count the fake Claude Code's usage fetches.
   * @returns {Promise<number>} How many ran.
   */
  const countFetches = async () => (await readFakeLog(logPath)).filter(run => run.args.at(-1) === '/usage').length

  /** The first check's time, and the cache as Claude Code just wrote it. */
  const start = new Date()
  const state = { cachedAt: start, activeAt: null, access: 'subscription' }

  window.state.focused = true
  usage.readResets(state, settings, start, owner.accountUuid)
  await fetched.promise

  assert.equal(await countFetches(), 1)
  assert.equal(stub.requests.length, 1)

  fetched = Promise.withResolvers()
  usage.readResets(state, settings, new Date(start.getTime() + 20 * 60_000), owner.accountUuid)
  await delay(200)

  assert.equal(await countFetches(), 1)

  usage.readResets({ ...state, activeAt: new Date(start.getTime() + 19 * 60_000) }, settings, new Date(start.getTime() + 20 * 60_000), owner.accountUuid)
  await fetched.promise

  assert.equal(await countFetches(), 2)
})

test('tells each reset read’s outcome and reason apart, with no raw text', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()

  /** The fake Claude Code, one whose version banner Statumo doesn't recognize, and their environment. */
  const cli = await writeFakeClaude(path.join(root, 'claude-outcomes'), { logPath })
  const oddCli = await writeFakeClaude(path.join(root, 'claude-odd'), { logPath, version: 'next' })
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'profile') }

  /** Each answer to the request, and the outcome it should give. */
  const cases = [
    [{ status: 200, body: grantsAnswer }, { outcome: 'answered', grants: [{ count: 2, startsAt: null, expiresAt: new Date('2099-01-01T00:00:00Z') }] }],
    [{ status: 200, body: {} }, { outcome: 'answered', grants: null }],
    [new TypeError('fetch failed'), { outcome: 'failed', reason: 'unreachable' }],
    [new DOMException('The operation timed out.', 'TimeoutError'), { outcome: 'failed', reason: 'timeout' }],
    [{ status: 429 }, { outcome: 'failed', reason: 'unreachable' }],
    [{ status: 503 }, { outcome: 'failed', reason: 'unreachable' }],
    [{ status: 400 }, { outcome: 'failed', reason: 'refused' }],
    [{ status: 401 }, { outcome: 'signedOut' }],
    [{ status: 403 }, { outcome: 'signedOut' }],
    [{ status: 200, body: [] }, { outcome: 'failed', reason: 'invalidResponse' }],
  ]

  for (const [answer, expected] of cases) {
    assert.deepEqual(await fetchClaudeResetGrants({ configDirectory: path.join(root, 'profile') }, { cli, env }, { fetch: stubFetch([answer]).fetch, keychain: { platform: 'linux' } }), expected)
  }

  assert.deepEqual(await fetchClaudeResetGrants({ configDirectory: path.join(root, 'profile') }, { cli: oddCli, env }, { fetch: stubFetch([]).fetch, keychain: { platform: 'linux' } }), { outcome: 'failed', reason: 'invalidResponse' })
  assert.deepEqual(await fetchClaudeResetGrants({ configDirectory: path.join(root, 'profile') }, { cli, env: { ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' } }, { fetch: stubFetch([]).fetch }), { outcome: 'answered', grants: null })
})

test('tells a stored sign-in that’s missing, denied, late, expired or unreadable apart', { skip: process.platform === 'win32' }, async () => {
  /** A profile with no credentials file, and the fakes' log. */
  const configDirectory = path.join(root, 'sign-in')
  const securityLog = path.join(root, 'security-reasons.jsonl')

  await fs.mkdir(configDirectory, { recursive: true })

  /**
   * Read the token through a fake `security`.
   * @param {object} security - How the fake answers.
   * @param {number} [timeoutMs] - Its deadline.
   * @returns {Promise<import('../../src/providers/claude/resets.js').TokenRead>} How the read ended.
   */
  const readWith = async (security, timeoutMs = 30_000) => {
    /** The fake `security`. */
    const securityPath = await writeFakeSecurity(path.join(root, `security-reasons-${JSON.stringify(security).length}-${timeoutMs}`), { logPath: securityLog, ...security })

    return readAccessToken({ configDirectory }, {}, { platform: 'darwin', securityPath, timeoutMs })
  }

  assert.deepEqual(await readWith({}), { outcome: 'signedOut' })
  assert.deepEqual(await readWith({ exitCode: 51 }), { outcome: 'failed', reason: 'unreadable' })
  assert.deepEqual(await readWith({ hangs: true }, 1000), { outcome: 'failed', reason: 'timeout' })
  assert.deepEqual(await readWith({ password: JSON.stringify({ claudeAiOauth: { accessToken: 'old', expiresAt: Date.now() - 1000 } }) }), { outcome: 'skipped' })
  assert.deepEqual(await readWith({ password: 'not json' }), { outcome: 'failed', reason: 'invalidResponse' })
  assert.deepEqual(await readWith({ password: JSON.stringify({ mcpOAuth: {} }) }), { outcome: 'signedOut' })

  await fs.writeFile(path.join(configDirectory, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'file-token', expiresAt: Date.now() + 60_000 } }))

  assert.deepEqual(await readWith({ exitCode: 51 }), { outcome: 'answered', token: 'file-token' })

  if (process.getuid?.() !== 0) {
    await fs.chmod(path.join(configDirectory, '.credentials.json'), 0o000)
    assert.deepEqual(await readAccessToken({ configDirectory }, {}, { platform: 'linux' }), { outcome: 'failed', reason: 'unreadable' })
  }
})

test('with statumo.claude.fetchAvailableUsageResets off, or of the wrong type, sends no reset request, starts no first read, hides the grants, and still fetches the usage', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()
  await fs.rm(logPath, { force: true })

  for (const value of [false, 'true']) {
    reset()
    setConfiguration({ 'statumo.claude.configDirectoryOverride': path.join(root, 'profile'), 'statumo.claude.fetchAvailableUsageResets': value })

    /** The stub, which records any request that goes out, and the fetches seen. */
    const stub = stubFetch([])
    const fetched = { count: 0 }

    /** The controller, holding grants for the account. */
    const usage = await createResetController({
      fetch: stub.fetch,
      resetInventory: { ...owner, grants: [{ count: 1, startsAt: null, expiresAt: new Date('2099-01-01T00:00:00Z') }], readAt: new Date() },

      /**
       * Count a fetch that finished.
       * @returns {void}
       */
      onChange: () => {
        fetched.count += 1
      },
    })

    window.state.focused = true

    assert.equal(usage.readResets(idleState, { ...settings, claudeReadUsageResets: false }, new Date(), owner.accountUuid), null)
    assert.equal(usage.summarizeResets(owner, new Date()), null)

    await delay(200)

    assert.deepEqual(await readFakeLog(logPath), [], 'no first reset read is due')

    await usage.fetchNow()

    assert.equal(fetched.count, 1)
    assert.equal((await readFakeLog(logPath)).filter(run => run.args.at(-1) === '/usage').length, 1)
    assert.deepEqual(stub.requests, [])
    assert.deepEqual(callsTo('showWarningMessage'), [])

    await fs.rm(logPath, { force: true })
  }
})

/**
 * Count the fake Claude Code's usage fetches.
 * @returns {Promise<number>} How many ran.
 */
async function countUsageFetches() {
  return (await readFakeLog(logPath)).filter(run => run.args.at(-1) === '/usage').length
}

test('a 429 with Retry-After holds off the automatic fetch and the reset request for up to an hour, in a second window and after a reload, while a manual fetch still runs', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()
  await fs.rm(logPath, { force: true })

  /** The fake clock's start and minutes since, the global state every window shares, and the answers: a 429 asking for an hour, then two resets twice. */
  const start = new Date('2026-12-11T09:00:00Z').getTime()
  const clock = { minutes: 0 }
  const { globalState } = fakeContext()
  const stub = stubFetch([{ status: 429, headers: { 'Retry-After': '3600' } }, { status: 200, body: grantsAnswer }, { status: 200, body: grantsAnswer }])

  /**
   * Read the fake clock.
   * @returns {Date} The fake time.
   */
  const now = () => new Date(start + clock.minutes * 60_000)

  /** Resolves after a fetch in the reloaded window. */
  const fetched = Promise.withResolvers()

  /** The first window, and a second one, on the fake clock. */
  const first = await createResetController({ fetch: stub.fetch, globalState, now })
  const second = await createResetController({ fetch: stub.fetch, globalState, now })

  /** A window after a reload, on the fake clock. */

  const reloaded = await createResetController({
    fetch: stub.fetch,
    globalState,
    now,

    /**
     * Note that a fetch finished.
     * @returns {void}
     */
    onChange: () => fetched.resolve(),
  })

  /**
   * Give what the Claude reader sees at the fake time: a cache 20 minutes old, and Claude Code used since.
   * @returns {import('../../src/providers/claude/usage-fetch.js').CacheState} The state.
   */
  const dueState = () => ({ cachedAt: new Date(now().getTime() - 20 * 60_000), activeAt: new Date(now().getTime() - 60_000), access: 'subscription' })

  window.state.focused = true
  await first.fetchNow()

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [1, 1])

  clock.minutes = 30
  second.readResets(dueState(), settings, now(), owner.accountUuid)
  clock.minutes = 59
  reloaded.readResets(dueState(), settings, now(), owner.accountUuid)
  await delay(200)

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [1, 1])
  assert.deepEqual(reloaded.sources(settings).map(state => [state.id, state.nextAttemptAt]), [['usageFetch', new Date(start + 60 * 60_000)], ['usageResets', new Date(start + 60 * 60_000)]])

  await second.fetchNow()

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [2, 2])

  clock.minutes = 61
  reloaded.readResets(dueState(), settings, now(), owner.accountUuid)
  await fetched.promise

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [3, 3])
  assert.deepEqual(reloaded.sources(settings).map(state => state.nextAttemptAt), [null, null])
})

test('a failing reset request waits longer on its own, and while it waits the automatic fetch runs claude -p alone and keeps the grants', { skip: process.platform === 'win32' }, async t => {
  clearOverrides(t)
  await writeProfile()
  await fs.rm(logPath, { force: true })

  /** The fake clock's start and minutes since, and the stub, whose every reset request fails. */
  const start = new Date('2026-12-11T09:00:00Z').getTime()
  const clock = { minutes: 0 }
  const stub = stubFetch([{ status: 200, body: grantsAnswer }, new TypeError('fetch failed'), new TypeError('fetch failed')])

  /**
   * Read the fake clock.
   * @returns {Date} The fake time.
   */
  const now = () => new Date(start + clock.minutes * 60_000)

  /** Resolves after each fetch. */
  let fetched = Promise.withResolvers()

  /** The controller. */
  const usage = await createResetController({
    fetch: stub.fetch,
    now,

    /**
     * Note that a fetch finished.
     * @returns {void}
     */
    onChange: () => fetched.resolve(),
  })

  /**
   * Move the fake clock, and run the fetch that's due with Claude Code used a minute before.
   * @param {number} minutes - The minutes since the start.
   * @returns {Promise<void>} Resolves once the fetch finishes.
   */
  const fetchAt = async minutes => {
    clock.minutes = minutes
    fetched = Promise.withResolvers()
    usage.readResets({ cachedAt: new Date(now().getTime() - 20 * 60_000), activeAt: new Date(now().getTime() - 60_000), access: 'subscription' }, settings, now(), owner.accountUuid)
    await fetched.promise

    // The fetcher lets the next fetch start only once this one has settled, just after it reports success.
    await delay(10)
  }

  window.state.focused = true
  await usage.fetchNow()
  await fetchAt(16)
  await fetchAt(32)

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [3, 3])

  await fetchAt(48)

  assert.deepEqual([await countUsageFetches(), stub.requests.length], [4, 3])
  assert.deepEqual(usage.sources(settings).map(state => [state.id, state.reason, state.nextAttemptAt]), [['usageFetch', null, null], ['usageResets', 'unreachable', new Date(start + (32 + 30) * 60_000)]])
  assert.equal(usage.summarizeResets(owner, now()).availableCount, 2)
})
