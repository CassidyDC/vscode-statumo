/**
 * File formats.
 * @file Name the format of each file Statumo or its helpers write, and judge a file's format against the range a reader accepts.
 */

/**
 * The formats of one kind of file: the one a build writes, and the oldest and newest it reads.
 *
 * Every file Statumo, its helpers, and the Usage mod write names its format in a `version` field. A
 * file without one is in the format from before versions, read as 0, which only the formats that had
 * no version accept. The rule for every format:
 * - A format's version changes only when a reader of the previous format would misread the file, such
 *   as a field renamed or given a new meaning. An added field leaves it alone, since readers ignore
 *   fields they don't know.
 * - A reader accepts the newest format it knows, which can be one ahead of what its build writes, and
 *   the one before that. It skips a file in any other format and keeps its last value.
 * - A format change ships in two versions. The first reaches the release channel and teaches every
 *   reader the new format while its writer keeps the old one, and only a later version switches the
 *   writer. Readers keep accepting the previous format for at least one published version,
 *   pre-releases included.
 * - A writer never replaces a file in a newer format when the file holds something a later write
 *   wouldn't bring back.
 * @typedef {object} FileFormats
 * @property {number} write - The version this build writes.
 * @property {number} oldest - The oldest version it reads.
 * @property {number} newest - The newest version it reads.
 */

/**
 * How a file's format compares with what a reader accepts:
 * - `current`: a format the reader accepts;
 * - `newer`: a format newer than the reader accepts;
 * - `older`: a format older than the reader accepts, including a file without a version where the
 *   format always named one;
 * - `invalid`: a `version` that isn't a whole number, or a file that isn't a JSON object.
 * @typedef {'current' | 'newer' | 'older' | 'invalid'} FormatJudgment
 */

/**
 * Judge a parsed file's format against the formats a reader accepts. A file without a `version` is
 * in format 0.
 * @param {unknown} data - The parsed file.
 * @param {FileFormats} formats - The formats the reader accepts.
 * @returns {FormatJudgment} How the file's format compares.
 */
function judgeFormat(data, formats) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'invalid'

  /** The file's format. */
  const version = Object.hasOwn(data, 'version') ? data.version : 0

  if (!Number.isSafeInteger(version) || version < 0) return 'invalid'
  if (version > formats.newest) return 'newer'
  return version < formats.oldest ? 'older' : 'current'
}

export { judgeFormat }
