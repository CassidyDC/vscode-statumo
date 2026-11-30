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
  assert.match(view.tooltip, /^<table><tr><td><h2><span class="codicon codicon-statumo-claude"><\/span>\u00a0Claude Code Usage<\/h2>/)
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
  assert.equal(view.level, 'error')
  assert.equal(view.label, 'Claude Code no context yet, 5-hour limit 10% used, weekly limit 20% used, weekly Fable limit 92% used')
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

test('collapses to the idle logo with no warning color until the limit resets, and names the limit and day', () => {
  /** When the 5-hour window resets. */
  const resetsAt = new Date(2026, 10, 22, 14, 30)

  /** When the weekly window resets, two days later. */
  const weeklyResetsAt = new Date(2026, 10, 24, 15, 0)

  /** The collapsed view of a working session at its limit. */
  const view = buildItemView({ id: 'claude', label: 'Claude', name: 'Claude Code', icons: { idle: 'statumo-claude', working: 'statumo-claude-working' } }, {
    session: { title: null, cwd: '/work/project', context: null, activity: 'working', updatedAt: now },
    limits: { fiveHour: { percentUsed: 100, resetsAt }, sevenDay: null },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }, thresholds, now, { collapsed: { until: resetsAt, window: 'fiveHour' } })

  /** The collapsed view of an item waiting on its weekly limit. */
  const weekly = buildItemView({ id: 'codex', label: 'Codex', name: 'Codex' }, {
    session: null,
    limits: { fiveHour: { percentUsed: 40, resetsAt }, sevenDay: { percentUsed: 100, resetsAt: weeklyResetsAt } },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }, thresholds, now, { collapsed: { until: weeklyResetsAt, window: 'sevenDay' } })

  assert.equal(view.text, '$(statumo-claude)')
  assert.equal(view.isWorking, false)
  assert.equal(view.level, null)
  assert.equal(view.label, 'Claude Code usage hidden until its 5-hour limit resets today at 2:30 PM')
  assert.match(view.tooltip, /Show again/)
  assert.equal(weekly.label, 'Codex usage hidden until its weekly limit resets Nov 24 at 3:00 PM')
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
