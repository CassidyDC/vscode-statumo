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

test('Codex live: finds the program the Codex extension ships, or falls back to the path', async () => {
  /** A fake extension folder with a program for one platform. */
  const extensionPath = path.join(root, 'extension')
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'

  await fs.mkdir(path.join(extensionPath, 'bin', 'macos-aarch64'), { recursive: true })
  await fs.writeFile(path.join(extensionPath, 'bin', 'macos-aarch64', name), '')

  assert.equal(findCodexProgram(extensionPath), path.join(extensionPath, 'bin', 'macos-aarch64', name))
  assert.equal(findCodexProgram(path.join(root, 'nowhere')), 'codex')
  assert.equal(findCodexProgram(undefined), 'codex')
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

test('Codex live: the poller shares a read in flight, logs a new failure once, keeps the last reset details, and skips reads while Codex is off', async () => {
  /** How many requests and changes there were, the warnings, whether Codex is on and requests fail, and the answer. */
  let requests = 0
  let changes = 0
  const warnings = []
  let isOn = true
  let isFailing = false
  let answer = rateLimitsResult

  /**
   * Count a request, then answer it or fail.
   * @returns {Promise<object>} The answer.
   */
  const request = async () => {
    requests += 1
    if (isFailing) throw new Error('offline')
    return answer
  }

  /** The poller under test. */
  const poller = createLivePoller({
    /**
     * Give the request sender while Codex is on.
     * @returns {(() => Promise<object>) | null} The sender, or null.
     */
    getRequest: () => (isOn ? request : null),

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
      changes += 1
    },

    /**
     * Keep a warning.
     * @param {string} message - The warning.
     * @returns {number} The warnings' count.
     */
    warn: message => warnings.push(message),
  })

  await Promise.all([poller.read(), poller.read()])

  assert.equal(requests, 1)
  assert.equal(changes, 1)
  assert.equal(poller.latest().resets.availableCount, 2)

  isFailing = true
  await poller.read()
  await poller.read()

  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /offline/)
  assert.equal(poller.latest().resets.availableCount, 2)

  isFailing = false
  answer = { rateLimitResetCredits: { availableCount: 2, credits: null } }
  await poller.read()

  assert.deepEqual(poller.latest().resets.credits.map(credit => credit.id), ['sooner', 'later'])

  answer = { rateLimitResetCredits: { availableCount: 0, credits: null } }
  await poller.read()

  assert.equal(poller.latest().resets.credits, null)

  isOn = false
  await poller.read()

  assert.equal(poller.latest(), null)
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
