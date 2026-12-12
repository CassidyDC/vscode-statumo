/**
 * Claude Code profile.
 * @file Resolve the Claude config folder Statumo reads and runs Claude Code with, and whether Claude Code finds it through `CLAUDE_CONFIG_DIR`.
 */

import os from 'node:os'
import path from 'node:path'
import { resolveFolder } from '../../files/paths.js'

/**
 * The Claude config folder, and how Claude Code finds it.
 *
 * With `CLAUDE_CONFIG_DIR` set, even to `~/.claude`, Claude Code keeps its global config file inside
 * the folder. Without it, the file is `~/.claude.json`, beside the default folder.
 * @typedef {object} ClaudeProfile
 * @property {string} configDirectory - The Claude config folder.
 * @property {boolean} usesConfigDirVariable - Whether Claude Code finds the folder through `CLAUDE_CONFIG_DIR`.
 */

/**
 * Resolve the Claude profile from Statumo's setting and the inherited `CLAUDE_CONFIG_DIR`. A setting
 * wins; one that names the default `~/.claude` folder means Claude Code runs without the variable.
 * @param {string | undefined} settingValue - The `statumo.claude.configDirectoryOverride` setting.
 * @param {string | undefined} environmentValue - The inherited `CLAUDE_CONFIG_DIR`.
 * @returns {ClaudeProfile} The profile.
 */
function resolveClaudeProfile(settingValue, environmentValue) {
  /** The default folder, and the setting and variable with spaces trimmed. */
  const defaultFolder = path.join(os.homedir(), '.claude')
  const setting = String(settingValue ?? '').trim()
  const environment = String(environmentValue ?? '').trim()

  if (setting) {
    /** The folder the setting names. */
    const configDirectory = resolveFolder(setting, undefined, '.claude')
    return { configDirectory, usesConfigDirVariable: configDirectory !== defaultFolder }
  }

  if (environment) return { configDirectory: resolveFolder(environment, undefined, '.claude'), usesConfigDirVariable: true }

  return { configDirectory: defaultFolder, usesConfigDirVariable: false }
}

export { resolveClaudeProfile }
