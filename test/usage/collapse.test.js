/**
 * Collapsed item tests.
 * @file Check when an item can collapse until its 5-hour reset, when it expands again, and how the store keeps the state.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCollapsedItems } from '../../src/collapsed-items.js'
import { canCollapse, isStillCollapsed } from '../../src/usage/collapse.js'

/**
 * A fixed current time, and the 5-hour reset an hour later.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The 5-hour reset an hour after the fixed time.
 * @type {Date}
 */
const resetsAt = new Date(2026, 10, 22, 11, 0)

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

test('collapses only a current, fully used 5-hour window with a reset time', () => {
  assert.equal(canCollapse({ percentUsed: 100, resetsAt }, now), true)
  assert.equal(canCollapse({ percentUsed: 99.4, resetsAt }, now), false)
  assert.equal(canCollapse({ percentUsed: 100, resetsAt: null }, now), false)
  assert.equal(canCollapse({ percentUsed: 100, resetsAt: new Date(now.getTime() - 1000) }, now), false)
  assert.equal(canCollapse(null, now), false)
})

test('stays collapsed until the stored reset, or until a reading says the window is no longer full', () => {
  /** The stored collapse. */
  const entry = { resetsAt: resetsAt.getTime() }

  assert.equal(isStillCollapsed(entry, { percentUsed: 100, resetsAt }, now), true)
  assert.equal(isStillCollapsed(entry, { percentUsed: 100, resetsAt: new Date(resetsAt.getTime() + 90_000) }, now), true)
  assert.equal(isStillCollapsed(entry, null, now), true)
  assert.equal(isStillCollapsed(entry, { percentUsed: 100, resetsAt }, resetsAt), false)
  assert.equal(isStillCollapsed(entry, { percentUsed: 3, resetsAt: new Date(resetsAt.getTime() + 5 * 3_600_000) }, now), false)
  assert.equal(isStillCollapsed(null, { percentUsed: 100, resetsAt }, now), false)
})

test('keeps each tool\'s collapse in global state, ignoring stale links, and forgets one that has ended', async () => {
  /** The state, and the store under test. */
  const globalState = memoryState()
  const store = createCollapsedItems({ globalState, toolIds: ['claude', 'codex'] })

  assert.equal(await store.collapse('other', resetsAt.getTime(), now), null)
  assert.equal(await store.collapse('claude', now.getTime() - 1, now), null)
  assert.equal(await store.collapse('claude', 'soon', now), null)
  assert.equal(globalState.values.size, 0)
  assert.deepEqual(await store.collapse('claude', resetsAt.getTime(), now), resetsAt)
  assert.deepEqual(store.collapsedUntil('claude', { limits: { fiveHour: { percentUsed: 100, resetsAt } } }, now), resetsAt)
  assert.equal(store.collapsedUntil('codex', null, now), null)
  assert.equal(store.collapsedUntil('claude', { limits: { fiveHour: { percentUsed: 10, resetsAt } } }, now), null)
  await Promise.resolve()
  assert.equal(globalState.values.size, 0)

  await store.collapse('claude', resetsAt.getTime(), now)
  await store.collapse('codex', resetsAt.getTime(), now)
  await store.expand('claude')

  assert.deepEqual([...globalState.values.keys()], ['statumo.collapsedUntil.codex'])

  await store.expandAll()

  assert.equal(globalState.values.size, 0)
})
