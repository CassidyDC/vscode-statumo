/**
 * Status bar item content tests.
 * @file Check an item's text, warning level, and screen reader label.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildItemView } from '../../src/view/item-view.js'

/**
 * A fixed current time for every test.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The default warning and error thresholds.
 * @type {{ warningThreshold: number, errorThreshold: number }}
 */
const thresholds = { warningThreshold: 25, errorThreshold: 10 }

test('starts the text with the tool name and reads each part aloud', () => {
  /** The item's content for a session and a low 5-hour window. */
  const view = buildItemView({ label: 'Claude', name: 'Claude Code' }, {
    session: { title: null, cwd: '/work/project', context: { tokens: 48_300, window: 400_000, percent: 12 }, updatedAt: now },
    limits: { fiveHour: { percentUsed: 80, resetsAt: null }, sevenDay: null },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }, thresholds, now)

  assert.equal(view.text, 'Claude $(statumo-cx-10) 12% $(statumo-5h-80) 80% $(statumo-7d-0)')
  assert.equal(view.level, 'warning')
  assert.equal(view.label, 'Claude Code context 12% used, 5-hour limit 80% used, weekly limit not reported yet')
  assert.match(view.tooltip, /^<table width="100%"><tr><td><h2><span class="codicon codicon-statumo-claude"><\/span>\u00a0Claude Usage<\/h2><\/td>/)
})

test('reads a workspace with no session as no context yet', () => {
  /** The item's content with no session or limits. */
  const view = buildItemView({ label: 'Codex', name: 'Codex' }, {
    session: null,
    limits: { fiveHour: null, sevenDay: null },
    limitsUpdatedAt: null,
    plan: null,
    access: null,
  }, thresholds, now)

  assert.equal(view.level, null)
  assert.equal(view.label, 'Codex no context yet, 5-hour limit not reported yet, weekly limit not reported yet')
})

test('adds the Fable limit to the text and label, and warns when it runs low', () => {
  /** The item's content with a nearly used-up Fable limit. */
  const view = buildItemView({ label: 'Claude', name: 'Claude Code' }, {
    session: null,
    limits: { fiveHour: { percentUsed: 10, resetsAt: null }, sevenDay: { percentUsed: 20, resetsAt: null }, sevenDayFable: { percentUsed: 92, resetsAt: null } },
    limitsUpdatedAt: now,
    fableUpdatedAt: now,
    plan: null,
    access: null,
  }, thresholds, now)

  assert.equal(view.text, 'Claude $(statumo-cx-0) $(statumo-5h-10) 10% $(statumo-7d-20) 20% $(statumo-fb-90) 92%')
  assert.equal(view.level, 'warning')
  assert.equal(view.label, 'Claude Code no context yet, 5-hour limit 10% used, weekly limit 20% used, weekly Fable limit 92% used')
})

test('leaves the 5-hour limit out of the text and label when the plan has none', () => {
  /** The item's content on a plan without a 5-hour window. */
  const view = buildItemView({ label: 'Claude', name: 'Claude Code' }, {
    session: null,
    limits: { fiveHour: null, sevenDay: { percentUsed: 20, resetsAt: null }, sevenDayFable: { percentUsed: 8, resetsAt: null }, noFiveHour: true },
    limitsUpdatedAt: now,
    fableUpdatedAt: now,
    plan: 'Ultra',
    access: 'subscription',
  }, thresholds, now)

  assert.equal(view.text, 'Claude\u2002$(statumo-cx-0)\u2002$(statumo-7d-20) 20%\u2002$(statumo-fb-10) 8%')
  assert.equal(view.label, 'Claude Code no context yet, weekly limit 20% used, weekly Fable limit 8% used')
})

test('starts with the tool logo, inside a spinner while working, and counts a quiet working session as idle', () => {
  /**
   * Build the Claude item for a session with the given activity, last written some minutes ago.
   * @param {'working' | 'idle' | null} activity - The session's activity.
   * @param {number} minutesAgo - How long ago the session was written.
   * @returns {import('../../src/view/item-view.js').ItemView} The item's content.
   */
  const viewFor = (activity, minutesAgo) => buildItemView({ label: 'Claude', name: 'Claude Code', icons: { idle: 'statumo-claude', working: 'statumo-claude-working' } }, {
    session: { title: null, cwd: '/work/project', context: null, activity, updatedAt: new Date(now.getTime() - minutesAgo * 60_000) },
    limits: { fiveHour: null, sevenDay: null },
    limitsUpdatedAt: null,
    plan: null,
    access: null,
  }, thresholds, now)

  assert.equal(viewFor('working', 1).text, '$(statumo-claude-working)$(loading~spin) $(statumo-cx-0) $(statumo-5h-0) $(statumo-7d-0)')
  assert.equal(viewFor('working', 1).isWorking, true)
  assert.equal(viewFor('working', 1).label, 'Claude Code working, no context yet, 5-hour limit not reported yet, weekly limit not reported yet')
  assert.equal(viewFor('idle', 1).text, '$(statumo-claude) $(statumo-cx-0) $(statumo-5h-0) $(statumo-7d-0)')
  assert.equal(viewFor('working', 4).text, '$(statumo-claude) $(statumo-cx-0) $(statumo-5h-0) $(statumo-7d-0)')
  assert.equal(viewFor('idle', 1).isWorking, false)
  assert.equal(viewFor('working', 4).isWorking, false)

  /** A working session that allows ten quiet minutes, read four minutes after its last write. */
  const patient = buildItemView({ label: 'Codex', name: 'Codex' }, {
    session: { title: null, cwd: '/work/project', context: null, activity: 'working', workingStaleMs: 10 * 60_000, updatedAt: new Date(now.getTime() - 4 * 60_000) },
    limits: { fiveHour: null, sevenDay: null },
    limitsUpdatedAt: null,
    plan: null,
    access: null,
  }, thresholds, now)

  assert.match(patient.label, /^Codex working,/)
  assert.equal(viewFor(null, 1).text, '$(statumo-claude) $(statumo-cx-0) $(statumo-5h-0) $(statumo-7d-0)')
})

test('compacts full limits to an idle logo and a reset label using the configured clock', () => {
  /** When the 5-hour window resets. */
  const resetsAt = new Date(2026, 10, 22, 14, 30)

  /** When the weekly window resets, tomorrow. */
  const weeklyResetsAt = new Date(2026, 10, 23, 8, 10)

  /** The collapsed view of a working session at its limit. */
  const view = buildItemView({ id: 'claude', label: 'Claude', name: 'Claude Code', icons: { idle: 'statumo-claude', working: 'statumo-claude-working' } }, {
    session: { title: null, cwd: '/work/project', context: null, activity: 'working', updatedAt: now },
    limits: { fiveHour: { percentUsed: 100, resetsAt }, sevenDay: null },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }, thresholds, now)

  /** The collapsed view of an item waiting on its weekly limit. */
  const weekly = buildItemView({ id: 'codex', label: 'Codex', name: 'Codex' }, {
    session: null,
    limits: { fiveHour: { percentUsed: 40, resetsAt }, sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }, { ...thresholds, timeFormat: '24h' }, now)

  assert.equal(view.text, '$(statumo-claude) Resets 2:30 PM')
  assert.equal(view.isWorking, false)
  assert.equal(view.level, 'error')
  assert.equal(view.label, 'Claude Code 5-hour limit reached, resets today at 2:30 PM')
  assert.match(view.tooltip, /codicon-refresh/)
  assert.doesNotMatch(view.tooltip, /Hide until reset|Show again/)
  assert.equal(weekly.text, 'Codex Resets Nov 23, 08:10')
})

test('shows an empty context ring once the chat has gone longer than the idle cut-off without activity', () => {
  /**
   * Build the Claude item for a chat at 51% last active some hours ago.
   * @param {number} hoursAgo - How long ago the chat was last active.
   * @param {number} contextIdleHours - The idle cut-off.
   * @returns {import('../../src/view/item-view.js').ItemView} The item's content.
   */
  const viewFor = (hoursAgo, contextIdleHours) => buildItemView({ label: 'Claude', name: 'Claude Code' }, {
    session: { title: 'Old chat', cwd: '/work/project', context: { tokens: 131_237, window: 258_400, percent: 50.8 }, updatedAt: new Date(now.getTime() - hoursAgo * 3_600_000) },
    limits: { fiveHour: null, sevenDay: null },
    limitsUpdatedAt: null,
    plan: null,
    access: null,
  }, { ...thresholds, contextIdleHours }, now)

  assert.match(viewFor(3, 4).text, /\$\(statumo-cx-50\)\s51%/)
  assert.match(viewFor(5, 4).text, /^Claude\s\$\(statumo-cx-0\)\s\$\(statumo-5h-0\)/)
  assert.match(viewFor(3, 4).label, /context 51% used/)
  assert.match(viewFor(5, 4).label, /^Claude Code no recent chat, /)
  assert.doesNotMatch(viewFor(5, 4).label, /no context yet/)
  assert.match(viewFor(5, 4).tooltip, /No recent chat in this workspace/)
  assert.match(viewFor(5, 4).tooltip, /Last chat 5h ago/)
  assert.match(viewFor(48, 0).text, /51%/)
  assert.match(viewFor(48, undefined).text, /51%/)
})

test('crosses the logo with the waiting arrow, reads the wait aloud, and names it in the hover', () => {
  /** The Claude tool with its logos. */
  const tool = { id: 'claude', label: 'Claude', name: 'Claude Code', icons: { idle: 'statumo-claude', working: 'statumo-claude-working', waiting: 'statumo-claude-waiting' } }

  /**
   * Build the Claude item for a chat with one process's wait.
   * @param {string | null} waiting - What the chat waits for.
   * @param {object} [fields] - Other usage fields to replace.
   * @returns {import('../../src/view/item-view.js').ItemView} The item's content.
   */
  const viewFor = (waiting, fields = {}) => buildItemView(tool, {
    session: { title: 'Chat', cwd: '/work/project', context: { tokens: 1000, window: 10_000, percent: 10 }, activity: 'working', statuses: [{ waiting, statusAt: now }], updatedAt: new Date(now.getTime() - 5 * 3_600_000) },
    limits: { fiveHour: { percentUsed: 30, resetsAt: new Date(2026, 10, 22, 14, 30) }, sevenDay: null },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
    ...fields,
  }, { ...thresholds, contextIdleHours: 4 }, now)

  /** The views while waiting for approval, an answer, or something unnamed, and once the wait clears. */
  const approval = viewFor('approval')
  const input = viewFor('input')
  const other = viewFor('other')
  const cleared = viewFor(null)

  assert.match(approval.text, /^\$\(statumo-claude-waiting\)\s\$\(statumo-cx-10\)\s10%/)
  assert.equal(approval.isWaiting, true)
  assert.equal(approval.isWorking, false)
  assert.match(approval.label, /^Claude Code waiting for approval, context 10% used,/)
  assert.match(approval.tooltip, />Chat Status<\/span><\/td><td width="12"><\/td><td><span[^>]*>Waiting for approval</)
  assert.match(approval.tooltip, /Chat Activity/)
  assert.doesNotMatch(approval.tooltip, /No recent chat/)
  assert.match(input.label, /waiting for your answer/)
  assert.match(input.tooltip, /Waiting for your answer/)
  assert.match(other.label, /waiting for you,/)
  // Once the wait clears, the turn's own heartbeat is five hours old, so the chat shows idle with no context.
  assert.match(cleared.text, /^\$\(statumo-claude\)\s\$\(statumo-cx-0\)\s/)
  assert.equal(cleared.isWaiting, false)
  assert.doesNotMatch(cleared.tooltip, /Chat Status/)

  /** The compact view of a waiting chat at its 5-hour limit. */
  const compact = viewFor('approval', { limits: { fiveHour: { percentUsed: 100, resetsAt: new Date(2026, 10, 22, 14, 30) }, sevenDay: null } })

  assert.match(compact.text, /^\$\(statumo-claude-waiting\)\sResets 2:30\sPM$/)
  assert.equal(compact.isWaiting, true)
  assert.equal(compact.label, 'Claude Code waiting for approval, 5-hour limit reached, resets today at 2:30 PM')
})
