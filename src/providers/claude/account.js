/**
 * Claude Code account.
 * @file Read the signed-in account's plan, whether it signs in with a subscription or an API key, and Claude Code's cached rate-limit usage from Claude Code's global config file.
 */

import os from 'node:os'
import path from 'node:path'
import { createCachedJson } from '../../files/cached-json.js'
import { dateOrNull, keepLimit, makeLimit } from '../../usage/model.js'
import { recordShape } from '../../usage/reasons.js'

/**
 * The rate limits Claude Code cached the last time it fetched the account's usage.
 * @typedef {object} CachedUsage
 * @property {import('../../usage/model.js').Limits} limits - The 5-hour, 7-day, and 7-day Fable windows.
 * @property {Date} updatedAt - When Claude Code fetched them.
 */

/**
 * What Claude Code's global config file says of the signed-in account.
 * @typedef {object} ClaudeAccount
 * @property {string | null} accountUuid - The signed-in account's identifier.
 * @property {string | null} plan - The account's plan, such as `Max 5x` or `Ultra`.
 * @property {'subscription' | 'api' | null} access - Whether the account signs in with a subscription or an API key.
 * @property {CachedUsage | null} usage - The account's cached rate limits, or null when there are none for this account.
 */

/**
 * The config file's account reading, and whether its usage cache had a shape Statumo can't read.
 * @typedef {ClaudeAccount & { isUsageChanged: boolean }} AccountReading
 */

/**
 * The account reading when the config file is missing or records no account.
 * @type {AccountReading}
 */
const noAccount = Object.freeze({ accountUuid: null, plan: null, access: null, usage: null, isUsageChanged: false })

/**
 * The fields of the usage cache's `utilization` that Statumo reads.
 * @type {readonly string[]}
 */
const utilizationKeys = Object.freeze(['five_hour', 'seven_day', 'limits'])

/**
 * Find Claude Code's global config file, which records the signed-in account.
 *
 * Claude Code keeps it inside the config folder when `CLAUDE_CONFIG_DIR` names the folder, even
 * when it names `~/.claude`, and in the home folder otherwise.
 * @param {string} configDirectory - The Claude config folder.
 * @param {boolean} usesConfigDirVariable - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`.
 * @returns {string} The config file's path.
 */
function globalConfigPath(configDirectory, usesConfigDirVariable) {
  return path.join(usesConfigDirVariable ? configDirectory : os.homedir(), '.claude.json')
}

/**
 * Name the account's plan from the config file's account fields, such as `Max 5x`
 * for the `claude_max` organization type with a `default_claude_max_5x` rate-limit tier,
 * or `Ultra` for the 20x tier that Claude renamed.
 * @param {any} account - The config file's `oauthAccount` value.
 * @returns {string | null} The plan's name, or null when the account has none.
 */
function formatClaudePlan(account) {
  /** The account's organization type. */
  const type = account?.organizationType

  if (typeof type !== 'string' || !type.trim()) return null

  /** The type's words, capitalized. */
  const name = type
    .replace(/^claude_/, '')
    .split('_')
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

  /** The rate-limit tier, and the multiplier at its end. */
  const tier = typeof account.organizationRateLimitTier === 'string' ? account.organizationRateLimitTier : ''
  const multiplier = /_(\d+x)$/.exec(tier)?.[1]

  // Claude renamed Max 20x to Ultra, though the account still reports the Max type and 20x tier.
  if (name === 'Max' && multiplier === '20x') return 'Ultra'

  return multiplier ? `${name} ${multiplier}` : name
}

/**
 * Tell from the config file whether the account signs in with a subscription or an API key:
 * a subscription billing type, such as `stripe_subscription`, or else a saved API key.
 * An `ANTHROPIC_API_KEY` in Claude Code's own environment takes precedence over both, and Statumo can't see it.
 * @param {any} data - The config file's parsed JSON.
 * @returns {'subscription' | 'api' | null} How the account signs in, or null when the file doesn't say.
 */
function readClaudeAccess(data) {
  /** The account's billing type. */
  const billing = data?.oauthAccount?.billingType
  if (typeof billing === 'string' && billing.includes('subscription')) return 'subscription'
  if (typeof data?.primaryApiKey === 'string' && data.primaryApiKey) return 'api'
  return null
}

/**
 * Read one window from the usage cache's per-window fields, such as `five_hour`, or else
 * from its list of limits, whose entries name the window in `kind`.
 * @param {any} utilization - The usage cache's `utilization` value.
 * @param {string | null} field - The window's field, such as `five_hour`, or null when it has none.
 * @param {(entry: any) => boolean} matches - Picks the window's entry in the list of limits.
 * @returns {import('../../usage/model.js').LimitReading | null} The window's reading, or null.
 */
function readCachedWindow(utilization, field, matches) {
  /** The window's own field. */
  const window = field ? utilization?.[field] : null

  /** The window's reading from its own field. */
  const fromField = makeLimit(window?.utilization, dateOrNull(window?.resets_at))

  if (fromField || !Array.isArray(utilization?.limits)) return fromField

  /** The window's entry in the list of limits. */
  const entry = utilization.limits.find(candidate => candidate && typeof candidate === 'object' && matches(candidate))
  return entry ? makeLimit(entry.percent, dateOrNull(entry.resets_at)) : null
}

/**
 * Whether a usage list entry is the weekly limit scoped to the Fable model.
 * @param {any} entry - The entry.
 * @returns {boolean} True for the weekly Fable limit.
 */
function isFableWeekly(entry) {
  /** The model the limit is scoped to. */
  const model = entry.scope?.model?.display_name
  return entry.kind === 'weekly_scoped' && typeof model === 'string' && model.trim().toLowerCase() === 'fable'
}

/**
 * Whether a dated usage cache's `utilization` has a shape Statumo can't read: an object with none of
 * `five_hour`, `seven_day`, and `limits`, or a window that's an object without `utilization`.
 * @param {unknown} utilization - The usage cache's `utilization` value.
 * @returns {boolean} True when the shape changed.
 */
function isUtilizationChanged(utilization) {
  /** Whether the record is empty, holds a known key, or changed shape. */
  const shape = recordShape(utilization, utilizationKeys)

  if (shape !== 'known') return shape === 'changed'

  return ['five_hour', 'seven_day'].some(field => {
    /** The window. */
    const window = utilization[field]
    return window !== null && typeof window === 'object' && !Object.hasOwn(window, 'utilization')
  })
}

/**
 * Read the rate limits Claude Code cached from the account's usage, which it refreshes whenever it fetches
 * usage. A cache of a different account than the signed-in one is ignored.
 * @param {any} data - The config file's parsed JSON.
 * @returns {{ usage: CachedUsage | null, isChanged: boolean }} The cached limits, or null when there are none for this account, and whether the cache's shape changed.
 */
function readCachedUsage(data) {
  /** The usage cache, the account it belongs to, and when Claude Code fetched it. */
  const cache = data?.cachedUsageUtilization
  const owner = cache?.accountUuid
  const updatedAt = dateOrNull(cache?.fetchedAtMs)

  if (!updatedAt || (typeof owner === 'string' && owner !== data?.oauthAccount?.accountUuid)) return { usage: null, isChanged: false }

  /** The cache's readings. */
  const utilization = cache.utilization

  if (isUtilizationChanged(utilization)) return { usage: null, isChanged: true }

  /** The cached windows. */
  const limits = {
    fiveHour: readCachedWindow(utilization, 'five_hour', entry => entry.kind === 'session'),
    sevenDay: readCachedWindow(utilization, 'seven_day', entry => entry.kind === 'weekly_all'),
    sevenDayFable: readCachedWindow(utilization, null, isFableWeekly),
  }

  if (!limits.fiveHour && !limits.sevenDay && !limits.sevenDayFable) return { usage: null, isChanged: false }

  // A plan without a 5-hour limit, such as Ultra, reports the window as null beside a weekly reading.
  // An idle 5-hour window on a plan that has one still reports its usage, with no reset time.
  if (!limits.fiveHour && limits.sevenDay && utilization?.five_hour === null) limits.noFiveHour = true

  return { usage: { limits, updatedAt }, isChanged: false }
}

/**
 * Turn the config file's JSON into the account reading.
 * @param {any} data - The config file's parsed JSON.
 * @returns {AccountReading} The account's plan, access, and cached rate limits, and whether the cache's shape changed.
 */
function toAccount(data) {
  /** The signed-in account details, and its usage cache. */
  const account = data?.oauthAccount
  const { usage, isChanged } = readCachedUsage(data)

  return { accountUuid: typeof account?.accountUuid === 'string' ? account.accountUuid : null, plan: formatClaudePlan(account), access: readClaudeAccess(data), usage, isUsageChanged: isChanged }
}

/**
 * Mark a usage cache's limits as kept, with the time Claude Code fetched them.
 * @param {CachedUsage | null} usage - The usage cache.
 * @returns {CachedUsage | null} The kept usage cache.
 */
function keepUsage(usage) {
  if (!usage) return null

  /** The limits, each marked as kept. */
  const limits = { ...usage.limits }

  for (const key of ['fiveHour', 'sevenDay', 'sevenDayFable']) limits[key] = keepLimit(usage.limits[key], usage.updatedAt)

  return { ...usage, limits }
}

/**
 * Why the account reader's inputs failed in its last read.
 * @typedef {object} AccountFailures
 * @property {import('../../usage/reasons.js').ReasonCode | null} account - The config file as a whole: `unreadable`, `invalidResponse`, or null.
 * @property {import('../../usage/reasons.js').ReasonCode | null} usageCache - The usage cache in it: `invalidResponse` when its shape changed, or null.
 */

/**
 * Create a reader of the signed-in account, reusing the last reading while the config file is unchanged.
 *
 * A config file that can't be read keeps its last reading. A usage cache whose shape changed keeps
 * the last cache reading for the same account, while the file's other fields are read fresh, so the
 * account, plan, and access stay current.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of the config file that holds up other extensions.
 * @returns {((configDirectory: string, usesConfigDirVariable: boolean) => Promise<ClaudeAccount>) & { reasons: () => AccountFailures, hasFile: () => boolean }} Reads the account for a Claude config folder, gives why its last read failed, and whether the config file was there.
 */
function createAccountReader({ log } = {}) {
  /** The config file's reader, the file last read, and why its last read failed. */
  const reader = createCachedJson(toAccount, undefined, { name: 'Claude Code’s .claude.json', log })
  let lastPath = null
  let lastReasons = { account: null, usageCache: null }

  /** Whether the last read found the config file, or kept a reading of it. */
  let lastHasFile = false

  /**
   * The last usage cache read in a shape Statumo can read, and the account it belongs to.
   * @type {{ accountUuid: string | null, usage: CachedUsage | null } | null}
   */
  let lastCache = null

  /**
   * Read the signed-in account's plan, how it signs in, and its cached rate limits.
   * @param {string} configDirectory - The Claude config folder.
   * @param {boolean} usesConfigDirVariable - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`.
   * @returns {Promise<ClaudeAccount>} The account's plan, access, and cached rate limits, each null when it isn't recorded.
   */
  async function readAccount(configDirectory, usesConfigDirVariable) {
    /** The config file. */
    const filePath = globalConfigPath(configDirectory, usesConfigDirVariable)

    if (filePath !== lastPath) lastCache = null

    lastPath = filePath
    reader.retain([filePath])

    /** The file's reading, and why its read failed. */
    const reading = await reader.read(filePath)
    const fileReason = reader.reason(filePath)

    lastHasFile = Boolean(reading)

    /** The account reading, without whether its cache changed shape. */
    const { isUsageChanged, ...account } = reading?.value ?? noAccount

    lastReasons = { account: fileReason, usageCache: isUsageChanged ? 'invalidResponse' : null }

    if (isUsageChanged) return { ...account, usage: lastCache?.accountUuid === account.accountUuid ? keepUsage(lastCache.usage) : null }

    // A cache read fresh replaces the last one, and a missing file clears it.
    if (!reading) lastCache = null
    else if (!fileReason) lastCache = { accountUuid: account.accountUuid, usage: account.usage }

    return fileReason && reading ? { ...account, usage: keepUsage(account.usage) } : account
  }

  /**
   * Give why the last read of the config file failed.
   * @returns {AccountFailures} The reason for the file and for its usage cache.
   */
  const reasons = () => ({ ...lastReasons })

  /**
   * Give whether the last read found the config file. Claude Code writes it on its first run, and
   * removes only the account from it at a sign-out.
   * @returns {boolean} True when the file was there.
   */
  const hasFile = () => lastHasFile
  return Object.assign(readAccount, { reasons, hasFile })
}

export { createAccountReader, globalConfigPath }
