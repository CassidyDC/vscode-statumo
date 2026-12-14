/**
 * Usage mod hooks.
 * @file Write each Claude Code session's folder, transcript path, context use, and whether it's working, each process's pending wait on the person, and the account's rate limits, for Statumo to read, without holding Claude Code up.
 */

/**
 * The format of the files the mod writes, named in each file's `version`. Change it only when a reader
 * of the previous format would misread a file, such as a field renamed or given a new meaning; an
 * added field leaves it alone, since Statumo ignores fields it doesn't know. A change ships in two
 * versions: the first teaches Statumo's readers, in `src/providers/claude/sessions.js`, the new format
 * while the mod keeps writing the old one, and only a later version switches the mod. Files from a
 * mod older than 0.6.0 name no format, which Statumo reads as 0. `README.md` gives the whole rule.
 * @type {number}
 */
const fileFormat = 1

/**
 * The format this copy of the mod writes: `fileFormat`, unless a test registers it with another.
 * @type {{ version: number }}
 */
const writing = { version: fileFormat }

/**
 * How often an open session's status file, and a working session's file, are rewritten, so Statumo can tell a live
 * process from one that died.
 * @type {number}
 */
const heartbeatMs = 60_000

/**
 * How long a read from the runtime may take, other than a file write or removal, before the mod goes on without it.
 * @type {number}
 */
const readLimitMs = 10_000

/**
 * The longest `session.end` waits for the mod's queued writes before passing the event on. The hooks and
 * Claude Code's own end step share one short bound, so the mod takes at most half of what's left of it.
 * @type {number}
 */
const endWaitMs = 500

/**
 * This process's name among the processes that report one session. A mod can't read its process id,
 * so it's random, and a reload of the mod starts a new one.
 * @type {string}
 */
const processId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Where a session's files go, and what its session file names.
 * @typedef {object} Place
 * @property {string} id - The session's id.
 * @property {string} folder - The `statumo/` folder beside `projects/` in the Claude config folder.
 * @property {string} cwd - The session's project root.
 * @property {string} transcriptPath - The session's transcript path.
 */

/**
 * The reads an event starts when it arrives, which its queued work waits for.
 * @typedef {object} ArrivalReads
 * @property {Promise<string | null>} id - The session's id, or null when it can't be read.
 * @property {Promise<{ where: Place | null, snapshot: object | undefined }>} place - Where the session's files go, or null, and the state snapshot when no `session.state` event arrived during the read.
 * @property {Promise<{ tokens: number | null, window: number | null, percent: number | null } | null>} context - The live context reading, or null when it wasn't read or can't be.
 */

/**
 * One session's state in this process.
 * @typedef {object} SessionEntry
 * @property {'working' | 'idle'} activity - Whether a main-loop turn is running.
 * @property {'approval' | 'input' | 'other' | null} waiting - What the session waits on the person for, or null.
 * @property {{ tokens: number | null, window: number | null, percent: number | null } | null} context - The last context reading, kept for writes when a live read fails.
 * @property {{ cancel: () => void } | null} heartbeat - The timer that rewrites the session's files while it's open.
 * @property {boolean} isEnded - Whether the session has ended in this process.
 * @property {boolean} hasStatus - Whether this process has written its status file for the session.
 * @property {number} generation - Bumped when the session ends, so a heartbeat from before then writes nothing.
 * @property {Place | null} where - Where the session's files were last written, which its end writes to.
 */

/**
 * Each session's state in this process, by session id.
 * @type {Map<string, SessionEntry>}
 */
const sessions = new Map()

/**
 * How many `session.state` events this process has heard, so a snapshot read that an event overtook is dropped.
 * @type {{ events: number }}
 */
const stateEvents = { events: 0 }

/**
 * The mod's work, run one task at a time in the order the events arrived, so a slow write holds up only
 * the mod. Every task's writes and removals run in order, and none is given up on, since a write that
 * finished after a newer one would replace it.
 * @type {{ queue: Promise<void> }}
 */
const work = { queue: Promise.resolve() }

/**
 * Matches a transcript path inside the Claude config folder's `projects/` folder, capturing the config folder.
 * @type {RegExp}
 */
const transcriptLayout = /^(.*)[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/

/**
 * Keep a finite number, or use null.
 * @param {unknown} value - The value to check.
 * @returns {number | null} The number, or null.
 */
function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null
}

/**
 * Reduce a context reading to the values Statumo reads, with null for any value Claude hasn't reported.
 * @param {{ tokens?: number, window?: number, percent?: number } | undefined} context - The context reading.
 * @returns {{ tokens: number | null, window: number | null, percent: number | null }} The reduced reading.
 */
function reduceContext(context) {
  return { tokens: finiteOrNull(context?.tokens), window: finiteOrNull(context?.window), percent: finiteOrNull(context?.percent) }
}

/**
 * Copy the rate limits Claude reported, as they'll be written, so a change to the event after it's passed on can't reach the file.
 * @param {unknown} rateLimits - The rate-limit windows Claude reported.
 * @returns {Array<{ kind: string, percentUsed: number, resetsAt?: string }>} The copy, or no windows when there are none or they can't be copied.
 */
function copyRateLimits(rateLimits) {
  if (!Array.isArray(rateLimits)) return []

  try {
    return JSON.parse(JSON.stringify(rateLimits))
  } catch {
    return []
  }
}

/**
 * What a session waits on the person for, from its state. A dialog the person opened themselves, such as
 * `/model`, isn't a wait, and a reason Statumo doesn't name is `other`.
 * @param {{ status?: string, waitingFor?: string } | undefined} state - The session's state.
 * @returns {'approval' | 'input' | 'other' | null} The wait, or null when the session isn't waiting.
 */
function toWaiting(state) {
  if (state?.status !== 'waiting' || state.waitingFor === 'dialog open') return null
  if (state.waitingFor === 'permission prompt' || state.waitingFor === 'sandbox request') return 'approval'
  if (state.waitingFor === 'input needed') return 'input'
  return 'other'
}

/**
 * Call `fn` once after `ms` milliseconds on the runtime's clock: through `$.clock.after`, or through
 * `$.clock.every` stopped at its first tick where a runtime lacks `after`.
 * @param {object} $ - The mod's runtime API.
 * @param {number} ms - How long to wait.
 * @param {() => void} fn - What runs once the time has passed.
 * @returns {{ cancel: () => void } | null} The timer, or null when the runtime has no timers.
 */
function startTimer($, ms, fn) {
  /** The runtime's timer, and whether it has fired or been canceled. */
  const timer = { inner: null, isDone: false }

  /**
   * Stop the runtime's timer, ignoring a runtime that can't.
   * @returns {void}
   */
  const stop = () => {
    try {
      timer.inner?.cancel()
    } catch {
      // A timer that can't be stopped fires into a finished wait, which ignores it.
    }
  }

  /**
   * Run `fn` the first time the timer fires, and stop a repeating one.
   * @returns {void}
   */
  const fire = () => {
    if (timer.isDone) return

    timer.isDone = true
    stop()
    fn()
  }

  // Claude Code refuses a module that reads `$.clock` as a value, so a missing method shows as the error calling it throws.
  try {
    timer.inner = $.clock.after(ms, fire)
  } catch {
    try {
      timer.inner = $.clock.every(Math.max(1, ms), fire)
    } catch {
      return null
    }
  }

  return {
    /**
     * Stop the timer before it fires.
     * @returns {void}
     */
    cancel: () => {
      timer.isDone = true
      stop()
    },
  }
}

/**
 * Wait for work to settle, or for `ms` milliseconds, whichever comes first. A runtime without timers waits for the work.
 * @param {object} $ - The mod's runtime API.
 * @param {Promise<unknown>} pending - The work, which never rejects.
 * @param {number} ms - The longest wait.
 * @returns {Promise<void>} Resolves once the work settles or the time passes.
 */
function within($, pending, ms) {
  if (!(ms > 0)) return Promise.resolve()

  return new Promise(resolve => {
    /** The timer that ends the wait. */
    const timer = startTimer($, ms, resolve)

    pending.then(() => {
      timer?.cancel()
      resolve()
    })
  })
}

/**
 * Read from the runtime, giving up after `readLimitMs`. A runtime without timers waits for the read.
 * @param {object} $ - The mod's runtime API.
 * @param {() => Promise<unknown>} read - The read.
 * @returns {Promise<unknown>} The read's result; rejects when the read fails or runs out of time.
 */
function limitRead($, read) {
  return new Promise((resolve, reject) => {
    /** The timer that gives up on the read. */
    const timer = startTimer($, readLimitMs, () => reject(new Error('The runtime did not answer in time.')))

    new Promise(settle => settle(read())).then(
      value => {
        timer?.cancel()
        resolve(value)
      },
      error => {
        timer?.cancel()
        reject(error)
      },
    )
  })
}

/**
 * Read the current time from the runtime's clock, or the system's when the clock can't be read in time.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<number>} Milliseconds since the epoch.
 */
async function readNow($) {
  try {
    /** The runtime's time. */
    const now = await limitRead($, () => $.clock.now())
    return Number.isFinite(now) ? now : Date.now()
  } catch {
    return Date.now()
  }
}

/**
 * Read the session's id.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<string | null>} The id, or null when it can't be read in time.
 */
async function readId($) {
  try {
    return (await limitRead($, () => $.session.id())) || null
  } catch {
    return null
  }
}

/**
 * Find where the session's files go. They sit in `statumo/` beside `projects/` in the Claude config
 * folder, so a custom CLAUDE_CONFIG_DIR is followed without reading the environment. The read also gives
 * the session's state snapshot, unless a `session.state` event arrived during it, since that event is newer.
 * @param {object} $ - The mod's runtime API.
 * @param {Promise<string | null>} idRead - The session's id, read beside it.
 * @returns {Promise<{ where: Place | null, snapshot: object | undefined }>} Where the files go, or null when the session can't be placed, and the snapshot.
 */
async function readPlace($, idRead) {
  /** How many state events had arrived before the read. */
  const before = stateEvents.events

  try {
    /** The session's transcript path and state snapshot, id, and project root. */
    const [{ transcriptPath, state }, id, cwd] = await Promise.all([limitRead($, () => $.session.info()), idRead, limitRead($, () => $.session.root())])
    const configFolder = transcriptLayout.exec(transcriptPath ?? '')?.[1]
    const snapshot = stateEvents.events === before ? state : undefined

    if (!configFolder || !id) return { where: null, snapshot }

    return { where: { id, folder: `${configFolder}/statumo`, cwd, transcriptPath }, snapshot }
  } catch {
    return { where: null, snapshot: undefined }
  }
}

/**
 * Read the session's live context.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<{ tokens: number | null, window: number | null, percent: number | null } | null>} The reading, or null when it can't be read in time, so the last one stands in.
 */
async function readContext($) {
  try {
    /** The session's live usage. */
    const { context } = await limitRead($, () => $.session.usage())
    return reduceContext(context)
  } catch {
    return null
  }
}

/**
 * Start the reads an event's work needs as the event arrives, so work that runs late still describes
 * the session the event was for, not whichever one is current by then, as after a `/clear`.
 * @param {object} $ - The mod's runtime API.
 * @param {boolean} [withContext] - Whether to read the live context too.
 * @returns {ArrivalReads} The reads.
 */
function readOnArrival($, withContext = false) {
  /** The session's id. */
  const id = readId($)

  return { id, place: readPlace($, id), context: withContext ? readContext($) : Promise.resolve(null) }
}

/**
 * Run a task after the mod's earlier ones.
 * @param {() => Promise<void>} task - The task.
 * @returns {Promise<void>} Resolves once the task and all before it have run or failed; never rejects.
 */
function enqueue(task) {
  work.queue = work.queue.then(task).catch(() => {})
  return work.queue
}

/**
 * Have a `claude -p` run wait at its exit for the mod's queued work, where the runtime offers that.
 * Claude Code versions before it lack `$.session.waitUntil`, and there the end of the session waits instead.
 *
 * Claude Code refuses to load a module that reads a noun of `$` as a value, as `typeof $.session?.waitUntil`
 * does, so the mod calls the method and catches the error a runtime without it throws.
 * @param {object} $ - The mod's runtime API.
 * @param {Promise<void>} pending - The mod's queue.
 * @returns {void}
 */
function handOff($, pending) {
  try {
    $.session.waitUntil(pending, { label: 'Usage files' })
  } catch {
    // The end of the session still waits for the queue.
  }
}

/**
 * Write the session's file, and the limits file when Claude reported limits. Limits are written only
 * when there are some, so a session with no reading yet never erases another session's.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session the write is for.
 * @param {SessionEntry} entry - The session's entry.
 * @param {Place | null} where - Where the session's files go.
 * @param {Array<{ kind: string, percentUsed: number, resetsAt?: string }>} [rateLimits] - The rate-limit windows Claude reported.
 * @returns {Promise<void>} Resolves once the files are written, skipped, or failed.
 */
async function writeSession($, id, entry, where, rateLimits = []) {
  if (!where || where.id !== id) return

  entry.where = where

  try {
    /** When the chat last changed. */
    const chatAt = await readNow($)

    await $.fs.write(`${where.folder}/sessions/${id}.json`, JSON.stringify({ version: writing.version, cwd: where.cwd, transcriptPath: where.transcriptPath, context: entry.context, activity: entry.activity, chatAt }))

    if (rateLimits.length) await $.fs.write(`${where.folder}/limits.json`, JSON.stringify({ version: writing.version, rateLimits }))
  } catch {
    // A failed write must never break the session.
  }
}

/**
 * Write this process's status file for the session: what it waits on, and when the status was last confirmed.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session the write is for.
 * @param {SessionEntry} entry - The session's entry.
 * @param {Place | null} where - Where the session's files go.
 * @returns {Promise<void>} Resolves once written, skipped, or failed.
 */
async function writeStatus($, id, entry, where) {
  if (!where || where.id !== id) return

  entry.where = where

  try {
    await $.fs.write(`${where.folder}/sessions/${id}.status/${processId}.json`, JSON.stringify({ version: writing.version, waiting: entry.waiting, statusAt: await readNow($) }))
    entry.hasStatus = true
  } catch {
    // A failed write must never break the session.
  }
}

/**
 * Remove this process's status file for an ended session, or mark it ended where Claude Code can't remove files.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session that ended.
 * @param {Place | null} where - Where the session's files were written.
 * @returns {Promise<void>} Resolves once removed, marked, skipped, or failed.
 */
async function removeStatus($, id, where) {
  if (!where || where.id !== id) return

  /** This process's status file. */
  const statusPath = `${where.folder}/sessions/${id}.status/${processId}.json`

  try {
    await $.fs.remove(statusPath)
  } catch {
    try {
      await $.fs.write(statusPath, JSON.stringify({ version: writing.version, waiting: null, statusAt: await readNow($), isEnded: true }))
    } catch {
      // A failed write must never break the session.
    }
  }
}

/**
 * Rewrite the session's status file, and its session file while a turn runs. The write is queued at
 * once and does nothing when the session has ended by the time it runs.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @returns {void}
 */
function beat($, id) {
  /** The session's entry. */
  const entry = sessions.get(id)

  if (!entry || entry.isEnded) return

  /** The session's life the beat belongs to, and the reads its writes need. */
  const generation = entry.generation
  const read = readOnArrival($, entry.activity === 'working')

  enqueue(async () => {
    if (entry.isEnded || entry.generation !== generation) return

    /** Where the session's files go now, which names another session after a `/clear`. */
    const { where } = await read.place

    if (entry.activity === 'working') {
      /** The live context reading. */
      const context = await read.context

      if (context) entry.context = context

      await writeSession($, id, entry, where)
    }

    await writeStatus($, id, entry, where)
  })
}

/**
 * Find or start the session's entry, starting its heartbeat when the session is new to this process or starts again.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @param {boolean} [revive] - Whether a session that ended in this process starts again.
 * @returns {SessionEntry} The session's entry.
 */
function track($, id, revive = false) {
  /** The session's earlier entry. */
  const existing = sessions.get(id)

  if (existing && !(existing.isEnded && revive)) return existing

  /** The session's entry. */
  const entry = existing ?? { activity: 'idle', waiting: null, context: null, heartbeat: null, isEnded: false, hasStatus: false, generation: 0, where: null }

  entry.isEnded = false
  sessions.set(id, entry)

  try {
    entry.heartbeat = $.clock.every(heartbeatMs, () => beat($, id))
  } catch {
    // A runtime without timers still reports at each event.
  }

  return entry
}

/**
 * Note the session's wait, and rewrite its status file when the wait changed or this process hasn't written one yet.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @param {SessionEntry} entry - The session's entry.
 * @param {'approval' | 'input' | 'other' | null} waiting - What the session waits on now.
 * @param {Place | null} where - Where the session's files go.
 * @returns {Promise<void>} Resolves once written, skipped, or failed.
 */
async function applyState($, id, entry, waiting, where) {
  if (entry.isEnded || (entry.waiting === waiting && entry.hasStatus)) return

  entry.waiting = waiting
  await writeStatus($, id, entry, where)
}

/**
 * Find or start the session's entry for an event's work. A session new to this process takes its wait
 * from Claude Code's snapshot of its state, which Claude Code also raises again when the mod loads into a
 * session that's busy or waiting, so the snapshot is only a backup.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @param {ArrivalReads} read - The reads the event started.
 * @param {boolean} [revive] - Whether a session that ended in this process starts again.
 * @returns {Promise<SessionEntry>} The session's entry.
 */
async function open($, id, read, revive = false) {
  /** Whether the session is new to this process, and its entry. */
  const isNew = !sessions.has(id)
  const entry = track($, id, revive)

  /** Where the session's files go, and its state snapshot. */
  const { where, snapshot } = await read.place

  if (isNew && snapshot) await applyState($, id, entry, toWaiting(snapshot), where)

  return entry
}

/**
 * Queue a report of the context and limits of the turn that just ended.
 * @param {object} $ - The mod's runtime API.
 * @param {object} event - The measurement, with `context` and `rateLimits`.
 * @returns {Promise<void>} The mod's queue once the report is in it.
 */
function measure($, event) {
  /** The measurement, copied before the event is passed on, and the reads it needs. */
  const context = reduceContext(event?.context)
  const rateLimits = copyRateLimits(event?.rateLimits)
  const read = readOnArrival($)

  return enqueue(async () => {
    /** The session's id. */
    const id = await read.id

    if (!id) return

    /** The session's entry. */
    const entry = await open($, id, read)

    if (entry.isEnded) return

    entry.context = context
    await writeSession($, id, entry, (await read.place).where, rateLimits)
  })
}

/**
 * Queue a report of a new, cleared, resumed, or compacted session's context before its first turn. Its
 * limits wait for a measurement, since a start would stamp an old reading as new.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<void>} The mod's queue once the report is in it.
 */
function startSession($) {
  /** The reads the report needs. */
  const read = readOnArrival($, true)

  return enqueue(async () => {
    /** The session's id. */
    const id = await read.id

    if (!id) return

    /** The session's entry, where its files go, and its live context. */
    const entry = await open($, id, read, true)
    const { where } = await read.place
    const context = await read.context

    if (context) entry.context = context

    await writeSession($, id, entry, where)
    await writeStatus($, id, entry, where)
  })
}

/**
 * Queue marking the session working or idle, and its report.
 * @param {object} $ - The mod's runtime API.
 * @param {'working' | 'idle'} activity - What the session is doing now.
 * @returns {Promise<void>} The mod's queue once the report is in it.
 */
function setActivity($, activity) {
  /** The reads the report needs. */
  const read = readOnArrival($, true)

  return enqueue(async () => {
    /** The session's id. */
    const id = await read.id

    if (!id) return

    /** The session's entry. */
    const entry = await open($, id, read, activity === 'working')

    if (entry.isEnded) return

    entry.activity = activity

    /** Where the session's files go, and its live context. */
    const { where } = await read.place
    const context = await read.context

    if (context) entry.context = context

    await writeSession($, id, entry, where)
    await writeStatus($, id, entry, where)
  })
}

/**
 * Queue the end of a session after the work queued before it: stop its heartbeat, mark it idle, and
 * remove this process's status file. The session is the one the event names, and its last files go
 * where its files were last written, since after a `/clear` the runtime already describes the next session.
 * @param {object} $ - The mod's runtime API.
 * @param {{ sessionId?: string }} event - The end; Claude Code versions before `sessionId` leave it out.
 * @returns {Promise<void>} The mod's queue once the end is in it.
 */
function queueEnd($, event) {
  /**
   * The ending session's id from the event, and the reads that stand in where the event or the entry
   * lacks what they give: the current session's id, the ending one's, and where its files go.
   */
  const named = typeof event?.sessionId === 'string' && event.sessionId ? event.sessionId : null
  const current = readId($)
  const id = named ? Promise.resolve(named) : current
  const place = readPlace($, current)

  return enqueue(async () => {
    /** The session that ended. */
    const ended = await id

    if (!ended) return

    /** The session's entry. */
    const entry = sessions.get(ended) ?? { activity: 'idle', waiting: null, context: null, heartbeat: null, isEnded: false, hasStatus: false, generation: 0, where: null }

    sessions.set(ended, entry)

    try {
      entry.heartbeat?.cancel()
    } catch {
      // A heartbeat that can't be stopped finds the session ended, and writes nothing.
    }

    entry.heartbeat = null
    entry.activity = 'idle'
    entry.waiting = null
    entry.isEnded = true
    entry.generation += 1

    /** Where the session's files were last written, or where they go now when this process wrote none, if that's still this session. */
    const where = entry.where ?? (await place).where

    await writeSession($, ended, entry, where)
    await removeStatus($, ended, where)
  })
}

/**
 * How long `session.end` waits for the mod's queue: half of what's left of the end's bound, at most
 * `endWaitMs`, or `endWaitMs` where the runtime gives no finite bound.
 * @param {{ budget?: { remainingMs?: number } }} next - Passes the event on, with the bound it runs under.
 * @returns {number} The wait in milliseconds.
 */
function endWait(next) {
  try {
    /** What's left of the bound. */
    const remainingMs = next.budget?.remainingMs

    return Number.isFinite(remainingMs) ? Math.min(Math.max(remainingMs, 0) / 2, endWaitMs) : endWaitMs
  } catch {
    return endWaitMs
  }
}

/**
 * Queue a change in what the session waits on, as the event that arrived says.
 * @param {object} $ - The mod's runtime API.
 * @param {{ status?: string, waitingFor?: string }} state - The session's new state.
 * @returns {Promise<void>} The mod's queue once the change is in it.
 */
function changeState($, state) {
  stateEvents.events += 1

  /** What the session waits on, taken before the event is passed on, and the reads the write needs. */
  const waiting = toWaiting(state)
  const read = readOnArrival($)

  return enqueue(async () => {
    /** The session's id. */
    const id = await read.id

    if (!id) return

    await applyState($, id, track($, id), waiting, (await read.place).where)
  })
}

/**
 * Start a handler's work without letting it break the session.
 * @param {() => unknown} start - Starts the work.
 * @returns {void}
 */
function safely(start) {
  try {
    start()
  } catch {
    // A failed report must never break the session.
  }
}

/**
 * Queue the session events the mod reports, then pass each event on at once. Only `session.end` waits,
 * for a short while, for the mod's queue, since Claude Code can exit as soon as the event is passed on.
 *
 * The mod hooks the whole `session.*` namespace instead of naming `session.state`, since Claude Code
 * versions before 2.1.333 refuse a module that names an event they don't know, which would stop the
 * mod reporting anything. Older versions never raise the state, so they report working and idle alone.
 * @param {object} $ - The mod's runtime API.
 * @param {object} event - The event.
 * @param {((event: object) => Promise<unknown>) & { event: string, budget?: { remainingMs?: number } }} next - Passes the event to the next hook; `next.event` names the event.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function sessionEvent($, event, next) {
  switch (next.event) {
    case 'session.measure':
      safely(() => handOff($, measure($, event)))
      break
    case 'session.start':
      safely(() => startSession($))
      break
    case 'session.end':
      try {
        await within($, queueEnd($, event), endWait(next))
      } catch {
        // A failed report must never break the session.
      }

      break
    case 'session.state':
      safely(() => changeState($, event))
      break
  }

  return next(event)
}

/**
 * Queue a report of a resumed, cleared, or compacted session from its classic start event, then pass the event on.
 * @param {object} $ - The mod's runtime API.
 * @param {{ source?: string }} event - The classic start event.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function classicStart($, event, next) {
  if (event.source !== 'startup') safely(() => startSession($))

  return next(event)
}

/**
 * Queue marking the session working when a main-loop turn starts, then pass the event on, so the turn's first request never waits on the mod's writes.
 * @param {object} $ - The mod's runtime API.
 * @param {{ agentId?: string }} event - The turn's start; `agentId` is set for a subagent's turn.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function turnStart($, event, next) {
  if (event.agentId === undefined) safely(() => setActivity($, 'working'))

  return next(event)
}

/**
 * Queue marking the session idle when a main-loop turn ends, however it ended, then pass the event on.
 * @param {object} $ - The mod's runtime API.
 * @param {{ agentId?: string }} event - The turn's end; `agentId` is set for a subagent's turn.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function turnComplete($, event, next) {
  if (event.agentId === undefined) safely(() => handOff($, setActivity($, 'idle')))

  return next(event)
}

/**
 * Register the mod's hooks.
 * @param {(name: string, hook: Function) => void} on - Registers a hook for an event.
 * @param {unknown} [options] - The mod's options, which Claude Code passes and the mod doesn't use.
 * @param {number} [version] - The format the mod writes, which only a test sets.
 * @returns {void}
 */
export function register(on, options, version = fileFormat) {
  writing.version = version
  on('session.*', sessionEvent)
  on('turn.start', turnStart)
  on('turn.complete', turnComplete)
  on('classic.SessionStart', classicStart)
}
