/**
 * Input sources.
 * @file Keep, for each input a tool reads, when it was last tried, when it last succeeded, when it last gave a reading, and why it last failed.
 */

/**
 * What Statumo last tried with one input, such as a file, a folder, a program, or a request. The usage
 * says what was observed, and this says what was tried.
 * @typedef {object} SourceState
 * @property {string} id - The input's name, such as `limits` or `appServerLimits`.
 * @property {Date | null} attemptedAt - When the last attempt ran, or null before the first.
 * @property {Date | null} succeededAt - When the last attempt that succeeded ran, or null before the first.
 * @property {Date | null} readingAt - When the input last gave a reading. A read that succeeds and gives nothing leaves it as it was, so a recent success beside an old reading can mean a provider renamed something Statumo can't tell from an empty reading.
 * @property {import('./reasons.js').ReasonCode | null} reason - Why the last attempt failed, or null when it didn't.
 * @property {boolean} [isOff] - Whether a setting switched the input off.
 * @property {string} [version] - The program version a reason of `unsupportedVersion` is about, as Statumo found it.
 */

/**
 * The state of an input that hasn't been tried.
 * @param {string} id - The input's name.
 * @returns {SourceState} The state, with no times and no reason.
 */
function untriedSource(id) {
  return { id, attemptedAt: null, succeededAt: null, readingAt: null, reason: null }
}

/**
 * Keep each input's last attempt, success, reading, and failure.
 * @param {readonly string[]} ids - The inputs' names, in the order they're listed.
 * @returns {{ record: (id: string, at: Date, outcome?: { reason?: import('./reasons.js').ReasonCode | null, hasReading?: boolean }) => void, list: () => SourceState[] }} Records an attempt, and lists every input's state.
 */
function createSourceTracker(ids) {
  /**
   * Each input's state, by name.
   * @type {Map<string, SourceState>}
   */
  const states = new Map(ids.map(id => [id, untriedSource(id)]))

  /**
   * Record an attempt with an input. One with no reason succeeded, and one that gave a reading
   * moves the input's reading time.
   * @param {string} id - The input's name.
   * @param {Date} at - When the attempt ran.
   * @param {object} [outcome] - How it ended.
   * @param {import('./reasons.js').ReasonCode | null} [outcome.reason] - Why it failed, or null when it succeeded.
   * @param {boolean} [outcome.hasReading] - Whether it gave a reading.
   * @returns {void}
   */
  function record(id, at, { reason = null, hasReading = false } = {}) {
    /** The input's state so far. */
    const last = states.get(id) ?? untriedSource(id)

    states.set(id, {
      id,
      attemptedAt: at,
      succeededAt: reason ? last.succeededAt : at,
      readingAt: !reason && hasReading ? at : last.readingAt,
      reason,
    })
  }

  /**
   * List every input's state, the ones not tried yet included.
   * @returns {SourceState[]} Copies of the states.
   */
  const list = () => [...states.values()].map(state => ({ ...state }))
  return { record, list }
}

export { createSourceTracker, untriedSource }
