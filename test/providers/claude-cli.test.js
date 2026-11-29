/**
 * Claude Code command line tests.
 * @file Check how Statumo reads the results Claude Code's command line prints.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseLastJsonLine } from '../../src/providers/claude/cli.js'

test('reads a command\'s JSON result from its last line', () => {
  assert.deepEqual(parseLastJsonLine('Adding…\n{"command":"install","outcome":"ok"}\n'), { command: 'install', outcome: 'ok' })
  assert.equal(parseLastJsonLine('not json'), null)
  assert.equal(parseLastJsonLine(''), null)
})
