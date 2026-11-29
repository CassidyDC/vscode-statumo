/**
 * Claude Code usage reader.
 * @file Combine the Usage mod's session and limits files with the session's transcript title, the signed-in account, and Claude Code's cached usage.
 */

import os from 'node:os'
import path from 'node:path'
import { isInWorkspace } from '../../files/paths.js'
import { hasLimits } from '../../usage/model.js'
import { createAccountReader } from './account.js'
import { createLimitsReader } from './limits.js'
import { createSessionReader, pruneClaudeSessions } from './sessions.js'
import { createTitleReader } from './title.js'

/**
 * The limits a Claude Code item shows, and when each source was read.
 * @typedef {object} PickedLimits
 * @property {import('../../usage/model.js').Limits} limits - The 5-hour, 7-day, and 7-day Fable windows.
 * @property {Date | null} limitsUpdatedAt - When the 5-hour and 7-day windows were read.
 * @property {Date | null} fableUpdatedAt - When the Fable window was read.
 */

/**
 * Pick the newer of the mod's limits and Claude Code's cached usage for the 5-hour and 7-day windows,
 * taking both from one source so they describe one reading. The Fable window only comes from the cache.
 * @param {import('./limits.js').ClaudeLimits | null} modLimits - The limits the mod wrote.
 * @param {import('./account.js').CachedUsage | null} cached - The limits Claude Code cached.
 * @returns {PickedLimits} The limits to show.
 */
function pickLimits(modLimits, cached) {
  /** Whether the cache has a 5-hour or 7-day reading newer than the mod's. */
  const isCacheNewer = Boolean(cached && hasLimits(cached.limits) && (!modLimits || cached.updatedAt > modLimits.updatedAt))

  /** The source of the 5-hour and 7-day windows. */
  const source = isCacheNewer ? cached : modLimits

  /** The cache's Fable window. */
  const sevenDayFable = cached?.limits.sevenDayFable ?? null

  return {
    limits: { fiveHour: source?.limits.fiveHour ?? null, sevenDay: source?.limits.sevenDay ?? null, sevenDayFable },
    limitsUpdatedAt: source?.updatedAt ?? null,
    fableUpdatedAt: sevenDayFable ? cached.updatedAt : null,
  }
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
 */

/**
 * Create a Claude Code usage reader, which keeps what it has read of each file between calls.
 * @returns {(options: ClaudeReadOptions) => Promise<import('../../usage/model.js').ToolUsage | null>} The reader.
 */
function createClaudeReader() {
  /** The session, limits, title, and account readers. */
  const readSessions = createSessionReader()
  const readLimits = createLimitsReader()
  const readTitle = createTitleReader()
  const readAccount = createAccountReader()

  /**
   * Read Claude Code's usage for a workspace.
   * @param {object} options - Where to read and what to match.
   * @param {string} options.configDirectory - The Claude config folder.
   * @param {boolean} [options.usesConfigDirVariable] - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`; by default, when the folder isn't `~/.claude`.
   * @param {readonly string[]} options.folders - The workspace folders' paths.
   * @param {(state: import('./usage-fetch.js').CacheState) => void} [options.onCache] - Told how old the usage cache is and when Claude Code was last used.
   * @returns {Promise<import('../../usage/model.js').ToolUsage | null>} The usage, or null when neither the mod nor Claude Code's usage cache has anything.
   */
  async function readClaudeUsage({ configDirectory, usesConfigDirVariable = path.resolve(configDirectory) !== path.join(os.homedir(), '.claude'), folders, onCache }) {
    /** Every session, newest first, the mod's latest limits, and the signed-in account with its cached limits. */
    const [sessions, modLimits, account] = await Promise.all([
      readSessions(configDirectory),
      readLimits(configDirectory),
      readAccount(configDirectory, usesConfigDirVariable),
    ])

    onCache?.({ cachedAt: account.usage?.updatedAt ?? null, activeAt: lastActiveAt(sessions, modLimits), access: account.access })

    if (!sessions.length && !modLimits && !account.usage) return null

    /** The newest session in the workspace, its title, and the limits to show. */
    const session = sessions.find(candidate => isInWorkspace(candidate.cwd, folders)) ?? null
    const title = await readTitle(session?.transcriptPath ?? null)
    const picked = pickLimits(modLimits, account.usage)

    return {
      session: session && { title, cwd: session.cwd, context: session.context, activity: session.activity, updatedAt: session.updatedAt },
      ...picked,
      plan: account.plan,
      // Claude Code reports rate limits only on a subscription, so limits stand in when the account file doesn't say.
      access: account.access ?? (modLimits || account.usage ? 'subscription' : null),
    }
  }

  return readClaudeUsage
}

export { createClaudeReader, pruneClaudeSessions }
