/**
 * Claude Code command line lookup.
 * @file Find the Claude Code command line and the environment to run it in, pointed at the Claude config folder Statumo reads.
 */

import * as vscode from 'vscode'
import { readSettings } from '../settings.js'
import { findClaudeCli } from './cli.js'

/**
 * The Claude Code extension's id.
 * @type {string}
 */
const claudeExtensionId = 'anthropic.claude-code'

/**
 * A Claude Code command line, and the environment to run it in.
 * @typedef {object} ClaudeCli
 * @property {string} cli - The command line to run.
 * @property {NodeJS.ProcessEnv} env - The environment to run it in.
 */

/**
 * The environment to run Claude Code in: VS Code's own, pointed at the Claude config folder set in
 * Statumo's settings when there is one, so Claude Code reads and writes where Statumo reads from.
 * @returns {NodeJS.ProcessEnv} The environment.
 */
function claudeEnv() {
  /** Whether Statumo's settings name a Claude config folder. */
  const isSet = String(vscode.workspace.getConfiguration('statumo').get('claude.configDirectory', '') ?? '').trim() !== ''
  return isSet ? { ...process.env, CLAUDE_CONFIG_DIR: readSettings().claudeDirectory } : { ...process.env }
}

/**
 * Find Claude Code's command line: the one the Claude Code extension ships, or `claude` on the PATH.
 * @returns {Promise<ClaudeCli | null>} The command line and its environment, or null when there's none.
 */
async function locateClaudeCli() {
  /** The environment to run Claude Code in, and its command line. */
  const env = claudeEnv()
  const cli = await findClaudeCli({ extensionPath: vscode.extensions.getExtension(claudeExtensionId)?.extensionPath, env })
  return cli ? { cli, env } : null
}

export { locateClaudeCli }
