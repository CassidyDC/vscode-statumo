/**
 * Codex reader tests.
 * @file Check the Codex reader and the Codex account tracker against session logs, a session index, and an auth file in a temporary folder.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { codexSignInFormats, createCodexSignInFile } from '../../src/host/codex-sign-in.js'
import { createCodexAccount, fingerprintAccount } from '../../src/providers/codex/account.js'
import { createCodexReader } from '../../src/providers/codex/index.js'
import { emptyScan, foldTokenCounts } from '../../src/providers/codex/scan.js'
import { foldTitles } from '../../src/providers/codex/titles.js'
import { resolveActivity } from '../../src/usage/activity.js'
import { isContextStale, shownLimit } from '../../src/usage/levels.js'
import { limitsObservedAt } from '../../src/usage/model.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-codex-'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * Build a Codex token count line.
 * @param {object} options - The line's values.
 * @param {string} options.timestamp - When the event was logged.
 * @param {number} [options.tokens] - Tokens in the context window; omitted for an event with no info.
 * @param {object | null} [options.primary] - The first rate-limit window.
 * @param {object | null} [options.secondary] - The second rate-limit window.
 * @param {string} [options.limitId] - The limit bucket the event names, such as `codex` or `premium`; none by default.
 * @param {any} [options.rateLimits] - The event's whole `rate_limits`, in place of one built from the other options.
 * @returns {string} The JSON line.
 */
function tokenCount({ timestamp, tokens, primary = null, secondary = null, limitId, rateLimits }) {
  /** The event's token info, or null for an event with none. */
  const info = tokens === undefined
    ? null
    : { last_token_usage: { total_tokens: tokens }, model_context_window: 400_000 }

  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'token_count', info, rate_limits: rateLimits === undefined ? { ...(limitId && { limit_id: limitId }), primary, secondary, plan_type: 'plus' } : rateLimits },
  })
}

/**
 * Build a line for a turn Codex ended at a usage limit.
 * @param {string} timestamp - When the error was logged.
 * @returns {string} The JSON line.
 */
function usageLimitError(timestamp) {
  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'task_complete', error: { message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' } },
  })
}

/**
 * Whether file permissions can make a file unreadable here: not on Windows, and not as root, who can read any file.
 * @type {boolean}
 */
const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0

/**
 * Find today's session log folder under a Codex home folder.
 * @param {string} homeDirectory - The Codex home folder.
 * @param {Date} now - The current time.
 * @returns {string} The day folder.
 */
function dayFolder(homeDirectory, now) {
  return path.join(
    homeDirectory,
    'sessions',
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  )
}

test('Codex: uses live activity for the followed rollout without changing chat recency', async () => {
  /** A selected profile and its old open turn. */
  const homeDirectory = path.join(root, 'codex-waiting')
  const now = new Date('2026-12-05T20:00:00Z')
  const updatedAt = new Date('2026-12-05T14:00:00Z')
  const day = dayFolder(homeDirectory, updatedAt)

  /** The newest workspace rollout and its observed thread ID. */
  const id = '01a200a0-4500-7642-bd37-dc1c8bda390f'
  const log = path.join(day, `rollout-2026-12-05T14-00-00-${id}.jsonl`)

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(log, [
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
    tokenCount({ timestamp: updatedAt.toISOString(), tokens: 40_000 }),
  ].join('\n') + '\n')

  await fs.utimes(log, updatedAt, updatedAt)

  /** The live reading and the provider it is supplied to. */
  let liveReading = { activity: 'working', waiting: 'input', statusAt: now }

  /** The workspace reader under test. */
  const readCodexUsage = createCodexReader()

  /**
   * Read the workspace session, serving live status only for its exact home and thread.
   * @returns {Promise<import('../../src/usage/model.js').SessionReading>} The selected session.
   */
  const readSession = async () => (await readCodexUsage({
    homeDirectory,
    folders: ['/work/project'],
    now,

    /**
     * Assert the provider requests the selected profile and rollout ID.
     * @param {string} home - The current Codex profile.
     * @param {string} threadId - The followed thread.
     * @returns {object|null} This test's latest reading.
     */
    getWaiting: (home, threadId) => {
      assert.equal(home, homeDirectory)
      assert.equal(threadId, id)
      return liveReading
    },
  })).session

  /** The open wait at its latest confirmation. */
  const waiting = await readSession()

  assert.deepEqual(waiting.updatedAt, updatedAt)
  assert.deepEqual(resolveActivity(waiting, now), { state: 'waiting', reason: 'input' })
  assert.equal(isContextStale(waiting, now, 4), false)

  liveReading = { activity: 'working', waiting: null, statusAt: now }

  /** The same turn resumes while its old rollout stays untouched. */
  const working = await readSession()

  assert.deepEqual(working.updatedAt, updatedAt)
  assert.deepEqual(resolveActivity(working, now), { state: 'working', reason: null })
  assert.equal(isContextStale(working, now, 4), false)

  liveReading = { activity: 'idle', waiting: null, statusAt: now }
  assert.deepEqual(resolveActivity(await readSession(), now), { state: 'idle', reason: null })

  liveReading = null

  /** An unavailable file falls back to the old rollout and its own expiry. */
  const fallback = await readSession()

  assert.equal(fallback.activity, 'working')
  assert.deepEqual(resolveActivity(fallback, now), { state: 'idle', reason: null })
  assert.equal(isContextStale(fallback, now, 4), true)
})

test('Codex: reads workspace context, the latest limits, and appended lines', async () => {
  /** The Codex home folder, the current time, and today's log folder. */
  const homeDirectory = path.join(root, 'codex')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)

  /** The session's id, its log, and when its windows reset in epoch seconds. */
  const id = '01a200a0-4500-7642-bd37-dc1c8bda390f'
  const logPath = path.join(day, `rollout-2026-11-22T07-20-33-${id}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600

  /** The log's first line, far longer than the head the reader takes. */
  const meta = JSON.stringify({
    timestamp: '2026-11-22T07:20:33.000Z',
    type: 'session_meta',
    payload: { id, cwd: '/work/project', base_instructions: 'x'.repeat(100_000) },
  })

  /** The log's lines. */
  const lines = [
    meta,
    tokenCount({
      timestamp: '2026-11-22T07:21:00.000Z',
      tokens: 100_000,
      primary: { used_percent: 84, window_minutes: 300, resets_at: resetsAt },
      secondary: { used_percent: 18, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
    }),
    tokenCount({ timestamp: '2026-11-22T07:22:00.000Z', tokens: 120_000 }),
  ]

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${lines.join('\n')}\n`)
  await fs.writeFile(
    path.join(homeDirectory, 'session_index.jsonl'),
    `${JSON.stringify({ id, thread_name: 'Review CLI rebuild plan' })}\n`,
  )

  /** The first reading. */
  const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(usage.session.title, 'Review CLI rebuild plan')
  assert.equal(usage.session.cwd, '/work/project')
  assert.deepEqual(usage.session.context, { tokens: 120_000, window: 400_000, percent: 30, source: 'log', observedAt: usage.session.updatedAt })
  assert.equal(usage.limits.fiveHour.percentUsed, 84)
  assert.equal(usage.limits.sevenDay.percentUsed, 18)
  assert.equal(usage.limits.fiveHour.resetsAt.getTime(), resetsAt * 1000)
  assert.equal(usage.plan, 'Plus')
  assert.equal(usage.access, 'subscription')

  await fs.writeFile(path.join(homeDirectory, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', tokens: null }))

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).access, 'api')

  /** A later token count with only a 5-hour window. */
  const later = tokenCount({
    timestamp: '2026-11-22T07:23:00.000Z',
    tokens: 200_000,
    primary: { used_percent: 90, window_minutes: 300, resets_at: resetsAt },
  })

  await fs.appendFile(logPath, `${later}\n${tokenCount({ timestamp: '2026-11-22T07:24:00.000Z' })}`)

  /** The reading after the append. */
  const updated = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(updated.session.context.percent, 50)
  assert.equal(updated.limits.fiveHour.percentUsed, 90)
  assert.equal(updated.limits.sevenDay, null)

  /** A reading from a workspace with no Codex session. */
  const elsewhere = await readCodexUsage({ homeDirectory, folders: ['/work/other'], now })

  assert.equal(elsewhere.session, null)
  assert.equal(elsewhere.limits.fiveHour.percentUsed, 90)
})

test('Codex: skips a window that does not give its length, and appends new session titles', async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-windows')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '02b300b0-4500-7642-bd37-dc1c8bda390f'

  /** The session's log, and the session index. */
  const logPath = path.join(day, `rollout-2026-11-22T08-00-00-${id}.jsonl`)
  const indexPath = path.join(homeDirectory, 'session_index.jsonl')

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({
      timestamp: '2026-11-22T08:01:00.000Z',
      tokens: 40_000,
      primary: { used_percent: 30, resets_in_seconds: 600 },
      secondary: { used_percent: 12, window_minutes: 10_080, resets_at: 1_800_000_000 },
    }),
  ].join('\n')}\n`)

  await fs.writeFile(indexPath, `${JSON.stringify({ id, thread_name: 'First title' })}\n`)

  /** The first reading. */
  const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(usage.limits.fiveHour, null)
  assert.deepEqual(usage.limits.sevenDay, { percentUsed: 12, resetsAt: new Date(1_800_000_000_000), source: 'log', observedAt: new Date('2026-11-22T08:01:00.000Z') })
  assert.equal(usage.session.title, 'First title')

  await fs.appendFile(indexPath, `${JSON.stringify({ id, thread_name: '  Renamed  ' })}\n`)

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session.title, 'Renamed')
})

test('Codex: counts a usage-limit error after the latest limits as the fullest window running out', async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-limit-hit')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '03c400c0-4500-7642-bd37-dc1c8bda390f'

  /** The session's log, and when its windows reset in epoch seconds. */
  const logPath = path.join(day, `rollout-2026-11-22T09-00-00-${id}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600

  /** A turn that Codex ended at a usage limit. */
  const limitError = JSON.stringify({
    timestamp: '2026-11-22T09:02:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'task_complete',
      error: { message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' },
    },
  })

  /** A tool's output that only mentions the error code. */
  const mention = JSON.stringify({
    timestamp: '2026-11-22T09:01:30.000Z',
    type: 'response_item',
    payload: { type: 'function_call_output', output: '"codex_error_info":"usage_limit_exceeded"' },
  })

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({
      timestamp: '2026-11-22T09:01:00.000Z',
      tokens: 40_000,
      primary: { used_percent: 98, window_minutes: 300, resets_at: resetsAt },
      secondary: { used_percent: 71, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
    }),
    mention,
  ].join('\n')}\n`)

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).limits.fiveHour.percentUsed, 98)

  await fs.appendFile(logPath, `${limitError}\n`)

  /** The reading after the error. */
  const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(usage.limits.fiveHour.percentUsed, 100)
  assert.equal(usage.limits.fiveHour.resetsAt.getTime(), resetsAt * 1000)
  assert.equal(usage.limits.sevenDay.percentUsed, 71)
  assert.deepEqual([usage.limits.fiveHour.isInferred, usage.limits.sevenDay.isInferred], [true, undefined])
  assert.equal(limitsObservedAt(usage.limits).toISOString(), '2026-11-22T09:02:00.000Z')

  await fs.appendFile(logPath, `${tokenCount({
    timestamp: '2026-11-22T14:00:00.000Z',
    tokens: 10_000,
    primary: { used_percent: 4, window_minutes: 300, resets_at: resetsAt + 18_000 },
    secondary: { used_percent: 72, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
  })}\n`)

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).limits.fiveHour.percentUsed, 4)
})

test('Codex: marks the session working from a turn start until the turn completes', async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's log. */
  const homeDirectory = path.join(root, 'codex-activity')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const logPath = path.join(day, 'rollout-2026-11-22T09-00-00-03c400c0-4500-7642-bd37-dc1c8bda390f.jsonl')

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  /**
   * Build a turn event line.
   * @param {string} type - The event's type.
   * @returns {string} The line.
   */
  const turnEvent = type => JSON.stringify({ type: 'event_msg', payload: { type } })

  /**
   * Read the workspace session's activity.
   * @returns {Promise<'working' | 'idle' | null>} The activity.
   */
  const readActivity = async () => (await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session.activity

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${JSON.stringify({ type: 'session_meta', payload: { cwd: '/work/project' } })}\n${tokenCount({ timestamp: '2026-11-22T09:00:00.000Z', tokens: 1000 })}\n`)

  assert.equal(await readActivity(), null)

  await fs.appendFile(logPath, `${turnEvent('task_started')}\n${tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 2000 })}\n`)

  assert.equal(await readActivity(), 'working')
  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session.workingStaleMs, 10 * 60_000)

  await fs.appendFile(logPath, `${turnEvent('task_complete')}\n`)

  assert.equal(await readActivity(), 'idle')
})

test('Codex: shows the limits logged last, whichever log was modified last', async () => {
  /** The Codex home folder, the current time, today's log folder, and three hours ago. */
  const homeDirectory = path.join(root, 'codex-limits-order')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const start = now.getTime() - 3 * 3_600_000

  /** An earlier log at 20%, and a later one at 80%. */
  const earlier = path.join(day, 'rollout-2026-11-22T08-00-00-05e600e0-4500-7642-bd37-dc1c8bda390f.jsonl')
  const later = path.join(day, 'rollout-2026-11-22T10-00-00-06f700f0-4500-7642-bd37-dc1c8bda390f.jsonl')

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(earlier, `${tokenCount({ timestamp: new Date(start).toISOString(), primary: { used_percent: 20, window_minutes: 300 } })}\n`)
  await fs.writeFile(later, `${tokenCount({ timestamp: new Date(start + 2 * 3_600_000).toISOString(), primary: { used_percent: 80, window_minutes: 300 } })}\n`)
  await fs.utimes(later, new Date(start + 2 * 3_600_000), new Date(start + 2 * 3_600_000))
  await fs.utimes(earlier, new Date(start + 3 * 3_600_000), new Date(start + 3 * 3_600_000))

  assert.equal((await createCodexReader()({ homeDirectory, folders: [], now })).limits.fiveHour.percentUsed, 80)
})

test('Codex: leaves out limits from logs that last changed more than a week ago', async () => {
  /** The Codex home folder, the current time, today's log folder, and eight days ago. */
  const homeDirectory = path.join(root, 'codex-limits-age')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const old = new Date(now.getTime() - 8 * 86_400_000)

  /** A log with limits that last changed eight days ago. */
  const logPath = path.join(day, 'rollout-2026-11-21T08-00-00-07a800a0-4500-7642-bd37-dc1c8bda390f.jsonl')

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${tokenCount({ timestamp: old.toISOString(), primary: { used_percent: 40, window_minutes: 300 } })}\n`)
  await fs.utimes(logPath, old, old)

  /** The reading. */
  const usage = await createCodexReader()({ homeDirectory, folders: [], now })

  assert.equal(usage.limits.fiveHour, null)
  assert.equal(limitsObservedAt(usage.limits), null)
})

test('Codex: finds the workspace of a log first read before its header was written', async () => {
  /** The Codex home folder, the current time, today's log folder, and the log. */
  const homeDirectory = path.join(root, 'codex-late-head')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const logPath = path.join(day, 'rollout-2026-11-22T11-00-00-08b900b0-4500-7642-bd37-dc1c8bda390f.jsonl')

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, '')

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session, null)

  await fs.writeFile(logPath, `${JSON.stringify({ type: 'session_meta', payload: { cwd: '/work/project' } })}\n${tokenCount({ timestamp: now.toISOString(), tokens: 1000 })}\n`)

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session.cwd, '/work/project')
})

/**
 * Create a stat function that counts its calls.
 * @returns {{ stat: (filePath: string) => Promise<import('node:fs').Stats | undefined>, calls: number[] }} The function, and its call count.
 */
function countingStat() {
  /** How many files were stat-ed. */
  const calls = [0]

  return {
    calls,

    /**
     * Count the call, then stat the file.
     * @param {string} filePath - The file.
     * @returns {Promise<import('node:fs').Stats | undefined>} Its stats, or undefined when it's gone.
     */
    stat: async filePath => {
      calls[0] += 1
      return fs.stat(filePath).catch(() => undefined)
    },
  }
}

/**
 * Write a session log for a working folder, last modified at a given time.
 * @param {string} filePath - The log.
 * @param {string} cwd - The session's working folder.
 * @param {number} tokens - The context tokens its one token count reports.
 * @param {Date} modifiedAt - When the log was last modified.
 * @returns {Promise<void>} Resolves once the log is written.
 */
async function writeLog(filePath, cwd, tokens, modifiedAt) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, `${JSON.stringify({ type: 'session_meta', payload: { cwd } })}\n${tokenCount({ timestamp: modifiedAt.toISOString(), tokens })}\n`)
  await fs.utimes(filePath, modifiedAt, modifiedAt)
}

/**
 * Name a session log by its number.
 * @param {number} index - The log's number.
 * @returns {string} The log's file name.
 */
function logName(index) {
  return `rollout-2026-11-22T00-00-00-${String(index).padStart(8, '0')}-4500-7642-bd37-dc1c8bda390f.jsonl`
}

test('Codex: a refresh between full passes stats only the logs likely to have changed', async () => {
  /** The Codex home folder, the current time, today's log folder, and three hours ago. */
  const homeDirectory = path.join(root, 'codex-many')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const earlier = new Date(now.getTime() - 3 * 3_600_000)

  for (let index = 0; index < 250; index += 1) await writeLog(path.join(day, logName(index)), '/work/elsewhere', 1000, earlier)

  /** The counting stat, and the reader under test. */
  const { stat, calls } = countingStat()
  const readCodexUsage = createCodexReader({ stat })

  await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(calls[0], 250)

  calls[0] = 0
  await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(calls[0], 0)

  await readCodexUsage({ homeDirectory, folders: ['/work/project'], now, full: true })

  assert.equal(calls[0], 250)
})

test('Codex: finds a resumed session whose log is filed under a day more than 30 days ago', async () => {
  /** The Codex home folder, the current time, and the folder of a day 40 days ago. */
  const homeDirectory = path.join(root, 'codex-resumed')
  const now = new Date()
  const oldDay = dayFolder(homeDirectory, new Date(now.getTime() - 40 * 86_400_000))

  await writeLog(path.join(oldDay, logName(1)), '/work/project', 40_000, now)

  assert.equal((await createCodexReader()({ homeDirectory, folders: ['/work/project'], now })).session.context.tokens, 40_000)
})

test('Codex: picks up a workspace log between full passes, and other logs at the next full pass', async () => {
  /** The Codex home folder, the current time, today's log folder, and two and three hours ago. */
  const homeDirectory = path.join(root, 'codex-tracked')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000)
  const threeHoursAgo = new Date(now.getTime() - 3 * 3_600_000)

  /** The newer workspace log, an older one, and a log from another folder. */
  const newer = path.join(day, logName(1))
  const older = path.join(day, logName(2))
  const other = path.join(day, logName(3))

  await writeLog(newer, '/work/project', 10_000, twoHoursAgo)
  await writeLog(older, '/work/project', 20_000, threeHoursAgo)
  await writeLog(other, '/work/elsewhere', 30_000, threeHoursAgo)

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })).session.context.tokens, 10_000)

  await fs.appendFile(older, `${tokenCount({ timestamp: now.toISOString(), tokens: 25_000 })}\n`)
  await fs.appendFile(other, `${tokenCount({ timestamp: now.toISOString(), primary: { used_percent: 55, window_minutes: 300 } })}\n`)

  /** The reading between full passes. */
  const between = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.equal(between.session.context.tokens, 25_000)
  assert.equal(between.limits.fiveHour, null)
  assert.equal((await readCodexUsage({ homeDirectory, folders: ['/work/project'], now, full: true })).limits.fiveHour.percentUsed, 55)
})

test('Codex: folding log lines or session index rows one at a time gives the same state as folding them together', () => {
  /** When the windows reset, in epoch seconds, and the two windows of a `codex` event. */
  const resetsAt = 1_800_000_000
  const primary = { used_percent: 40, window_minutes: 300, resets_at: resetsAt }
  const secondary = { used_percent: 20, window_minutes: 10_080, resets_at: resetsAt + 86_400 }

  /** Log lines that cover each kind of event the fold reads, including other buckets and changed shapes. */
  const lines = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'a', cwd: '/work/project' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
    tokenCount({ timestamp: '2026-11-22T09:00:00.000Z', tokens: 10_000, primary, secondary, limitId: 'codex' }),
    tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 12_000, limitId: 'premium' }),
    usageLimitError('2026-11-22T09:01:01.000Z'),
    tokenCount({ timestamp: '2026-11-22T09:02:00.000Z', tokens: 14_000, primary: { window_minutes: 300 }, secondary, limitId: 'codex' }),
    tokenCount({ timestamp: '2026-11-22T09:03:00.000Z', rateLimits: { limit_id: 'codex', plan_type: 'plus' } }),
    tokenCount({ timestamp: '2026-11-22T09:04:00.000Z', tokens: 15_000, primary: { ...primary, used_percent: 60 }, secondary }),
    usageLimitError('2026-11-22T09:04:01.000Z'),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
    tokenCount({ timestamp: '2026-11-22T09:05:00.000Z', tokens: 16_000, primary: { ...primary, used_percent: 5 }, secondary, limitId: 'codex' }),
    tokenCount({ timestamp: '2026-11-22T09:06:00.000Z', primary: { used_percent: 90, window_minutes: 300 }, limitId: 'premium' }),
    usageLimitError('2026-11-22T09:06:01.000Z'),
  ]

  for (let count = 1; count <= lines.length; count += 1) {
    /** The first lines, folded together and one at a time. */
    const prefix = lines.slice(0, count)

    assert.deepEqual(prefix.reduce((scan, line) => foldTokenCounts([line], scan), emptyScan), foldTokenCounts(prefix, emptyScan))
  }

  /** Session index rows, including ones without a title. */
  const rows = [
    JSON.stringify({ id: 'a', thread_name: 'First' }),
    JSON.stringify({ id: 'b', thread_name: ' ' }),
    JSON.stringify({ id: 'a', thread_name: 'Renamed' }),
    JSON.stringify({ id: 'c' }),
  ]
  assert.deepEqual(rows.reduce((titles, line) => foldTitles([line], titles), new Map()), foldTitles(rows, new Map()))
})

test('Codex: reads only the codex bucket\'s limits, and infers a stop only after an event for that bucket', async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-buckets')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '05e600e0-4500-7642-bd37-dc1c8bda390f'

  /** The session's log, and when its windows reset in epoch seconds. */
  const logPath = path.join(day, `rollout-2026-11-22T09-00-00-${id}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  /**
   * Read the 5-hour and weekly percentages.
   * @returns {Promise<Array<number | undefined>>} The two percentages.
   */
  const readPercents = async () => {
    /** The usage. */
    const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })
    return [usage.limits.fiveHour?.percentUsed, usage.limits.sevenDay?.percentUsed]
  }

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({
      timestamp: '2026-11-22T09:01:00.000Z',
      tokens: 40_000,
      primary: { used_percent: 40, window_minutes: 300, resets_at: resetsAt },
      secondary: { used_percent: 20, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
      limitId: 'codex',
    }),
    tokenCount({
      timestamp: '2026-11-22T09:02:00.000Z',
      tokens: 50_000,
      primary: { used_percent: 95, window_minutes: 300, resets_at: resetsAt },
      secondary: { used_percent: 80, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
      limitId: 'premium',
    }),
  ].join('\n')}\n`)

  /** The first reading, whose context still comes from the other bucket's event. */
  const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  assert.deepEqual([usage.limits.fiveHour.percentUsed, usage.limits.sevenDay.percentUsed], [40, 20])
  assert.equal(usage.session.context.tokens, 50_000)

  // The error arrives in a later batch than the other bucket's event before it.
  await fs.appendFile(logPath, `${usageLimitError('2026-11-22T09:02:01.000Z')}\n`)

  assert.deepEqual(await readPercents(), [40, 20])

  // An error in the same batch as the other bucket's event.
  await fs.appendFile(logPath, `${[
    tokenCount({ timestamp: '2026-11-22T09:03:00.000Z', primary: null, secondary: null, limitId: 'premium' }),
    usageLimitError('2026-11-22T09:03:01.000Z'),
  ].join('\n')}\n`)

  assert.deepEqual(await readPercents(), [40, 20])

  // After an event for the codex bucket, in a batch before the error, the error marks the fullest window full.
  await fs.appendFile(logPath, `${tokenCount({
    timestamp: '2026-11-22T09:04:00.000Z',
    primary: { used_percent: 97, window_minutes: 300, resets_at: resetsAt },
    secondary: { used_percent: 30, window_minutes: 10_080, resets_at: resetsAt + 86_400 },
    limitId: 'codex',
  })}\n`)

  assert.deepEqual(await readPercents(), [97, 30])

  await fs.appendFile(logPath, `${usageLimitError('2026-11-22T09:04:01.000Z')}\n`)

  assert.deepEqual(await readPercents(), [100, 30])
  assert.deepEqual(readCodexUsage.failures(), { logs: null, titles: null, auth: null })
})

test('Codex: skips limits whose shape changed, keeping the earlier ones as kept, while null windows read as empty', async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-changed-shape')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '06f700f0-4500-7642-bd37-dc1c8bda390f'

  /** The session's log, when its windows reset in epoch seconds, and its two windows. */
  const logPath = path.join(day, `rollout-2026-11-22T09-00-00-${id}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600
  const primary = { used_percent: 40, window_minutes: 300, resets_at: resetsAt }
  const secondary = { used_percent: 20, window_minutes: 10_080, resets_at: resetsAt + 86_400 }

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  /**
   * Read the usage.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 40_000, primary, secondary }),
    tokenCount({ timestamp: '2026-11-22T09:02:00.000Z', tokens: 41_000, primary: null, secondary: null }),
  ].join('\n')}\n`)

  /** The first reading, whose latest event has both windows null, an empty reading. */
  const usage = await read()

  assert.deepEqual(usage.limits.fiveHour, { percentUsed: 40, resetsAt: new Date(resetsAt * 1000), source: 'log', observedAt: new Date('2026-11-22T09:01:00.000Z') })
  assert.equal(readCodexUsage.failures().logs, null)

  // A window without `used_percent` skips the event's limits whole, so the weekly window stays too.
  await fs.appendFile(logPath, `${tokenCount({ timestamp: '2026-11-22T09:03:00.000Z', primary: { window_minutes: 300, resets_at: resetsAt }, secondary: { ...secondary, used_percent: 90 } })}\n`)

  /** The reading after the changed event. */
  const changed = await read()

  assert.deepEqual([changed.limits.fiveHour.percentUsed, changed.limits.sevenDay.percentUsed], [40, 20])
  assert.equal(changed.limits.fiveHour.isKept, true)
  assert.equal(changed.limits.fiveHour.observedAt.toISOString(), '2026-11-22T09:01:00.000Z')
  assert.equal(readCodexUsage.failures().logs, 'invalidResponse')

  // A kept limit past its reset shows as not reported, not as 0%.
  assert.equal(shownLimit(changed.limits.fiveHour, 'fiveHour', new Date((resetsAt + 1) * 1000)), null)

  // Rate limits with neither window key changed shape too.
  await fs.appendFile(logPath, `${tokenCount({ timestamp: '2026-11-22T09:04:00.000Z', rateLimits: { limit_id: 'codex', plan_type: 'plus', windows: [] } })}\n`)

  assert.equal((await read()).limits.fiveHour.percentUsed, 40)
  assert.equal(readCodexUsage.failures().logs, 'invalidResponse')

  await fs.appendFile(logPath, `${tokenCount({ timestamp: '2026-11-22T09:05:00.000Z', primary: { ...primary, used_percent: 50 }, secondary })}\n`)

  /** The reading after a readable event. */
  const recovered = await read()

  assert.deepEqual(recovered.limits.fiveHour, { percentUsed: 50, resetsAt: new Date(resetsAt * 1000), source: 'log', observedAt: new Date('2026-11-22T09:05:00.000Z') })
  assert.equal(readCodexUsage.failures().logs, null)
})

test('Codex: a session log that can\'t be read keeps its reading and the item stays on the same chat, and a removed log clears it', { skip: !canDenyRead }, async () => {
  /** The Codex home folder, the current time, and today's log folder. */
  const homeDirectory = path.join(root, 'codex-unreadable-log')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)

  /** The workspace's newer and older chats, their logs, and when their windows reset in epoch seconds. */
  const newerId = '07a800a0-4500-7642-bd37-dc1c8bda390f'
  const olderId = '07a800a0-4500-7642-bd37-dc1c8bda3900'
  const newerPath = path.join(day, `rollout-2026-11-22T10-00-00-${newerId}.jsonl`)
  const olderPath = path.join(day, `rollout-2026-11-22T09-00-00-${olderId}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  /**
   * Read the usage.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(olderPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id: olderId, cwd: '/work/project' } }),
    tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 10_000 }),
  ].join('\n')}\n`)

  await fs.utimes(olderPath, new Date(now.getTime() - 60_000), new Date(now.getTime() - 60_000))
  await fs.writeFile(newerPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id: newerId, cwd: '/work/project' } }),
    tokenCount({ timestamp: '2026-11-22T10:01:00.000Z', tokens: 40_000, primary: { used_percent: 40, window_minutes: 300, resets_at: resetsAt } }),
  ].join('\n')}\n`)

  await fs.writeFile(path.join(homeDirectory, 'session_index.jsonl'), `${[
    JSON.stringify({ id: olderId, thread_name: 'Older chat' }),
    JSON.stringify({ id: newerId, thread_name: 'Newer chat' }),
  ].join('\n')}\n`)

  assert.equal((await read()).session.title, 'Newer chat')

  await fs.appendFile(newerPath, `${tokenCount({ timestamp: '2026-11-22T10:02:00.000Z', tokens: 80_000 })}\n`)
  await fs.chmod(newerPath, 0o000)

  /** The reading while the newer chat's log can't be read. */
  const kept = await read()

  await fs.chmod(newerPath, 0o600)

  assert.equal(kept.session.title, 'Newer chat')
  assert.equal(kept.session.context.tokens, 40_000)
  assert.equal(kept.limits.fiveHour.percentUsed, 40)
  assert.equal(kept.limits.fiveHour.isKept, true)
  assert.equal(readCodexUsage.failures().logs, 'unreadable')
  assert.equal((await read()).session.context.tokens, 80_000)
  assert.equal(readCodexUsage.failures().logs, null)

  await fs.rm(newerPath)

  assert.equal((await read()).session.title, 'Older chat')
})

test('Codex: a day folder that can\'t be listed keeps the logs already known in it', { skip: !canDenyRead }, async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-unlisted')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '08b900b0-4500-7642-bd37-dc1c8bda390f'

  /** The session's log, and when its window resets in epoch seconds. */
  const logPath = path.join(day, `rollout-2026-11-22T09-00-00-${id}.jsonl`)
  const resetsAt = Math.floor(now.getTime() / 1000) + 3600

  /** The reader under test. */
  const readCodexUsage = createCodexReader()

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(logPath, `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 40_000, primary: { used_percent: 40, window_minutes: 300, resets_at: resetsAt } }),
  ].join('\n')}\n`)

  await readCodexUsage({ homeDirectory, folders: ['/work/project'], now })
  await fs.chmod(day, 0o000)

  try {
    /** A full pass while the day folder can't be listed. */
    const usage = await readCodexUsage({ homeDirectory, folders: ['/work/project'], now, full: true })

    assert.equal(usage.session.context.tokens, 40_000)
    assert.equal(usage.limits.fiveHour.percentUsed, 40)
    assert.equal(readCodexUsage.failures().logs, 'unreadable')
  } finally {
    await fs.chmod(day, 0o700)
  }

  await readCodexUsage({ homeDirectory, folders: ['/work/project'], now, full: true })

  assert.equal(readCodexUsage.failures().logs, null)
})

test('Codex: an auth file or session index that can\'t be read keeps its last value, and a removed one clears it', { skip: !canDenyRead }, async () => {
  /** The Codex home folder, the current time, today's log folder, and the session's id. */
  const homeDirectory = path.join(root, 'codex-unreadable-inputs')
  const now = new Date()
  const day = dayFolder(homeDirectory, now)
  const id = '09ca00c0-4500-7642-bd37-dc1c8bda390f'

  /** The auth file, the session index, and the reader under test. */
  const authPath = path.join(homeDirectory, 'auth.json')
  const indexPath = path.join(homeDirectory, 'session_index.jsonl')
  const readCodexUsage = createCodexReader()

  /**
   * Read the usage.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readCodexUsage({ homeDirectory, folders: ['/work/project'], now })

  await fs.mkdir(day, { recursive: true })
  await fs.writeFile(path.join(day, `rollout-2026-11-22T09-00-00-${id}.jsonl`), `${[
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work/project' } }),
    tokenCount({ timestamp: '2026-11-22T09:01:00.000Z', tokens: 40_000 }),
  ].join('\n')}\n`)

  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'apikey' }))
  await fs.writeFile(indexPath, `${JSON.stringify({ id, thread_name: 'First title' })}\n`)

  /** The first reading. */
  const usage = await read()

  assert.equal(usage.access, 'api')
  assert.equal(usage.session.title, 'First title')

  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt' }))
  await fs.appendFile(indexPath, `${JSON.stringify({ id, thread_name: 'Renamed' })}\n`)
  await fs.chmod(authPath, 0o000)
  await fs.chmod(indexPath, 0o000)

  /** The reading while neither can be read. */
  const kept = await read()

  await fs.chmod(authPath, 0o600)
  await fs.chmod(indexPath, 0o600)

  assert.equal(kept.access, 'api')
  assert.equal(kept.session.title, 'First title')
  assert.deepEqual(readCodexUsage.failures(), { logs: null, titles: 'unreadable', auth: 'unreadable' })

  /** The reading once both can be read again, though their modified times didn't change. */
  const recovered = await read()

  assert.equal(recovered.access, 'subscription')
  assert.equal(recovered.session.title, 'Renamed')

  await fs.rm(authPath)
  await fs.rm(indexPath)

  /** The reading after both are removed. */
  const removed = await read()

  assert.equal(removed.access, null)
  assert.equal(removed.session.title, null)
})

test('Codex: the account tracker reads the sign-in mode and account ID, fingerprints the ID, and keeps the last good reading with its reason', async () => {
  /** A Codex home folder, its sign-in file, and the tracker under test. */
  const homeDirectory = path.join(root, 'codex-account')
  const authPath = path.join(homeDirectory, 'auth.json')
  const account = createCodexAccount()

  assert.deepEqual(await account.read(homeDirectory), { access: null, accountId: null, fingerprint: null, hasFile: false })

  await fs.mkdir(homeDirectory, { recursive: true })
  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'acct-1', id_token: 'secret', access_token: 'secret' } }))

  /** The first reading. */
  const first = await account.read(homeDirectory)

  assert.deepEqual(first, { access: 'subscription', accountId: 'acct-1', fingerprint: createHash('sha256').update('acct-1').digest('hex'), hasFile: true })
  assert.equal(fingerprintAccount('acct-1'), first.fingerprint)
  assert.equal(account.reason(), null)

  await fs.writeFile(authPath, '{"auth_mode": "apikey", ')

  assert.deepEqual(await account.read(homeDirectory), first)
  assert.equal(account.reason(), 'invalidResponse')

  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test', tokens: null }))

  assert.deepEqual(await account.read(homeDirectory), { access: 'api', accountId: null, fingerprint: null, hasFile: true })
  assert.equal(account.reason(), null)
})

/**
 * Write Codex's sign-in file for an account, with its modified time set when given.
 * @param {string} homeDirectory - The Codex home folder.
 * @param {string | null} accountId - The account ID, or null for a ChatGPT sign-in file that names none.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
async function writeAuth(homeDirectory, accountId, modifiedAt) {
  /** The sign-in file. */
  const authPath = path.join(homeDirectory, 'auth.json')

  await fs.mkdir(homeDirectory, { recursive: true })
  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: accountId ? { account_id: accountId, access_token: 'secret' } : { access_token: 'secret' } }))

  if (modifiedAt) await fs.utimes(authPath, modifiedAt, modifiedAt)
}

/**
 * Give a time on the fixtures' day.
 * @param {string} time - The time of day, in local time, such as `09:30`.
 * @returns {Date} The time.
 */
function at(time) {
  return new Date(`2026-11-22T${time}:00.000`)
}

test('Codex: the account tracker notices a change of the sign-in file\'s account, dated when it\'s noticed, and not a file that disappears or names no account', async () => {
  /** A Codex home folder, the storage folder the windows share, and the first window's tracker. */
  const homeDirectory = path.join(root, 'codex-sign-in-file')
  const storage = await fs.mkdtemp(path.join(root, 'codex-sign-in-storage-'))
  const account = createCodexAccount({ signInStore: createCodexSignInFile(storage) })

  await account.read(homeDirectory, at('09:00'))
  assert.deepEqual(await account.identity(homeDirectory), { current: null, changedAt: null })

  await writeAuth(homeDirectory, 'acct-a')
  await account.read(homeDirectory, at('09:10'))
  assert.deepEqual(await account.identity(homeDirectory), { current: fingerprintAccount('acct-a'), changedAt: null }, 'the first account is no change')

  await writeAuth(homeDirectory, null)
  await account.read(homeDirectory, at('09:20'))
  await fs.rm(path.join(homeDirectory, 'auth.json'))
  await account.read(homeDirectory, at('09:30'))
  assert.deepEqual(await account.identity(homeDirectory), { current: fingerprintAccount('acct-a'), changedAt: null }, 'a file without an account ID, or none, changes nothing')

  // A saved sign-in file moved back into place keeps its old modified time.
  await writeAuth(homeDirectory, 'acct-b', at('06:00'))
  await account.read(homeDirectory, at('09:40'))
  assert.deepEqual(await account.identity(homeDirectory), { current: fingerprintAccount('acct-b'), changedAt: at('09:40') })

  /** The file the windows share. */
  const [fileName] = await fs.readdir(storage)
  const saved = JSON.parse(await fs.readFile(path.join(storage, fileName), 'utf8'))

  assert.match(fileName, /^codex-sign-in-[0-9a-f]{64}\.json$/)
  assert.deepEqual(saved, { version: codexSignInFormats.write, signInFile: fingerprintAccount('acct-b'), current: fingerprintAccount('acct-b'), changedAt: at('09:40').getTime() })

  /** A window that starts after the change. */
  const later = createCodexAccount({ signInStore: createCodexSignInFile(storage) })

  await later.read(homeDirectory, at('09:50'))
  assert.deepEqual(await later.identity(homeDirectory), { current: fingerprintAccount('acct-b'), changedAt: at('09:40') }, 'a window that starts later applies the change and records none')

  await fs.writeFile(path.join(storage, fileName), JSON.stringify({ version: codexSignInFormats.newest + 1, current: 'a newer shape' }))
  await writeAuth(homeDirectory, 'acct-c')
  await later.read(homeDirectory, at('10:00'))

  assert.equal(JSON.parse(await fs.readFile(path.join(storage, fileName), 'utf8')).current, 'a newer shape', 'a file in a newer format is never replaced')
  assert.deepEqual(await later.identity(homeDirectory), { current: fingerprintAccount('acct-c'), changedAt: at('10:00') }, 'the window still applies the change itself')
})

test('Codex: the account tracker drops a live answer for another account, takes two in a row as a sign-in change, and takes the account from the live answers without a sign-in file', async () => {
  /** A Codex home folder with no sign-in file, as with a keyring sign-in, and the tracker under test. */
  const homeDirectory = path.join(root, 'codex-sign-in-live')
  const account = createCodexAccount()
  const [live, other] = [fingerprintAccount('acct-live'), fingerprintAccount('acct-other')]

  await account.read(homeDirectory, at('09:00'))

  assert.deepEqual(await account.admit(homeDirectory, null, 'acct-live', at('09:05')), { isAdmitted: true, account: live })
  assert.deepEqual(await account.identity(homeDirectory), { current: live, changedAt: null }, 'the live answer names the account, and that\'s no change')
  assert.deepEqual(await account.admit(homeDirectory, live, 'acct-other', at('09:10')), { isAdmitted: false, account: null }, 'an answer for another account is dropped')
  assert.deepEqual(await account.admit(homeDirectory, live, 'acct-live', at('09:15')), { isAdmitted: true, account: live })
  assert.deepEqual(await account.admit(homeDirectory, live, 'acct-other', at('09:20')), { isAdmitted: false, account: null }, 'two answers for another account count only in a row')
  assert.deepEqual(await account.admit(homeDirectory, live, 'acct-other', at('09:25')), { isAdmitted: true, account: other })
  assert.deepEqual(await account.identity(homeDirectory), { current: other, changedAt: at('09:25') }, 'the second in a row is a sign-in change, from when its read began')
  assert.deepEqual(await account.admit(homeDirectory, other, null, at('09:30')), { isAdmitted: true, account: other }, 'an answer that names no account shows, as before')
})

test('Codex: a leftover auth.json beside live answers for another account settles on the live account with one change, and a window that opens later records none', async () => {
  /** A Codex home folder whose sign-in file names account A, the storage folder the windows share, and the first window's tracker. */
  const homeDirectory = path.join(root, 'codex-sign-in-leftover')
  const storage = await fs.mkdtemp(path.join(root, 'codex-sign-in-leftover-storage-'))
  const account = createCodexAccount({ signInStore: createCodexSignInFile(storage) })
  const [first, live] = [fingerprintAccount('acct-a'), fingerprintAccount('acct-b')]

  await writeAuth(homeDirectory, 'acct-a')
  await account.read(homeDirectory, at('09:00'))

  assert.equal((await account.admit(homeDirectory, first, 'acct-b', at('09:05'))).isAdmitted, false)
  assert.equal((await account.admit(homeDirectory, first, 'acct-b', at('09:10'))).isAdmitted, true)

  for (const time of ['09:15', '09:20', '09:25']) {
    await account.read(homeDirectory, at(time))
    assert.equal((await account.admit(homeDirectory, (await account.identity(homeDirectory)).current, 'acct-b', at(time))).isAdmitted, true)
  }

  assert.deepEqual(await account.identity(homeDirectory), { current: live, changedAt: at('09:10') }, 'one change, not one at every pass')

  /** A window that opens after the sign-in settled. */
  const later = createCodexAccount({ signInStore: createCodexSignInFile(storage) })

  await later.read(homeDirectory, at('09:30'))
  assert.deepEqual(await later.admit(homeDirectory, (await later.identity(homeDirectory)).current, 'acct-b', at('09:30')), { isAdmitted: true, account: live })
  assert.deepEqual(await later.identity(homeDirectory), { current: live, changedAt: at('09:10') })
})

test('Codex: after a sign-in change, the logs\' limits from before it are left out, in a window that starts later too', async () => {
  /** A Codex home folder, the storage folder the windows share, the current time, and today's log folder. */
  const homeDirectory = path.join(root, 'codex-sign-in-logs')
  const storage = await fs.mkdtemp(path.join(root, 'codex-sign-in-logs-storage-'))
  const now = at('12:00')
  const day = dayFolder(homeDirectory, now)

  /**
   * Write a log whose limits were logged at a time, and was last modified then.
   * @param {string} name - The log's file name.
   * @param {Date} loggedAt - When the limits were logged.
   * @param {number} percent - The 5-hour limit's percent used.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeLog = async (name, loggedAt, percent) => {
    await fs.mkdir(day, { recursive: true })
    await fs.writeFile(path.join(day, name), `${tokenCount({ timestamp: loggedAt.toISOString(), primary: { used_percent: percent, window_minutes: 300 } })}\n`)
    await fs.utimes(path.join(day, name), loggedAt, loggedAt)
  }

  /** The first window's reader. */
  const readCodexUsage = createCodexReader({ account: createCodexAccount({ signInStore: createCodexSignInFile(storage) }) })

  await writeAuth(homeDirectory, 'acct-a')
  await writeLog('rollout-2026-11-22T10-00-00-08b900b0-4500-7642-bd37-dc1c8bda390f.jsonl', at('10:00'), 40)

  assert.equal((await readCodexUsage({ homeDirectory, folders: [], now, full: true })).limits.fiveHour.percentUsed, 40)

  await writeAuth(homeDirectory, 'acct-b')

  /** The reading once account B signed in. */
  const after = await readCodexUsage({ homeDirectory, folders: [], now: at('12:01'), full: true })

  assert.equal(after?.limits.fiveHour ?? null, null, 'account A\'s logged limits show under account B no more')
  assert.deepEqual(readCodexUsage.sources().find(state => state.id === 'auth').signInChangedAt, at('12:01'))

  /** A window that starts after the change. */
  const later = createCodexReader({ account: createCodexAccount({ signInStore: createCodexSignInFile(storage) }) })

  assert.equal((await later({ homeDirectory, folders: [], now: at('12:02'), full: true }))?.limits.fiveHour ?? null, null, 'it ignores the older log limits too')

  await writeLog('rollout-2026-11-22T12-03-00-09ca00c0-4500-7642-bd37-dc1c8bda390f.jsonl', at('12:03'), 10)

  assert.equal((await later({ homeDirectory, folders: [], now: at('12:04'), full: true })).limits.fiveHour.percentUsed, 10, 'limits logged after the change show')
})
