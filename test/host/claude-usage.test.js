/**
 * Claude Code usage fetch tests.
 * @file Check that Statumo has Claude Code fetch its usage only while the window has focus, and says when a fetch fails, with a fake VS Code API and a fake Claude Code.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'
import { createClaudeUsage } from '../../src/host/claude-usage.js'
import { setProgramFolder } from '../../src/programs.js'
import { readFakeLog, writeFakeClaude, writeFakeExtension } from '../support/fake-programs.js'
import { callsTo, reset, setConfiguration, setExtension, window } from '../support/fake-vscode.js'
import { withEmptyPath } from '../support/temp-path.js'

/**
 * A temporary folder for the fake extension, its log, and the Claude profile.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-claude-usage-'))

setProgramFolder(path.join(root, 'run'))

/**
 * Where the fake Claude Code logs its runs.
 * @type {string}
 */
const logPath = path.join(root, 'runs.jsonl')

/**
 * Settings that fetch every 15 minutes, with a Claude profile in the temporary folder.
 * @type {object}
 */
const settings = { claudeUsageRefreshMinutes: 15, claudeProfile: { configDirectory: path.join(root, 'profile'), usesConfigDirVariable: true } }

/**
 * What the Claude reader sees after reloading with a fresh cache and Claude Code idle.
 * @type {import('../../src/providers/claude/usage-fetch.js').CacheState}
 */
const idleState = { cachedAt: new Date(), activeAt: null, access: 'subscription' }

beforeEach(() => {
  reset()
  setConfiguration({ 'statumo.claude.configDirectory': path.join(root, 'profile') })
})

after(() => fs.rm(root, { recursive: true, force: true }))

test('fetches initial resets on focus even with a fresh cache and no Claude activity', async () => {
  /** The fake extension's folder. */
  const extensionPath = await writeFakeExtension(root, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath }))

  setExtension('anthropic.claude-code', extensionPath)

  /** Resolves once a fetch succeeds. */
  const { promise: fetched, resolve } = Promise.withResolvers()

  /** The fetcher under test. */
  const usage = createClaudeUsage({
    onChange: resolve,
    log: {
      /**
       * Ignore a warning.
       * @returns {void}
       */
      warn: () => {},
    },
  })

  window.state.focused = false
  usage.readResets(idleState, settings, new Date(), 'account-a')
  await delay(200)

  assert.deepEqual(await readFakeLog(logPath), [])

  window.state.focused = true
  usage.readResets(idleState, settings, new Date(), 'account-a')
  await fetched

  /** The runs the fetch made. */
  const runs = await readFakeLog(logPath)
  assert.equal(runs.at(-1).args.at(-1), '/usage')
})

test('says a failed fetch couldn\'t have Claude Code fetch its usage', async () => {
  /** The warnings logged. */
  const warnings = []

  /** The fetcher under test, with no Claude Code to find. */
  const usage = createClaudeUsage({
    /**
     * Fail the test if a fetch succeeds.
     * @returns {void}
     */
    onChange: () => assert.fail('No fetch should succeed'),
    log: {
      /**
       * Record a warning.
       * @param {string} message - The warning.
       * @returns {void}
       */
      warn: message => warnings.push(message),
    },
  })

  await withEmptyPath(() => usage.fetchNow())

  assert.deepEqual(callsTo('showWarningMessage'), [['Couldn’t have Claude Code fetch its usage. See the Statumo output for details.']])
  assert.match(warnings[0], /command line wasn’t found/)
})
