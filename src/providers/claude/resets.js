/**
 * Claude limit resets.
 * @file Read the signed-in subscription's reset inventory and summarize its active grants.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseJson } from '../../files/files.js'
import { runProgram } from '../../programs.js'
import { parseRetryAfter } from '../../usage/backoff.js'
import { dateOrNull } from '../../usage/model.js'
import { programReason } from '../../usage/reasons.js'
import { readClaudeVersion } from './cli.js'

/**
 * The exit code `security` gives for a Keychain item it can't find, the low byte of `errSecItemNotFound`.
 * @type {number}
 */
const itemNotFoundExitCode = 44

/**
 * How reading the stored sign-in ended: `answered` with the token, `signedOut` when no sign-in is
 * stored, `skipped` when its token has expired, since Claude Code renews it the next time it runs, or
 * `failed` with the reason it couldn't be read.
 * @typedef {object} TokenRead
 * @property {import('../../usage/reasons.js').FetchOutcome} outcome - How the read ended.
 * @property {string} [token] - The current access token, when answered.
 * @property {import('../../usage/reasons.js').ReasonCode} [reason] - Why it failed.
 */

/**
 * Where the Keychain is read, which tests replace.
 * @typedef {object} KeychainOptions
 * @property {NodeJS.Platform} [platform] - The platform, where only `darwin` has a Keychain to read.
 * @property {string} [securityPath] - The `security` program.
 * @property {number} [timeoutMs] - How long `security` may run.
 */

/**
 * Read the OAuth token from the selected profile's secure storage: the macOS Keychain, through
 * `security` in Statumo's private folder, or `.credentials.json`. A Keychain item that isn't found
 * falls back to the file, and with no file either the account counts as signed out. A Keychain read
 * that's denied, or that runs past its deadline, also falls back to the file, and fails without one.
 * @param {import('./profile.js').ClaudeProfile} profile - The selected Claude Code profile.
 * @param {NodeJS.ProcessEnv} env - The environment of the Claude Code client.
 * @param {KeychainOptions} [keychain] - Where the Keychain is read, which tests replace.
 * @returns {Promise<TokenRead>} How the read ended, with the token when there is a current one.
 */
async function readAccessToken(profile, env, { platform = process.platform, securityPath = '/usr/bin/security', timeoutMs = 5000 } = {}) {
  /** The credential storage override used by Claude Code. */
  const storageDirectory = env.CLAUDE_SECURESTORAGE_CONFIG_DIR || env.CLAUDE_CONFIG_DIR

  /** The credential file's directory. */
  const directory = storageDirectory || profile.configDirectory

  /** The credential JSON, held only while reading the access token, and why the Keychain couldn't be read, if it couldn't. */
  let credentials
  let keychainFailure = null

  if (platform === 'darwin') {
    /** The Keychain service for this profile. */
    const suffix = storageDirectory ? `-${createHash('sha256').update(storageDirectory).digest('hex').slice(0, 8)}` : ''

    try {
      credentials = (await runProgram(securityPath, ['find-generic-password', '-s', `Claude Code-credentials${suffix}`, '-w'], { timeoutMs })).stdout
    } catch (error) {
      // Claude Code can also store its credentials in a file.
      keychainFailure = error?.kind === 'exited' ? (error.code === itemNotFoundExitCode ? null : 'unreadable') : programReason(error)
    }
  }

  if (credentials === undefined) {
    try {
      credentials = await readFile(path.join(directory, '.credentials.json'), 'utf8')
    } catch (error) {
      if (keychainFailure) return { outcome: 'failed', reason: keychainFailure }
      return error?.code === 'ENOENT' ? { outcome: 'signedOut' } : { outcome: 'failed', reason: 'unreadable' }
    }
  }

  /** The stored credentials, and the subscription sign-in among them. */
  const stored = parseJson(credentials)
  const oauth = stored?.claudeAiOauth

  if (typeof stored !== 'object' || stored === null || (oauth != null && typeof oauth !== 'object')) return { outcome: 'failed', reason: 'invalidResponse' }

  if (oauth == null || oauth.accessToken === '') return { outcome: 'signedOut' }

  if (typeof oauth.accessToken !== 'string' || !Number.isFinite(oauth.expiresAt)) return { outcome: 'failed', reason: 'invalidResponse' }

  return oauth.expiresAt > Date.now() ? { outcome: 'answered', token: oauth.accessToken } : { outcome: 'skipped' }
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
 * @property {boolean} [isKept] - Whether the grants were kept after a reset read failed.
 * @property {Date | null} [observedAt] - When the kept grants were read.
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
 * How a reset read ended, with no raw output or error text.
 * @typedef {object} ResetFetch
 * @property {import('../../usage/reasons.js').FetchOutcome} outcome - How the read ended.
 * @property {ClaudeResetGrant[] | null} [grants] - The grants when it answered, or null when the account reports none.
 * @property {import('../../usage/reasons.js').ReasonCode} [reason] - Why it failed.
 * @property {number} [retryAfterMs] - How long Anthropic asked Statumo to wait, in milliseconds, up to an hour, when it answered with a 429 and a `Retry-After` header Statumo can read.
 */

/**
 * The reason code for a request that got no answer: `timeout` past its deadline, and `unreachable`
 * when it couldn't connect.
 * @param {unknown} error - What the request threw.
 * @returns {import('../../usage/reasons.js').ReasonCode} The reason code.
 */
function requestReason(error) {
  return error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable'
}

/**
 * Read Claude's reset inventory using the same usage endpoint and client identifier as Claude Code.
 * @param {import('./profile.js').ClaudeProfile} profile - The selected profile.
 * @param {import('../../host/claude-cli.js').ClaudeCli} located - The client for the profile.
 * @param {object} [options] - How the read is made, which tests replace.
 * @param {typeof globalThis.fetch} [options.fetch] - Makes the request.
 * @param {KeychainOptions} [options.keychain] - Where the Keychain is read.
 * @param {(version: string) => void} [options.onVersion] - Told the Claude Code version once it's read, so Statumo can save it.
 * @returns {Promise<ResetFetch>} How the read ended, with the grants when it answered.
 */
async function fetchClaudeResetGrants(profile, { cli, env }, { fetch = globalThis.fetch, keychain, onVersion = () => {} } = {}) {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_BASE_URL ||
    env.CLAUDE_CODE_CUSTOM_OAUTH_URL || env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY) return { outcome: 'answered', grants: null }

  /** The access token, or why there's none to send. */
  const signIn = await readAccessToken(profile, env, keychain)

  if (signIn.outcome !== 'answered') return signIn

  /** The release identifies the client version whose reset response we expect. */
  let version

  try {
    version = await readClaudeVersion(cli, env)
  } catch (error) {
    return { outcome: 'failed', reason: programReason(error) }
  }

  // The client started and answered with a banner Statumo doesn't recognize.
  if (!version) return { outcome: 'failed', reason: 'invalidResponse' }

  onVersion(version)

  /** Anthropic's usage response, with the reset inventory requested. */
  let response

  try {
    response = await fetch('https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1', {
      headers: { Authorization: `Bearer ${signIn.token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': `claude-cli/${version} (external, cli)` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    return { outcome: 'failed', reason: requestReason(error) }
  }

  if (response.status === 401 || response.status === 403) return { outcome: 'signedOut' }

  if (response.status === 429) {
    /** How long Anthropic asked Statumo to wait, when it said. */
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), new Date())

    return { outcome: 'failed', reason: 'unreachable', ...(retryAfterMs !== null && { retryAfterMs }) }
  }

  if (response.status >= 500) return { outcome: 'failed', reason: 'unreachable' }

  if (!response.ok) return { outcome: 'failed', reason: 'refused' }

  /** The answer's body. */
  let body

  try {
    body = JSON.parse(await response.text())
  } catch (error) {
    return { outcome: 'failed', reason: error instanceof SyntaxError ? 'invalidResponse' : requestReason(error) }
  }

  return typeof body === 'object' && body !== null && !Array.isArray(body) ? { outcome: 'answered', grants: parseResetGrants(body.cedar_ember) } : { outcome: 'failed', reason: 'invalidResponse' }
}

export { fetchClaudeResetGrants, parseResetGrants, readAccessToken, summarizeResetGrants }
