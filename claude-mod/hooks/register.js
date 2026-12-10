/**
 * Usage mod hooks.
 * @file Write each Claude Code session's folder, transcript path, context use, and whether it's working, each process's pending wait on the person, and the account's rate limits, for Statumo to read.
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
 * This process's name among the processes that report one session. A mod can't read its process id,
 * so it's random, and a reload of the mod starts a new one.
 * @type {string}
 */
const processId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * One session's state in this process.
 * @typedef {object} SessionEntry
 * @property {'working' | 'idle'} activity - Whether a main-loop turn is running.
 * @property {'approval' | 'input' | 'other' | null} waiting - What the session waits on the person for, or null.
 * @property {{ tokens: number | null, window: number | null, percent: number | null } | null} context - The last context reading, kept for writes when a live read fails.
 * @property {{ cancel: () => void } | null} heartbeat - The timer that rewrites the session's files while it's open.
 * @property {boolean} isEnded - Whether the session has ended in this process.
 * @property {boolean} hasStatus - Whether this process has written its status file for the session.
 * @property {number} generation - Bumped when the session ends, which drops writes queued before then.
 * @property {Promise<void>} queue - The session's pending writes, run one at a time.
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
 * Read the current time from the runtime's clock, or the system's when the clock can't be read.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<number>} Milliseconds since the epoch.
 */
async function readNow($) {
  try {
    /** The runtime's time. */
    const now = await $.clock.now()
    return Number.isFinite(now) ? now : Date.now()
  } catch {
    return Date.now()
  }
}

/**
 * Find where the session's files go. They sit in `statumo/` beside `projects/` in the Claude config
 * folder, so a custom CLAUDE_CONFIG_DIR is followed without reading the environment.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<{ id: string, folder: string, cwd: string, transcriptPath: string } | null>} The session's id, its files' folder, project root and transcript path, or null when it can't be placed.
 */
async function place($) {
  /** The session's transcript path, id, and project root, and the config folder the transcript is in. */
  const [{ transcriptPath }, id, cwd] = await Promise.all([$.session.info(), $.session.id(), $.session.root()])
  const configFolder = transcriptLayout.exec(transcriptPath ?? '')?.[1]

  if (!configFolder || !id) return null

  return { id, folder: `${configFolder}/statumo`, cwd, transcriptPath }
}

/**
 * Run a write after the session's earlier ones, unless the session ends first.
 * @param {SessionEntry} entry - The session's entry.
 * @param {() => Promise<void>} task - The write.
 * @returns {Promise<void>} Resolves once the write has run, been dropped, or failed.
 */
function enqueue(entry, task) {
  /** The generation the write belongs to. */
  const generation = entry.generation

  entry.queue = entry.queue.then(() => (entry.generation === generation ? task() : undefined)).catch(() => {})
  return entry.queue
}

/**
 * Write the session's file, and the limits file when Claude reported limits. Limits are written only
 * when there are some, so a session with no reading yet never erases another session's.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session the write is for.
 * @param {SessionEntry} entry - The session's entry.
 * @param {Array<{ kind: string, percentUsed: number, resetsAt?: string }>} [rateLimits] - The rate-limit windows Claude reported.
 * @returns {Promise<void>} Resolves once the files are written or skipped.
 */
async function writeSession($, id, entry, rateLimits = []) {
  /** Where the session's files go. */
  const where = await place($)

  if (!where || where.id !== id) return

  /** When the chat last changed. */
  const chatAt = await readNow($)

  await $.fs.write(`${where.folder}/sessions/${id}.json`, JSON.stringify({ version: writing.version, cwd: where.cwd, transcriptPath: where.transcriptPath, context: entry.context, activity: entry.activity, chatAt }))

  if (rateLimits.length) await $.fs.write(`${where.folder}/limits.json`, JSON.stringify({ version: writing.version, rateLimits }))
}

/**
 * Write this process's status file for the session: what it waits on, and when the status was last confirmed.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session the write is for.
 * @param {SessionEntry} entry - The session's entry.
 * @returns {Promise<void>} Resolves once written or skipped.
 */
async function writeStatus($, id, entry) {
  /** Where the session's files go. */
  const where = await place($)
  if (!where || where.id !== id) return

  await $.fs.write(`${where.folder}/sessions/${id}.status/${processId}.json`, JSON.stringify({ version: writing.version, waiting: entry.waiting, statusAt: await readNow($) }))
  entry.hasStatus = true
}

/**
 * Remove this process's status file for an ended session, or mark it ended where Claude Code can't remove files.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session that ended.
 * @returns {Promise<void>} Resolves once removed, marked, or skipped.
 */
async function removeStatus($, id) {
  /** Where the session's files go. */
  const where = await place($)

  if (!where || where.id !== id) return

  /** This process's status file. */
  const statusPath = `${where.folder}/sessions/${id}.status/${processId}.json`

  try {
    await $.fs.remove(statusPath)
  } catch {
    await $.fs.write(statusPath, JSON.stringify({ version: writing.version, waiting: null, statusAt: await readNow($), isEnded: true }))
  }
}

/**
 * Read the session's live context, keeping the last reading when the read fails.
 * @param {object} $ - The mod's runtime API.
 * @param {SessionEntry} entry - The session's entry.
 * @returns {Promise<void>} Resolves once read or failed.
 */
async function refreshContext($, entry) {
  try {
    /** The session's live context reading. */
    const { context } = await $.session.usage()
    entry.context = reduceContext(context)
  } catch {
    // The last reading stands in, so a failed read can't hold up the write.
  }
}

/**
 * Rewrite the session's status file, and its session file while a turn runs.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @returns {Promise<void>} Resolves once written, skipped, or failed.
 */
async function beat($, id) {
  /** The session's entry. */
  const entry = sessions.get(id)

  if (!entry || entry.isEnded) return

  if (entry.activity === 'working') {
    await refreshContext($, entry)
    await enqueue(entry, () => writeSession($, id, entry))
  }

  await enqueue(entry, () => writeStatus($, id, entry))
}

/**
 * Seed the session's wait from Claude Code's snapshot of its state, unless a `session.state` event
 * arrives during the read, since that event is newer. Claude Code raises the state again when the mod
 * loads into a session that's busy or waiting, so this is only a backup.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @returns {Promise<void>} Resolves once seeded, skipped, or failed.
 */
async function seedWaiting($, id) {
  /** How many state events had arrived before the read. */
  const before = stateEvents.events

  try {
    /** The session's state snapshot. */
    const { state } = await $.session.info()

    if (state && stateEvents.events === before) await applyState($, id, state)
  } catch {
    // Claude Code versions without the snapshot leave the wait to the events.
  }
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
  const entry = existing ?? { activity: 'idle', waiting: null, context: null, heartbeat: null, isEnded: false, hasStatus: false, generation: 0, queue: Promise.resolve() }

  entry.isEnded = false
  sessions.set(id, entry)

  try {
    entry.heartbeat = $.clock.every(heartbeatMs, () => void beat($, id))
  } catch {
    // A runtime without timers still reports at each event.
  }

  if (!existing) void seedWaiting($, id)

  return entry
}

/**
 * Note the session's wait from a state, and rewrite its status file when the wait changed or this process hasn't written one yet.
 * @param {object} $ - The mod's runtime API.
 * @param {string} id - The session.
 * @param {{ status?: string, waitingFor?: string }} state - The session's state.
 * @returns {Promise<void>} Resolves once written, skipped, or failed.
 */
async function applyState($, id, state) {
  /** The session's entry, and what it waits on now. */
  const entry = track($, id)
  const waiting = toWaiting(state)

  if (entry.isEnded || (entry.waiting === waiting && entry.hasStatus)) return

  entry.waiting = waiting
  await enqueue(entry, () => writeStatus($, id, entry))
}

/**
 * Report the context and limits of the turn that just ended.
 * @param {object} $ - The mod's runtime API.
 * @param {object} event - The measurement, with `context` and `rateLimits`.
 * @returns {Promise<void>} Resolves once reported or failed.
 */
async function measure($, event) {
  try {
    /** The session's id. */
    const id = await $.session.id()

    if (!id) return

    /** The session's entry. */
    const entry = track($, id)

    entry.context = reduceContext(event.context)
    await enqueue(entry, () => writeSession($, id, entry, event.rateLimits))
  } catch {
    // A failed report must never break the session.
  }
}

/**
 * Report a new, cleared, resumed, or compacted session's context before its first turn. Its limits wait
 * for a measurement, since a start would stamp an old reading as new.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<void>} Resolves once reported or failed.
 */
async function startSession($) {
  try {
    /** The session's id. */
    const id = await $.session.id()

    if (!id) return

    /** The session's entry. */
    const entry = track($, id, true)

    await refreshContext($, entry)
    await enqueue(entry, () => writeSession($, id, entry))
    await enqueue(entry, () => writeStatus($, id, entry))
  } catch {
    // A failed report must never break the session.
  }
}

/**
 * Mark the session working or idle and report it.
 * @param {object} $ - The mod's runtime API.
 * @param {'working' | 'idle'} activity - What the session is doing now.
 * @returns {Promise<void>} Resolves once reported or failed.
 */
async function setActivity($, activity) {
  try {
    /** The session's id. */
    const id = await $.session.id()

    if (!id) return

    /** The session's entry. */
    const entry = track($, id, activity === 'working')

    entry.activity = activity
    await refreshContext($, entry)
    await enqueue(entry, () => writeSession($, id, entry))
    await enqueue(entry, () => writeStatus($, id, entry))
  } catch {
    // A failed timer, id, or write must never break the session.
  }
}

/**
 * Mark the session idle when it ends, stop its heartbeat, drop its queued writes, and remove this process's status file.
 * @param {object} $ - The mod's runtime API.
 * @returns {Promise<void>} Resolves once reported or failed.
 */
async function endSession($) {
  try {
    /** The session's id. */
    const id = await $.session.id()

    if (!id) return

    /** The session's entry. */
    const entry = track($, id)

    entry.heartbeat?.cancel()
    entry.heartbeat = null
    entry.activity = 'idle'
    entry.waiting = null
    entry.isEnded = true
    entry.generation += 1
    await enqueue(entry, () => writeSession($, id, entry))
    await enqueue(entry, () => removeStatus($, id))
  } catch {
    // A failed report must never break the session.
  }
}

/**
 * Note a change in what the session is doing.
 * @param {object} $ - The mod's runtime API.
 * @param {{ status?: string, waitingFor?: string }} state - The session's new state.
 * @returns {Promise<void>} Resolves once reported or failed.
 */
async function changeState($, state) {
  stateEvents.events += 1

  try {
    /** The session's id. */
    const id = await $.session.id()

    if (id) await applyState($, id, state)
  } catch {
    // A failed report must never break the session.
  }
}

/**
 * Handle the session events the mod reports, then pass each event on.
 *
 * The mod hooks the whole `session.*` namespace instead of naming `session.state`, since Claude Code
 * versions before 2.1.333 refuse a module that names an event they don't know, which would stop the
 * mod reporting anything. Older versions never raise the state, so they report working and idle alone.
 * @param {object} $ - The mod's runtime API.
 * @param {object} event - The event.
 * @param {((event: object) => Promise<unknown>) & { event: string }} next - Passes the event to the next hook; `next.event` names the event.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function sessionEvent($, event, next) {
  switch (next.event) {
    case 'session.measure':
      await measure($, event)
      break
    case 'session.start':
      await startSession($)
      break
    case 'session.end':
      await endSession($)
      break
    case 'session.state':
      await changeState($, event)
      break
  }

  return next(event)
}

/**
 * Report a resumed, cleared, or compacted session from its classic start event, then pass the event on.
 * @param {object} $ - The mod's runtime API.
 * @param {{ source?: string }} event - The classic start event.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function classicStart($, event, next) {
  if (event.source !== 'startup') await startSession($)

  return next(event)
}

/**
 * Mark the session working when a main-loop turn starts, then pass the event on. The turn's first request waits on this
 * hook, but only for two small file writes.
 * @param {object} $ - The mod's runtime API.
 * @param {{ agentId?: string }} event - The turn's start; `agentId` is set for a subagent's turn.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function turnStart($, event, next) {
  if (event.agentId === undefined) await setActivity($, 'working')

  return next(event)
}

/**
 * Mark the session idle when a main-loop turn ends, however it ended, then pass the event on.
 * @param {object} $ - The mod's runtime API.
 * @param {{ agentId?: string }} event - The turn's end; `agentId` is set for a subagent's turn.
 * @param {(event: object) => Promise<unknown>} next - Passes the event to the next hook.
 * @returns {Promise<unknown>} What the next hook returns.
 */
async function turnComplete($, event, next) {
  if (event.agentId === undefined) await setActivity($, 'idle')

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
