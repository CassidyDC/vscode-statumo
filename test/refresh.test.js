/**
 * Refresh loop tests.
 * @file Check that overlapping refreshes fold into one more pass that each call waits for, a disposed loop draws nothing, failures are logged once, and the timer keeps items current.
 */

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { refreshIntervalMs, startRefreshLoop } from '../src/refresh.js'

/**
 * Build a loop over one fake tool whose reads wait until released.
 * @param {object} [options] - How the fake tool behaves.
 * @param {(...args: any[]) => Promise<object | null> | object} [options.read] - Reads the tool's usage, given what the loop reads with.
 * @returns {{ loop: import('../src/refresh.js').RefreshLoop, reads: number[], renders: number[], warnings: string[] }} The loop, and records of what it did.
 */
function fakeLoop({ read } = {}) {
  /** How many reads and renders ran, and which warnings were logged. */
  const reads = [0]
  const renders = [0]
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
     * Count the render.
     * @returns {void}
     */
    render: () => {
      renders[0] += 1
    },

    /**
     * Do nothing.
     * @returns {void}
     */
    hide: () => {},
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
  return { loop, reads, renders, warnings }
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
     * @param {object} settings - The current settings.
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

test('rereads and redraws on the timer without a focus event', async t => {
  t.after(() => mock.timers.reset())
  mock.timers.enable({ apis: ['setInterval'] })

  /** The running loop and its read and render counts. */
  const { loop, reads, renders } = fakeLoop()

  t.after(() => loop.dispose())
  await loop.refresh()

  mock.timers.tick(refreshIntervalMs)
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(refreshIntervalMs)
  await new Promise(resolve => setImmediate(resolve))

  assert.equal(reads[0], 3)
  assert.equal(renders[0], 3)
})
