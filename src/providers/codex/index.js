/**
 * Codex usage reader.
 * @file Read Codex session logs for this workspace's context use and the account's latest rate limits,
 * preferring the app server's live limits when they were read more recently, and adding its usage resets.
 * An input that can't be read keeps its last value, and the reader keeps why it failed.
 */

import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { emptyLimits, hasLimits, keepLimit, sourceLimits } from '../../usage/model.js'
import { createSourceTracker, readClock, timeRead } from '../../usage/sources.js'
import { createCodexAccount } from './account.js'
import { currentResets, isLiveRecent } from './live.js'
import { createHeadReader, createLogIndex } from './logs.js'
import { createLogScanner } from './scan.js'
import { createTitleReader } from './titles.js'

/**
 * How long a working Codex session may go without writing to its log before it counts as idle, in
 * milliseconds. Codex writes nothing while the model thinks, which can take minutes, and logs no end
 * to a turn that quit, so this is longer than Claude Code's.
 * @type {number}
 */
const codexWorkingStaleMs = 10 * 60_000

/**
 * How long ago a log may last have changed and still give the account's limits, in milliseconds:
 * the longest window, past which any reading it holds has reset.
 * @type {number}
 */
const limitsMaxAgeMs = 7 * 86_400_000

/**
 * How far a log's modified time may trail the time its events carry, in milliseconds, since some
 * file systems keep modified times to the second or coarser.
 * @type {number}
 */
const timestampSlackMs = 2000

/**
 * When a scan's limits were logged, for comparing scans.
 * @param {import('./scan.js').LogScan} scan - The scan.
 * @returns {number} The time in epoch milliseconds, or -Infinity when the limits carry no time.
 */
function limitsTime(scan) {
  return scan.limitsAt?.getTime() ?? -Infinity
}

/**
 * Why each of the Codex reader's inputs failed in its last read, or null for one that didn't.
 * @typedef {object} CodexFailures
 * @property {import('../../usage/reasons.js').ReasonCode | null} logs - The session folders and logs: `unreadable`, or `invalidResponse` for limits whose shape changed.
 * @property {import('../../usage/reasons.js').ReasonCode | null} titles - The session index.
 * @property {import('../../usage/reasons.js').ReasonCode | null} auth - The auth file.
 */

/**
 * Mark a scan's limits as kept, with the time they were logged.
 * @param {import('../../usage/model.js').Limits} limits - The limits.
 * @param {Date | null} limitsAt - When they were logged.
 * @returns {import('../../usage/model.js').Limits} The kept limits.
 */
function keepLimits(limits, limitsAt) {
  return { ...limits, fiveHour: keepLimit(limits.fiveHour, limitsAt), sevenDay: keepLimit(limits.sevenDay, limitsAt) }
}

/**
 * The inputs the Codex reader reads, as `sources()` lists them, in the order of `CodexFailures`.
 * @type {readonly (keyof CodexFailures)[]}
 */
const codexInputs = Object.freeze(['logs', 'titles', 'auth'])

/**
 * Create a Codex usage reader, which keeps what it has read of each log between calls. After a sign-in
 * change, the logs' limits from before it are left out, since the logs name no account.
 * @param {object} [options] - How to read the file system, and the account tracker to share.
 * @param {(filePath: string) => Promise<{ size: number, mtimeMs: number } | undefined>} [options.stat] - Stats a log, or resolves undefined when it's gone.
 * @param {ReturnType<typeof createCodexAccount>} [options.account] - The Codex account tracker, which the live status shares.
 * @param {() => number} [options.clock] - Reads a clock that only moves forward, in milliseconds, which times each input's read.
 * @returns {((options: { homeDirectory: string, folders: ReadonlyArray<string>, now: Date, live?: import('./live.js').LiveStatus | null, getWaiting?: function, full?: boolean }) => Promise<import('../../usage/model.js').ToolUsage | null>) & { failures: () => CodexFailures, sources: () => import('../../usage/sources.js').SourceState[] }} The reader, why each input failed in its last read, and each input's last attempt, how long it took, success, reading and failure.
 */
function createCodexReader({ stat, account = createCodexAccount(), clock = readClock } = {}) {
  /** The log index, the log head reader, the log scanner, and the title reader. */
  const index = createLogIndex({ stat })
  const heads = createHeadReader()
  const scanner = createLogScanner()
  const readTitles = createTitleReader()

  /**
   * Why each input failed in the last read.
   * @type {CodexFailures}
   */
  let lastFailures = { logs: null, titles: null, auth: null }

  /** Each input's last attempt, success, reading, and failure. */
  const tracker = createSourceTracker(codexInputs)

  /** When the last read's sign-in change was noticed. */
  let lastSignInChangeAt = null

  /**
   * Read Codex's usage for a workspace.
   * @param {object} options - Where to read and what to match.
   * @param {string} options.homeDirectory - The Codex home folder.
   * @param {readonly string[]} options.folders - The workspace folders' paths.
   * @param {Date} options.now - The current time.
   * @param {import('./live.js').LiveStatus | null} [options.live] - The app server's latest status, if read, without what may be another account's. Each part shows only while it's no older than 7 days.
   * @param {(home: string, threadId: string, now: Date) => import('./waiting.js').WaitingReading | null} [options.getWaiting] - Read cached live activity for this profile and thread.
   * @param {boolean} [options.full] - Whether to stat every recent log, not only the ones likely to have changed.
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when there are no recent logs and no live status.
   */
  async function readCodexUsage({ homeDirectory, folders, now, live = null, getWaiting = () => null, full = false }) {
    /** When the read began, which times the logs' part of it, and how long the session index took, which isn't part of the logs'. */
    const startedAt = clock()
    let titlesMs = 0

    /** The recent logs, newest first, whether every recent log was stat-ed, why listing them failed, and the logs' paths. */
    const { logs, isFull, reason: listReason } = await index.list(path.join(homeDirectory, 'sessions'), now, { full })
    const filePaths = logs.map(log => log.filePath)

    /** Why the logs failed this read: the listing, a log that can't be read, or limits whose shape changed. */
    let logsReason = listReason

    lastFailures = { logs: listReason, titles: null, auth: null }

    heads.retain(filePaths)
    scanner.retain(filePaths)

    // After a full pass, every refresh stats the workspace's logs, so reopening an older session here shows at once.
    if (isFull) {
      /** Each log's head. */
      const logHeads = await Promise.all(logs.map(log => heads.read(log.filePath, log.size)))

      index.track(logs.filter((_, position) => isInWorkspace(logHeads[position]?.cwd, folders)).map(log => log.filePath))
    }

    /** The live limits and resets recent enough to show. */
    const liveLimits = live?.limits && isLiveRecent(live.limitsReadAt, now) ? live.limits : null
    const resets = currentResets(live?.resets, live?.resetsReadAt, now)

    if (!logs.length && !liveLimits && !resets) {
      tracker.record('logs', now, { reason: listReason, durationMs: clock() - startedAt })
      return null
    }

    /** The workspace's session, the scan with the newest limits, whether its log failed, and the oldest modified time a log can have to hold limits worth showing. */
    let session = null
    let limitsScan = null
    let isLimitsKept = false
    const limitsCutoff = now.getTime() - limitsMaxAgeMs

    for (const log of logs) {
      /**
       * Whether the log can hold a newer limits reading than the newest so far. A log's events are
       * logged before it was last modified, and the logs come newest first, so once one can't,
       * no later one can either.
       */
      const canHoldNewerLimits = log.mtimeMs >= limitsCutoff && (!limitsScan || log.mtimeMs + timestampSlackMs >= limitsTime(limitsScan))

      if (session && !canHoldNewerLimits) break

      /** The log's head, or null when it can't be read and wasn't read before. */
      const head = await heads.read(log.filePath, log.size)

      // A log that can't be read keeps its last reading, and one with none is skipped for this read.
      if (!head) {
        logsReason ??= 'unreadable'
        continue
      }

      /** Whether it's the newest log in the workspace. */
      const isWorkspaceLog = !session && isInWorkspace(head.cwd, folders)

      if (!isWorkspaceLog && !canHoldNewerLimits) continue

      /** The log's latest token counts, and why its scan failed. */
      const scan = await scanner.scan(log.filePath, log)
      const scanReason = scanner.reason(log.filePath) ?? scan.limitsReason

      logsReason ??= scanReason

      if (scanReason === 'unreadable' && !scanner.has(log.filePath)) continue

      if (isWorkspaceLog) {
        /** Session titles by id, and how long reading them took. */
        const { value: titles, durationMs: titlesDurationMs } = await timeRead(() => readTitles(homeDirectory), clock)

        titlesMs = titlesDurationMs
        lastFailures.titles = readTitles.reason()
        tracker.record('titles', now, { reason: lastFailures.titles, hasReading: titles.size > 0, durationMs: titlesMs })

        /** Live activity for the selected rollout, when the wrapper confirms it. */
        const liveActivity = head.id ? getWaiting(homeDirectory, head.id, now) : null

        session = {
          title: (head.id && titles.get(head.id)) || null,
          cwd: head.cwd,
          context: scan.context && { ...scan.context, source: 'log', observedAt: new Date(log.mtimeMs) },
          activity: liveActivity?.activity ?? scan.activity,
          ...(liveActivity && { isActivityLive: true, rolloutActivity: scan.activity, statuses: [{ waiting: liveActivity.waiting, statusAt: liveActivity.statusAt }] }),
          workingStaleMs: codexWorkingStaleMs,
          updatedAt: new Date(log.mtimeMs),
        }
      }

      if (canHoldNewerLimits && scan.limits && (!limitsScan || limitsTime(scan) > limitsTime(limitsScan))) {
        limitsScan = scan
        isLimitsKept = Boolean(scanReason)
      }
    }

    /** How long the logs took, and how Codex signs in, with how long reading that took. */
    const logsMs = clock() - startedAt - titlesMs
    const { value: { access }, durationMs: authMs } = await timeRead(() => account.read(homeDirectory, now), clock)

    /** When the last sign-in change was noticed, and the scan with the logs' limits, unless they were logged before it and so may be another account's. */
    const { changedAt: signInChangedAt } = await account.identity(homeDirectory)
    const accountScan = limitsScan && (!signInChangedAt || limitsTime(limitsScan) >= signInChangedAt.getTime()) ? limitsScan : null

    /** Whether the live limits are newer than the logs' latest limits. */
    const isLiveNewer = Boolean(liveLimits) && (!accountScan?.limitsAt || live.limitsReadAt > accountScan.limitsAt)

    /** The logs' limits, marked as kept when their log couldn't be read or its latest limits changed shape. */
    const logLimits = accountScan?.limits && isLimitsKept ? keepLimits(accountScan.limits, accountScan.limitsAt) : accountScan?.limits

    /** The limits to show, each naming its source and when it was observed. */
    const limits = isLiveNewer ? sourceLimits(liveLimits, 'appServer', live.limitsReadAt) : (logLimits ? sourceLimits(logLimits, 'log', accountScan.limitsAt) : emptyLimits())

    lastFailures = { logs: logsReason, titles: lastFailures.titles, auth: account.reason() }
    lastSignInChangeAt = signInChangedAt
    tracker.record('logs', now, { reason: logsReason, hasReading: Boolean(session?.context || (limitsScan?.limits && hasLimits(limitsScan.limits))), durationMs: logsMs })
    tracker.record('auth', now, { reason: lastFailures.auth, hasReading: access !== null, durationMs: authMs })

    return {
      session,
      limits,
      plan: accountScan?.plan ?? null,
      // Only a ChatGPT sign-in reports a plan or live limits, so either stands in when the auth file doesn't say.
      access: access ?? (accountScan?.plan || liveLimits ? 'subscription' : null),
      resets,
    }
  }

  /**
   * Give why each input failed in the last read.
   * @returns {CodexFailures} Each input's reason code, or null for one that didn't fail.
   */
  const failures = () => ({ ...lastFailures })

  /**
   * List each input's last attempt, success, reading, and failure. The sign-in file's input carries
   * when the last sign-in change was noticed, for the diagnostics report.
   * @returns {import('../../usage/sources.js').SourceState[]} Each input's state.
   */
  const sources = () => tracker.list().map(state => (state.id === 'auth' && lastSignInChangeAt ? { ...state, signInChangedAt: lastSignInChangeAt } : state))
  return Object.assign(readCodexUsage, { failures, sources })
}

export { codexInputs, createCodexReader }
