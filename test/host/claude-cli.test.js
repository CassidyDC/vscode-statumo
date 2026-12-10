/**
 * Claude Code command line lookup tests.
 * @file Check that Statumo finds the command line the Claude Code extension ships, and finds none without the extension or `claude` on the PATH, with a fake VS Code API.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { locateClaudeCli } from '../../src/host/claude-cli.js'
import { setProgramFolder } from '../../src/programs.js'
import { writeFakeClaude, writeFakeExtension } from '../support/fake-programs.js'
import { reset, setExtension } from '../support/fake-vscode.js'
import { withEmptyPath } from '../support/temp-path.js'

/**
 * A temporary folder for the fake extension and its log.
 * @type {string}
 */
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-claude-cli-'))

setProgramFolder(path.join(root, 'run'))

/**
 * Settings with a Claude profile in the temporary folder, which Claude Code finds through `CLAUDE_CONFIG_DIR`.
 * @type {object}
 */
const settings = { claudeProfile: { configDirectory: path.join(root, 'profile'), usesConfigDirVariable: true } }

beforeEach(() => reset())

after(() => fs.rm(root, { recursive: true, force: true }))

test('finds the command line the Claude Code extension ships, with the profile in its environment', async () => {
  /** The fake extension's folder, and its command line. */
  const extensionPath = await writeFakeExtension(root, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath: path.join(root, 'runs.jsonl') }))
  const bundled = path.join(extensionPath, 'resources', 'native-binary', 'claude')

  setExtension('anthropic.claude-code', extensionPath)

  /** What was found, with no other `claude` to find. */
  const located = await withEmptyPath(() => locateClaudeCli(settings))

  assert.equal(located?.cli, bundled)
  assert.equal(located?.env.CLAUDE_CONFIG_DIR, path.join(root, 'profile'))
})

test('finds nothing with no Claude Code extension and no claude on the PATH', async () => {
  assert.equal(await withEmptyPath(() => locateClaudeCli(settings)), null)
})
