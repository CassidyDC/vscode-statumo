/**
 * Machine key.
 * @file Identify the machine the extension host runs on by a random ID kept in Statumo's global storage, and key the state Statumo keeps for each machine and folder by it.
 */

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { judgeFormat } from '../files/formats.js'

/**
 * The file in Statumo's global storage that holds the machine's ID.
 * @type {string}
 */
const machineFileName = 'machine.json'

/**
 * The formats of the machine ID file, by the rule in `formats.js`. The file was added with format 1.
 * @type {Readonly<import('../files/formats.js').FileFormats>}
 */
const machineFileFormats = Object.freeze({ write: 1, oldest: 1, newest: 1 })

/**
 * Read the ID of the machine the extension host runs on, or create one. The global storage folder sits
 * on that machine, so a remote window and a local one get different IDs, where `vscode.env.remoteName`
 * would give two SSH hosts the same one. It reads synchronously, since `activate` needs the ID before
 * the first pass. When the file can't be read or written, or a newer Statumo wrote it in a format this
 * build can't read, the ID holds for this session only.
 * @param {string} storageFolder - Statumo's global storage folder.
 * @param {object} [options] - What to tell about a failure.
 * @param {(message: string) => void} [options.warn] - Logs why the ID holds for this session only, by its reason code.
 * @param {(message: string) => void} [options.debug] - Logs the failure's own text, which can hold the file's path.
 * @returns {string} The machine's ID.
 */
function readMachineId(storageFolder, { warn = () => {}, debug = () => {} } = {}) {
  /** The machine ID file. */
  const filePath = path.join(storageFolder, machineFileName)

  try {
    return readIdFile(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      warn(`Statumo couldn't read its machine ID (${idFileReason(error)}), so state it keeps for each machine lasts only until it restarts.`)
      debug(`Statumo couldn't read its machine ID: ${error instanceof Error ? error.message : String(error)}`)
      return randomUUID()
    }
  }

  /** A new ID. */
  const id = randomUUID()

  try {
    fs.mkdirSync(storageFolder, { recursive: true })
    fs.writeFileSync(filePath, `${JSON.stringify({ version: machineFileFormats.write, id })}\n`, { flag: 'wx', mode: 0o600 })
    return id
  } catch (error) {
    if (error?.code === 'EEXIST') {
      try {
        return readIdFile(filePath)
      } catch {
        // Another window is writing it; this session keeps its own ID.
      }
    }

    warn('Statumo couldn\'t save its machine ID (unreadable), so state it keeps for each machine lasts only until it restarts.')
    debug(`Statumo couldn't save its machine ID: ${error instanceof Error ? error.message : String(error)}`)

    return id
  }
}

/**
 * Read the ID from the machine ID file.
 * @param {string} filePath - The file.
 * @returns {string} The ID.
 * @throws {Error} When the file can't be read, isn't in a format this build reads, or holds no ID.
 */
function readIdFile(filePath) {
  /** The parsed file. */
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'))

  /** How the file's format compares with what this build reads. */
  const format = judgeFormat(data, machineFileFormats)

  if (format !== 'current') throw Object.assign(new Error(`The machine ID file is in a${format === 'newer' ? ' newer' : 'n unknown'} format.`), { reason: format === 'newer' ? 'newerFormat' : 'invalidResponse' })
  if (typeof data.id !== 'string' || !data.id) throw Object.assign(new Error('The machine ID file holds no ID.'), { reason: 'invalidResponse' })
  return data.id
}

/**
 * Give the reason code for a machine ID file that couldn't be read.
 * @param {unknown} error - What reading it threw.
 * @returns {import('../usage/reasons.js').ReasonCode} `newerFormat` or `invalidResponse` for a file in a format this build doesn't read, `invalidResponse` for one that isn't JSON or holds no ID, or `unreadable`.
 */
function idFileReason(error) {
  if (error && typeof error === 'object' && 'reason' in error) return error.reason
  return error instanceof SyntaxError || !(error && typeof error === 'object' && 'code' in error) ? 'invalidResponse' : 'unreadable'
}

/**
 * Key state that Statumo keeps for each machine and each folder, such as the Claude config folder. The
 * key is a fingerprint, so neither the ID nor the folder shows in it.
 * @param {string} machineId - The machine's ID, from `readMachineId`.
 * @param {string} folder - The folder the state belongs to.
 * @returns {string} The key.
 */
function machineKey(machineId, folder) {
  return createHash('sha256').update(`${machineId}\n${path.resolve(folder)}`).digest('hex').slice(0, 16)
}

export { machineFileFormats, machineFileName, machineKey, readMachineId }
