/**
 * Claude Code usage reader.
 * @file Combine the Usage mod's session and limits files with the session's transcript title and usage-limit stops, the signed-in account, and Claude Code's cached usage.
 * An input that can't be read keeps its last value, and the reader keeps why it failed.
 */

import os from 'node:os'
import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { hasLimits, keepLimit } from '../../usage/model.js'
import { createAccountReader } from './account.js'
import { createLimitsReader } from './limits.js'
import { createSessionReader, createStatusReader, pruneClaudeSessions } from './sessions.js'
import { createTranscriptReader } from './transcript.js'

/**
 * The limits a Claude Code item shows, and when each source was read.
 * @typedef {object} PickedLimits
 * @property {import('../../usage/model.js').Limits} limits - The 5-hour, 7-day, and 7-day Fable windows.
 * @property {Date | null} limitsUpdatedAt - When the 5-hour and 7-day windows were read.
 * @property {Date | null} fableUpdatedAt - When the Fable window was read.
 */

/**
 * Pick the newer of the mod's limits and Claude Code's cached usage for the 5-hour and 7-day windows,
 * taking both from one source so they describe one reading. The Fable window, and whether the plan has
 * no 5-hour window, only come from the cache.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @param {import('./account.js').CachedUsage | null} cached - The limits Claude Code cached.
 * @returns {PickedLimits} The limits to show.
 */
function pickLimits(modLimits, cached) {
  /** Whether the cache has a 5-hour or 7-day reading newer than the mod's. */
  const isCacheNewer = Boolean(cached && hasLimits(cached.limits) && (!modLimits || cached.updatedAt > modLimits.updatedAt))

  /** The source of the 5-hour and 7-day windows. */
  const source = isCacheNewer ? cached : modLimits

  /** The cache's Fable window, and the 5-hour window from the source. */
  const sevenDayFable = cached?.limits.sevenDayFable ?? null
  const fiveHour = source?.limits.fiveHour ?? null

  /** Only the cache says whether the plan lacks a 5-hour window, since the mod's file lists only the windows it has. */
  const noFiveHour = Boolean(cached?.limits.noFiveHour) && !fiveHour

  return {
    limits: { fiveHour, sevenDay: source?.limits.sevenDay ?? null, sevenDayFable, ...(noFiveHour && { noFiveHour }) },
    limitsUpdatedAt: source?.updatedAt ?? null,
    fableUpdatedAt: sevenDayFable ? cached.updatedAt : null,
  }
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
 * @param {PickedLimits} picked - The limits to show.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @param {Array<import('./transcript.js').Transcript | null>} transcripts - The transcripts read, with their latest stop at each limit.
 * @returns {PickedLimits} The limits with each reached one at 100%.
 */
function markLimitHits(picked, modLimits, transcripts) {
  /** The limits so far, and when they were read. */
  let { limits, limitsUpdatedAt } = picked

  for (const window of hitWindows) {
    /** The latest stop at the limit across the transcripts, and whether its transcript's reading was kept after a failure. */
    const { hit, isKept } = transcripts.reduce((latest, transcript) => {
      /** The transcript's stop at the limit. */
      const stop = transcript?.limitHits[window] ?? null
      return stop && (!latest.hit || stop.at > latest.hit.at) ? { hit: stop, isKept: Boolean(transcript.isKept) } : latest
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
    if (reading && picked.limitsUpdatedAt >= resetsAt && (!reportedReset || reportedReset > resetsAt)) continue

    /** The limit at 100%. */
    const full = { percentUsed: Math.max(100, reading?.percentUsed ?? 0), resetsAt }

    limits = { ...limits, [window]: isKept ? keepLimit(full, hit.at) : full }
    limitsUpdatedAt = limitsUpdatedAt && limitsUpdatedAt > hit.at ? limitsUpdatedAt : hit.at
  }

  return { ...picked, limits, limitsUpdatedAt }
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
 * Create a Claude Code usage reader, which keeps what it has read of each file between calls.
 * @returns {((options: ClaudeReadOptions) => Promise<import('../../usage/model.js').ToolUsage | null>) & { failures: () => ClaudeFailures }} The reader, and why each input failed in its last read.
 */
function createClaudeReader() {
  /** The session, status, limits, transcript, and account readers. */
  const readSessions = createSessionReader()
  const readStatuses = createStatusReader()
  const readLimits = createLimitsReader()
  const readTranscripts = createTranscriptReader()
  const readAccount = createAccountReader()

  /**
   * Why each input failed in the last read.
   * @type {ClaudeFailures}
   */
  let lastFailures = { sessions: null, statuses: null, limits: null, account: null, usageCache: null, transcripts: null }

  /**
   * Read Claude Code's usage for a workspace.
   * @param {object} options - Where to read and what to match.
   * @param {string} options.configDirectory - The Claude config folder.
   * @param {boolean} [options.usesConfigDirVariable] - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`; by default, when the folder isn't `~/.claude`.
   * @param {readonly string[]} options.folders - The workspace folders' paths.
   * @param {ClaudeReadOptions['onCache']} [options.onCache] - Told how old the usage cache is and when Claude Code was last used.
   * @param {ClaudeReadOptions['readResets']} [options.readResets] - Supplies the latest summary for the account.
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when neither the mod nor Claude Code's usage cache has anything.
   */
  async function readClaudeUsage({ configDirectory, usesConfigDirVariable = path.resolve(configDirectory) !== path.join(os.homedir(), '.claude'), folders, onCache, readResets }) {
    /** Every session, newest first, the mod's latest limits, and the signed-in account with its cached limits. */
    const [sessions, modLimits, account] = await Promise.all([
      readSessions(configDirectory),
      readLimits(configDirectory),
      readAccount(configDirectory, usesConfigDirVariable),
    ])

    /** The account's cache state and live reset summary. */
    const cache = { cachedAt: account.usage?.updatedAt ?? null, activeAt: lastActiveAt(sessions, modLimits), access: account.access }
    const resets = readResets?.(cache, account.accountUuid) ?? null

    lastFailures = { sessions: readSessions.reason(), statuses: null, limits: readLimits.reason(), ...readAccount.reasons(), transcripts: null }

    onCache?.(cache)

    if (!sessions.length && !modLimits && !account.usage && !resets) return null

    /** The newest session in the workspace. */
    const session = sessions.find(candidate => isInWorkspace(candidate.cwd, folders)) ?? null

    /**
     * The transcripts to read: the workspace session's, for its title, and the newest session's,
     * since a usage-limit stop in any session blocks them all.
     */
    const transcriptPaths = [...new Set([session?.transcriptPath, sessions[0]?.transcriptPath].filter(Boolean))]

    /** What each transcript shows, and each process's status for the workspace session. */
    const [transcripts, statuses] = await Promise.all([readTranscripts(transcriptPaths), session ? readStatuses(configDirectory, session.id) : []])

    lastFailures = { ...lastFailures, statuses: session ? readStatuses.reason() : null, transcripts: readTranscripts.reason() }

    /** The workspace session's title, and the limits to show. */
    const title = session?.transcriptPath ? transcripts[transcriptPaths.indexOf(session.transcriptPath)]?.title ?? null : null
    const picked = markLimitHits(pickLimits(modLimits, account.usage), modLimits, transcripts)

    return {
      session: session && { title, cwd: session.cwd, context: session.context, activity: session.activity, statuses, updatedAt: session.updatedAt },
      ...picked,
      ...(resets && { resets }),
      plan: account.plan,
      // Claude Code reports rate limits only on a subscription, so limits stand in when the account file doesn't say.
      access: account.access ?? (modLimits || account.usage ? 'subscription' : null),
    }
  }

  /**
   * Give why each input failed in the last read.
   * @returns {ClaudeFailures} Each input's reason code, or null for one that didn't fail.
   */
  const failures = () => ({ ...lastFailures })
  return Object.assign(readClaudeUsage, { failures })
}

export { createClaudeReader, pruneClaudeSessions }
