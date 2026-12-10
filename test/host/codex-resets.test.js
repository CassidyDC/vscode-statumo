/**
 * Codex usage reset command tests.
 * @file Check that using a Codex usage reset reads the resets first, asks before using one, retries reads without details, and keeps to one Codex home, and that an app server that answers wrongly leaves the logs' limits showing, with a fake Codex program.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { createCodexResets } from '../../src/host/codex-resets.js'
import { createTools } from '../../src/providers/index.js'
import { setProgramFolder } from '../../src/programs.js'
import { buildTooltip } from '../../src/view/tooltip/index.js'
import { codexPlatform, readFakeLog, writeFakeAnswers, writeFakeCodex, writeFakeExtension } from '../support/fake-programs.js'
import { answerWith, callsTo, reset, setExtension } from '../support/fake-vscode.js'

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
 * turn from a list, and logs each request.
 * @param {Record<string, object> | object[]} answers - The reply for each method, or the replies in turn, where `{ hangs: true }` never answers.
 * @returns {Promise<string>} The log of the program's requests.
 */
async function installFakeCodex(answers) {
  written.count += 1

  /** The test's own folder, and the program's log. */
  const folder = path.join(root, String(written.count))
  const logPath = path.join(folder, 'requests.jsonl')

  await fs.mkdir(folder, { recursive: true })

  /** The file of replies in turn, when there's a list. */
  const answersPath = Array.isArray(answers) ? await writeFakeAnswers(path.join(folder, 'answers.json'), answers) : undefined

  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(folder, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => writeFakeCodex(filePath, Array.isArray(answers) ? { answersPath, logPath } : { answers, logPath }))

  setExtension('openai.chatgpt', extensionPath)

  return logPath
}

/**
 * Create the reset commands with the Codex item on, for a home folder each settings read names.
 * @param {() => string} [home] - Gives the Codex home folder for each settings read.
 * @param {string} [storageDirectory] - The directory shared between simulated windows.
 * @param {object} [options] - How the window behaves.
 * @param {boolean} [options.isFocused] - Whether the window has focus, so a read on focus runs.
 * @param {number} [options.requestTimeoutMs] - How long each app server request may take.
 * @returns {{ resets: ReturnType<typeof createCodexResets>, warnings: string[] }} The commands, and the warnings they logged.
 */
function createResets(home = () => '/codex/home', storageDirectory, { isFocused = false, requestTimeoutMs } = {}) {
  /** The warnings logged. */
  const warnings = []

  /** The commands under test. */
  const resets = createCodexResets({
    storageDirectory,
    requestTimeoutMs,

    /**
     * Read settings with the Codex item on.
     * @returns {object} The settings.
     */
    readSettings: () => ({ timeFormat: '12h', codexDirectory: home(), tools: { codex: { enabled: true } } }),

    /**
     * Report the window's focus. The timer's reads are 5 minutes apart, so no test sees one.
     * @returns {boolean} Whether the window has focus.
     */
    isFocused: () => isFocused,

    /**
     * Do nothing on a new read.
     * @returns {void}
     */
    onChange: () => {},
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
    },
  })
  return { resets, warnings }
}

test('sends no consume request when the confirmation is cancelled', async () => {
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
  const { resets, warnings } = createResets()

  await resets.useReset()
  resets.dispose()

  assert.deepEqual(callsTo('showWarningMessage'), [['Couldn’t read Codex usage resets. See the Statumo output for details.']])
  assert.match(warnings[0], /not signed in/)
  assert.deepEqual((await readFakeLog(logPath)).map(request => request.method), [methods.read])
})

test('reads up to three times while the resets come without their details', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: { result: { rateLimitResetCredits: { availableCount: 2, credits: null } } } })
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

  /** The commands under test, whose home folder changes after the first settings read. */
  const { resets } = createResets(() => {
    reads += 1
    return reads === 1 ? '/codex/first' : '/codex/second'
  })

  answerWith('showWarningMessage', 'Use Reset')
  await resets.useReset()
  resets.dispose()

  /** The requests until the reset was used. */
  const requests = await readFakeLog(logPath)
  const consumed = requests.findIndex(request => request.method === methods.consume)

  assert.ok(consumed > 0)
  assert.deepEqual(requests.slice(0, consumed + 1).map(request => request.home), Array(consumed + 1).fill('/codex/first'))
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
    const { resets, warnings } = createResets(() => home, undefined, { isFocused: true, requestTimeoutMs: 1500 })

    await resets.readIfOld()
    await resets.readIfOld()

    /** The Codex item's usage and hover. */
    const { usage, hover } = await readCodexItem(resets, home)

    resets.dispose()

    assert.equal((await readFakeLog(logPath)).length, hasResets ? 1 : 2)
    assert.deepEqual(popUps(), [])
    assert.equal(warnings.length, 1)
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
  assert.deepEqual(usage.limitsUpdatedAt, readAt)
  assert.equal(usage.resets.availableCount, 3)
})

test('an answer without rateLimits still shows its resets, and one can be used', async () => {
  /** The fake Codex's log, and the commands under test. */
  const logPath = await installFakeCodex({ [methods.read]: { result: { rateLimitResetCredits: otherResets } }, [methods.consume]: { result: { outcome: 'reset' } } })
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
