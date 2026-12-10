/**
 * File format tests.
 * @file Check how a file's format is judged against the range a reader accepts.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeFormat } from '../../src/files/formats.js'

test('judges a file by its version, reading a file without one as format 0', () => {
  /** A reader of a format that had no version, and one of a format that always named one. */
  const unversioned = { write: 1, oldest: 0, newest: 1 }
  const versioned = { write: 1, oldest: 1, newest: 1 }

  assert.equal(judgeFormat({ version: 1, added: 'field' }, unversioned), 'current')
  assert.equal(judgeFormat({}, unversioned), 'current')
  assert.equal(judgeFormat({}, versioned), 'older')
  assert.equal(judgeFormat({ version: 2 }, unversioned), 'newer')
  assert.equal(judgeFormat({ version: 2 }, { write: 1, oldest: 1, newest: 2 }), 'current')
  assert.equal(judgeFormat({ version: 0 }, { write: 2, oldest: 1, newest: 2 }), 'older')

  for (const data of [null, [], 'text', { version: '1' }, { version: 1.5 }, { version: -1 }, { version: null }]) {
    assert.equal(judgeFormat(data, unversioned), 'invalid', JSON.stringify(data))
  }
})
