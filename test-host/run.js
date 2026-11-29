/**
 * Extension host smoke test runner.
 * @file Download VS Code, then run the smoke test in it with fake Claude Code and Codex extensions, whose programs are fakes, and empty profiles, so no real account or file is touched.
 *
 * VS Code replaces the test's PATH with the login shell's, so the fake programs ship inside fake
 * extensions, which Statumo prefers over programs on the PATH. The extensions folder holds nothing else.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runTests } from '@vscode/test-electron'
import { writeFakeCodex } from '../test/support/fake-app-server.js'

/**
 * The repository's root folder.
 * @type {string}
 */
const root = path.join(import.meta.dirname, '..')

/**
 * What the fake Codex answers the live status read with: one window, and one reset with its details.
 * @type {object}
 */
const rateLimitsAnswer = {
  result: {
    rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'smoke-credit', status: 'available', title: 'Full reset' }] },
  },
}

/**
 * Write a fake Claude Code command line that reports the Usage mod as installed and current, and logs each run.
 * @param {string} filePath - Where to write the program.
 * @param {string} logPath - The file the program logs its arguments to.
 * @returns {Promise<void>} Resolves once the program is written.
 */
async function writeFakeClaude(filePath, logPath) {
  await fs.writeFile(filePath, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\\n')
if (args[0] === '--version') console.log('9.9.9 (Claude Code)')
else if (args[0] === 'plugin' && args[1] === 'list') console.log(JSON.stringify([{ id: 'usage@statumo', version: '999.0.0', scope: 'user' }]))
else if (args[0] === 'plugin' && args[1] === 'marketplace') console.log('[]')
`)

  await fs.chmod(filePath, 0o755)
}

/**
 * Write a fake extension: a manifest with no code, and a program inside it.
 * @param {string} extensionsFolder - The extensions folder.
 * @param {string} id - The extension's id, such as `openai.chatgpt`.
 * @param {string} programPath - Where the program goes, inside the extension's folder.
 * @param {(filePath: string) => Promise<unknown>} writeProgram - Writes the program.
 * @returns {Promise<void>} Resolves once the extension is written.
 */
async function writeFakeExtension(extensionsFolder, id, programPath, writeProgram) {
  /** The extension's publisher and name, and its folder. */
  const [publisher, name] = id.split('.')
  const folder = path.join(extensionsFolder, `${id}-0.0.1`)

  await fs.mkdir(path.dirname(path.join(folder, programPath)), { recursive: true })
  await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ name, publisher, version: '0.0.1', engines: { vscode: '*' } }))
  await writeProgram(path.join(folder, programPath))
}

/**
 * Run the smoke test, printing each stage as plain text, since VS Code's own output follows.
 * @returns {Promise<void>} Resolves once the test passes.
 */
async function main() {
  /** A temporary folder for the fake programs, the profiles, the workspace, and VS Code's user data. */
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-host-'))

  /** The folders and logs in it. */
  const extensions = path.join(sandbox, 'extensions')
  const userData = path.join(sandbox, 'user-data')
  const claudeConfig = path.join(sandbox, 'claude')
  const codexHome = path.join(sandbox, 'codex')
  const workspace = path.join(sandbox, 'workspace')
  const codexLog = path.join(sandbox, 'codex-requests.jsonl')
  const claudeLog = path.join(sandbox, 'claude-runs.jsonl')

  /** The folder Codex's program goes in on this platform. */
  const codexPlatform = `${{ darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]}-${{ arm64: 'aarch64', x64: 'x86_64' }[process.arch]}`

  try {
    console.log('Writing the fake Claude Code and Codex extensions')

    for (const folder of [extensions, path.join(userData, 'User'), claudeConfig, codexHome, workspace]) await fs.mkdir(folder, { recursive: true })

    await writeFakeExtension(extensions, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => writeFakeCodex(filePath, {
      answers: { 'account/rateLimits/read': rateLimitsAnswer, '*': { result: { outcome: 'reset' } } },
      logPath: codexLog,
    }))

    await writeFakeExtension(extensions, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, claudeLog))

    // The settings name the test profiles too, in case the login shell sets CLAUDE_CONFIG_DIR or CODEX_HOME.
    await fs.writeFile(path.join(userData, 'User', 'settings.json'), JSON.stringify({
      'statumo.claude.configDirectory': claudeConfig,
      'statumo.codex.homeDirectory': codexHome,
    }))

    console.log('Starting VS Code with the smoke test')

    // A terminal inside VS Code inherits this, which would start VS Code's Electron as plain Node.
    delete process.env.ELECTRON_RUN_AS_NODE

    await runTests({
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(import.meta.dirname, 'suite.js'),
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--user-data-dir', userData, '--extensions-dir', extensions],
      extensionTestsEnv: {
        CLAUDE_CONFIG_DIR: claudeConfig,
        CODEX_HOME: codexHome,
        STATUMO_SMOKE_CODEX_LOG: codexLog,
        STATUMO_SMOKE_CLAUDE_LOG: claudeLog,
      },
    })
  } finally {
    await fs.rm(sandbox, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
