/**
 * Empty PATH for tests.
 * @file Point PATH at an empty folder while a test runs, so no program on the real PATH, such as `claude`, can be found.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Run work with PATH set to an empty temporary folder, restoring PATH and removing the folder however it ends.
 * @template T
 * @param {() => Promise<T>} work - The work.
 * @returns {Promise<T>} The work's result.
 */
async function withEmptyPath(work) {
  /** The empty folder, and the PATH to restore. */
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-empty-path-'))
  const original = process.env.PATH

  process.env.PATH = folder

  try {
    return await work()
  } finally {
    process.env.PATH = original
    await fs.rm(folder, { recursive: true, force: true })
  }
}

export { withEmptyPath }
