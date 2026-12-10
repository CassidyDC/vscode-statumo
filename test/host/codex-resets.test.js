/**
 * Codex usage reset command tests.
 * @file Check that using a Codex usage reset reads the resets first, asks before using one, retries reads without details, and keeps to one Codex home, with a fake Codex program.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { createCodexResets } from '../../src/host/codex-resets.js'
import { setProgramFolder } from '../../src/programs.js'
import { codexPlatform, readFakeLog, writeFakeCodex, writeFakeExtension } from '../support/fake-programs.js'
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
 * Install a fake Codex extension whose program answers each method from a table, and logs each request.
 * @param {Record<string, object>} answers - The reply for each method.
 * @returns {Promise<string>} The log of the program's requests.
 */
async function installFakeCodex(answers) {
  written.count += 1

  /** The test's own folder, and the program's log. */
  const folder = path.join(root, String(written.count))
  const logPath = path.join(folder, 'requests.jsonl')

  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(folder, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => writeFakeCodex(filePath, { answers, logPath }))

  setExtension('openai.chatgpt', extensionPath)

  return logPath
}

/**
 * Create the reset commands with the Codex item on, for a home folder each settings read names.
 * @param {() => string} [home] - Gives the Codex home folder for each settings read.
 * @param {string} [storageDirectory] - The directory shared between simulated windows.
 * @returns {{ resets: ReturnType<typeof createCodexResets>, warnings: string[] }} The commands, and the warnings they logged.
 */
function createResets(home = () => '/codex/home', storageDirectory) {
  /** The warnings logged. */
  const warnings = []

  /** The commands under test. */
  const resets = createCodexResets({
    storageDirectory,

    /**
     * Read settings with the Codex item on.
     * @returns {object} The settings.
     */
    readSettings: () => ({ timeFormat: '12h', codexDirectory: home(), tools: { codex: { enabled: true } } }),

    /**
     * Report no focus, so the timer never reads.
     * @returns {boolean} False.
     */
    isFocused: () => false,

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
