/**
 * Gemini usage lifecycle.
 * @file Keep Antigravity reads off the shared refresh loop and discard superseded results.
 */

import os from 'node:os'
import path from 'node:path'
import { fetchGeminiLimits } from '../providers/gemini/cli.js'
import { geminiUsage, selectSnapshotUsage, soleAccountPlan } from '../providers/gemini/index.js'
import { createSnapshotReader, snapshotFolder } from '../providers/gemini/snapshots.js'
import { refreshIntervalMs } from '../refresh.js'
import { createSourceTracker, readClock } from '../usage/sources.js'

/** How often a focused window can refresh the CLI account's quota. */
const quotaIntervalMs = 5 * 60_000

/**
 * How one read of the Gemini source ended, or null when it didn't run or its settings changed meanwhile.
 * @typedef {{ outcome: import('../usage/reasons.js').FetchOutcome, hasQuota: boolean } | null} GeminiRefresh
 */

/**
 * Manage one profile's quota command or local terminal readings.
 * @param {object} options - The host callbacks and sources.
 * @param {() => boolean} options.isFocused - Whether the window is focused.
 * @param {() => void} options.onChange - Redraw the items after a source changes.
 * @param {(fetching: boolean) => void} options.onFetchingChange - Update the hover spinner.
 * @param {typeof createSnapshotReader} [options.createReader] - Creates the reader of one folder's terminal snapshots, which keeps what it read between passes.
 * @param {typeof fetchGeminiLimits} [options.fetch] - Query the Antigravity CLI account.
 * @param {string} [options.planDirectory] - The status-line helper's default folder, read for the plan when the CLI supplies the quota.
 * @returns {object} The controller and its lifecycle operations.
 */
function createGeminiUsage({ isFocused, onChange, onFetchingChange, createReader = createSnapshotReader, fetch = fetchGeminiLimits, planDirectory = path.join(os.homedir(), snapshotFolder) }) {
  /** The current settings generation and its periodic refresh. */
  let profile = null
  let timer = null

  /** The quota command and the terminal feed's folder, as inputs with their last attempt, how long it took, success, reading, and failure. */
  const tracker = createSourceTracker(['cli', 'terminal'])

  /** The reader of the helper's default folder, created when the plan is first read. */
  let planReader = null

  /**
   * Read the plan the status-line helper last saw, since `agy usage` doesn't report one.
   * @returns {Promise<string | null>} The plan, or null without the helper or when its readings name more than one account.
   */
  async function readPlan() {
    try {
      planReader ??= createReader(planDirectory)
      return soleAccountPlan((await planReader.read(new Date())).readings)
    } catch {
      return null
    }
  }

  /**
   * Whether a settings generation has something to show: terminal snapshots, or a quota with a window.
   * @param {object} selected - The settings generation.
   * @returns {boolean} True when it has.
   */
  function hasQuota(selected) {
    return selected.directory ? selected.snapshots.length > 0 : Boolean(selected.quota?.limits?.fiveHour || selected.quota?.limits?.sevenDay)
  }

  /**
   * Read the active source once, sharing the work with overlapping callers. A quota command that
   * answers, or says the account is signed out, replaces the stored quota. One that fails keeps it,
   * with its original read time, marked as kept. A folder that can't be read keeps its last snapshots.
   * @param {object} selected - The settings generation being read.
   * @returns {Promise<GeminiRefresh>} How the read ended, and whether a quota is stored after it.
   */
  function refresh(selected) {
    if (selected.running) return selected.running

    selected.running = (async () => {
      /** When this attempt began, used separately from the successful reading time. */
      selected.attemptedAt = Date.now()

      /** The attempt's time, for the input it tries, and when it began on the read clock. */
      const attemptedAt = new Date(selected.attemptedAt)
      const startedAt = readClock()

      try {
        if (selected.directory) {
          /** The current observations written by interactive CLI sessions, and why one was skipped. */
          const { readings, reason } = await selected.reader.read(new Date())

          if (selected !== profile) return null

          selected.snapshots = readings
          selected.failure = reason
          tracker.record('terminal', attemptedAt, { reason, hasReading: readings.length > 0, durationMs: readClock() - startedAt })

          return { outcome: 'answered', hasQuota: hasQuota(selected) }
        }

        onFetchingChange(true)

        /** How the quota command ended with how long it took, and the plan from the helper's readings. */
        const [{ result, durationMs }, plan] = await Promise.all([
          fetch(selected.cli, selected.abort.signal).then(value => ({ result: value, durationMs: readClock() - startedAt })),
          readPlan(),
        ])

        if (selected !== profile) return null

        selected.plan = plan

        if (result.outcome === 'answered' || result.outcome === 'signedOut') {
          selected.quota = result.limits ? { limits: result.limits, limitsUpdatedAt: Date.now(), isKept: false } : null
          selected.failure = null
        } else {
          if (selected.quota) selected.quota = { ...selected.quota, isKept: true }

          selected.failure = result.reason ?? null
        }

        // An answer without Gemini's buckets is what an account without Gemini quota gets, so it gives no reading.
        tracker.record('cli', attemptedAt, { reason: result.outcome === 'failed' ? result.reason ?? 'unexpected' : null, hasReading: Boolean(result.limits?.fiveHour || result.limits?.sevenDay), durationMs })

        return { outcome: result.outcome, hasQuota: hasQuota(selected) }
      } catch (error) {
        if (selected !== profile) return null

        if (selected.quota) selected.quota = { ...selected.quota, isKept: true }

        selected.failure = error?.code === 'EACCES' || error?.code === 'EPERM' ? 'unreadable' : 'unexpected'
        tracker.record(selected.directory ? 'terminal' : 'cli', attemptedAt, { reason: selected.failure, durationMs: readClock() - startedAt })

        return { outcome: 'failed', hasQuota: hasQuota(selected) }
      } finally {
        selected.running = null

        if (selected === profile) {
          if (!selected.directory) onFetchingChange(false)

          onChange()
        }
      }
    })()

    return selected.running
  }

  /**
   * Refresh local snapshots, or refresh the CLI quota if the focused window is due for a fetch.
   * @returns {Promise<GeminiRefresh>} How the read ended, or null when none was due.
   */
  function refreshIfDue() {
    if (profile?.directory || (profile?.automatic && isFocused() && Date.now() - profile.attemptedAt >= quotaIntervalMs)) {
      return refresh(profile)
    }

    return Promise.resolve(null)
  }

  /**
   * Stop a previous configuration and begin observing the newly selected source.
   * @param {import('../settings.js').Settings | null} settings - Current settings, or null to stop.
   * @returns {void}
   */
  function configure(settings) {
    /** The selected source and whether it allows background quota queries. */
    const directory = settings?.geminiStatusLineDirectory ?? null
    const cli = directory ? null : settings?.geminiCliPath ?? null
    const automatic = settings?.geminiAutoFetch === true

    if (settings?.tools.gemini.enabled && profile?.directory === directory && profile.cli === cli && profile.automatic === automatic) return

    clearInterval(timer)
    profile?.abort.abort()
    profile = null
    if (!settings?.tools.gemini.enabled) return

    onFetchingChange(false)

    profile = { directory, cli, automatic, abort: new AbortController(), reader: directory ? createReader(directory) : null, running: null, attemptedAt: 0, snapshots: [], quota: null, plan: null, failure: null }
    timer = setInterval(() => void refreshIfDue(), refreshIntervalMs)
    timer.unref()
    void refreshIfDue()
  }

  /**
   * Re-read local observations when the general refresh command runs.
   * @returns {Promise<GeminiRefresh>} How the read ended, or null without the status-line source.
   */
  function reread() {
    return profile?.directory ? refresh(profile) : Promise.resolve(null)
  }

  /**
   * Fetch the CLI account's quota on demand.
   * @returns {Promise<GeminiRefresh>} How the quota command ended, and whether a quota shows after it, or null when it didn't run or its settings changed meanwhile.
   */
  function fetchNow() {
    return profile && !profile.directory ? refresh(profile) : Promise.resolve(null)
  }

  /**
   * Read the currently selected source without waiting for disk or Antigravity.
   * @param {import('../settings.js').Settings} settings - The settings used by this draw.
   * @param {readonly string[]} folders - Current workspace paths.
   * @param {Date} now - The time used by the view.
   * @returns {import('../usage/model.js').ToolUsage | null} The available Gemini readings.
   */
  function latest(settings, folders, now) {
    if (!profile || profile.directory !== settings.geminiStatusLineDirectory) return null
    if (profile.directory) return selectSnapshotUsage(profile.snapshots, folders, now)
    return profile.cli === settings.geminiCliPath && profile.quota ? geminiUsage({ ...profile.quota, plan: profile.plan, source: 'cli' }, now) : null
  }

  /**
   * List what the active source last tried: the terminal feed's folder, as `terminal`, while
   * `statumo.gemini.statusLineDirectory` is set, and otherwise `agy usage`, as `cli`, switched off
   * while `statumo.gemini.autoFetch` is.
   * @param {import('../settings.js').Settings} settings - The current settings.
   * @returns {import('../usage/sources.js').SourceState[]} The active input's state.
   */
  function sources(settings) {
    /** The active input's name. */
    const id = settings.geminiStatusLineDirectory ? 'terminal' : 'cli'

    return tracker.list().filter(state => state.id === id).map(state => (id === 'cli' ? { ...state, isOff: !settings.geminiAutoFetch } : state))
  }

  /** Cancel the current source and release its timer. */
  function dispose() {
    configure(null)
  }

  return { configure, dispose, fetchNow, latest, reread, refreshIfDue, sources }
}

export { createGeminiUsage }
