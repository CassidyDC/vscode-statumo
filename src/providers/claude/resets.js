/**
 * Claude limit resets.
 * @file Read the signed-in subscription's reset inventory and summarize its active grants.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runProgram } from '../../programs.js'
import { dateOrNull } from '../../usage/model.js'
import { readClaudeVersion } from './cli.js'

/**
 * Read the OAuth token from the selected profile's secure storage: the macOS Keychain, through
 * `security` in Statumo's private folder, or `.credentials.json`.
 * @param {import('./profile.js').ClaudeProfile} profile - The selected Claude Code profile.
 * @param {NodeJS.ProcessEnv} env - The environment of the Claude Code client.
 * @param {object} [keychain] - Where the Keychain is read, which tests replace.
 * @param {NodeJS.Platform} [keychain.platform] - The platform, where only `darwin` has a Keychain to read.
 * @param {string} [keychain.securityPath] - The `security` program.
 * @param {number} [keychain.timeoutMs] - How long `security` may run.
 * @returns {Promise<string | null>} The current access token, when available.
 */
async function readAccessToken(profile, env, { platform = process.platform, securityPath = '/usr/bin/security', timeoutMs = 5000 } = {}) {
  /** The credential storage override used by Claude Code. */
  const storageDirectory = env.CLAUDE_SECURESTORAGE_CONFIG_DIR || env.CLAUDE_CONFIG_DIR

  /** The credential file's directory. */
  const directory = storageDirectory || profile.configDirectory

  /** The credential JSON, held only while reading the access token. */
  let credentials

  if (platform === 'darwin') {
    /** The Keychain service for this profile. */
    const suffix = storageDirectory ? `-${createHash('sha256').update(storageDirectory).digest('hex').slice(0, 8)}` : ''

    try {
      credentials = (await runProgram(securityPath, ['find-generic-password', '-s', `Claude Code-credentials${suffix}`, '-w'], { timeoutMs })).stdout
    } catch {
      // Claude Code can also store its credentials in a file.
    }
  }

  try {
    credentials ??= await readFile(path.join(directory, '.credentials.json'), 'utf8')

    /** The stored subscription sign-in. */
    const oauth = JSON.parse(credentials).claudeAiOauth
    return typeof oauth?.accessToken === 'string' && oauth.accessToken && oauth.expiresAt > Date.now() ? oauth.accessToken : null
  } catch {
    return null
  }
}

/**
 * One grant from a Claude account's reset inventory.
 * @typedef {object} ClaudeResetGrant
 * @property {number} count - The remaining resets in this grant.
 * @property {Date | null} startsAt - When the grant becomes available.
 * @property {Date | null} expiresAt - When the grant expires.
 */

/**
 * The Claude reset inventory as shown in the hover.
 * @typedef {object} ClaudeResets
 * @property {number} availableCount - Total remaining resets from active grants.
 * @property {Date | null} expiresAt - The soonest expiry among the active grants.
 */

/**
 * Parse the grants from Claude's usage response.
 * @param {any} program - The response's limit reset program.
 * @returns {ClaudeResetGrant[] | null} The grants, or null when the program wasn't reported for this account.
 */
function parseResetGrants(program) {
  if (program?.eligible !== true || !Array.isArray(program.grants)) return null

  return program.grants.flatMap(grant => {
    if (grant?.paused !== false || !Number.isSafeInteger(grant.resets_left) || grant.resets_left <= 0) return []

    /** The grant's availability dates. */
    const startsAt = dateOrNull(grant.starts_at)
    const expiresAt = dateOrNull(grant.ends_at)

    if ((grant.starts_at != null && !startsAt) || (grant.ends_at != null && !expiresAt)) return []

    return [{ count: grant.resets_left, startsAt, expiresAt }]
  })
}

/**
 * Sum the active grants and find which expires next.
 * @param {ClaudeResetGrant[]} grants - The account's grants.
 * @param {Date} now - The current time.
 * @returns {ClaudeResets} The current reset summary.
 */
function summarizeResetGrants(grants, now) {
  /** The count and earliest expiry found so far. */
  let availableCount = 0
  let expiresAt = null

  for (const grant of grants) {
    if ((grant.startsAt && grant.startsAt > now) || (grant.expiresAt && grant.expiresAt <= now)) continue

    availableCount += grant.count
    if (grant.expiresAt && (!expiresAt || grant.expiresAt < expiresAt)) expiresAt = grant.expiresAt
  }

  return { availableCount, expiresAt }
}

/**
 * Read Claude's reset inventory using the same usage endpoint and client identifier as Claude Code.
 * @param {import('./profile.js').ClaudeProfile} profile - The selected profile.
 * @param {import('../../host/claude-cli.js').ClaudeCli} located - The client for the profile.
 * @returns {Promise<ClaudeResetGrant[] | null>} The grants, or null when the read is unavailable.
 */
async function fetchClaudeResetGrants(profile, { cli, env }) {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_BASE_URL ||
    env.CLAUDE_CODE_CUSTOM_OAUTH_URL || env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY) return null

  try {
    /** The access token and release of the Claude Code client. */
    const token = await readAccessToken(profile, env)

    if (!token) return null

    /** The release identifies the client version whose reset response we expect. */
    const version = await readClaudeVersion(cli, env)

    if (!version) return null

    /** Anthropic's usage response, with the reset inventory requested. */
    const response = await fetch('https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1', {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': `claude-cli/${version} (external, cli)` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    return response.ok ? parseResetGrants((await response.json()).cedar_ember) : null
  } catch {
    return null
  }
}

export { fetchClaudeResetGrants, parseResetGrants, readAccessToken, summarizeResetGrants }
