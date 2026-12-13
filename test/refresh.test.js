/**
 * Refresh loop tests.
 * @file Check that overlapping refreshes fold into one more pass that each call waits for, a disposed loop draws nothing, failures are logged once, the timer keeps items current, a read that rejects redraws the last usage against the current clock, and a failure to read the settings or to draw an item doesn't stop the loop.
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'
import { createClaudeUsage } from '../src/host/claude-usage.js'
import { createTools } from '../src/providers/index.js'
import { refreshIntervalMs, startRefreshLoop } from '../src/refresh.js'
import { readSettings } from '../src/settings.js'
import { formatCompactReset, formatResetCountdown } from '../src/view/format.js'
import { ringIcon } from '../src/view/rings.js'
import { createStatusItem } from '../src/view/status-item.js'
import { reset, setConfiguration, statusBarItems } from './support/fake-vscode.js'

/**
 * Build a loop over one fake tool whose reads wait until released.
 * @param {object} [options] - How the fake tool behaves.
 * @param {(...args: any[]) => Promise<object | null> | object} [options.read] - Reads the tool's usage, given what the loop reads with.
 * @param {() => object} [options.readSettings] - Reads the settings, in place of settings with the tool turned on.
 * @param {(usage: object | null) => void} [options.render] - Runs before each render is counted, and may throw.
 * @param {() => number} [options.clock] - The loop's clock, which times each pass and read.
 * @param {() => object[]} [options.sources] - Lists the fake tool's inputs.
 * @returns {{ loop: import('../src/refresh.js').RefreshLoop, reads: number[], renders: number[], hides: number[], warnings: string[], debugs: string[] }} The loop, and records of what it did.
 */
function fakeLoop({ read, readSettings: readFakeSettings, render, clock, sources } = {}) {
  /** How many reads and renders ran, and which warnings and debug lines were logged. */
  const reads = [0]
  const renders = [0]
  const hides = [0]
  const warnings = []
  const debugs = []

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
    ...sources && { sources },
  }

  /** The fake tool's item. */
  const item = {
    /**
     * Count the render, after the test's own render, which may throw.
     * @param {object | null} usage - The usage drawn.
     * @returns {void}
     */
    render: usage => {
      render?.(usage)
      renders[0] += 1
    },

    /**
     * Count the hide.
     * @returns {void}
     */
    hide: () => {
      hides[0] += 1
    },
  }

  /** The loop under test. */
  const loop = startRefreshLoop({
    tools: [tool],
    items: new Map([['claude', item]]),

    /**
     * Read the test's settings, or settings with the tool turned on.
     * @returns {object} The settings.
     */
    readSettings: () => readFakeSettings?.() ?? { tools: { claude: { enabled: true, clickCommand: '' } } },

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

      /**
       * Record a debug line.
       * @param {string} message - The line.
       * @returns {void}
       */
      debug: message => {
        debugs.push(message)
      },
    },
    ...clock && { clock },
  })
  return { loop, reads, renders, hides, warnings, debugs }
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

test('times each pass and each tool\'s read, including one that rejects', async () => {
  /** The loop's clock, which the read moves forward, and whether the next read rejects. */
  let clock = 1000
  let rejects = false

  /** A loop whose read takes 30 milliseconds on its clock. */
  const { loop } = fakeLoop({
    /**
     * Move the clock on, then answer or reject.
     * @returns {Promise<object>} The usage.
     */
    read: async () => {
      clock += 30

      if (rejects) throw new Error('read failed')
      return {}
    },

    /**
     * Read the loop's clock.
     * @returns {number} The clock's reading.
     */
    clock: () => clock,
  })

  assert.equal(loop.lastPass(), null)

  await loop.refresh()

  assert.equal(loop.sources('claude')[0].durationMs, 30)
  assert.equal(loop.lastPass().durationMs, 30)
  assert.ok(loop.lastPass().startedAt instanceof Date)

  rejects = true
  clock += 5

  await loop.refresh()

  assert.deepEqual([loop.sources('claude')[0].reason, loop.sources('claude')[0].durationMs], ['unexpected', 30])
  loop.dispose()
})

test('logs a repeated read failure once, by its reason code, with its own text only at the debug level', async () => {
  /** A loop whose reads always fail. */
  const { loop, warnings, debugs } = fakeLoop({
    /**
     * Fail.
     * @returns {Promise<never>} A rejection.
     */
    read: () => Promise.reject(new Error('broken')),
  })

  await loop.refresh()
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(warnings, ["Couldn't read Claude Code usage: unexpected."])
  assert.deepEqual(debugs, ["Couldn't read Claude Code usage: broken"])
})

test('logs each input\'s new failure once by its name and reason code, again after it recovers, and not while a setting switches it off', async () => {
  /** What the fake tool's one input says, pass by pass. */
  const states = [
    { reason: 'invalidResponse' },
    { reason: 'invalidResponse' },
    { reason: 'unreadable' },
    { reason: null },
    { reason: 'unreadable' },
    { reason: 'timeout', isOff: true },
  ]

  /** The state the current pass lists. */
  let current = states[0]

  /** A loop over a tool with one input. */
  const { loop, warnings } = fakeLoop({
    /**
     * List the input's state for this pass.
     * @returns {object[]} The input.
     */
    sources: () => [{ id: 'limits', attemptedAt: new Date(), durationMs: null, succeededAt: null, readingAt: null, ...current }],
  })

  for (const state of states) {
    current = state
    await loop.refresh()
  }

  loop.dispose()

  assert.deepEqual(warnings, [
    'Claude Code input limits failed: invalidResponse.',
    'Claude Code input limits failed: unreadable.',
    'Claude Code input limits failed: unreadable.',
  ])
})

test('gives each tool\'s last usage for the report, keeps it through a failed read, and clears it when a read gives nothing', async () => {
  /** What the next read gives: a usage, a failure, or nothing. */
  let next = 'usage'

  /** The usage the read gives. */
  const usage = { session: null, limits: { fiveHour: null, sevenDay: null, sevenDayFable: null }, plan: null, access: null }

  /** A loop whose read follows `next`. */
  const { loop } = fakeLoop({
    /**
     * Give the usage, fail, or give nothing.
     * @returns {Promise<object | null>} The usage, or null.
     */
    read: async () => {
      if (next === 'fail') throw new Error('broken')
      return next === 'usage' ? usage : null
    },
  })

  assert.equal(loop.lastUsage('claude'), null)

  await loop.refresh()

  assert.equal(loop.lastUsage('claude'), usage)

  next = 'fail'
  await loop.refresh()

  assert.equal(loop.lastUsage('claude'), usage)

  next = 'none'
  await loop.refresh()
  loop.dispose()

  assert.equal(loop.lastUsage('claude'), null)
})

test('skips a pass whose settings read throws, logs it once, and draws on the next pass', async () => {
  /** How many settings reads should still throw. */
  let failing = 2

  /** A loop whose first two settings reads throw. */
  const { loop, reads, renders, warnings } = fakeLoop({
    /**
     * Throw while failing, then read settings with the tool turned on.
     * @returns {object} The settings.
     */
    readSettings: () => {
      if (failing > 0) {
        failing -= 1
        throw new Error('bad settings')
      }

      return { tools: { claude: { enabled: true, clickCommand: '' } } }
    },
  })

  await loop.refresh()
  await loop.refresh()

  assert.deepEqual([reads[0], renders[0]], [0, 0])

  await loop.refresh()
  loop.dispose()

  assert.deepEqual([reads[0], renders[0]], [1, 1])
  assert.deepEqual(warnings, ['Couldn\'t read the settings or the workspace folders, so the items weren\'t refreshed.'])
})

test('logs each setting whose value was ignored once, and again once it is fixed and broken again', async () => {
  /** The settings whose values the next read ignores. */
  let invalidSettings = [{ key: 'statumo.codex.homeDirectoryOverride', isOff: false }, { key: 'statumo.claude.enabled', isOff: true }]

  /** A loop whose settings list the ignored values. */
  const { loop, warnings } = fakeLoop({
    /**
     * Read settings with the tool turned on and the ignored values listed.
     * @returns {object} The settings.
     */
    readSettings: () => ({ tools: { claude: { enabled: true, clickCommand: '' } }, invalidSettings }),
  })

  await loop.refresh()
  await loop.refresh()
  invalidSettings = []
  await loop.refresh()
  invalidSettings = [{ key: 'statumo.codex.homeDirectoryOverride', isOff: false }]
  await loop.refresh()
  loop.dispose()

  assert.deepEqual(warnings, [
    'Statumo can\'t use the value of statumo.codex.homeDirectoryOverride, so it uses the setting\'s default.',
    'Statumo can\'t use the value of statumo.claude.enabled, so it treats the setting as off.',
    'Statumo can\'t use the value of statumo.codex.homeDirectoryOverride, so it uses the setting\'s default.',
  ])
})

test('logs a render that throws as a drawing failure, once, hides the item, and keeps the read as successful', async () => {
  /** Whether the next render throws. */
  let isBroken = true

  /** A loop whose renders throw until fixed. */
  const { loop, renders, hides, warnings } = fakeLoop({
    /**
     * Throw while broken.
     * @returns {void}
     */
    render: () => {
      if (isBroken) throw new Error('bad drawing')
    },
  })

  await loop.refresh()
  await loop.refresh()

  assert.deepEqual([renders[0], hides[0]], [0, 2])
  assert.equal(loop.readFailure('claude'), null)

  isBroken = false
  await loop.refresh()
  loop.dispose()

  assert.equal(renders[0], 1)
  assert.deepEqual(warnings, ['Couldn\'t draw Claude Code usage: unexpected.'])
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

    /**
     * Stand still, so every read takes no time.
     * @returns {number} Always 0.
     */
    clock: () => 0,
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
 * Turn on the controlled clock, with the settings, in the expanded layout so the items show percentages, and the status bar and the clock reset after the test.
 * @param {import('node:test').TestContext} t - The test.
 * @returns {void}
 */
function useClock(t) {
  reset()
  setConfiguration({ 'statumo.claude.configDirectoryOverride': claudeFolder, 'statumo.codex.homeDirectoryOverride': path.join(os.tmpdir(), 'statumo-refresh-codex'), 'statumo.claude.statusBarLayout': 'expanded', 'statumo.codex.statusBarLayout': 'expanded' })
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: startMs })
  t.after(() => mock.timers.reset())
}

test('redraws the last usage against the current clock while reads reject, and recovers', async t => {
  useClock(t)

  /** What the Claude read does at each pass: succeed, reject twice, then recover. */
  const claudeReads = [
    () => ({
      session: { title: 'Chat', cwd: '/work/project', context: { tokens: 20_000, window: 200_000, percent: 10 }, activity: 'idle', statuses: [{ waiting: 'approval', statusAt: minutesIn(0) }], updatedAt: minutesIn(0) },
      limits: { fiveHour: { percentUsed: 40, resetsAt: minutesIn(60), observedAt: minutesIn(0) }, sevenDay: { percentUsed: 20, resetsAt: minutesIn(3 * 1440), observedAt: minutesIn(0) }, sevenDayFable: null },
      plan: 'Max 5x',
      access: 'subscription',
      resets: { availableCount: 3, expiresAt: minutesIn(30) },
      resetsOwner: { accountUuid: 'account-a', configFile: claudeConfigFile },
    }),
    () => Promise.reject(new Error('A reader broke')),
    () => Promise.reject(new Error('A reader broke')),
    () => ({
      session: null,
      limits: { fiveHour: { percentUsed: 5, resetsAt: minutesIn(6 * 60), observedAt: minutesIn(240) }, sevenDay: { percentUsed: 21, resetsAt: minutesIn(3 * 1440), observedAt: minutesIn(240) }, sevenDayFable: null },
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
      return { session: null, limits: { fiveHour: { percentUsed: codexReads, resetsAt: minutesIn(600) }, sevenDay: null, sevenDayFable: null }, plan: null, access: null }
    },
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))

  assert.match(fakes.claude.text, /\s40%\s/)
  assert.match(fakes.claude.accessibilityInformation.label, /waiting for approval/)
  assert.equal(loop.readFailure('claude'), null)

  // Two hours on, the 5-hour limit has reset, the wait has gone unconfirmed, and one grant has expired.
  await passAt(loop, minutesIn(120))

  /** The hover after the first failed pass, when the kept limits were read, and the note on them. */
  const firstHover = fakes.claude.tooltip.value
  const readAt = formatCompactReset(minutesIn(0), minutesIn(120))
  const note = `Using limits from ${readAt}. The last read failed unexpectedly.`

  assert.equal(fakes.claude.isShown, true)
  assert.ok(fakes.claude.text.includes(ringIcon('5h', null)))
  assert.doesNotMatch(fakes.claude.text, /\s0%/)
  assert.ok(fakes.claude.accessibilityInformation.label.includes(`5-hour limit unknown, last read ${readAt}`))
  assert.ok(fakes.claude.accessibilityInformation.label.endsWith(`weekly limit 20% used. ${note}`))
  assert.doesNotMatch(fakes.claude.accessibilityInformation.label, /waiting/)
  assert.match(hoverSection(fakes.claude, '5-hour limit'), />Unknown</)
  assert.ok(hoverSection(fakes.claude, '5-hour limit').includes(`Last read ${readAt}`))
  assert.doesNotMatch(hoverSection(fakes.claude, '5-hour limit'), /<h2>0%/)
  assert.ok(firstHover.split('\n\n---\n\n').at(-1).includes(note))
  assert.ok(hoverSection(fakes.claude, 'Weekly limit').includes(formatResetCountdown(minutesIn(3 * 1440), minutesIn(120))))
  assert.match(hoverSection(fakes.claude, 'Usage Resets'), /<h2>2 /)
  assert.deepEqual(loop.readFailure('claude'), { reason: 'unexpected', attemptedAt: minutesIn(120), succeededAt: minutesIn(0) })
  assert.deepEqual(loop.sources('claude')[0], { id: 'read', attemptedAt: minutesIn(120), durationMs: 0, succeededAt: minutesIn(0), readingAt: minutesIn(0), reason: 'unexpected' })

  await passAt(loop, minutesIn(180))

  assert.notEqual(fakes.claude.tooltip.value, firstHover)
  assert.ok(hoverSection(fakes.claude, 'Weekly limit').includes(formatResetCountdown(minutesIn(3 * 1440), minutesIn(180))))
  assert.match(fakes.codex.text, /\s3%/)

  await passAt(loop, minutesIn(240))

  assert.match(fakes.claude.text, /\s5%\s/)
  assert.doesNotMatch(fakes.claude.tooltip.value, /Using limits/)
  assert.doesNotMatch(fakes.claude.accessibilityInformation.label, /Using limits/)
  assert.equal(loop.readFailure('claude'), null)
  assert.deepEqual(loop.sources('claude')[0], { id: 'read', attemptedAt: minutesIn(240), durationMs: 0, succeededAt: minutesIn(240), readingAt: minutesIn(240), reason: null })
  assert.deepEqual(loop.sources('missing'), [])
  assert.match(fakes.codex.text, /\s4%/)
})

test('shows a kept limit with no reset time as unknown one window length after it was observed', async t => {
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
      return { session: null, limits: { fiveHour: { percentUsed: 30, resetsAt: null, observedAt: minutesIn(-60) }, sevenDay: null, sevenDayFable: null }, plan: null, access: null }
    },
  })

  t.after(() => loop.dispose())

  await passAt(loop, minutesIn(0))
  await passAt(loop, minutesIn(239))

  assert.match(fakes.claude.text, /\s30%/)

  await passAt(loop, minutesIn(240))

  assert.ok(fakes.claude.accessibilityInformation.label.includes(`5-hour limit unknown, last read ${formatCompactReset(minutesIn(-60), minutesIn(240))}`))
  assert.match(hoverSection(fakes.claude, '5-hour limit'), />Unknown</)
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
    codex: () => (isBroken ? Promise.reject(new Error('A reader broke')) : { session, limits: { fiveHour: null, sevenDay: null, sevenDayFable: null }, plan: null, access: null }),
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
    () => ({ session: null, limits: { fiveHour: { percentUsed: 10, resetsAt: minutesIn(60) }, sevenDay: null, sevenDayFable: null }, plan: null, access: null }),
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

  setConfiguration({ 'statumo.codex.homeDirectoryOverride': path.join(os.tmpdir(), 'statumo-refresh-codex-other') })
  await passAt(loop, minutesIn(1))

  assert.equal(fakes.claude.isShown, false)
  assert.equal(fakes.codex.isShown, false)
  assert.equal(fakes.gemini.isShown, false)
  assert.ok(!fakes.claude.log.some(([name]) => name === 'show'))
  assert.ok(!fakes.gemini.log.some(([name]) => name === 'show'))
  assert.equal(loop.readFailure('gemini').succeededAt, null)
})
