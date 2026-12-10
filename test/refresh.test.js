/**
 * Refresh loop tests.
 * @file Check that overlapping refreshes fold into one more pass that each call waits for, a disposed loop draws nothing, failures are logged once, the timer keeps items current, and a read that rejects redraws the last usage against the current clock.
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'
import { createClaudeUsage } from '../src/host/claude-usage.js'
import { createTools } from '../src/providers/index.js'
import { refreshIntervalMs, startRefreshLoop } from '../src/refresh.js'
import { readSettings } from '../src/settings.js'
import { formatResetCountdown } from '../src/view/format.js'
import { ringIcon } from '../src/view/rings.js'
import { createStatusItem } from '../src/view/status-item.js'
import { reset, setConfiguration, statusBarItems } from './support/fake-vscode.js'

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

/**
 * When the kept-usage tests start: 10:00 local time.
 * @type {number}
 */
const startMs = new Date(2026, 10, 22, 10, 0).getTime()

/**
 * The Claude config folder the kept-usage tests' settings name.
 * @type {string}
 */
const claudeFolder = path.join(os.tmpdir(), 'statumo-refresh-claude')

/**
 * The config file of that folder's profile, which Claude's kept grants belong to.
 * @type {string}
 */
const claudeConfigFile = path.join(claudeFolder, '.claude.json')

/**
 * A time a number of minutes after the tests start.
 * @param {number} minutes - Minutes after the start.
 * @returns {Date} The time.
 */
function minutesIn(minutes) {
  return new Date(startMs + minutes * 60_000)
}

/**
 * Build a loop over the real tools, with each tool's `read` replaced by a stub and its real `scope`
 * and `age` kept, drawing on real status items over the fake VS Code API.
 * @param {Record<string, (now: Date) => Promise<object | null> | object | null>} reads - Each tool's stubbed read, by tool id, given the pass's time.
 * @returns {{ loop: import('../src/refresh.js').RefreshLoop, fakes: Record<string, object>, items: Map<string, object> }} The loop, each tool's fake VS Code item, and each tool's status item.
 */
function realLoop(reads) {
  /** The Claude controller, holding grants read at the start for the test's account. */
  const claudeUsage = createClaudeUsage({
    /**
     * Do nothing, since no fetch runs.
     * @returns {void}
     */
    onChange: () => {},
    log: {
      /**
       * Ignore a warning.
       * @returns {void}
       */
      warn: () => {},
    },
    resetInventory: {
      grants: [{ count: 1, startsAt: null, expiresAt: minutesIn(30) }, { count: 2, startsAt: null, expiresAt: minutesIn(3 * 1440) }],
      configFile: claudeConfigFile,
      accountUuid: 'account-a',
    },
  })

  /** The real tools, each read replaced by its stub. */
  const tools = createTools({ summarizeClaudeResets: claudeUsage.summarizeResets }).map(tool => ({
    ...tool,

    /**
     * Read the tool's usage from its stub, or nothing when it has none.
     * @param {object} settings - The current settings.
     * @param {string[]} folders - The workspace folders.
     * @param {Date} now - The pass's time.
     * @returns {Promise<object | null>} The usage.
     */
    read: async (settings, folders, now) => (reads[tool.id] ? reads[tool.id](now) : null),
  }))

  /** Each tool's status item, and the fake VS Code item behind it. */
  const items = new Map(tools.map((tool, position) => [tool.id, createStatusItem(tool, position)]))
  const fakes = Object.fromEntries(tools.map((tool, position) => [tool.id, statusBarItems[position]]))

  /** The loop under test. */
  const loop = startRefreshLoop({
    tools,
    items,
    readSettings,

    /**
     * Read one workspace folder.
     * @returns {string[]} The folder's path.
     */
    readFolders: () => ['/work/project'],
    log: {
      /**
       * Ignore a warning.
       * @returns {void}
       */
      warn: () => {},
    },
  })
  return { loop, fakes, items }
}

/**
 * Find a hover's section for one rate-limit window.
 * @param {object} fake - The fake VS Code item.
 * @param {string} name - The window's name, such as `5-hour limit`.
 * @returns {string} The section's HTML.
 */
function hoverSection(fake, name) {
  return fake.tooltip.value.split('\n\n---\n\n').find(section => section.includes(name)) ?? ''
}

/**
 * Run one pass of the loop at a given time.
 * @param {import('../src/refresh.js').RefreshLoop} loop - The loop.
 * @param {Date} now - The pass's time.
 * @returns {Promise<void>} Resolves once the pass is drawn.
 */
async function passAt(loop, now) {
  mock.timers.setTime(now.getTime())
  await loop.refresh()
}

/**
 * Turn on the controlled clock, with the settings, the status bar, and the clock reset after the test.
 * @param {import('node:test').TestContext} t - The test.
 * @returns {void}
 */
function useClock(t) {
  reset()
  setConfiguration({ 'statumo.claude.configDirectory': claudeFolder, 'statumo.codex.homeDirectory': path.join(os.tmpdir(), 'statumo-refresh-codex') })
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: startMs })
  t.after(() => mock.timers.reset())
}

test('redraws the last usage against the current clock while reads reject, and recovers', async t => {
  useClock(t)

  /** What the Claude read does at each pass: succeed, reject twice, then recover. */
  const claudeReads = [
    () => ({
      session: { title: 'Chat', cwd: '/work/project', context: { tokens: 20_000, window: 200_000, percent: 10 }, activity: 'idle', statuses: [{ waiting: 'approval', statusAt: minutesIn(0) }], updatedAt: minutesIn(0) },
      limits: { fiveHour: { percentUsed: 40, resetsAt: minutesIn(60) }, sevenDay: { percentUsed: 20, resetsAt: minutesIn(3 * 1440) }, sevenDayFable: null },
      limitsUpdatedAt: minutesIn(0),
      plan: 'Max 5x',
      access: 'subscription',
      resets: { availableCount: 3, expiresAt: minutesIn(30) },
      resetsOwner: { accountUuid: 'account-a', configFile: claudeConfigFile },
    }),
    () => Promise.reject(new Error('A reader broke')),
    () => Promise.reject(new Error('A reader broke')),
    () => ({
      session: null,
      limits: { fiveHour: { percentUsed: 5, resetsAt: minutesIn(6 * 60) }, sevenDay: { percentUsed: 21, resetsAt: minutesIn(3 * 1440) }, sevenDayFable: null },
      limitsUpdatedAt: minutesIn(240),
      plan: 'Max 5x',
      access: 'subscription',
    }),
  ]

  /** How many Codex reads ran, each giving one more percent of the 5-hour limit. */
  let codexReads = 0

  /** The loop under test. */
  const { loop, fakes } = realLoop({
    /**
     * Take the Claude read's next step.
     * @returns {Promise<object> | object} The usage.
     */
    claude: () => claudeReads.shift()(),

    /**
     * Read Codex, whose limit moves each pass.
     * @returns {object} The usage.
     */
    codex: () => {
      codexReads += 1
      return { session: null, limits: { fiveHour: { percentUsed: codexReads, resetsAt: minutesIn(600) }, sevenDay: null, sevenDayFable: null }, limitsUpdatedAt: minutesIn(0), plan: null, access: null }
    },
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))

  assert.match(fakes.claude.text, /\s40%\s/)
  assert.match(fakes.claude.accessibilityInformation.label, /waiting for approval/)
  assert.equal(loop.readFailure('claude'), null)

  // Two hours on, the 5-hour limit has reset, the wait has gone unconfirmed, and one grant has expired.
  await passAt(loop, minutesIn(120))

  /** The hover and the weekly countdown after the first failed pass. */
  const firstHover = fakes.claude.tooltip.value

  assert.equal(fakes.claude.isShown, true)
  assert.ok(fakes.claude.text.includes(ringIcon('5h', null)))
  assert.doesNotMatch(fakes.claude.text, /\s0%/)
  assert.match(fakes.claude.accessibilityInformation.label, /5-hour limit not reported yet/)
  assert.doesNotMatch(fakes.claude.accessibilityInformation.label, /waiting/)
  assert.match(hoverSection(fakes.claude, '5-hour limit'), /Not reported yet/)
  assert.doesNotMatch(hoverSection(fakes.claude, '5-hour limit'), /<h2>0%/)
  assert.ok(hoverSection(fakes.claude, 'Weekly limit').includes(formatResetCountdown(minutesIn(3 * 1440), minutesIn(120))))
  assert.match(hoverSection(fakes.claude, 'Usage Resets'), /<h2>2 /)
  assert.deepEqual(loop.readFailure('claude'), { reason: 'unexpected', attemptedAt: minutesIn(120), succeededAt: minutesIn(0) })

  await passAt(loop, minutesIn(180))

  assert.notEqual(fakes.claude.tooltip.value, firstHover)
  assert.ok(hoverSection(fakes.claude, 'Weekly limit').includes(formatResetCountdown(minutesIn(3 * 1440), minutesIn(180))))
  assert.match(fakes.codex.text, /\s3%/)

  await passAt(loop, minutesIn(240))

  assert.match(fakes.claude.text, /\s5%\s/)
  assert.equal(loop.readFailure('claude'), null)
  assert.match(fakes.codex.text, /\s4%/)
})

test('shows a kept limit with no reset time as not reported one window length after it was observed', async t => {
  useClock(t)

  /** Whether the read has run once. */
  let hasRead = false

  /** The loop under test, whose one read reports a 5-hour limit with no reset time. */
  const { loop, fakes } = realLoop({
    /**
     * Succeed once, then reject.
     * @returns {Promise<object> | object} The usage.
     */
    claude: () => {
      if (hasRead) return Promise.reject(new Error('A reader broke'))

      hasRead = true
      return { session: null, limits: { fiveHour: { percentUsed: 30, resetsAt: null }, sevenDay: null, sevenDayFable: null }, limitsUpdatedAt: minutesIn(-60), plan: null, access: null }
    },
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))
  await passAt(loop, minutesIn(239))

  assert.match(fakes.claude.text, /\s30%/)

  await passAt(loop, minutesIn(240))

  assert.match(fakes.claude.accessibilityInformation.label, /5-hour limit not reported yet/)
  assert.match(hoverSection(fakes.claude, '5-hour limit'), /Not reported yet/)
})

test('drops a kept Codex wrapper status once it is too old, going idle or back to the log’s activity', async t => {
  useClock(t)

  /** The kept session: live and working by the wrapper's word, with the log's own activity beside it. */
  let session = { title: 'Chat', cwd: '/work/project', context: null, activity: 'working', isActivityLive: true, rolloutActivity: 'working', statuses: [{ waiting: null, statusAt: minutesIn(0) }], workingStaleMs: 600_000, updatedAt: minutesIn(-20) }

  /** Whether the next read rejects. */
  let isBroken = false

  /** The loop under test. */
  const { loop, fakes, items } = realLoop({
    /**
     * Read the session, or reject.
     * @returns {Promise<object> | object} The usage.
     */
    codex: () => (isBroken ? Promise.reject(new Error('A reader broke')) : { session, limits: { fiveHour: null, sevenDay: null, sevenDayFable: null }, limitsUpdatedAt: null, plan: null, access: null }),
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))
  isBroken = true
  await passAt(loop, new Date(startMs + 10_000))

  assert.equal(items.get('codex').isAnimating(), true)

  // Past the wrapper's 15 seconds, the log's working turn has been quiet for 20 minutes, so the session is idle.
  await passAt(loop, new Date(startMs + 20_000))

  assert.equal(items.get('codex').isAnimating(), false)
  assert.equal(fakes.codex.isShown, true)

  // A wait from the wrapper gives way to the log's own working turn, which is recent.
  session = { ...session, activity: 'idle', statuses: [{ waiting: 'approval', statusAt: new Date(startMs + 30_000) }], updatedAt: new Date(startMs + 30_000) }
  isBroken = false
  await passAt(loop, new Date(startMs + 30_000))

  assert.match(fakes.codex.accessibilityInformation.label, /waiting for approval/)

  isBroken = true
  await passAt(loop, new Date(startMs + 50_000))

  assert.doesNotMatch(fakes.codex.accessibilityInformation.label, /waiting/)
  assert.match(fakes.codex.accessibilityInformation.label, /Codex working/)
})

test('draws nothing after a read with nothing to show, on a first pass that fails, or once the profile changes', async t => {
  useClock(t)

  /** What the Claude read does at each pass: find nothing, then reject. */
  const claudeReads = [() => null, () => Promise.reject(new Error('A reader broke'))]

  /** What the Codex read does at each pass: succeed, then reject after the Codex home changes. */
  const codexReads = [
    () => ({ session: null, limits: { fiveHour: { percentUsed: 10, resetsAt: minutesIn(60) }, sevenDay: null, sevenDayFable: null }, limitsUpdatedAt: minutesIn(0), plan: null, access: null }),
    () => Promise.reject(new Error('A reader broke')),
  ]

  /** The loop under test. */
  const { loop, fakes } = realLoop({
    /**
     * Take the Claude read's next step.
     * @returns {Promise<object | null> | object | null} The usage.
     */
    claude: () => claudeReads.shift()(),

    /**
     * Take the Codex read's next step.
     * @returns {Promise<object> | object} The usage.
     */
    codex: () => codexReads.shift()(),

    /**
     * Reject every read.
     * @returns {Promise<never>} A rejection.
     */
    gemini: () => Promise.reject(new Error('A reader broke')),
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))

  assert.equal(fakes.codex.isShown, true)

  setConfiguration({ 'statumo.codex.homeDirectory': path.join(os.tmpdir(), 'statumo-refresh-codex-other') })
  await passAt(loop, minutesIn(1))

  assert.equal(fakes.claude.isShown, false)
  assert.equal(fakes.codex.isShown, false)
  assert.equal(fakes.gemini.isShown, false)
  assert.ok(!fakes.claude.log.some(([name]) => name === 'show'))
  assert.ok(!fakes.gemini.log.some(([name]) => name === 'show'))
  assert.equal(loop.readFailure('gemini').succeededAt, null)
})
