/**
 * Cached JSON reader tests.
 * @file Check that unchanged files are reused, broken, rejected, or unreadable files keep the last good value with a reason, and missing files read as null.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createCachedJson } from '../../src/files/cached-json.js'

/**
 * The temporary folder the fixtures live in.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-json-'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

test('reuses an unchanged file without converting it again', async () => {
  /** The file, and how many times the converter ran. */
  const filePath = path.join(root, 'unchanged.json')
  let conversions = 0

  /** The reader under test, counting conversions. */
  const reader = createCachedJson(data => {
    conversions += 1
    return data.value
  })

  await fs.writeFile(filePath, JSON.stringify({ value: 'first' }))

  /** The first reading, and the file's stats. */
  const first = await reader.read(filePath)
  const stats = await fs.stat(filePath)

  assert.deepEqual(first, { value: 'first', mtimeMs: stats.mtimeMs })
  assert.equal(await reader.read(filePath), first)
  assert.equal(conversions, 1)
})

test('keeps the last good value while a file is broken or rejected', async () => {
  /** The file, and the reader under test, which rejects values that aren't strings. */
  const filePath = path.join(root, 'broken.json')
  const reader = createCachedJson(data => (typeof data.value === 'string' ? data.value : undefined))

  await fs.writeFile(filePath, JSON.stringify({ value: 'good' }))

  /** The good reading. */
  const good = await reader.read(filePath)

  await fs.writeFile(filePath, '{"value": "go')

  assert.deepEqual(await reader.read(filePath), good)

  await fs.writeFile(filePath, JSON.stringify({ value: 42 }))

  assert.deepEqual(await reader.read(filePath), good)

  await fs.writeFile(filePath, JSON.stringify({ value: 'better' }))

  assert.equal((await reader.read(filePath)).value, 'better')
})

test('reads a missing file, or one never valid, as null', async () => {
  /** A broken file, and the reader under test. */
  const filePath = path.join(root, 'never-valid.json')
  const reader = createCachedJson(data => data)

  assert.equal(await reader.read(path.join(root, 'missing.json')), null)

  await fs.writeFile(filePath, '{')

  assert.equal(await reader.read(filePath), null)
})

test('forgets files not retained', async () => {
  /** Two files, and how many times the converter ran. */
  const keptPath = path.join(root, 'kept.json')
  const droppedPath = path.join(root, 'dropped.json')
  let conversions = 0

  /** The reader under test, counting conversions. */
  const reader = createCachedJson(data => {
    conversions += 1
    return data
  })

  await fs.writeFile(keptPath, '1')
  await fs.writeFile(droppedPath, '2')
  await reader.read(keptPath)
  await reader.read(droppedPath)
  reader.retain([keptPath])
  await reader.read(keptPath)
  await reader.read(droppedPath)

  assert.equal(conversions, 3)
})

/**
 * Whether file permissions can make a file unreadable here: not on Windows, and not as root, who can read any file.
 * @type {boolean}
 */
const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0

test('keeps the last good value while a file can\'t be read, and reads it again once it can', { skip: !canDenyRead }, async () => {
  /** The file, its modified time, and the reader under test. */
  const filePath = path.join(root, 'unreadable.json')
  const modifiedAt = new Date('2026-11-22T09:00:00.000Z')
  const reader = createCachedJson(data => data.value)

  await fs.writeFile(filePath, JSON.stringify({ value: 'good' }))

  assert.equal((await reader.read(filePath)).value, 'good')

  await fs.writeFile(filePath, JSON.stringify({ value: 'newer' }))
  await fs.utimes(filePath, modifiedAt, modifiedAt)
  await fs.chmod(filePath, 0o000)

  assert.equal((await reader.read(filePath)).value, 'good')
  assert.equal(reader.reason(filePath), 'unreadable')

  // Fixing the permission leaves the modified time and size as they were.
  await fs.chmod(filePath, 0o600)

  assert.equal((await reader.read(filePath)).value, 'newer')
  assert.equal(reader.reason(filePath), null)
})

test('reads a file again after a first read that failed, though its stats are unchanged', { skip: !canDenyRead }, async () => {
  /** The file, and the reader under test. */
  const filePath = path.join(root, 'first-unreadable.json')
  const reader = createCachedJson(data => data.value)

  await fs.writeFile(filePath, JSON.stringify({ value: 'good' }))
  await fs.chmod(filePath, 0o000)

  assert.equal(await reader.read(filePath), null)
  assert.equal(reader.reason(filePath), 'unreadable')

  await fs.chmod(filePath, 0o600)

  assert.equal((await reader.read(filePath)).value, 'good')
})

test('keeps the last good value of a file in a folder that can\'t be opened', { skip: !canDenyRead }, async () => {
  /** The folder, the file, and the reader under test. */
  const folder = path.join(root, 'closed')
  const filePath = path.join(folder, 'file.json')
  const reader = createCachedJson(data => data.value)

  await fs.mkdir(folder)
  await fs.writeFile(filePath, JSON.stringify({ value: 'good' }))
  await reader.read(filePath)
  await fs.chmod(folder, 0o000)

  try {
    assert.equal((await reader.read(filePath)).value, 'good')
    assert.equal(reader.reason(filePath), 'unreadable')
  } finally {
    await fs.chmod(folder, 0o700)
  }
})

test('keeps the last good value, with invalidResponse, when the converter throws', async () => {
  /** The file, and the reader under test, whose converter throws on a value that isn't a list. */
  const filePath = path.join(root, 'throws.json')
  const reader = createCachedJson(data => data.items.map(item => item * 2))

  await fs.writeFile(filePath, JSON.stringify({ items: [1, 2] }))

  assert.deepEqual((await reader.read(filePath)).value, [2, 4])
  assert.equal(reader.reason(filePath), null)

  await fs.writeFile(filePath, JSON.stringify({ items: 'changed' }))

  assert.deepEqual((await reader.read(filePath)).value, [2, 4])
  assert.equal(reader.reason(filePath), 'invalidResponse')

  await fs.rm(filePath)

  assert.equal(await reader.read(filePath), null)
  assert.equal(reader.reason(filePath), null)
})

test('logs the first parse that takes longer than 50 milliseconds once, naming the input', async () => {
  /** Two files, the lines logged, and a clock that moves on by a set step each time it's read. */
  const [firstPath, secondPath] = ['slow-first.json', 'slow-second.json'].map(name => path.join(root, name))
  const logged = []
  let time = 0
  let step = 10

  /** A logger that records each line. */
  const log = {
    /**
     * Record a line.
     * @param {string} message - The line.
     * @returns {void}
     */
    info: message => {
      logged.push(message)
    },
  }

  /** The reader under test, whose clock moves on by the step each time it's read. */
  const reader = createCachedJson(data => data.value, undefined, {
    name: 'the fixture file',
    log,

    /**
     * Move the clock on by the step, and read it.
     * @returns {number} The clock's reading.
     */
    clock: () => (time += step),
  })

  await fs.writeFile(firstPath, JSON.stringify({ value: 'first' }))
  await fs.writeFile(secondPath, JSON.stringify({ value: 'second' }))
  await reader.read(firstPath)

  assert.deepEqual(logged, [])

  step = 60
  await reader.read(secondPath)

  assert.equal(logged.length, 1)
  assert.match(logged[0], /^Parsing the fixture file took 60 ms/)

  await fs.writeFile(firstPath, JSON.stringify({ value: 'changed' }))
  assert.equal((await reader.read(firstPath)).value, 'changed')
  assert.equal(logged.length, 1)
})
