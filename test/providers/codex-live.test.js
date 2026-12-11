/**
 * Codex live status tests.
 * @file Check the app server client, the live limits and resets, each judged apart, using a reset, the poller, and the reader's preference for newer live limits.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createCodexAccount, fingerprintAccount } from '../../src/providers/codex/account.js'
import { AppServerError, findCodexProgram, requestAppServer } from '../../src/providers/codex/app-server.js'
import { createCodexReader } from '../../src/providers/codex/index.js'
import { consumeReset, createLivePoller, currentResets, forSignIn, mergeLiveStatus, readLiveStatus } from '../../src/providers/codex/live.js'
import { createTools } from '../../src/providers/index.js'
import { setProgramFolder } from '../../src/programs.js'
import { limitsObservedAt } from '../../src/usage/model.js'
import { codexSamples, rateLimitsAnswer } from '../support/codex-samples.js'
import { readFakeLog, writeFakeAnswers, writeFakeCodex } from '../support/fake-programs.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-codex-live-'))
  setProgramFolder(path.join(root, 'run'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * An app server answer with both windows and three resets, one already used.
 * @type {object}
 */
const rateLimitsResult = {
  rateLimits: {
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_795_694_178 },
    secondary: { usedPercent: 71, windowDurationMins: 10_080, resetsAt: 1_795_765_319 },
  },
  rateLimitResetCredits: {
    availableCount: 2,
    credits: [
      { id: 'later', resetType: 'codexRateLimits', status: 'available', expiresAt: 1_897_112_314, title: 'Full reset (Weekly + 5 hr)' },
      { id: 'used', status: 'redeemed', expiresAt: 1_790_000_000, title: 'Full reset (Weekly + 5 hr)' },
      { id: 'sooner', status: 'available', expiresAt: 1_896_158_754 },
    ],
  },
}

/**
 * Write a fake Codex program that answers the handshake, then one request with a fixed reply.
 * @param {string} name - The program's file name.
 * @param {object} reply - What the program answers the request with, such as `{ result }` or `{ error }`.
 * @returns {Promise<string>} The program's path.
 */
function writeFakeProgram(name, reply) {
  return writeFakeCodex(path.join(root, name), { answers: { '*': reply } })
}

test('Codex live: sends one request after the handshake and returns its result', async () => {
  /** A program that answers with a result, and one that answers with an error. */
  const program = await writeFakeProgram('codex-ok.cjs', { result: { ok: true } })
  const failing = await writeFakeProgram('codex-error.cjs', { error: { message: 'not signed in' } })

  assert.deepEqual(await requestAppServer({ program, codexHome: '/home/codex', method: 'account/rateLimits/read', params: {} }), { ok: true })
  await assert.rejects(requestAppServer({ program: failing, codexHome: '/home/codex', method: 'x', params: {} }), /not signed in/)
  await assert.rejects(requestAppServer({ program: path.join(root, 'missing'), codexHome: '/home/codex', method: 'x', params: {} }))
})

test('Codex live: finds the program the Codex extension ships for this platform, or falls back to the path', async () => {
  /** The program's file name, and the platform the fixtures are found for. */
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const host = { platform: 'darwin', arch: 'arm64' }

  /**
   * Build a fake extension folder with a program for each platform folder named.
   * @param {string} folderName - The extension's folder name.
   * @param {string[]} platforms - The platform folders.
   * @returns {Promise<string>} The extension's folder.
   */
  const extension = async (folderName, platforms) => {
    /** The extension's folder. */
    const extensionPath = path.join(root, folderName)

    for (const platform of platforms) {
      await fs.mkdir(path.join(extensionPath, 'bin', platform), { recursive: true })
      await fs.writeFile(path.join(extensionPath, 'bin', platform, name), '')
    }

    return extensionPath
  }

  /** An extension for several platforms, one with a lone folder, and one without this platform's. */
  const universal = await extension('extension-universal', ['linux-x86_64', 'macos-aarch64', 'macos-x86_64'])
  const single = await extension('extension-single', ['darwin-arm64-build'])
  const others = await extension('extension-others', ['linux-x86_64', 'windows-x86_64'])

  assert.equal(findCodexProgram(universal, host), path.join(universal, 'bin', 'macos-aarch64', name))
  assert.equal(findCodexProgram(universal, { platform: 'linux', arch: 'x64' }), path.join(universal, 'bin', 'linux-x86_64', name))
  assert.equal(findCodexProgram(single, host), path.join(single, 'bin', 'darwin-arm64-build', name))
  assert.equal(findCodexProgram(others, host), 'codex')
  assert.equal(findCodexProgram(path.join(root, 'nowhere'), host), 'codex')
  assert.equal(findCodexProgram(undefined, host), 'codex')
})

test('Codex live: reads the limits and the resets that can be used, soonest to expire first', async () => {
  /** The requests sent. */
  const sent = []

  /** The status read. */
  const status = await readLiveStatus(async (method, params) => {
    sent.push({ method, params })
    return rateLimitsResult
  }, new Date(0))

  assert.deepEqual(sent, [{ method: 'account/rateLimits/read', params: { excludeResetCreditDetails: false } }])
  assert.equal(status.limits.fiveHour.percentUsed, 100)
  assert.equal(status.limits.sevenDay.resetsAt.getTime(), 1_795_765_319_000)
  assert.equal(status.resets.availableCount, 2)
  assert.deepEqual(status.resets.credits.map(credit => credit.id), ['sooner', 'later'])
  assert.equal(status.resets.credits[0].title, 'Usage reset')

  /** A status whose resets came without their details. */
  const countOnly = await readLiveStatus(async () => ({ rateLimitResetCredits: { availableCount: 3, credits: null } }))

  assert.deepEqual(countOnly.resets, { availableCount: 3, credits: null })

  /** A status with neither view of the limits, nor resets. */
  const empty = await readLiveStatus(async () => ({}))

  assert.equal(empty.limits, null)
  assert.equal(empty.limitsReadAt, null)
  assert.equal(empty.resets, null)
  assert.ok(empty.resetsReadAt)
})

test('Codex live: uses a reset with the key it\'s given, and reads only the four outcomes the schema names', async () => {
  /** The requests sent. */
  const sent = []

  /**
   * Answer a reset with an outcome.
   * @param {string} outcome - The outcome.
   * @returns {import('../../src/providers/codex/live.js').AppServerRequest} The request sender.
   */
  const answer = outcome => async (method, params) => {
    sent.push({ method, params })
    return { outcome }
  }

  assert.equal(await consumeReset(answer('reset'), 'sooner', 'key-1'), 'reset')
  assert.equal(sent[0].method, 'account/rateLimitResetCredit/consume')
  assert.deepEqual(sent[0].params, { creditId: 'sooner', idempotencyKey: 'key-1' })

  for (const outcome of ['nothingToReset', 'noCredit', 'alreadyRedeemed']) assert.equal(await consumeReset(answer(outcome), 'sooner', 'key-1'), outcome)

  assert.equal(await consumeReset(answer('mystery'), 'sooner', 'key-1'), null)
})

test('Codex live: reads every field of the samples the schema check compares, from either view of the limits', async () => {
  /** The requests sent, and the sample requests Statumo should have sent. */
  const sent = []
  const sampleRequests = codexSamples.filter(sample => sample.from === 'client' && sample.message.method?.startsWith('account/'))

  /**
   * Answer every request with one result, keeping the requests.
   * @param {object} result - The result.
   * @returns {import('../../src/providers/codex/live.js').AppServerRequest} The request sender.
   */
  const answerWith = result => async (method, params) => {
    sent.push({ method, params })
    return result
  }

  /** The sample answer, read the way the app server sends it. */
  const status = await readLiveStatus(answerWith(rateLimitsAnswer.result), new Date(0))

  /** The sample's bucket in the single-bucket view alone, as an app server without the multi-bucket view sends it. */
  const { rateLimitsByLimitId, ...singleView } = rateLimitsAnswer.result
  const single = await readLiveStatus(async () => singleView, new Date(0))

  /** What both views should read as. */
  const limits = {
    fiveHour: { percentUsed: rateLimitsByLimitId.codex.primary.usedPercent, resetsAt: new Date(rateLimitsByLimitId.codex.primary.resetsAt * 1000) },
    sevenDay: { percentUsed: rateLimitsByLimitId.codex.secondary.usedPercent, resetsAt: new Date(rateLimitsByLimitId.codex.secondary.resetsAt * 1000) },
  }

  assert.deepEqual([status.limits.fiveHour, status.limits.sevenDay], [limits.fiveHour, limits.sevenDay])
  assert.deepEqual([single.limits.fiveHour, single.limits.sevenDay], [limits.fiveHour, limits.sevenDay])
  assert.equal(status.accountId, 'smoke-account')
  assert.deepEqual(status.resets.credits, [{ id: 'smoke-credit', title: 'Full reset', expiresAt: new Date(4_102_444_800_000) }])
  assert.deepEqual([...status.creditStatuses], [['smoke-credit', 'available'], ['used-credit', 'redeemed']])

  /** Each reset outcome sample, and what using a reset makes of it. */
  const outcomes = codexSamples.filter(sample => sample.answers === 'account/rateLimitResetCredit/consume')

  assert.equal(outcomes.length, 4)

  for (const sample of outcomes) assert.equal(await consumeReset(answerWith(sample.message.result), 'smoke-credit', 'attempt-key'), sample.message.result.outcome)

  assert.deepEqual(sent.slice(0, 2).map(({ method, params }) => ({ method, id: 2, params })), sampleRequests.map(sample => sample.message))
})

/**
 * Build a poller over a fake app server whose home folder, answers, and failures the test controls.
 * @param {object} [options] - The poller's clock and the random part of its waits, which tests fix.
 * @param {() => Date} [options.now] - Gives the current time.
 * @param {() => number} [options.random] - Gives the random part of a lengthened wait.
 * @returns {{ poller: ReturnType<typeof createLivePoller>, state: { home: string | null, answer: object | Promise<object>, isFailing: boolean, error: Error | null, access: string | null, requests: number, changes: number, warnings: string[], debugs: string[], fetching: boolean[] } }} The poller, and the state it reads.
 */
function fakePoller({ now, random } = {}) {
  /** The home folder, or null while Codex is off, the next answer, whether requests fail and with what, how Codex signs in, and counters. */
  const state = { home: '/home/a', answer: rateLimitsResult, isFailing: false, error: null, access: 'subscription', requests: 0, changes: 0, warnings: [], debugs: [], fetching: [] }

  /**
   * Count a request, then answer it or fail.
   * @returns {Promise<object>} The answer.
   */
  const request = async () => {
    state.requests += 1
    if (state.isFailing) throw state.error ?? new Error('offline')
    return state.answer
  }

  /** The poller under test. */
  const poller = createLivePoller({
    /**
     * Give the target while Codex is on.
     * @returns {{ request: () => Promise<object>, home: string } | null} The target, or null.
     */
    getTarget: () => (state.home ? {
      request,
      home: state.home,

      /**
       * Give how Codex signs in.
       * @returns {Promise<string>} The sign-in mode.
       */
      readAccess: async () => state.access,
    } : null),

    /**
     * Never read on the timer.
     * @returns {boolean} False.
     */
    isWanted: () => false,

    /**
     * Count a change.
     * @returns {void}
     */
    onChange: () => {
      state.changes += 1
    },

    /**
     * Record the change in request progress.
     * @param {boolean} active - Whether usage is being fetched.
     * @returns {void}
     */
    onFetchingChange: active => state.fetching.push(active),

    /**
     * Keep a warning.
     * @param {string} message - The warning.
     * @returns {number} The warnings' count.
     */
    warn: message => state.warnings.push(message),

    /**
     * Keep a debug line.
     * @param {string} message - The line.
     * @returns {number} The debug lines' count.
     */
    debug: message => state.debugs.push(message),
    ...(now && { now }),
    ...(random && { random }),
  })
  return { poller, state }
}

test('Codex live: the poller shares a read in flight, logs a new failure once, keeps the last reset details, and skips reads while Codex is off', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  await Promise.all([poller.read(), poller.read()])

  assert.equal(state.requests, 1)
  assert.equal(state.changes, 1)
  assert.deepEqual(state.fetching, [true, false])
  assert.equal(poller.latest().resets.availableCount, 2)

  state.answer = { rateLimitResetCredits: { availableCount: 2, credits: null } }

  /** A read without the details. */
  const countOnly = await poller.read()

  assert.equal(countOnly.resets.credits, null)
  assert.deepEqual(poller.latest().resets.credits.map(credit => credit.id), ['sooner', 'later'])

  state.answer = { rateLimitResetCredits: { availableCount: 0, credits: null } }
  await poller.read()

  assert.equal(poller.latest().resets.credits, null)

  state.home = null

  assert.equal(await poller.read(), null)
  assert.equal(poller.latest(), null)
  poller.dispose()
})

test('Codex live: a failed read returns null and keeps the last status on display, with its read time, and lists the failure for each part and how long each read took', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  assert.deepEqual(poller.sources().map(source => [source.id, source.attemptedAt]), [['appServerLimits', null], ['appServerResets', null]])

  await poller.read()

  /** The good read's time, and each part's state after it. */
  const readAt = poller.latest().limitsReadAt
  const [limits, resets] = poller.sources()

  assert.ok(limits.durationMs >= 0)
  assert.deepEqual(limits, { id: 'appServerLimits', attemptedAt: readAt, durationMs: limits.durationMs, succeededAt: readAt, readingAt: readAt, reason: null, nextAttemptAt: null })
  assert.deepEqual(resets, { id: 'appServerResets', attemptedAt: readAt, durationMs: limits.durationMs, succeededAt: readAt, readingAt: readAt, reason: null, nextAttemptAt: null })

  state.isFailing = true

  assert.equal(await poller.read(), null)
  assert.equal(await poller.read(), null)
  assert.deepEqual(state.warnings, [])
  assert.equal(state.debugs.length, 1)
  assert.deepEqual(state.fetching, [true, false, true, false, true, false])
  assert.match(state.debugs[0], /^Couldn't read Codex's live usage \(unexpected\): offline$/)
  assert.equal(poller.latest().resets.availableCount, 2)
  assert.equal(poller.latest().limitsReadAt, readAt)
  assert.deepEqual(poller.sources().map(source => [source.reason, source.succeededAt, source.readingAt]), [['unexpected', readAt, readAt], ['unexpected', readAt, readAt]])
  assert.ok(poller.sources()[0].attemptedAt >= readAt)
  poller.dispose()
})

test('Codex live: automatic reads on the 5-minute timer wait 10 and then 20 minutes while the app server keeps failing, a read the user asks for still runs, and a success or a missing Codex brings back the normal wait', async () => {
  /** The fake clock's start and minutes since. */
  const start = new Date('2026-12-11T09:00:00Z').getTime()
  const clock = { minutes: 0 }

  /** The poller on the fake clock, with no random part in its waits. */
  const { poller, state } = fakePoller({
    /**
     * Read the fake clock.
     * @returns {Date} The fake time.
     */
    now: () => new Date(start + clock.minutes * 60_000),

    /**
     * Give no random part.
     * @returns {number} Zero.
     */
    random: () => 0,
  })

  /**
   * Move the fake clock, and make an automatic read.
   * @param {number} minutes - The minutes since the start.
   * @returns {Promise<number>} The requests sent so far.
   */
  const readAt = async minutes => {
    clock.minutes = minutes
    await poller.read({ isAutomatic: true })

    return state.requests
  }

  state.isFailing = true

  assert.deepEqual([await readAt(0), await readAt(5), await readAt(14), await readAt(15), await readAt(34)], [1, 2, 2, 3, 3])

  await poller.settled()

  assert.deepEqual(poller.sources().map(source => source.nextAttemptAt), [new Date(start + 35 * 60_000), new Date(start + 35 * 60_000)])
  state.isFailing = false

  assert.ok(await poller.read())
  assert.equal(state.requests, 4)
  assert.equal(await readAt(36), 5)

  await poller.settled()

  assert.deepEqual(poller.sources().map(source => source.nextAttemptAt), [null, null])

  state.isFailing = true
  state.error = new AppServerError('notFound', 'Couldn\'t start the Codex app server')

  assert.deepEqual([await readAt(38), await readAt(38), await readAt(39)], [6, 7, 8])
  poller.dispose()
})

test('Codex live: the poller keeps reset details only for the same home folder and count', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  await poller.read()
  state.home = '/home/b'
  state.answer = { rateLimitResetCredits: { availableCount: 2, credits: null } }

  assert.equal(poller.latest(), null)
  await poller.read()

  assert.equal(poller.latest().resets.credits, null)

  state.home = '/home/a'
  state.answer = rateLimitsResult
  await poller.read()
  state.answer = { rateLimitResetCredits: { availableCount: 1, credits: null } }
  await poller.read()

  assert.equal(poller.latest().resets.credits, null)
  poller.dispose()
})

test('Codex live: a read that finishes after the home folder changed is not shown', async () => {
  /** The poller under test, and a way to release the first answer. */
  const { poller, state } = fakePoller()
  let release

  state.answer = new Promise(resolve => {
    release = resolve
  })

  /** The read for the first home folder. */
  const first = poller.read()

  state.home = '/home/b'
  release(rateLimitsResult)
  await first

  assert.equal(poller.latest(), null)
  assert.equal(state.changes, 0)
  poller.dispose()
})

test('Codex live: the reader prefers live limits read after the logs, the logs\' on a tie, and adds the resets', async () => {
  /** The Codex home folder, the current time, and today's log folder. */
  const homeDirectory = path.join(root, 'codex-home')
  const now = new Date()

  /** Today's log folder. */
  const day = path.join(
    homeDirectory,
    'sessions',
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  )

  /** When the log's limits were reported. */
  const loggedAt = new Date(now.getTime() - 60_000)

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(path.join(day, 'rollout-2026-11-26T07-00-00-04d500d0-4500-7642-bd37-dc1c8bda390f.jsonl'), `${JSON.stringify({
    timestamp: loggedAt.toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: 98, window_minutes: 300, resets_at: 1_795_694_178 }, plan_type: 'plus' } },
  })}\n`)

  /** The reader under test, and a live status read before and after the log. */
  const readCodexUsage = createCodexReader()
  const older = await readLiveStatus(async () => ({ ...rateLimitsResult, rateLimits: { primary: { usedPercent: 50, windowDurationMins: 300 } } }), new Date(loggedAt.getTime() - 1000))
  const newer = await readLiveStatus(async () => rateLimitsResult, now)

  /** The readings with each. */
  const withOlder = await readCodexUsage({ homeDirectory, folders: [], now, live: older })
  const withNewer = await readCodexUsage({ homeDirectory, folders: [], now, live: newer })

  assert.equal(withOlder.limits.fiveHour.percentUsed, 98)
  assert.equal(withOlder.resets.availableCount, 2)
  assert.equal(withNewer.limits.fiveHour.percentUsed, 100)
  assert.equal(withNewer.limits.sevenDay.percentUsed, 71)
  assert.deepEqual([withOlder.limits.fiveHour.source, withNewer.limits.fiveHour.source, withNewer.limits.sevenDay.source], ['log', 'appServer', 'appServer'])
  assert.equal((await readCodexUsage({ homeDirectory, folders: [], now, live: await readLiveStatus(async () => rateLimitsResult, loggedAt) })).limits.fiveHour.source, 'log', 'a live status read at the same time as the log')
  assert.equal((await readCodexUsage({ homeDirectory, folders: [], now, live: older })).limits.fiveHour.observedAt.getTime(), loggedAt.getTime(), 'an older live status read after a newer one')
  assert.equal(limitsObservedAt(withNewer.limits).getTime(), now.getTime())
  assert.equal(withNewer.plan, 'Plus')
  assert.equal((await readCodexUsage({ homeDirectory, folders: [], now })).resets, null)
})

test('Codex live: the reader shows live limits and resets before Codex has written a log', async () => {
  /** A Codex home folder with no session logs. */
  const homeDirectory = path.join(root, 'codex-empty')

  /** A live status at 64% with one reset. */
  const live = await readLiveStatus(async () => ({
    rateLimits: { primary: { usedPercent: 64, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'only', status: 'available' }] },
  }), new Date())

  await fs.mkdir(path.join(homeDirectory, 'sessions'), { recursive: true })

  /** The reader under test, and its reading. */
  const readCodexUsage = createCodexReader()
  const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now: new Date(), live })

  assert.equal(usage.session, null)
  assert.equal(usage.limits.fiveHour.percentUsed, 64)
  assert.equal(usage.resets.availableCount, 1)
  assert.equal(usage.access, 'subscription')
  assert.equal(await readCodexUsage({ homeDirectory, folders: [], now: new Date() }), null)
})

/**
 * Write a session log for today that reports the 5-hour limit, in a Codex home folder.
 * @param {string} homeDirectory - The Codex home folder.
 * @param {Date} loggedAt - When the limit was logged.
 * @param {number} percent - The percent used.
 * @returns {Promise<void>} Resolves once the log is written.
 */
async function writeLimitsLog(homeDirectory, loggedAt, percent) {
  /** Today's log folder. */
  const day = path.join(homeDirectory, 'sessions', String(loggedAt.getFullYear()), String(loggedAt.getMonth() + 1).padStart(2, '0'), String(loggedAt.getDate()).padStart(2, '0'))

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(path.join(day, 'rollout-2026-12-01T07-00-00-04d500d0-4500-7642-bd37-dc1c8bda3900.jsonl'), `${JSON.stringify({
    timestamp: loggedAt.toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: percent, window_minutes: 300, resets_at: 1_895_694_178 }, plan_type: 'plus' } },
  })}\n`)
}

/**
 * The message Codex's app server answers a method it doesn't know with: serde's unknown variant
 * error, which lists every method the server knows and runs to several kilobytes.
 * @type {string}
 */
const unknownMethodMessage = `Invalid request: unknown variant \`account/rateLimits/read\`, expected one of ${Array.from({ length: 120 }, (_, index) => `\`method/number${index}\``).join(', ')}`

test('Codex live: the client keeps the server error\'s code and data, and names why a request failed', async () => {
  /** A program that refuses with a code and data, one that never answers, and the file of its answers. */
  const refusing = await writeFakeProgram('codex-refuses.cjs', { error: { code: -32600, message: 'usage is unavailable for model provider `custom`', data: { reason: 'usageUnavailable' } } })
  const answersPath = await writeFakeAnswers(path.join(root, 'hanging-answers.json'), [{ hangs: true }])
  const logPath = path.join(root, 'hanging-requests.jsonl')
  const hanging = await writeFakeCodex(path.join(root, 'codex-hangs.cjs'), { answersPath, logPath })

  /** What each request threw. */
  const refused = await requestAppServer({ program: refusing, codexHome: '/home/codex', method: 'x', params: {} }).catch(error => error)
  const missing = await requestAppServer({ program: path.join(root, 'missing'), codexHome: '/home/codex', method: 'x', params: {} }).catch(error => error)
  const timedOut = await requestAppServer({ program: hanging, codexHome: '/home/codex', method: 'account/rateLimits/read', params: {}, timeoutMs: 4000 }).catch(error => error)

  assert.ok(refused instanceof AppServerError)
  assert.equal(refused.reason, 'refused')
  assert.equal(refused.code, -32600)
  assert.deepEqual(refused.data, { reason: 'usageUnavailable' })
  assert.equal(missing.reason, 'notFound')
  assert.equal(timedOut.reason, 'timeout')
  assert.equal(timedOut.code, null)
  assert.deepEqual((await readFakeLog(logPath)).map(request => request.method), ['account/rateLimits/read'])
})

test('Codex live: judges the limits and the resets apart, failing only a part that lacks a field the schema requires', async () => {
  /** The time the reads are dated by. */
  const now = new Date(0)

  /**
   * Read a status from a fixed answer.
   * @param {unknown} answer - The app server's answer.
   * @returns {Promise<import('../../src/providers/codex/live.js').LiveStatus>} The status.
   */
  const read = answer => readLiveStatus(async () => answer, now)

  /** Resets that read well. */
  const resets = { availableCount: 1, credits: [] }

  /** An answer whose window renamed `usedPercent`, and one with no `rateLimits`. */
  const renamed = await read({ rateLimits: { primary: { used_percent: 40, windowDurationMins: 300 } }, rateLimitResetCredits: resets })
  const noLimits = await read({ rateLimitResetCredits: resets })

  for (const status of [renamed, noLimits]) {
    assert.equal(status.limits, null)
    assert.equal(status.limitsReadAt, null)
    assert.deepEqual(status.resets, resets)
    assert.equal(status.resetsReadAt, now)
  }

  /** An answer whose resets lack their count. */
  const noCount = await read({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } }, rateLimitResetCredits: { count: 1 } })

  assert.equal(noCount.limits.fiveHour.percentUsed, 40)
  assert.equal(noCount.limitsReadAt, now)
  assert.equal(noCount.resets, null)
  assert.equal(noCount.resetsReadAt, null)

  /** An answer that isn't an object fails both parts. */
  const broken = await read('nonsense')

  assert.equal(broken.limitsReadAt, null)
  assert.equal(broken.resetsReadAt, null)
})

test('Codex live: reads the codex bucket first, skips another bucket and a window without a length, and reads null parts as empty', async () => {
  /** The time the reads are dated by. */
  const now = new Date(0)

  /**
   * Read a status from a fixed answer.
   * @param {unknown} answer - The app server's answer.
   * @returns {Promise<import('../../src/providers/codex/live.js').LiveStatus>} The status.
   */
  const read = answer => readLiveStatus(async () => answer, now)

  /** An answer with only the multi-bucket view, and one with both views. */
  const byIdOnly = await read({ rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300 } } } })
  const both = await read({ rateLimits: { primary: { usedPercent: 90, windowDurationMins: 300 } }, rateLimitsByLimitId: { codex: { secondary: { usedPercent: 33, windowDurationMins: 10_080 } } } })

  assert.equal(byIdOnly.limits.fiveHour.percentUsed, 12)
  assert.equal(byIdOnly.limitsReadAt, now)
  assert.equal(both.limits.fiveHour, null)
  assert.equal(both.limits.sevenDay.percentUsed, 33)

  /** The single-bucket view filled from another bucket, a window without a length, and the empty parts the schema allows. */
  const premium = await read({ rateLimits: { limitId: 'premium', primary: { usedPercent: 70, windowDurationMins: 300 } }, rateLimitsByLimitId: { premium: {} } })
  const noLength = await read({ rateLimits: { limitId: 'codex', primary: { usedPercent: 70 }, secondary: null } })
  const empty = await read({ rateLimits: { primary: null, secondary: null }, rateLimitResetCredits: null })

  for (const status of [premium, noLength, empty]) {
    assert.equal(status.limits, null)
    assert.equal(status.limitsReadAt, now)
  }

  assert.equal(empty.resets, null)
  assert.equal(empty.resetsReadAt, now)
})

test('Codex live: an API-key refusal or unavailable usage is an answer with no limits, and any other -32600 is refused', async () => {
  /** The poller under test, refusing as Codex does for an API-key sign-in. */
  const { poller, state } = fakePoller()

  await poller.read()
  state.isFailing = true
  state.error = new AppServerError('refused', 'chatgpt authentication required to read rate limits', { code: -32600 })
  state.access = 'api'

  /** The answer for the API-key sign-in. */
  const apiKey = await poller.read()

  assert.equal(apiKey.limits, null)
  assert.equal(apiKey.resets, null)
  assert.ok(apiKey.limitsReadAt && apiKey.resetsReadAt)
  assert.equal(poller.latest().limits, null)
  assert.equal(poller.latest().resets, null)
  assert.deepEqual(poller.failures(), { limits: null, resets: null })
  assert.deepEqual(state.warnings, [])

  state.access = 'subscription'
  state.error = new AppServerError('refused', 'usage is unavailable for model provider `custom`', { code: -32600, data: { reason: 'usageUnavailable' } })

  assert.ok(await poller.read())
  assert.deepEqual(poller.failures(), { limits: null, resets: null })

  state.error = new AppServerError('refused', unknownMethodMessage, { code: -32600 })

  assert.equal(await poller.read(), null)
  assert.equal(await poller.read(), null)
  assert.deepEqual(poller.failures(), { limits: 'refused', resets: 'refused' })
  assert.deepEqual(state.warnings, [])
  assert.equal(state.debugs.length, 1)
  assert.ok(state.debugs[0].length < 400)
  assert.match(state.debugs[0], /unknown variant `account\/rateLimits\/read`.*…$/)
  poller.dispose()
})

test('Codex live: a part that can\'t be read keeps its last value, marked as kept with its first read time, while the other part replaces its own', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  await poller.read()

  /** When the good limits were read. */
  const firstReadAt = poller.latest().limitsReadAt

  state.answer = { rateLimits: { primary: { used_percent: 10, windowDurationMins: 300 } }, rateLimitResetCredits: { availableCount: 5, credits: [] } }
  await poller.read()
  await poller.read()

  /** The status after two answers whose limits changed shape. */
  const kept = poller.latest()

  assert.equal(kept.limits.fiveHour.percentUsed, 100)
  assert.equal(kept.limits.fiveHour.isKept, true)
  assert.equal(kept.limits.fiveHour.observedAt, firstReadAt)
  assert.equal(kept.limitsReadAt, firstReadAt)
  assert.equal(kept.resets.availableCount, 5)
  assert.ok(kept.resetsReadAt > firstReadAt || kept.resetsReadAt.getTime() === firstReadAt.getTime())
  assert.deepEqual(poller.failures(), { limits: 'invalidResponse', resets: null })
  assert.equal(state.warnings.length, 1)
  assert.match(state.warnings[0], /Codex answered with limits in a shape Statumo can't read, so it keeps the last limits it read\.$/)

  state.answer = { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } }, rateLimitResetCredits: { available: 5 } }
  await poller.read()

  /** The status after an answer whose resets changed shape. */
  const keptResets = poller.latest()

  assert.equal(keptResets.limits.fiveHour.percentUsed, 20)
  assert.equal(keptResets.limits.fiveHour.isKept, undefined)
  assert.equal(keptResets.resets.availableCount, 5)
  assert.equal(keptResets.resets.isKept, true)
  assert.deepEqual(poller.failures(), { limits: null, resets: 'invalidResponse' })
  assert.equal(state.warnings.length, 2)
  assert.match(state.warnings[1], /Codex answered with usage resets in a shape Statumo can't read, so it keeps the last usage resets it read\.$/)
  poller.dispose()
})

test('Codex live: the log line for parts that can\'t be read says none show when nothing was read before', async () => {
  /** The poller under test, whose first answer has both parts in a shape Statumo can't read. */
  const { poller, state } = fakePoller()

  state.answer = { rateLimits: { primary: { used_percent: 10, windowDurationMins: 300 } }, rateLimitResetCredits: { available: 5 } }
  await poller.read()

  assert.equal(poller.latest().limits, null)
  assert.equal(poller.latest().resets, null)
  assert.equal(state.warnings.length, 1)
  assert.match(state.warnings[0], /Codex answered with limits and usage resets in a shape Statumo can't read, so it shows no limits or usage resets from the app server\.$/)

  state.answer = { ...rateLimitsResult, rateLimitResetCredits: { available: 5 } }
  await poller.read()
  state.answer = { rateLimits: { primary: { used_percent: 10, windowDurationMins: 300 } }, rateLimitResetCredits: { available: 5 } }
  await poller.read()

  assert.equal(state.warnings.length, 3)
  assert.match(state.warnings[2], /so it keeps the last limits it read and shows no usage resets from the app server\.$/)
  poller.dispose()
})

test('Codex live: after a week of answers whose limits fail, the kept limits keep their first read time and drop at 7 days, and the logs\' limits show', async () => {
  /** The Codex home folder with a log from a minute ago, the current time, and when the good limits were read. */
  const homeDirectory = path.join(root, 'codex-week')
  const now = new Date()
  const firstReadAt = new Date(now.getTime() - 8 * 86_400_000)

  await writeLimitsLog(homeDirectory, new Date(now.getTime() - 60_000), 98)

  /** The poller under test, fed answers dated a day apart. */
  const { poller } = fakePoller()

  poller.accept(await readLiveStatus(async () => rateLimitsResult, firstReadAt), '/home/a')

  for (let day = 1; day <= 7; day += 1) {
    /** An answer a day later whose limits changed shape. */
    const answer = await readLiveStatus(async () => ({ ...rateLimitsResult, rateLimits: { primary: { used: 1 } } }), new Date(firstReadAt.getTime() + day * 86_400_000))

    poller.accept(answer, '/home/a')
  }

  /** The status kept through the week. */
  const status = poller.latest()

  assert.equal(status.limitsReadAt, firstReadAt)
  assert.deepEqual(status.limits.fiveHour.observedAt, firstReadAt)

  /** The reader under test, and what it shows a day before the cut-off and after it. */
  const readCodexUsage = createCodexReader()
  const before = await createCodexReader()({ homeDirectory: path.join(root, 'codex-week-empty'), folders: [], now: new Date(firstReadAt.getTime() + 6 * 86_400_000), live: status })
  const usage = await readCodexUsage({ homeDirectory, folders: [], now, live: status })

  assert.equal(before.limits.fiveHour.percentUsed, 100)
  assert.equal(before.limits.fiveHour.isKept, true)
  assert.equal(usage.limits.fiveHour.percentUsed, 98)
  assert.equal(usage.limits.fiveHour.isKept, undefined)
  assert.equal(usage.resets.availableCount, 2)
  poller.dispose()
})

test('Codex live: the reader shows the logs\' limits alone when there\'s no live reading', async () => {
  /** The Codex home folder, and when its log reported the limits. */
  const homeDirectory = path.join(root, 'codex-logs-alone')
  const loggedAt = new Date(Date.now() - 60_000)

  await writeLimitsLog(homeDirectory, loggedAt, 61)

  /** The reading with no live status. */
  const usage = await createCodexReader()({ homeDirectory, folders: [], now: new Date() })

  assert.equal(usage.limits.fiveHour.percentUsed, 61)
  assert.equal(usage.limits.sevenDay, null)
  assert.equal(usage.limits.fiveHour.source, 'log')
  assert.equal(limitsObservedAt(usage.limits).getTime(), loggedAt.getTime())
  assert.equal(usage.resets, null)
})

test('Codex live: leaves out a reset that has expired, lowering the count, and every part read more than 7 days ago', async () => {
  /** The current time. */
  const now = new Date()

  /** Resets with one expired, one to come, and one without an expiry. */
  const resets = {
    availableCount: 4,
    credits: [
      { id: 'expired', title: 'Full reset', expiresAt: new Date(now.getTime() - 1000) },
      { id: 'later', title: 'Full reset', expiresAt: new Date(now.getTime() + 86_400_000) },
      { id: 'forever', title: 'Full reset', expiresAt: null },
    ],
  }

  /** The resets shown now, with their read time. */
  const shown = currentResets(resets, now, now)

  assert.equal(shown.availableCount, 3)
  assert.deepEqual(shown.credits.map(credit => credit.id), ['later', 'forever'])
  assert.equal(shown.readAt, now)
  assert.equal(currentResets(resets, new Date(now.getTime() - 8 * 86_400_000), now), null)
  assert.deepEqual(currentResets({ availableCount: 2, credits: null }, now, now), { availableCount: 2, credits: null, readAt: now })

  /** A live status whose limits and resets were read 8 days ago, and the reader under test. */
  const old = new Date(now.getTime() - 8 * 86_400_000)
  const live = { limits: { fiveHour: { percentUsed: 5, resetsAt: null }, sevenDay: null, sevenDayFable: null }, limitsReadAt: old, resets, resetsReadAt: old, readAt: old }

  assert.equal(await createCodexReader()({ homeDirectory: path.join(root, 'codex-old'), folders: [], now, live }), null)

  /** The Codex tool, and kept usage whose reset expires an hour later. */
  const codex = createTools().find(tool => tool.id === 'codex')
  const kept = { session: null, limits: { fiveHour: null, sevenDay: null, sevenDayFable: null }, plan: null, access: null, resets: currentResets({ availableCount: 1, credits: [resets.credits[1]] }, now, now) }

  assert.equal(codex.age(kept, new Date(now.getTime() + 2 * 86_400_000)).resets.availableCount, 0)
  assert.equal(codex.age(kept, new Date(now.getTime() + 8 * 86_400_000)).resets, null)
})

test('Codex live: an answer for another account than the one current before its read began is dropped, two in a row settle on it, and nothing is kept from the previous account', async () => {
  /** The Codex home folder, and the account tracker. */
  const home = '/codex/live-account'
  const account = createCodexAccount()

  /** The answers in turn. */
  const answers = [
    { accountId: 'acct-a', rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } } },
    { accountId: 'acct-b', rateLimits: { primary: { usedPercent: 50, windowDurationMins: 300 } } },
    { accountId: 'acct-b', rateLimitResetCredits: { availableCount: 1, credits: null } },
  ]

  /** The poller's clock, and what it logged. */
  const clock = { now: new Date('2026-11-22T09:00:00.000Z') }
  const warnings = []

  /** The poller under test. */
  const poller = createLivePoller({
    /**
     * Give the target, whose answers come in turn, with the account tracker's checks.
     * @returns {import('../../src/providers/codex/live.js').LiveTarget} The target.
     */
    getTarget: () => ({
      home,

      /**
       * Give the next answer.
       * @returns {Promise<object>} The answer.
       */
      request: async () => answers.shift(),

      /**
       * Give the current account.
       * @returns {Promise<string | null>} Its fingerprint.
       */
      identify: async () => (await account.identity(home)).current,

      /**
       * Decide whether an answer shows.
       * @param {string | null} before - The current account when the read began.
       * @param {string | null | undefined} accountId - The answer's account ID.
       * @param {Date} readAt - When the read began.
       * @returns {Promise<import('../../src/providers/codex/account.js').AnswerVerdict>} The verdict.
       */
      admit: (before, accountId, readAt) => account.admit(home, before, accountId, readAt),
    }),

    /**
     * Never read on the timer.
     * @returns {boolean} False.
     */
    isWanted: () => false,

    /**
     * Ignore a change.
     * @returns {void}
     */
    onChange: () => {},

    /**
     * Record a warning.
     * @param {string} message - The warning.
     * @returns {void}
     */
    warn: message => warnings.push(message),

    /**
     * Give the poller's clock.
     * @returns {Date} The time.
     */
    now: () => clock.now,
  })

  await poller.read()
  assert.deepEqual([poller.latest().limits.fiveHour.percentUsed, poller.latest().account], [40, fingerprintAccount('acct-a')])

  clock.now = new Date('2026-11-22T09:05:00.000Z')

  assert.equal(await poller.read(), null, 'the sign-in changed while the read was in flight')
  assert.equal(poller.latest().limits.fiveHour.percentUsed, 40)
  assert.deepEqual(warnings, ['Codex answered for another account than the one signed in, so Statumo set the answer aside until the sign-in settles.'])

  clock.now = new Date('2026-11-22T09:10:00.000Z')
  await poller.read()

  /** The status once the sign-in settled on account B. */
  const settled = poller.latest()

  assert.equal(settled.account, fingerprintAccount('acct-b'))
  assert.equal(settled.limits, null, 'account A\'s limits aren\'t kept for account B')
  assert.equal(settled.resets.availableCount, 1)
  assert.deepEqual(await account.identity(home), { current: fingerprintAccount('acct-b'), changedAt: clock.now })
  poller.dispose()
})

test('Codex live: a status for another account, or a part read before the last sign-in change, is left out, and two accounts\' statuses don\'t mix', () => {
  /** Two accounts, and the times around a change. */
  const [first, second] = [fingerprintAccount('acct-a'), fingerprintAccount('acct-b')]
  const [before, changedAt, after] = ['09:00', '09:10', '09:20'].map(time => new Date(`2026-11-22T${time}:00.000Z`))
  const limits = { fiveHour: { percentUsed: 40, resetsAt: null }, sevenDay: null }
  const resets = { availableCount: 1, credits: null }

  /** A status read before the change, and one an older Statumo shared, with no account. */
  const old = { limits, limitsReadAt: before, resets, resetsReadAt: after, readAt: after, account: first }
  const unnamed = { ...old, account: null }

  assert.equal(forSignIn(old, { current: second, changedAt }), null, 'another account\'s status')
  assert.deepEqual(forSignIn(unnamed, { current: second, changedAt }), { ...unnamed, limits: null, limitsReadAt: null }, 'a status without an account is judged by its read times')
  assert.equal(forSignIn(unnamed, { current: second, changedAt: new Date('2026-11-22T09:30:00.000Z') }), null)
  assert.equal(forSignIn(old, { current: first, changedAt: null }), old)

  /** A newer status for the second account. */
  const newer = { limits: null, limitsReadAt: null, resets: { availableCount: 2, credits: null }, resetsReadAt: after, readAt: new Date('2026-11-22T09:25:00.000Z'), account: second }

  assert.equal(mergeLiveStatus(old, newer), newer, 'the newer answer wins whole')
  assert.equal(mergeLiveStatus(newer, old), newer)
})
