/**
 * Codex live status tests.
 * @file Check the app server client, the live limits and resets, using a reset, the poller, and the reader's preference for newer live limits.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { findCodexProgram, requestAppServer } from '../../src/providers/codex/app-server.js'
import { createCodexReader } from '../../src/providers/codex/index.js'
import { consumeReset, createLivePoller, readLiveStatus } from '../../src/providers/codex/live.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-codex-live-'))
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
      { id: 'later', resetType: 'codexRateLimits', status: 'available', expiresAt: 1_797_112_314, title: 'Full reset (Weekly + 5 hr)' },
      { id: 'used', status: 'redeemed', expiresAt: 1_790_000_000, title: 'Full reset (Weekly + 5 hr)' },
      { id: 'sooner', status: 'available', expiresAt: 1_796_158_754 },
    ],
  },
}

/**
 * Write a fake Codex program that answers the handshake, then one request with a fixed reply.
 * @param {string} name - The program's file name.
 * @param {object} reply - What the program answers the request with, such as `{ result }` or `{ error }`.
 * @returns {Promise<string>} The program's path.
 */
async function writeFakeProgram(name, reply) {
  /** The program's path. */
  const program = path.join(root, name)

  await fs.writeFile(program, `#!/usr/bin/env node
const readline = require('node:readline')
const lines = readline.createInterface({ input: process.stdin })
lines.on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') console.log(JSON.stringify({ id: message.id, result: {} }))
  else if (message.id !== undefined) console.log(JSON.stringify({ id: message.id, ...${JSON.stringify(reply)}, echo: { method: message.method, params: message.params, home: process.env.CODEX_HOME } }))
})
`)

  await fs.chmod(program, 0o755)

  return program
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

  /** A status with neither window nor resets. */
  const empty = await readLiveStatus(async () => ({}))

  assert.equal(empty.limits, null)
  assert.equal(empty.resets, null)
})

test('Codex live: uses a reset with a fresh request key, and names each outcome', async () => {
  /** The requests sent. */
  const sent = []

  /**
   * Answer a reset with an outcome.
   * @param {string} outcome - The outcome.
   * @returns {import('../../src/providers/codex/live.js').AppServerRequest} The request sender.
   */
  const answer = outcome => async (method, params) => {
    sent.push({ method, params })
    return { outcome, remainingCount: 1 }
  }

  /** The successful reset. */
  const reset = await consumeReset(answer('reset'), 'sooner')

  assert.equal(reset.outcome, 'reset')
  assert.match(reset.message, /were reset/)
  assert.equal(sent[0].method, 'account/rateLimitResetCredit/consume')
  assert.equal(sent[0].params.creditId, 'sooner')
  assert.match(sent[0].params.idempotencyKey, /^[0-9a-f-]{36}$/)

  assert.match((await consumeReset(answer('nothingToReset'), 'sooner')).message, /doesn’t need a reset/)
  assert.notEqual(sent[1].params.idempotencyKey, sent[0].params.idempotencyKey)
  assert.match((await consumeReset(answer('mystery'), 'sooner')).message, /mystery/)
})

/**
 * Build a poller over a fake app server whose home folder, answers, and failures the test controls.
 * @returns {{ poller: ReturnType<typeof createLivePoller>, state: { home: string | null, answer: object | Promise<object>, isFailing: boolean, requests: number, changes: number, warnings: string[] } }} The poller, and the state it reads.
 */
function fakePoller() {
  /** The home folder, or null while Codex is off, the next answer, whether requests fail, and counters. */
  const state = { home: '/home/a', answer: rateLimitsResult, isFailing: false, requests: 0, changes: 0, warnings: [] }

  /**
   * Count a request, then answer it or fail.
   * @returns {Promise<object>} The answer.
   */
  const request = async () => {
    state.requests += 1
    if (state.isFailing) throw new Error('offline')
    return state.answer
  }

  /** The poller under test. */
  const poller = createLivePoller({
    /**
     * Give the target while Codex is on.
     * @returns {{ request: () => Promise<object>, home: string } | null} The target, or null.
     */
    getTarget: () => (state.home ? { request, home: state.home } : null),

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
     * Keep a warning.
     * @param {string} message - The warning.
     * @returns {number} The warnings' count.
     */
    warn: message => state.warnings.push(message),
  })
  return { poller, state }
}

test('Codex live: the poller shares a read in flight, logs a new failure once, keeps the last reset details, and skips reads while Codex is off', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  await Promise.all([poller.read(), poller.read()])

  assert.equal(state.requests, 1)
  assert.equal(state.changes, 1)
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

test('Codex live: a failed read returns null and keeps the last status on display', async () => {
  /** The poller under test. */
  const { poller, state } = fakePoller()

  await poller.read()
  state.isFailing = true

  assert.equal(await poller.read(), null)
  assert.equal(await poller.read(), null)
  assert.equal(state.warnings.length, 1)
  assert.match(state.warnings[0], /offline/)
  assert.equal(poller.latest().resets.availableCount, 2)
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

test('Codex live: the reader prefers live limits read after the logs, and adds the resets', async () => {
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
  assert.equal(withNewer.limitsUpdatedAt, now)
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
