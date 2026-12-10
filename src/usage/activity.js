/**
 * Session activity.
 * @file Decide whether a session is working, waiting on the person, or idle, counting quiet readings as stale.
 */

/**
 * How long a working session may go without a write before it counts as idle, in milliseconds, unless
 * the session says otherwise. Claude Code's Usage mod rewrites a working session's file every minute,
 * so a quieter one has stopped mid-turn.
 * @type {number}
 */
const defaultWorkingStaleMs = 3 * 60_000

/**
 * How long a process's status may go unconfirmed before it no longer counts, in milliseconds. The
 * Usage mod confirms each open session's status every minute, so a quieter process has died.
 * @type {number}
 */
const statusStaleMs = 3 * 60_000

/**
 * A session's resolved activity.
 * @typedef {object} Activity
 * @property {'working' | 'waiting' | 'idle' | null} state - What the session is doing, or null when the tool doesn't say.
 * @property {'approval' | 'input' | null} reason - What a waiting session waits for, or null for a wait without a recognized reason.
 */

/**
 * Find the wait the session shows: the one live process's wait, when exactly one process has confirmed
 * its status lately. When several processes report the session, a wait might belong to any of them,
 * so none shows.
 * @param {import('./model.js').SessionReading | null} session - The session.
 * @param {Date} now - The current time.
 * @returns {import('./model.js').WaitStatus | null} The wait, or null when the session isn't waiting.
 */
function findWait(session, now) {
  /** The processes that confirmed their status lately. */
  const live = (session?.statuses ?? []).filter(status => now.getTime() - status.statusAt.getTime() <= statusStaleMs)

  return live.length === 1 && live[0].waiting ? live[0] : null
}

/**
 * Whether the session waits on the person, with a status confirmed lately.
 * @param {import('./model.js').SessionReading | null} session - The session.
 * @param {Date} now - The current time.
 * @returns {boolean} True while the session shows a wait.
 */
function isWaiting(session, now) {
  return findWait(session, now) !== null
}

/**
 * Tell whether the session is working, waiting on the person, or idle. A wait takes precedence over the
 * turn, and once it clears the session shows its turn again. A working session gone quiet counts as idle.
 * @param {import('./model.js').SessionReading | null} session - The session.
 * @param {Date} now - The current time.
 * @returns {Activity} The session's activity.
 */
function resolveActivity(session, now) {
  /** The session's wait. */
  const wait = findWait(session, now)

  if (wait) return { state: 'waiting', reason: wait.waiting === 'other' ? null : wait.waiting }

  /** What the session last reported. */
  const state = session?.activity ?? null

  if (state === 'working' && !session.isActivityLive && now.getTime() - session.updatedAt.getTime() > (session.workingStaleMs ?? defaultWorkingStaleMs)) return { state: 'idle', reason: null }

  return { state, reason: null }
}

/**
 * The words for what a waiting session waits for.
 * @param {'approval' | 'input' | null} reason - What the session waits for.
 * @returns {string} The label, such as `Waiting for approval`.
 */
function waitingLabel(reason) {
  if (reason === 'approval') return 'Waiting for approval'
  if (reason === 'input') return 'Waiting for your answer'
  return 'Waiting for you'
}

export { defaultWorkingStaleMs, isWaiting, resolveActivity, statusStaleMs, waitingLabel }
