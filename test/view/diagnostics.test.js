/**
 * Diagnostics report tests.
 * @file Check that the diagnostics report lists each provider's readings and inputs, the program versions beside the newest checked ones, the Usage mod's state and the recovery steps, and keeps out anything that isn't on its allowlist.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDiagnosticsReport, isNewerVersion, parseVersionOutput, recoveryStep } from '../../src/view/diagnostics.js'

/**
 * When the report is made.
 * @type {Date}
 */
const now = new Date('2026-12-11T10:00:00.000Z')

/**
 * Build an input's state.
 * @param {string} id - The input's name.
 * @param {object} [fields] - Fields to replace.
 * @returns {import('../../src/usage/sources.js').SourceState} The state.
 */
function source(id, fields = {}) {
  return { id, attemptedAt: new Date('2026-12-11T09:59:00.000Z'), durationMs: 12.4, succeededAt: new Date('2026-12-11T09:59:00.000Z'), readingAt: new Date('2026-12-11T09:59:00.000Z'), reason: null, ...fields }
}

/**
 * Build what a report is built from, with every provider on and no usage.
 * @param {Partial<import('../../src/view/diagnostics.js').ReportInput>} [overrides] - Fields to replace.
 * @returns {import('../../src/view/diagnostics.js').ReportInput} The input.
 */
function reportInput(overrides = {}) {
  return {
    now,
    statumoVersion: '0.1.0',
    vscodeVersion: '1.148.0',
    appName: 'Visual Studio Code',
    platform: 'darwin',
    arch: 'arm64',
    remoteName: null,
    lastPass: { startedAt: new Date('2026-12-11T09:59:58.000Z'), durationMs: 8 },
    programs: [],
    providers: [],
    ...overrides,
  }
}

/**
 * Give one provider's part of a report.
 * @param {string} report - The report.
 * @param {string} name - The provider's name.
 * @returns {string} Its part, up to the next provider's.
 */
function part(report, name) {
  return report.split(`\n## ${name}\n`)[1]?.split('\n## ')[0] ?? ''
}

test('lists a provider with no usage, each of its inputs, and the time each took', () => {
  /** The report. */
  const report = buildDiagnosticsReport(reportInput({
    providers: [{ id: 'codex', name: 'Codex', enabled: true, usage: null, sources: [source('read'), source('logs', { reason: 'unreadable', readingAt: null })] }],
  }))

  /** Codex's part. */
  const codex = part(report, 'Codex')

  assert.match(report, /^# Statumo Integration Diagnostics\n/)
  assert.match(report, /\| Statumo \| 0\.1\.0 \|/)
  assert.match(report, /\| VS Code \| 1\.148\.0 \(Visual Studio Code\) \|/)
  assert.match(report, /\| Last refresh \| 2026-12-11T09:59:58Z, took 8 ms \|/)
  assert.match(codex, /The item has no usage to show\./)
  assert.match(codex, /\| `read` \| The whole read \| Yes \| 2026-12-11T09:59:00Z \| 12 ms \|/)
  assert.match(codex, /\| `logs` \| Codex session logs \| No \| .* \| — \| unreadable \| — \|/)
})

test('says when the signed-in account last changed, by its time alone', () => {
  /** The report, with a change on Claude's account input and none for Codex. */
  const report = buildDiagnosticsReport(reportInput({
    providers: [
      { id: 'claude', name: 'Claude Code', enabled: true, usage: null, sources: [source('account', { signInChangedAt: new Date('2026-12-11T09:40:00.000Z') })] },
      { id: 'codex', name: 'Codex', enabled: true, usage: null, sources: [source('auth')] },
    ],
  }))

  assert.match(part(report, 'Claude Code'), /The signed-in account changed at 2026-12-11T09:40:00Z, so readings that name no account from before then are left out\./)
  assert.doesNotMatch(part(report, 'Codex'), /signed-in account changed/)
})

test('names where each reading came from, and marks kept, run out, inferred and estimated readings', () => {
  /** When the readings were observed. */
  const observedAt = new Date('2026-12-11T08:00:00.000Z')

  /** Usage with one reading of each kind. */
  const usage = {
    session: { title: 'Secret title', cwd: '/secret/folder', context: { tokens: 1, window: 2, percent: 50, source: 'terminal', observedAt, isTokenCountEstimated: true }, updatedAt: observedAt },
    limits: {
      fiveHour: { percentUsed: 40, resetsAt: new Date('2026-12-11T09:00:00.000Z'), observedAt, source: 'mod', isKept: true },
      sevenDay: { percentUsed: 100, resetsAt: null, observedAt, source: 'transcript', isInferred: true },
      sevenDayFable: null,
    },
    plan: null,
    access: null,
  }

  /** Claude's part. */
  const claude = part(buildDiagnosticsReport(reportInput({ providers: [{ id: 'claude', name: 'Claude Code', enabled: true, usage, sources: [] }] })), 'Claude Code')

  assert.match(claude, /The item has usage to show\./)
  assert.match(claude, /\| 5-hour limit \| Usage mod \| 2026-12-11T08:00:00Z \| kept after a failure, ran out \|/)
  assert.match(claude, /\| Weekly limit \| Transcript \| 2026-12-11T08:00:00Z \| inferred \|/)
  assert.match(claude, /\| Weekly Fable limit \| Not reported \| — \|/)
  assert.match(claude, /\| Context \| Status-line readings \| 2026-12-11T08:00:00Z \| token count estimated \|/)
  assert.doesNotMatch(claude, /Secret title|secret\/folder/)
})

test('shows a switched-off input as off with no reason or recovery step, and names the switch for one that keeps failing', () => {
  /** The next attempt after failures. */
  const nextAttemptAt = new Date('2026-12-11T10:20:00.000Z')

  /** Claude's part. */
  const claude = part(buildDiagnosticsReport(reportInput({
    providers: [{
      id: 'claude',
      name: 'Claude Code',
      enabled: true,
      usage: null,
      sources: [source('usageFetch', { reason: 'timeout', isOff: true }), source('usageResets', { reason: 'refused', nextAttemptAt })],
    }],
  })), 'Claude Code')

  assert.match(claude, /\| `usageFetch` \| `claude -p \/usage` \| Off \| .* \| — \| — \|/)
  assert.match(claude, /\| `usageResets` \| Reset request to Anthropic \| No \| .* \| refused \| 2026-12-11T10:20:00Z \|/)
  assert.match(claude, /- `usageResets`: If it keeps failing, set `statumo\.claude\.fetchAvailableUsageResets` to `false`/)
  assert.doesNotMatch(claude, /usageRefreshMinutes/)
})

test('gives a recovery step for each failure Statumo can explain', () => {
  assert.match(recoveryStep('gemini', source('cli', { reason: 'notFound' })), /statumo\.gemini\.executablePathOverride/)
  assert.match(recoveryStep('claude', source('limits', { reason: 'unsupportedVersion' })), /Update Claude Code to 2\.1\.326 or later/)
  assert.match(recoveryStep('claude', source('limits', { reason: 'newerFormat' })), /Install or Update the Usage Mod/)
  assert.doesNotMatch(recoveryStep('codex', source('sharedStatus', { reason: 'newerFormat' })), /Usage Mod/)
  assert.match(recoveryStep('claude', source('sessions', { reason: 'olderFormat' })), /Restart the Claude Code sessions/)
  assert.match(recoveryStep('codex', source('appServerLimits', { reason: 'invalidResponse' })), /Report an issue with this report\. If it keeps failing, set `statumo\.codex\.fetchLimitsFromAppServer` to `false`/)
  assert.equal(recoveryStep('claude', source('limits')), null)
  assert.equal(recoveryStep('claude', source('usageFetch', { reason: 'timeout', isOff: true })), null)
})

test('shows each program\'s version beside the newest one checked, and says when it\'s newer or too old', () => {
  /** The report. */
  const report = buildDiagnosticsReport(reportInput({
    programs: [
      { toolId: 'claude', version: '2.1.340', reason: null },
      { toolId: 'codex', version: '0.176.0', reason: null },
      { toolId: 'gemini', version: '1.5.20', reason: null },
    ],
    providers: [{ id: 'gemini', name: 'Gemini', enabled: true, usage: null, sources: [] }],
  }))

  assert.match(report, /\| Claude Code \| 2\.1\.340 \| 2\.1\.333 \| Newer than Statumo was checked with \|/)
  assert.match(report, /\| Codex CLI \| 0\.176\.0 \| 0\.176\.0-alpha\.10 \| Newer than Statumo was checked with \|/)
  assert.match(report, /\| Antigravity CLI \| 1\.5\.20 \| 1\.5\.25 \| Older than the 1\.5\.22 Statumo needs \|/)
  assert.match(part(report, 'Gemini'), /- Update Antigravity CLI to 1\.5\.22 or later\./)
  assert.equal(isNewerVersion('2.1.333', '2.1.333'), false)
  assert.equal(isNewerVersion('0.174.0-alpha.18', '0.174.0-alpha.17'), false)
})

test('keeps only versions and known reason codes, and nothing else a program or file gave', () => {
  /** A report whose inputs carry text that isn't a version or a reason code. */
  const report = buildDiagnosticsReport(reportInput({
    appName: 'Code <script>/Users/secret</script>',
    remoteName: 'ssh-remote+secret.example.com',
    programs: [{ toolId: 'claude', version: '/Users/secret/claude 2.1.333', reason: null }, { toolId: 'codex', version: null, reason: 'timeout' }],
    providers: [{ id: 'claude', name: 'Claude Code', enabled: true, usage: null, sources: [source('limits', { reason: 'unsupportedVersion', version: '/Users/secret' }), source('sessions', { reason: 'Error: /Users/secret' })] }],
  }))

  assert.doesNotMatch(report, /\/Users\/secret|<script>/)
  assert.match(report, /\| Claude Code \| None \| 2\.1\.333 \|/)
  assert.match(report, /\| Codex CLI \| None: timeout \|/)
  assert.match(report, /\| `limits` \| Usage mod limits file \| No \| .* \| unsupportedVersion \|/)
  assert.match(report, /\| `sessions` \| Usage mod session files \| Yes \| .* \| — \| — \|/)
  assert.equal(parseVersionOutput('codex-cli 0.174.0-alpha.17\n'), '0.174.0-alpha.17')
  assert.equal(parseVersionOutput('2.1.333 (Claude Code)'), '2.1.333')
  assert.equal(parseVersionOutput('no version here'), null)
})

test('says what the last Usage mod check found, and what to run when its folder is gone or it failed to load', () => {
  /**
   * Build Claude's part with a mod state.
   * @param {Partial<import('../../src/view/diagnostics.js').ModReport>} mod - The mod's state.
   * @returns {string} Claude's part.
   */
  const claudeWith = mod => part(buildDiagnosticsReport(reportInput({
    providers: [{ id: 'claude', name: 'Claude Code', enabled: true, usage: null, sources: [], mod: { claudeVersion: null, finished: null, attempt: null, removed: false, ...mod } }],
  })), 'Claude Code')

  /** A finished check whose marketplace folder is gone and whose mod failed to load. */
  const failing = claudeWith({
    claudeVersion: { version: '2.1.300', readAt: now },
    finished: { at: now, installed: true, loadError: true, marketplace: 'gone' },
    attempt: { at: new Date('2026-12-11T10:30:00.000Z'), reason: 'timeout' },
  })

  assert.match(failing, /- Claude Code version Statumo found: 2\.1\.300, read 2026-12-11T10:00:00Z/)
  assert.match(failing, /- Failed to load at that check: yes/)
  assert.match(failing, /- The `statumo` marketplace names a folder that’s gone/)
  assert.match(failing, /- Last check that didn’t finish: 2026-12-11T10:30:00Z, timeout/)
  assert.match(failing, /- Update Claude Code to 2\.1\.326 or later, which the Usage mod needs\./)
  assert.match(failing, /- Run \*\*Statumo: Install or Update the Usage Mod for Claude Code\*\* to point the Usage mod at this Statumo’s copy\./)

  /** A check that found the mod working, and one that found it not installed. */
  const working = claudeWith({ finished: { at: now, installed: true, loadError: false, marketplace: 'exists' } })
  const missing = claudeWith({ finished: { at: now, installed: false, loadError: false, marketplace: 'notAdded' } })
  const removed = claudeWith({ finished: { at: now, installed: false, loadError: false, marketplace: 'notAdded' }, removed: true })

  assert.match(working, /- Failed to load at that check: no/)
  assert.doesNotMatch(working, /What to try/)
  assert.match(missing, /to install the Usage mod/)
  assert.match(removed, /- Removed with \*\*Statumo: Remove the Usage Mod for Claude Code\*\*/)
  assert.doesNotMatch(removed, /What to try/)
  assert.match(claudeWith({}), /- Last check that finished: none yet/)
})

test('says a provider whose item is off is off', () => {
  /** The report. */
  const report = buildDiagnosticsReport(reportInput({ providers: [{ id: 'gemini', name: 'Gemini', enabled: false, usage: null, sources: [] }] }))

  assert.match(part(report, 'Gemini'), /Off: `statumo\.gemini\.enabled` is `false`\./)
  assert.match(report, /No provider is on\./)
})
