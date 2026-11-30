/**
 * Collapsed item tests.
 * @file Check when an item can collapse until a full limit resets, when it expands again, and how the store keeps the state.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createCollapsedItems } from '../../src/host/collapsed-items.js'
import { canCollapse, collapseTarget, isStillCollapsed } from '../../src/usage/collapse.js'

/**
 * A fixed current time.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The 5-hour reset an hour after the fixed time.
 * @type {Date}
 */
const resetsAt = new Date(2026, 10, 22, 11, 0)

/**
 * The weekly reset two days after the fixed time.
 * @type {Date}
 */
const weeklyResetsAt = new Date(2026, 10, 24, 10, 0)

/**
 * Create a global state kept in memory.
 * @returns {{ get: (key: string) => any, update: (key: string, value: any) => Promise<void>, values: Map<string, any> }} The state.
 */
function memoryState() {
  /** The stored values. */
  const values = new Map()

  return {
    values,

    /**
     * Read a value.
     * @param {string} key - The value's key.
     * @returns {any} The value, or undefined.
     */
    get: key => values.get(key),

    /**
     * Store a value, or delete it when it's undefined.
     * @param {string} key - The value's key.
     * @param {any} value - The value.
     * @returns {Promise<void>} Resolves once stored.
     */
    update: async (key, value) => {
      if (value === undefined) values.delete(key)
      else values.set(key, value)
    },
  }
}

test('collapses only a current, fully used window with a reset time', () => {
  assert.equal(canCollapse({ percentUsed: 100, resetsAt }, now), true)
  assert.equal(canCollapse({ percentUsed: 99.4, resetsAt }, now), false)
  assert.equal(canCollapse({ percentUsed: 100, resetsAt: null }, now), false)
  assert.equal(canCollapse({ percentUsed: 100, resetsAt: new Date(now.getTime() - 1000) }, now), false)
  assert.equal(canCollapse(null, now), false)
})

test('collapses until the later reset of the full 5-hour and weekly limits, ignoring the Fable limit', () => {
  /** A full 5-hour reading, a full weekly reading, and a reading that isn't full. */
  const fullFiveHour = { percentUsed: 100, resetsAt }
  const fullWeekly = { percentUsed: 100, resetsAt: weeklyResetsAt }
  const partial = { percentUsed: 40, resetsAt: weeklyResetsAt }

  assert.deepEqual(collapseTarget({ fiveHour: fullFiveHour, sevenDay: partial }, now), { window: 'fiveHour', resetsAt })
  assert.deepEqual(collapseTarget({ fiveHour: { percentUsed: 40, resetsAt }, sevenDay: fullWeekly }, now), { window: 'sevenDay', resetsAt: weeklyResetsAt })
  assert.deepEqual(collapseTarget({ fiveHour: fullFiveHour, sevenDay: fullWeekly }, now), { window: 'sevenDay', resetsAt: weeklyResetsAt })
  assert.equal(collapseTarget({ fiveHour: null, sevenDay: partial, sevenDayFable: { percentUsed: 100, resetsAt: weeklyResetsAt } }, now), null)
  assert.equal(collapseTarget({ fiveHour: { percentUsed: 100, resetsAt: new Date(now.getTime() - 1000) }, sevenDay: null }, now), null)
  assert.equal(collapseTarget({ fiveHour: null, sevenDay: null }, now), null)
  assert.equal(collapseTarget({}, now), null)
})

test('stays collapsed until the stored reset, or until a reading says the window is no longer full', () => {
  /** The stored collapse, from before collapses named their limit. */
  const entry = { resetsAt: resetsAt.getTime() }

  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 100, resetsAt } }, now), true)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 100, resetsAt: new Date(resetsAt.getTime() + 90_000) } }, now), true)
  assert.equal(isStillCollapsed(entry, { fiveHour: null }, now), true)
  assert.equal(isStillCollapsed(entry, {}, now), true)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 100, resetsAt } }, resetsAt), false)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 3, resetsAt: new Date(resetsAt.getTime() + 5 * 3_600_000) } }, now), false)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 3, resetsAt }, sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } }, now), false)
  assert.equal(isStillCollapsed(null, { fiveHour: { percentUsed: 100, resetsAt } }, now), false)
})

test('keeps an item collapsed until its weekly reset past the 5-hour reset, while the weekly limit stays full', () => {
  /** A collapse until the weekly reset, and a time after the 5-hour reset. */
  const entry = { resetsAt: weeklyResetsAt.getTime(), window: 'sevenDay' }
  const later = new Date(resetsAt.getTime() + 60_000)

  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 100, resetsAt }, sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } }, later), true)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 0, resetsAt: new Date(later.getTime() + 5 * 3_600_000) }, sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } }, later), true)
  assert.equal(isStillCollapsed(entry, { fiveHour: { percentUsed: 100, resetsAt }, sevenDay: { percentUsed: 80, resetsAt: weeklyResetsAt } }, now), false)
  assert.equal(isStillCollapsed(entry, { sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } }, weeklyResetsAt), false)
})

/**
 * Create a shared profile directory for a test.
 * @param {import('node:test').TestContext} t - The test that owns the folder.
 * @returns {Promise<string>} The test's storage directory.
 */
async function profileDirectory(t) {
  /** The temporary profile directory. */
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-visibility-'))

  t.after(() => fs.rm(directory, { recursive: true, force: true }))

  return directory
}

test('preserves old collapse choices and records show against the shared profile', async t => {
  /** The legacy state, shared directory, and store under test. */
  const globalState = memoryState()
  const storageDirectory = await profileDirectory(t)
  const store = createCollapsedItems({ storageDirectory, globalState, toolIds: ['claude', 'codex'] })

  assert.equal(await store.collapse('other', resetsAt.getTime(), 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', now.getTime() - 1, 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', 'soon', 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', resetsAt.getTime(), 'sevenDayFable', now), null)
  assert.equal(await store.collapse('claude', resetsAt.getTime(), undefined, now), null)
  assert.equal(await store.collapsedState('claude', null, now), null)

  await globalState.update('statumo.collapsedUntil.claude', { resetsAt: resetsAt.getTime() })
  assert.deepEqual(await store.collapsedState('claude', null, now), { until: resetsAt, window: 'fiveHour' })

  await store.expand('claude')
  assert.equal(await store.collapsedState('claude', null, now), null)
})

test('background windows follow shared visibility without clearing it from an older reading', async t => {
  /** The shared profile's state and directory, and the focused window's store. */
  const globalState = memoryState()
  const storageDirectory = await profileDirectory(t)
  const active = createCollapsedItems({ storageDirectory, globalState, toolIds: ['claude', 'codex'] })

  /** The inactive window's store. */
  const inactive = createCollapsedItems({
    storageDirectory,
    globalState,
    toolIds: ['claude', 'codex'],

    /**
     * Report that this window is in the background.
     * @returns {boolean} False.
     */
    isFocused: () => false,
  })

  /** A reading from before the limit was reached. */
  const usage = { limits: { fiveHour: { percentUsed: 10, resetsAt } } }

  await Promise.all([
    active.collapse('codex', resetsAt.getTime(), 'fiveHour', now),
    inactive.collapse('claude', weeklyResetsAt.getTime(), 'sevenDay', now),
  ])

  assert.deepEqual(await active.collapsedState('claude', null, now), { until: weeklyResetsAt, window: 'sevenDay' })
  assert.deepEqual(await inactive.collapsedState('codex', usage, now), { until: resetsAt, window: 'fiveHour' })
  assert.equal(await inactive.collapsedState('codex', usage, resetsAt), null)
  assert.equal(await active.collapsedState('codex', usage, now), null)
  assert.equal(await inactive.collapsedState('codex', usage, now), null)

  await inactive.expandAll()

  assert.equal(await active.collapsedState('claude', null, now), null)
  assert.equal(await active.collapsedState('codex', null, now), null)
})
