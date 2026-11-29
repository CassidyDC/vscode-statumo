/**
 * Codex usage reader.
 * @file Read Codex session logs for this workspace's context use and the account's latest rate limits,
 * preferring the app server's live limits when they were read more recently, and adding its usage resets.
 */

import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { emptyLimits } from '../../usage/model.js'
import { createAccessReader } from './account.js'
import { createHeadReader, listLogs } from './logs.js'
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
 * @returns {(options: { homeDirectory: string, folders: ReadonlyArray<string>, now: Date, live?: import('./live.js').LiveStatus | null }) => Promise<import('../../usage/model.js').ToolUsage | null>} The reader.
 */
function createCodexReader() {
  /** The log head reader, the log scanner, the title reader, and the access reader. */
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
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when there are no recent logs and no live status.
   */
  async function readCodexUsage({ homeDirectory, folders, now, live = null }) {
    /** The recent logs, newest first, and their paths. */
    const logs = await listLogs(path.join(homeDirectory, 'sessions'), now)
    const filePaths = logs.map(log => log.filePath)

    heads.retain(filePaths)
    scanner.retain(filePaths)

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

        session = {
          title: (head.id && titles.get(head.id)) || null,
          cwd: head.cwd,
          context: scan.context,
          activity: scan.activity,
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
