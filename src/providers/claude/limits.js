/**
 * Claude Code limits file.
 * @file Read the account's latest rate limits from the `statumo/limits.json` file the Usage mod writes.
 */

import path from 'node:path'
import { createCachedJson } from '../../files/cached-json.js'
import { dateOrNull, emptyLimits, hasLimits, keepLimit, makeLimit } from '../../usage/model.js'
import { modFileFormats } from './sessions.js'

/**
 * Which window each rate-limit kind Claude reports fills; other kinds, such as a gateway's `spend_limit`, are ignored.
 * @type {Record<string, 'fiveHour' | 'sevenDay'>}
 */
const windowKeys = { five_hour: 'fiveHour', seven_day: 'sevenDay' }

/**
 * The account's latest limits, dated by when the mod wrote them.
 * @typedef {object} ClaudeLimits
 * @property {import('../../usage/model.js').Limits} limits - The 5-hour and 7-day windows.
 * @property {Date} updatedAt - When the limits were read.
 */

/**
 * Turn the limits file's JSON into the 5-hour and 7-day windows, or reject it when it has no list of
 * limits, or when an entry of a kind Statumo knows has no `percentUsed`, which says the file's shape
 * changed. A list of kinds Statumo doesn't know is an empty reading, as a gateway account writes.
 * @param {any} data - The parsed JSON.
 * @returns {import('../../usage/model.js').Limits | undefined} The windows, or undefined.
 */
function toLimits(data) {
  if (!Array.isArray(data?.rateLimits)) return undefined

  /** The windows found so far. */
  const limits = emptyLimits()

  for (const limit of data.rateLimits) {
    /** The window this kind fills. */
    const key = typeof limit?.kind === 'string' && Object.hasOwn(windowKeys, limit.kind) ? windowKeys[limit.kind] : null
    if (!key) continue
    if (!Object.hasOwn(limit, 'percentUsed')) return undefined
    limits[key] ??= makeLimit(limit.percentUsed, dateOrNull(limit.resetsAt))
  }

  return limits
}

/**
 * Create a reader of the limits file, reusing the last reading while the file is unchanged, and
 * keeping it, marked as kept, while the file can't be read or has a shape or format Statumo can't read.
 * @param {import('../../files/formats.js').FileFormats} [formats] - The formats it reads.
 * @param {object} [options] - Where a slow parse is logged.
 * @param {{ info: (message: string) => void }} [options.log] - Logs the first parse of the limits file that holds up other extensions.
 * @returns {((configDirectory: string) => Promise<ClaudeLimits | null>) & { reason: () => import('../../usage/reasons.js').ReasonCode | null }} Reads the limits for a Claude config folder, and gives why its last read failed.
 */
function createLimitsReader(formats = modFileFormats, { log } = {}) {
  /** The limits file's reader, and the file last read. */
  const reader = createCachedJson(toLimits, formats, { name: 'the Usage mod’s limits file', log })
  let lastPath = null

  /**
   * Read the account's latest 5-hour and 7-day limits.
   * @param {string} configDirectory - The Claude config folder.
   * @returns {Promise<ClaudeLimits | null>} The limits, or null when the file is missing or holds neither window.
   */
  async function readLimits(configDirectory) {
    lastPath = path.join(configDirectory, 'statumo', 'limits.json')
    reader.retain([lastPath])

    /** The file's reading. */
    const reading = await reader.read(lastPath)

    if (!reading || !hasLimits(reading.value)) return null

    /** When the limits were read, and whether they're the last good ones, kept after the file failed. */
    const updatedAt = new Date(reading.mtimeMs)
    const isKept = Boolean(reader.reason(lastPath))

    return {
      limits: isKept ? { ...reading.value, fiveHour: keepLimit(reading.value.fiveHour, updatedAt), sevenDay: keepLimit(reading.value.sevenDay, updatedAt) } : reading.value,
      updatedAt,
    }
  }

  /**
   * Give why the last read of the limits file failed.
   * @returns {import('../../usage/reasons.js').ReasonCode | null} `unreadable`, `invalidResponse`, `newerFormat`, `olderFormat`, or null.
   */
  const reason = () => (lastPath ? reader.reason(lastPath) : null)
  return Object.assign(readLimits, { reason })
}

export { createLimitsReader }
