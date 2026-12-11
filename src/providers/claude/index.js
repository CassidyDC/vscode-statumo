/**
 * Claude Code usage reader.
 * @file Combine the Usage mod's session and limits files with the session's transcript title and usage-limit stops, the signed-in account, and Claude Code's cached usage.
 * An input that can't be read keeps its last value, and the reader keeps why it failed.
 */

import os from 'node:os'
import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { hasLimits, keepLimit, limitsObservedAt, sourceLimit } from '../../usage/model.js'
import { createSourceTracker, readClock, timeRead } from '../../usage/sources.js'
import { createAccountReader } from './account.js'
import { createLimitsReader } from './limits.js'
import { createSessionReader, createStatusReader, pruneClaudeSessions } from './sessions.js'
import { createSignInWatch } from './sign-in.js'
import { createTranscriptReader } from './transcript.js'

/**
 * Pick the newer of the mod's limits and Claude Code's cached usage for the 5-hour and 7-day windows,
 * taking both from one source so they describe one reading. A tie goes to the mod. The Fable window,
 * and whether the plan has no 5-hour window, only come from the cache. Each reading names its source
 * and the time it was observed.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @param {import('./account.js').CachedUsage | null} cached - The limits Claude Code cached.
 * @returns {import('../../usage/model.js').Limits} The limits to show.
 */
function pickLimits(modLimits, cached) {
  /** Whether the cache has a 5-hour or 7-day reading newer than the mod's. */
  const isCacheNewer = Boolean(cached && hasLimits(cached.limits) && (!modLimits || cached.updatedAt > modLimits.updatedAt))

  /** The source of the 5-hour and 7-day windows, and its name. */
  const picked = isCacheNewer ? cached : modLimits
  const source = isCacheNewer ? 'cache' : 'mod'

  /** The cache's Fable window, and the 5-hour window from the source. */
  const sevenDayFable = sourceLimit(cached?.limits.sevenDayFable, 'cache', cached?.updatedAt ?? null)
  const fiveHour = sourceLimit(picked?.limits.fiveHour, source, picked?.updatedAt ?? null)

  /** Only the cache says whether the plan lacks a 5-hour window, since the mod's file lists only the windows it has. */
  const noFiveHour = Boolean(cached?.limits.noFiveHour) && !fiveHour

  return { fiveHour, sevenDay: sourceLimit(picked?.limits.sevenDay, source, picked?.updatedAt ?? null), sevenDayFable, ...(noFiveHour && { noFiveHour }) }
}

/**
 * How long each limit's window lasts, in milliseconds.
 * @type {Record<'fiveHour' | 'sevenDay', number>}
 */
const windowLengthsMs = { fiveHour: 5 * 3_600_000, sevenDay: 7 * 86_400_000 }

/**
 * The limits a usage-limit stop can mark as reached.
 * @type {ReadonlyArray<'fiveHour' | 'sevenDay'>}
 */
const hitWindows = Object.freeze(['fiveHour', 'sevenDay'])

/**
 * Show each limit Claude Code stopped a turn at as fully used, since the turn that reached it never
 * reports a reading and the last one can be 99% or less. Use the stop's reset when the latest reading
 * lacks one for that window. A stop counts until a later turn reports the same limit or it resets.
 * Each such limit is inferred from the transcript, observed when the turn stopped. A stop from before
 * the last sign-in change may be another account's, so it counts for nothing.
 * @param {import('../../usage/model.js').Limits} picked - The limits to show.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @param {Array<import('./transcript.js').Transcript | null>} transcripts - The transcripts read, with their latest stop at each limit.
 * @param {Date | null} [signInChangedAt] - When the last sign-in change was noticed, or null before any.
 * @returns {import('../../usage/model.js').Limits} The limits with each reached one at 100%.
 */
function markLimitHits(picked, modLimits, transcripts, signInChangedAt = null) {
  /** The limits so far, and when the picked 5-hour and weekly readings were observed. */
  let limits = picked
  const pickedAt = limitsObservedAt(picked)

  for (const window of hitWindows) {
    /** The latest stop at the limit across the transcripts, and whether its transcript's reading was kept after a failure. */
    const { hit, isKept } = transcripts.reduce((latest, transcript) => {
      /** The transcript's stop at the limit, and whether it's from after the last sign-in change. */
      const stop = transcript?.limitHits[window] ?? null
      const isCurrent = stop && (!signInChangedAt || stop.at >= signInChangedAt)

      return isCurrent && (!latest.hit || stop.at > latest.hit.at) ? { hit: stop, isKept: Boolean(transcript.isKept) } : latest
    }, { hit: null, isKept: false })

    if (!hit) continue

    /** A later turn reporting usage for this window supersedes the stop. */
    const modReading = modLimits?.limits[window]

    if (modReading && modLimits.updatedAt >= hit.at && (!modReading.resetsAt || modReading.resetsAt > hit.at)) continue

    /** The selected reading and whether its reset matches the window that just filled up. */
    const reading = limits[window]
    const reportedReset = reading?.resetsAt ?? null
    const untilReset = reportedReset ? reportedReset.getTime() - hit.at.getTime() : Number.NaN
    const isMatchingReset = untilReset > 0 && untilReset <= windowLengthsMs[window]
      && (!hit.resetsAt || Math.floor(reportedReset.getTime() / 60_000) === hit.resetsAt.getTime() / 60_000)

    /** Where possible, keep the matching reading's reset with its full precision. */
    const resetsAt = isMatchingReset ? reportedReset : hit.resetsAt

    if (!resetsAt) continue

    // Keep a newer reading of the next window if usage was fetched after the stop's reset.
    if (reading && pickedAt >= resetsAt && (!reportedReset || reportedReset > resetsAt)) continue

    /** The limit at 100%, inferred from the stop. */
    const full = { percentUsed: Math.max(100, reading?.percentUsed ?? 0), resetsAt, source: 'transcript', observedAt: hit.at, isInferred: true }
    limits = { ...limits, [window]: isKept ? keepLimit(full, hit.at) : full }
  }

  return limits
}

/**
 * Find when Claude Code was last used: the newer of the newest session file and the mod's limits file.
 * @param {import('./sessions.js').ClaudeSession[]} sessions - Every session, newest first.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @returns {Date | null} When Claude Code was last used, or null when there's no sign of use.
 */
function lastActiveAt(sessions, modLimits) {
  /** When each source last changed. */
  const times = [sessions[0]?.updatedAt, modLimits?.updatedAt].filter(Boolean)
  return times.length ? new Date(Math.max(...times.map(time => time.getTime()))) : null
}

/**
 * What a Claude Code usage read looks at, and who it tells about the usage cache.
 * @typedef {object} ClaudeReadOptions
 * @property {string} configDirectory - The Claude config folder.
 * @property {boolean} [usesConfigDirVariable] - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`; by default, when the folder isn't `~/.claude`.
 * @property {readonly string[]} folders - The workspace folders' paths.
 * @property {Date} [now] - When the read runs, which dates each input's attempt.
 * @property {(state: import('./usage-fetch.js').CacheState) => void} [onCache] - Told how old the usage cache is and when Claude Code was last used.
 * @property {(state: import('./usage-fetch.js').CacheState, accountUuid: string | null) => (import('./resets.js').ClaudeResets | null)} [readResets] - Supplies the latest summary for the account.
 */

/**
 * Why each of the Claude Code reader's inputs failed in its last read, or null for one that didn't.
 * @typedef {object} ClaudeFailures
 * @property {import('../../usage/reasons.js').ReasonCode | null} sessions - The mod's session files and their folder.
 * @property {import('../../usage/reasons.js').ReasonCode | null} statuses - The workspace session's status files and their folder.
 * @property {import('../../usage/reasons.js').ReasonCode | null} limits - The mod's `limits.json`.
 * @property {import('../../usage/reasons.js').ReasonCode | null} account - Claude Code's global config file.
 * @property {import('../../usage/reasons.js').ReasonCode | null} usageCache - The usage cache in the config file.
 * @property {import('../../usage/reasons.js').ReasonCode | null} transcripts - The session transcripts read.
 */

/**
 * The inputs the Claude Code reader reads, as `sources()` lists them, in the order of `ClaudeFailures`.
 * @type {readonly (keyof ClaudeFailures)[]}
 */
const claudeInputs = Object.freeze(['sessions', 'statuses', 'limits', 'account', 'usageCache', 'transcripts'])

/**
 * The Claude Code reader's inputs that the Usage mod writes.
 * @type {readonly (keyof ClaudeFailures)[]}
 */
const modInputs = Object.freeze(['sessions', 'statuses', 'limits'])

/**
 * Create a Claude Code usage reader, which keeps what it has read of each file between calls.
 *
 * When the signed-in account changes, including to signed out, the reader ignores the Usage mod's
 * `limits.json` until the mod rewrites it, and the transcripts' limit stops from before the change,
 * since neither names an account. It judges the limits by the time of the reading it returns, so a
 * rewrite that can't be read, which returns the last good reading, stays ignored.
 * @param {object} [options] - How the reader logs and times its reads, and where it keeps the account it last saw.
 * @param {{ info: (message: string) => void, warn?: (message: string) => void, debug?: (message: string) => void }} [options.log] - Logs the first parse of each file kind that holds up other extensions, and a sign-in that couldn't be saved.
 * @param {() => number} [options.clock] - Reads a clock that only moves forward, in milliseconds, which times each input's read.
 * @param {import('./sign-in.js').SignInStore} [options.signInStore] - Where the account last seen and the last change's time are kept for each config folder, by default in memory.
 * @returns {((options: ClaudeReadOptions) => Promise<import('../../usage/model.js').ToolUsage | null>) & { failures: () => ClaudeFailures, sources: () => import('../../usage/sources.js').SourceState[], modWrittenAt: () => Date | null }} The reader, why each input failed in its last read, each input's last attempt, how long it took, success, reading and failure, and when the mod last wrote a file it read.
 */
function createClaudeReader({ log, clock = readClock, signInStore } = {}) {
  /** The session, status, limits, transcript, and account readers. */
  const readSessions = createSessionReader(undefined, { log })
  const readStatuses = createStatusReader(undefined, { log })
  const readLimits = createLimitsReader(undefined, { log })
  const readTranscripts = createTranscriptReader()
  const readAccount = createAccountReader({ log })

  /** The watch on the signed-in account. */
  const signIn = createSignInWatch(signInStore, { log })

  /**
   * Why each input failed in the last read.
   * @type {ClaudeFailures}
   */
  let lastFailures = { sessions: null, statuses: null, limits: null, account: null, usageCache: null, transcripts: null }

  /** Each input's last attempt, success, reading, and failure. */
  const tracker = createSourceTracker(claudeInputs)

  /** When the mod last wrote a session or limits file the reader read, and when the last read's sign-in change was noticed. */
  let lastModWriteAt = null
  let lastSignInChangeAt = null

  /**
   * Read Claude Code's usage for a workspace.
   * @param {object} options - Where to read and what to match.
   * @param {string} options.configDirectory - The Claude config folder.
   * @param {boolean} [options.usesConfigDirVariable] - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`; by default, when the folder isn't `~/.claude`.
   * @param {readonly string[]} options.folders - The workspace folders' paths.
   * @param {Date} [options.now] - When the read runs, which dates each input's attempt.
   * @param {ClaudeReadOptions['onCache']} [options.onCache] - Told how old the usage cache is and when Claude Code was last used.
   * @param {ClaudeReadOptions['readResets']} [options.readResets] - Supplies the latest summary for the account.
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when neither the mod nor Claude Code's usage cache has anything.
   */
  async function readClaudeUsage({ configDirectory, usesConfigDirVariable = path.resolve(configDirectory) !== path.join(os.homedir(), '.claude'), folders, now = new Date(), onCache, readResets }) {
    /** Every session, newest first, the mod's latest limits, and the signed-in account with its cached limits, each with how long its read took. */
    const [timedSessions, timedLimits, timedAccount] = await Promise.all([
      timeRead(() => readSessions(configDirectory), clock),
      timeRead(() => readLimits(configDirectory), clock),
      timeRead(() => readAccount(configDirectory, usesConfigDirVariable), clock),
    ])

    /** What each of the three reads gave. */
    const [sessions, modLimits, account] = [timedSessions.value, timedLimits.value, timedAccount.value]

    /** The account's cache state and live reset summary. */
    const cache = { cachedAt: account.usage?.updatedAt ?? null, activeAt: lastActiveAt(sessions, modLimits), access: account.access }
    const resets = readResets?.(cache, account.accountUuid) ?? null

    lastFailures = { sessions: readSessions.reason(), statuses: null, limits: readLimits.reason(), ...readAccount.reasons(), transcripts: null }
    lastModWriteAt = cache.activeAt

    /**
     * When the last sign-in change was noticed, judged only from a config file that's there and could
     * be read. A config file without an account is a sign-out, and a missing one says nothing.
     */
    const signInChangedAt = await signIn.observe(configDirectory, lastFailures.account || !readAccount.hasFile() ? null : account, now)

    /** The mod's limits, unless the reading is from before the last sign-in change and so may be another account's. */
    const accountLimits = modLimits && (!signInChangedAt || modLimits.updatedAt > signInChangedAt) ? modLimits : null

    lastSignInChangeAt = signInChangedAt

    // The account and Claude Code's usage cache come from one read of the same file.
    tracker.record('sessions', now, { reason: lastFailures.sessions, hasReading: sessions.length > 0, durationMs: timedSessions.durationMs })
    tracker.record('limits', now, { reason: lastFailures.limits, hasReading: Boolean(modLimits && hasLimits(modLimits.limits)), durationMs: timedLimits.durationMs })
    tracker.record('account', now, { reason: lastFailures.account, hasReading: Boolean(account.accountUuid || account.access), durationMs: timedAccount.durationMs })
    tracker.record('usageCache', now, { reason: lastFailures.usageCache, hasReading: Boolean(account.usage && hasLimits(account.usage.limits)), durationMs: timedAccount.durationMs })
    onCache?.(cache)

    if (!sessions.length && !accountLimits && !account.usage && !resets) return null

    /** The newest session in the workspace. */
    const session = sessions.find(candidate => isInWorkspace(candidate.cwd, folders)) ?? null

    /**
     * The transcripts to read: the workspace session's, for its title, and the newest session's,
     * since a usage-limit stop in any session blocks them all.
     */
    const transcriptPaths = [...new Set([session?.transcriptPath, sessions[0]?.transcriptPath].filter(Boolean))]

    /** What each transcript shows, and each process's status for the workspace session, each with how long its read took. */
    const [timedTranscripts, timedStatuses] = await Promise.all([
      timeRead(() => readTranscripts(transcriptPaths), clock),
      timeRead(async () => (session ? readStatuses(configDirectory, session.id) : []), clock),
    ])

    /** What the two reads gave. */
    const [transcripts, statuses] = [timedTranscripts.value, timedStatuses.value]

    lastFailures = { ...lastFailures, statuses: session ? readStatuses.reason() : null, transcripts: readTranscripts.reason() }

    if (session) tracker.record('statuses', now, { reason: lastFailures.statuses, hasReading: statuses.length > 0, durationMs: timedStatuses.durationMs })

    if (transcriptPaths.length) tracker.record('transcripts', now, { reason: lastFailures.transcripts, hasReading: transcripts.some(Boolean), durationMs: timedTranscripts.durationMs })

    /** The workspace session's title, its context with where it came from, and the limits to show. */
    const title = session?.transcriptPath ? transcripts[transcriptPaths.indexOf(session.transcriptPath)]?.title ?? null : null
    const context = session?.context && { ...session.context, source: 'mod', observedAt: session.updatedAt }
    const limits = markLimitHits(pickLimits(accountLimits, account.usage), accountLimits, transcripts, signInChangedAt)

    return {
      session: session && { title, cwd: session.cwd, context, activity: session.activity, statuses, updatedAt: session.updatedAt },
      limits,
      ...(resets && { resets }),
      plan: account.plan,
      // Claude Code reports rate limits only on a subscription, so limits stand in when the account file doesn't say.
      access: account.access ?? (accountLimits || account.usage ? 'subscription' : null),
    }
  }

  /**
   * Give why each input failed in the last read.
   * @returns {ClaudeFailures} Each input's reason code, or null for one that didn't fail.
   */
  const failures = () => ({ ...lastFailures })

  /**
   * Give when the mod last wrote a session or limits file the reader read, so a Claude Code version
   * read before then can't be blamed for a mod that reports nothing.
   * @returns {Date | null} The time, or null when the mod's files hold nothing.
   */
  const modWrittenAt = () => lastModWriteAt

  /**
   * List each input's last attempt, success, reading, and failure. The account's input carries when
   * the last sign-in change was noticed, for the diagnostics report.
   * @returns {import('../../usage/sources.js').SourceState[]} Each input's state.
   */
  const sources = () => tracker.list().map(state => (state.id === 'account' && lastSignInChangeAt ? { ...state, signInChangedAt: lastSignInChangeAt } : state))
  return Object.assign(readClaudeUsage, { failures, sources, modWrittenAt })
}

export { claudeInputs, createClaudeReader, modInputs, pruneClaudeSessions }
