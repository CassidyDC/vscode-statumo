/**
 * Usage mod plan.
 * @file Read what Claude Code lists about the Usage mod and its marketplace, decide whether the marketplace should point at this Statumo's copy of the mod and whether the installed mod should update, and decide when the check runs.
 */

import path from 'node:path'
import { recordShape } from '../usage/reasons.js'

/**
 * The name of the marketplace the Usage mod's folder serves as.
 * @type {string}
 */
const marketplaceName = 'statumo'

/**
 * The Usage mod's id in Claude Code: the plugin's name, then the marketplace's.
 * @type {string}
 */
const modId = `usage@${marketplaceName}`

/**
 * The name of the folder in Statumo that holds the Usage mod.
 * @type {string}
 */
const modFolderName = 'claude-mod'

/**
 * A folder a VS Code build installs Statumo in: `jacobcassidy.statumo-` and the version, with or
 * without a platform suffix.
 * @type {RegExp}
 */
const statumoFolderPattern = /^jacobcassidy\.statumo-(\d+\.\d+\.\d+)(?:-[a-z0-9-]+)?$/i

/**
 * A day, in milliseconds: how long the check waits after the last one.
 * @type {number}
 */
const dayMs = 86_400_000

/**
 * How long a saved check start keeps other checks from running, in milliseconds: twice the check's
 * deadline, since a window closed during a check can't clear its start.
 * @type {number}
 */
const startExpiryMs = 600_000

/**
 * The keys of a `claude plugin list` entry that Statumo reads.
 * @type {readonly string[]}
 */
const pluginKeys = Object.freeze(['version', 'folderVersion', 'scope', 'errorDetails'])

/**
 * The keys of a `claude plugin marketplace list` entry that Statumo reads.
 * @type {readonly string[]}
 */
const marketplaceKeys = Object.freeze(['path', 'source', 'installLocation'])

/**
 * The Usage mod as Claude Code lists it.
 * @typedef {object} InstalledMod
 * @property {string} version - The installed version.
 * @property {string | null} folderVersion - The version in the folder Claude Code runs it from, or null when Claude Code doesn't report it.
 * @property {string} scope - Where it's installed, such as `user`.
 * @property {boolean} loadFailed - Whether the `statumo` marketplace failed to load, so no copy of the mod runs.
 * @property {string[]} otherErrors - The types of any other errors Claude Code reports for the mod.
 * @property {string[]} errors - The text of every error Claude Code reports for the mod, for the log only.
 */

/**
 * A list that Statumo could or couldn't read.
 * @template T
 * @typedef {{ value: T } | { reason: 'invalidResponse' }} ListReading
 */

/**
 * Compare two dotted version numbers, such as `0.3.0`, part by part, ignoring anything after a hyphen.
 * @param {string} left - One version.
 * @param {string} right - The other version.
 * @returns {number} Below 0 when the left is older, above 0 when it's newer, or 0 when they match.
 */
function compareVersions(left, right) {
  /**
   * Split a version into its numeric parts.
   * @param {string} version - The version.
   * @returns {number[]} The parts, with any that aren't numbers as 0.
   */
  const parts = version => version.split('-')[0].split('.').map(part => Number.parseInt(part, 10) || 0)

  /** Each version's parts. */
  const [a, b] = [parts(left), parts(right)]

  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    /** How the two parts at this position compare. */
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference) return difference
  }

  return 0
}

/**
 * Whether a value is a plain object, as each entry of Claude Code's lists is.
 * @param {unknown} value - The value.
 * @returns {boolean} True for an object that isn't a list.
 */
function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Read text that Claude Code gives, or null when it gives none.
 * @param {unknown} value - The value.
 * @returns {string | null} The text, or null.
 */
function textOrNull(value) {
  return typeof value === 'string' && value ? value : null
}

/**
 * Read the Usage mod from the plugins `claude plugin list --json` printed. JSON that isn't a list, a
 * list none of whose entries has an `id`, or a mod entry that holds none of the keys Statumo reads has
 * changed shape, so it counts as `invalidResponse` rather than as a mod that isn't installed.
 * @param {unknown} plugins - The parsed list.
 * @returns {ListReading<InstalledMod | null>} The installed mod, or null when it isn't installed, or why the list couldn't be read.
 */
function readPluginList(plugins) {
  if (!Array.isArray(plugins)) return { reason: 'invalidResponse' }

  /** The entries that are objects. */
  const entries = plugins.filter(isRecord)

  if (plugins.length && !entries.some(entry => typeof entry.id === 'string')) return { reason: 'invalidResponse' }

  /** The mod's entry. */
  const entry = entries.find(plugin => plugin.id === modId)

  if (!entry) return { value: null }

  if (recordShape(entry, pluginKeys) !== 'known') return { reason: 'invalidResponse' }

  /** The structured errors. */
  const details = Array.isArray(entry.errorDetails) ? entry.errorDetails.filter(isRecord) : []

  /**
   * Whether an error says the `statumo` marketplace failed to load.
   * @param {Record<string, unknown>} detail - The error.
   * @returns {boolean} True for a load failure of the `statumo` marketplace.
   */
  const isLoadFailure = detail => detail.type === 'marketplace-load-failed' && detail.marketplace === marketplaceName

  return {
    value: {
      version: textOrNull(entry.version) ?? '0',
      folderVersion: textOrNull(entry.folderVersion),
      scope: textOrNull(entry.scope) ?? 'user',
      loadFailed: details.some(isLoadFailure),
      otherErrors: details.filter(detail => !isLoadFailure(detail)).map(detail => textOrNull(detail.type) ?? 'unknown'),
      errors: Array.isArray(entry.errors) ? entry.errors.filter(error => typeof error === 'string') : [],
    },
  }
}

/**
 * Read the folder the `statumo` marketplace reads from in what `claude plugin marketplace list --json`
 * printed. JSON that isn't a list, a list none of whose entries has a `name`, or a `statumo` entry
 * that holds none of the keys Statumo reads counts as `invalidResponse`.
 * @param {unknown} marketplaces - The parsed list.
 * @returns {ListReading<string | null>} The marketplace's folder, or null when it isn't added or isn't a folder, or why the list couldn't be read.
 */
function readMarketplaceList(marketplaces) {
  if (!Array.isArray(marketplaces)) return { reason: 'invalidResponse' }

  /** The entries that are objects. */
  const entries = marketplaces.filter(isRecord)

  if (marketplaces.length && !entries.some(entry => typeof entry.name === 'string')) return { reason: 'invalidResponse' }

  /** The marketplace's entry. */
  const entry = entries.find(marketplace => marketplace.name === marketplaceName)

  if (!entry) return { value: null }
  if (recordShape(entry, marketplaceKeys) !== 'known') return { reason: 'invalidResponse' }
  return { value: textOrNull(entry.path) }
}

/**
 * Read whether the `statumo` marketplace is added, whatever its source, from what
 * `claude plugin marketplace list --json` printed, with the shape checks of `readMarketplaceList`.
 * @param {unknown} marketplaces - The parsed list.
 * @returns {ListReading<boolean>} Whether it's added, or why the list couldn't be read.
 */
function readMarketplaceAdded(marketplaces) {
  /** The marketplace's folder, read with the same checks. */
  const reading = readMarketplaceList(marketplaces)

  if ('reason' in reading) return reading
  return { value: Array.isArray(marketplaces) && marketplaces.some(entry => isRecord(entry) && entry.name === marketplaceName) }
}

/**
 * Read the version in the name of a folder a VS Code build installs Statumo in.
 * @param {string} folder - The folder, such as `~/.vscode/extensions/jacobcassidy.statumo-0.2.0`.
 * @returns {string | null} The version, or null when the folder isn't named like one.
 */
function statumoFolderVersion(folder) {
  return statumoFolderPattern.exec(path.basename(folder))?.[1] ?? null
}

/**
 * Whether two paths name the same folder.
 * @param {string | null | undefined} left - One path.
 * @param {string | null | undefined} right - The other path.
 * @returns {boolean} True when both are given and resolve alike.
 */
function isSameFolder(left, right) {
  return Boolean(left && right) && path.resolve(left) === path.resolve(right)
}

/**
 * Where a folder of the mod sits, as seen from this Statumo:
 * - `own`: this Statumo's own copy;
 * - `sibling`: this VS Code build's other version, beside this Statumo's folder in its extensions folder;
 * - `otherBuild`: the copy in another VS Code build's Statumo folder, wherever it sits;
 * - `outside`: any other folder, such as a repository an Extension Development Host pointed it at.
 * @param {string} modFolder - The folder of the mod.
 * @param {string} statumoFolder - This Statumo's folder.
 * @returns {'own' | 'sibling' | 'otherBuild' | 'outside'} Where it sits.
 */
function placeModFolder(modFolder, statumoFolder) {
  if (isSameFolder(modFolder, path.join(statumoFolder, modFolderName))) return 'own'

  /** The Statumo folder that would hold the mod's folder. */
  const holder = path.dirname(path.resolve(modFolder))

  if (path.basename(path.resolve(modFolder)) !== modFolderName || !statumoFolderVersion(holder)) return 'outside'
  return isSameFolder(path.dirname(holder), path.dirname(path.resolve(statumoFolder))) ? 'sibling' : 'otherBuild'
}

/**
 * Why the marketplace should point at this Statumo's copy of the mod:
 * - `loadFailed`: Claude Code reports the marketplace failed to load;
 * - `gone`: it isn't added, or the folder it names is gone;
 * - `sibling`: it names this build's other version, at the first check after Statumo's folder changed;
 * - `outside`: it names a folder outside any VS Code build's Statumo;
 * - `older`: it runs an older mod than this Statumo's;
 * - `requested`: the person chose this Statumo's mod over the newer one Claude Code runs.
 * @typedef {'loadFailed' | 'gone' | 'sibling' | 'outside' | 'older' | 'requested'} RepointReason
 */

/**
 * What the check does to an installed mod.
 * @typedef {object} Repair
 * @property {RepointReason | null} repoint - Why the marketplace should point at this Statumo's copy, or null to leave it.
 * @property {boolean} update - Whether to run `claude plugin update` afterward, so the installed version matches the folder's.
 */

/**
 * Decide how to repair an installed mod: point the marketplace at this Statumo's copy when the folder
 * it names doesn't load, is gone, is this build's other version just after an update, sits outside
 * any VS Code build, or holds an older mod; leave another build's folder alone when it holds the same
 * mod or a newer one; and update the installed version to match the folder Claude Code runs from.
 * When Claude Code doesn't report the folder's version, it compares the installed version, and
 * updates after every repoint. The install command can ask for this Statumo's copy over a newer
 * one, which the check never does by itself.
 * @param {object} options - What the check found.
 * @param {InstalledMod} options.installed - The installed mod.
 * @param {string | null} options.marketplaceFolder - The folder the marketplace names, or null when it isn't added.
 * @param {boolean} options.folderExists - Whether that folder exists.
 * @param {string} options.statumoFolder - This Statumo's folder.
 * @param {string} options.bundledVersion - The version of this Statumo's copy of the mod.
 * @param {boolean} options.folderChanged - Whether Statumo's folder changed since the last finished check.
 * @param {boolean} [options.useBundled] - Whether the person chose this Statumo's copy, so the marketplace points at it whatever it names.
 * @returns {Repair} What to do.
 */
function planRepair({ installed, marketplaceFolder, folderExists, statumoFolder, bundledVersion, folderChanged, useBundled = false }) {
  /** The version Claude Code runs. */
  const running = installed.folderVersion ?? installed.version

  /** Why the marketplace should point at this Statumo's copy, if it should. */
  let repoint = null

  if (installed.loadFailed) repoint = 'loadFailed'
  else if (!marketplaceFolder || !folderExists) repoint = 'gone'
  else {
    /** Where the folder sits. */
    const place = placeModFolder(marketplaceFolder, statumoFolder)

    if (place === 'outside') repoint = 'outside'
    else if (place === 'sibling' && folderChanged) repoint = 'sibling'
    else if (compareVersions(running, bundledVersion) < 0) repoint = 'older'
    else if (useBundled && !isSameFolder(marketplaceFolder, path.join(statumoFolder, modFolderName))) repoint = 'requested'
  }

  if (installed.folderVersion === null) return { repoint, update: repoint !== null }

  return { repoint, update: installed.version !== (repoint ? bundledVersion : installed.folderVersion) }
}

/**
 * Whether Claude Code runs a newer mod than this Statumo's, from a folder that loads, as after going
 * back to an earlier Statumo, or while another VS Code build runs a newer one.
 * @param {object} options - What the check found.
 * @param {InstalledMod} options.installed - The installed mod.
 * @param {boolean} options.folderExists - Whether the folder the marketplace names exists.
 * @param {string} options.bundledVersion - The version of this Statumo's copy of the mod.
 * @returns {boolean} True when the mod Claude Code runs is newer.
 */
function isRunningNewer({ installed, folderExists, bundledVersion }) {
  return folderExists && !installed.loadFailed && compareVersions(installed.folderVersion ?? installed.version, bundledVersion) > 0
}

/**
 * Whether an installed mod runs the version its folder holds, and loads: the installed version
 * matches the folder's, or, when Claude Code doesn't report the folder's, the version expected.
 * @param {InstalledMod} installed - The installed mod.
 * @param {string} expectedVersion - The version expected when the folder's isn't reported.
 * @returns {boolean} True when it's current.
 */
function isModCurrent(installed, expectedVersion) {
  return !installed.loadFailed && installed.version === (installed.folderVersion ?? expectedVersion)
}

/**
 * The oldest Claude Code that runs the Usage mod. Earlier versions load it but give it no
 * `$.session.info()`, so it can't find where to write and reports nothing.
 * @type {string}
 */
const minimumClaudeVersion = '2.1.326'

/**
 * The newest Claude Code the Usage mod was checked with. The mod swallows every error, so a newer
 * Claude Code that changes what it hands the mod leaves cached limits and no context, and nothing
 * fails; the diagnostics report shows the installed version beside this one. Update it in the commit
 * that checks a newer version.
 * @type {string}
 */
const newestCheckedClaudeVersion = '2.1.333'

/**
 * Whether a Claude Code version is too old to run the Usage mod. A version that couldn't be read
 * isn't held against the install.
 * @param {string | null} version - The Claude Code version, such as `2.1.336`.
 * @returns {boolean} True when the version is known and older than the minimum.
 */
function isClaudeTooOld(version) {
  return version !== null && compareVersions(version, minimumClaudeVersion) < 0
}

/**
 * Whether the Claude Code version Statumo found explains a Usage mod that reports nothing: it's older
 * than the mod's minimum, which loads the mod but gives it nothing to report, and the mod hasn't
 * written a file since the version was read. A mod that has written since is working, whatever the
 * version says.
 * @param {{ version: string, readAt: Date } | null} found - The version Statumo found, and when it read it.
 * @param {Date | null} modWrittenAt - When the mod last wrote a file Statumo read.
 * @returns {boolean} True when the mod's inputs count as `unsupportedVersion`.
 */
function isModUnsupported(found, modWrittenAt) {
  return Boolean(found) && isClaudeTooOld(found.version) && !(modWrittenAt && modWrittenAt > found.readAt)
}

/**
 * What the last check that finished found, saved when it finished.
 * @typedef {object} FinishedCheck
 * @property {string} statumoFolder - Statumo's own folder then.
 * @property {string | null} marketplaceFolder - The folder the marketplace named after the repair, or null when it wasn't added.
 * @property {boolean} marketplaceFolderExisted - Whether that folder existed then.
 * @property {boolean} installed - Whether the mod was installed.
 * @property {boolean} loadError - Whether the list taken after the repair still reported a load error.
 * @property {number} at - When it finished, in milliseconds since the epoch.
 */

/**
 * A check that ended without finishing.
 * @typedef {object} CheckAttempt
 * @property {string} statumoFolder - Statumo's own folder then.
 * @property {import('../usage/reasons.js').ReasonCode} reason - Why it didn't finish.
 * @property {number} at - When it ended, in milliseconds since the epoch.
 */

/**
 * Decide whether the mod check runs now. A check another window started in the last 10 minutes, or
 * an unfinished one from the last day with Statumo's folder unchanged, holds off every trigger. A
 * marketplace folder that existed at the last finished check and is gone now runs it at once. Focus
 * runs it for nothing else. At a start, it runs after Statumo's folder changed since the last finished
 * check, and otherwise once a day, which after **Don't Ask Again** holds only for a mod left installed
 * with its folder gone, or one left installed before a check that didn't finish.
 * @param {object} options - What's saved and what changed.
 * @param {'start' | 'focus'} options.trigger - What asks for the check: a start, which includes turning the Claude item on, or a window gaining focus.
 * @param {FinishedCheck | null} options.finished - The last check that finished.
 * @param {CheckAttempt | null} options.attempt - The last check that didn't finish.
 * @param {number | null} options.startedAt - When a check last started without ending.
 * @param {boolean} options.dontAsk - Whether the user chose **Don't Ask Again**.
 * @param {string} options.statumoFolder - Statumo's own folder.
 * @param {boolean} options.folderGone - Whether the folder the last finished check saved existed then and is gone now.
 * @param {number} options.now - The current time, in milliseconds since the epoch.
 * @returns {boolean} True when the check runs.
 */
function isCheckDue({ trigger, finished, attempt, startedAt, dontAsk, statumoFolder, folderGone, now }) {
  if (startedAt !== null && now - startedAt >= 0 && now - startedAt < startExpiryMs) return false

  /** The last check that didn't finish, when it came after the last one that did. */
  const pending = attempt && (!finished || attempt.at > finished.at) ? attempt : null

  if (pending && isSameFolder(pending.statumoFolder, statumoFolder) && now - pending.at < dayMs) return false
  if (folderGone) return true
  if (trigger === 'focus') return false
  if (!finished || !isSameFolder(finished.statumoFolder, statumoFolder)) return true
  if (now - Math.max(finished.at, pending?.at ?? 0) < dayMs) return false
  return !dontAsk || (finished.installed && (!finished.marketplaceFolderExisted || pending !== null))
}

/**
 * Whether this window runs an older Statumo than the last finished check, whose folder still exists,
 * so it hasn't reloaded since an update and runs no check.
 * @param {string} statumoFolder - This window's Statumo folder.
 * @param {string} savedFolder - The Statumo folder of the last finished check.
 * @param {boolean} savedFolderExists - Whether that folder still exists.
 * @returns {boolean} True when this window is behind.
 */
function isWindowBehind(statumoFolder, savedFolder, savedFolderExists) {
  /** Each folder's version. */
  const [own, saved] = [statumoFolderVersion(statumoFolder), statumoFolderVersion(savedFolder)]

  return savedFolderExists && own !== null && saved !== null && compareVersions(own, saved) < 0
}

export { compareVersions, dayMs, isCheckDue, isClaudeTooOld, isModCurrent, isModUnsupported, isRunningNewer, isSameFolder, isWindowBehind, marketplaceName, minimumClaudeVersion, modFolderName, modId, newestCheckedClaudeVersion, placeModFolder, planRepair, readMarketplaceAdded, readMarketplaceList, readPluginList, startExpiryMs, statumoFolderVersion }
