/**
 * Fixture guard tests.
 * @file Fail when a file under `test/providers/fixtures/` holds an absolute path, email address, ID or secret that isn't a named placeholder, or a string shaped like a JWT, and check that the guard finds each kind.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { findPrivateData, placeholderIds, placeholderSecret } from '../support/fixture-guard.js'

/**
 * The folder of provider fixtures.
 * @type {string}
 */
const fixtures = path.join(import.meta.dirname, 'fixtures')

test('Fixture guard: no fixture holds private data', async () => {
  /** Every fixture file, relative to the fixtures folder. */
  const files = (await fs.readdir(fixtures, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => path.relative(fixtures, path.join(entry.parentPath, entry.name)))

  assert.ok(files.length > 0)

  for (const file of files) assert.deepEqual(findPrivateData(await fs.readFile(path.join(fixtures, file), 'utf8')), [], `${file} holds data that isn't a placeholder`)
})

test('Fixture guard: allows the placeholders', () => {
  /** A line that uses every kind of placeholder. */
  const line = JSON.stringify({
    cwd: '/workspace/project',
    home: '/home/user/.codex',
    email: 'someone@example.com',
    id: placeholderIds[0],
    account_id: placeholderIds.at(-1),
    limit_id: 'codex',
    access_token: placeholderSecret,
    total_tokens: 48_000,
    last_token_usage: { total_tokens: 48_000 },
    url: 'https://example.com/a/b',
    timestamp: '2026-11-22T09:00:00.000Z',
    note: 'one / two, and a/b',
  })
  assert.deepEqual(findPrivateData(line), [])
})

test('Fixture guard: finds each kind of private data, in a cut-off line too', () => {
  /** A line with one of each kind of private data, left without its end. */
  const line = JSON.stringify({
    cwd: '/Users/someone/project',
    windows: 'C:\\Users\\someone',
    email: 'someone@company.test',
    session: '6f9619ff-8b86-d011-b42d-00c04fc964ff',
    userID: 'abcdefghijklmnopqrstu',
    id_token: 'anything',
    OPENAI_API_KEY: 'sk-anything',
    note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
  }).slice(0, -2)
  assert.deepEqual(findPrivateData(line).map(found => found.kind).sort(), ['ID', 'ID', 'JWT', 'absolute path', 'absolute path', 'email address', 'secret', 'secret'])
})
