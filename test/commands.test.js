/**
 * Command id tests.
 * @file Check that the command ids Statumo uses match the commands its manifest contributes.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { commandIds, fetchUsageCommandIds, hoverCommandIds } from '../src/commands.js'

/**
 * The extension manifest.
 * @type {any}
 */
const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('every command id is contributed, and every contributed command has an id', () => {
  /** The ids the manifest contributes. */
  const contributed = manifest.contributes.commands.map(command => command.command).sort()

  assert.deepEqual(Object.values(commandIds).sort(), contributed)

  for (const id of [...Object.values(fetchUsageCommandIds), ...hoverCommandIds]) assert.ok(contributed.includes(id), id)
})
