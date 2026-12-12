/**
 * Codex usage reset command tests.
 * @file Check that using a Codex usage reset reads the resets first, asks before using one, retries reads without details, keeps to one Codex home, and keeps a reset whose outcome is unknown in the Codex home so a retry reuses its key, and that an app server that answers wrongly leaves the logs' limits showing, with a fake Codex program.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { createCodexResets } from '../../src/host/codex-resets.js'
import { createCodexWaits } from '../../src/host/codex-waits.js'
import { createCodexSignInFile } from '../../src/host/codex-sign-in.js'
import { createCodexAccount, fingerprintAccount } from '../../src/providers/codex/account.js'
import { forgetRememberedReset, readRememberedReset, rememberedResetPath, rewriteRememberedReset } from '../../src/providers/codex/remembered-reset.js'
import { createTools } from '../../src/providers/index.js'
import { setProgramFolder } from '../../src/programs.js'
import { buildTooltip } from '../../src/view/tooltip/index.js'
import { codexPlatform, readFakeLog, writeFakeAnswers, writeFakeCodex, writeFakeExtension } from '../support/fake-programs.js'
import { answerWith, calls, callsTo, reset, setExtension, window } from '../support/fake-vscode.js'

/**
 * A temporary folder for the fake programs and their logs.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-codex-resets-'))

setProgramFolder(path.join(root, 'run'))

/**
 * The method that reads the live status, and the one that uses a reset.
 * @type {{ read: string, consume: string }}
 */
const methods = { read: 'account/rateLimits/read', consume: 'account/rateLimitResetCredit/consume' }

/**
 * A read that reports two resets with their details.
 * @type {object}
 */
const detailedAnswer = {
  result: {
    accountId: 'acct-1',
    rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 2, credits: [{ id: 'credit-1', status: 'available', title: 'Full reset (Weekly + 5 hr)' }] },
  },
}

/**
 * How many fake Codex extensions have been written, so each test gets its own.
 * @type {{ count: number }}
 */
const written = { count: 0 }

beforeEach(() => reset())

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Install a fake Codex extension whose program answers each method from a table, or each request in
 * turn from a list or from its method's list, and logs each request.
 * @param {Record<string, object> | Record<string, object[]> | object[]} answers - The reply for each method, the replies in turn, or the replies in turn for each method, where `{ hangs: true }` never answers.
 * @returns {Promise<string>} The log of the program's requests.
 */
async function installFakeCodex(answers) {
  written.count += 1

  /** The test's own folder, and the program's log. */
  const folder = path.join(root, String(written.count))
  const logPath = path.join(folder, 'requests.jsonl')

  await fs.mkdir(folder, { recursive: true })

  /** Whether the replies come in turn, and the file that holds them. */
  const isInTurn = Array.isArray(answers) || Object.values(answers).some(Array.isArray)
  const answersPath = isInTurn ? await writeFakeAnswers(path.join(folder, 'answers.json'), answers) : undefined

  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(folder, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => writeFakeCodex(filePath, isInTurn ? { answersPath, logPath } : { answers, logPath }))

  setExtension('openai.chatgpt', extensionPath)

  return logPath
}

/**
 * Create the reset commands with the Codex item on, for a home folder each settings read names.
 * @param {() => string} [home] - Gives the Codex home folder for each settings read, by default a new empty one.
 * @param {string} [storageDirectory] - The directory shared between simulated windows.
 * @param {object} [options] - How the window behaves.
 * @param {boolean} [options.isFocused] - Whether the window has focus, so a read on focus runs.
 * @param {number} [options.requestTimeoutMs] - How long each app server request may take.
 * @param {() => Date} [options.now] - Gives the time the window's reset command goes by.
 * @param {boolean} [options.readAppServer] - The value of `statumo.codex.fetchLimitsFromAppServer`.
 * @param {() => void} [options.onChange] - Called after each live read.
 * @param {ReturnType<typeof createCodexAccount>} [options.account] - The window's Codex account tracker, by default one that keeps its state in memory.
 * @returns {{ resets: ReturnType<typeof createCodexResets>, warnings: string[], debugs: string[] }} The commands, and the warnings and debug lines they logged.
 */
function createResets(home = homeGetter(mkdtempSync(path.join(root, 'home-'))), storageDirectory, { isFocused = false, requestTimeoutMs, now, readAppServer = true, onChange = () => {}, account } = {}) {
  /** The warnings and debug lines logged. */
  const warnings = []
  const debugs = []

  /** The commands under test. */
  const resets = createCodexResets({
    storageDirectory,
    requestTimeoutMs,
    now,
    account,

    /**
     * Read settings with the Codex item on.
     * @returns {object} The settings.
     */
    readSettings: () => ({ timeFormat: '12h', codexDirectory: home(), codexReadAppServer: readAppServer, tools: { codex: { enabled: true } } }),

    /**
     * Report the window's focus. The timer's reads are 5 minutes apart, so no test sees one.
     * @returns {boolean} Whether the window has focus.
     */
    isFocused: () => isFocused,

    onChange,
    log: {
      /**
       * Record a warning.
       * @param {string} message - The warning.
       * @returns {void}
       */
      warn: message => warnings.push(message),

      /**
       * Ignore a note.
       * @returns {void}
       */
      info: () => {},

      /**
       * Record a debug line.
       * @param {string} message - The line.
       * @returns {void}
       */
      debug: message => debugs.push(message),
    },
  })
  return { resets, warnings, debugs }
}

/**
 * Give a function that names one Codex home folder for every settings read.
 * @param {string} home - The folder.
 * @returns {() => string} The function.
 */
function homeGetter(home) {
  return () => home
}

test('sends no consume request when the confirmation is canceled', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: detailedAnswer, '*': { result: { outcome: 'reset' } } })
  const { resets } = createResets()

  answerWith('showWarningMessage', undefined)
  await resets.useReset()
  resets.dispose()

  /** The confirmation asked. */
  const [message, options] = callsTo('showWarningMessage')[0]

  assert.equal(message, 'Use a Codex usage reset?')
  assert.equal(options.modal, true)
  assert.match(options.detail, /“Full reset \(Weekly \+ 5 hr\)”/)
  assert.deepEqual((await readFakeLog(logPath)).map(request => request.method), [methods.read])
})

test('says a failed read couldn\'t read the resets, and never asks to confirm', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: { error: { message: 'not signed in' } } })
  const { resets, warnings, debugs } = createResets()

  await resets.useReset()
  resets.dispose()

  assert.deepEqual(callsTo('showWarningMessage'), [['Couldn’t read Codex usage resets. See the Statumo output for details.']])
  assert.deepEqual(warnings, [])
  assert.match(debugs[0], /not signed in/)
  assert.deepEqual((await readFakeLog(logPath)).map(request => request.method), [methods.read])
})

test('reads up to three times while the resets come without their details', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: { result: { accountId: 'acct-1', rateLimitResetCredits: { availableCount: 2, credits: null } } } })
  const { resets } = createResets()

  await resets.useReset()
  resets.dispose()

  assert.equal((await readFakeLog(logPath)).filter(request => request.method === methods.read).length, 3)
  assert.match(String(callsTo('showWarningMessage')[0][0]), /Codex reports 2 usage resets, but didn’t send their details/)
})

test('uses the reset in the same Codex home it was read from, even when the setting changes meanwhile', async () => {
  /** The fake Codex's log. */
  const logPath = await installFakeCodex({ [methods.read]: detailedAnswer, '*': { result: { outcome: 'reset' } } })

  /** How many times the settings were read. */
  let reads = 0

  /** The two home folders. */
  const first = mkdtempSync(path.join(root, 'first-'))
  const second = mkdtempSync(path.join(root, 'second-'))

  /** The commands under test, whose home folder changes after the first settings read. */
  const { resets } = createResets(() => {
    reads += 1
    return reads === 1 ? first : second
  })

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()
  resets.dispose()

  /** The requests until the reset was used. */
  const requests = await readFakeLog(logPath)
  const consumed = requests.findIndex(request => request.method === methods.consume)

  assert.ok(consumed > 0)
  assert.deepEqual(requests.slice(0, consumed + 1).map(request => request.home), Array(consumed + 1).fill(first))
  assert.equal(requests[consumed].params.creditId, 'credit-1')
  assert.deepEqual(callsTo('showInformationMessage'), [['Your Codex usage limits were reset.']])
})

test('shares new live readings with an inactive window using the same Codex home', async t => {
  /** The two reset controllers and one for a different Codex home. */
  const active = createResets(() => '/codex/home', root).resets
  const inactive = createResets(() => '/codex/home', root).resets
  const other = createResets(() => '/codex/other', root).resets

  t.after(() => [active, inactive, other].forEach(resets => resets.dispose()))

  /** The fake live answers before and after usage changes. */
  const first = structuredClone(detailedAnswer)
  const second = structuredClone(detailedAnswer)

  first.result.rateLimits.primary.resetsAt = 1_800_000_000
  second.result.rateLimits.primary.usedPercent = 32
  second.result.rateLimitResetCredits.credits[0].expiresAt = 1_800_001_000

  /** The first program's request log. */
  const logPath = await installFakeCodex({ [methods.read]: first })

  assert.equal(await inactive.latest('/codex/home'), null)

  await active.fetchNow()

  assert.deepEqual((await inactive.latest('/codex/home')).limits.fiveHour, { percentUsed: 100, resetsAt: new Date(1_800_000_000_000) })
  assert.equal(await other.latest('/codex/other'), null)
  await inactive.readIfOld()
  assert.equal((await readFakeLog(logPath)).length, 1)

  await installFakeCodex({ [methods.read]: second })
  await active.fetchNow()

  /** The new reading consumed by the inactive window. */
  const status = await inactive.latest('/codex/home')

  assert.equal(status.limits.fiveHour.percentUsed, 32)
  assert.deepEqual(status.resets.credits[0].expiresAt, new Date(1_800_001_000_000))
})

/**
 * A read whose limits Statumo knows, with one reset that has its details.
 * @type {object}
 */
const goodAnswer = {
  result: {
    rateLimits: { limitId: 'codex', primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1_900_000_000 } },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'credit-good', status: 'available', title: 'Full reset (Weekly + 5 hr)', expiresAt: 1_900_000_000 }] },
  },
}

/**
 * A reset summary that reads well, which the answers whose limits changed shape carry.
 * @type {object}
 */
const otherResets = { availableCount: 3, credits: [{ id: 'credit-other', status: 'available', title: 'Weekly reset', expiresAt: 1_900_000_000 }] }

/**
 * The message Codex's app server answers a method it doesn't know with, which lists every method it knows.
 * @type {string}
 */
const unknownMethodMessage = `Invalid request: unknown variant \`account/rateLimits/read\`, expected one of ${Array.from({ length: 120 }, (_, index) => `\`method/number${index}\``).join(', ')}`

/**
 * The four ways the check answers `account/rateLimits/read` wrongly.
 * @type {{ name: string, answer: object, hasResets: boolean }[]}
 */
const wrongAnswers = [
  { name: 'an unknown-method error', answer: { error: { code: -32600, message: unknownMethodMessage } }, hasResets: false },
  { name: 'a renamed usedPercent', answer: { result: { rateLimits: { primary: { used_percent: 10, windowDurationMins: 300 } }, rateLimitResetCredits: otherResets } }, hasResets: true },
  { name: 'no rateLimits', answer: { result: { rateLimitResetCredits: otherResets } }, hasResets: true },
  { name: 'no answer by the deadline', answer: { hangs: true }, hasResets: false },
]

/**
 * Write a Codex home with a session log from a minute ago that reports the 5-hour limit at 98%.
 * @param {string} name - The home folder's name.
 * @returns {Promise<string>} The home folder.
 */
async function writeCodexHome(name) {
  /** The home folder, and when the log was written. */
  const home = path.join(root, name)
  const loggedAt = new Date(Date.now() - 60_000)

  /** Today's log folder. */
  const day = path.join(home, 'sessions', String(loggedAt.getFullYear()), String(loggedAt.getMonth() + 1).padStart(2, '0'), String(loggedAt.getDate()).padStart(2, '0'))

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(path.join(day, 'rollout-2026-12-01T07-00-00-04d500d0-4500-7642-bd37-dc1c8bda3901.jsonl'), `${JSON.stringify({
    timestamp: loggedAt.toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: 98, window_minutes: 300, resets_at: 1_900_000_000 }, plan_type: 'plus' } },
  })}\n`)

  return home
}

/**
 * Read the Codex item's usage and hover the way the extension does, with the live status from the controller.
 * @param {ReturnType<typeof createCodexResets>} resets - The controller.
 * @param {string} home - The Codex home folder.
 * @returns {Promise<{ usage: import('../../src/usage/model.js').ToolUsage | null, hover: string | null }>} The usage and the hover, or null for both when there's nothing to show.
 */
async function readCodexItem(resets, home) {
  /** The Codex tool, the current time, and its usage. */
  const codex = createTools({ getCodexLive: resets.latest }).find(tool => tool.id === 'codex')
  const now = new Date()
  const usage = await codex.read({ codexDirectory: home }, [], now)

  return { usage, hover: usage && buildTooltip('Codex', usage, { warningThreshold: 75, criticalThreshold: 90, timeFormat: '12h' }, now) }
}

/**
 * Give every pop-up the fake VS Code showed.
 * @returns {unknown[][]} The calls to the three message functions.
 */
function popUps() {
  return ['showErrorMessage', 'showWarningMessage', 'showInformationMessage'].flatMap(name => callsTo(name))
}

for (const { name, answer, hasResets } of wrongAnswers) {
  test(`with ${name} and no read that worked, the Codex item shows the logs' limits, with no pop-ups and one log line`, async () => {
    // A failed read leaves no status, so the next focus reads again, while an answer whose limits changed shape is a status.

    /** The Codex home, the fake Codex's log, and a focused window. */
    const home = await writeCodexHome(`wrong-${name.replaceAll(' ', '-')}`)
    const logPath = await installFakeCodex([answer])
    const { resets, warnings, debugs } = createResets(() => home, undefined, { isFocused: true, requestTimeoutMs: answer.hangs ? 4000 : 10_000 })

    await resets.readIfOld()
    await resets.readIfOld()

    /** The Codex item's usage and hover. */
    const { usage, hover } = await readCodexItem(resets, home)

    resets.dispose()

    assert.equal((await readFakeLog(logPath)).length, hasResets ? 1 : 2)
    assert.deepEqual(popUps(), [])
    assert.equal(warnings.length + debugs.length, 1)
    assert.equal(usage.limits.fiveHour.percentUsed, 98)
    assert.equal(Boolean(usage.resets), hasResets)
    assert.equal(/Usage Resets/.test(hover), hasResets)

    if (hasResets) assert.equal(usage.resets.availableCount, 3)
  })
}

test('an answer whose limits changed shape keeps a good status\'s limits, marked as kept, and shows its own resets', async () => {
  /** The Codex home, and a window that reads a good answer, then two answers without readable limits. */
  const home = await writeCodexHome('kept-status')

  await installFakeCodex([goodAnswer, wrongAnswers[1].answer, wrongAnswers[2].answer])

  /** The window under test. */
  const { resets, warnings } = createResets(() => home)

  await resets.fetchNow()

  /** When the good limits were read. */
  const readAt = (await resets.latest(home)).limitsReadAt

  await resets.fetchNow()
  await resets.fetchNow()

  /** The Codex item's usage. */
  const { usage } = await readCodexItem(resets, home)

  resets.dispose()

  assert.deepEqual(popUps(), [])
  assert.equal(warnings.length, 1)
  assert.equal(usage.limits.fiveHour.percentUsed, 55)
  assert.equal(usage.limits.fiveHour.isKept, true)
  assert.deepEqual(usage.limits.fiveHour.observedAt, readAt)
  assert.equal(usage.limits.fiveHour.source, 'appServer')
  assert.equal(usage.resets.availableCount, 3)
})

test('an answer without rateLimits still shows its resets, and one can be used', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: { result: { accountId: 'acct-1', rateLimitResetCredits: otherResets } }, [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets()

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()
  resets.dispose()

  /** The reset used. */
  const consumed = (await readFakeLog(logPath)).find(request => request.method === methods.consume)

  assert.equal(consumed.params.creditId, 'credit-other')
  assert.deepEqual(callsTo('showInformationMessage'), [['Your Codex usage limits were reset.']])
})

test('an API-key sign-in\'s refusal is no failure, and the next read waits its usual time', async () => {
  /** A Codex home signed in with an API key, the fake Codex's log, and a focused window. */
  const home = path.join(root, 'api-key-home')

  await fs.mkdir(home, { recursive: true })
  await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test' }))

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex([{ error: { code: -32600, message: 'chatgpt authentication required to read rate limits' } }])
  const { resets, warnings } = createResets(() => home, undefined, { isFocused: true })

  await resets.readIfOld()
  await resets.readIfOld()

  /** The status the refusal gave. */
  const status = await resets.latest(home)

  resets.dispose()

  assert.equal((await readFakeLog(logPath)).length, 1)
  assert.deepEqual(warnings, [])
  assert.equal(status.limits, null)
  assert.equal(status.resets, null)
  assert.ok(status.limitsReadAt && status.resetsReadAt)
})

test('two windows that write the shared file keep each part from whichever read it last', async t => {
  /** The shared folder, and three windows for one Codex home: two that read, and one that only shows. */
  const storage = await fs.mkdtemp(path.join(root, 'shared-'))
  const first = createResets(() => '/codex/parts', storage).resets
  const second = createResets(() => '/codex/parts', storage).resets
  const viewer = createResets(() => '/codex/parts', storage).resets

  t.after(() => [first, second, viewer].forEach(resets => resets.dispose()))

  await installFakeCodex([goodAnswer])
  await first.fetchNow()

  // The second window's answer has limits it can't read and newer resets.
  await installFakeCodex([wrongAnswers[1].answer])
  await second.fetchNow()

  /** What the viewer sees after both. */
  const afterSecond = await viewer.latest('/codex/parts')

  assert.equal(afterSecond.limits.fiveHour.percentUsed, 55)
  assert.equal(afterSecond.resets.availableCount, 3)

  // The first window's next answer has new limits, and resets it can't read.
  await installFakeCodex([{ result: { rateLimits: { primary: { usedPercent: 61, windowDurationMins: 300 } }, rateLimitResetCredits: { count: 1 } } }])
  await first.fetchNow()

  /** What the viewer and the first window see now. */
  const latest = await viewer.latest('/codex/parts')
  const firstLatest = await first.latest('/codex/parts')

  assert.equal(latest.limits.fiveHour.percentUsed, 61)
  assert.equal(latest.resets.availableCount, 3)
  assert.equal(firstLatest.resets.availableCount, 3)
  assert.equal(firstLatest.resets.isKept, undefined)
})

test('a shared status from an older Statumo gives both parts its one read time, and shows nothing once it\'s 7 days old', async t => {
  /** The shared folder, the Codex home, and its shared file's path. */
  const storage = await fs.mkdtemp(path.join(root, 'shared-old-'))
  const home = path.join(root, 'old-format-home')
  const file = path.join(storage, `codex-status-${createHash('sha256').update(home).digest('hex')}.json`)

  /**
   * Write the shared file as an older Statumo did, with one read time.
   * @param {Date} readAt - The read time.
   * @returns {Promise<void>} Resolves once it's written.
   */
  const writeOld = readAt => fs.writeFile(file, JSON.stringify({ readAt, limits: { fiveHour: { percentUsed: 44, resetsAt: null }, sevenDay: null, sevenDayFable: null }, resets: { availableCount: 1, credits: null } }))

  /** A window that only shows. */
  const { resets } = createResets(() => home, storage)

  t.after(() => resets.dispose())

  /** A read time an hour ago. */
  const hourAgo = new Date(Date.now() - 3_600_000)

  await writeOld(hourAgo)

  /** The status read back. */
  const status = await resets.latest(home)

  assert.deepEqual(status.limitsReadAt, hourAgo)
  assert.deepEqual(status.resetsReadAt, hourAgo)
  assert.equal((await readCodexItem(resets, home)).usage.limits.fiveHour.percentUsed, 44)

  await writeOld(new Date(Date.now() - 8 * 86_400_000))

  assert.equal((await readCodexItem(resets, home)).usage, null)
})

test('after a Codex sign-in change, the live readings from before it show no more, and a shared status an older Statumo rewrites without a fingerprint is judged by its read time and leaves the change in place', async t => {
  /** The shared folder, a Codex home whose sign-in file names account 1, and its shared file's path. */
  const storage = await fs.mkdtemp(path.join(root, 'shared-sign-in-'))
  const home = path.join(root, 'sign-in-home')
  const file = path.join(storage, `codex-status-${createHash('sha256').update(home).digest('hex')}.json`)

  /**
   * Write the sign-in file for an account.
   * @param {string} accountId - The account ID.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeAuth = async accountId => {
    await fs.mkdir(home, { recursive: true })
    await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: accountId } }))
  }

  await writeAuth('acct-1')

  /** The window's account tracker, which keeps its state beside the shared file, and the window. */
  const account = createCodexAccount({ signInStore: createCodexSignInFile(storage) })
  const { resets } = createResets(() => home, storage, { account })

  t.after(() => resets.dispose())

  await account.read(home)
  await installFakeCodex([goodAnswer])
  await resets.fetchNow()

  /** The shared file's text. */
  const shared = await fs.readFile(file, 'utf8')

  assert.equal((await resets.latest(home)).limits.fiveHour.percentUsed, 55)
  assert.equal(JSON.parse(shared).account, fingerprintAccount('acct-1'), 'the shared status keeps the account\'s fingerprint')
  assert.ok(!shared.includes('acct-1'), 'never its ID')

  // The sign-in file names account 2, noticed a second from now.
  await writeAuth('acct-2')

  /** When the change was noticed. */
  const changedAt = new Date(Date.now() + 1000)

  await account.read(home, changedAt)

  assert.equal(await resets.latest(home), null, 'neither this window\'s reading nor the shared one is account 2\'s')
  assert.equal((await fs.readdir(storage)).filter(name => name.startsWith('codex-status-')).length, 1, 'the shared file stays')

  /**
   * Write the shared file as an older Statumo does, without a fingerprint.
   * @param {Date} readAt - The read time.
   * @returns {Promise<void>} Resolves once it's written.
   */
  const writeOld = readAt => fs.writeFile(file, JSON.stringify({ version: 1, readAt, limitsReadAt: readAt, resetsReadAt: readAt, limits: { fiveHour: { percentUsed: 44, resetsAt: null }, sevenDay: null, sevenDayFable: null }, resets: null }))

  await writeOld(new Date(changedAt.getTime() - 60_000))
  assert.equal(await resets.latest(home), null, 'one read before the change is left out')

  await writeOld(new Date(changedAt.getTime() + 60_000))
  assert.equal((await resets.latest(home)).limits.fiveHour.percentUsed, 44, 'one read after it shows')
  assert.deepEqual(await account.identity(home), { current: fingerprintAccount('acct-2'), changedAt }, 'the rewrite leaves the change\'s time in place')
})

/**
 * The reset a read lists by default: `credit-1`, available.
 * @type {object}
 */
const listedCredit = { id: 'credit-1', status: 'available', title: 'Full reset (Weekly + 5 hr)', expiresAt: 1_900_000_000 }

/**
 * Build a read's answer for an account, listing resets.
 * @param {object} [options] - What the answer holds.
 * @param {string | null} [options.accountId] - The account ID it names, or null for none.
 * @param {object[]} [options.credits] - The resets it lists.
 * @param {number} [options.availableCount] - How many resets it counts, by default the available ones listed.
 * @returns {object} The answer.
 */
function readAnswer({ accountId = 'acct-1', credits = [listedCredit], availableCount = credits.filter(credit => credit.status === 'available').length } = {}) {
  return {
    result: {
      ...(accountId ? { accountId } : {}),
      rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300 } },
      rateLimitResetCredits: { availableCount, credits },
    },
  }
}

/**
 * Give the file a reset is remembered in for an account.
 * @param {string} home - The Codex home folder.
 * @param {string | null} [accountId] - The account ID, or null for no account.
 * @returns {string} The file's path.
 */
function fileFor(home, accountId = 'acct-1') {
  return rememberedResetPath(home, accountId === null ? null : fingerprintAccount(accountId))
}

/**
 * Write a reset remembered by another window, as an earlier attempt whose outcome is unknown leaves it.
 * @param {string} home - The Codex home folder.
 * @param {object} [options] - What the file holds.
 * @param {string} [options.creditId] - The reset's ID.
 * @param {string} [options.idempotencyKey] - The attempt's key.
 * @param {number | null} [options.expiresAt] - When the reset expires, in epoch milliseconds.
 * @param {number} [options.sentAt] - When its last request went out, in epoch milliseconds, by default 5 minutes ago.
 * @param {string} [options.kind] - What its last request was.
 * @param {string} [options.accountId] - The account it's remembered for.
 * @param {number} [options.version] - The file's format.
 * @returns {Promise<string>} The file's path.
 */
async function writeRemembered(home, { creditId = 'credit-1', idempotencyKey = 'key-earlier', expiresAt = 1_900_000_000_000, sentAt = Date.now() - 5 * 60_000, kind = 'first', accountId = 'acct-1', version = 1 } = {}) {
  /** The file. */
  const file = fileFor(home, accountId)

  await fs.writeFile(file, JSON.stringify({ version, creditId, idempotencyKey, expiresAt, requests: [{ sentAt, window: 'other-window', kind }] }), { mode: 0o600 })

  return file
}

/**
 * Give the reset requests a fake Codex logged.
 * @param {string} logPath - The fake Codex's log.
 * @returns {Promise<any[]>} The requests that used a reset.
 */
async function consumes(logPath) {
  return (await readFakeLog(logPath)).filter(request => request.method === methods.consume)
}

/**
 * Give the text of every pop-up shown, in the order shown.
 * @returns {unknown[]} Each pop-up's message.
 */
function messages() {
  return calls.filter(call => ['showErrorMessage', 'showWarningMessage', 'showInformationMessage'].includes(call.name)).map(call => call.args[0])
}

/**
 * Make a new, empty Codex home folder.
 * @returns {string} The folder.
 */
function newHome() {
  return mkdtempSync(path.join(root, 'home-'))
}

/**
 * Run a step while a warning dialog with a title is open, before its answer is given.
 * @param {import('node:test').TestContext} t - The test, which puts the dialog back afterward.
 * @param {string} title - The dialog's message.
 * @param {(answer: unknown) => Promise<unknown>} step - Runs while it's open, and gives its answer.
 * @returns {void}
 */
function whileDialogOpen(t, title, step) {
  /** The fake's own dialog. */
  const original = window.showWarningMessage

  /**
   * Show the dialog, running the step when it has the title.
   * @param {...unknown} args - The dialog's message, options and buttons.
   * @returns {Promise<unknown>} The answer.
   */
  window.showWarningMessage = async (...args) => {
    /** The queued answer. */
    const answer = await original(...args)
    return args[0] === title ? step(answer) : answer
  }

  t.after(() => {
    window.showWarningMessage = original
  })
}

/**
 * Wait until a condition holds, checking every 20 milliseconds for up to 5 seconds.
 * @param {() => Promise<boolean>} condition - The condition.
 * @returns {Promise<void>} Resolves once it holds.
 */
async function waitFor(condition) {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    if (await condition()) return

    await new Promise(resolve => setTimeout(resolve, 20))
  }

  throw new Error('The condition never held')
}

/**
 * The first requests that leave a reset's outcome unknown: a refusal with a code other than `-32600`, and no answer.
 * @type {{ name: string, answer: object }[]}
 */
const unclearFailures = [
  { name: 'a refusal with another code', answer: { error: { code: -32603, message: 'failed to consume rate limit reset: backend raw detail' } } },
  { name: 'an unanswered request', answer: { hangs: true } },
]

for (const { name, answer } of unclearFailures) {
  test(`after ${name}, the resend carries the same ID and key, alreadyRedeemed shows a reset that worked, and no pop-up holds the server's text`, async () => {
    /** The Codex home, the fake Codex's log, and the window under test. */
    const home = newHome()
    const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [answer, { result: { outcome: 'alreadyRedeemed' } }] })
    const { resets, debugs } = createResets(homeGetter(home), undefined, { requestTimeoutMs: 2000 })

    answerWith('showWarningMessage', 'Use Reset')
    await resets.useReset()
    resets.dispose()

    /** The reset requests sent. */
    const sent = await consumes(logPath)

    assert.equal(sent.length, 2)
    assert.equal(sent[0].params.creditId, 'credit-1')
    assert.deepEqual(sent[1].params, sent[0].params)
    assert.deepEqual(callsTo('showInformationMessage'), [['Your earlier request to use the Codex usage reset went through, so your limits were reset.']])
    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
    assert.ok(messages().every(message => !/raw detail|in time/.test(String(message))))

    if (answer.error) assert.ok(debugs.some(line => line.includes('backend raw detail')))
  })
}

/**
 * The first requests that surely reached nobody: one never sent, as when the handshake fails, and a refusal with `-32600`.
 * @type {{ name: string, answers: object, sentCount: number }[]}
 */
const conclusiveFailures = [
  { name: 'a request that is never sent', answers: { initialize: [{ result: {} }, { error: { code: -32603, message: 'cannot start' } }, { result: {} }] }, sentCount: 0 },
  { name: 'a refusal with -32600', answers: { [methods.consume]: [{ error: { code: -32600, message: 'chatgpt authentication required for rate limit reset credits' } }] }, sentCount: 1 },
]

for (const { name, answers, sentCount } of conclusiveFailures) {
  test(`after ${name} on the first request, the reset wasn't used, nothing is sent again, and nothing stays remembered`, async () => {
    /** The Codex home, the fake Codex's log, and the window under test. */
    const home = newHome()
    const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ result: { outcome: 'reset' } }], ...answers })
    const { resets } = createResets(homeGetter(home))

    answerWith('showWarningMessage', 'Use Reset')
    await resets.useReset()
    resets.dispose()

    assert.equal((await consumes(logPath)).length, sentCount)
    assert.match(String(messages().at(-1)), /^The Codex usage reset wasn’t used: /)
    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
  })
}

test('a -32600 refusal on the resend or a later check leaves the reset remembered, and a retry in the same window within a minute isn\'t held up', async () => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const refusal = { error: { code: -32600, message: 'chatgpt authentication required for rate limit reset credits' } }
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [unclearFailures[0].answer, refusal, refusal] })
  const { resets } = createResets(homeGetter(home))

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()

  /** What's remembered after the resend. */
  const afterResend = await readRememberedReset(fileFor(home))

  assert.equal(afterResend.state, 'remembered')
  assert.deepEqual(afterResend.reset.requests.map(request => request.kind), ['first', 'resend'])
  assert.match(String(messages().at(-1)), /^Statumo doesn’t know whether the Codex usage reset was used: /)

  answerWith('showWarningMessage', 'Check Reset')
  await resets.useReset()
  resets.dispose()

  /** What's remembered after the check, and every request sent. */
  const afterCheck = await readRememberedReset(fileFor(home))
  const sent = await consumes(logPath)

  assert.equal(afterCheck.state, 'remembered')
  assert.deepEqual(afterCheck.reset.requests.map(request => request.kind), ['first', 'resend', 'check'])
  assert.equal(sent.length, 3)
  assert.ok(sent.every(request => request.params.idempotencyKey === afterCheck.reset.idempotencyKey && request.params.creditId === 'credit-1'))
  assert.match(String(messages().at(-1)), /^Statumo still doesn’t know whether the earlier Codex usage reset was used: /)
})

test('an answer with an outcome outside the four leaves the reset remembered in a file readable only by the user', async () => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ result: { outcome: 'mystery' } }] })
  const { resets } = createResets(homeGetter(home))

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()
  resets.dispose()

  assert.equal((await consumes(logPath)).length, 1)
  assert.equal((await readRememberedReset(fileFor(home))).state, 'remembered')
  assert.equal((await fs.stat(fileFor(home))).mode & 0o777, 0o600)
  assert.match(String(messages().at(-1)), /Codex answered in a way Statumo can’t read/)
})

test('the ID and key are saved before the first request, and after two requests with no answer the next run offers the same reset with the same key', async () => {
  /** The Codex home, the fake Codex's log, and the first window. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ hangs: true }, { hangs: true }, { result: { outcome: 'alreadyRedeemed' } }] })
  const first = createResets(homeGetter(home), undefined, { requestTimeoutMs: 2000 }).resets

  answerWith('showWarningMessage', 'Use Reset')

  /** The run whose request is out. */
  const running = first.useReset()

  await waitFor(async () => (await consumes(logPath)).length === 1)

  /** What's saved while the first request is out, and that request. */
  const saved = await readRememberedReset(fileFor(home))
  const [request] = await consumes(logPath)

  assert.equal(saved.state, 'remembered')
  assert.equal(saved.reset.creditId, request.params.creditId)
  assert.equal(saved.reset.idempotencyKey, request.params.idempotencyKey)

  await running
  first.dispose()

  assert.match(String(messages().at(-1)), /^Statumo doesn’t know whether the Codex usage reset was used: Codex didn’t answer in time\./)

  /** Another window, whose clock runs two minutes later. */
  const later = createResets(homeGetter(home), undefined, {
    /**
     * Give a time two minutes from now.
     * @returns {Date} The time.
     */
    now: () => new Date(Date.now() + 120_000),
  }).resets

  answerWith('showWarningMessage', 'Check Reset')
  await later.useReset()
  later.dispose()

  /** Every request sent, and the dialog the later run showed. */
  const sent = await consumes(logPath)
  const dialog = callsTo('showWarningMessage').find(call => call[0] === 'Check an earlier Codex usage reset?')

  assert.equal(sent.length, 3)
  assert.ok(sent.every(each => each.params.idempotencyKey === request.params.idempotencyKey && each.params.creditId === request.params.creditId))
  assert.match(dialog[1].detail, /“Full reset \(Weekly \+ 5 hr\)”/)
  assert.deepEqual(callsTo('showInformationMessage'), [['Your earlier request to use the Codex usage reset went through, so your limits were reset.']])
  assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
})

test('a resend rewrites the file with its time, a rewrite that fails still sends it, and a file that can\'t be deleted says the Codex home can\'t be written', async t => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ hangs: true }, { result: { outcome: 'reset' } }] })
  const { resets } = createResets(homeGetter(home), undefined, { requestTimeoutMs: 2000 })

  t.after(() => fs.chmod(home, 0o700))

  answerWith('showWarningMessage', 'Use Reset')

  /** The run whose request is out. */
  const running = resets.useReset()

  await waitFor(async () => (await consumes(logPath)).length === 1)

  // The Codex home can't be written from here on.
  await fs.chmod(home, 0o500)
  await running
  resets.dispose()

  assert.equal((await consumes(logPath)).length, 2)
  assert.deepEqual(callsTo('showInformationMessage'), [['Your Codex usage limits were reset.']])
  assert.match(String(messages().at(-1)), /^Couldn’t update Statumo’s note of the Codex usage reset in the Codex home folder/)
  assert.equal((await readRememberedReset(fileFor(home))).state, 'remembered')

  // With the folder writable, a resend's time is saved.
  await fs.chmod(home, 0o700)
  await fs.rm(fileFor(home))
  await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [unclearFailures[0].answer] })

  /** A second window. */
  const second = createResets(homeGetter(home)).resets

  answerWith('showWarningMessage', 'Use Reset')
  await second.useReset()
  second.dispose()

  assert.deepEqual((await readRememberedReset(fileFor(home))).reset.requests.map(request => request.kind), ['first', 'resend'])
})

test('a reset that can\'t be saved sends no request', async t => {
  /** The Codex home, which can't be written, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  await fs.chmod(home, 0o500)
  t.after(() => fs.chmod(home, 0o700))

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()
  resets.dispose()

  assert.equal((await consumes(logPath)).length, 0)
  assert.match(String(messages().at(-1)), /^Couldn’t save the Codex usage reset in the Codex home folder before using it, so it wasn’t used\./)
})

/**
 * Remembered files that can't be used: empty, not JSON, without a reset ID, without a key, and without a format.
 * @type {{ name: string, text: string }[]}
 */
const damagedFiles = [
  { name: 'an empty file', text: '' },
  { name: 'a file that can\'t be parsed', text: '{"version": 1, ' },
  { name: 'an empty reset ID', text: JSON.stringify({ version: 1, creditId: '', idempotencyKey: 'key-earlier', requests: [] }) },
  { name: 'an empty key', text: JSON.stringify({ version: 1, creditId: 'credit-1', idempotencyKey: '', requests: [] }) },
  { name: 'no format', text: JSON.stringify({ creditId: 'credit-1', idempotencyKey: 'key-earlier', requests: [] }) },
]

for (const { name, text } of damagedFiles) {
  test(`a remembered reset with ${name} sends nothing, offers no other reset, and once forgotten lets the next run offer another`, async () => {
    /** The Codex home and its damaged file, the fake Codex's log, and the window under test. */
    const home = newHome()

    await fs.writeFile(fileFor(home), text)

    /** The fake Codex's log, and the window under test. */
    const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
    const { resets } = createResets(homeGetter(home))

    await resets.useReset()

    assert.deepEqual(messages(), ['An earlier Codex usage reset may have been used.'])

    answerWith('showWarningMessage', 'Forget Reset')
    await resets.useReset()

    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')

    await resets.useReset()
    resets.dispose()

    assert.equal(messages().at(-1), 'Use a Codex usage reset?')
    assert.equal((await consumes(logPath)).length, 0)
  })
}

test('a damaged file that another window rewrote since it was read isn\'t deleted', async t => {
  /** The Codex home and its damaged file. */
  const home = newHome()

  await fs.writeFile(fileFor(home), '{')
  await installFakeCodex({ [methods.read]: readAnswer() })

  /** The window under test. */
  const { resets } = createResets(homeGetter(home))

  whileDialogOpen(t, 'An earlier Codex usage reset may have been used.', async () => {
    await fs.writeFile(fileFor(home), '{"rewritten"')
    return 'Forget Reset'
  })

  await resets.useReset()
  resets.dispose()

  assert.equal(await fs.readFile(fileFor(home), 'utf8'), '{"rewritten"')
  assert.match(String(messages().at(-1)), /changed since it was read/)
})

test('a window that confirms after another window remembered a reset sends nothing, and leaves that reset alone', async t => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  whileDialogOpen(t, 'Use a Codex usage reset?', async () => {
    await writeRemembered(home, { idempotencyKey: 'key-other', sentAt: Date.now() })
    return 'Use Reset'
  })

  await resets.useReset()
  resets.dispose()

  assert.equal((await consumes(logPath)).length, 0)
  assert.equal(messages().at(-1), 'Another window is using a Codex usage reset. Try again in a minute.')
  assert.equal((await readRememberedReset(fileFor(home))).reset.idempotencyKey, 'key-other')
})

test('a reset another window sent less than a minute ago sends nothing, while a sent time ahead of the clock counts as old', async () => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  await writeRemembered(home, { sentAt: Date.now() - 10_000 })
  await resets.useReset()

  assert.deepEqual(messages(), ['Another window is using a Codex usage reset. Try again in a minute.'])

  await writeRemembered(home, { sentAt: Date.now() + 5 * 60_000 })
  await resets.useReset()
  resets.dispose()

  assert.equal(messages().at(-1), 'Check an earlier Codex usage reset?')
  assert.equal((await consumes(logPath)).length, 0)
})

test('running the command again while this window\'s reset is out sends nothing, and says a reset is already running', async () => {
  /** The Codex home, the fake Codex's log, and the window under test. */
  const home = newHome()
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ hangs: true }, { result: { outcome: 'reset' } }] })
  const { resets } = createResets(homeGetter(home), undefined, { requestTimeoutMs: 2000 })

  answerWith('showWarningMessage', 'Use Reset')

  /** The run whose request is out. */
  const running = resets.useReset()

  await waitFor(async () => (await consumes(logPath)).length === 1)
  await resets.useReset()

  assert.deepEqual(callsTo('showInformationMessage'), [['A Codex usage reset is already running in this window.']])

  await running
  resets.dispose()

  assert.equal((await consumes(logPath)).length, 2)
})

test('an account ID in auth.json that differs from the fresh read\'s, or a sign-in file that stops parsing, sends nothing', async () => {
  /** The Codex home, signed in to another account than the answers name. */
  const home = newHome()
  const authPath = path.join(home, 'auth.json')

  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acct-file' } }))

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  await resets.useReset()

  assert.match(String(messages().at(-1)), /^Codex’s sign-in file and the Codex app server name different accounts/)

  // A sign-in file that read well once, then stops parsing, keeps its last reading, which isn't trusted.
  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acct-1' } }))
  await resets.useReset()

  assert.equal(messages().at(-1), 'Use a Codex usage reset?')

  await fs.writeFile(authPath, '{"auth_mode": "chatgpt", ')
  await resets.useReset()
  resets.dispose()

  assert.match(String(messages().at(-1)), /^Statumo can’t read Codex’s sign-in file/)
  assert.equal((await consumes(logPath)).length, 0)
})

test('a file in a newer format, or a rewrite or forget for another key, is left alone, and every format is read from the same file name', async () => {
  /** The Codex home, and a reset another window remembered with its own key. */
  const home = newHome()
  const file = await writeRemembered(home, { idempotencyKey: 'key-other' })
  const before = await fs.readFile(file, 'utf8')

  /** A reset with another key. */
  const mine = { creditId: 'credit-1', idempotencyKey: 'key-mine', expiresAt: null, requests: [] }

  assert.equal(await rewriteRememberedReset(file, mine), false)
  assert.equal(await forgetRememberedReset(file, 'key-mine'), false)
  assert.equal(await fs.readFile(file, 'utf8'), before)
  assert.equal(path.basename(file), `statumo-reset-${fingerprintAccount('acct-1')}.json`)

  // A newer Statumo's format, at the same name.
  await writeRemembered(home, { version: 2 })

  assert.equal((await readRememberedReset(file)).state, 'newer')
  assert.equal((await readRememberedReset(file, { write: 1, oldest: 1, newest: 2 })).state, 'remembered')
  assert.equal(await rewriteRememberedReset(file, { ...mine, idempotencyKey: 'key-earlier' }), false)
  assert.equal(await forgetRememberedReset(file, 'key-earlier'), false)
})

test('a remembered reset in a newer format stops the command, and no request goes out', async () => {
  /** The Codex home and its newer file, the fake Codex's log, and the window under test. */
  const home = newHome()
  const file = await writeRemembered(home, { version: 2 })
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  await resets.useReset()
  resets.dispose()

  assert.deepEqual(messages(), ['A newer version of Statumo is waiting to learn whether a Codex usage reset went through, so this one won’t use another. Reload this window or update Statumo.'])
  assert.equal((await consumes(logPath)).length, 0)
  assert.equal((await readRememberedReset(file)).state, 'newer')
})

for (const outcome of ['nothingToReset', 'noCredit']) {
  test(`${outcome} on a resend or a later check says the reset may have been used, and on a first request that it wasn't used`, async () => {
    /** The Codex home, the fake Codex's log, and the window under test. */
    const home = newHome()

    await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [unclearFailures[0].answer, { result: { outcome } }] })

    /** The window under test. */
    const { resets } = createResets(homeGetter(home))

    answerWith('showWarningMessage', 'Use Reset')
    await resets.useReset()

    assert.match(String(messages().at(-1)), /^The Codex usage reset may have been used\./)
    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')

    await writeRemembered(home)
    await installFakeCodex({ [methods.read]: [readAnswer()], [methods.consume]: [{ result: { outcome } }] })
    answerWith('showWarningMessage', 'Check Reset')
    await resets.useReset()

    assert.match(String(messages().at(-1)), /^The Codex usage reset may have been used\./)
    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')

    answerWith('showWarningMessage', 'Use Reset')
    await resets.useReset()
    resets.dispose()

    assert.equal(messages().at(-1), outcome === 'noCredit' ? 'No Codex usage resets are available.' : 'Your Codex usage doesn’t need a reset right now, so the reset wasn’t used.')
  })
}

/**
 * Fresh reads that don't offer the remembered reset: none listed, a count of 0, and another reset only.
 * @type {{ name: string, answer: object }[]}
 */
const readsWithoutTheReset = [
  { name: 'a count of 0', answer: readAnswer({ credits: [], availableCount: 0 }) },
  { name: 'no resets listed', answer: { result: { accountId: 'acct-1', rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } } } } },
  { name: 'only another reset', answer: readAnswer({ credits: [{ ...listedCredit, id: 'credit-new' }] }) },
]

for (const { name, answer } of readsWithoutTheReset) {
  test(`with a fresh read that has ${name}, the remembered reset is still checked with its key, and no other is used`, async () => {
    /** The Codex home and its remembered reset, the fake Codex's log, and the window under test. */
    const home = newHome()

    await writeRemembered(home, { creditId: 'credit-old' })

    /** The fake Codex's log, and the window under test. */
    const logPath = await installFakeCodex({ [methods.read]: answer, [methods.consume]: { result: { outcome: 'alreadyRedeemed' } } })
    const { resets } = createResets(homeGetter(home))

    answerWith('showWarningMessage', 'Check Reset')
    await resets.useReset()
    resets.dispose()

    /** The dialog shown, and the requests sent. */
    const [dialog] = callsTo('showWarningMessage')
    const sent = await consumes(logPath)

    assert.equal(dialog[0], 'Check an earlier Codex usage reset?')
    assert.match(dialog[1].detail, /Codex no longer lists that reset/)
    assert.deepEqual(sent.map(request => request.params), [{ creditId: 'credit-old', idempotencyKey: 'key-earlier' }])
    assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
  })
}

test('a fresh read that fails sends nothing and keeps the remembered reset', async () => {
  /** The Codex home and its remembered reset, the fake Codex's log, and the window under test. */
  const home = newHome()

  await writeRemembered(home)

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex({ [methods.read]: { error: { code: -32603, message: 'boom' } } })
  const { resets } = createResets(homeGetter(home))

  await resets.useReset()
  resets.dispose()

  assert.deepEqual(messages(), ['Couldn’t read Codex usage resets. See the Statumo output for details.'])
  assert.equal((await consumes(logPath)).length, 0)
  assert.equal((await readRememberedReset(fileFor(home))).state, 'remembered')
})

test('an expired remembered reset is checked once with its key, then forgotten with the message that it may have been used', async () => {
  /** The Codex home and its expired reset, the fake Codex's log, and the window under test. */
  const home = newHome()

  await writeRemembered(home, { expiresAt: Date.now() - 60_000 })

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer({ credits: [], availableCount: 0 })], [methods.consume]: [{ hangs: true }] })
  const { resets } = createResets(homeGetter(home), undefined, { requestTimeoutMs: 2000 })

  answerWith('showWarningMessage', 'Check Reset')
  await resets.useReset()
  resets.dispose()

  assert.match(callsTo('showWarningMessage')[0][1].detail, /that reset has expired since/)
  assert.deepEqual((await consumes(logPath)).map(request => request.params), [{ creditId: 'credit-1', idempotencyKey: 'key-earlier' }])
  assert.equal(messages().at(-1), 'The earlier Codex usage reset may have been used. It has expired, and Codex gave no clear answer, so Statumo has stopped checking it.')
  assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
})

test('after a check with no outcome, the dialog offers to forget the reset, which lets the next run offer another', async () => {
  /** The Codex home and its checked reset, the fake Codex's log, and the window under test. */
  const home = newHome()

  await writeRemembered(home, { kind: 'check' })

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex({ [methods.read]: readAnswer(), [methods.consume]: { result: { outcome: 'reset' } } })
  const { resets } = createResets(homeGetter(home))

  answerWith('showWarningMessage', 'Forget Reset')
  await resets.useReset()

  /** The dialog shown. */
  const [dialog] = callsTo('showWarningMessage')

  assert.deepEqual(dialog.slice(2), ['Check Reset', 'Forget Reset'])
  assert.match(dialog[1].detail, /may have been used/)
  assert.deepEqual(callsTo('showInformationMessage'), [['Statumo forgot the earlier Codex usage reset. It may have been used.']])
  assert.equal((await readRememberedReset(fileFor(home))).state, 'none')

  await resets.useReset()
  resets.dispose()

  assert.equal(messages().at(-1), 'Use a Codex usage reset?')
  assert.equal((await consumes(logPath)).length, 0)
})

test('a remembered reset listed as redeemed is reported as a reset that worked and forgotten, and one listed as redeeming is kept', async () => {
  /** The Codex home and its remembered reset. */
  const home = newHome()

  await writeRemembered(home)

  /** The fake Codex's log, and the window under test. */
  const logPath = await installFakeCodex({ [methods.read]: [readAnswer({ credits: [{ ...listedCredit, status: 'redeeming' }] }), readAnswer({ credits: [{ ...listedCredit, status: 'redeemed' }] })] })
  const { resets } = createResets(homeGetter(home))

  await resets.useReset()

  assert.deepEqual(callsTo('showInformationMessage'), [['Your earlier Codex usage reset is still being applied. Try again in a moment.']])
  assert.equal((await readRememberedReset(fileFor(home))).state, 'remembered')

  await resets.useReset()
  resets.dispose()

  assert.equal(callsTo('showInformationMessage').at(-1)[0], 'Your earlier Codex usage reset went through, so your limits were reset.')
  assert.equal((await readRememberedReset(fileFor(home))).state, 'none')
  assert.equal((await consumes(logPath)).length, 0)
})

/**
 * Where the account a reset is remembered for comes from: the sign-in file, or the fresh read's answer.
 * @type {{ name: string, auth: object | null, liveAccountId: string | null, accountId?: string | null }[]}
 */
const accountSources = [
  { name: 'a ChatGPT sign-in file with no account ID takes the answer\'s', auth: { auth_mode: 'chatgpt', tokens: {} }, liveAccountId: 'acct-live', accountId: 'acct-live' },
  { name: 'no sign-in file takes the answer\'s', auth: null, liveAccountId: 'acct-live', accountId: 'acct-live' },
  { name: 'an API-key sign-in file with no account ID uses the file for no account', auth: { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test' }, liveAccountId: null, accountId: null },
  { name: 'a ChatGPT sign-in file with no account ID and an answer with none sends nothing', auth: { auth_mode: 'chatgpt' }, liveAccountId: null },
  { name: 'no sign-in file and an answer with no account ID sends nothing', auth: null, liveAccountId: null },
]

for (const { name, auth, liveAccountId, accountId } of accountSources) {
  test(`the reset's account: ${name}`, async () => {
    /** The Codex home and its sign-in file. */
    const home = newHome()

    if (auth) await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify(auth))

    /** The fake Codex's log, and the window under test. */
    const logPath = await installFakeCodex({ [methods.read]: readAnswer({ accountId: liveAccountId }), [methods.consume]: { result: { outcome: 'mystery' } } })
    const { resets } = createResets(homeGetter(home))

    answerWith('showWarningMessage', 'Use Reset')
    await resets.useReset()
    resets.dispose()

    if (accountId === undefined) {
      assert.deepEqual(messages(), ['Statumo can’t tell which Codex account is signed in, so it can’t use a reset safely.'])
      assert.equal((await consumes(logPath)).length, 0)
      assert.deepEqual((await fs.readdir(home)).filter(entry => entry.startsWith('statumo-reset-')), [])
    } else {
      assert.equal((await consumes(logPath)).length, 1)
      assert.equal((await readRememberedReset(fileFor(home, accountId))).state, 'remembered')
    }
  })
}

test('a reset remembered for another account doesn\'t apply, and stays remembered', async () => {
  /** The Codex home, and a reset remembered for another account. */
  const home = newHome()
  const file = await writeRemembered(home, { accountId: 'acct-other' })

  await installFakeCodex({ [methods.read]: readAnswer() })

  /** The window under test. */
  const { resets } = createResets(homeGetter(home))

  await resets.useReset()
  resets.dispose()

  assert.deepEqual(messages(), ['Use a Codex usage reset?'])
  assert.equal((await readRememberedReset(file)).state, 'remembered')
})

test('with statumo.codex.fetchLimitsFromAppServer off, starts no app server, shows the logs\' limits without Usage Resets, and the fetch and reset commands say the setting is off', async () => {
  /** The Codex home, the fake Codex's log, and how many redraws the fetch command asked for. */
  const home = await writeCodexHome('app-server-off')
  const logPath = await installFakeCodex({ [methods.read]: goodAnswer, [methods.consume]: { result: { outcome: 'reset' } } })
  const redraws = { count: 0 }

  /** A focused window with the app server switched off. */
  const { resets, warnings } = createResets(() => home, undefined, {
    isFocused: true,
    readAppServer: false,

    /**
     * Count a redraw.
     * @returns {void}
     */
    onChange: () => {
      redraws.count += 1
    },
  })

  await resets.readIfOld()
  await resets.fetchNow()
  await resets.useReset()

  /** The Codex item's usage and hover. */
  const { usage, hover } = await readCodexItem(resets, home)

  resets.dispose()

  assert.deepEqual(await readFakeLog(logPath), [])
  assert.equal(usage.limits.fiveHour.percentUsed, 98)
  assert.equal(usage.resets ?? null, null)
  assert.doesNotMatch(hover, /Usage Resets/)
  assert.equal(redraws.count, 1)
  assert.deepEqual(warnings, [])
  assert.deepEqual(callsTo('showWarningMessage'), [])
  assert.deepEqual(callsTo('showInformationMessage').map(([message]) => message), [
    'Statumo shows the limits in Codex’s session logs, since `statumo.codex.fetchLimitsFromAppServer` is off. Turn the setting on to read Codex’s current limits from the Codex app server.',
    'Statumo reads Codex usage resets from the Codex app server, which it doesn’t start while `statumo.codex.fetchLimitsFromAppServer` is off. Turn the setting on to use a reset.',
  ])
})

test('while the app server waits after failures, no window reads it on focus, and the fetch command and the reset command\'s fresh read still run and count', async t => {
  /** The shared storage folder, the Codex home, and the wait another window saved after three failures. */
  const storage = mkdtempSync(path.join(root, 'storage-'))
  const home = newHome()
  const waits = createCodexWaits(storage, '')

  await waits.write(home, { failures: 3, nextAt: Date.now() + 3_600_000 })

  /** The fake Codex's log, whose every read fails, and two focused windows. */
  const logPath = await installFakeCodex({ [methods.read]: { error: { code: -32603, message: 'boom' } } })
  const first = createResets(homeGetter(home), storage, { isFocused: true }).resets
  const second = createResets(homeGetter(home), storage, { isFocused: true }).resets

  t.after(() => [first, second].forEach(resets => resets.dispose()))

  /**
   * Count the reads the app server got.
   * @returns {Promise<number>} How many.
   */
  const reads = async () => (await readFakeLog(logPath)).filter(request => request.method === methods.read).length

  await first.readIfOld()
  await second.readIfOld()

  assert.equal(await reads(), 0)

  await first.fetchNow()
  await first.readIfOld()

  assert.equal(await reads(), 1)

  await second.useReset()
  await second.readIfOld()

  assert.equal(await reads(), 2)
  assert.deepEqual(messages(), ['Couldn’t read Codex usage. See the Statumo output for details.', 'Couldn’t read Codex usage resets. See the Statumo output for details.'])
  assert.equal((await waits.read(home)).failures, 5)
})
