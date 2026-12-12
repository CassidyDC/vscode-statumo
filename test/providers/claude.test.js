/**
 * Claude Code reader tests.
 * @file Check the Claude Code reader against session, limits, transcript, and account files, and Claude Code's usage cache, in a temporary folder.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createClaudeSignInStore } from '../../src/host/claude-sign-in.js'
import { createClaudeReader, pruneClaudeSessions } from '../../src/providers/claude/index.js'
import { createLimitsReader } from '../../src/providers/claude/limits.js'
import { createSessionReader, createStatusReader, modFileFormats } from '../../src/providers/claude/sessions.js'
import { emptyScan, foldTranscript } from '../../src/providers/claude/transcript.js'
import { shownLimit } from '../../src/usage/levels.js'
import { limitsObservedAt } from '../../src/usage/model.js'
import { buildItemView } from '../../src/view/item-view.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-claude-'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * Write a file, creating its folder, and optionally set its modified time.
 * @param {string} filePath - The file.
 * @param {string} text - The file's text.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
async function writeFile(filePath, text, modifiedAt) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, text)

  if (modifiedAt) await fs.utimes(filePath, modifiedAt, modifiedAt)
}

/**
 * Write a session file the way the Usage mod does.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @param {object} fields - Fields to replace in the file.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
function writeSession(configDirectory, id, fields, modifiedAt) {
  /** The file's fields. */
  const data = { cwd: '/elsewhere', transcriptPath: '', context: { tokens: null, window: 1_000_000, percent: null }, ...fields }
  return writeFile(path.join(configDirectory, 'statumo', 'sessions', `${id}.json`), JSON.stringify(data), modifiedAt)
}

/**
 * Write the limits file the way the Usage mod does.
 * @param {string} configDirectory - The Claude config folder.
 * @param {object[]} rateLimits - The rate-limit windows.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
function writeLimits(configDirectory, rateLimits, modifiedAt) {
  return writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ rateLimits }), modifiedAt)
}

/**
 * Write Claude Code's global config file with a signed-in account and a usage cache.
 * @param {string} configDirectory - The Claude config folder.
 * @param {object} options - What the file holds.
 * @param {string} options.fetchedAt - When Claude Code fetched the usage, as an ISO string.
 * @param {any} options.utilization - The usage cache's `utilization` value.
 * @param {string} [options.owner] - The account the cache belongs to.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
function writeUsageCache(configDirectory, { fetchedAt, utilization, owner = 'account-a' }, modifiedAt) {
  /** The file's fields. */
  const data = {
    oauthAccount: { accountUuid: 'account-a', organizationType: 'claude_max' },
    cachedUsageUtilization: { fetchedAtMs: Date.parse(fetchedAt), accountUuid: owner, utilization },
  }
  return writeFile(path.join(configDirectory, '.claude.json'), JSON.stringify(data), modifiedAt)
}

/**
 * The usage cache's entry for the weekly Fable limit.
 * @param {number} percent - Percent of the window used.
 * @returns {object} The entry.
 */
function fableEntry(percent) {
  return {
    kind: 'weekly_scoped',
    group: 'weekly',
    percent,
    resets_at: '2026-11-24T02:00:00.117867+00:00',
    scope: { model: { id: null, display_name: 'Fable' }, surface: null },
  }
}

/**
 * Build a transcript row.
 * @param {object} fields - The row's fields.
 * @returns {string} The row as a line.
 */
function row(fields) {
  return `${JSON.stringify(fields)}\n`
}

test('Claude: follows the newest workspace session and the limits file', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude')
  const readClaudeUsage = createClaudeReader()

  await writeSession(configDirectory, 'older', {
    cwd: '/work/project',
    context: { tokens: 10_000, window: 1_000_000, percent: 1 },
  }, new Date('2026-11-22T08:00:00.000Z'))

  await writeSession(configDirectory, 'workspace', {
    cwd: '/work/project/packages/a',
    context: { tokens: 48_300, window: 1_000_000, percent: 5 },
  }, new Date('2026-11-22T09:00:00.000Z'))

  await writeSession(configDirectory, 'other', {}, new Date('2026-11-22T09:30:00.000Z'))
  await writeFile(path.join(configDirectory, 'statumo', 'sessions', 'broken.json'), '{')
  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-22T12:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 10 },
    { kind: 'spend_limit', percentUsed: 99 },
  ], new Date('2026-11-22T09:15:00.000Z'))

  /** The reading. */
  const usage = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.equal(usage.session.cwd, '/work/project/packages/a')
  assert.deepEqual(usage.session.context, { tokens: 48_300, window: 1_000_000, percent: 5, source: 'mod', observedAt: new Date('2026-11-22T09:00:00.000Z') })
  assert.equal(usage.session.updatedAt.toISOString(), '2026-11-22T09:00:00.000Z')
  assert.equal(usage.session.title, null)
  assert.deepEqual(usage.limits.fiveHour, { percentUsed: 40, resetsAt: new Date('2026-11-22T12:00:00.000Z'), source: 'mod', observedAt: new Date('2026-11-22T09:15:00.000Z') })
  assert.deepEqual(usage.limits.sevenDay, { percentUsed: 10, resetsAt: null, source: 'mod', observedAt: new Date('2026-11-22T09:15:00.000Z') })
  assert.equal(usage.access, 'subscription')

  /** A reading from a workspace with no Claude Code session. */
  const elsewhere = await readClaudeUsage({ configDirectory, folders: ['/work/none'] })

  assert.equal(elsewhere.session, null)
  assert.equal(elsewhere.limits.fiveHour.percentUsed, 40)
})

test('Claude: shows sessions without limits, and limits without sessions', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-partial')
  const readClaudeUsage = createClaudeReader()

  await writeSession(configDirectory, 'session', { cwd: '/work/project' })

  /** A reading before any limits. */
  const usage = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.deepEqual(usage.limits, { fiveHour: null, sevenDay: null, sevenDayFable: null })
  assert.equal(limitsObservedAt(usage.limits), null)
  assert.equal(usage.access, null)

  await fs.rm(path.join(configDirectory, 'statumo', 'sessions'), { recursive: true })
  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 12 }])

  /** A reading with limits only. */
  const limitsOnly = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.equal(limitsOnly.session, null)
  assert.equal(limitsOnly.limits.fiveHour.percentUsed, 12)
})

test('Claude: titles the session from its transcript, preferring the latest custom title', async () => {
  /** The config folder, the session's transcript, and the reader under test. */
  const configDirectory = path.join(root, 'claude-title')
  const transcriptPath = path.join(configDirectory, 'projects', '-work-project', 'session.jsonl')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the workspace session's title.
   * @returns {Promise<string | null>} The title.
   */
  const readTitle = async () => (await readClaudeUsage({ configDirectory, folders: ['/work/project'] })).session.title

  await writeSession(configDirectory, 'session', { cwd: '/work/project', transcriptPath })

  assert.equal(await readTitle(), null)

  await writeFile(transcriptPath, [
    row({ type: 'user', message: { content: 'x'.repeat(10_000) } }),
    row({ type: 'ai-title', aiTitle: 'First AI title', sessionId: 'session' }),
    row({ type: 'ai-title', aiTitle: 'Refactor\nthe\tparser\u0007 ', sessionId: 'session' }),
  ].join(''))

  assert.equal(await readTitle(), 'Refactor the parser')

  await fs.appendFile(transcriptPath, row({ type: 'custom-title', customTitle: 'My title', sessionId: 'session' }))

  assert.equal(await readTitle(), 'My title')

  await fs.appendFile(transcriptPath, [
    row({ type: 'ai-title', aiTitle: 'Later AI title', sessionId: 'session' }),
    row({ type: 'assistant', message: { content: 'mentions "custom-title" in passing' } }),
  ].join(''))

  assert.equal(await readTitle(), 'My title')

  await fs.appendFile(transcriptPath, row({ type: 'custom-title', customTitle: 'Renamed', sessionId: 'session' }))

  assert.equal(await readTitle(), 'Renamed')
})

/**
 * Build the transcript row Claude Code writes when it stops a turn at a usage limit.
 * @param {string} text - The message Claude Code shows.
 * @param {string} timestamp - When the turn stopped, as an ISO string.
 * @returns {string} The row as a line.
 */
function limitRow(text, timestamp) {
  return row({
    type: 'assistant',
    timestamp,
    error: 'rate_limit',
    apiError: 'usage_limit_reached',
    isApiErrorMessage: true,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })
}

test('Claude: shows a limit Claude Code stopped a turn at as fully used until a later turn reports limits', async () => {
  /** The config folder, the transcripts of a workspace session and of a newer session elsewhere, and the reader under test. */
  const configDirectory = path.join(root, 'claude-limit-hit')
  const workspaceTranscript = path.join(configDirectory, 'projects', '-work-project', 'workspace.jsonl')
  const otherTranscript = path.join(configDirectory, 'projects', '-elsewhere', 'other.jsonl')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage for the workspace.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  await writeSession(configDirectory, 'workspace', { cwd: '/work/project', transcriptPath: workspaceTranscript }, new Date('2026-11-22T09:00:00.000Z'))
  await writeSession(configDirectory, 'other', { cwd: '/elsewhere', transcriptPath: otherTranscript }, new Date('2026-11-22T10:00:00.000Z'))
  await writeFile(workspaceTranscript, row({ type: 'ai-title', aiTitle: 'Workspace chat' }))

  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 99, resetsAt: '2026-11-22T12:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 60, resetsAt: '2026-11-24T02:00:00.000Z' },
  ], new Date('2026-11-22T09:30:00.000Z'))

  await writeFile(otherTranscript, limitRow('You\'ve hit your Fable limit · resets Nov 24 at 9am', '2026-11-22T09:40:00.000Z'))

  assert.equal((await read()).limits.fiveHour.percentUsed, 99)

  await fs.appendFile(otherTranscript, limitRow('You\'ve hit your 5-hour limit · resets 7pm (Asia/Bangkok)', '2026-11-22T09:45:00.000Z'))

  /** A reading after the newer session stopped at the 5-hour limit. */
  const hit = await read()

  assert.equal(hit.session.title, 'Workspace chat')
  assert.deepEqual(hit.limits.fiveHour, { percentUsed: 100, resetsAt: new Date('2026-11-22T12:00:00.000Z'), source: 'transcript', observedAt: new Date('2026-11-22T09:45:00.000Z'), isInferred: true })
  assert.deepEqual([hit.limits.sevenDay.percentUsed, hit.limits.sevenDay.source, hit.limits.sevenDay.isInferred], [60, 'mod', undefined])
  assert.equal(limitsObservedAt(hit.limits).toISOString(), '2026-11-22T09:45:00.000Z')

  await writeUsageCache(configDirectory, {
    fetchedAt: '2026-11-22T09:50:00.000Z',
    utilization: {
      five_hour: { utilization: 99, resets_at: '2026-11-22T12:00:00.117683+00:00' },
      seven_day: { utilization: 61, resets_at: '2026-11-24T02:00:00.117702+00:00' },
    },
  })

  assert.equal((await read()).limits.fiveHour.percentUsed, 100, 'a usage fetch after the stop still shows the limit reached')

  await fs.appendFile(workspaceTranscript, limitRow('You\'ve hit your weekly limit · resets Nov 24 at 9am', '2026-11-22T09:55:00.000Z'))

  /** A reading after the workspace session stopped at the weekly limit. */
  const weekly = await read()

  assert.equal(weekly.limits.fiveHour.percentUsed, 100)
  assert.equal(weekly.limits.sevenDay.percentUsed, 100)
  assert.deepEqual([weekly.limits.sevenDay.source, weekly.limits.sevenDay.isInferred], ['transcript', true])
  assert.equal(limitsObservedAt(weekly.limits).toISOString(), '2026-11-22T09:55:00.000Z')

  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 2, resetsAt: '2026-11-22T15:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 62, resetsAt: '2026-11-24T02:00:00.000Z' },
  ], new Date('2026-11-22T10:05:00.000Z'))

  /** A reading after a later turn reported limits. */
  const later = await read()

  assert.equal(later.limits.fiveHour.percentUsed, 2)
  assert.equal(later.limits.sevenDay.percentUsed, 62, 'a later turn\'s limits replace the stops')
})

test('Claude: shows a five-hour stop through its stated reset when usage has an expired or missing reset', async () => {
  /** The config folder, its session transcript, and the reader under test. */
  const configDirectory = path.join(root, 'claude-limit-reset')
  const transcriptPath = path.join(configDirectory, 'projects', '-work-project', 'session.jsonl')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage for the workspace.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  await writeSession(configDirectory, 'session', { cwd: '/work/project', transcriptPath })
  await writeFile(transcriptPath, limitRow('You\'ve hit your 5-hour limit · resets 12:40am (Asia/Bangkok)', '2026-11-22T15:30:00.000Z'))
  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 96, resetsAt: '2026-11-22T14:00:00.000Z' },
  ], new Date('2026-11-22T13:00:00.000Z'))

  /** The reset later that night in Bangkok, and the expected full window. */
  const resetsAt = new Date('2026-11-22T17:40:00.000Z')
  const full = { percentUsed: 100, resetsAt, source: 'transcript', observedAt: new Date('2026-11-22T15:30:00.000Z'), isInferred: true }

  assert.deepEqual((await read()).limits.fiveHour, full, 'the expired reading should not mask the stop')

  await writeLimits(configDirectory, [{ kind: 'seven_day', percentUsed: 54 }], new Date('2026-11-22T15:35:00.000Z'))
  await writeUsageCache(configDirectory, {
    fetchedAt: '2026-11-22T15:40:00.000Z',
    utilization: {
      five_hour: { utilization: 0, resets_at: null },
      seven_day: { utilization: 55, resets_at: '2026-11-24T02:00:00.000Z' },
    },
  })

  /** The usage when the cache gives no reset, and the status bar item before and at the reset. */
  const usage = await read()
  const tool = { id: 'claude', label: 'Claude', name: 'Claude Code' }
  const settings = { warningThreshold: 25, errorThreshold: 10, timeFormat: '12h' }
  const blocked = buildItemView(tool, usage, settings, new Date('2026-11-22T17:39:59.000Z'))
  const reset = buildItemView(tool, usage, settings, resetsAt)

  assert.deepEqual(usage.limits.fiveHour, full)
  assert.equal(usage.limits.sevenDay.percentUsed, 55)
  assert.equal(blocked.isCollapsed, true)
  assert.match(blocked.label, /5-hour limit reached/)
  assert.equal(reset.isCollapsed, false)
  assert.match(reset.label, /5-hour limit 0% used/)

  await writeUsageCache(configDirectory, {
    fetchedAt: '2026-11-22T17:45:00.000Z',
    utilization: { five_hour: { utilization: 8, resets_at: '2026-11-22T22:45:00.000Z' } },
  })

  assert.equal((await read()).limits.fiveHour.percentUsed, 8, 'a fresh reading after the reset takes effect')
})

test('Claude: names the plan and access from the signed-in account in the global config file', async () => {
  /** The config folder, its global config file, and the reader under test. */
  const configDirectory = path.join(root, 'claude-plan')
  const configPath = path.join(configDirectory, '.claude.json')
  const readClaudeUsage = createClaudeReader()

  /**
   * Write Claude Code's global config file with the given account.
   * @param {object} oauthAccount - The account's fields.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeAccount = oauthAccount => writeFile(configPath, JSON.stringify({ oauthAccount }))

  /**
   * Read the usage with no workspace folders.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: [] })

  await writeSession(configDirectory, 'session', {}, new Date('2026-11-22T09:00:00.000Z'))

  assert.equal((await read()).plan, null)

  await writeAccount({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' })

  assert.equal((await read()).plan, 'Max 5x')
  assert.equal((await read()).access, null)

  await writeAccount({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' })

  assert.equal((await read()).plan, 'Ultra', 'Max 20x was renamed Ultra')

  await writeAccount({ organizationType: 'claude_max', billingType: 'stripe_subscription' })

  assert.equal((await read()).access, 'subscription')

  await writeAccount({ organizationType: 'claude_pro', organizationRateLimitTier: null })

  assert.equal((await read()).plan, 'Pro')

  await writeFile(configPath, '{')

  assert.equal((await read()).plan, 'Pro')

  await writeFile(configPath, JSON.stringify({ primaryApiKey: 'sk-test' }))

  /** A reading with an API key. */
  const apiUsage = await read()

  assert.equal(apiUsage.plan, null)
  assert.equal(apiUsage.access, 'api')

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 10 }])

  assert.equal((await read()).access, 'api')

  await writeFile(configPath, JSON.stringify({}))

  assert.equal((await read()).access, 'subscription')
})

test('Claude: shows the newer of the mod\'s limits and Claude Code\'s cached usage, and the cached Fable limit', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-cache')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage with no workspace folders.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: [] })

  await writeSession(configDirectory, 'session', {}, new Date('2026-11-22T09:00:00.000Z'))
  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-22T12:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 10, resetsAt: '2026-11-24T02:00:00.000Z' },
  ], new Date('2026-11-22T09:15:00.000Z'))

  await writeUsageCache(configDirectory, {
    fetchedAt: '2026-11-22T09:30:00.000Z',
    utilization: {
      five_hour: { utilization: 45, resets_at: '2026-11-22T12:00:00.117683+00:00' },
      seven_day: { utilization: 12, resets_at: '2026-11-24T02:00:00.117702+00:00' },
      limits: [fableEntry(3)],
    },
  })

  /** A reading whose cache is newer than the mod's limits. */
  const cacheNewer = await read()

  /** When the cache was fetched. */
  const cachedAt = new Date('2026-11-22T09:30:00.000Z')

  assert.deepEqual(cacheNewer.limits, {
    fiveHour: { percentUsed: 45, resetsAt: new Date('2026-11-22T12:00:00.117Z'), source: 'cache', observedAt: cachedAt },
    sevenDay: { percentUsed: 12, resetsAt: new Date('2026-11-24T02:00:00.117Z'), source: 'cache', observedAt: cachedAt },
    sevenDayFable: { percentUsed: 3, resetsAt: new Date('2026-11-24T02:00:00.117Z'), source: 'cache', observedAt: cachedAt },
  })

  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 41 },
    { kind: 'seven_day', percentUsed: 11 },
  ], new Date('2026-11-22T09:45:00.000Z'))

  /** A reading whose mod limits are newer than the cache. */
  const modNewer = await read()

  assert.equal(modNewer.limits.fiveHour.percentUsed, 41)
  assert.equal(modNewer.limits.sevenDay.percentUsed, 11)
  assert.equal(modNewer.limits.sevenDayFable.percentUsed, 3)
  assert.deepEqual([modNewer.limits.fiveHour.source, modNewer.limits.sevenDay.source, modNewer.limits.sevenDayFable.source], ['mod', 'mod', 'cache'])
  assert.equal(limitsObservedAt(modNewer.limits).toISOString(), '2026-11-22T09:45:00.000Z')
  assert.equal(modNewer.limits.sevenDayFable.observedAt.toISOString(), '2026-11-22T09:30:00.000Z')

  /** What the reader said of the cache. */
  const states = []

  await readClaudeUsage({
    configDirectory,
    folders: [],

    /**
     * Record what the reader said.
     * @param {object} state - What the reader saw of the cache.
     * @returns {number} The count of states recorded.
     */
    onCache: state => states.push(state),
  })

  assert.deepEqual(states, [{ cachedAt: new Date('2026-11-22T09:30:00.000Z'), activeAt: new Date('2026-11-22T09:45:00.000Z'), access: null }])
})

test('Claude: reads the cache\'s list of limits, and ignores another account\'s cache or a broken one', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-cache-list')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage with no workspace folders.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: [] })

  /** A usage cache that only has the list of limits. */
  const listOnly = {
    five_hour: null,
    limits: [
      { kind: 'session', percent: 33, resets_at: '2026-11-22T12:00:00.000000+00:00' },
      { kind: 'weekly_all', percent: 7, resets_at: '2026-11-24T02:00:00.000000+00:00' },
      fableEntry(5),
      null,
    ],
  }

  await writeSession(configDirectory, 'session', {})
  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T09:30:00.000Z', utilization: listOnly }, new Date('2026-11-22T09:30:00.000Z'))

  /** A reading from the list. */
  const fromList = await read()

  assert.equal(fromList.limits.fiveHour.percentUsed, 33)
  assert.equal(fromList.limits.sevenDay.percentUsed, 7)
  assert.equal(fromList.limits.sevenDayFable.percentUsed, 5)
  assert.equal(fromList.access, 'subscription')

  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T09:30:00.000Z', utilization: listOnly, owner: 'account-b' }, new Date('2026-11-22T09:31:00.000Z'))

  /** A reading whose cache belongs to another account. */
  const otherAccount = await read()

  assert.deepEqual(otherAccount.limits, { fiveHour: null, sevenDay: null, sevenDayFable: null })

  await writeFile(path.join(configDirectory, '.claude.json'), JSON.stringify({
    oauthAccount: { organizationType: 'claude_pro' },
    cachedUsageUtilization: { fetchedAtMs: 'soon', utilization: { limits: 'none' } },
  }), new Date('2026-11-22T09:32:00.000Z'))

  /** A reading with a broken cache. */
  const broken = await read()

  assert.deepEqual(broken.limits, { fiveHour: null, sevenDay: null, sevenDayFable: null })
  assert.equal(broken.plan, 'Pro')
})

test('Claude: tells a plan without a 5-hour limit from a 5-hour limit not read yet', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-no-five-hour')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage with no workspace folders.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: [] })

  /** An Ultra plan's cache, which reports the 5-hour window as null beside its weekly limits. */
  const ultra = {
    five_hour: null,
    seven_day: { utilization: 8, resets_at: '2026-11-24T02:00:00.000000+00:00' },
    limits: [{ kind: 'weekly_all', percent: 8, resets_at: '2026-11-24T02:00:00.000000+00:00' }, fableEntry(4)],
  }

  await writeSession(configDirectory, 'session', {}, new Date('2026-11-22T09:00:00.000Z'))
  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T09:30:00.000Z', utilization: ultra })

  /** A reading of the cache alone. */
  const fromCache = await read()

  assert.equal(fromCache.limits.fiveHour, null)
  assert.equal(fromCache.limits.noFiveHour, true)
  assert.equal(fromCache.limits.sevenDay.percentUsed, 8)

  await writeLimits(configDirectory, [{ kind: 'seven_day', percentUsed: 9 }], new Date('2026-11-22T09:45:00.000Z'))

  /** A reading whose mod limits, which only list the windows the plan has, are newer than the cache. */
  const modNewer = await read()

  assert.equal(modNewer.limits.sevenDay.percentUsed, 9)
  assert.equal(modNewer.limits.noFiveHour, true, 'the cache still says the plan has no 5-hour window')

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 3 }, { kind: 'seven_day', percentUsed: 9 }], new Date('2026-11-22T09:50:00.000Z'))

  /** A reading with a 5-hour window after all. */
  const withFiveHour = await read()

  assert.equal(withFiveHour.limits.fiveHour.percentUsed, 3)
  assert.equal(withFiveHour.limits.noFiveHour, undefined, 'a 5-hour reading wins over the plan reported without one')

  await writeUsageCache(configDirectory, {
    fetchedAt: '2026-11-22T10:00:00.000Z',
    utilization: { five_hour: { utilization: 0, resets_at: null }, seven_day: ultra.seven_day },
  })

  /** A plan with an idle 5-hour window, which reports no usage and no reset. */
  const idle = await read()

  assert.deepEqual(idle.limits.fiveHour, { percentUsed: 0, resetsAt: null, source: 'cache', observedAt: new Date('2026-11-22T10:00:00.000Z') })
  assert.equal(idle.limits.noFiveHour, undefined)

  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T10:10:00.000Z', utilization: { five_hour: null, seven_day: null, limits: [fableEntry(4)] } })

  assert.equal((await read()).limits.noFiveHour, undefined, 'a cache without a weekly reading says nothing of the plan')
})

test('Claude: shows Claude Code\'s cached usage before the mod has written anything', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-cache-only')
  const readClaudeUsage = createClaudeReader()

  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T09:30:00.000Z', utilization: { limits: [fableEntry(3)] } })

  /** A reading from the cache alone. */
  const usage = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.equal(usage.session, null)
  assert.equal(usage.limits.fiveHour, null)
  assert.equal(usage.limits.sevenDayFable.percentUsed, 3)
  assert.equal(limitsObservedAt(usage.limits), null)
  assert.equal(usage.access, 'subscription')
})

test('Claude: returns null without session or limits files, and prunes old session files', async () => {
  /** The config folder, the reader under test, and an old session file. */
  const configDirectory = path.join(root, 'claude-prune')
  const readClaudeUsage = createClaudeReader()
  const filePath = path.join(configDirectory, 'statumo', 'sessions', 'old.json')

  assert.equal(await readClaudeUsage({ configDirectory, folders: [] }), null)

  await writeSession(configDirectory, 'old', {}, new Date(Date.now() - 40 * 86_400_000))
  await writeSession(configDirectory, 'recent', {}, new Date(Date.now() - 2 * 86_400_000))

  assert.equal((await readClaudeUsage({ configDirectory, folders: [] })).session, null)

  /** How many files pruning deleted. */
  const deleted = await pruneClaudeSessions({ configDirectory, maxAgeMs: 30 * 86_400_000, now: new Date() })

  assert.equal(deleted, 1)
  await assert.rejects(fs.stat(filePath), { code: 'ENOENT' })

  await fs.rm(path.join(configDirectory, 'statumo', 'sessions', 'recent.json'))

  assert.equal(await readClaudeUsage({ configDirectory, folders: [] }), null)
})

/**
 * Write a process's status file for a session the way the Usage mod does.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @param {string} processId - The process's name.
 * @param {object} fields - The file's fields.
 * @param {Date} [modifiedAt] - The file's modified time.
 * @returns {Promise<void>} Resolves once written.
 */
function writeStatus(configDirectory, id, processId, fields, modifiedAt) {
  return writeFile(path.join(configDirectory, 'statumo', 'sessions', `${id}.status`, `${processId}.json`), JSON.stringify(fields), modifiedAt)
}

test('Claude: keeps a newer chat selected while an older one heartbeats its wait, and reads each live process\'s wait', async () => {
  /** The config folder, the reader under test, and the times the chats changed. */
  const configDirectory = path.join(root, 'claude-waiting')
  const readClaudeUsage = createClaudeReader()
  const [older, newer, heartbeat] = ['2026-11-22T08:00:00.000Z', '2026-11-22T09:00:00.000Z', '2026-11-22T09:30:00.000Z'].map(time => new Date(time))

  await writeSession(configDirectory, 'older', { cwd: '/work/project', activity: 'idle', chatAt: older.getTime() }, older)
  await writeSession(configDirectory, 'newer', { cwd: '/work/project', activity: 'idle', chatAt: newer.getTime() }, newer)
  await writeStatus(configDirectory, 'older', 'p1', { waiting: 'approval', statusAt: heartbeat.getTime() }, heartbeat)
  await writeStatus(configDirectory, 'newer', 'p2', { waiting: 'mystery', statusAt: newer.getTime() })
  await writeStatus(configDirectory, 'newer', 'p3', { waiting: null, statusAt: newer.getTime(), isEnded: true })
  await writeFile(path.join(configDirectory, 'statumo', 'sessions', 'newer.status', 'broken.json'), '{')

  /** The reading. */
  const usage = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.equal(usage.session.updatedAt.toISOString(), newer.toISOString())
  assert.deepEqual(usage.session.statuses, [{ waiting: 'other', statusAt: newer }])
})

test('Claude: dates a chat by the mod\'s chat time, or by its file for an older mod, and reads no statuses then', async () => {
  /** The config folder, the reader under test, and when the files changed. */
  const configDirectory = path.join(root, 'claude-chat-time')
  const readClaudeUsage = createClaudeReader()
  const modifiedAt = new Date('2026-11-22T09:00:00.000Z')

  await writeSession(configDirectory, 'old-mod', { cwd: '/work/project', activity: 'working' }, modifiedAt)

  /** The reading of an older mod's file. */
  const oldMod = await readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  assert.equal(oldMod.session.updatedAt.toISOString(), modifiedAt.toISOString())
  assert.equal(oldMod.session.activity, 'working')
  assert.deepEqual(oldMod.session.statuses, [])

  await writeSession(configDirectory, 'old-mod', { cwd: '/work/project', activity: 'idle', chatAt: '2026-11-22T08:30:00.000Z' }, new Date('2026-11-22T09:10:00.000Z'))

  assert.equal((await readClaudeUsage({ configDirectory, folders: ['/work/project'] })).session.updatedAt.toISOString(), '2026-11-22T08:30:00.000Z')
})

test('Claude: prunes status files a day old, and status folders left empty', async () => {
  /** The config folder, and a status folder with a dead and a live process. */
  const configDirectory = path.join(root, 'claude-prune-status')
  const folder = path.join(configDirectory, 'statumo', 'sessions', 'chat.status')

  await writeSession(configDirectory, 'chat', {}, new Date())
  await writeStatus(configDirectory, 'chat', 'dead', { waiting: null, statusAt: 0 }, new Date(Date.now() - 2 * 86_400_000))
  await writeStatus(configDirectory, 'chat', 'live', { waiting: null, statusAt: Date.now() })
  await writeStatus(configDirectory, 'gone', 'dead', { waiting: 'input', statusAt: 0 }, new Date(Date.now() - 2 * 86_400_000))

  assert.equal(await pruneClaudeSessions({ configDirectory, maxAgeMs: 30 * 86_400_000, now: new Date() }), 2)
  assert.deepEqual(await fs.readdir(folder), ['live.json'])
  await assert.rejects(fs.stat(path.join(configDirectory, 'statumo', 'sessions', 'gone.status')), { code: 'ENOENT' })
})

/**
 * Whether file permissions can make a file unreadable here: not on Windows, and not as root, who can read any file.
 * @type {boolean}
 */
const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0

test('Claude: folding transcript rows one at a time gives the same scan as folding them together', () => {
  /** Transcript rows that cover each kind of row the fold reads. */
  const lines = [
    row({ type: 'ai-title', aiTitle: 'First AI title' }),
    row({ type: 'user', message: { content: 'hello' } }),
    limitRow('You\'ve hit your 5-hour limit · resets 12:40am (Asia/Bangkok)', '2026-11-22T15:30:00.000Z'),
    row({ type: 'custom-title', customTitle: 'My title' }),
    limitRow('You\'ve hit your weekly limit', '2026-11-22T16:00:00.000Z'),
    row({ type: 'ai-title', aiTitle: 'Later AI title' }),
  ].map(line => line.trimEnd())
  assert.deepEqual(lines.reduce((scan, line) => foldTranscript([line], scan), emptyScan), foldTranscript(lines, emptyScan))
})

test('Claude: a session, limits, transcript, or account file that can\'t be read keeps its last value, and the rest still reads', { skip: !canDenyRead }, async () => {
  /** The config folder, its files, and the reader under test. */
  const configDirectory = path.join(root, 'claude-unreadable')
  const transcriptPath = path.join(configDirectory, 'projects', '-work-project', 'session.jsonl')
  const sessionsFolder = path.join(configDirectory, 'statumo', 'sessions')
  const limitsPath = path.join(configDirectory, 'statumo', 'limits.json')
  const accountPath = path.join(configDirectory, '.claude.json')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage for the workspace.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  await writeSession(configDirectory, 'session', { cwd: '/work/project', transcriptPath, context: { tokens: 10_000, window: 1_000_000, percent: 1 } })
  await writeFile(transcriptPath, row({ type: 'ai-title', aiTitle: 'First title' }))
  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-22T12:00:00.000Z' }], new Date('2026-11-22T09:00:00.000Z'))
  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T08:00:00.000Z', utilization: { seven_day_fable: null, limits: [fableEntry(30)] } })

  /** The first reading. */
  const usage = await read()

  assert.equal(usage.session.title, 'First title')
  assert.equal(usage.limits.fiveHour.percentUsed, 40)
  assert.equal(usage.limits.sevenDayFable.percentUsed, 30)
  assert.equal(usage.plan, 'Max')

  // Each file changes, and then can't be read.
  await fs.appendFile(transcriptPath, row({ type: 'ai-title', aiTitle: 'Second title' }))
  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 60, resetsAt: '2026-11-22T12:00:00.000Z' }], new Date('2026-11-22T10:00:00.000Z'))
  await writeUsageCache(configDirectory, { fetchedAt: '2026-11-22T10:00:00.000Z', utilization: { seven_day_fable: null, limits: [fableEntry(50)] } })
  await writeSession(configDirectory, 'session', { cwd: '/work/project', transcriptPath, context: { tokens: 20_000, window: 1_000_000, percent: 2 } })

  for (const filePath of [transcriptPath, limitsPath, accountPath, sessionsFolder]) await fs.chmod(filePath, 0o000)

  /** The reading while none of them can be read. */
  let kept

  try {
    kept = await read()
  } finally {
    for (const filePath of [transcriptPath, limitsPath, accountPath]) await fs.chmod(filePath, 0o600)

    await fs.chmod(sessionsFolder, 0o700)
  }

  assert.equal(kept.session.title, 'First title')
  assert.equal(kept.session.context.tokens, 10_000)
  assert.equal(kept.limits.fiveHour.percentUsed, 40)
  assert.equal(kept.limits.fiveHour.isKept, true)
  assert.equal(kept.limits.sevenDayFable.percentUsed, 30)
  assert.equal(kept.limits.sevenDayFable.isKept, true)
  assert.equal(kept.plan, 'Max')
  assert.deepEqual(readClaudeUsage.failures(), { sessions: 'unreadable', statuses: 'unreadable', limits: 'unreadable', account: 'unreadable', usageCache: null, transcripts: 'unreadable' })

  // A kept limit past its reset shows as not reported, not as 0%.
  assert.equal(shownLimit(kept.limits.fiveHour, 'fiveHour', new Date('2026-11-22T12:00:01.000Z')), null)

  /** The reading once they can be read again, though their modified times didn't change. */
  const recovered = await read()

  assert.equal(recovered.session.title, 'Second title')
  assert.equal(recovered.session.context.tokens, 20_000)
  assert.equal(recovered.limits.fiveHour.percentUsed, 60)
  assert.equal(recovered.limits.fiveHour.isKept, undefined)
  assert.equal(recovered.limits.sevenDayFable.percentUsed, 50)
  assert.deepEqual(Object.values(readClaudeUsage.failures()), [null, null, null, null, null, null])

  await fs.rm(limitsPath)

  assert.equal((await read()).limits.fiveHour, null)
})

test('Claude: a usage cache whose shape changed keeps the last cache for the same account, with the other fields read fresh', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-cache-shape')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage for the workspace.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  /**
   * Write the config file with an account, a plan, and a usage cache.
   * @param {object} options - What the file holds.
   * @param {any} options.utilization - The usage cache's `utilization` value.
   * @param {string} [options.account] - The signed-in account, which also owns the cache.
   * @param {string} [options.type] - The account's organization type.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeAccount = ({ utilization, account = 'account-a', type = 'claude_max' }) => writeFile(path.join(configDirectory, '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: account, organizationType: type },
    cachedUsageUtilization: { fetchedAtMs: Date.parse('2026-11-22T08:00:00.000Z'), accountUuid: account, utilization },
  }))

  await writeAccount({ utilization: { five_hour: { utilization: 30, resets_at: '2026-11-22T12:00:00.000Z' }, seven_day: null } })

  assert.equal((await read()).limits.fiveHour.percentUsed, 30)

  await writeAccount({ utilization: { session_window: { percent: 50 } }, type: 'claude_pro' })

  /** The reading after the cache changed shape. */
  const changed = await read()

  assert.equal(changed.plan, 'Pro')
  assert.equal(changed.limits.fiveHour.percentUsed, 30)
  assert.equal(changed.limits.fiveHour.isKept, true)
  assert.equal(changed.limits.fiveHour.observedAt.toISOString(), '2026-11-22T08:00:00.000Z')
  assert.equal(readClaudeUsage.failures().usageCache, 'invalidResponse')
  assert.equal(readClaudeUsage.failures().account, null)

  // A window that's an object without `utilization` changed shape too.
  await writeAccount({ utilization: { five_hour: { percent: 50 }, seven_day: null } })

  assert.equal((await read()).limits.fiveHour.percentUsed, 30)
  assert.equal(readClaudeUsage.failures().usageCache, 'invalidResponse')

  // Another account's cache is never kept for this one.
  await writeAccount({ utilization: { session_window: { percent: 50 } }, account: 'account-b' })

  assert.equal(await read(), null)

  // A null record is an empty reading.
  await writeAccount({ utilization: null })

  assert.equal(await read(), null)
  assert.equal(readClaudeUsage.failures().usageCache, null)
})

test('Claude: names the source of each limit, taking the newer of the mod and the cache, the mod on a tie, and by time, not by which was written last', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-sources')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage with no workspace folders, and name the source of each limit.
   * @returns {Promise<string[]>} The sources of the 5-hour, weekly and Fable limits.
   */
  const sources = async () => {
    /** The usage. */
    const { limits } = await readClaudeUsage({ configDirectory, folders: [] })

    return [limits.fiveHour?.source, limits.sevenDay?.source, limits.sevenDayFable?.source]
  }

  /**
   * Write the cache, fetched at a time.
   * @param {string} fetchedAt - When it was fetched.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeCache = fetchedAt => writeUsageCache(configDirectory, { fetchedAt, utilization: { five_hour: { utilization: 20, resets_at: null }, seven_day: { utilization: 5, resets_at: null }, limits: [fableEntry(2)] } })

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 10 }, { kind: 'seven_day', percentUsed: 4 }], new Date('2026-11-22T09:00:00.000Z'))
  await writeCache('2026-11-22T08:00:00.000Z')

  assert.deepEqual(await sources(), ['mod', 'mod', 'cache'], 'an older cache')

  await writeCache('2026-11-22T10:00:00.000Z')

  assert.deepEqual(await sources(), ['cache', 'cache', 'cache'], 'a newer cache')

  await writeCache('2026-11-22T09:00:00.000Z')

  assert.deepEqual(await sources(), ['mod', 'mod', 'cache'], 'a tie')

  await writeCache('2026-11-22T11:00:00.000Z')
  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 12 }, { kind: 'seven_day', percentUsed: 4 }], new Date('2026-11-22T10:30:00.000Z'))

  assert.deepEqual(await sources(), ['cache', 'cache', 'cache'], 'a mod file written after the cache, with an older time')

  /** The reading's observed times before a read that fails. */
  const { limits: before } = await readClaudeUsage({ configDirectory, folders: [] })

  await writeFile(path.join(configDirectory, '.claude.json'), '{', new Date('2026-11-22T12:00:00.000Z'))

  /** The reading after the config file broke, which keeps the cache's limits. */
  const { limits: after } = await readClaudeUsage({ configDirectory, folders: [] })
  assert.deepEqual([after.fiveHour.observedAt, after.sevenDayFable.observedAt, after.fiveHour.isKept], [before.fiveHour.observedAt, before.sevenDayFable.observedAt, true])
})

/**
 * Leave out how long an input's last read took, which depends on the order the reads run in.
 * @param {import('../../src/usage/sources.js').SourceState} state - The input's state.
 * @returns {object} The state without `durationMs`.
 */
function withoutDuration(state) {
  /** A copy of the state. */
  const copy = { ...state }

  delete copy.durationMs

  return copy
}

test('Claude: lists each input\'s last attempt, how long it took, success, reading and failure, keeping the last reading\'s time through a read that gives nothing', async () => {
  /** The config folder, and the clock of the reader under test, which moves a millisecond with each look. */
  const configDirectory = path.join(root, 'claude-input-sources')
  let tick = 0

  /** The reader under test. */
  const readClaudeUsage = createClaudeReader({
    /**
     * Move the clock on by a millisecond, and read it.
     * @returns {number} The clock's reading.
     */
    clock: () => tick++,
  })

  /** The times of two reads. */
  const firstAt = new Date('2026-11-22T09:00:00.000Z')
  const secondAt = new Date('2026-11-22T09:05:00.000Z')

  assert.deepEqual(readClaudeUsage.sources().map(state => state.id), ['sessions', 'statuses', 'limits', 'account', 'usageCache', 'transcripts'])
  assert.ok(readClaudeUsage.sources().every(state => state.attemptedAt === null))

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 10 }], new Date('2026-11-22T08:00:00.000Z'))
  await readClaudeUsage({ configDirectory, folders: [], now: firstAt })

  /** The limits file after a read that gave a reading. */
  const read = readClaudeUsage.sources().find(state => state.id === 'limits')

  assert.ok(readClaudeUsage.sources().filter(state => state.attemptedAt).every(state => state.durationMs > 0))
  assert.deepEqual(withoutDuration(read), { id: 'limits', attemptedAt: firstAt, succeededAt: firstAt, readingAt: firstAt, reason: null })
  assert.equal(readClaudeUsage.modWrittenAt().toISOString(), '2026-11-22T08:00:00.000Z')

  // A gateway account's file lists only kinds Statumo doesn't know, which reads as empty.
  await writeLimits(configDirectory, [{ kind: 'spend_limit', percentUsed: 5 }], new Date('2026-11-22T09:04:00.000Z'))
  await readClaudeUsage({ configDirectory, folders: [], now: secondAt })

  assert.deepEqual(withoutDuration(readClaudeUsage.sources().find(state => state.id === 'limits')), { id: 'limits', attemptedAt: secondAt, succeededAt: secondAt, readingAt: firstAt, reason: null })

  await writeLimits(configDirectory, [{ kind: 'five_hour', used: 50 }], new Date('2026-11-22T09:06:00.000Z'))
  await readClaudeUsage({ configDirectory, folders: [], now: new Date('2026-11-22T09:10:00.000Z') })

  assert.deepEqual(withoutDuration(readClaudeUsage.sources().find(state => state.id === 'limits')), { id: 'limits', attemptedAt: new Date('2026-11-22T09:10:00.000Z'), succeededAt: secondAt, readingAt: firstAt, reason: 'invalidResponse' })
})

test('Claude: a limits entry of a known kind without a percentage keeps the last limits, while unknown kinds read as empty', async () => {
  /** The config folder, and the reader under test. */
  const configDirectory = path.join(root, 'claude-limits-shape')
  const readClaudeUsage = createClaudeReader()

  /**
   * Read the usage for the workspace.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage | null>} The usage.
   */
  const read = () => readClaudeUsage({ configDirectory, folders: ['/work/project'] })

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 40 }, { kind: 'seven_day', percentUsed: 10 }], new Date('2026-11-22T09:00:00.000Z'))

  assert.equal((await read()).limits.fiveHour.percentUsed, 40)

  await writeLimits(configDirectory, [{ kind: 'five_hour', used: 50 }, { kind: 'seven_day', percentUsed: 12 }], new Date('2026-11-22T10:00:00.000Z'))

  /** The reading after the file changed shape. */
  const changed = await read()

  assert.deepEqual([changed.limits.fiveHour.percentUsed, changed.limits.sevenDay.percentUsed], [40, 10])
  assert.equal(changed.limits.fiveHour.isKept, true)
  assert.equal(limitsObservedAt(changed.limits).toISOString(), '2026-11-22T09:00:00.000Z')
  assert.equal(readClaudeUsage.failures().limits, 'invalidResponse')

  await writeLimits(configDirectory, [{ kind: 'spend_limit', percentUsed: 5 }], new Date('2026-11-22T11:00:00.000Z'))

  assert.equal(await read(), null)
  assert.equal(readClaudeUsage.failures().limits, null)
})

/**
 * The formats a build reads in the first version of a change to the mod's files: format 2 is new,
 * and the mod it ships still writes 1.
 * @type {import('../../src/files/formats.js').FileFormats}
 */
const teaching = { write: 1, oldest: 1, newest: 2 }

/**
 * The formats a build reads once the mod writes format 2, two formats after the files without one.
 * @type {import('../../src/files/formats.js').FileFormats}
 */
const switched = { write: 2, oldest: 1, newest: 2 }

test('Claude: the mod\'s files are read in the current and the previous format, with an added field, and in a format a reader was taught early', async () => {
  /** The config folder, a session's status file, and a time a minute ago. */
  const configDirectory = path.join(root, 'claude-formats-current')
  const statusPath = path.join(configDirectory, 'statumo', 'sessions', 'session-a.status', 'process-a.json')
  const minuteAgo = new Date(Date.now() - 60_000)

  assert.deepEqual(modFileFormats, { write: 1, oldest: 0, newest: 1 })

  for (const [version, formats] of [[undefined, modFileFormats], [1, modFileFormats], [1, teaching], [2, teaching]]) {
    await writeSession(configDirectory, 'session-a', { version, cwd: '/work/project', activity: 'idle', added: 'field' }, minuteAgo)
    await writeFile(statusPath, JSON.stringify({ version, waiting: 'input', statusAt: minuteAgo.getTime(), added: 'field' }))
    await writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ version, rateLimits: [{ kind: 'five_hour', percentUsed: 30 }], added: 'field' }))

    /** Fresh readers in these formats. */
    const readSessions = createSessionReader(formats)
    const readStatuses = createStatusReader(formats)
    const readLimits = createLimitsReader(formats)

    assert.equal((await readSessions(configDirectory))[0]?.cwd, '/work/project', `session, version ${version}`)
    assert.equal(readSessions.reason(), null)
    assert.equal((await readStatuses(configDirectory, 'session-a'))[0]?.waiting, 'input', `status, version ${version}`)
    assert.equal(readStatuses.reason(), null)
    assert.equal((await readLimits(configDirectory))?.limits.fiveHour.percentUsed, 30, `limits, version ${version}`)
    assert.equal(readLimits.reason(), null)
  }
})

test('Claude: a mod file in a newer format is skipped with newerFormat, keeping its last value, and one two formats back with olderFormat', async () => {
  /** The config folder, the session's status file, and readers in the current formats and in a build after the mod switched. */
  const configDirectory = path.join(root, 'claude-formats-other')
  const statusPath = path.join(configDirectory, 'statumo', 'sessions', 'session-b.status', 'process-b.json')
  const readSessions = createSessionReader()
  const readStatuses = createStatusReader()
  const readLimits = createLimitsReader()

  await writeSession(configDirectory, 'session-b', { version: 1, cwd: '/work/project', activity: 'working' }, new Date(Date.now() - 2_000))
  await writeFile(statusPath, JSON.stringify({ version: 1, waiting: 'approval', statusAt: Date.now() }), new Date(Date.now() - 2_000))
  await writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ version: 1, rateLimits: [{ kind: 'five_hour', percentUsed: 30 }] }), new Date(Date.now() - 2_000))
  await readSessions(configDirectory)
  await readStatuses(configDirectory, 'session-b')
  await readLimits(configDirectory)

  await writeSession(configDirectory, 'session-b', { version: 2, cwd: '/work/renamed' })
  await writeFile(statusPath, JSON.stringify({ version: 2, waiting: null, statusAt: Date.now() }))
  await writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ version: 2, rateLimits: [{ kind: 'five_hour', percentUsed: 80 }] }))

  /** The last limits, kept after the file moved to a newer format. */
  const limits = await readLimits(configDirectory)

  assert.equal((await readSessions(configDirectory))[0].cwd, '/work/project')
  assert.equal(readSessions.reason(), 'newerFormat')
  assert.equal((await readStatuses(configDirectory, 'session-b'))[0].waiting, 'approval')
  assert.equal(readStatuses.reason(), 'newerFormat')
  assert.equal(limits.limits.fiveHour.percentUsed, 30)
  assert.equal(limits.limits.fiveHour.isKept, true)
  assert.equal(readLimits.reason(), 'newerFormat')

  // A build after the mod switched to format 2 skips a file from before versions, two formats back.
  await writeSession(configDirectory, 'session-b', { cwd: '/work/project' })
  await writeFile(statusPath, JSON.stringify({ waiting: null, statusAt: Date.now() }))
  await writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ rateLimits: [{ kind: 'five_hour', percentUsed: 80 }] }))

  /** Readers in the switched build. */
  const laterSessions = createSessionReader(switched)
  const laterStatuses = createStatusReader(switched)
  const laterLimits = createLimitsReader(switched)

  assert.deepEqual(await laterSessions(configDirectory), [])
  assert.equal(laterSessions.reason(), 'olderFormat')
  assert.deepEqual(await laterStatuses(configDirectory, 'session-b'), [])
  assert.equal(laterStatuses.reason(), 'olderFormat')
  assert.equal(await laterLimits(configDirectory), null)
  assert.equal(laterLimits.reason(), 'olderFormat')
})

test('Claude: a session or status file in a newer format counts only for a live session, judged by when it changed', async () => {
  /** The config folder, an ended session's file, a time an hour ago, and the reader. */
  const configDirectory = path.join(root, 'claude-formats-ended')
  const hourAgo = new Date(Date.now() - 3_600_000)
  const statusPath = path.join(configDirectory, 'statumo', 'sessions', 'session-c.status', 'process-c.json')
  const readSessions = createSessionReader()
  const readStatuses = createStatusReader()

  await writeSession(configDirectory, 'session-c', { version: 2, activity: 'idle' }, hourAgo)
  await writeFile(statusPath, JSON.stringify({ version: 2, waiting: null, statusAt: hourAgo.getTime() }), hourAgo)

  assert.deepEqual(await readSessions(configDirectory), [])
  assert.equal(readSessions.reason(), null)
  assert.deepEqual(await readStatuses(configDirectory, 'session-c'), [])
  assert.equal(readStatuses.reason(), null)

  // An idle session still open confirms its status every minute, so its status file shows it's live.
  await writeFile(statusPath, JSON.stringify({ version: 2, waiting: null, statusAt: Date.now() }))

  assert.deepEqual(await readSessions(configDirectory), [])
  assert.equal(readSessions.reason(), 'newerFormat')
  assert.deepEqual(await readStatuses(configDirectory, 'session-c'), [])
  assert.equal(readStatuses.reason(), 'newerFormat')

  // The same files, read four minutes later, are past the cut-offs.
  await readSessions(configDirectory, new Date(Date.now() + 4 * 60_000))
  assert.equal(readSessions.reason(), null)
})

/**
 * Write Claude Code's global config file with only a signed-in account, or with none, as after a sign-out.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string | null} accountUuid - The account's ID, or null for no account.
 * @returns {Promise<void>} Resolves once written.
 */
function writeAccount(configDirectory, accountUuid) {
  return writeFile(path.join(configDirectory, '.claude.json'), JSON.stringify(accountUuid ? { oauthAccount: { accountUuid, organizationType: 'claude_max' } } : { numStartups: 3 }))
}

/**
 * Make a stand-in for Statumo's global state, kept in a map.
 * @returns {{ values: Map<string, unknown>, get: (key: string) => unknown, update: (key: string, value: unknown) => Promise<void> }} The stand-in.
 */
function memoryGlobalState() {
  /** The stored values. */
  const values = new Map()

  return {
    values,

    /**
     * Read a value.
     * @param {string} key - Its key.
     * @returns {unknown} The value.
     */
    get: key => values.get(key),

    /**
     * Store a value.
     * @param {string} key - Its key.
     * @param {unknown} value - The value.
     * @returns {Promise<void>} Resolves at once.
     */
    update: async (key, value) => {
      values.set(key, value)
    },
  }
}

/**
 * Give a time on the fixtures' day.
 * @param {string} time - The time of day, in UTC, such as `09:30`.
 * @returns {Date} The time.
 */
function at(time) {
  return new Date(`2026-11-22T${time}:00.000Z`)
}

test('Claude: after a sign-in change, ignores limits.json until the mod rewrites it, and the limit stops from before, in a window that opens later too', async () => {
  /** The config folder, the session's transcript, the global state the windows share, and the first window's reader. */
  const configDirectory = path.join(root, 'claude-sign-in-change')
  const transcriptPath = path.join(configDirectory, 'projects', '-work-project', 'session.jsonl')
  const globalState = memoryGlobalState()
  const readClaudeUsage = createClaudeReader({ signInStore: createClaudeSignInStore({ globalState, machineId: 'machine-1' }) })

  /**
   * Read the usage for the workspace.
   * @param {Date} now - When the read runs.
   * @param {typeof readClaudeUsage} [reader] - The window's reader.
   * @returns {Promise<import('../../src/usage/model.js').ToolUsage>} The usage.
   */
  const read = (now, reader = readClaudeUsage) => reader({ configDirectory, folders: ['/work/project'], now })

  /**
   * Give when the reader last noticed a sign-in change, from its account input.
   * @param {typeof readClaudeUsage} [reader] - The window's reader.
   * @returns {Date | undefined} The time.
   */
  const changedAt = (reader = readClaudeUsage) => reader.sources().find(state => state.id === 'account').signInChangedAt

  await writeAccount(configDirectory, 'account-a')
  await writeSession(configDirectory, 'session', { cwd: '/work/project', transcriptPath }, at('09:00'))
  await writeLimits(configDirectory, [
    { kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-22T12:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 97, resetsAt: '2026-11-24T02:00:00.000Z' },
  ], at('09:10'))

  await writeFile(transcriptPath, limitRow('You\'ve hit your weekly limit · resets Nov 24 at 9am', '2026-11-22T09:20:00.000Z'))

  /** The first reading, for account A. */
  const before = await read(at('09:30'))

  assert.deepEqual([before.limits.fiveHour.percentUsed, before.limits.sevenDay.percentUsed, before.limits.sevenDay.isInferred], [40, 100, true])
  assert.equal(changedAt(), undefined, 'the first start records the account and no change')

  await writeAccount(configDirectory, 'account-b')

  /** The reading once account B signed in. */
  const after = await read(at('09:40'))

  assert.deepEqual([after.limits.fiveHour, after.limits.sevenDay], [null, null], 'account A\'s limits and its stop show under account B at 100% no more')
  assert.deepEqual(changedAt(), at('09:40'))
  assert.ok(!JSON.stringify([...globalState.values]).includes('account-'), 'global state keeps a fingerprint, never the account ID')

  /** A window that opens after the change. */
  const later = createClaudeReader({ signInStore: createClaudeSignInStore({ globalState, machineId: 'machine-1' }) })

  assert.deepEqual(Object.values((await read(at('09:45'), later)).limits).filter(Boolean), [], 'a window that opens later ignores them too')
  assert.deepEqual(changedAt(later), at('09:40'))

  await writeFile(path.join(configDirectory, 'statumo', 'limits.json'), '{not json', at('09:50'))

  assert.equal((await read(at('09:51'))).limits.fiveHour, null, 'a rewrite that can\'t be read stays ignored, judged by the reading it returns')

  await writeLimits(configDirectory, [{ kind: 'five_hour', percentUsed: 5, resetsAt: '2026-11-22T14:50:00.000Z' }], at('09:55'))

  /** The reading once the mod rewrote the limits for account B. */
  const rewritten = await read(at('09:56'))

  assert.deepEqual([rewritten.limits.fiveHour.percentUsed, rewritten.limits.sevenDay], [5, null], 'the mod\'s rewrite shows, without the stop from before the change')

  await writeAccount(configDirectory, null)

  /** The reading after a sign-out. */
  const signedOut = await read(at('10:10'))

  assert.equal(signedOut?.limits.fiveHour ?? null, null, 'a sign-out is a change too')
  assert.deepEqual(changedAt(), at('10:10'))
})

test('Claude: the first start and a switch of config folder record no sign-in change, and two machines keep their own', async () => {
  /** Two config folders, each signed in to its own account, and the global state two machines share. */
  const firstFolder = path.join(root, 'claude-sign-in-first')
  const secondFolder = path.join(root, 'claude-sign-in-second')
  const globalState = memoryGlobalState()

  await writeAccount(firstFolder, 'account-a')
  await writeAccount(secondFolder, 'account-b')
  await writeLimits(firstFolder, [{ kind: 'five_hour', percentUsed: 40 }], at('09:00'))
  await writeLimits(secondFolder, [{ kind: 'five_hour', percentUsed: 50 }], at('09:00'))

  /** A remote window on each of two machines, of the same kind. */
  const machineOne = createClaudeReader({ signInStore: createClaudeSignInStore({ globalState, machineId: 'machine-1' }) })
  const machineTwo = createClaudeReader({ signInStore: createClaudeSignInStore({ globalState, machineId: 'machine-2' }) })

  /**
   * Read the 5-hour limit in a config folder.
   * @param {typeof machineOne} reader - The window's reader.
   * @param {string} configDirectory - The config folder.
   * @param {Date} now - When the read runs.
   * @returns {Promise<number | null>} The percent used, or null when it's not shown.
   */
  const fiveHour = async (reader, configDirectory, now) => (await reader({ configDirectory, folders: [], now }))?.limits.fiveHour?.percentUsed ?? null

  assert.equal(await fiveHour(machineOne, firstFolder, at('09:30')), 40)
  assert.equal(await fiveHour(machineOne, secondFolder, at('09:31')), 50, 'switching statumo.claude.configDirectoryOverride isn\'t a change')
  assert.equal(await fiveHour(machineOne, firstFolder, at('09:32')), 40)

  await writeAccount(firstFolder, 'account-c')

  assert.equal(await fiveHour(machineOne, firstFolder, at('09:40')), null)
  assert.equal(await fiveHour(machineTwo, firstFolder, at('09:41')), 40, 'another machine starts with nothing stored, which is no change')
  assert.equal(machineTwo.sources().find(state => state.id === 'account').signInChangedAt, undefined)
})
