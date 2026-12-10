/**
 * Codex usage reader.
 * @file Read Codex session logs for this workspace's context use and the account's latest rate limits,
 * preferring the app server's live limits when they were read more recently, and adding its usage resets.
 */

import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { emptyLimits } from '../../usage/model.js'
import { createAccessReader } from './account.js'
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
 * Create a Codex usage reader, which keeps what it has read of each log between calls.
 * @param {object} [options] - How to read the file system.
 * @param {(filePath: string) => Promise<{ size: number, mtimeMs: number } | undefined>} [options.stat] - Stats a log, or resolves undefined when it's gone.
 * @returns {(options: { homeDirectory: string, folders: ReadonlyArray<string>, now: Date, live?: import('./live.js').LiveStatus | null, getWaiting?: function, full?: boolean }) => Promise<import('../../usage/model.js').ToolUsage | null>} The reader.
 */
function createCodexReader({ stat } = {}) {
  /** The log index, the log head reader, the log scanner, the title reader, and the access reader. */
  const index = createLogIndex({ stat })
  const heads = createHeadReader()
  const scanner = createLogScanner()
  const readTitles = createTitleReader()
  const readAccess = createAccessReader()

  /**
   * Read Codex's usage for a workspace.
   * @param {object} options - Where to read and what to match.
   * @param {string} options.homeDirectory - The Codex home folder.
   * @param {readonly string[]} options.folders - The workspace folders' paths.
   * @param {Date} options.now - The current time.
   * @param {import('./live.js').LiveStatus | null} [options.live] - The app server's latest status, if read.
   * @param {(home: string, threadId: string, now: Date) => import('./waiting.js').WaitingReading | null} [options.getWaiting] - Read cached live activity for this profile and thread.
   * @param {boolean} [options.full] - Whether to stat every recent log, not only the ones likely to have changed.
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when there are no recent logs and no live status.
   */
  async function readCodexUsage({ homeDirectory, folders, now, live = null, getWaiting = () => null, full = false }) {
    /** The recent logs, newest first, whether every recent log was stat-ed, and the logs' paths. */
    const { logs, isFull } = await index.list(path.join(homeDirectory, 'sessions'), now, { full })
    const filePaths = logs.map(log => log.filePath)

    heads.retain(filePaths)
    scanner.retain(filePaths)

    // After a full pass, every refresh stats the workspace's logs, so reopening an older session here shows at once.
    if (isFull) {
      /** Each log's head. */
      const logHeads = await Promise.all(logs.map(log => heads.read(log.filePath, log.size)))

      index.track(logs.filter((_, position) => isInWorkspace(logHeads[position].cwd, folders)).map(log => log.filePath))
    }

    if (!logs.length && !live?.limits && !live?.resets) return null

    /** The workspace's session, the scan with the newest limits, and the oldest modified time a log can have to hold limits worth showing. */
    let session = null
    let limitsScan = null
    const limitsCutoff = now.getTime() - limitsMaxAgeMs

    for (const log of logs) {
      /**
       * Whether the log can hold a newer limits reading than the newest so far. A log's events are
       * logged before it was last modified, and the logs come newest first, so once one can't,
       * no later one can either.
       */
      const canHoldNewerLimits = log.mtimeMs >= limitsCutoff && (!limitsScan || log.mtimeMs + timestampSlackMs >= limitsTime(limitsScan))

      if (session && !canHoldNewerLimits) break

      /** The log's head, and whether it's the newest log in the workspace. */
      const head = await heads.read(log.filePath, log.size)
      const isWorkspaceLog = !session && isInWorkspace(head.cwd, folders)

      if (!isWorkspaceLog && !canHoldNewerLimits) continue

      /** The log's latest token counts. */
      const scan = await scanner.scan(log.filePath, log)

      if (isWorkspaceLog) {
        /** Session titles by id. */
        const titles = await readTitles(homeDirectory)

        /** Live activity for the selected rollout, when the wrapper confirms it. */
        const liveActivity = head.id ? getWaiting(homeDirectory, head.id, now) : null

        session = {
          title: (head.id && titles.get(head.id)) || null,
          cwd: head.cwd,
          context: scan.context,
          activity: liveActivity?.activity ?? scan.activity,
          ...(liveActivity && { isActivityLive: true, rolloutActivity: scan.activity, statuses: [{ waiting: liveActivity.waiting, statusAt: liveActivity.statusAt }] }),
          workingStaleMs: codexWorkingStaleMs,
          updatedAt: new Date(log.mtimeMs),
        }
      }

      if (canHoldNewerLimits && scan.limits && (!limitsScan || limitsTime(scan) > limitsTime(limitsScan))) limitsScan = scan
    }

    /** Whether the live limits are newer than the logs' latest limits. */
    const isLiveNewer = Boolean(live?.limits) && (!limitsScan?.limitsAt || live.readAt > limitsScan.limitsAt)

    return {
      session,
      limits: (isLiveNewer ? live.limits : limitsScan?.limits) ?? emptyLimits(),
      limitsUpdatedAt: (isLiveNewer ? live.readAt : limitsScan?.limitsAt) ?? null,
      plan: limitsScan?.plan ?? null,
      // Only a ChatGPT sign-in reports a plan or live limits, so either stands in when the auth file doesn't say.
      access: (await readAccess(homeDirectory)) ?? (limitsScan?.plan || live?.limits ? 'subscription' : null),
      resets: live?.resets ?? null,
    }
  }

  return readCodexUsage
}

export { createCodexReader }
