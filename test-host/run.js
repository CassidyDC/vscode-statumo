/**
 * Extension host smoke test runner.
 * @file Run VS Code smoke tests with isolated profiles and fake Claude Code, Codex, and Antigravity programs.
 *
 * VS Code replaces the test's PATH with the login shell's, so the fake programs ship inside fake
 * extensions, which Statumo prefers over programs on the PATH. The extensions folder holds nothing else.
 * Set `STATUMO_VSCODE_VERSION` to test on a VS Code version other than the newest stable release.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runTests } from '@vscode/test-electron'
import { rateLimitsAnswer } from '../test/support/codex-samples.js'
import { codexPlatform, writeFakeAgy, writeFakeClaude, writeFakeCodex, writeFakeExtension } from '../test/support/fake-programs.js'

/**
 * The repository's root folder.
 * @type {string}
 */
const root = path.join(import.meta.dirname, '..')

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
  const agy = path.join(sandbox, 'agy')
  const geminiLog = path.join(sandbox, 'gemini-runs.jsonl')

  try {
    console.log('Writing the fake Claude Code, Codex, and Antigravity programs')

    for (const folder of [extensions, path.join(userData, 'User'), claudeConfig, codexHome, workspace]) await fs.mkdir(folder, { recursive: true })

    await writeFakeExtension(extensions, 'openai.chatgpt', path.join('bin', codexPlatform, 'codex'), filePath => writeFakeCodex(filePath, {
      answers: { 'account/rateLimits/read': rateLimitsAnswer, '*': { result: { outcome: 'reset' } } },
      logPath: codexLog,
    }))

    await writeFakeExtension(extensions, 'anthropic.claude-code', path.join('resources', 'native-binary', 'claude'), filePath => writeFakeClaude(filePath, { logPath: claudeLog }))

    await writeFakeAgy(agy, { logPath: geminiLog })

    // The settings name the test profiles too, in case the login shell sets CLAUDE_CONFIG_DIR or CODEX_HOME.
    await fs.writeFile(path.join(userData, 'User', 'settings.json'), JSON.stringify({
      'statumo.claude.configDirectoryOverride': claudeConfig,
      'statumo.codex.homeDirectoryOverride': codexHome,
      'statumo.gemini.executablePathOverride': agy,
      'statumo.gemini.fetchQuotaAutomatically': false,
    }))

    /** The VS Code version to test on, such as `1.101.0`, or the newest stable release when unset. */
    const version = process.env.STATUMO_VSCODE_VERSION || 'stable'

    console.log(`Starting VS Code ${version} with the smoke test`)

    // A terminal inside VS Code inherits this, which would start VS Code's Electron as plain Node.
    delete process.env.ELECTRON_RUN_AS_NODE

    await runTests({
      version,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(import.meta.dirname, 'suite.js'),
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--user-data-dir', userData, '--extensions-dir', extensions],
      extensionTestsEnv: {
        CLAUDE_CONFIG_DIR: claudeConfig,
        CODEX_HOME: codexHome,
        STATUMO_SMOKE_CODEX_LOG: codexLog,
        STATUMO_SMOKE_CLAUDE_LOG: claudeLog,
        STATUMO_SMOKE_GEMINI_LOG: geminiLog,
        STATUMO_SMOKE_PROGRAM_FOLDER: path.join(await fs.realpath(userData), 'User', 'globalStorage', 'jacobcassidy.statumo', 'run'),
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
