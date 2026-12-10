/**
 * Value formatting.
 * @file Format token counts, spans of time, reset times, and reading ages for the status bar and tooltip.
 */

/**
 * Formats an older reading's date, such as `Nov 27`.
 * @type {Intl.DateTimeFormat}
 */
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/**
 * Formats a date in another year, such as `Mar 17, 2030`.
 * @type {Intl.DateTimeFormat}
 */
const shortDateWithYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/**
 * Stands in for a value that hasn't been reported.
 * @type {string}
 */
const dash = '—'

/**
 * Format a token count with `k` for thousands and `m` for millions.
 * @param {number | null} tokens - The token count.
 * @returns {string} The formatted count, such as `48.3k`.
 */
function formatTokens(tokens) {
  if (tokens === null) return dash

  /** The count in thousands, to one decimal. */
  const thousands = Math.round(tokens / 100) / 10
  if (thousands < 1000) return `${thousands}k`
  return `${Math.round(tokens / 100_000) / 10}m`
}

/**
 * Format a span of whole minutes in days, hours, and minutes, leaving out units that are zero.
 * @param {number} minutes - The span in minutes.
 * @returns {string} The span, such as `5h 22m` or `1d 3m`, or `<1m` when under a minute.
 */
function formatDuration(minutes) {
  /** Each unit's amount, leaving out units that are zero. */
  const parts = [
    [Math.floor(minutes / 1440), 'd'],
    [Math.floor((minutes % 1440) / 60), 'h'],
    [minutes % 60, 'm'],
  ].filter(([amount]) => amount > 0)
  return parts.length ? parts.map(([amount, unit]) => `${amount}${unit}`).join(' ') : '<1m'
}

/**
 * Format a time of day on a 12-hour clock, such as `9:00 AM`, or a 24-hour clock, such as `09:00`.
 * @param {Date} date - The time.
 * @param {'12h' | '24h'} timeFormat - Which clock to use.
 * @returns {string} The time of day.
 */
function formatClock(date, timeFormat) {
  /** The hour on a 24-hour clock, and the minutes, padded to two digits. */
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  if (timeFormat === '24h') return `${String(hours).padStart(2, '0')}:${minutes}`
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`
}

/**
 * Name a date's day relative to now, as `yesterday`, `today`, `tomorrow`, or a short date such as `Nov 27`.
 * @param {Date} date - The date to name.
 * @param {Date} now - The current time.
 * @param {object} [options] - How to name it.
 * @param {boolean} [options.showYear] - Whether to add the year to a short date in a year other than now's, as for an expiry that can be years away, such as `Mar 17, 2030`.
 * @returns {string} The day's name.
 */
function formatDay(date, now, { showYear = false } = {}) {
  /** Local midnight at the start of yesterday, today, and tomorrow. */
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

  /** Local midnight at the start of the date's day. */
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  if (day === today.getTime()) return 'today'
  if (day === tomorrow.getTime()) return 'tomorrow'
  if (day === yesterday.getTime()) return 'yesterday'
  return (showYear && date.getFullYear() !== now.getFullYear() ? shortDateWithYear : shortDate).format(date)
}

/**
 * Format when a window resets.
 * @param {Date} date - The reset time.
 * @param {Date} now - The current time.
 * @param {object} [options] - How to format it.
 * @param {'12h' | '24h'} [options.timeFormat] - Which clock to show the time on.
 * @param {boolean} [options.showDay] - Whether to name the reset's day before its time.
 * @param {boolean} [options.showYear] - Whether to add the year to a day in a year other than now's.
 * @returns {string} The reset, such as `today at 2:30 PM`, `Nov 27 at 09:00`, `Mar 17, 2030 at 5:46 PM` with the year, or `at 2:30 PM` without the day.
 */
function formatReset(date, now, { timeFormat = '12h', showDay = true, showYear = false } = {}) {
  return `${showDay ? `${formatDay(date, now, { showYear })} ` : ''}at ${formatClock(date, timeFormat)}`
}

/**
 * Format the countdown to an upcoming reset in weeks, days, hours, and minutes.
 * All countdowns change at the same clock-minute boundary. The final partial minute shows `1m`.
 * @param {Date} date - The upcoming reset time.
 * @param {Date} now - The current time.
 * @returns {string} The countdown, such as `1w 2h 5m`.
 */
function formatResetCountdown(date, now) {
  /** Minutes between the two clock times, and their whole weeks and remaining minutes. */
  const minutes = Math.max(1, Math.floor(date.getTime() / 60_000) - Math.floor(now.getTime() / 60_000))
  const weeks = Math.floor(minutes / 10_080)
  const remainder = minutes % 10_080

  return [weeks && `${weeks}w`, remainder && formatDuration(remainder)].filter(Boolean).join(' ')
}

/**
 * Format a reset for the status bar: time alone today, otherwise a short date and time.
 * @param {Date} date - The reset time.
 * @param {Date} now - The current time.
 * @param {'12h' | '24h'} [timeFormat] - Which clock to use.
 * @returns {string} The reset label, such as `8:10 AM` or `Dec 1, 08:10`.
 */
function formatCompactReset(date, now, timeFormat = '12h') {
  /** The reset's time of day. */
  const time = formatClock(date, timeFormat)

  return formatDay(date, now) === 'today' ? time : `${shortDate.format(date)}, ${time}`
}

/**
 * Format how long ago something happened.
 * @param {Date} date - When it happened.
 * @param {Date} now - The current time.
 * @returns {string} The age, such as `2m ago`, `1d 3h ago`, or `Just now`.
 */
function formatAge(date, now) {
  /** Whole minutes since then, rounded down. */
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000))
  return minutes ? `${formatDuration(minutes)} ago` : 'Just now'
}

export { formatAge, formatClock, formatCompactReset, formatDay, formatReset, formatResetCountdown, formatTokens }
