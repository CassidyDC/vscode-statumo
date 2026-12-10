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
 * Create a fake mod runtime for one session, which writes files to disk and records each path once
 * written, and keeps the repeating timers the mod starts so a test can run them.
 * @param {object} session - The session the runtime reports.
 * @param {string | undefined} session.transcriptPath - The session's transcript path.
 * @param {string | null} session.id - The session's id.
 * @param {string} [session.cwd] - The session's project root.
 * @param {object} [session.context] - The live context reading `$.session.usage()` returns.
 * @param {object} [session.state] - The state snapshot `$.session.info()` returns.
 * @returns {{ $: object, writes: string[], removes: string[], timers: Array<{ ms: number, fn: () => void, isCancelled: boolean }> }} The runtime, the paths it wrote and removed, in order, and its timers.
 */
function fakeRuntime({ transcriptPath, id, cwd = '/work/project', context = {}, state }) {
  /** The paths written and removed, in order, and the timers started. */
  const writes = []
  const removes = []
  const timers = []

  /** The runtime's API. */
  const $ = {
    session: {
      /**
       * Report the session's transcript path and state.
       * @returns {Promise<{ transcriptPath: string | undefined, state?: object }>} The session's info.
       */
      info: async () => ({ transcriptPath, ...(state && { state }) }),

      /**
       * Report the session's id.
       * @returns {Promise<string | null>} The id.
       */
      id: async () => id,

      /**
       * Report the session's project root.
       * @returns {Promise<string>} The project root.
       */
      root: async () => cwd,

      /**
       * Report the session's live usage.
       * @returns {Promise<{ context: object }>} The usage.
       */
      usage: async () => ({ context }),
    },
    fs: {
      /**
       * Write a file, creating its folder, and record its path once it's written, so a test that waits
       * for a write it didn't await, such as a heartbeat's, never reads the file half-written.
       * @param {string} filePath - The file.
       * @param {string} text - The file's text.
       * @returns {Promise<void>} Resolves once written.
       */
      write: async (filePath, text) => {
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        await fs.writeFile(filePath, text)
        writes.push(filePath)
      },

      /**
       * Remove a file, and record its path.
       * @param {string} filePath - The file.
       * @returns {Promise<void>} Resolves once removed.
       */
      remove: async filePath => {
        await fs.rm(filePath)
        removes.push(filePath)
      },
    },
    clock: {
      /**
       * Report the current time.
       * @returns {Promise<number>} Milliseconds since the epoch.
       */
      now: async () => Date.now(),

      /**
       * Record a repeating timer instead of starting one.
       * @param {number} ms - The period.
       * @param {() => void} fn - What runs each period.
       * @returns {{ cancel: () => void }} The timer.
       */
      every: (ms, fn) => {
        /** The recorded timer. */
        const timer = {
          ms,
          fn,
          isCancelled: false,

          /**
           * Mark the timer cancelled.
           * @returns {boolean} True.
           */
          cancel: () => (timer.isCancelled = true),
        }

        timers.push(timer)

        return timer
      },
    },
  }
  return { $, writes, removes, timers }
}

/**
 * Run one of the mod's hooks with a `next` that records the event it passes on. A `session.*` event
 * goes to the namespace hook, with `next.event` naming it, as Claude Code dispatches it.
 * @param {string} name - The event's name.
 * @param {object} $ - The fake runtime.
 * @param {object} event - The event.
 * @param {Map<string, Function>} [from] - The hooks of the mod copy to run.
 * @returns {Promise<{ result: unknown, passed: object[] }>} What the hook returned, and the events it passed on.
 */
async function runHook(name, $, event, from = hooks) {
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

  /** What the hook returned. */
  const result = await hook($, event, next)
  return { result, passed }
}

/**
 * Let pending promises and file writes settle.
 * @returns {Promise<void>} Resolves after a short wait and a few turns of the event loop.
 */
async function settle() {
  await new Promise(resolve => setTimeout(resolve, 25))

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
  await settle()

  assert.equal(writes.filter(filePath => filePath === sessionPath).length, sessionWrites + 1)

  await runHook('turn.complete', $, { turnId: 't1', reason: 'aborted' })

  assert.equal(await readActivity(), 'idle')
  assert.equal(timers.length, 1)

  /** How many times the session file was written once idle. */
  const idleWrites = writes.filter(filePath => filePath === sessionPath).length

  timers[0].fn()
  await settle()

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
  await settle()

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
  await settle()

  assert.deepEqual(await readWaits(configDirectory, 'session-p'), [{ waiting: 'approval' }])
})

test('takes a re-raised wait after a reload, and drops a snapshot that a newer event overtook', async () => {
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

  /** The measurement's run, which starts the snapshot read. */
  const measuring = runHook('session.measure', $, { context: {} }, fresh)

  await settle()

  // The re-raised state arrives, then the person answers, and only then does the stale snapshot land.
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'input needed' }, fresh)

  assert.deepEqual(await readWaits(configDirectory, 'session-q'), [{ waiting: 'input' }])

  await runHook('session.state', $, { status: 'busy' }, fresh)
  snapshot.resolve({ status: 'waiting', waitingFor: 'permission prompt' })
  await measuring
  await settle()

  assert.deepEqual(await readWaits(configDirectory, 'session-q'), [{ waiting: null }])
})

test('runs one session\'s writes in order, and drops queued writes once the session ends', async () => {
  /** A fresh copy of the mod, the config folder, and the runtime. */
  const fresh = await loadMod()
  const configDirectory = path.join(root, 'queue')
  const { $, timers } = fakeRuntime({ transcriptPath: transcriptIn(configDirectory, 'session-r'), id: 'session-r' })

  await runHook('turn.start', $, { turnId: 't1', text: '' }, fresh)
  await runHook('session.state', $, { status: 'waiting', waitingFor: 'permission prompt' }, fresh)

  /** The real write, and the writes held until the test lets them go. */
  const write = $.fs.write
  const held = []

  /**
   * Hold each write until released.
   * @param {string} filePath - The file.
   * @param {string} text - The file's text.
   * @returns {Promise<void>} Resolves once written.
   */
  $.fs.write = (filePath, text) => new Promise(resolve => held.push(() => resolve(write(filePath, text))))

  timers[0].fn()
  await settle()

  /** The end, which waits behind the held heartbeat. */
  const ending = runHook('session.end', $, { reason: 'clear' }, fresh)

  await settle()

  $.fs.write = write

  // The heartbeat's first write was already running; its status write was queued and must be dropped.
  while (held.length) held.shift()()

  await ending
  await settle()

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
