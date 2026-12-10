/**
 * Machine key tests.
 * @file Check that the machine ID is created once and kept in global storage, that a file in a newer format is left alone, and that the machine key tells machines and folders apart.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { machineFileName, machineKey, readMachineId } from '../../src/host/machine.js'

/**
 * A temporary folder for the storage folders.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-machine-'))

after(() => fs.rm(root, { recursive: true, force: true }))

test('creates the machine ID once, readable only by the user, and reads the same ID after', async () => {
  /** The storage folder, which doesn't exist yet. */
  const storage = path.join(root, 'storage')

  /** The ID, created, and read again. */
  const id = readMachineId(storage)

  assert.equal(readMachineId(storage), id)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(storage, machineFileName), 'utf8')), { version: 1, id })
  assert.equal((await fs.stat(path.join(storage, machineFileName))).mode & 0o777, 0o600)
})

test('leaves a machine ID file in a newer format alone, and keeps an ID for this session only', async () => {
  /** The storage folder, with a file from a newer Statumo, and the warnings logged. */
  const storage = path.join(root, 'newer')
  const text = JSON.stringify({ version: 2, machine: { id: 'next' } })
  const warnings = []

  await fs.mkdir(storage)
  await fs.writeFile(path.join(storage, machineFileName), text)

  /** How each read logs. */
  const options = {
    /**
     * Record a warning.
     * @param {string} message - The warning.
     * @returns {void}
     */
    warn: message => void warnings.push(message),
  }

  /** Two reads, each with its own session. */
  const ids = [readMachineId(storage, options), readMachineId(storage, options)]

  assert.notEqual(ids[0], ids[1])
  assert.equal(await fs.readFile(path.join(storage, machineFileName), 'utf8'), text)
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /newer format/)
})

test('keys state by machine and folder, without showing either', () => {
  /** One machine and folder's key. */
  const key = machineKey('machine-a', '/home/me/.claude')

  assert.equal(machineKey('machine-a', '/home/me/.claude/'), key)
  assert.notEqual(machineKey('machine-b', '/home/me/.claude'), key)
  assert.notEqual(machineKey('machine-a', '/home/me/.claude-work'), key)
  assert.match(key, /^[0-9a-f]{16}$/)
})
