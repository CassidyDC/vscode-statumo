/**
 * Codex waiting status reader.
 * @file Keep the latest status snapshots for the selected profile off the shared refresh loop.
 */

import { refreshIntervalMs } from '../../refresh.js'
import { createSourceTracker, readClock } from '../../usage/sources.js'
import { readWaitingSnapshots, statusExpiryMs } from './waiting-files.js'

/**
 * One observation matched to a single live writer for this profile and thread.
 * @typedef {object} WaitingReading
 * @property {'working'|'idle'} activity - The app server's live activity.
 * @property {'approval'|'input'|null} waiting - What the thread is waiting for, if anything.
 * @property {Date} statusAt - When the writer last confirmed this observation.
 */

/**
 * Read the wrapper's snapshots in the background without delaying usage rendering.
 * @param {object} options - Controls for the background reader.
 * @param {() => void} options.onChange - Refresh the view after changes to status.
 * @param {(home: string) => Promise<import('./waiting-files.js').WaitingSnapshots>} [options.read] - Read the snapshots for a profile.
 * @returns {{setHome: function, latest: function, dispose: function, reason: function, sources: function}} The reader, its lifecycle operations, why its last read skipped a writer, and what its reads last tried.
 */
function createCodexWaiting({ onChange, read = readWaitingSnapshots }) {
  /** The selected profile, its current reads, and the timer for the next pass. */
  let target = null
  let timer = null
  let disposed = false

  /** The wrapper's status files, as an input with its last attempt, success, reading, and failure. */
  const tracker = createSourceTracker(['waiting'])

  /**
   * Read one profile and schedule the next pass if it is still selected.
   * @param {object} profile - The private state for this selection.
   */
  async function poll(profile) {
    /** When the read began, by the wall clock and on the read clock, the latest complete reads, or an empty set after an unavailable status source, and why a writer was skipped. */
    const readAt = new Date()
    const startedAt = readClock()
    let snapshots = []
    let reason

    try {
      ({ snapshots, reason } = await read(profile.home))
    } catch {
      // The rollout scanner supplies activity when the status source is unavailable.
      reason = 'unexpected'
    }

    /** How long the read took. */
    const durationMs = readClock() - startedAt

    if (target !== profile) return

    profile.reason = reason === 'unexpected' ? null : reason
    tracker.record('waiting', readAt, { reason, hasReading: snapshots.length > 0, durationMs })

    /** Compare the visible state and ownership without reacting to heartbeat-only writes. */
    const signature = JSON.stringify(snapshots.map(({ statuses }) => JSON.stringify([...statuses].sort())).sort())
    const changed = profile.signature !== signature

    profile.signature = signature
    profile.snapshots = snapshots
    timer = setTimeout(() => void poll(profile), refreshIntervalMs)
    timer.unref()

    if (changed) onChange()
  }

  /**
   * Begin reading a newly selected profile, or stop when Codex is off.
   * @param {string|null} home - The configured Codex profile, if enabled.
   */
  function setHome(home) {
    if (disposed || (target?.home ?? null) === home) return

    clearTimeout(timer)
    target = home ? { home, signature: '[]', snapshots: [], reason: null } : null

    if (target) void poll(target)
  }

  /**
   * Get the fresh reading for the exact profile and thread, if its ownership is unambiguous.
   * @param {string} home - The configured Codex profile.
   * @param {string} threadId - The selected rollout's thread ID.
   * @param {Date} now - When Statumo is reading usage.
   * @returns {WaitingReading|null} The observed state, or null for rollout fallback.
   */
  function latest(home, threadId, now) {
    if (target?.home !== home) return null

    /** Writers with a recent confirmation for this thread. */
    const writers = target.snapshots.filter(({ confirmedAt, statuses }) => {
      /** A small allowance for a write that arrives during the current usage read. */
      const age = now.getTime() - confirmedAt
      return age >= -1_000 && age <= statusExpiryMs && statuses.has(threadId)
    })

    if (writers.length !== 1) return null

    /** This thread's sole live writer. */
    const [{ confirmedAt, statuses }] = writers
    return { ...statuses.get(threadId), statusAt: new Date(confirmedAt) }
  }

  /**
   * Give why the last read skipped a writer: `newerFormat` when a live writer wrote a format newer
   * than this build reads, or null.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} The reason code, or null.
   */
  function reason() {
    return target?.reason ?? null
  }

  /** Stop reading and discard any snapshots or reads still in progress. */
  function dispose() {
    setHome(null)
    disposed = true
  }

  /**
   * List what the reads of the wrapper's status files last tried, as `waiting`. Without the opt-in
   * wrapper, a read succeeds and gives nothing.
   * @returns {import('../../usage/sources.js').SourceState[]} The input's state.
   */
  const sources = () => tracker.list()
  return { setHome, latest, dispose, reason, sources }
}

export { createCodexWaiting }
