/**
 * Codex reader tests.
 * @file Check the Codex reader against session logs, a session index, and an auth file in a temporary folder.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createCodexReader } from '../../src/providers/codex/index.js'
import { resolveActivity } from '../../src/usage/activity.js'
import { isContextStale } from '../../src/usage/levels.js'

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
 * @returns {string} The JSON line.
 */
function tokenCount({ timestamp, tokens, primary = null, secondary = null }) {
  /** The event's token info, or null for an event with none. */
  const info = tokens === undefined
    ? null
    : { last_token_usage: { total_tokens: tokens }, model_context_window: 400_000 }

  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'token_count', info, rate_limits: { primary, secondary, plan_type: 'plus' } },
  })
}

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
  assert.deepEqual(usage.session.context, { tokens: 120_000, window: 400_000, percent: 30 })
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
  assert.deepEqual(usage.limits.sevenDay, { percentUsed: 12, resetsAt: new Date(1_800_000_000_000) })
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
  assert.equal(usage.limitsUpdatedAt.toISOString(), '2026-11-22T09:02:00.000Z')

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
  assert.equal(usage.limitsUpdatedAt, null)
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
