/**
 * Tool list.
 * @file Name the tools Statumo shows and how each reads its usage.
 */

import { isModUnsupported } from '../mod/plan.js'
import { globalConfigPath } from './claude/account.js'
import { createClaudeReader, modInputs } from './claude/index.js'
import { createCodexAccount } from './codex/account.js'
import { createCodexReader } from './codex/index.js'
import { currentResets } from './codex/live.js'
import { statusExpiryMs } from './codex/waiting-files.js'
import { claudeIconIds, codexIconIds, geminiIconIds } from '../view/rings.js'

/**
 * One tool's status bar item.
 * @typedef {object} Tool
 * @property {'claude' | 'codex' | 'gemini'} id - The tool's settings key.
 * @property {string} label - The tool's short name for the status bar item.
 * @property {import('../view/item-view.js').ToolIcons} [icons] - The tool's status bar logo.
 * @property {boolean} [collapseOnLimit] - Whether a full limit blocks use of the tool's models.
 * @property {string} name - The tool's full name.
 * @property {(settings: import('../settings.js').Settings, folders: ReadonlyArray<string>, now: Date, options?: { full?: boolean }) => Promise<import('../usage/model.js').ToolUsage | null>} read - Reads the tool's usage; `full` asks for every file to be checked, not only the ones likely to have changed.
 * @property {(settings: import('../settings.js').Settings, folders: ReadonlyArray<string>) => string} scope - Names what the tool's read depends on, so usage kept after a failed read is redrawn only while it's unchanged.
 * @property {(usage: import('../usage/model.js').ToolUsage, now: Date) => import('../usage/model.js').ToolUsage} [age] - Applies to kept usage the expiry rules the tool's read applies, which the view can't apply by itself.
 * @property {(settings: import('../settings.js').Settings) => import('../usage/sources.js').SourceState[]} [sources] - Lists what the tool last tried with each input it reads: its last attempt, success, reading, and failure, and whether a setting switched it off.
 */

/**
 * Drop a Codex session's live status from the wrapper once it's too old to count, along with
 * `isActivityLive`, and put back the activity the session's log shows. The reader drops such a status
 * when it reads, so kept usage needs the same rule, or a kept session marked live would never go idle.
 * Usage resets that have expired, or were read more than 7 days ago, are dropped the same way.
 * @param {import('../usage/model.js').ToolUsage} usage - The kept usage.
 * @param {Date} now - The current time.
 * @returns {import('../usage/model.js').ToolUsage} The usage without a live status that's too old.
 */
function ageCodexUsage(usage, now) {
  /** The usage with the resets that still show. */
  const current = usage.resets && 'credits' in usage.resets ? { ...usage, resets: currentResets(usage.resets, usage.resets.readAt, now) } : usage

  /** The session, and when the wrapper last confirmed its status. */
  const session = current.session
  const statusAt = session?.isActivityLive ? session.statuses?.[0]?.statusAt : null

  if (!statusAt || now.getTime() - statusAt.getTime() <= statusExpiryMs) return current

  /** The session with the log's activity in place of the wrapper's. */
  const aged = { ...session, activity: session.rolloutActivity ?? null }

  delete aged.isActivityLive
  delete aged.rolloutActivity
  delete aged.statuses
  return { ...current, session: aged }
}

/**
 * Create the tools Statumo shows, each with its own reader and caches.
 * @param {object} [options] - Where outside readings come from.
 * @param {(home: string) => Promise<import('./codex/live.js').LiveStatus | null>} [options.getCodexLive] - Gives the Codex app server's latest status.
 * @param {(home: string, threadId: string, now: Date) => import('./codex/waiting.js').WaitingReading | null} [options.getCodexWaiting] - Gives the wrapper's latest matching thread status.
 * @param {(state: import('./claude/usage-fetch.js').CacheState, settings: import('../settings.js').Settings, now: Date, accountUuid: string | null) => (import('./claude/resets.js').ClaudeResets | null)} [options.readClaudeResets] - Reads the account's reset summary and can trigger a refresh.
 * @param {(owner: { accountUuid: string | null, configFile: string }, now: Date) => (import('./claude/resets.js').ClaudeResets | null)} [options.summarizeClaudeResets] - Works out the reset summary from the grants last read for an account and config file, without starting a fetch.
 * @param {(settings: import('../settings.js').Settings, folders: ReadonlyArray<string>, now: Date) => import('../usage/model.js').ToolUsage | null} [options.readGeminiUsage] - Reads the last Gemini observation.
 * @param {ReturnType<typeof createCodexAccount>} [options.codexAccount] - The Codex account tracker, which the live status shares.
 * @param {Partial<Record<'claude' | 'codex' | 'gemini', (settings: import('../settings.js').Settings) => import('../usage/sources.js').SourceState[]>>} [options.controllerSources] - Lists what each tool's controllers last tried, such as a fetch or the app server, beside the inputs its reader reads.
 * @param {(settings: import('../settings.js').Settings) => (import('../host/claude-version.js').SavedClaudeVersion | null)} [options.savedClaudeVersion] - Gives the Claude Code version Statumo last found for the selected config folder, and when it read it.
 * @param {import('./claude/sign-in.js').SignInStore} [options.claudeSignInStore] - Where the Claude Code account last seen, and when it last changed, are kept for each machine and config folder, by default in memory.
 * @param {{ info: (message: string) => void, warn?: (message: string) => void, debug?: (message: string) => void }} [options.log] - Logs the first parse of each Claude Code file kind that holds up other extensions, and a Claude sign-in that couldn't be saved.
 * @returns {Tool[]} The tools.
 */
function createTools({ getCodexLive = async () => null, getCodexWaiting = () => null, readClaudeResets = () => null, summarizeClaudeResets = () => null, readGeminiUsage = () => null, codexAccount = createCodexAccount(), controllerSources = {}, savedClaudeVersion = () => null, claudeSignInStore, log } = {}) {
  /** The Claude Code and Codex readers. */
  const readClaudeUsage = createClaudeReader({ log, signInStore: claudeSignInStore })
  const readCodexUsage = createCodexReader({ account: codexAccount })

  return [
    {
      id: 'claude',
      label: 'Claude',
      name: 'Claude Code',
      icons: claudeIconIds,

      /**
       * Read Claude Code's usage.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @param {Date} now - The current time.
       * @returns {Promise<import('../usage/model.js').ToolUsage | null>} The usage, with the account and config file its resets belong to.
       */
      read: async (settings, folders, now) => {
        /** The account the reader found. */
        let accountUuid = null

        /** The usage. */
        const usage = await readClaudeUsage({
          ...settings.claudeProfile,
          folders,
          now,

          /**
           * Read the latest reset summary for this account and profile.
           * @param {import('./claude/usage-fetch.js').CacheState} state - What the reader saw.
           * @param {string | null} account - The signed-in account's identifier.
           * @returns {import('./claude/resets.js').ClaudeResets | null} The reset summary, when reported.
           */
          readResets: (state, account) => {
            accountUuid = account
            return readClaudeResets(state, settings, now, account)
          },
        })

        /** The config file that identifies the profile. */
        const configFile = globalConfigPath(settings.claudeProfile.configDirectory, settings.claudeProfile.usesConfigDirVariable)
        return usage && { ...usage, resetsOwner: { accountUuid, configFile } }
      },

      /**
       * Name the workspace folders and the Claude profile.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @returns {string} The scope key.
       */
      scope: (settings, folders) => JSON.stringify([folders, settings.claudeProfile.configDirectory, settings.claudeProfile.usesConfigDirVariable]),

      /**
       * Work out the reset summary again from the kept grants, so a grant that expired leaves the
       * count and the next expiry, without starting a fetch.
       * @param {import('../usage/model.js').ToolUsage} usage - The kept usage.
       * @param {Date} now - The current time.
       * @returns {import('../usage/model.js').ToolUsage} The usage with its current reset summary.
       */
      age: (usage, now) => {
        return usage.resetsOwner ? { ...usage, resets: summarizeClaudeResets(usage.resetsOwner, now) } : usage
      },

      /**
       * List the reader's inputs, then the fetches'. While the Claude Code that Statumo found is older
       * than the Usage mod needs, and the mod hasn't written a file since, the mod's inputs carry
       * `unsupportedVersion` with that version, since such a version loads the mod but gives it
       * nothing to report.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @returns {import('../usage/sources.js').SourceState[]} Each input's state.
       */
      sources: settings => {
        /** The Claude Code version Statumo found, and whether it explains a mod that reports nothing. */
        const found = savedClaudeVersion(settings)
        const isUnsupported = isModUnsupported(found, readClaudeUsage.modWrittenAt())

        /** The reader's inputs, with the mod's marked when the version explains them. */
        const inputs = readClaudeUsage.sources().map(state => (isUnsupported && modInputs.includes(state.id) ? { ...state, reason: 'unsupportedVersion', version: found.version } : state))

        return [...inputs, ...(controllerSources.claude?.(settings) ?? [])]
      },
    },
    {
      id: 'codex',
      label: 'Codex',
      name: 'Codex',
      icons: codexIconIds,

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

      /**
       * Name the workspace folders and the Codex home.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @returns {string} The scope key.
       */
      scope: (settings, folders) => JSON.stringify([folders, settings.codexDirectory]),
      age: ageCodexUsage,

      /**
       * List the reader's inputs, then the app server's and the wrapper's.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @returns {import('../usage/sources.js').SourceState[]} Each input's state.
       */
      sources: settings => [...readCodexUsage.sources(), ...(controllerSources.codex?.(settings) ?? [])],
    },
    {
      id: 'gemini',
      label: 'Gemini',
      name: 'Gemini',
      icons: geminiIconIds,
      collapseOnLimit: false,

      /**
       * Read Gemini's latest local observations.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folder paths.
       * @param {Date} now - The current time.
       * @returns {Promise<import('../usage/model.js').ToolUsage | null>} The usage.
       */
      read: async (settings, folders, now) => readGeminiUsage(settings, folders, now),

      /**
       * Name the workspace folders, the terminal feed's folder, and the Antigravity CLI's path.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @param {readonly string[]} folders - The workspace folders' paths.
       * @returns {string} The scope key.
       */
      scope: (settings, folders) => JSON.stringify([folders, settings.geminiStatusLineDirectory, settings.geminiCliPath]),

      /**
       * List the active source: `agy usage`, or the terminal feed's folder.
       * @param {import('../settings.js').Settings} settings - The current settings.
       * @returns {import('../usage/sources.js').SourceState[]} The source's state.
       */
      sources: settings => controllerSources.gemini?.(settings) ?? [],
    },
  ]
}

export { createTools }
