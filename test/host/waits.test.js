/**
 * Saved wait tests.
 * @file Check that the waits saved in global state reach another window and a reload, stay apart for each machine and folder, read a shape this build doesn't know as none, and that the Codex wait file names its format and never replaces a newer one.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { codexWaitFormats, createCodexWaits } from '../../src/host/codex-waits.js'
import { machineKey } from '../../src/host/machine.js'
import { createWaitStore, waitsKey } from '../../src/host/waits.js'
import { fakeContext } from '../support/fake-vscode.js'

/**
 * A temporary folder for the Codex wait files.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-waits-'))

after(() => fs.rm(root, { recursive: true, force: true }))

test('saved waits reach another window and a reload, stay apart for each machine and folder, and go once nothing waits', async () => {
  /** Global state, two windows on one machine, and one on another machine. */
  const { globalState } = fakeContext()
  const first = createWaitStore({ globalState, machineId: 'machine-a' })
  const second = createWaitStore({ globalState, machineId: 'machine-a' })
  const remote = createWaitStore({ globalState, machineId: 'machine-b' })

  await first.update('/profile', saved => ({ ...saved, sources: { usageFetch: { failures: 2, nextAt: 1000 } }, holdUntil: 5000 }))

  assert.deepEqual(second.read('/profile'), { sources: { usageFetch: { failures: 2, nextAt: 1000 } }, holdUntil: 5000 })
  assert.deepEqual(createWaitStore({ globalState, machineId: 'machine-a' }).read('/profile'), second.read('/profile'))
  assert.deepEqual(second.read('/other'), { sources: {}, holdUntil: null })
  assert.deepEqual(remote.read('/profile'), { sources: {}, holdUntil: null })

  await second.update('/profile', () => ({ sources: { usageFetch: null }, holdUntil: null }))

  assert.equal(globalState.values.size, 0)
})

test('a saved value in a shape this build doesn\'t know reads as no wait, and without global state the waits stay in memory', async () => {
  /** Global state holding values from another version of Statumo. */
  const { globalState } = fakeContext()
  const key = `${waitsKey}.${machineKey('machine-a', '/profile')}`

  for (const value of ['soon', { sources: 'all' }, { sources: { usageFetch: { failures: 0, nextAt: 1 }, cli: { failures: 1 } }, holdUntil: 'later' }]) {
    await globalState.update(key, value)
    assert.deepEqual(createWaitStore({ globalState, machineId: 'machine-a' }).read('/profile'), { sources: {}, holdUntil: null })
  }

  /** A store without global state. */
  const memory = createWaitStore()

  await memory.update('/profile', saved => ({ ...saved, sources: { cli: { failures: 1, nextAt: 2 } } }))

  assert.deepEqual(memory.read('/profile').sources, { cli: { failures: 1, nextAt: 2 } })
  assert.deepEqual(createWaitStore().read('/profile').sources, {})
})

test('the Codex wait file names its format, is deleted once nothing waits, reads a damaged file as no wait, and never replaces a newer format', async () => {
  /** Two windows' views of the wait files, and the one file for a Codex home. */
  const waits = createCodexWaits(root, 'machine-a')
  const other = createCodexWaits(root, 'machine-a')
  const file = path.join(root, `codex-waits-${machineKey('machine-a', '/codex/home')}.json`)

  assert.equal(await waits.read('/codex/home'), null)

  await waits.write('/codex/home', { failures: 2, nextAt: 1000 })

  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { version: codexWaitFormats.write, failures: 2, nextAt: 1000 })
  assert.deepEqual(await other.read('/codex/home'), { failures: 2, nextAt: 1000 })
  assert.equal(await other.read('/codex/other'), null)

  await other.write('/codex/home', null)

  await assert.rejects(fs.stat(file), { code: 'ENOENT' })

  await fs.writeFile(file, '{"version": 1, "fail')

  assert.equal(await waits.read('/codex/home'), null)

  await waits.write('/codex/home', { failures: 1, nextAt: 10 })

  assert.deepEqual(await waits.read('/codex/home'), { failures: 1, nextAt: 10 })

  /** A file a newer Statumo wrote. */
  const newer = JSON.stringify({ version: codexWaitFormats.newest + 1, failures: 'many' })

  await fs.writeFile(file, newer)

  assert.equal(await waits.read('/codex/home'), null)

  await waits.write('/codex/home', { failures: 3, nextAt: 20 })
  await waits.write('/codex/home', null)

  assert.equal(await fs.readFile(file, 'utf8'), newer)
})
