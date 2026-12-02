/**
 * Claude Code command line lookup.
 * @file Find the Claude Code command line and the environment to run it in, pointed at the Claude profile Statumo reads.
 */

import * as vscode from 'vscode'
import { claudeEnv, findClaudeCli } from '../providers/claude/cli.js'
import { readSettings } from '../settings.js'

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
 * Find Claude Code's command line: the one the Claude Code extension ships, or `claude` on the PATH.
 * @param {import('../settings.js').Settings} [settings] - The settings whose Claude profile the command line runs with.
 * @returns {Promise<ClaudeCli | null>} The command line and its environment, or null when there's none.
 */
async function locateClaudeCli(settings = readSettings()) {
  /** The environment to run Claude Code in, and its command line. */
  const env = claudeEnv(settings.claudeProfile)
  const cli = await findClaudeCli({ extensionPath: vscode.extensions.getExtension(claudeExtensionId)?.extensionPath, env })
  return cli ? { cli, env } : null
}

export { locateClaudeCli }
