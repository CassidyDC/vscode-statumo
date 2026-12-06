/**
 * Journal entries.
 * @file Format journal entries, and build and check the day files that hold them.
 */

import { modelName, providerNames } from './text.js'

/**
 * A journal entry line, capturing its time.
 * @type {RegExp}
 */
const entryPattern = /^- \[\*\*(\d\d:\d\d:\d\d)\*\*\] \S/

/**
 * A day file's name, capturing its date.
 * @type {RegExp}
 */
const dayFilePattern = /^(\d{4}-\d{2}-\d{2})\.md$/

/**
 * What a journal entry records.
 * @typedef {object} Entry
 * @property {string} text - The task or prompt text.
 * @property {string} [answer] - The short answer, for a prompt with no commit.
 * @property {string} [provider] - The provider that handled it.
 * @property {string} [model] - The model's ID or display name.
 */

/**
 * Describe a moment as the journal writes it.
 * @param {Date} date - The moment.
 * @param {string} [timeZone] - The IANA time zone, or the local one when omitted.
 * @returns {{ day: string, heading: string, time: string }} The day as `YYYY-MM-DD`, the day's heading, and the time as `HH:MM:SS`.
 */
function dayParts(date, timeZone) {
  /** The day as a file names it. */
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)

  /** The day as a heading names it. */
  const heading = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }).format(date)

  /** The time on a 24-hour clock. */
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date)

  return { day, heading, time }
}

/**
 * The heading of a day file.
 * @param {string} day - The day as `YYYY-MM-DD`.
 * @returns {string} The heading, such as "Sunday, Dec 6, 2026".
 */
function dayHeading(day) {
  return dayParts(new Date(`${day}T12:00:00Z`), 'UTC').heading
}

/**
 * Format one journal entry.
 * @param {Entry} entry - What to record.
 * @param {string} time - The time as `HH:MM:SS`.
 * @returns {string} The entry line.
 */
function formatEntry({ text, answer, provider, model }, time) {
  /** Who handled it: the provider and the model, as far as they're known. */
  const handler = [providerNames[provider], modelName(model)].filter(Boolean).join(' ')

  return `- [**${time}**] ${text}${answer ? ` — ${answer}` : ''}${handler ? ` (${handler})` : ''}`
}

/**
 * Build a day file from what it holds and the entries to add.
 *
 * Entries are listed newest first, new ones leading among equal times. Duplicate lines are dropped,
 * and lines that aren't entries are kept below them.
 * @param {string | undefined} existing - The file's content, or undefined when it doesn't exist.
 * @param {string} heading - The day's heading.
 * @param {string[]} [added] - The entry lines to add.
 * @returns {string} The file's new content.
 */
function mergeJournal(existing, heading, added = []) {
  /** Every distinct line that carries content, new ones first. */
  const lines = [...new Set([...added, ...(existing ?? '').split(/\r?\n/).filter(line => line.trim() !== '' && !line.startsWith('# '))])]

  /** The entries, newest first, and the other lines. */
  const entries = lines.filter(line => entryPattern.test(line)).sort((a, b) => b.match(entryPattern)[1].localeCompare(a.match(entryPattern)[1]))
  const others = lines.filter(line => !entryPattern.test(line))

  return [`# ${heading}`, '', ...entries, ...(others.length ? ['', ...others] : []), ''].join('\n')
}

/**
 * Check a day file.
 * @param {string} name - The file's name.
 * @param {string} content - The file's content.
 * @returns {string[]} What's wrong with it, or an empty list.
 */
function checkJournal(name, content) {
  /** The day the file is named for. */
  const day = name.match(dayFilePattern)?.[1]

  if (!day) return [`${name} isn't named for a day, as in 2026-12-06.md.`]

  /** The lines that carry content, apart from the heading. */
  const lines = content.split(/\r?\n/).slice(1).filter(line => line.trim() !== '')

  if (lines.some(line => !entryPattern.test(line))) return [`${name} has a line that isn't a journal entry.`]
  if (content !== mergeJournal(content, dayHeading(day))) return [`${name} has the wrong heading or is out of order.`]

  return []
}

export { checkJournal, dayFilePattern, dayHeading, dayParts, formatEntry, mergeJournal }
