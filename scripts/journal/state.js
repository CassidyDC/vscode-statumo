/**
 * Journal state.
 * @file Keep the journal's working state in the git folder, one writer at a time, and replace text files safely.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseJson, statFile, writeJsonAtomically } from '../../src/files/files.js'

/** How long a writer waits for the lock, how often it looks, and how old a lock must be to count as abandoned, in milliseconds. */
const lockWait = 5000
const lockPoll = 25
const lockStale = 10000

/**
 * A prompt an agent is handling.
 * @typedef {object} PromptRecord
 * @property {string} provider - The provider handling it.
 * @property {string} session - The provider's session ID.
 * @property {string} prompt - The prompt as entry text.
 * @property {string} at - When the prompt arrived, as an ISO time.
 * @property {string} [model] - The model's ID or display name, when the provider says.
 * @property {string} [transcript] - The session's transcript file.
 * @property {string} [head] - The commit HEAD pointed at when the prompt arrived.
 * @property {boolean} open - Whether the agent is still working on the prompt.
 * @property {boolean | 'pending'} logged - Whether its entry is written; `pending` until the commit that carries it succeeds.
 * @property {{ day: string, line: string }} [pending] - The entry a commit in flight carries.
 * @property {'all'} [mode] - Set while the session runs every Next item.
 * @property {boolean} [manual] - Whether an agent recorded it by hand. Such a record covers one commit.
 * @property {boolean} [advance] - Whether the commit in flight should hand over the next item.
 * @property {{ at: string, answer: string, model: string }} [ended] - How the session's In Progress item ended when its prompt finished without a commit.
 */

/**
 * An entry waiting for the next commit.
 * @typedef {object} QueuedEntry
 * @property {string} at - When it happened, as an ISO time.
 * @property {string} text - The task or prompt text.
 * @property {string} [answer] - The short answer.
 * @property {string} provider - The provider that handled it.
 * @property {string} [model] - The model's ID or display name.
 * @property {boolean} [todo] - Whether it closed a TODO item, so TODO.md goes into the commit too.
 */

/**
 * The journal's working state.
 * @typedef {object} State
 * @property {Record<string, PromptRecord>} records - The latest prompt of each session, keyed by provider and session.
 * @property {QueuedEntry[]} queue - The entries waiting for the next commit.
 * @property {Record<string, string>} seen - When each provider's hooks last ran, as ISO times.
 */

/**
 * A file that changed between being read and being replaced.
 */
class ConflictError extends Error {}

/**
 * Read a text file, or return undefined when it's missing.
 * @param {string} filePath - The file to read.
 * @returns {Promise<string | undefined>} The file's content, or undefined.
 */
async function readText(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  }
}

/**
 * Replace a text file atomically, creating its folder when needed.
 * @param {string} filePath - The file to replace.
 * @param {string} text - The new content.
 * @returns {Promise<void>} Resolves once the new content is in place.
 */
async function writeText(filePath, text) {
  /** A unique temporary file in the same folder. */
  const temporary = `${filePath}.${randomUUID()}.tmp`

  await fs.mkdir(path.dirname(filePath), { recursive: true })

  try {
    await fs.writeFile(temporary, text)
    await fs.rename(temporary, filePath)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

/**
 * Replace a text file, unless it changed since it was read.
 * @param {string} filePath - The file to replace.
 * @param {string} before - The content the change was based on.
 * @param {string} after - The new content.
 * @returns {Promise<void>} Resolves once the new content is in place.
 * @throws {ConflictError} When the file no longer holds `before`. The file is left as it is.
 */
async function replaceText(filePath, before, after) {
  if ((await readText(filePath)) !== before) throw new ConflictError(`${path.basename(filePath)} changed while it was being updated. Run the command again.`)

  await writeText(filePath, after)
}

/**
 * Take the lock, waiting for another writer to finish and clearing a lock nobody holds anymore.
 * @param {string} lock - The lock folder.
 * @returns {Promise<void>} Resolves once the lock is held.
 * @throws {Error} When the lock stays held for too long.
 */
async function acquire(lock) {
  /** When to give up. */
  const deadline = Date.now() + lockWait

  for (;;) {
    try {
      await fs.mkdir(lock)

      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }

    /** The lock another writer holds. */
    const held = await statFile(lock)

    if (held && Date.now() - held.mtimeMs > lockStale) await fs.rm(lock, { recursive: true, force: true })
    else if (Date.now() > deadline) throw new Error('The journal is busy. Try again.')
    else await sleep(lockPoll)
  }
}

/**
 * Run work with the state loaded and locked, then save it. A failure leaves the saved state as it was.
 * @template T
 * @param {string} stateDir - The state folder.
 * @param {(state: State) => Promise<T> | T} work - The work, which may change the state.
 * @returns {Promise<T>} The work's result.
 */
async function withState(stateDir, work) {
  /** The lock folder and the state file. */
  const lock = path.join(stateDir, 'lock')
  const file = path.join(stateDir, 'state.json')

  await fs.mkdir(stateDir, { recursive: true })
  await acquire(lock)

  try {
    /**
     * The saved state, or an empty one.
     * @type {State}
     */
    const state = { records: {}, queue: [], seen: {}, ...parseJson((await readText(file)) ?? '') }

    /** The work's result. */
    const result = await work(state)

    await writeJsonAtomically(file, state)

    return result
  } finally {
    await fs.rm(lock, { recursive: true, force: true })
  }
}

export { ConflictError, readText, replaceText, withState, writeText }
