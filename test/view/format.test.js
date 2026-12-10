/**
 * Value formatting tests.
 * @file Check how token counts are shortened and reset times are written on each clock.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatClock, formatDay, formatReset, formatResetCountdown, formatTokens } from '../../src/view/format.js'

test('formats token counts in thousands and millions', () => {
  assert.equal(formatTokens(48_300), '48.3k')
  assert.equal(formatTokens(1_000_000), '1m')
  assert.equal(formatTokens(null), '—')
})

test('writes times of day on a 12-hour or 24-hour clock', () => {
  assert.equal(formatClock(new Date(2026, 10, 22, 0, 5), '12h'), '12:05 AM')
  assert.equal(formatClock(new Date(2026, 10, 22, 9, 0), '12h'), '9:00 AM')
  assert.equal(formatClock(new Date(2026, 10, 22, 12, 0), '12h'), '12:00 PM')
  assert.equal(formatClock(new Date(2026, 10, 22, 14, 30), '12h'), '2:30 PM')
  assert.equal(formatClock(new Date(2026, 10, 22, 0, 5), '24h'), '00:05')
  assert.equal(formatClock(new Date(2026, 10, 22, 9, 0), '24h'), '09:00')
  assert.equal(formatClock(new Date(2026, 10, 22, 14, 30), '24h'), '14:30')
})

test('formats the reset time for either clock and can omit its day', () => {
  /** A fixed current time, and a reset four and a half hours later. */
  const now = new Date(2026, 10, 22, 10, 0)
  const resetsAt = new Date(2026, 10, 22, 14, 30)

  assert.equal(formatReset(resetsAt, now), 'today at 2:30 PM')
  assert.equal(formatReset(resetsAt, now, { timeFormat: '24h' }), 'today at 14:30')
  assert.equal(formatReset(resetsAt, now, { showDay: false }), 'at 2:30 PM')
})

test('names the year of a reset in another year only when asked to', () => {
  /** A fixed current time, an expiry years away, one later this year, and one early next year. */
  const now = new Date(2026, 11, 11, 10, 0)
  const yearsAway = new Date(2030, 2, 17, 17, 46)
  const thisYear = new Date(2026, 11, 20, 17, 46)
  const nextYear = new Date(2027, 0, 2, 9, 0)

  assert.equal(formatReset(yearsAway, now, { showYear: true }), 'Mar 17, 2030 at 5:46 PM')
  assert.equal(formatReset(nextYear, now, { showYear: true, timeFormat: '24h' }), 'Jan 2, 2027 at 09:00')
  assert.equal(formatReset(thisYear, now, { showYear: true }), 'Dec 20 at 5:46 PM')
  assert.equal(formatReset(yearsAway, now), 'Mar 17 at 5:46 PM')
  assert.equal(formatDay(yearsAway, now, { showYear: true }), 'Mar 17, 2030')
  assert.equal(formatDay(new Date(2026, 11, 12, 9, 0), now, { showYear: true }), 'tomorrow')
})

test('formats countdowns in nonzero weeks, days, hours, and minutes', () => {
  /** A common start and reset times with and without zero-valued units. */
  const now = new Date(2026, 10, 22, 10, 0)

  assert.equal(formatResetCountdown(new Date(2026, 11, 7, 12, 5), now), '2w 1d 2h 5m')
  assert.equal(formatResetCountdown(new Date(2026, 10, 29, 10, 0), now), '1w')
  assert.equal(formatResetCountdown(new Date(2026, 10, 23, 10, 5), now), '1d 5m')
})

test('changes countdowns on clock-minute boundaries and shows at least a minute until reset', () => {
  /** Two reset times with different seconds. */
  const first = new Date(2026, 10, 22, 10, 5, 5)
  const second = new Date(2026, 10, 22, 10, 6, 35)

  assert.equal(formatResetCountdown(first, new Date(2026, 10, 22, 10, 0, 1)), '5m')
  assert.equal(formatResetCountdown(second, new Date(2026, 10, 22, 10, 0, 1)), '6m')
  assert.equal(formatResetCountdown(first, new Date(2026, 10, 22, 10, 0, 59)), '5m')
  assert.equal(formatResetCountdown(second, new Date(2026, 10, 22, 10, 0, 59)), '6m')
  assert.equal(formatResetCountdown(first, new Date(2026, 10, 22, 10, 1)), '4m')
  assert.equal(formatResetCountdown(second, new Date(2026, 10, 22, 10, 1)), '5m')
  assert.equal(formatResetCountdown(first, new Date(2026, 10, 22, 10, 5, 4)), '1m')
})

test('names the reset day today or tomorrow, and dates any later day', () => {
  /** A fixed late-evening current time. */
  const now = new Date(2026, 10, 22, 23, 30)

  assert.equal(formatReset(new Date(2026, 10, 22, 23, 45), now), 'today at 11:45 PM')
  assert.equal(formatReset(new Date(2026, 10, 23, 0, 15), now), 'tomorrow at 12:15 AM')
  assert.equal(formatReset(new Date(2026, 10, 23, 23, 59), now), 'tomorrow at 11:59 PM')
  assert.equal(formatReset(new Date(2026, 10, 24, 0, 0), now), 'Nov 24 at 12:00 AM')
  assert.equal(formatReset(new Date(2026, 11, 1, 9, 0), new Date(2026, 10, 30, 9, 0)), 'tomorrow at 9:00 AM')
})
