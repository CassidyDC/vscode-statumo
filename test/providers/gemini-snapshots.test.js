/**
 * Gemini snapshot reader and prune tests.
 * @file Check that the status-line readings are opened again only when they change, still checked against the clock on every pass, and pruned after 30 days without touching links, other files, or a folder others can read.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createSnapshotReader, isPrivateDirectory, pruneSnapshots, writeReading } from '../../src/providers/gemini/snapshots.js'

/** The time the readings are read at. */
const now = new Date('2026-12-06T08:00:00Z')

/** A day, in milliseconds. */
const dayMs = 86_400_000

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-gemini-snapshots-'))

after(() => fs.rm(root, { recursive: true, force: true }))

/**
 * Make a status-line payload for one chat in a workspace.
 * @param {string} conversation - The chat's ID.
 * @returns {object} The payload.
 */
function payload(conversation) {
  return {
    product: 'antigravity',
    cwd: '/work/project',
    email: 'first@example.test',
    conversation_id: conversation,
    context_window: { context_window_size: 1000, used_percentage: 14, current_usage: {} },
    quota: { 'gemini-weekly': { remaining_fraction: 0.75, reset_time: '2026-12-09T08:00:00Z' } },
  }
}

/**
 * Create a private folder for one test.
 * @param {string} name - The folder's name.
 * @returns {Promise<string>} The folder's path.
 */
async function privateFolder(name) {
  /** The folder. */
  const directory = path.join(root, name)

  await fs.mkdir(directory, { mode: 0o700 })

  return directory
}

/**
 * Set a file's modified time to some days before the test's time, without following a link.
 * @param {string} file - The file or link.
 * @param {number} days - How many days old it is.
 * @returns {Promise<void>} Resolves once it's set.
 */
function ageBy(file, days) {
  /** The time to set. */
  const time = new Date(now.getTime() - days * dayMs)

  return fs.lutimes(file, time, time)
}

/**
 * Count how many times the snapshot files are opened, by watching `fs.open`.
 * @param {import('node:test').TestContext} t - The test, which restores `fs.open` when it ends.
 * @param {string} directory - The folder whose files count.
 * @returns {() => number} Gives how many times a file in the folder was opened so far.
 */
function countOpens(t, directory) {
  /** The original `fs.open`. */
  const open = fs.open
  let opens = 0

  t.mock.method(fs, 'open', (file, ...rest) => {
    if (String(file).startsWith(directory + path.sep)) opens += 1

    return open.call(fs, file, ...rest)
  })

  return () => opens
}

test('opens an unchanged reading once, and checks its times against the clock on every pass', { skip: process.platform === 'win32' }, async t => {
  /** A folder with one reading dated a minute ahead of the clock, and a count of the reads that open it. */
  const directory = await privateFolder('ahead')

  await writeReading(directory, payload('chat'), now.getTime() + 60_000)

  /** The reader, and how many times it opened a file. */
  const reader = createSnapshotReader(directory)
  const opens = countOpens(t, directory)

  assert.equal((await reader.read(now)).readings.length, 0, 'a reading dated ahead of the clock')
  assert.equal(opens(), 1)

  /** The read two minutes on, once the clock has passed the reading's time. */
  const later = await reader.read(new Date(now.getTime() + 120_000))

  assert.equal(later.readings.length, 1)
  assert.equal(opens(), 1, 'the unchanged file isn’t opened again')

  await reader.read(new Date(now.getTime() + 180_000))
  assert.equal(opens(), 1)
})

test('reads a reading again when it’s replaced by a link or its permissions let others read it, and refuses it', { skip: process.platform === 'win32' }, async t => {
  /** A folder with one reading, its file, and another reading outside the folder for the link to name. */
  const directory = await privateFolder('replaced')

  await writeReading(directory, payload('chat'), now.getTime() - 1000)

  /** The reading's name and path, the reader, and how many times it opened a file. */
  const [name] = await fs.readdir(directory)
  const file = path.join(directory, name)
  const reader = createSnapshotReader(directory)
  const opens = countOpens(t, directory)

  assert.equal((await reader.read(now)).readings.length, 1)

  await fs.chmod(file, 0o644)
  assert.equal((await reader.read(now)).readings.length, 0, 'a reading others can read')
  assert.equal(opens(), 2)

  await fs.chmod(file, 0o600)
  assert.equal((await reader.read(now)).readings.length, 1)

  /** A copy of the reading outside the folder. */
  const outside = path.join(root, 'outside.json')

  await fs.copyFile(file, outside)
  await fs.chmod(outside, 0o600)
  await fs.rm(file)
  await fs.symlink(outside, file)

  assert.equal((await reader.read(now)).readings.length, 0, 'a link to a reading')
})

test('deletes readings unchanged for 30 days and staged readings over a day old, and nothing else', { skip: process.platform === 'win32' }, async () => {
  /** A private folder. */
  const directory = await privateFolder('prune')

  /**
   * Name a reading as the helper names one.
   * @param {string} digit - The hex digit its fingerprint repeats.
   * @returns {string} The file's name.
   */
  const name = digit => digit.repeat(64) + '.json'

  /** The folder's files. */
  const files = {
    old: path.join(directory, name('a')),
    recent: path.join(directory, name('b')),
    staged: path.join(directory, '.0f8e2a4c-1b3d-4e5f-8a9b-0c1d2e3f4a5b.tmp'),
    freshStaged: path.join(directory, '.1f8e2a4c-1b3d-4e5f-8a9b-0c1d2e3f4a5b.tmp'),
    other: path.join(directory, 'notes.json'),
    link: path.join(directory, name('c')),
  }

  /** A file outside the folder for the link to name. */
  const target = path.join(root, 'prune-target.json')

  for (const file of [files.old, files.recent, files.staged, files.freshStaged, files.other, target]) await fs.writeFile(file, '{}', { mode: 0o600 })

  await fs.symlink(target, files.link)
  await ageBy(files.old, 31)
  await ageBy(files.recent, 29)
  await ageBy(files.staged, 2)
  await ageBy(files.freshStaged, 0.5)
  await ageBy(files.other, 31)
  await ageBy(target, 31)
  await ageBy(files.link, 31)

  /** A folder others can read, with an old reading in it. */
  const shared = path.join(root, 'prune-shared')
  const sharedReading = path.join(shared, name('d'))

  await fs.mkdir(shared, { mode: 0o755 })
  await fs.chmod(shared, 0o755)
  await fs.writeFile(sharedReading, '{}', { mode: 0o600 })
  await ageBy(sharedReading, 31)

  assert.equal(await isPrivateDirectory(shared), false)
  assert.equal(await pruneSnapshots({ directories: [directory, directory, shared, path.join(root, 'missing')], now }), 2)

  /**
   * Check whether a file is still there, not following links.
   * @param {string} file - The file.
   * @returns {Promise<boolean>} True when it's there.
   */
  const left = async file => Boolean(await fs.lstat(file).catch(() => null))

  assert.deepEqual(
    await Promise.all([files.old, files.recent, files.staged, files.freshStaged, files.other, files.link, target, sharedReading].map(left)),
    [false, true, false, true, true, true, true, true],
  )
})
