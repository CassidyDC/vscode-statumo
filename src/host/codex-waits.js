/**
 * Codex app server waits.
 * @file Keep how long the Codex app server's automatic reads wait after failures, in a file of its own for each machine and Codex home beside the shared Codex status, so every window waits.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { writeJsonAtomically } from '../files/files.js'
import { judgeFormat } from '../files/formats.js'
import { machineKey } from './machine.js'

/**
 * The formats of the Codex wait file, by the rule in `formats.js`. The file was added with format 1.
 * It lives apart from the shared Codex status, which older windows rewrite whole.
 * @type {Readonly<import('../files/formats.js').FileFormats>}
 */
const codexWaitFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

/**
 * A wait file as read: its format, and the wait it holds when this build reads it.
 * @typedef {object} LoadedWait
 * @property {'none' | 'current' | import('../files/formats.js').FormatJudgment} format - `none` when there's no file, or how its format compares.
 * @property {import('../usage/backoff.js').Backoff | null} backoff - The wait, or null.
 */

/**
 * Open the Codex wait files in Statumo's global storage folder, one for each machine and Codex home.
 * @param {string} directory - Statumo's global storage folder, where the shared Codex status lives.
 * @param {string} machineId - The machine's ID, which keys each file with its Codex home.
 * @param {import('../files/formats.js').FileFormats} [formats] - The formats it reads and writes.
 * @returns {import('../providers/codex/live.js').LiveWaits} Reads and saves each home's wait.
 */
function createCodexWaits(directory, machineId, formats = codexWaitFormats) {
  /**
   * Find the file for a Codex home.
   * @param {string} home - The Codex home folder.
   * @returns {string} The file's path.
   */
  const file = home => path.join(directory, `codex-waits-${machineKey(machineId, home)}.json`)

  /**
   * Read a home's file. A file that isn't JSON, or holds a wait in a shape this build doesn't know,
   * holds no wait.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<LoadedWait>} The file's format and wait.
   * @throws {Error} When the file is there but can't be read.
   */
  async function load(home) {
    /** The file's text. */
    let text

    try {
      text = await fs.readFile(file(home), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { format: 'none', backoff: null }
      throw error
    }

    /** The parsed file, or null when it isn't JSON. */
    let data = null

    try {
      data = JSON.parse(text)
    } catch {
      // Caught mid-write or damaged; the next save replaces it.
    }

    /** How the file's format compares with what this build reads. */
    const format = judgeFormat(data, formats)

    if (format !== 'current') return { format, backoff: null }

    /** The saved fields. */
    const { failures, nextAt } = data
    return { format, backoff: Number.isSafeInteger(failures) && failures > 0 && Number.isFinite(nextAt) ? { failures, nextAt } : null }
  }

  return {
    /**
     * Read a home's wait.
     * @param {string} home - The Codex home folder.
     * @returns {Promise<import('../usage/backoff.js').Backoff | null>} The wait, or null when there's none this build reads.
     */
    read: async home => (await load(home)).backoff,

    /**
     * Save a home's wait, or delete its file with null. A file in a newer format is left alone, since
     * a newer Statumo may keep something there a later write wouldn't bring back.
     * @param {string} home - The Codex home folder.
     * @param {import('../usage/backoff.js').Backoff | null} backoff - The wait, or null.
     * @returns {Promise<void>} Resolves once saved.
     */
    write: async (home, backoff) => {
      /** The file's format now. */
      const { format } = await load(home)

      if (format === 'newer') return

      if (backoff) await writeJsonAtomically(file(home), { version: formats.write, failures: backoff.failures, nextAt: backoff.nextAt })
      else if (format !== 'none') await fs.rm(file(home), { force: true })
    },
  }
}

export { codexWaitFormats, createCodexWaits }
