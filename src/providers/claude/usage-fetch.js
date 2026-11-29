/**
 * Claude Code usage fetches.
 * @file Decide when to have Claude Code fetch the account's usage again, so its usage cache, the only source of the Fable limit, stays current.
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
 * Whether the usage cache is old enough, and Claude Code was used since it was fetched, to fetch it again.
 * @param {CacheState} state - What the reader saw.
 * @param {Date} now - The current time.
 * @param {number} intervalMs - The time between fetches.
 * @returns {boolean} True when a fetch is due.
 */
function isFetchDue({ cachedAt, activeAt, access }, now, intervalMs) {
  if (intervalMs <= 0 || access === 'api' || !activeAt) return false
  if (!cachedAt) return true
  return activeAt > cachedAt && now.getTime() - cachedAt.getTime() >= intervalMs
}

/**
 * Create a fetcher that runs Claude Code's usage fetch when it's due, one at a time and at most once per interval.
 * @param {object} options - How to fetch, and what to tell.
 * @param {() => Promise<void>} options.fetch - Has Claude Code fetch the usage.
 * @param {() => void} options.onFetched - Called after a fetch succeeds, to redraw the items.
 * @param {(message: string) => void} options.warn - Logs a new failure message once.
 * @returns {(state: CacheState, now: Date, intervalMs: number) => void} Starts a fetch when one is due.
 */
function createUsageFetcher({ fetch, onFetched, warn }) {
  /** Whether a fetch is running, when the last one started, and the last failure message. */
  let isFetching = false
  let lastStartedAt = 0
  let lastError = null

  /**
   * Start a fetch when one is due and none ran within the interval.
   * @param {CacheState} state - What the reader saw.
   * @param {Date} now - The current time.
   * @param {number} intervalMs - The time between fetches.
   * @returns {void}
   */
  function fetchIfDue(state, now, intervalMs) {
    if (isFetching || now.getTime() - lastStartedAt < intervalMs || !isFetchDue(state, now, intervalMs)) return

    isFetching = true
    lastStartedAt = now.getTime()

    fetch()
      .then(() => {
        lastError = null
        onFetched()
      })
      .catch(error => {
        /** The failure's message. */
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastError) warn(`Couldn't have Claude Code fetch its usage: ${message}`)
        lastError = message
      })
      .finally(() => {
        isFetching = false
      })
  }

  return fetchIfDue
}

export { createUsageFetcher, fetchIntervalMs, isFetchDue }
