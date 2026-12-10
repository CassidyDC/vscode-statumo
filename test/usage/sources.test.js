/**
 * Input source tests.
 * @file Check that each input keeps its last attempt, how long it took, success, reading and failure, that each tool lists its inputs with its controllers', and that a Claude Code too old for the Usage mod marks the mod's inputs.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { isModUnsupported, minimumClaudeVersion, newestCheckedClaudeVersion, compareVersions } from '../../src/mod/plan.js'
import { newestCheckedCodexVersion } from '../../src/providers/codex/app-server.js'
import { minimumAgyVersion, newestCheckedAgyVersion } from '../../src/providers/gemini/cli.js'
import { createTools } from '../../src/providers/index.js'
import { createSourceTracker, timeRead } from '../../src/usage/sources.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-sources-'))

after(() => fs.rm(root, { recursive: true, force: true }))

test('keeps each input\'s last attempt, how long it took, success, reading and failure, and lists inputs not tried yet', () => {
  /** The tracker under test, and three times. */
  const tracker = createSourceTracker(['first', 'second'])
  const [one, two, three] = [1, 2, 3].map(minute => new Date(Date.UTC(2026, 11, 11, 9, minute)))

  tracker.record('first', one, { hasReading: true, durationMs: 12 })
  tracker.record('first', two, { durationMs: 4 })

  assert.deepEqual(tracker.list(), [
    { id: 'first', attemptedAt: two, durationMs: 4, succeededAt: two, readingAt: one, reason: null },
    { id: 'second', attemptedAt: null, durationMs: null, succeededAt: null, readingAt: null, reason: null },
  ])

  tracker.record('first', three, { reason: 'timeout', hasReading: true })

  assert.deepEqual(tracker.list()[0], { id: 'first', attemptedAt: three, durationMs: null, succeededAt: two, readingAt: one, reason: 'timeout' })

  // A copy changes nothing the tracker keeps.
  tracker.list()[0].reason = null

  assert.equal(tracker.list()[0].reason, 'timeout')
})

test('times a read on the clock it\'s given', async () => {
  /** A clock that the read moves on by 25 milliseconds. */
  let clock = 100

  /** What the read gave, and how long it took. */
  const timed = await timeRead(async () => {
    clock += 25
    return 'value'
  }, () => clock)

  assert.deepEqual(timed, { value: 'value', durationMs: 25 })
  assert.ok((await timeRead(async () => null)).durationMs >= 0)
})

test('a Claude Code older than the mod\'s minimum counts against the mod only until the mod writes a file after the version was read', () => {
  /** When the version was read, and a version too old and one that's supported. */
  const readAt = new Date('2026-12-11T09:00:00.000Z')
  const old = { version: '2.1.325', readAt }

  assert.equal(isModUnsupported(old, null), true)
  assert.equal(isModUnsupported(old, new Date('2026-12-11T08:59:00.000Z')), true)
  assert.equal(isModUnsupported(old, readAt), true)
  assert.equal(isModUnsupported(old, new Date('2026-12-11T09:01:00.000Z')), false)
  assert.equal(isModUnsupported({ version: minimumClaudeVersion, readAt }, null), false)
  assert.equal(isModUnsupported(null, null), false)
})

test('keeps the newest version checked with each provider no older than its minimum', () => {
  assert.ok(compareVersions(newestCheckedClaudeVersion, minimumClaudeVersion) >= 0)
  assert.ok(compareVersions(newestCheckedAgyVersion, minimumAgyVersion) >= 0)
  assert.match(newestCheckedCodexVersion, /^\d+\.\d+\.\d+/)
})

test('the Claude tool lists its reader\'s inputs, with the mod\'s as unsupportedVersion while the version Statumo found is too old and the mod hasn\'t written since, then its fetches\'', async () => {
  /** The config folder, the settings, the version Statumo found, and what the fetches list. */
  const configDirectory = path.join(root, 'claude')
  const settings = { claudeProfile: { configDirectory, usesConfigDirVariable: true } }
  let found = { version: '2.1.325', readAt: new Date('2026-12-11T09:00:00.000Z') }
  const fetchInput = { id: 'usageFetch', attemptedAt: null, succeededAt: null, readingAt: null, reason: null, isOff: false }

  /** The Claude tool. */
  const claude = createTools({
    /**
     * Give the version Statumo found.
     * @returns {{ version: string, readAt: Date }} The version.
     */
    savedClaudeVersion: () => found,
    controllerSources: {
      /**
       * List the fetches' one input.
       * @returns {object[]} The input.
       */
      claude: () => [fetchInput],
    },
  }).find(tool => tool.id === 'claude')

  /**
   * Read the usage, then name each input with its reason, and the version when it has one.
   * @returns {Promise<Array<Array<string | null | undefined>>>} Each input's name, reason, and version.
   */
  const reasons = async () => {
    await claude.read(settings, [], new Date())
    return claude.sources(settings).map(state => [state.id, state.reason, state.version])
  }

  /**
   * Write the mod's limits file, modified at a time.
   * @param {Date} modifiedAt - When it was written.
   * @returns {Promise<void>} Resolves once written.
   */
  const writeLimits = async modifiedAt => {
    /** The file. */
    const filePath = path.join(configDirectory, 'statumo', 'limits.json')

    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, JSON.stringify({ rateLimits: [{ kind: 'five_hour', percentUsed: 10 }] }))
    await fs.utimes(filePath, modifiedAt, modifiedAt)
  }

  assert.deepEqual(await reasons(), [
    ['sessions', 'unsupportedVersion', '2.1.325'],
    ['statuses', 'unsupportedVersion', '2.1.325'],
    ['limits', 'unsupportedVersion', '2.1.325'],
    ['account', null, undefined],
    ['usageCache', null, undefined],
    ['transcripts', null, undefined],
    ['usageFetch', null, undefined],
  ])

  await writeLimits(new Date('2026-12-11T08:00:00.000Z'))

  assert.equal((await reasons())[2][1], 'unsupportedVersion', 'a file the mod wrote before the version was read')

  await writeLimits(new Date('2026-12-11T09:30:00.000Z'))

  assert.ok((await reasons()).every(([, reason]) => reason === null), 'a file the mod wrote since')

  found = { version: '2.1.333', readAt: new Date('2026-12-11T10:00:00.000Z') }

  assert.ok((await reasons()).every(([, reason]) => reason === null), 'a supported version')
})

test('the Codex and Gemini tools list their readers\' inputs, then their controllers\'', async () => {
  /** What each controller lists. */
  const live = { id: 'appServerLimits', attemptedAt: null, succeededAt: null, readingAt: null, reason: 'timeout', isOff: false }
  const cli = { id: 'cli', attemptedAt: null, succeededAt: null, readingAt: null, reason: null, isOff: true }

  /** The tools. */
  const tools = createTools({
    controllerSources: {
      /**
       * List the app server's limits.
       * @returns {object[]} The input.
       */
      codex: () => [live],

      /**
       * List the quota command.
       * @returns {object[]} The input.
       */
      gemini: () => [cli],
    },
  })

  /** The Codex and Gemini tools, their settings, and the time of the read. */
  const [codex, gemini] = ['codex', 'gemini'].map(id => tools.find(tool => tool.id === id))
  const settings = { codexDirectory: path.join(root, 'codex') }
  const now = new Date()

  await codex.read(settings, [], now)

  assert.deepEqual(codex.sources(settings).map(state => [state.id, state.attemptedAt, state.reason]), [['logs', now, null], ['titles', null, null], ['auth', null, null], ['appServerLimits', null, 'timeout']])
  assert.deepEqual(gemini.sources(settings), [cli])
  assert.deepEqual(createTools().find(tool => tool.id === 'gemini').sources(settings), [])
})
