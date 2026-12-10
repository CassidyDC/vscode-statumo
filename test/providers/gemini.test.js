/**
 * Gemini usage tests.
 * @file Exercise both Antigravity usage sources and verify that local snapshots preserve account and workspace boundaries.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGeminiUsage } from '../../src/host/gemini-usage.js'
import { createTools } from '../../src/providers/index.js'
import { geminiUsage, selectSnapshotUsage, soleAccountPlan } from '../../src/providers/gemini/index.js'
import { readUsageResult } from '../../src/providers/gemini/readings.js'
import { readSnapshots, writeReading } from '../../src/providers/gemini/snapshots.js'
import { buildItemView } from '../../src/view/item-view.js'

/** The time used by snapshots and quota resets. */
const now = new Date('2026-12-06T08:00:00Z')

/** The two simulated workspaces. */
const first = path.join(os.tmpdir(), 'gemini-first')
const second = path.join(os.tmpdir(), 'gemini-second')

/** A Gemini weekly limit with one quarter of its quota used. */
const weekly = { remaining_fraction: 0.75, reset_time: '2026-12-09T08:00:00Z' }

/** The settings relevant to the status item view. */
const viewSettings = { warningThreshold: 25, errorThreshold: 10, contextIdleHours: 4 }

/**
 * Make a sanitized fixture shaped like an Antigravity CLI status-line payload.
 * @param {string} cwd - The workspace path.
 * @param {object} [overrides] - Fields changed for a particular case.
 * @returns {object} The fixture.
 */
function statusPayload(cwd, overrides = {}) {
  return {
    product: 'antigravity',
    cwd,
    email: 'first@example.test',
    conversation_id: 'chat',
    conversation_title: 'Fixture chat',
    model: { display_name: 'Gemini 4 Neon' },
    plan_tier: 'Pro',
    context_window: { context_window_size: 1000, used_percentage: 14, current_usage: {} },
    quota: { 'gemini-weekly': weekly },
    ...overrides,
  }
}

test('reads exact Gemini bucket IDs from agy usage and keeps unknown and expired windows empty', () => {
  /** A result shaped like the CLI's structured command response. */
  const result = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          { buckets: [{ id: 'gemini-weekly', ...weekly }, { id: 'gemini-5h', remaining_fraction: 0, reset_time: now.toISOString() }] },
          { buckets: [{ id: '3p-weekly', remaining_fraction: 0 }, { id: 'gemini-argon-wtu-weekly', remaining_fraction: 0 }] },
        ],
      },
    },
  }

  /** The normalized reading, after the five-hour window has reset. */
  const usage = geminiUsage({ limits: readUsageResult(result), limitsUpdatedAt: now.getTime() }, now)

  assert.equal(usage.session, null)
  assert.equal(usage.limits.fiveHour, null)
  assert.equal(usage.limits.sevenDay.percentUsed, 25)
  assert.equal(readUsageResult({ ...result, status: 'ERROR' }), null)
  assert.deepEqual(readUsageResult({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets: [
    { id: 'gemini-5h', remaining_fraction: 1.2 },
    { id: 'gemini-weekly', remaining_fraction: 0.4, disabled: true },
  ] }] } } }), { fiveHour: null, sevenDay: null })
})

test('uses the workspace chat and the same account’s newest quota without storing identity or transcript data', { skip: process.platform === 'win32' }, async t => {
  /** An isolated profile and its snapshot folder. */
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-'))
  const directory = path.join(base, 'snapshots')

  t.after(() => fs.rm(base, { recursive: true, force: true }))

  await writeReading(directory, statusPayload(first, { transcript_path: 'private transcript', apiKey: 'private credential' }), now.getTime() - 400)
  await writeReading(directory, statusPayload(second, { conversation_id: 'other-chat', quota: { 'gemini-weekly': { ...weekly, remaining_fraction: 0.5 } } }), now.getTime() - 300)
  await writeReading(directory, statusPayload(second, { email: 'other@example.test', quota: { 'gemini-weekly': { ...weekly, remaining_fraction: 0 } } }), now.getTime() - 200)
  await writeReading(directory, statusPayload(first), now.getTime() - 100)

  /** The local files and both workspace readings. */
  const snapshots = await readSnapshots(directory, now)
  const usage = selectSnapshotUsage(snapshots, [first], now)

  assert.equal(usage.session.updatedAt.getTime(), now.getTime() - 400)
  assert.equal(usage.session.context.tokens, 140)
  assert.equal(usage.limits.sevenDay.percentUsed, 50)
  assert.equal(usage.limitsUpdatedAt.getTime(), now.getTime() - 300)
  assert.equal(selectSnapshotUsage(snapshots, [second], now).limits.sevenDay.percentUsed, 100)
  assert.equal(selectSnapshotUsage(snapshots, [], now), null)

  await writeReading(directory, statusPayload(second, {
    conversation_id: 'other-chat', quota: { 'gemini-weekly': { ...weekly, disabled: true } },
  }), now.getTime())

  assert.equal(selectSnapshotUsage(await readSnapshots(directory, now), [first], now).limits.sevenDay, null)

  for (const name of await fs.readdir(directory)) {
    /** The saved snapshot. */
    const raw = await fs.readFile(path.join(directory, name), 'utf8')

    assert.doesNotMatch(raw, /example\.test|private transcript|private credential/u)
  }
})

test('keeps a known plan through readings that leave it out and shows only one account’s newest plan', { skip: process.platform === 'win32' }, async t => {
  /** An isolated snapshot folder. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-plan-'))

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  await writeReading(directory, statusPayload(first, { plan_tier: 'Antigravity Starter Quota' }), now.getTime() - 400)
  await writeReading(directory, statusPayload(first, { plan_tier: undefined, conversation_title: 'Renamed chat' }), now.getTime() - 300)

  assert.equal(soleAccountPlan(await readSnapshots(directory, now)), 'Antigravity Starter Quota')
  assert.equal(selectSnapshotUsage(await readSnapshots(directory, now), [first], now).plan, 'Antigravity Starter Quota')

  await writeReading(directory, statusPayload(second, { conversation_id: 'other-chat', plan_tier: 'Pro' }), now.getTime() - 200)

  /** Readings from two chats of the same account, the newer with an upgraded plan. */
  const upgraded = await readSnapshots(directory, now)

  assert.equal(soleAccountPlan(upgraded), 'Pro')
  assert.equal(selectSnapshotUsage(upgraded, [first], now).plan, 'Pro')

  await writeReading(directory, statusPayload(second, { email: 'other@example.test', plan_tier: 'Ultra' }), now.getTime() - 100)

  assert.equal(soleAccountPlan(await readSnapshots(directory, now)), null)
  assert.equal(soleAccountPlan([]), null)
})

test('the packaged helper forwards a custom formatter’s input and supports context-only readings', { skip: process.platform === 'win32' }, async t => {
  /** The isolated destination, helper executable, and raw stdin fixture. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-helper-'))
  const helper = fileURLToPath(new URL('../../src/providers/gemini/statusline.js', import.meta.url))
  const input = JSON.stringify(statusPayload(first, { email: undefined })) + '\n'

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  /** The output used by the existing formatter and Statumo's view of the sanitized file. */
  const result = spawnSync(process.execPath, [helper, '--passthrough'], {
    input, encoding: 'utf8', env: { ...process.env, STATUMO_GEMINI_STATUS_DIRECTORY: directory },
  })
  const usage = selectSnapshotUsage(await readSnapshots(directory, new Date()), [first], new Date())
  const tool = createTools().find(entry => entry.id === 'gemini')
  const view = buildItemView(tool, usage, viewSettings, new Date())

  assert.equal(result.status, 0)
  assert.equal(result.stdout, input)
  assert.equal(usage.limits.sevenDay, null)
  assert.match(view.label, /Gemini context 14% used/u)
  assert.match(view.tooltip, /Gemini 4 Neon/u)
  assert.doesNotMatch(view.tooltip, /statumo\.fetchGeminiUsage/u)

  await fs.rm(directory, { recursive: true })
  assert.deepEqual(await readSnapshots(directory, new Date()), [])
})

test('keeps the quota display and offers a refresh when the CLI’s Gemini bucket is exhausted', () => {
  /** The Gemini view for a quota-only account reading. */
  const tool = createTools().find(entry => entry.id === 'gemini')
  const usage = geminiUsage({ limits: { sevenDay: { percentUsed: 100, resetsAt: null } } }, now)
  const view = buildItemView(tool, usage, viewSettings, now)

  assert.equal(view.level, 'error')
  assert.equal(view.isCollapsed, false)
  assert.match(view.text, /statumo-gemini.*100%/u)
  assert.match(view.label, /weekly limit 100% used/u)
  assert.match(view.tooltip, /statumo\.fetchGeminiUsage/u)
  assert.match(buildItemView(tool, usage, viewSettings, now, true).tooltip, /Refreshing usage/u)
})

test('a delayed quota command cannot populate a reconfigured or disabled Gemini item', async () => {
  /** A controllable fetch and a usage controller that never starts a background quota command. */
  const pending = Promise.withResolvers()

  /** The instance whose async read will finish after its configured executable changes. */
  const usage = createGeminiUsage({
    /** Keep polling inactive regardless of the window's state. */
    isFocused: () => false,

    /** The test observes readings directly. */
    onChange: () => {},

    /** The test does not open a hover. */
    onFetchingChange: () => {},

    /** Wait until the test resolves the fake invocation. */
    fetch: () => pending.promise,
  })

  /** The original CLI settings and their replacement. */
  const firstSettings = { tools: { gemini: { enabled: true } }, geminiCliPath: '/first/agy', geminiStatusLineDirectory: null }
  const secondSettings = { ...firstSettings, geminiCliPath: '/second/agy' }

  usage.configure(firstSettings)

  /** The original command remains pending as other usage providers are free to draw. */
  const fetching = usage.fetchNow()

  assert.equal(usage.latest(firstSettings, [], now), null)

  usage.configure(secondSettings)
  pending.resolve({ fiveHour: null, sevenDay: { percentUsed: 50, resetsAt: null } })

  assert.equal(await fetching, false)
  assert.equal(usage.latest(secondSettings, [], now), null)
  usage.dispose()
  assert.equal(await usage.fetchNow(), false)
})

test('shows the status-line helper’s plan beside quota from agy usage', async () => {
  /** The folders the controller was asked to read. */
  const reads = []

  /** A controller whose CLI and helper readings are fixtures. */
  const usage = createGeminiUsage({
    /** Keep polling inactive so the test controls each read. */
    isFocused: () => false,

    /** The test observes readings directly. */
    onChange: () => {},

    /** The test does not open a hover. */
    onFetchingChange: () => {},

    /**
     * Return the helper's readings for one account.
     * @param {string} directory - The folder being read.
     * @returns {Promise<object[]>} The snapshot fixtures.
     */
    read: async directory => {
      reads.push(directory)
      return [{ account: 'a'.repeat(64), plan: 'Antigravity Starter Quota', limitsUpdatedAt: now.getTime(), session: null }]
    },

    /** Report a weekly quota with a quarter used. */
    fetch: async () => ({ fiveHour: null, sevenDay: { percentUsed: 25, resetsAt: null } }),
    planDirectory: '/helper/readings',
  })

  /** CLI settings without the terminal feed. */
  const settings = { tools: { gemini: { enabled: true } }, geminiCliPath: null, geminiStatusLineDirectory: null }

  usage.configure(settings)
  assert.equal(await usage.fetchNow(), true)

  /** The reading and the hover it draws. */
  const reading = usage.latest(settings, [], now)
  const tool = createTools().find(entry => entry.id === 'gemini')

  assert.deepEqual(reads, ['/helper/readings'])
  assert.equal(reading.plan, 'Antigravity Starter Quota')
  assert.match(buildItemView(tool, reading, viewSettings, now).tooltip, /Plan.*Antigravity Starter Quota/su)
  usage.dispose()
})
