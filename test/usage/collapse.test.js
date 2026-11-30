/**
 * Collapsed item tests.
 * @file Check when an item can collapse until a full limit resets, when it expands again, and how the store keeps the state.
 */

import assert from 'node:assert/strict'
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

test('waits for each write to global state to be saved before the next', async () => {
  /** The state, whose writes are saved only when released, and the writes started. */
  const globalState = memoryState()
  const started = []
  const pending = []

  /** The state's own write. */
  const update = globalState.update

  /**
   * Start a write, saving it once released.
   * @param {string} key - The value's key.
   * @param {any} value - The value.
   * @returns {Promise<void>} Resolves once saved.
   */
  globalState.update = (key, value) => {
    started.push(key)
    return new Promise(resolve => pending.push(() => update(key, value).then(resolve)))
  }

  /** The store under test, and its two overlapping writes. */
  const store = createCollapsedItems({ globalState, toolIds: ['claude', 'codex'] })
  const expanding = store.expand('codex')
  const collapsing = store.collapse('claude', resetsAt.getTime(), 'fiveHour', now)

  await Promise.resolve()
  await Promise.resolve()

  assert.deepEqual(started, ['statumo.collapsedUntil.codex'])

  pending.shift()()
  await expanding
  await Promise.resolve()

  assert.deepEqual(started, ['statumo.collapsedUntil.codex', 'statumo.collapsedUntil.claude'])

  pending.shift()()

  assert.deepEqual(await collapsing, { until: resetsAt, window: 'fiveHour' })
  assert.deepEqual([...globalState.values.keys()], ['statumo.collapsedUntil.claude'])
})

test('keeps each tool\'s collapse in global state, ignoring stale links, and forgets one that has ended', async () => {
  /** The state, and the store under test. */
  const globalState = memoryState()
  const store = createCollapsedItems({ globalState, toolIds: ['claude', 'codex'] })

  assert.equal(await store.collapse('other', resetsAt.getTime(), 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', now.getTime() - 1, 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', 'soon', 'fiveHour', now), null)
  assert.equal(await store.collapse('claude', resetsAt.getTime(), 'sevenDayFable', now), null)
  assert.equal(await store.collapse('claude', resetsAt.getTime(), undefined, now), null)
  assert.equal(globalState.values.size, 0)
  assert.deepEqual(await store.collapse('claude', resetsAt.getTime(), 'fiveHour', now), { until: resetsAt, window: 'fiveHour' })
  assert.deepEqual(store.collapsedState('claude', { limits: { fiveHour: { percentUsed: 100, resetsAt } } }, now), { until: resetsAt, window: 'fiveHour' })
  assert.equal(store.collapsedState('codex', null, now), null)
  assert.equal(store.collapsedState('claude', { limits: { fiveHour: { percentUsed: 10, resetsAt } } }, now), null)
  await Promise.resolve()
  assert.equal(globalState.values.size, 0)

  assert.deepEqual(await store.collapse('codex', weeklyResetsAt.getTime(), 'sevenDay', now), { until: weeklyResetsAt, window: 'sevenDay' })
  assert.deepEqual(globalState.values.get('statumo.collapsedUntil.codex'), { resetsAt: weeklyResetsAt.getTime(), window: 'sevenDay' })
  assert.deepEqual(store.collapsedState('codex', null, now), { until: weeklyResetsAt, window: 'sevenDay' })
  await globalState.update('statumo.collapsedUntil.claude', { resetsAt: resetsAt.getTime() })
  assert.deepEqual(store.collapsedState('claude', null, now), { until: resetsAt, window: 'fiveHour' })
  await store.expandAll()

  await store.collapse('claude', resetsAt.getTime(), 'fiveHour', now)
  await store.collapse('codex', resetsAt.getTime(), 'fiveHour', now)
  await store.expand('claude')

  assert.deepEqual([...globalState.values.keys()], ['statumo.collapsedUntil.codex'])

  await store.expandAll()

  assert.equal(globalState.values.size, 0)
})
