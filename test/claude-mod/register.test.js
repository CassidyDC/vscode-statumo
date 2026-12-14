/**
 * Usage mod tests.
 * @file Run the Usage mod's hooks against a fake mod runtime, and check that Statumo's readers accept the files it writes, including each process's wait on the person.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createLimitsReader } from '../../src/providers/claude/limits.js'
import { createSessionReader, createStatusReader, modFileFormats } from '../../src/providers/claude/sessions.js'

/**
 * How many fresh copies of the mod the tests have loaded, so each gets its own module state.
 * @type {{ count: number }}
 */
const loads = { count: 0 }

/**
 * Load a fresh copy of the mod, as Claude Code does in a new process or on a reload, and collect the
 * hooks it registers by pattern.
 * @param {number} [version] - The file format the copy writes, in place of its own.
 * @returns {Promise<Map<string, Function>>} The hooks.
 */
async function loadMod(version) {
  /** The hooks the copy registers. */
  const hooks = new Map()

  loads.count += 1

  /** The mod's copy. */
  const { register } = await import(`../../claude-mod/hooks/register.js?load=${loads.count}`)

  register((name, hook) => {
    assert.ok(!hooks.has(name), `${name} registered twice`)
    hooks.set(name, hook)
  }, {}, version)

  return hooks
}

/**
 * The hooks of the copy most tests share.
 * @type {Map<string, Function>}
 */
let hooks

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-mod-'))
  hooks = await loadMod()
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * Each fake runtime's wait for its calls to settle, by runtime.
 * @type {WeakMap<object, () => Promise<void>>}
 */
const drains = new WeakMap()

/**
 * A timer the fake runtime records instead of starting.
 * @typedef {{ ms: number, fn: () => void, isCancelled: boolean, cancel: () => boolean }} FakeTimer
 */

/**
 * Record a timer instead of starting one.
 * @param {FakeTimer[]} list - Where the timer is recorded.
 * @param {number} ms - The timer's wait or period.
 * @param {() => void} fn - What runs when it fires.
 * @returns {FakeTimer} The recorded timer.
 */
function recordTimer(list, ms, fn) {
  /** The recorded timer. */
  const timer = {
    ms,
    fn,
    isCancelled: false,

    /**
     * Mark the timer canceled.
     * @returns {boolean} True.
     */
    cancel: () => (timer.isCancelled = true),
  }

  list.push(timer)

  return timer
}

/**
 * Create a fake mod runtime for one session, which writes files to disk and records each path once
 * written, and keeps the timers the mod starts so a test can run them: repeating ones in `timers`, and
 * one-off ones in `delays`.
 * @param {object} session - The session the runtime reports.
 * @param {string | undefined} session.transcriptPath - The session's transcript path.
 * @param {string | null} session.id - The session's id.
 * @param {string} [session.cwd] - The session's project root.
 * @param {object} [session.context] - The live context reading `$.session.usage()` returns.
 * @param {object} [session.state] - The state snapshot `$.session.info()` returns.
 * @param {boolean} [session.canWaitUntil] - Whether the runtime offers `$.session.waitUntil`, which records what it's handed.
 * @returns {{ $: object, session: object, writes: string[], removes: string[], timers: FakeTimer[], delays: FakeTimer[], handed: Array<Promise<unknown>> }} The runtime, the session it reports now, the paths it wrote and removed, in order, its timers, and the work handed to `waitUntil`.
 */
function fakeRuntime({ transcriptPath, id, cwd = '/work/project', context = {}, state, canWaitUntil = false }) {
  /** The session the runtime reports now, which a test can switch to another, as a `/clear` does. */
  const current = { transcriptPath, id, cwd, context, state }

  /** The paths written and removed, in order, the timers started, the work handed on, and the calls in flight. */
  const writes = []
  const removes = []
  const timers = []
  const delays = []
  const handed = []
  const pending = { count: 0 }

  /**
   * Count a call while it's in flight, so a test can wait for the runtime to go quiet.
   * @param {(...args: any[]) => Promise<unknown>} call - The call.
   * @returns {(...args: any[]) => Promise<unknown>} The counted call.
   */
  const counted = call => async (...args) => {
    pending.count += 1

    try {
      return await call(...args)
    } finally {
      pending.count -= 1
    }
  }

  /** The runtime's API. */
  const $ = {
    session: {
      /**
       * Report the session's transcript path and state.
       * @returns {Promise<{ transcriptPath: string | undefined, state?: object }>} The session's info.
       */
      info: counted(async () => ({ transcriptPath: current.transcriptPath, ...(current.state && { state: current.state }) })),

      /**
       * Report the session's id.
       * @returns {Promise<string | null>} The id.
       */
      id: counted(async () => current.id),

      /**
       * Report the session's project root.
       * @returns {Promise<string>} The project root.
       */
      root: counted(async () => current.cwd),

      /**
       * Report the session's live usage.
       * @returns {Promise<{ context: object }>} The usage.
       */
      usage: counted(async () => ({ context: current.context })),
    },
    fs: {
      /**
       * Write a file, creating its folder, and record its path once it's written, so a test that waits
       * for a write it didn't await, such as a heartbeat's, never reads the file half-written.
       * @param {string} filePath - The file.
       * @param {string} text - The file's text.
       * @returns {Promise<void>} Resolves once written.
       */
      write: counted(async (filePath, text) => {
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        await fs.writeFile(filePath, text)
        writes.push(filePath)
      }),

      /**
       * Remove a file, and record its path.
       * @param {string} filePath - The file.
       * @returns {Promise<void>} Resolves once removed.
       */
      remove: counted(async filePath => {
        await fs.rm(filePath)
        removes.push(filePath)
      }),
    },
    clock: {
      /**
       * Report the current time.
       * @returns {Promise<number>} Milliseconds since the epoch.
       */
      now: counted(async () => Date.now()),

      /**
       * Record a one-off timer instead of starting one.
       * @param {number} ms - The wait.
       * @param {() => void} fn - What runs once it has passed.
       * @returns {FakeTimer} The timer.
       */
      after: (ms, fn) => recordTimer(delays, ms, fn),

      /**
       * Record a repeating timer instead of starting one.
       * @param {number} ms - The period.
       * @param {() => void} fn - What runs each period.
       * @returns {FakeTimer} The timer.
       */
      every: (ms, fn) => recordTimer(timers, ms, fn),
    },
  }

  if (canWaitUntil) {
    /**
     * Record the work a headless run would wait for at its exit.
     * @param {Promise<unknown>} work - The work.
     * @returns {void}
     */
    $.session.waitUntil = work => {
      handed.push(work)
    }
  }

  drains.set($, async () => {
    for (let turn = 0, quiet = 0; quiet < 3; turn++) {
      if (turn > 2000) throw new Error('The fake runtime never went quiet.')

      await new Promise(resolve => setImmediate(resolve))
      quiet = pending.count ? 0 : quiet + 1
    }
  })

  return { $, session: current, writes, removes, timers, delays, handed }
}

/**
 * Wait until none of the fake runtime's calls is in flight, so the mod's queued writes have landed.
 * @param {object} $ - The fake runtime.
 * @returns {Promise<void>} Resolves once the runtime is quiet.
 */
async function drain($) {
  await drains.get($)()
}

/**
 * Fire the fake runtime's one-off timers that wait `ms` milliseconds and haven't fired or been canceled.
 * @param {FakeTimer[]} delays - The runtime's one-off timers.
 * @param {number} ms - The wait of the timers to fire.
 * @returns {number} How many fired.
 */
function fire(delays, ms) {
  /** The timers that fire. */
  const due = delays.filter(timer => timer.ms === ms && !timer.isCancelled)

  for (const timer of due) {
    timer.cancel()
    timer.fn()
  }

  return due.length
}

/**
 * Hold the fake runtime's file writes and removals until the test lets each go.
 * @param {object} $ - The fake runtime.
 * @returns {{ held: Array<{ kind: 'write' | 'remove', filePath: string, go: () => Promise<void> }>, release: () => Promise<void> }} The held operations, in the order they started, and a release that lets them all go, and every later one, until the runtime is quiet.
 */
function holdFiles($) {
  /** The real write and removal, and the operations held. */
  const { write, remove } = $.fs
  const held = []

  /**
   * Hold a write.
   * @param {string} filePath - The file.
   * @param {string} text - The file's text.
   * @returns {Promise<void>} Resolves once let go and written.
   */
  $.fs.write = (filePath, text) => new Promise((resolve, reject) => {
    held.push({
      kind: 'write',
      filePath,

      /**
       * Let the write go.
       * @returns {Promise<void>} Resolves once written or failed.
       */
      go: () => write(filePath, text).then(resolve, reject),
    })
  })

  /**
   * Hold a removal.
   * @param {string} filePath - The file.
   * @returns {Promise<void>} Resolves once let go and removed.
   */
  $.fs.remove = filePath => new Promise((resolve, reject) => {
    held.push({
      kind: 'remove',
      filePath,

      /**
       * Let the removal go.
       * @returns {Promise<void>} Resolves once removed or failed.
       */
      go: () => remove(filePath).then(resolve, reject),
    })
  })

  return {
    held,

    /**
     * Stop holding, and let every held operation go, one at a time, until none is left.
     * @returns {Promise<void>} Resolves once the runtime is quiet.
     */
    release: async () => {
      $.fs.write = write
      $.fs.remove = remove

      do {
        while (held.length) await held.shift().go()

        await drain($)
      } while (held.length)
    },
  }
}

/**
 * Run one of the mod's hooks with a `next` that records the event it passes on. A `session.*` event
 * goes to the namespace hook, with `next.event` naming it, as Claude Code dispatches it.
 * @param {string} name - The event's name.
 * @param {object} $ - The fake runtime.
 * @param {object} event - The event.
 * @param {Map<string, Function>} [from] - The hooks of the mod copy to run.
 * @param {object} [options] - How the hook runs.
 * @param {boolean} [options.isDrained] - Whether to wait for the mod's queued writes once the hook returns.
 * @param {{ ms: number, remainingMs: number }} [options.budget] - The bound `next.budget` reads, when the runtime has one.
 * @returns {Promise<{ result: unknown, passed: object[] }>} What the hook returned, and the events it passed on.
 */
async function runHook(name, $, event, from = hooks, { isDrained = true, budget } = {}) {
  /** The events passed on, and the hook that hears the event. */
  const passed = []
  const hook = from.get(name.startsWith('session.') ? 'session.*' : name)

  /**
   * Pass the event on, recording it.
   * @param {object} nextEvent - The event passed on.
   * @returns {Promise<string>} The next hook's result.
   */
  const next = async nextEvent => {
    passed.push(nextEvent)
    return 'next result'
  }

  next.event = name

  if (budget) next.budget = budget

  /** What the hook returned. */
  const result = await hook($, event, next)

  if (isDrained) await drain($)

  return { result, passed }
}

/**
 * Start one of the mod's hooks without waiting for it, and record when it passes its event on.
 * @param {string} name - The event's name.
 * @param {object} $ - The fake runtime.
 * @param {object} event - The event.
 * @param {Map<string, Function>} from - The hooks of the mod copy to run.
 * @param {{ ms: number, remainingMs: number }} [budget] - The bound `next.budget` reads, when the runtime has one.
 * @returns {{ passed: object[], done: Promise<unknown> }} The events passed on so far, and the hook's run.
 */
function startHook(name, $, event, from, budget) {
  /** The events passed on. */
  const passed = []

  /**
   * Pass the event on, recording it.
   * @param {object} nextEvent - The event passed on.
   * @returns {Promise<string>} The next hook's result.
   */
  const next = async nextEvent => {
    passed.push(nextEvent)
    return 'next result'
  }

  next.event = name

  if (budget) next.budget = budget

  return { passed, done: from.get(name.startsWith('session.') ? 'session.*' : name)($, event, next) }
}

/**
 * Let pending promises settle without waiting for the runtime to go quiet.
 * @returns {Promise<void>} Resolves after a few turns of the event loop.
 */
async function settle() {
  for (let index = 0; index < 20; index++) await new Promise(resolve => setImmediate(resolve))
}

/**
 * A transcript path inside a config folder's `projects/` folder.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @returns {string} The transcript path.
 */
function transcriptIn(configDirectory, id) {
  return path.join(configDirectory, 'projects', '-work-project', `${id}.jsonl`)
}

/**
 * Read the statuses Statumo sees for a session.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @returns {Promise<Array<{ waiting: string | null }>>} Each live process's wait.
 */
async function readWaits(configDirectory, id) {
  return (await createStatusReader()(configDirectory, id)).map(({ waiting }) => ({ waiting }))
}

test('registers the session events through their namespace, so Claude Code versions without session.state still load it', () => {
  assert.deepEqual([...hooks.keys()].sort(), ['classic.SessionStart', 'session.*', 'turn.complete', 'turn.start'])
})

test('a measurement writes session and limits files that the readers accept', async () => {
  /** The config folder, the session's transcript, and the fake runtime. */
  const configDirectory = path.join(root, 'measure')
  const transcriptPath = transcriptIn(configDirectory, 'session-a')
  const { $, writes } = fakeRuntime({ transcriptPath, id: 'session-a' })

  /** The measurement the hook is given. */
  const event = {
    context: { tokens: 48_300, window: 1_000_000, percent: 5, extra: 'dropped' },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 16, resetsAt: '2026-11-22T14:30:00.000Z' },
      { kind: 'seven_day', percentUsed: 39, resetsAt: '2026-11-27T09:00:00.000Z' },
    ],
  }

  /** When the measurement ran. */
  const before = Date.now()

  /** The hook's result. */
  const { result, passed } = await runHook('session.measure', $, event)

  assert.equal(result, 'next result')
  assert.deepEqual(passed, [event])
  assert.deepEqual(writes, [
    `${configDirectory}/statumo/sessions/session-a.json`,
    `${configDirectory}/statumo/limits.json`,
  ])

  /** What Statumo reads from the files. */
  const [session] = await createSessionReader()(configDirectory)
  const limits = await createLimitsReader()(configDirectory)

  assert.equal(session.id, 'session-a')
  assert.equal(session.cwd, '/work/project')
  assert.equal(session.transcriptPath, transcriptPath)
  assert.deepEqual(session.context, { tokens: 48_300, window: 1_000_000, percent: 5 })
  assert.ok(session.updatedAt.getTime() >= before && session.updatedAt.getTime() <= Date.now())
  assert.deepEqual(limits.limits, {
    fiveHour: { percentUsed: 16, resetsAt: new Date('2026-11-22T14:30:00.000Z') },
    sevenDay: { percentUsed: 39, resetsAt: new Date('2026-11-27T09:00:00.000Z') },
    sevenDayFable: null,
  })
})

test('a measurement without limits keeps the last limits file, and nulls unreported context values', async () => {
  /** The config folder, the fake runtime, and the limits file another session wrote. */
  const configDirectory = path.join(root, 'no-limits')
  const { $, writes } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-b'), id: 'session-b' })
  const limitsPath = path.join(configDirectory, 'statumo', 'limits.json')
  const limitsText = JSON.stringify({ rateLimits: [{ kind: 'five_hour', percentUsed: 70 }] })

  await fs.mkdir(path.dirname(limitsPath), { recursive: true })
  await fs.writeFile(limitsPath, limitsText)
  await runHook('session.measure', $, { context: { tokens: 1200, percent: Number.NaN } })

  assert.deepEqual(writes, [`${configDirectory}/statumo/sessions/session-b.json`])
  assert.equal(await fs.readFile(limitsPath, 'utf8'), limitsText)

  /** What Statumo reads from the session file. */
  const [session] = await createSessionReader()(configDirectory)

  assert.deepEqual(session.context, { tokens: 1200, window: null, percent: null })
})

test('a session start writes the live context and this process\'s status without limits, except at startup', async () => {
  /** The config folder. */
  const configDirectory = path.join(root, 'start')

  /** The fake runtime, with a live context reading. */
  const { $, writes } = fakeRuntime({
    transcriptPath: transcriptIn(configDirectory, 'session-c'),
    id: 'session-c',
    context: { tokens: 9000, window: 200_000, percent: 4.5 },
  })

  /** The classic startup event, which the mod only passes on. */
  const startup = await runHook('classic.SessionStart', $, { source: 'startup' })

  assert.deepEqual(startup.passed, [{ source: 'startup' }])
  assert.deepEqual(writes, [])

  await runHook('classic.SessionStart', $, { source: 'resume' })
  await runHook('session.start', $, {})

  assert.deepEqual(writes.filter(filePath => filePath.endsWith('session-c.json')).length, 2)
  assert.ok(writes.every(filePath => filePath.startsWith(`${configDirectory}/statumo/sessions/session-c`)))

  /** What Statumo reads from the session file. */
  const [session] = await createSessionReader()(configDirectory)

  assert.deepEqual(session.context, { tokens: 9000, window: 200_000, percent: 4.5 })
  assert.deepEqual(await readWaits(configDirectory, 'session-c'), [{ waiting: null }])
})

test('finds the config folder from Windows transcript paths, and skips sessions it cannot place', async () => {
  /** A Windows transcript path's runtime. */
  const windows = fakeRuntime({ transcriptPath: 'C:\\Users\\you\\.claude\\projects\\C--work\\session-d.jsonl', id: 'session-d' })

  /**
   * Keep the Windows runtime from writing to disk; only the path it picks matters.
   * @param {string} filePath - The file.
   * @returns {Promise<void>} Resolves at once.
   */
  windows.$.fs.write = async filePath => {
    windows.writes.push(filePath)
  }

  await runHook('session.measure', windows.$, { context: {} })

  assert.deepEqual(windows.writes, ['C:\\Users\\you\\.claude/statumo/sessions/session-d.json'])

  /** Runtimes whose session has no transcript in a `projects/` folder, or no id. */
  const unplaced = [
    fakeRuntime({ transcriptPath: undefined, id: 'session-e' }),
    fakeRuntime({ transcriptPath: path.join(root, 'elsewhere', 'session-f.jsonl'), id: 'session-f' }),
    fakeRuntime({ transcriptPath: transcriptIn(path.join(root, 'no-id'), 'session-g'), id: null }),
  ]

  for (const { $, writes } of unplaced) {
    /** The hook's result. */
    const { result } = await runHook('session.measure', $, { context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 1 }] })

    assert.equal(result, 'next result')
    assert.deepEqual(writes, [])
  }
})

test('a failed report still passes the event on', async () => {
  /** A runtime whose writes fail. */
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(path.join(root, 'failing'), 'session-h'), id: 'session-h' })

  /**
   * Fail every write.
   * @returns {Promise<never>} Rejects.
   */
  $.fs.write = async () => {
    throw new Error('disk full')
  }

  /** The measurement, start, state, and other session events' results. */
  const measured = await runHook('session.measure', $, { context: {} })
  const started = await runHook('session.start', $, {})
  const changed = await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' })
  const other = await runHook('session.append', $, { message: {} })

  assert.equal(measured.result, 'next result')
  assert.equal(started.result, 'next result')
  assert.equal(changed.result, 'next result')
  assert.deepEqual(other.passed, [{ message: {} }])
})

test('marks the session working while a main-loop turn runs, with a heartbeat, and idle once it ends', async () => {
  /** The config folder and the fake runtime. */
  const configDirectory = path.join(root, 'activity')
  const { $, writes, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-i'), id: 'session-i' })
  const sessionPath = `${configDirectory}/statumo/sessions/session-i.json`

  /**
   * Read the activity Statumo sees in the session file.
   * @returns {Promise<string | null>} The activity.
   */
  const readActivity = async () => (await createSessionReader()(configDirectory))[0].activity

  /** A subagent's start, which leaves the session as it was. */
  const subagent = await runHook('turn.start', $, { agentId: 'agent-1', turnId: 't0', text: '' })

  assert.equal(subagent.result, 'next result')
  assert.deepEqual(writes, [])

  await runHook('turn.start', $, { turnId: 't1', text: 'hi' })

  assert.equal(await readActivity(), 'working')
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 60_000)

  await runHook('session.measure', $, { context: { percent: 3 } })

  assert.equal(await readActivity(), 'working')

  /** How many times the session file was written before the heartbeat. */
  const sessionWrites = writes.filter(filePath => filePath === sessionPath).length

  timers[0].fn()
  await drain($)

  assert.equal(writes.filter(filePath => filePath === sessionPath).length, sessionWrites + 1)

  await runHook('turn.complete', $, { turnId: 't1', reason: 'aborted' })

  assert.equal(await readActivity(), 'idle')
  assert.equal(timers.length, 1)

  /** How many times the session file was written once idle. */
  const idleWrites = writes.filter(filePath => filePath === sessionPath).length

  timers[0].fn()
  await drain($)

  assert.equal(writes.filter(filePath => filePath === sessionPath).length, idleWrites)
  assert.equal(writes.at(-1), `${configDirectory}/statumo/sessions/session-i.status/${path.basename(writes.at(-1))}`)
})

test('marks the session idle when it ends, stops its heartbeat, and removes this process\'s status', async () => {
  /** The config folder and the fake runtime. */
  const configDirectory = path.join(root, 'end')
  const { $, removes, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-j'), id: 'session-j' })

  await runHook('turn.start', $, { turnId: 't1', text: '' })

  assert.deepEqual(await readWaits(configDirectory, 'session-j'), [{ waiting: null }])

  /** The end hook's result. */
  const ended = await runHook('session.end', $, { reason: 'exit', sessionId: 'session-j' })

  assert.equal(ended.result, 'next result')
  assert.equal((await createSessionReader()(configDirectory))[0].activity, 'idle')
  assert.equal(timers[0].isCancelled, true)
  assert.equal(removes.length, 1)
  assert.deepEqual(await readWaits(configDirectory, 'session-j'), [])
})

test('marks an ended status where Claude Code can\'t remove files, which Statumo skips', async () => {
  /** The config folder and a runtime without `$.fs.remove`. */
  const configDirectory = path.join(root, 'end-no-remove')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-k'), id: 'session-k' })

  delete $.fs.remove

  await runHook('turn.start', $, { turnId: 't1', text: '' })
  await runHook('session.end', $, { reason: 'exit' })

  /** The status files left. */
  const files = await fs.readdir(path.join(configDirectory, 'statumo', 'sessions', 'session-k.status'))

  assert.equal(files.length, 1)
  assert.deepEqual(await readWaits(configDirectory, 'session-k'), [])
})

test('reports a wait as soon as the state changes, by its reason, and clears it', async () => {
  /** The config folder and the fake runtime. */
  const configDirectory = path.join(root, 'waits')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-l'), id: 'session-l' })

  /** Each state and the wait Statumo then reads. */
  const steps = [
    [{ status: 'busy' }, null],
    [{ status: 'waiting', waitingFor: 'permission prompt' }, 'approval'],
    [{ status: 'busy' }, null],
    [{ status: 'waiting', waitingFor: 'input needed' }, 'input'],
    [{ status: 'waiting', waitingFor: 'sandbox request' }, 'approval'],
    [{ status: 'waiting', waitingFor: 'goal proposal' }, 'other'],
    [{ status: 'waiting', waitingFor: 'dialog open' }, null],
    [{ status: 'waiting' }, 'other'],
    [{ status: 'idle' }, null],
  ]

  for (const [state, waiting] of steps) {
    /** The state hook's result. */
    const { result } = await runHook('session.state', $, state)

    assert.equal(result, 'next result')
    assert.deepEqual(await readWaits(configDirectory, 'session-l'), [{ waiting }], JSON.stringify(state))
  }
})

test('keeps the turn as it was under a wait, so the session shows working or idle again once it clears', async () => {
  /** The config folder and the fake runtime. */
  const configDirectory = path.join(root, 'overlay')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-m'), id: 'session-m' })

  /**
   * Read the activity Statumo sees in the session file.
   * @returns {Promise<string | null>} The activity.
   */
  const readActivity = async () => (await createSessionReader()(configDirectory))[0].activity

  await runHook('turn.start', $, { turnId: 't1', text: '' })
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' })

  assert.equal(await readActivity(), 'working')
  assert.deepEqual(await readWaits(configDirectory, 'session-m'), [{ waiting: 'approval' }])

  await runHook('session.state', $, { status: 'busy' })

  assert.equal(await readActivity(), 'working')
  assert.deepEqual(await readWaits(configDirectory, 'session-m'), [{ waiting: null }])

  await runHook('turn.complete', $, { turnId: 't1' })
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' })

  assert.equal(await readActivity(), 'idle')
  assert.deepEqual(await readWaits(configDirectory, 'session-m'), [{ waiting: 'approval' }])
})

test('rewrites a waiting session\'s status on each heartbeat without moving its chat time', async () => {
  /** The config folder, the fake runtime, and the session file. */
  const configDirectory = path.join(root, 'wait-heartbeat')
  const { $, writes, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-n'), id: 'session-n' })
  const sessionPath = `${configDirectory}/statumo/sessions/session-n.json`

  await runHook('session.start', $, {})
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'input needed' })

  /** The chat's time, and how many writes there were, before the heartbeat. */
  const chatAt = (await createSessionReader()(configDirectory))[0].updatedAt.getTime()
  const before = writes.length

  await new Promise(resolve => setTimeout(resolve, 5))
  timers[0].fn()
  await drain($)

  assert.equal(writes.length, before + 1)
  assert.notEqual(writes.at(-1), sessionPath)
  assert.equal((await createSessionReader()(configDirectory))[0].updatedAt.getTime(), chatAt)
  assert.deepEqual(await readWaits(configDirectory, 'session-n'), [{ waiting: 'input' }])
})

test('clears a wait even when the live context read fails, and writes the last context reading', async () => {
  /** The config folder and the fake runtime, whose usage read fails. */
  const configDirectory = path.join(root, 'usage-fails')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-o'), id: 'session-o' })

  await runHook('session.measure', $, { context: { tokens: 500, window: 1000, percent: 50 } })

  /**
   * Fail the live usage read.
   * @returns {Promise<never>} Rejects.
   */
  $.session.usage = async () => {
    throw new Error('not ready')
  }

  await runHook('turn.start', $, { turnId: 't1', text: '' })

  /** The session Statumo reads. */
  const [session] = await createSessionReader()(configDirectory)

  assert.equal(session.activity, 'working')
  assert.deepEqual(session.context, { tokens: 500, window: 1000, percent: 50 })

  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' })
  await runHook('session.state', $, { status: 'idle' })

  assert.deepEqual(await readWaits(configDirectory, 'session-o'), [{ waiting: null }])
})

test('seeds a wait from the state snapshot when it loads into a waiting session', async () => {
  /** A fresh copy of the mod, the config folder, and a runtime whose session already waits. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'seed')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-p'), id: 'session-p', state: { status: 'waiting', waitingFor: 'permission prompt' } })

  await runHook('session.measure', $, { context: {} }, fresh)

  assert.deepEqual(await readWaits(configDirectory, 'session-p'), [{ waiting: 'approval' }])
})

test('a state event that arrives while the state snapshot is read wins over the snapshot', async () => {
  /** A fresh copy of the mod, the config folder, and the runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'overtaken')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-q'), id: 'session-q' })

  /** The transcript, and the first info read, the state snapshot, which stays pending until the test answers it. */
  const transcriptPath = transcriptIn(configDirectory, 'session-q')
  const snapshot = { reads: 0, resolve: null }

  /**
   * Answer the first info read with a snapshot that resolves later, and the rest at once.
   * @returns {Promise<object>} The session's info.
   */
  $.session.info = () => {
    snapshot.reads += 1

    if (snapshot.reads > 1) return Promise.resolve({ transcriptPath })

    return new Promise(resolve => {
      /**
       * Answer the snapshot read with a state.
       * @param {object} state - The session's state.
       * @returns {void}
       */
      snapshot.resolve = state => resolve({ transcriptPath, state })
    })
  }

  await runHook('session.measure', $, { context: {} }, fresh, { isDrained: false })

  // The re-raised state arrives while the snapshot is read, and only then does the stale snapshot land.
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'input needed' }, fresh, { isDrained: false })
  snapshot.resolve({ status: 'waiting', waitingFor: 'permission prompt' })
  await drain($)

  assert.deepEqual(await readWaits(configDirectory, 'session-q'), [{ waiting: 'input' }])

  await runHook('session.state', $, { status: 'busy' }, fresh)

  assert.deepEqual(await readWaits(configDirectory, 'session-q'), [{ waiting: null }])
})

test('runs one session\'s writes in order, so a held heartbeat\'s status write comes before the end removes it', async () => {
  /** A fresh copy of the mod, the config folder, and the runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'queue')
  const { $, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-r'), id: 'session-r' })

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh)
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' }, fresh)

  /** The writes held until the test lets them go. */
  const files = holdFiles($)

  timers[0].fn()
  await settle()

  /** The end, which waits behind the held heartbeat. */
  const ending = runHook('session.end', $, { reason: 'clear', sessionId: 'session-r' }, fresh, { isDrained: false })

  await settle()
  await files.release()
  await ending

  assert.equal((await createSessionReader()(configDirectory))[0].activity, 'idle')
  assert.deepEqual(await readWaits(configDirectory, 'session-r'), [])
})

test('ends one session and starts the next when the process switches chats', async () => {
  /** A fresh copy of the mod, the config folder, and the runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'switch')
  const runtime = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-s'), id: 'session-s' })

  await runHook('session.start', runtime.$, {}, fresh)
  await runHook('session.state', runtime.$, { status: 'waiting', waitingFor: 'input needed' }, fresh)
  await runHook('session.end', runtime.$, { reason: 'clear' }, fresh)

  /** The same process's runtime on the next chat. */
  const next = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-t'), id: 'session-t' })

  await runHook('session.start', next.$, {}, fresh)
  await runHook('session.state', next.$, { status: 'waiting', waitingFor: 'permission prompt' }, fresh)

  assert.deepEqual(await readWaits(configDirectory, 'session-s'), [])
  assert.deepEqual(await readWaits(configDirectory, 'session-t'), [{ waiting: 'approval' }])
})

test('writes a status file per process, so Statumo sees when two processes report one chat', async () => {
  /** Two copies of the mod, as two processes, the config folder, and each process's runtime. */
  const [first, second] = [await loadMod(), await loadMod()]
  const configDirectory = path.join(root, 'two-processes')
  const transcriptPath = transcriptIn(configDirectory, 'session-u')

  await runHook('session.start', fakeRuntime({ transcriptPath, id: 'session-u' }).$, {}, first)
  await runHook('session.state', fakeRuntime({ transcriptPath, id: 'session-u' }).$, { status: 'waiting', waitingFor: 'permission prompt' }, second)

  /** The waits Statumo reads, in any order. */
  const waits = (await readWaits(configDirectory, 'session-u')).map(({ waiting }) => waiting).sort()

  assert.deepEqual(waits, ['approval', null])
})

test('names the format Statumo reads in every file it writes', async () => {
  /** The config folder, the session's transcript, and the fake runtime. */
  const configDirectory = path.join(root, 'format')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-u'), id: 'session-u' })

  await runHook('session.start', $, {})
  await runHook('session.measure', $, { context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 16 }] })

  /** The status files' folder. */
  const statuses = path.join(configDirectory, 'statumo', 'sessions', 'session-u.status')

  /** Each file the mod wrote. */
  const files = [
    path.join(configDirectory, 'statumo', 'sessions', 'session-u.json'),
    path.join(configDirectory, 'statumo', 'limits.json'),
    ...(await fs.readdir(statuses)).map(name => path.join(statuses, name)),
  ]

  assert.equal(files.length, 3)

  for (const file of files) assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).version, modFileFormats.write, file)
})

test('Statumo still reads the files of the previous mod, which name no format', async () => {
  /** The config folder, its session files' folder, and the chat time, as the mod before 0.6.0 wrote them. */
  const configDirectory = path.join(root, 'previous-mod')
  const sessions = path.join(configDirectory, 'statumo', 'sessions')
  const chatAt = Date.now() - 1_000

  await fs.mkdir(path.join(sessions, 'session-v.status'), { recursive: true })
  await fs.writeFile(path.join(sessions, 'session-v.json'), JSON.stringify({ cwd: '/work/project', transcriptPath: transcriptIn(configDirectory, 'session-v'), context: { tokens: 10, window: 100, percent: 10 }, activity: 'working', chatAt }))
  await fs.writeFile(path.join(sessions, 'session-v.status', 'process-v.json'), JSON.stringify({ waiting: 'approval', statusAt: chatAt }))
  await fs.writeFile(path.join(configDirectory, 'statumo', 'limits.json'), JSON.stringify({ rateLimits: [{ kind: 'seven_day', percentUsed: 39 }] }))

  /** The readers, and what they read. */
  const readSessions = createSessionReader()
  const readLimits = createLimitsReader()
  const [session] = await readSessions(configDirectory)
  const limits = await readLimits(configDirectory)

  assert.deepEqual([session.id, session.activity, session.updatedAt.getTime()], ['session-v', 'working', chatAt])
  assert.equal(readSessions.reason(), null)
  assert.deepEqual(await readWaits(configDirectory, 'session-v'), [{ waiting: 'approval' }])
  assert.equal(limits.limits.sevenDay.percentUsed, 39)
  assert.equal(readLimits.reason(), null)
})

test('a mod that writes a newer format is read by a Statumo taught it, and skipped with newerFormat by one that isn\'t', async () => {
  /** The config folder, a copy of the mod that writes format 2, and its fake runtime. */
  const configDirectory = path.join(root, 'newer-mod')
  const newer = await loadMod(2)
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-w'), id: 'session-w' })

  await runHook('session.start', $, {}, newer)
  await runHook('session.measure', $, { context: { tokens: 5 }, rateLimits: [{ kind: 'five_hour', percentUsed: 16 }] }, newer)

  /** Readers that know format 2, and readers that don't. */
  const taught = { write: 1, oldest: 1, newest: 2 }
  const readSessions = createSessionReader()
  const readLimits = createLimitsReader()

  assert.equal((await createSessionReader(taught)(configDirectory))[0].id, 'session-w')
  assert.equal((await createLimitsReader(taught)(configDirectory)).limits.fiveHour.percentUsed, 16)
  assert.equal((await createStatusReader(taught)(configDirectory, 'session-w')).length, 1)
  assert.deepEqual(await readSessions(configDirectory), [])
  assert.equal(readSessions.reason(), 'newerFormat')
  assert.equal(await readLimits(configDirectory), null)
  assert.equal(readLimits.reason(), 'newerFormat')
})

/**
 * Read one session's file as the mod wrote it.
 * @param {string} configDirectory - The Claude config folder.
 * @param {string} id - The session's id.
 * @returns {Promise<{ cwd: string, transcriptPath: string, context: object, activity: string, chatAt: number }>} The file's contents.
 */
async function readSessionFile(configDirectory, id) {
  return JSON.parse(await fs.readFile(path.join(configDirectory, 'statumo', 'sessions', `${id}.json`), 'utf8'))
}

test('every handler but session.end\'s passes its event on before its writes finish', async () => {
  /** A fresh copy of the mod, the config folder, the fake runtime, and its held writes. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'pass-at-once')
  const { $, writes } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x1'), id: 'session-x1' })
  const files = holdFiles($)

  /** Each event the mod handles, other than the end. */
  const events = [
    ['classic.SessionStart', { source: 'resume' }],
    ['session.start', {}],
    ['turn.start', { turnId: 't1', text: '' }],
    ['session.state', { status: 'waiting', waitingFor: 'permission prompt' }],
    ['session.measure', { context: { percent: 3 }, rateLimits: [{ kind: 'five_hour', percentUsed: 16 }] }],
    ['turn.complete', { turnId: 't1' }],
  ]

  for (const [name, event] of events) {
    /** The hook's result, and what it passed on, while its writes are held. */
    const { result, passed } = await runHook(name, $, event, fresh, { isDrained: false })

    assert.equal(result, 'next result', name)
    assert.deepEqual(passed, [event], name)
  }

  await drain($)

  assert.equal(files.held.length, 1)
  assert.deepEqual(writes, [])

  await files.release()

  /** What Statumo reads once the writes land. */
  const [session] = await createSessionReader()(configDirectory)

  assert.equal(session.activity, 'idle')
  assert.deepEqual(await readWaits(configDirectory, 'session-x1'), [{ waiting: 'approval' }])
  assert.equal((await createLimitsReader()(configDirectory)).limits.fiveHour.percentUsed, 16)
})

test('session.end passes its event on once the queued writes finish, or after half its bound, at most 500 milliseconds', async () => {
  /** A fresh copy of the mod, the config folder, and a runtime whose writes finish at once. */
  const quick = await loadMod()
  const configDirectory = path.join(root, 'end-bound')
  const fast = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x2'), id: 'session-x2' })

  await runHook('session.start', fast.$, {}, quick)

  /** The end, which passes on once the queue finishes. */
  const ended = await runHook('session.end', fast.$, { reason: 'exit', sessionId: 'session-x2' }, quick, { budget: { ms: 1500, remainingMs: 1500 } })

  assert.equal(ended.passed.length, 1)
  assert.equal(fast.delays.find(timer => timer.ms === 500).isCancelled, true)
  assert.deepEqual(await readWaits(configDirectory, 'session-x2'), [])

  /** Each bound `next.budget` reads, and how long the end then waits for a write that doesn't finish. */
  const bounds = [
    [{ ms: 1500, remainingMs: 600 }, 300],
    [{ ms: 1500, remainingMs: 1500 }, 500],
    [{ ms: 0, remainingMs: Infinity }, 500],
    [undefined, 500],
  ]

  for (const [budget, waitMs] of bounds) {
    /** A fresh copy of the mod, the session, its runtime, and its held writes. */
    const fresh = await loadMod()
    const id = `session-x2-${waitMs}-${budget?.remainingMs}`
    const { $, delays } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, id), id })

    await runHook('session.start', $, {}, fresh)

    /** The held writes, and the end's run. */
    const files = holdFiles($)
    const ending = startHook('session.end', $, { reason: 'exit', sessionId: id }, fresh, budget)

    await drain($)

    assert.deepEqual(ending.passed, [], JSON.stringify(budget))
    assert.equal(fire(delays, waitMs), 1, JSON.stringify(budget))

    await ending.done

    assert.equal(ending.passed.length, 1, JSON.stringify(budget))

    await files.release()

    assert.deepEqual(await readWaits(configDirectory, id), [])
  }

  /** A copy whose end finds no time left, which passes the event on at once. */
  const late = await loadMod()
  const spent = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x3'), id: 'session-x3' })

  await runHook('session.start', spent.$, {}, late)
  holdFiles(spent.$)

  /** The end's run. */
  const ending = startHook('session.end', spent.$, { reason: 'exit', sessionId: 'session-x3' }, late, { ms: 1500, remainingMs: 0 })

  await ending.done

  assert.equal(ending.passed.length, 1)
})

test('without timers, session.end passes its event on only once the queued writes finish', async () => {
  /** A fresh copy of the mod, the config folder, and a runtime without timers. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'end-no-timers')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x4'), id: 'session-x4' })

  delete $.clock.after
  delete $.clock.every

  await runHook('session.start', $, {}, fresh)

  /** The held writes, and the end's run. */
  const files = holdFiles($)
  const ending = startHook('session.end', $, { reason: 'exit', sessionId: 'session-x4' }, fresh)

  await drain($)

  assert.deepEqual(ending.passed, [])

  await files.release()
  await ending.done

  assert.equal(ending.passed.length, 1)
  assert.deepEqual(await readWaits(configDirectory, 'session-x4'), [])
})

test('a read that runs out of time is skipped: an id read skips its write, and a context read writes the last context, in order', async () => {
  /** A fresh copy of the mod, the config folder, the fake runtime, and the session's files. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'read-limit')
  const { $, writes, delays } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x5'), id: 'session-x5' })
  const sessionPath = `${configDirectory}/statumo/sessions/session-x5.json`

  await runHook('session.measure', $, { context: { tokens: 500, window: 1000, percent: 50 } }, fresh)

  /** How many writes there were before the context read hung. */
  const before = writes.length

  /**
   * Never answer the live usage read.
   * @returns {Promise<never>} Never settles.
   */
  $.session.usage = () => new Promise(() => {})

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh, { isDrained: false })
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'input needed' }, fresh, { isDrained: false })
  await drain($)

  assert.equal(writes.length, before)
  assert.equal(fire(delays, 10_000), 1)

  await drain($)

  assert.deepEqual(writes.slice(before).map(filePath => (filePath === sessionPath ? 'session' : 'status')), ['session', 'status', 'status'])
  assert.deepEqual((await readSessionFile(configDirectory, 'session-x5')).context, { tokens: 500, window: 1000, percent: 50 })
  assert.equal((await readSessionFile(configDirectory, 'session-x5')).activity, 'working')
  assert.deepEqual(await readWaits(configDirectory, 'session-x5'), [{ waiting: 'input' }])

  /**
   * Never answer the id read.
   * @returns {Promise<never>} Never settles.
   */
  $.session.id = () => new Promise(() => {})

  /** How many writes there were before the id read hung. */
  const beforeId = writes.length

  await runHook('session.measure', $, { context: { percent: 99 }, rateLimits: [{ kind: 'five_hour', percentUsed: 1 }] }, fresh, { isDrained: false })
  await drain($)

  assert.equal(fire(delays, 10_000), 1)

  await drain($)

  assert.equal(writes.length, beforeId)
})

test('a clock read that never finishes gives a write dated by the system clock', async () => {
  /** A fresh copy of the mod, the config folder, and the fake runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'clock-limit')
  const { $, delays } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x6'), id: 'session-x6' })

  /**
   * Never answer the clock read.
   * @returns {Promise<never>} Never settles.
   */
  $.clock.now = () => new Promise(() => {})

  /** When the measurement ran. */
  const before = Date.now()

  await runHook('session.measure', $, { context: {} }, fresh, { isDrained: false })
  await drain($)

  assert.equal(fire(delays, 10_000), 1)

  await drain($)

  /** When the file says the chat changed. */
  const { chatAt } = await readSessionFile(configDirectory, 'session-x6')

  assert.ok(chatAt >= before && chatAt <= Date.now())
})

test('a measurement held up behind a slow write, then the end, still writes the limits', async () => {
  /** A fresh copy of the mod, the config folder, and the fake runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'measure-before-end')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x7'), id: 'session-x7' })

  await runHook('session.start', $, {}, fresh)

  /** The held writes. */
  const files = holdFiles($)

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh, { isDrained: false })
  await runHook('session.measure', $, { context: { percent: 8 }, rateLimits: [{ kind: 'seven_day', percentUsed: 41 }] }, fresh, { isDrained: false })

  /** The end's run, as at the end of a `claude -p` run. */
  const ending = startHook('session.end', $, { reason: 'other', sessionId: 'session-x7' }, fresh)

  await files.release()
  await ending.done

  assert.equal((await createLimitsReader()(configDirectory)).limits.sevenDay.percentUsed, 41)
  assert.equal((await readSessionFile(configDirectory, 'session-x7')).activity, 'idle')
  assert.deepEqual(await readWaits(configDirectory, 'session-x7'), [])
})

test('hands the queue to $.session.waitUntil at a turn\'s end and each measurement, and works without it', async () => {
  /** A fresh copy of the mod, the config folder, and a runtime with `waitUntil`. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'wait-until')
  const { $, handed } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x8'), id: 'session-x8', canWaitUntil: true })

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh)

  assert.equal(handed.length, 0)

  /** The held writes, and whether the measurement's handed work has settled. */
  const files = holdFiles($)
  const measured = { isSettled: false }

  await runHook('session.measure', $, { context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 2 }] }, fresh, { isDrained: false })

  assert.equal(handed.length, 1)

  handed[0].then(() => (measured.isSettled = true))
  await drain($)

  assert.equal(measured.isSettled, false)

  await runHook('turn.complete', $, { turnId: 't1' }, fresh, { isDrained: false })

  assert.equal(handed.length, 2)

  await files.release()
  await Promise.all(handed)

  assert.equal(measured.isSettled, true)
  assert.equal((await readSessionFile(configDirectory, 'session-x8')).activity, 'idle')

  /** A runtime without `waitUntil`, whose events still pass on. */
  const without = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-x9'), id: 'session-x9' })

  assert.equal((await runHook('session.measure', without.$, { context: {} }, fresh)).result, 'next result')
  assert.equal((await runHook('turn.complete', without.$, { turnId: 't2' }, fresh)).result, 'next result')
})

test('a heartbeat that runs after the session ended writes no status file', async () => {
  /** A fresh copy of the mod, the config folder, and the fake runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'late-heartbeat')
  const { $, timers, delays } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y1'), id: 'session-y1' })

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh)

  /** The heartbeat's context read, answered once the session has ended. */
  const usage = { resolve: null }

  /**
   * Hold the live usage read until the test answers it.
   * @returns {Promise<{ context: object }>} The usage.
   */
  $.session.usage = () => new Promise(resolve => (usage.resolve = resolve))

  timers[0].fn()

  /** The end, which passes on after its wait while the heartbeat's read is held. */
  const ending = startHook('session.end', $, { reason: 'exit', sessionId: 'session-y1' }, fresh)

  await drain($)

  assert.equal(fire(delays, 500), 1)

  await ending.done
  usage.resolve({ context: { percent: 7 } })
  await drain($)

  assert.deepEqual(await readWaits(configDirectory, 'session-y1'), [])
  assert.equal((await readSessionFile(configDirectory, 'session-y1')).activity, 'idle')

  /** A second session, whose heartbeat fires after its end arrived but before the end ran. */
  const second = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y2'), id: 'session-y2' })

  await runHook('turn.start', second.$, { turnId: 't1', text: '' }, fresh)

  /** The held writes, and the end's run. */
  const files = holdFiles(second.$)
  const secondEnding = startHook('session.end', second.$, { reason: 'exit', sessionId: 'session-y2' }, fresh)

  second.timers[0].fn()
  await files.release()
  await secondEnding.done

  assert.deepEqual(await readWaits(configDirectory, 'session-y2'), [])
})

test('a session.end after /clear writes the ended session\'s file with its own folder and transcript path', async () => {
  /** A fresh copy of the mod, the config folders, and the fake runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'clear-end')
  const transcriptPath = transcriptIn(configDirectory, 'session-y3')
  const { $, session, writes } = fakeRuntime({ transcriptPath, id: 'session-y3', cwd: '/work/first' })

  await runHook('session.start', $, {}, fresh)
  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh)

  // The `/clear` has moved the runtime on to the next session, in another config folder and project.
  Object.assign(session, { id: 'session-y4', transcriptPath: transcriptIn(path.join(root, 'clear-next'), 'session-y4'), cwd: '/work/next' })

  /** How many writes there were before the end. */
  const before = writes.length

  await runHook('session.end', $, { reason: 'clear', sessionId: 'session-y3' }, fresh)

  assert.deepEqual(writes.slice(before), [`${configDirectory}/statumo/sessions/session-y3.json`])
  assert.deepEqual(await readSessionFile(configDirectory, 'session-y3'), { ...(await readSessionFile(configDirectory, 'session-y3')), cwd: '/work/first', transcriptPath, activity: 'idle' })
  assert.deepEqual(await readWaits(configDirectory, 'session-y3'), [])
})

test('a session.end held up behind a /clear ends the session it names, and the next session keeps the files its own events wrote', async () => {
  /** A fresh copy of the mod, the config folder, and the fake runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'clear-held')
  const { $, session, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y5'), id: 'session-y5', context: { percent: 10 } })

  await runHook('session.start', $, {}, fresh)

  /** The held writes, and how many live context reads have started. */
  const files = holdFiles($)
  const usage = $.session.usage
  const reads = { count: 0 }

  /**
   * Count each live usage read as it starts.
   * @returns {Promise<{ context: object }>} The usage.
   */
  $.session.usage = () => {
    reads.count += 1
    return usage()
  }

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh, { isDrained: false })

  assert.equal(reads.count, 1)

  // The `/clear`: the runtime moves on to the next session before the first one's end has run.
  Object.assign(session, { id: 'session-y6', transcriptPath: transcriptIn(configDirectory, 'session-y6'), context: { percent: 1 } })

  /** The end's run. */
  const ending = startHook('session.end', $, { reason: 'clear', sessionId: 'session-y5' }, fresh)

  await runHook('classic.SessionStart', $, { source: 'clear' }, fresh, { isDrained: false })
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' }, fresh, { isDrained: false })
  await files.release()
  await ending.done

  /** Each session's file. */
  const first = await readSessionFile(configDirectory, 'session-y5')
  const next = await readSessionFile(configDirectory, 'session-y6')

  assert.deepEqual([first.activity, first.context.percent], ['idle', 10])
  assert.deepEqual(await readWaits(configDirectory, 'session-y5'), [])
  assert.equal(timers[0].isCancelled, true)
  assert.deepEqual([next.activity, next.context.percent], ['idle', 1])
  assert.deepEqual(await readWaits(configDirectory, 'session-y6'), [{ waiting: 'approval' }])
  assert.equal(timers[1].isCancelled, false)
})

test('a turn\'s start and end, both held up, still leave the session idle', async () => {
  /** A fresh copy of the mod, the config folder, the fake runtime, and its held writes. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'turn-held')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y7'), id: 'session-y7' })
  const files = holdFiles($)

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh, { isDrained: false })
  await runHook('turn.complete', $, { turnId: 't1' }, fresh, { isDrained: false })
  await files.release()

  assert.equal((await readSessionFile(configDirectory, 'session-y7')).activity, 'idle')
})

test('writes what an event said when it arrived, though Claude Code changes the event after it\'s passed on', async () => {
  /** A fresh copy of the mod, the config folder, the fake runtime, and its held writes. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'event-copied')
  const { $ } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y8'), id: 'session-y8' })
  const files = holdFiles($)

  /** The state and measure events, which change once passed on. */
  const state = { status: 'waiting', waitingFor: 'permission prompt' }
  const measured = { context: { tokens: 20, window: 100, percent: 20 }, rateLimits: [{ kind: 'five_hour', percentUsed: 30 }] }

  await runHook('session.state', $, state, fresh, { isDrained: false })
  await runHook('session.measure', $, measured, fresh, { isDrained: false })
  Object.assign(state, { status: 'busy', waitingFor: undefined })
  measured.context.percent = 90
  measured.rateLimits[0].percentUsed = 95
  await files.release()

  assert.deepEqual(await readWaits(configDirectory, 'session-y8'), [{ waiting: 'approval' }])
  assert.equal((await readSessionFile(configDirectory, 'session-y8')).context.percent, 20)
  assert.equal((await createLimitsReader()(configDirectory)).limits.fiveHour.percentUsed, 30)
})

test('a held write or removal is never overtaken by a later one', async () => {
  /** A fresh copy of the mod, the config folder, the fake runtime, and its held writes. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'never-overtaken')
  const { $, session } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-y9'), id: 'session-y9' })
  const files = holdFiles($)

  await runHook('session.start', $, {}, fresh, { isDrained: false })
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' }, fresh, { isDrained: false })

  /** The end's run. */
  const ending = startHook('session.end', $, { reason: 'clear', sessionId: 'session-y9' }, fresh)

  Object.assign(session, { id: 'session-z1', transcriptPath: transcriptIn(configDirectory, 'session-z1') })
  await runHook('classic.SessionStart', $, { source: 'clear' }, fresh, { isDrained: false })

  /** Each operation, in the order it started. */
  const order = []

  for (;;) {
    await drain($)

    if (!files.held.length) break

    assert.equal(files.held.length, 1, order.join(', '))

    /** The one operation in flight. */
    const operation = files.held.shift()

    order.push(`${operation.kind} ${path.basename(operation.filePath.includes('.status/') ? path.dirname(operation.filePath) : operation.filePath)}`)
    await operation.go()
  }

  await ending.done

  assert.deepEqual(order, [
    'write session-y9.json',
    'write session-y9.status',
    'write session-y9.status',
    'write session-y9.json',
    'remove session-y9.status',
    'write session-z1.json',
    'write session-z1.status',
  ])
})

test('the mod spells each noun of $ only as $.noun.method(...), which Claude Code requires before it loads a module', async () => {
  /** The mod's source, without its comments, which may name a noun freely. */
  const source = (await fs.readFile(new URL('../../claude-mod/hooks/register.js', import.meta.url), 'utf8'))
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/(^|\s)\/\/.*$/gmu, '$1')

  /** Each `$.noun` not followed by a method call, with the start of what follows it. */
  const valueReads = [...source.matchAll(/\$\.(\w+)/gu)]
    .filter(match => !/^\.\w+\(/u.test(source.slice(match.index + match[0].length)))
    .map(match => `${match[0]}${source.slice(match.index + match[0].length).split('\n')[0].slice(0, 20)}`)
  assert.deepEqual(valueReads, [])
})
