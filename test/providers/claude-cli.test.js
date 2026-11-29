/**
 * Claude Code command line tests.
 * @file Check how Statumo reads the results Claude Code's command line prints, and which profile it runs Claude Code with.
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { globalConfigPath } from '../../src/providers/claude/account.js'
import { claudeEnv, parseLastJsonLine } from '../../src/providers/claude/cli.js'
import { resolveClaudeProfile } from '../../src/providers/claude/profile.js'

test('reads a command\'s JSON result from its last line', () => {
  assert.deepEqual(parseLastJsonLine('Adding…\n{"command":"install","outcome":"ok"}\n'), { command: 'install', outcome: 'ok' })
  assert.equal(parseLastJsonLine('not json'), null)
  assert.equal(parseLastJsonLine(''), null)
})

test('resolves the Claude profile from the setting, then the inherited variable, then the default folder', () => {
  /** The default folder. */
  const defaultFolder = path.join(os.homedir(), '.claude')

  assert.deepEqual(resolveClaudeProfile(' /custom/claude ', '/env/claude'), { configDirectory: '/custom/claude', usesConfigDirVariable: true })
  assert.deepEqual(resolveClaudeProfile('~/.claude', '/env/claude'), { configDirectory: defaultFolder, usesConfigDirVariable: false })
  assert.deepEqual(resolveClaudeProfile('', '/env/claude'), { configDirectory: '/env/claude', usesConfigDirVariable: true })
  assert.deepEqual(resolveClaudeProfile('', '~/.claude'), { configDirectory: defaultFolder, usesConfigDirVariable: true })
  assert.deepEqual(resolveClaudeProfile(undefined, ' '), { configDirectory: defaultFolder, usesConfigDirVariable: false })
})

test('runs Claude Code with the profile the reader reads, dropping an inherited variable that points elsewhere', () => {
  /** The default folder, and an environment that inherits another profile. */
  const defaultFolder = path.join(os.homedir(), '.claude')
  const inherited = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/env/claude' }

  /** The profile when the setting names the default folder. */
  const named = resolveClaudeProfile('~/.claude', inherited.CLAUDE_CONFIG_DIR)

  assert.deepEqual(claudeEnv(named, inherited), { PATH: '/bin' })
  assert.equal(globalConfigPath(named.configDirectory, named.usesConfigDirVariable), path.join(os.homedir(), '.claude.json'))
  assert.equal(inherited.CLAUDE_CONFIG_DIR, '/env/claude')

  /** The profile when the setting names another folder. */
  const custom = resolveClaudeProfile('/custom/claude', inherited.CLAUDE_CONFIG_DIR)

  assert.equal(claudeEnv(custom, inherited).CLAUDE_CONFIG_DIR, '/custom/claude')
  assert.equal(globalConfigPath(custom.configDirectory, custom.usesConfigDirVariable), '/custom/claude/.claude.json')

  /** The profile when the inherited variable names the default folder. */
  const variable = resolveClaudeProfile('', defaultFolder)

  assert.equal(claudeEnv(variable, { CLAUDE_CONFIG_DIR: defaultFolder }).CLAUDE_CONFIG_DIR, defaultFolder)
  assert.equal(globalConfigPath(variable.configDirectory, variable.usesConfigDirVariable), path.join(defaultFolder, '.claude.json'))
})
