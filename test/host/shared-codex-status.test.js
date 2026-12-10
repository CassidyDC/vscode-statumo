/**
 * Shared Codex status tests.
 * @file Check the format of the Codex status that windows in one VS Code profile share, and that a window writes its own reading over a file in a newer format.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createSharedCodexStatus, sharedStatusFormats } from '../../src/host/shared-codex-status.js'

/**
 * The temporary storage folder the shared files live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-shared-codex-'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * A reading of the app server.
 * @param {number} percentUsed - The 5-hour limit's percent used.
 * @param {Date} readAt - When it was read.
 * @returns {import('../../src/providers/codex/live.js').LiveStatus} The reading.
 */
function reading(percentUsed, readAt) {
  return { limits: { fiveHour: { percentUsed, resetsAt: null } }, limitsReadAt: readAt, resets: null, resetsReadAt: readAt, readAt }
}

/**
 * The one shared file in a storage folder, and what it holds.
 * @param {string} directory - The storage folder.
 * @returns {Promise<{ file: string, data: any }>} The file's path and its parsed contents.
 */
async function sharedFile(directory) {
  /** The file's name. */
  const [name] = await fs.readdir(directory)
  const file = path.join(directory, name)

  return { file, data: JSON.parse(await fs.readFile(file, 'utf8')) }
}

test('Shared Codex status: names its format, and reads its own, the previous one without a version, an added field, and one taught early', async () => {
  /** The storage folder, the shared status, and when the reading was taken. */
  const directory = path.join(root, 'formats')
  const shared = createSharedCodexStatus(directory)
  const readAt = new Date('2026-12-01T10:00:00.000Z')

  await shared.write('/codex-home', reading(20, readAt))

  /** The file the window wrote. */
  const { file, data } = await sharedFile(directory)

  assert.equal(data.version, sharedStatusFormats.write)
  assert.deepEqual(sharedStatusFormats, { write: 1, oldest: 0, newest: 1 })

  for (const [version, formats] of [[1, sharedStatusFormats], [undefined, sharedStatusFormats], [2, { write: 1, oldest: 1, newest: 2 }]]) {
    await fs.writeFile(file, JSON.stringify({ ...data, version, added: 'field' }))

    /** A fresh window reading the file in these formats. */
    const other = createSharedCodexStatus(directory, formats)

    assert.equal((await other.read('/codex-home'))?.limits.fiveHour.percentUsed, 20, `version ${version}`)
    assert.equal(other.reason('/codex-home'), null)
  }
})

test('Shared Codex status: a file in a newer format is skipped with newerFormat, and a window writes its own reading over it', async () => {
  /** The storage folder, a window's shared status, and when its readings were taken. */
  const directory = path.join(root, 'newer')
  const shared = createSharedCodexStatus(directory)
  const earlier = new Date('2026-12-01T10:00:00.000Z')

  await shared.write('/codex-home', reading(20, earlier))

  /** The file the window wrote. */
  const { file, data } = await sharedFile(directory)

  assert.equal((await shared.read('/codex-home')).limits.fiveHour.percentUsed, 20)

  // A newer Statumo's file, read later than this window's next reading.
  await fs.writeFile(file, JSON.stringify({ ...data, version: 2, readAt: '2026-12-01T12:00:00.000Z', limitsReadAt: '2026-12-01T12:00:00.000Z', added: 'field' }))

  assert.equal((await shared.read('/codex-home')).limits.fiveHour.percentUsed, 20)
  assert.equal(shared.reason('/codex-home'), 'newerFormat')

  await shared.write('/codex-home', reading(35, new Date('2026-12-01T11:00:00.000Z')))

  /** What the window wrote over the newer file. */
  const written = (await sharedFile(directory)).data

  assert.equal(written.version, 1)
  assert.equal(written.limits.fiveHour.percentUsed, 35)
  assert.equal((await createSharedCodexStatus(directory).read('/codex-home')).limits.fiveHour.percentUsed, 35)
})
