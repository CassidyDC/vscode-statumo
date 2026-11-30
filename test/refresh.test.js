/**
 * Refresh loop tests.
 * @file Check that overlapping refreshes fold into one more pass that each call waits for, a disposed loop draws nothing, failures are logged once, and the timer pauses without focus.
 */

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { refreshIntervalMs, startRefreshLoop } from '../src/refresh.js'

/**
 * Build a loop over one fake tool whose reads wait until released.
 * @param {object} [options] - How the fake tool behaves.
 * @param {() => boolean} [options.isFocused] - Whether the window has focus.
 * @param {() => boolean} [options.isAnimating] - Whether the tool's item is animating its logo.
 * @param {(...args: any[]) => Promise<object | null> | object} [options.read] - Reads the tool's usage, given what the loop reads with.
 * @param {(toolId: string, usage: object | null, now: Date) => object | null} [options.collapsedState] - Until when the tool's item is collapsed, and which limit it waits on.
 * @returns {{ loop: import('../src/refresh.js').RefreshLoop, reads: number[], renders: number[], drawn: object[], warnings: string[] }} The loop, and records of what it did.
 */
function fakeLoop({ isFocused = () => true, isAnimating = () => false, read, collapsedState } = {}) {
  /** How many reads and renders ran, how each render was asked to draw, and the warnings logged. */
  const reads = [0]
  const renders = [0]
  const drawn = []
  const warnings = []

  /** The fake tool. */
  const tool = {
    id: 'claude',
    name: 'Claude Code',

    /**
     * Count the read, then read.
     * @param {...any} args - What the loop reads with.
     * @returns {Promise<object | null>} The usage.
     */
    read: async (...args) => {
      reads[0] += 1
      return read ? read(...args) : {}
    },
  }

  /** The fake tool's item. */
  const item = {
    /**
     * Count the render, and keep how it was asked to draw.
     * @param {object} usage - The usage.
     * @param {object} settings - The settings.
     * @param {Date} now - The current time.
     * @param {{ collapsed: object | null }} options - How to draw.
     * @returns {void}
     */
    render: (usage, settings, now, options) => {
      renders[0] += 1
      drawn.push(options)
    },

    /**
     * Do nothing.
     * @returns {void}
     */
    hide: () => {},
    isAnimating,
  }

  /** The loop under test. */
  const loop = startRefreshLoop({
    tools: [tool],
    items: new Map([['claude', item]]),

    /**
     * Read settings with the tool turned on.
     * @returns {object} The settings.
     */
    readSettings: () => ({ tools: { claude: { enabled: true, clickCommand: '' } } }),

    /**
     * Read no workspace folders.
     * @returns {string[]} No paths.
     */
    readFolders: () => [],
    isFocused,
    collapsedState,
    log: {
      /**
       * Record a warning.
       * @param {string} message - The warning.
       * @returns {void}
       */
      warn: message => {
        warnings.push(message)
      },
    },
  })
  return { loop, reads, renders, drawn, warnings }
}

test('folds refreshes asked for during a pass into one more pass', async () => {
  /** Resolves the first read, and the first read's usage, which waits until then. */
  let release
  const firstUsage = new Promise(resolve => {
    release = resolve
  })

  /** A loop whose first read waits until released. */
  const { loop, reads, renders } = fakeLoop({
    /**
     * Wait on the first read only.
     * @returns {Promise<object> | object} The usage.
     */
    read: () => (reads[0] === 1 ? firstUsage : {}),
  })

  /** The first pass, and two asked for while it runs. */
  const first = loop.refresh()
  const queued = [loop.refresh(), loop.refresh()]

  release({})
  await Promise.all([first, ...queued])
  loop.dispose()

  assert.equal(reads[0], 2)
  assert.equal(renders[0], 2)
})

test('resolves a refresh asked for during a pass only once its own pass has drawn', async () => {
  /** Resolves the first read, and the first read's usage, which waits until then. */
  let release
  const firstUsage = new Promise(resolve => {
    release = resolve
  })

  /** A loop whose first read waits until released. */
  const { loop, reads, renders } = fakeLoop({
    /**
     * Wait on the first read only.
     * @returns {Promise<object> | object} The usage.
     */
    read: () => (reads[0] === 1 ? firstUsage : {}),
  })

  /** The renders seen once each refresh resolved. */
  const seen = []

  void loop.refresh().then(() => seen.push(renders[0]))
  void loop.refresh().then(() => seen.push(renders[0]))
  release({})
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(seen, [2, 2])
})

test('draws nothing after it is disposed, even for a read already running', async () => {
  /** Resolves the first read, and the first read's usage, which waits until then. */
  let release
  const firstUsage = new Promise(resolve => {
    release = resolve
  })

  /** A loop whose first read waits until released. */
  const { loop, reads, renders } = fakeLoop({
    /**
     * Wait on the first read only.
     * @returns {Promise<object> | object} The usage.
     */
    read: () => (reads[0] === 1 ? firstUsage : {}),
  })

  /** The first pass, and one asked for while it runs. */
  const first = loop.refresh()
  const queued = loop.refresh()

  loop.dispose()
  release({})
  await Promise.all([first, queued, loop.refresh()])

  assert.equal(renders[0], 0)
  assert.equal(reads[0], 1)
})

test('passes a full read to the tools, including to a pass queued while one runs', async () => {
  /** Resolves the first read, the first read's usage, which waits until then, and whether each read was full. */
  let release
  const firstUsage = new Promise(resolve => {
    release = resolve
  })
  const fulls = []

  /** A loop whose first read waits until released. */
  const { loop } = fakeLoop({
    /**
     * Record whether the read is full, waiting on the first read only.
     * @param {object} settings - The settings.
     * @param {string[]} folders - The workspace folders.
     * @param {Date} now - The current time.
     * @param {{ full: boolean }} options - How thoroughly to read.
     * @returns {Promise<object> | object} The usage.
     */
    read: (settings, folders, now, options) => {
      fulls.push(options.full)
      return fulls.length === 1 ? firstUsage : {}
    },
  })

  /** A plain pass, and a full one asked for while it runs. */
  const first = loop.refresh()
  const queued = loop.refresh({ full: true })

  release({})
  await Promise.all([first, queued])
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(fulls, [false, true, false])
})

test('draws a collapsed item collapsed until it expands', async () => {
  /** When the item expands, and whether it's still collapsed. */
  const until = new Date(2026, 10, 22, 14, 30)
  let isCollapsed = true

  /** A loop over an item collapsed until then. */
  const { loop, drawn } = fakeLoop({
    /**
     * Give the collapse while it lasts.
     * @returns {object | null} Until when the item is collapsed, and which limit it waits on, or null.
     */
    collapsedState: () => (isCollapsed ? { until, window: 'sevenDay' } : null),
  })

  await loop.refresh()
  isCollapsed = false
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(drawn, [{ collapsed: { until, window: 'sevenDay' } }, { collapsed: null }])
})

test('logs a repeated read failure once', async () => {
  /** A loop whose reads always fail. */
  const { loop, warnings } = fakeLoop({
    /**
     * Fail.
     * @returns {Promise<never>} A rejection.
     */
    read: () => Promise.reject(new Error('broken')),
  })

  await loop.refresh()
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(warnings, ["Couldn't read Claude Code usage: broken"])
})

test('skips timer passes while the window is unfocused', async t => {
  t.after(() => mock.timers.reset())
  mock.timers.enable({ apis: ['setInterval'] })

  /** Whether the window has focus. */
  let isFocused = false

  /** A loop that follows that focus. */
  const { loop, reads } = fakeLoop({
    /**
     * Whether the window has focus.
     * @returns {boolean} The focus the test sets.
     */
    isFocused: () => isFocused,
  })

  mock.timers.tick(refreshIntervalMs)
  await Promise.resolve()

  assert.equal(reads[0], 0)

  isFocused = true
  mock.timers.tick(refreshIntervalMs)
  await Promise.resolve()
  loop.dispose()

  assert.equal(reads[0], 1)
})

test('keeps timer passes going without focus while an item animates', async t => {
  t.after(() => mock.timers.reset())
  mock.timers.enable({ apis: ['setInterval'] })

  /** Whether the item animates. */
  let isAnimating = true

  /** An unfocused loop whose item animates until the test stops it. */
  const { loop, reads } = fakeLoop({
    /**
     * Whether the window has focus.
     * @returns {boolean} Never.
     */
    isFocused: () => false,

    /**
     * Whether the item animates.
     * @returns {boolean} What the test sets.
     */
    isAnimating: () => isAnimating,
  })

  mock.timers.tick(refreshIntervalMs)
  await Promise.resolve()

  assert.equal(reads[0], 1)

  isAnimating = false
  mock.timers.tick(refreshIntervalMs)
  await Promise.resolve()
  loop.dispose()

  assert.equal(reads[0], 1)
})
