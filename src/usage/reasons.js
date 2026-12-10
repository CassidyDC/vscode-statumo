/**
 * Failure reasons.
 * @file Name the codes a failed input is kept as, and tell a record whose shape changed from an empty one.
 */

/**
 * Why an input failed. A failure is kept as one of these codes, never as raw text:
 * - `timeout`: no answer by the deadline;
 * - `notFound`: a program that couldn't be started;
 * - `unreachable`: a request that couldn't connect, or that the service couldn't serve;
 * - `refused`: the provider answered with an error;
 * - `invalidResponse`: an answer or a file whose shape can't be read;
 * - `unreadable`: a file or folder that can't be opened;
 * - `unsupportedVersion`: a provider version Statumo can't work with;
 * - `newerFormat`: a file written by a newer Statumo or Usage mod, in a format this build can't read;
 * - `olderFormat`: a file written by an older Usage mod, in a format this build no longer reads;
 * - `unexpected`: a read that rejected for a reason nothing planned for.
 * @typedef {'timeout' | 'notFound' | 'unreachable' | 'refused' | 'invalidResponse' | 'unreadable' | 'unsupportedVersion' | 'newerFormat' | 'olderFormat' | 'unexpected'} ReasonCode
 */

/**
 * Every reason code.
 * @type {readonly ReasonCode[]}
 */
const reasonCodes = Object.freeze(['timeout', 'notFound', 'unreachable', 'refused', 'invalidResponse', 'unreadable', 'unsupportedVersion', 'newerFormat', 'olderFormat', 'unexpected'])

/**
 * How a fetch of a provider's reading ended, with no raw output or error text:
 * - `answered`: the provider answered, with a reading or with none when the account reports nothing;
 * - `signedOut`: the answer says this account can't be read, so what's stored is cleared;
 * - `failed`: anything else, with its reason code, so what's stored is kept;
 * - `skipped`: nothing was sent, as for a token that Claude Code renews the next time it runs, so
 *   what's stored is kept and no failure is recorded.
 * @typedef {'answered' | 'signedOut' | 'failed' | 'skipped'} FetchOutcome
 */

/**
 * The reason code for each way a program run fails.
 * @type {Readonly<Record<string, ReasonCode>>}
 */
const programReasons = Object.freeze({ notFound: 'notFound', timeout: 'timeout', aborted: 'timeout', outputLimit: 'invalidResponse', exited: 'refused' })

/**
 * The reason code for a program run that failed, by which way it failed: a program that couldn't be
 * started is `notFound`, one stopped at its deadline or canceled is `timeout`, one that printed more
 * than its limit is `invalidResponse`, and one that exited with an error is `refused`.
 * @param {unknown} error - What the run threw, a `ProgramError` from the launcher.
 * @returns {ReasonCode} The reason code, or `unexpected` for an error the launcher didn't throw.
 */
function programReason(error) {
  /** Which way the run failed, when the launcher says. */
  const kind = error instanceof Error && 'kind' in error ? error.kind : null

  return typeof kind === 'string' && Object.hasOwn(programReasons, kind) ? programReasons[kind] : 'unexpected'
}

/**
 * Judge a record a reader looks for by the changed-shapes rule. A record that's absent, null, or
 * empty is an empty reading, since some accounts report nothing. A record that's there but holds
 * none of the keys the reader knows has likely changed shape, as when a provider renames a field, so
 * the input counts as failed with `invalidResponse` and keeps its last value.
 * @param {unknown} record - The record, such as a parsed object from a file or an answer.
 * @param {readonly string[]} knownKeys - The keys the reader knows.
 * @returns {'empty' | 'known' | 'changed'} Whether the record is empty, holds a known key, or changed shape.
 */
function recordShape(record, knownKeys) {
  if (record === undefined || record === null) return 'empty'
  if (typeof record !== 'object') return 'changed'
  if (!Object.keys(record).length) return 'empty'
  return !Array.isArray(record) && knownKeys.some(key => Object.hasOwn(record, key)) ? 'known' : 'changed'
}

export { programReason, reasonCodes, recordShape }
