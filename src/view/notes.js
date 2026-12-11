/**
 * Degraded reading notes.
 * @file Say, in the hover and the screen reader label, when a reading on display is older because a source failed after it was observed, and when the Claude Code that Statumo found is too old for the Usage mod, and which notes the hover links to the diagnostics report from.
 */

import { minimumClaudeVersion } from '../mod/plan.js'
import { isContextStale, shownLimit } from '../usage/levels.js'
import { hasFiveHourWindow } from '../usage/model.js'
import { formatCompactReset } from './format.js'

/**
 * Which kind of reading a note is about: a rate-limit window, the session's context, or the usage resets.
 * @typedef {'fiveHour' | 'sevenDay' | 'sevenDayFable' | 'context' | 'resets'} ReadingKind
 */

/**
 * The readings each input supplies, or could supply in place of the one on display. A failed attempt
 * at one of these inputs leaves a reading observed before it older than it would have been.
 * @type {Readonly<Record<string, readonly ReadingKind[]>>}
 */
const inputReadings = Object.freeze({
  read: ['fiveHour', 'sevenDay', 'sevenDayFable', 'context', 'resets'],
  limits: ['fiveHour', 'sevenDay'],
  usageCache: ['fiveHour', 'sevenDay', 'sevenDayFable'],
  usageFetch: ['fiveHour', 'sevenDay', 'sevenDayFable'],
  transcripts: ['fiveHour', 'sevenDay'],
  sessions: ['context'],
  usageResets: ['resets'],
  logs: ['fiveHour', 'sevenDay', 'context'],
  appServerLimits: ['fiveHour', 'sevenDay'],
  appServerResets: ['resets'],
  sharedStatus: ['fiveHour', 'sevenDay', 'resets'],
  cli: ['fiveHour', 'sevenDay'],
  terminal: ['fiveHour', 'sevenDay', 'context'],
})

/**
 * How a note names each input whose attempt failed, as the subject of a sentence.
 * @type {Readonly<Record<string, string>>}
 */
const inputNames = Object.freeze({
  read: 'The last read',
  limits: 'The Usage mod’s limits file',
  usageCache: 'Claude Code’s usage cache',
  usageFetch: 'Usage refresh',
  transcripts: 'The chat transcript',
  sessions: 'The Usage mod’s session file',
  usageResets: 'Reset check',
  logs: 'The session logs',
  appServerLimits: 'Live refresh',
  appServerResets: 'Live reset check',
  sharedStatus: 'Another window’s live status',
  cli: 'Quota refresh',
  terminal: 'The status-line readings',
})

/**
 * How a note says why an attempt failed, after the input's name. `unsupportedVersion` has a note of its own.
 * @type {Readonly<Record<Exclude<import('../usage/reasons.js').ReasonCode, 'unsupportedVersion'>, string>>}
 */
const reasonPhrases = Object.freeze({
  timeout: 'timed out',
  notFound: 'couldn’t find its program',
  unreachable: 'couldn’t connect',
  refused: 'got an error',
  invalidResponse: 'gave data Statumo can’t read',
  unreadable: 'couldn’t be opened',
  newerFormat: 'is from a newer Statumo or Usage mod',
  olderFormat: 'is from an older Usage mod',
  unexpected: 'failed unexpectedly',
})

/**
 * How a note names where a reading came from, before what the reading is.
 * @type {Readonly<Record<import('../usage/model.js').ReadingSource, string>>}
 */
const sourceNames = Object.freeze({
  mod: 'Usage mod',
  cache: 'cached',
  transcript: 'transcript',
  log: 'session-log',
  appServer: 'live',
  cli: 'agy usage',
  terminal: 'terminal',
})

/**
 * What a note calls each kind of reading. The three windows share one word, so their notes combine.
 * @type {Readonly<Record<ReadingKind, string>>}
 */
const kindNames = Object.freeze({ fiveHour: 'limits', sevenDay: 'limits', sevenDayFable: 'limits', context: 'context', resets: 'usage resets' })

/**
 * A note on a tool's sources.
 * @typedef {object} SourceNote
 * @property {string} text - The note, unescaped, a full sentence or two.
 * @property {boolean} linksReport - Whether the hover links the note to the diagnostics report, as for a source that gave data Statumo can't read, the failure a changed shape most often gives and most worth hearing about.
 */

/**
 * One reading on display, with where it came from and when it was observed.
 * @typedef {object} ShownReading
 * @property {ReadingKind} kind - Which reading.
 * @property {import('../usage/model.js').ReadingSource | null} source - Where it came from, when known.
 * @property {Date} observedAt - When it was observed.
 */

/**
 * List the readings a tool's item and hover show that carry the time they were observed. A window
 * whose kept reading ran out isn't shown, since its hover says when it was last read, and an idle
 * chat's context isn't either.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {{ contextIdleHours?: number }} settings - The context idle cut-off, in hours.
 * @param {Date} now - The current time.
 * @returns {ShownReading[]} The readings.
 */
function shownReadings(usage, settings, now) {
  /** The windows the view shows. */
  const keys = [...(hasFiveHourWindow(usage.limits) ? ['fiveHour'] : []), 'sevenDay', 'sevenDayFable']

  /** Each window's shown reading. */
  const windows = keys.map(key => ({ key, limit: shownLimit(usage.limits[key], key, now) }))

  /** The context, unless it's too old to show. */
  const context = isContextStale(usage.session, now, settings.contextIdleHours) ? null : usage.session?.context ?? null

  /** When the resets were read, from Claude's kept grants or Codex's answer. */
  const resetsAt = usage.resets ? (('observedAt' in usage.resets && usage.resets.observedAt) || ('readAt' in usage.resets && usage.resets.readAt) || null) : null

  return [
    ...windows.filter(({ limit }) => limit?.observedAt).map(({ key, limit }) => ({ kind: key, source: limit.source ?? null, observedAt: limit.observedAt })),
    ...(context?.observedAt ? [{ kind: 'context', source: context.source ?? null, observedAt: context.observedAt }] : []),
    ...(resetsAt ? [{ kind: 'resets', source: null, observedAt: resetsAt }] : []),
  ]
}

/**
 * Say which readings on display are older because a source failed: for each input whose last
 * attempt failed after a reading it supplies, or could have replaced, was observed, a note such as
 * `Using session-log limits from 11:45 AM. Live refresh timed out.` A reading observed after the
 * failed attempt gets no note, and neither does an input a setting switched off. Each note gives the
 * reading's own time, never the attempt's, and readings from one source and time share a note.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {readonly import('../usage/sources.js').SourceState[]} sources - What the tool last tried with each input.
 * @param {{ timeFormat?: '12h' | '24h', contextIdleHours?: number }} settings - How to show times, and the context idle cut-off.
 * @param {Date} now - The current time.
 * @returns {SourceNote[]} The notes, each linking the report when its source gave data Statumo can't read.
 */
function failureNotes(usage, sources, settings, now) {
  /** The inputs whose last attempt failed for a reason a note explains. */
  const failed = sources.filter(state => state.reason && state.reason !== 'unsupportedVersion' && !state.isOff && state.attemptedAt && Object.hasOwn(inputNames, state.id))

  /**
   * Each note's readings, by what it says apart from them.
   * @type {Map<string, { source: string | null, observedAt: Date, failure: string, isChangedShape: boolean, kinds: Set<string> }>}
   */
  const notes = new Map()

  for (const reading of shownReadings(usage, settings, now)) {
    for (const state of failed) {
      if (!inputReadings[state.id]?.includes(reading.kind) || state.attemptedAt.getTime() <= reading.observedAt.getTime()) continue

      /** The failed attempt's sentence, and what the note is grouped by. */
      const failure = `${inputNames[state.id]} ${reasonPhrases[state.reason] ?? reasonPhrases.unexpected}.`
      const key = JSON.stringify([reading.source, reading.observedAt.getTime(), failure])

      if (!notes.has(key)) notes.set(key, { source: reading.source, observedAt: reading.observedAt, failure, isChangedShape: state.reason === 'invalidResponse', kinds: new Set() })

      notes.get(key).kinds.add(kindNames[reading.kind])
    }
  }

  return [...notes.values()].map(({ source, observedAt, failure, isChangedShape, kinds }) => {
    /** What the note's readings are, such as `session-log limits and context`. */
    const what = [source && sourceNames[source], [...kinds].join(' and ')].filter(Boolean).join(' ')

    return { text: `Using ${what} from ${formatCompactReset(observedAt, now, settings.timeFormat)}. ${failure}`, linksReport: isChangedShape }
  })
}

/**
 * Say why Claude's context is missing while the Claude Code that Statumo found is older than the
 * Usage mod needs, naming that version, since such a version loads the mod but gives it nothing to report.
 * @param {readonly import('../usage/sources.js').SourceState[]} sources - What the tool last tried with each input.
 * @returns {string | null} The note, unescaped, or null when no input carries `unsupportedVersion`.
 */
function versionNote(sources) {
  /** The input that names the version. */
  const unsupported = sources.find(state => state.reason === 'unsupportedVersion' && state.version)

  return unsupported ? `No context: the Claude Code Statumo found, ${unsupported.version}, is older than the ${minimumClaudeVersion} the Usage mod needs.` : null
}

/**
 * Every note a tool's hover and label add for its sources: the version note first, then a note for
 * each reading a failed source left older.
 * @param {import('../usage/model.js').ToolUsage} usage - The tool's usage.
 * @param {readonly import('../usage/sources.js').SourceState[]} sources - What the tool last tried with each input.
 * @param {{ timeFormat?: '12h' | '24h', contextIdleHours?: number }} settings - How to show times, and the context idle cut-off.
 * @param {Date} now - The current time.
 * @returns {SourceNote[]} The notes.
 */
function sourceNotes(usage, sources, settings, now) {
  if (!sources.length) return []

  /** The note on a Claude Code too old for the Usage mod. */
  const version = versionNote(sources)

  return [...(version ? [{ text: version, linksReport: false }] : []), ...failureNotes(usage, sources, settings, now)]
}

export { failureNotes, sourceNotes, versionNote }
