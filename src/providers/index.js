/**
 * Tool list.
 * @file Name the tools Statumo shows, their status bar places, and how each reads its usage.
 */

import { createClaudeReader } from './claude/index.js'
import { createCodexReader } from './codex/index.js'
import { claudeIconIds, codexIconIds, geminiIconIds } from '../view/rings.js'

/**
 * One tool's status bar item.
 * @typedef {object} Tool
 * @property {'claude' | 'codex' | 'gemini'} id - The tool's settings key.
 * @property {string} label - The tool's short name, which starts its status bar item when it has no logo.
 * @property {import('../view/item-view.js').ToolIcons} [icons] - The tool's status bar logo.
 * @property {boolean} [collapseOnLimit] - Whether a full limit blocks use of the tool's models.
 * @property {string} name - The tool's full name.
 * @property {number} priority - The tool's status bar priority; higher sits further left.
 * @property {(settings: import('../settings.js').Settings, folders: ReadonlyArray<string>, now: Date, options?: { full?: boolean }) => Promise<import('../usage/model.js').ToolUsage | null>} read - Reads the tool's usage; `full` asks for every file to be checked, not only the ones likely to have changed.
 */

/**
 * The status bar priority Statumo's items sit at, just left of Copilot's 100.1 and the editor status items.
 *
 * Each tool sits a tiny step above this, off the round numbers other items use, with the tools a
 * step apart, so no other item's priority falls between them and they stay side by side.
 * @type {number}
 */
const basePriority = 101

/**
 * The gap between neighboring tools' priorities.
 * @type {number}
 */
const priorityStep = 0.00001

/**
 * Create the tools Statumo shows, left to right, each with its own reader and caches.
 * @param {object} [options] - Where outside readings come from.
 * @param {(home: string) => Promise<import('./codex/live.js').LiveStatus | null>} [options.getCodexLive] - Gives the Codex app server's latest status.
 * @param {(home: string, threadId: string, now: Date) => import('./codex/waiting.js').WaitingReading | null} [options.getCodexWaiting] - Gives the wrapper's latest matching thread status.
 * @param {(state: import('./claude/usage-fetch.js').CacheState, settings: import('../settings.js').Settings, now: Date, accountUuid: string | null) => (import('./claude/resets.js').ClaudeResets | null)} [options.readClaudeResets] - Reads the account's reset summary and can trigger a refresh.
 * @param {(settings: import('../settings.js').Settings, folders: ReadonlyArray<string>, now: Date) => import('../usage/model.js').ToolUsage | null} [options.readGeminiUsage] - Reads the last Gemini observation.
 * @returns {Tool[]} The tools.
 */
function createTools({ getCodexLive = async () => null, getCodexWaiting = () => null, readClaudeResets = () => null, readGeminiUsage = () => null } = {}) {
  /** The Claude Code and Codex readers. */
  const readClaudeUsage = createClaudeReader()
  const readCodexUsage = createCodexReader()

  return [
    {
      id: 'claude',
      label: 'Claude',
      name: 'Claude Code',
      icons: claudeIconIds,
      priority: basePriority + 2 * priorityStep,

      /**
       * Read Claude Code's usage.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @param {Date} now - The current time.
       * @returns {Promise<import('../usage/model.js').ToolUsage | null>} The usage.
       */
      read: (settings, folders, now) => readClaudeUsage({
        ...settings.claudeProfile,
        folders,

        /**
         * Read the latest reset summary for this account and profile.
         * @param {import('./claude/usage-fetch.js').CacheState} state - What the reader saw.
         * @param {string | null} accountUuid - The signed-in account's identifier.
         * @returns {import('./claude/resets.js').ClaudeResets | null} The reset summary, when reported.
         */
        readResets: (state, accountUuid) => readClaudeResets(state, settings, now, accountUuid),
      }),
    },
    {
      id: 'codex',
      label: 'Codex',
      name: 'Codex',
      icons: codexIconIds,
      priority: basePriority + priorityStep,

      /**
       * Read Codex's usage.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @param {Date} now - The current time.
       * @param {object} [options] - How thoroughly to read.
       * @param {boolean} [options.full] - Whether to stat every recent log.
       * @returns {Promise<import('../usage/model.js').ToolUsage | null>} The usage.
       */
      read: async (settings, folders, now, { full = false } = {}) => readCodexUsage({ homeDirectory: settings.codexDirectory, folders, now, live: await getCodexLive(settings.codexDirectory), getWaiting: getCodexWaiting, full }),
    },
    {
      id: 'gemini',
      label: 'Gemini',
      name: 'Gemini',
      icons: geminiIconIds,
      priority: basePriority,
      collapseOnLimit: false,

      /**
       * Read Gemini's latest local observations.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folder paths.
       * @param {Date} now - The current time.
       * @returns {Promise<import('../usage/model.js').ToolUsage | null>} The usage.
       */
      read: async (settings, folders, now) => readGeminiUsage(settings, folders, now),
    },
  ]
}

export { createTools }
