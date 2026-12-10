/**
 * Failure reason tests.
 * @file Check the reason codes and that the changed-shapes rule tells a renamed record from an empty one.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reasonCodes, recordShape } from '../../src/usage/reasons.js'

test('names every reason code once', () => {
  assert.deepEqual(reasonCodes, ['timeout', 'notFound', 'unreachable', 'refused', 'invalidResponse', 'unreadable', 'unsupportedVersion', 'newerFormat', 'olderFormat', 'unexpected'])
  assert.ok(Object.isFrozen(reasonCodes))
})

test('reads an absent, null, or empty record as empty, and one without a known key as changed', () => {
  /** The keys a reader of Claude's usage cache knows. */
  const knownKeys = ['five_hour', 'seven_day', 'limits']

  assert.equal(recordShape(undefined, knownKeys), 'empty')
  assert.equal(recordShape(null, knownKeys), 'empty')
  assert.equal(recordShape({}, knownKeys), 'empty')
  assert.equal(recordShape([], knownKeys), 'empty')
  assert.equal(recordShape({ seven_day: null }, knownKeys), 'known')
  assert.equal(recordShape({ fiveHour: { utilization: 10 } }, knownKeys), 'changed')
  assert.equal(recordShape([{ five_hour: 1 }], knownKeys), 'changed')
  assert.equal(recordShape('five_hour', knownKeys), 'changed')
})
