/**
 * Claude Code usage fetches.
 * @file Schedule Claude's initial reset read and refresh its usage cache when due.
 */

/**
 * The shortest time between fetches, in milliseconds, whatever the setting asks for.
 * @type {number}
 */
const minimumIntervalMs = 5 * 60_000

/**
 * What the Claude reader saw of the usage cache and of Claude Code's use.
 * @typedef {object} CacheState
 * @property {Date | null} cachedAt - When Claude Code last fetched the usage, or null when it has no cache for this account.
 * @property {Date | null} activeAt - When a session or the mod's limits last changed, or null when nothing has.
 * @property {'subscription' | 'api' | null} access - Whether the account signs in with a subscription or an API key.
 */

/**
 * Turn the refresh setting, in minutes, into the time between fetches.
 * @param {number} minutes - The setting's value; 0 or less turns fetches off.
 * @returns {number} The time between fetches in milliseconds, or 0 when they're off.
 */
function fetchIntervalMs(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0
  return Math.max(minimumIntervalMs, minutes * 60_000)
}

/**
 * Whether the account needs its first reset read or has a stale usage cache and new activity.
 * @param {CacheState} state - What the reader saw.
 * @param {Date} now - The current time.
 * @param {number} intervalMs - The time between fetches.
 * @param {boolean} [needsInitialRead] - Whether a known subscription still needs its initial reset read.
 * @returns {boolean} True when a fetch is due.
 */
function isFetchDue({ cachedAt, activeAt, access }, now, intervalMs, needsInitialRead = false) {
  if (intervalMs <= 0 || access === 'api') return false
  if (needsInitialRead) return true
  if (!activeAt) return false
  if (!cachedAt) return true
  return activeAt > cachedAt && now.getTime() - cachedAt.getTime() >= intervalMs
}

/**
 * A fetcher of Claude Code's usage, which runs one fetch at a time.
 * @typedef {object} UsageFetcher
 * @property {(state: CacheState, now: Date, intervalMs: number, needsInitialRead?: boolean) => void} fetchIfDue - Starts a fetch when one is due and none ran within the interval.
 * @property {() => Promise<void>} fetchNow - Fetches now, whatever the waits, or joins the fetch already running; rejects when it fails.
 */

/**
 * Create a fetcher that runs Claude Code's usage fetch when it's due, or when asked, one at a time and at most once per interval when due.
 * @param {object} options - How to fetch, and what to tell.
 * @param {(how: { isManual: boolean }) => Promise<void>} options.fetch - Has Claude Code fetch the usage, told whether the user asked for it.
 * @param {() => void} options.onFetched - Called after a fetch succeeds, to redraw the items.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when a fetch starts or finishes.
 * @param {(message: string) => void} options.debug - Logs a new failure message once, at the debug level, since it can hold what Claude Code printed. The refresh loop logs the failure's reason code.
 * @param {() => Date} [options.now] - Gives the current time for a fetch the user asks for, which tests move.
 * @returns {UsageFetcher} The fetcher.
 */
function createUsageFetcher({ fetch, onFetched, onFetchingChange = () => {}, debug, now: currentTime = () => new Date() }) {
  /** The running fetch, when the last one started, and the last failure message. */
  let running = null
  let lastStartedAt = 0
  let lastError = null

  /**
   * Start a fetch, or join the one running, logging a new failure message once.
   * @param {Date} now - The current time.
   * @param {boolean} isManual - Whether the user asked for it.
   * @returns {Promise<void>} Resolves once the usage is fetched; rejects when the fetch fails.
   */
  function start(now, isManual) {
    if (running) return running

    lastStartedAt = now.getTime()

    running = fetch({ isManual })
      .then(() => {
        lastError = null
        onFetched()
      })
      .catch(error => {
        /** The failure's message. */
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastError) debug(`Couldn't have Claude Code fetch its usage: ${message}`)
        lastError = message
        throw error
      })
      .finally(() => {
        running = null
        onFetchingChange(false)
      })

    onFetchingChange(true)

    return running
  }

  return {
    /**
     * Start a fetch when one is due and none ran within the interval.
     * @param {CacheState} state - What the reader saw.
     * @param {Date} now - The current time.
     * @param {number} intervalMs - The time between fetches.
     * @param {boolean} [needsInitialRead] - Whether the account still needs its initial reset read.
     * @returns {void}
     */
    fetchIfDue: (state, now, intervalMs, needsInitialRead = false) => {
      if (running || now.getTime() - lastStartedAt < intervalMs || !isFetchDue(state, now, intervalMs, needsInitialRead)) return

      start(now, false).catch(() => {})
    },

    /**
     * Fetch now, whatever the waits, or join the fetch already running.
     * @returns {Promise<void>} Resolves once the usage is fetched; rejects when the fetch fails.
     */
    fetchNow: () => start(currentTime(), true),
  }
}

export { createUsageFetcher, fetchIntervalMs, isFetchDue, minimumIntervalMs }
