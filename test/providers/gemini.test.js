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
import { setProgramFolder } from '../../src/programs.js'
import { createTools } from '../../src/providers/index.js'
import { fetchGeminiLimits } from '../../src/providers/gemini/cli.js'
import { geminiUsage, selectSnapshotUsage, soleAccountPlan } from '../../src/providers/gemini/index.js'
import { readUsageResult } from '../../src/providers/gemini/readings.js'
import { createSnapshotReader, writeReading } from '../../src/providers/gemini/snapshots.js'
import { shownLimit } from '../../src/usage/levels.js'
import { limitsObservedAt } from '../../src/usage/model.js'
import { buildItemView } from '../../src/view/item-view.js'
import { readFakeLog, writeFakeAgy, writeFakeAnswers } from '../support/fake-programs.js'
import { fakeContext } from '../support/fake-vscode.js'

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

/**
 * Read the usable snapshots in a folder.
 * @param {string} directory - The snapshot folder.
 * @param {Date} time - The current time.
 * @returns {Promise<object[]>} The usable readings.
 */
async function readingsIn(directory, time) {
  return (await createSnapshotReader(directory).read(time)).readings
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
  const usage = geminiUsage({ limits: readUsageResult(result), limitsUpdatedAt: now.getTime(), source: 'cli' }, now)

  assert.equal(usage.session, null)
  assert.equal(usage.limits.fiveHour, null)
  assert.equal(usage.limits.sevenDay.percentUsed, 25)
  assert.deepEqual([usage.limits.sevenDay.source, usage.limits.sevenDay.observedAt], ['cli', now])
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
  const snapshots = await readingsIn(directory, now)
  const usage = selectSnapshotUsage(snapshots, [first], now)

  assert.equal(usage.session.updatedAt.getTime(), now.getTime() - 400)
  assert.equal(usage.session.context.tokens, 140)
  assert.deepEqual([usage.session.context.source, usage.session.context.observedAt, usage.session.context.isTokenCountEstimated], ['terminal', usage.session.updatedAt, true])
  assert.equal(usage.limits.sevenDay.percentUsed, 50)
  assert.equal(usage.limits.sevenDay.source, 'terminal')
  assert.equal(limitsObservedAt(usage.limits).getTime(), now.getTime() - 300)
  assert.equal(selectSnapshotUsage(snapshots, [second], now).limits.sevenDay.percentUsed, 100)
  assert.equal(selectSnapshotUsage(snapshots, [], now), null)

  await writeReading(directory, statusPayload(second, {
    conversation_id: 'other-chat', quota: { 'gemini-weekly': { ...weekly, disabled: true } },
  }), now.getTime())

  assert.equal(selectSnapshotUsage(await readingsIn(directory, now), [first], now).limits.sevenDay, null)

  for (const name of await fs.readdir(directory)) {
    /** The saved snapshot. */
    const raw = await fs.readFile(path.join(directory, name), 'utf8')

    assert.doesNotMatch(raw, /example\.test|private transcript|private credential/u)
  }
})

test('reads its own and the previous format, refuses one without a version, and skips a newer one, keeping its last reading', { skip: process.platform === 'win32' }, async t => {
  /** An isolated snapshot folder, the one file the payload writes, and the formats of a build that teaches readers format 2. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-format-'))
  const teaching = { write: 1, oldest: 1, newest: 2 }

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  await writeReading(directory, statusPayload(first), now.getTime() - 400, teaching)

  /** The file the reading went to, and what it holds. */
  const [name] = await fs.readdir(directory)
  const file = path.join(directory, name)
  const stored = JSON.parse(await fs.readFile(file, 'utf8'))

  assert.equal(stored.version, 1)

  /**
   * Rewrite the stored reading with changes, keeping it private.
   * @param {object} changes - The fields to change.
   * @returns {Promise<void>} Resolves once it's written.
   */
  const rewrite = changes => fs.writeFile(file, JSON.stringify({ ...stored, ...changes }), { mode: 0o600 })

  /** A reader that keeps what it read, and its first read, whose readings a later read keeps. */
  const reader = createSnapshotReader(directory)
  const kept = await reader.read(now)

  assert.equal(kept.readings.length, 1)
  assert.equal(kept.reason, null)

  // A reader built in the first version of a change reads the new format, while its writer keeps the old.
  await rewrite({ version: 2, extra: 'added' })
  assert.equal((await createSnapshotReader(directory, { formats: teaching }).read(now)).readings.length, 1)

  // A field added to the current format leaves the reading readable.
  await rewrite({ extra: 'added' })
  assert.equal((await readingsIn(directory, now)).length, 1)

  // A file without a version is refused, since these files always named their format.
  await rewrite({ version: undefined })
  assert.deepEqual(await createSnapshotReader(directory).read(now), { readings: [], reason: null })

  // A newer format is skipped with its last reading kept, and reported while it's the newest file.
  await rewrite({ version: 1 })
  assert.equal((await reader.read(now)).readings.length, 1)
  await rewrite({ version: 2 })

  /** The read of the newer file. */
  const newer = await reader.read(now)

  assert.equal(newer.reason, 'newerFormat')
  assert.deepEqual(newer.readings, kept.readings)

  await writeReading(directory, statusPayload(second, { conversation_id: 'other-chat' }), now.getTime() - 100)
  await fs.utimes(file, new Date(now.getTime() - 60_000), new Date(now.getTime() - 60_000))
  assert.equal((await createSnapshotReader(directory).read(now)).reason, null)
})

test('keeps a known plan through readings that leave it out and shows only one account’s newest plan', { skip: process.platform === 'win32' }, async t => {
  /** An isolated snapshot folder. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-plan-'))

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  await writeReading(directory, statusPayload(first, { plan_tier: 'Antigravity Starter Quota' }), now.getTime() - 400)
  await writeReading(directory, statusPayload(first, { plan_tier: undefined, conversation_title: 'Renamed chat' }), now.getTime() - 300)

  assert.equal(soleAccountPlan(await readingsIn(directory, now), now), 'Antigravity Starter Quota')
  assert.equal(selectSnapshotUsage(await readingsIn(directory, now), [first], now).plan, 'Antigravity Starter Quota')

  await writeReading(directory, statusPayload(second, { conversation_id: 'other-chat', plan_tier: 'Pro' }), now.getTime() - 200)

  /** Readings from two chats of the same account, the newer with an upgraded plan. */
  const upgraded = await readingsIn(directory, now)

  assert.equal(soleAccountPlan(upgraded, now), 'Pro')
  assert.equal(selectSnapshotUsage(upgraded, [first], now).plan, 'Pro')

  await writeReading(directory, statusPayload(second, { email: 'other@example.test', plan_tier: 'Ultra' }), now.getTime() - 100)

  assert.equal(soleAccountPlan(await readingsIn(directory, now), now), null)
  assert.equal(soleAccountPlan([], now), null)
})

test('the plan beside agy usage quota comes only from readings of the last 7 days, and an older account\'s reading no longer hides it', { skip: process.platform === 'win32' }, async t => {
  /** An isolated snapshot folder. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-plan-age-'))

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  /** A day, in milliseconds. */
  const dayMs = 86_400_000

  await writeReading(directory, statusPayload(first, { email: 'old@example.test', plan_tier: 'Ultra' }), now.getTime() - 8 * dayMs)

  assert.equal(soleAccountPlan(await readingsIn(directory, now), now), null, 'a plan read 8 days ago isn\'t shown')

  await writeReading(directory, statusPayload(second, { conversation_id: 'other-chat', plan_tier: 'Pro' }), now.getTime() - dayMs)

  assert.equal(soleAccountPlan(await readingsIn(directory, now), now), 'Pro', 'one read yesterday is, beside another account\'s reading from 8 days ago')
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
  const usage = selectSnapshotUsage(await readingsIn(directory, new Date()), [first], new Date())
  const tool = createTools().find(entry => entry.id === 'gemini')
  const view = buildItemView(tool, usage, viewSettings, new Date())

  assert.equal(result.status, 0)
  assert.equal(result.stdout, input)
  assert.equal(usage.limits.sevenDay, null)
  assert.match(view.label, /Gemini context 14% used/u)
  assert.match(view.tooltip, /Gemini 4 Neon/u)
  assert.doesNotMatch(view.tooltip, /statumo\.fetchGeminiUsage/u)

  await fs.rm(directory, { recursive: true })
  assert.deepEqual(await readingsIn(directory, new Date()), [])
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
  pending.resolve({ outcome: 'answered', limits: { fiveHour: null, sevenDay: { percentUsed: 50, resetsAt: null } } })

  assert.equal(await fetching, null)
  assert.equal(usage.latest(secondSettings, [], now), null)
  usage.dispose()
  assert.equal(await usage.fetchNow(), null)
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
     * Create a reader that returns the helper's readings for one account.
     * @param {string} directory - The folder being read.
     * @returns {{ read: () => Promise<import('../../src/providers/gemini/snapshots.js').GeminiSnapshots> }} The reader of the snapshot fixtures.
     */
    createReader: directory => ({
      /**
       * Record the folder, and return the fixtures.
       * @returns {Promise<import('../../src/providers/gemini/snapshots.js').GeminiSnapshots>} The snapshot fixtures.
       */
      read: async () => {
        reads.push(directory)
        return { readings: [{ account: 'a'.repeat(64), plan: 'Antigravity Starter Quota', limitsUpdatedAt: now.getTime(), session: null }], reason: null }
      },
    }),

    /** Report a weekly quota with a quarter used. */
    fetch: async () => ({ outcome: 'answered', limits: { fiveHour: null, sevenDay: { percentUsed: 25, resetsAt: null } } }),
    planDirectory: '/helper/readings',

    /**
     * Give the fixtures' time, so the helper's reading counts as recent.
     * @returns {Date} The time.
     */
    now: () => now,
  })

  /** CLI settings without the terminal feed. */
  const settings = { tools: { gemini: { enabled: true } }, geminiCliPath: null, geminiStatusLineDirectory: null }

  usage.configure(settings)
  assert.deepEqual(await usage.fetchNow(), { outcome: 'answered', hasQuota: true })

  /** The reading and the hover it draws. */
  const reading = usage.latest(settings, [], now)
  const tool = createTools().find(entry => entry.id === 'gemini')

  assert.deepEqual(reads, ['/helper/readings'])
  assert.equal(reading.plan, 'Antigravity Starter Quota')
  assert.match(buildItemView(tool, reading, viewSettings, now).tooltip, /Plan.*Antigravity Starter Quota/su)
  usage.dispose()
})

/**
 * Settings that read quota from `agy usage` with a given program, and don't fetch on their own.
 * @param {string} cli - The `agy` program.
 * @returns {object} The settings.
 */
function cliSettings(cli) {
  return { tools: { gemini: { enabled: true } }, geminiCliPath: cli, geminiStatusLineDirectory: null, geminiAutoFetch: false }
}

/**
 * Create a Gemini controller that never fetches on its own and reads no helper's plan.
 * @param {string} base - A temporary folder, where the helper's empty folder goes.
 * @param {object} [options] - What it uses.
 * @param {(cli: string | null, signal: AbortSignal) => Promise<import('../../src/providers/gemini/cli.js').GeminiFetch>} [options.fetch] - Runs the quota command.
 * @returns {ReturnType<typeof createGeminiUsage>} The controller.
 */
function quietGeminiUsage(base, { fetch } = {}) {
  return createGeminiUsage({
    /** Keep polling inactive so the test controls each read. */
    isFocused: () => false,

    /** The test observes readings directly. */
    onChange: () => {},

    /** The test does not open a hover. */
    onFetchingChange: () => {},
    ...fetch && { fetch },
    planDirectory: path.join(base, 'no-helper'),
  })
}

test('keeps the agy usage quota with its read time through a run that hangs or fails, and empties windows that expire meanwhile', { skip: process.platform === 'win32' }, async t => {
  /** A temporary folder for the fake `agy`, its answers and log, and the folder programs run in. */
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-agy-'))

  setProgramFolder(path.join(base, 'run'))
  t.after(async () => {
    setProgramFolder(null)
    await fs.rm(base, { recursive: true, force: true })
  })

  /** When the weekly window resets, three hours from now, and the answers the fake gives in turn. */
  const resetsAt = new Date(Date.now() + 3 * 3_600_000)

  /**
   * An `agy usage` answer with a 5-hour window that has no reset time and a weekly one that resets at `resetsAt`.
   * @param {number} remaining - The fraction left in each window.
   * @returns {object} The answer.
   */
  const quotaAnswer = remaining => ({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [{ buckets: [{ id: 'gemini-5h', remaining_fraction: remaining }, { id: 'gemini-weekly', remaining_fraction: remaining, reset_time: resetsAt.toISOString() }] }] } },
  })

  /** The answers the fake gives in turn: a quota, a hang, an error status, an error exit, output that isn't JSON, and a new quota. */
  const answersPath = await writeFakeAnswers(path.join(base, 'answers.json'), [
    { stdout: quotaAnswer(0.75) },
    { hangs: true },
    { stdout: { status: 'ERROR', command: { name: 'usage' } } },
    { stderr: 'Error: Failed to fetch account usage. Check your network connection.', exitCode: 1 },
    { stdout: 'not JSON' },
    { stdout: quotaAnswer(0.5) },
  ])

  /** The fake's log, and the fake. */
  const logPath = path.join(base, 'agy.jsonl')
  const agy = await writeFakeAgy(path.join(base, 'agy'), { logPath, answersPath })

  /** How many quota commands have run. */
  let runs = 0

  /** The controller, with the real quota command and a short deadline for the run that hangs. */
  const usage = quietGeminiUsage(base, {
    /**
     * Run the real quota command, with a short deadline only for the run that hangs, so a fake that
     * starts slowly on a busy machine still answers in time.
     * @param {string | null} cli - The `agy` program.
     * @param {AbortSignal} signal - Cancels the run.
     * @returns {Promise<import('../../src/providers/gemini/cli.js').GeminiFetch>} How it ended.
     */
    fetch: (cli, signal) => fetchGeminiLimits(cli, signal, { timeoutMs: ++runs === 2 ? 3000 : 15_000 }),
  })

  /** Its settings. */
  const settings = cliSettings(agy)

  usage.configure(settings)
  t.after(() => usage.dispose())

  assert.deepEqual(await usage.fetchNow(), { outcome: 'answered', hasQuota: true })

  /** The first reading, and when it was read. */
  const fresh = usage.latest(settings, [], new Date())
  const readAt = fresh.limits.sevenDay.observedAt

  assert.equal(fresh.limits.sevenDay.percentUsed, 25)
  assert.equal(fresh.limits.sevenDay.isKept, undefined)

  for (const run of ['a run that hangs', 'an error status', 'an error exit', 'output that isn’t JSON']) {
    assert.deepEqual(await usage.fetchNow(), { outcome: 'failed', hasQuota: true }, run)

    /** The quota kept after the failed run. */
    const kept = usage.latest(settings, [], new Date())

    assert.equal(kept.limits.sevenDay.percentUsed, 25, run)
    assert.equal(kept.limits.sevenDay.isKept, true, run)
    assert.deepEqual(kept.limits.sevenDay.observedAt, readAt, run)
    assert.equal(kept.limits.sevenDay.source, 'cli', run)
    assert.deepEqual(usage.sources(settings).map(state => [state.id, Boolean(state.reason), state.isOff]), [['cli', true, true]], run)
  }

  /** Six hours on: past the weekly reset, and past a 5-hour window's length since the reading. */
  const later = new Date(readAt.getTime() + 6 * 3_600_000)
  const expired = usage.latest(settings, [], later)

  assert.equal(expired.limits.sevenDay, null)
  assert.equal(shownLimit(expired.limits.fiveHour, 'fiveHour', later), null)
  assert.ok(shownLimit(geminiUsage({ limits: { fiveHour: { percentUsed: 25, resetsAt: null } }, limitsUpdatedAt: readAt.getTime(), source: 'cli' }, later).limits.fiveHour, 'fiveHour', later))

  assert.deepEqual(await usage.fetchNow(), { outcome: 'answered', hasQuota: true })

  /** The reading after the command recovered. */
  const recovered = usage.latest(settings, [], new Date())

  assert.equal(recovered.limits.sevenDay.percentUsed, 50)
  assert.equal(recovered.limits.sevenDay.isKept, undefined)
  assert.equal((await readFakeLog(logPath)).length, 6)
})

/**
 * What Antigravity CLI 1.5.25 prints as an error, with exit code 1, when no account is signed in.
 * @type {string}
 */
const signedOutError = 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.'

test('clears the agy usage quota when the answer says the account is signed out', { skip: process.platform === 'win32' }, async t => {
  /** A temporary folder for the fake `agy`, its answers and log, and the folder programs run in. */
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-signed-out-'))

  setProgramFolder(path.join(base, 'run'))
  t.after(async () => {
    setProgramFolder(null)
    await fs.rm(base, { recursive: true, force: true })
  })

  /** The answers the fake gives in turn: a quota, then Antigravity's signed-out error. */
  const answersPath = await writeFakeAnswers(path.join(base, 'answers.json'), [
    { stdout: { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.75 }] }] } } } },
    { stderr: signedOutError, exitCode: 1 },
  ])

  /** The fake. */
  const agy = await writeFakeAgy(path.join(base, 'agy'), { logPath: path.join(base, 'agy.jsonl'), answersPath })

  /** The controller, with the real quota command. */
  const usage = quietGeminiUsage(base, { fetch: fetchGeminiLimits })

  /** Its settings. */
  const settings = cliSettings(agy)

  usage.configure(settings)
  t.after(() => usage.dispose())

  assert.deepEqual(await usage.fetchNow(), { outcome: 'answered', hasQuota: true })
  assert.deepEqual(await usage.fetchNow(), { outcome: 'signedOut', hasQuota: false })
  assert.equal(usage.latest(settings, [], new Date()), null)
})

test('tells only Antigravity’s signed-out error from other error exits of agy usage', { skip: process.platform === 'win32' }, async t => {
  /** A temporary folder for the fake `agy`, its answers and log, and the folder programs run in. */
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-errors-'))

  setProgramFolder(path.join(base, 'run'))
  t.after(async () => {
    setProgramFolder(null)
    await fs.rm(base, { recursive: true, force: true })
  })

  /** The answers the fake gives in turn, and how each should end. */
  const cases = [
    [{ stderr: signedOutError.toUpperCase(), exitCode: 1 }, { outcome: 'signedOut' }],
    [{ stdout: signedOutError, exitCode: 1 }, { outcome: 'failed', reason: 'refused' }],
    [{ stderr: 'Error: Failed to fetch account usage.', exitCode: 1 }, { outcome: 'failed', reason: 'refused' }],
  ]

  /** The fake. */
  const agy = await writeFakeAgy(path.join(base, 'agy'), {
    logPath: path.join(base, 'agy.jsonl'),
    answersPath: await writeFakeAnswers(path.join(base, 'answers.json'), cases.map(([answer]) => answer)),
  })
  for (const [answer, outcome] of cases) assert.deepEqual(await fetchGeminiLimits(agy, new AbortController().signal), outcome, JSON.stringify(answer))
})

test('finds agy under ~/.gemini/bin when it isn’t under ~/.local/bin', { skip: process.platform === 'win32' }, async t => {
  /** A temporary home folder, with `agy` only where an Antigravity editor extension installs it, and a PATH with only Node, so no other `agy` can run. */
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-home-'))

  /** The home folder and PATH before the test. */
  const { HOME: previousHome, PATH: previousPath } = process.env

  process.env.HOME = home
  process.env.PATH = path.dirname(process.execPath)
  setProgramFolder(path.join(home, 'run'))
  t.after(async () => {
    process.env.HOME = previousHome
    process.env.PATH = previousPath
    setProgramFolder(null)
    await fs.rm(home, { recursive: true, force: true })
  })

  await fs.mkdir(path.join(home, '.gemini', 'bin'), { recursive: true })
  await writeFakeAgy(path.join(home, '.gemini', 'bin', 'agy'), { logPath: path.join(home, 'agy.jsonl') })

  assert.ok((await fetchGeminiLimits(null, new AbortController().signal)).limits?.sevenDay)
  assert.equal((await readFakeLog(path.join(home, 'agy.jsonl'))).length, 1)
})

test('keeps the terminal feed’s snapshots when its folder can’t be read, and clears them when it’s removed', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  /** An isolated snapshot folder. */
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-feed-'))
  const directory = path.join(base, 'snapshots')

  t.after(async () => {
    await fs.chmod(directory, 0o700).catch(() => {})
    await fs.rm(base, { recursive: true, force: true })
  })

  await writeReading(directory, statusPayload(first), Date.now() - 1000)

  /** The controller reading the folder, and its settings. */
  const usage = quietGeminiUsage(base)
  const settings = { tools: { gemini: { enabled: true } }, geminiCliPath: null, geminiStatusLineDirectory: directory, geminiAutoFetch: false }

  usage.configure(settings)
  t.after(() => usage.dispose())

  assert.deepEqual(await usage.reread(), { outcome: 'answered', hasQuota: true })
  assert.equal(usage.latest(settings, [first], new Date()).session.title, 'Fixture chat')

  /** The terminal feed's folder as an input after a read that gave a reading. */
  const [read] = usage.sources(settings)

  assert.deepEqual([read.id, read.reason, read.readingAt, read.isOff], ['terminal', null, read.attemptedAt, undefined])

  await fs.chmod(directory, 0o000)

  assert.deepEqual(await usage.reread(), { outcome: 'failed', hasQuota: true })
  assert.equal(usage.latest(settings, [first], new Date()).session.title, 'Fixture chat')
  assert.deepEqual(usage.sources(settings).map(state => [state.reason, state.succeededAt, state.readingAt]), [['unreadable', read.succeededAt, read.readingAt]])

  await fs.chmod(directory, 0o700)
  await fs.rm(directory, { recursive: true })

  assert.deepEqual(await usage.reread(), { outcome: 'answered', hasQuota: false })
  assert.equal(usage.latest(settings, [first], new Date()), null)
  assert.deepEqual(usage.sources(settings).map(state => [state.reason, state.readingAt]), [[null, read.readingAt]])
})

test('agy usage waits 5, 10 and 20 minutes while it fails, 5 again after a success or a missing agy, in a second window too, and a manual fetch runs while it waits', async t => {
  /** The fake clock's start and minutes since, the answers in turn, and the runs made. */
  const start = new Date('2026-12-11T09:00:00Z').getTime()
  const clock = { minutes: 0 }
  const answers = []
  const runs = []

  /** A failure past its deadline, one where `agy` isn't found, and a quota with a quarter used. */
  const late = { outcome: 'failed', reason: 'timeout' }
  const missing = { outcome: 'failed', reason: 'notFound' }
  const quota = { outcome: 'answered', limits: { fiveHour: null, sevenDay: { percentUsed: 25, resetsAt: null } } }

  /** Global state the windows share, and settings that fetch on their own. */
  const { globalState } = fakeContext()
  const settings = { tools: { gemini: { enabled: true } }, geminiCliPath: '/fake/agy', geminiStatusLineDirectory: null, geminiAutoFetch: true }

  /**
   * Create a focused window's controller on the fake clock, with no random part in its waits.
   * @returns {ReturnType<typeof createGeminiUsage>} The controller.
   */
  const createWindow = () => createGeminiUsage({
    /** Keep the window focused. */
    isFocused: () => true,

    /** The test observes runs directly. */
    onChange: () => {},

    /** The test does not open a hover. */
    onFetchingChange: () => {},

    /**
     * Record a run at the fake time, and give the next answer.
     * @returns {Promise<import('../../src/providers/gemini/cli.js').GeminiFetch>} The answer.
     */
    fetch: async () => {
      runs.push(clock.minutes)
      return answers.shift() ?? quota
    },
    planDirectory: path.join(os.tmpdir(), 'statumo-gemini-no-helper'),
    globalState,
    machineId: 'machine-a',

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

  /** The first window. */
  const usage = createWindow()

  t.after(() => usage.dispose())

  /**
   * Move the fake clock, and let the window run `agy usage` when it's due.
   * @param {number} minutes - The minutes since the start.
   * @returns {Promise<void>} Resolves once any run finishes.
   */
  const at = async minutes => {
    clock.minutes = minutes
    await usage.refreshIfDue()
  }

  answers.push(late, late, late, quota, missing, missing, missing, late, late)
  usage.configure(settings)
  await usage.fetchNow()

  for (const minutes of [4, 5, 14, 15, 34, 35, 39, 40, 45, 50, 55, 60]) await at(minutes)

  assert.deepEqual(runs, [0, 5, 15, 35, 40, 45, 50, 55, 60])
  assert.deepEqual(usage.sources(settings)[0].nextAttemptAt, new Date(start + 70 * 60_000))

  /** A second window, focused at minute 62 while the first waits. */
  const other = createWindow()

  t.after(() => other.dispose())
  clock.minutes = 62
  other.configure(settings)
  await other.refreshIfDue()

  assert.deepEqual(runs, [0, 5, 15, 35, 40, 45, 50, 55, 60])
  assert.deepEqual(await other.fetchNow(), { outcome: 'answered', hasQuota: true })
  assert.deepEqual(runs, [0, 5, 15, 35, 40, 45, 50, 55, 60, 62])
  assert.equal(usage.sources(settings)[0].nextAttemptAt, null)
})
