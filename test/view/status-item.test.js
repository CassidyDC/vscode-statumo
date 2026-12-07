/**
 * Status bar item tests.
 * @file Check that a status bar item assigns only what changed, animates only while shown and working, and compacts with an error foreground and expands when the limit clears, with a fake VS Code API.
 */

import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createStatusItem } from '../../src/view/status-item.js'
import { reset, statusBarItems } from '../support/fake-vscode.js'

/**
 * A fixed current time for every test.
 * @type {Date}
 */
const now = new Date(2026, 10, 22, 10, 0)

/**
 * The Claude Code tool, with its logo.
 * @type {object}
 */
const tool = { id: 'claude', label: 'Claude', name: 'Claude Code', icons: { idle: 'statumo-claude', working: 'statumo-claude-working', waiting: 'statumo-claude-waiting' } }

/**
 * Settings with the Claude Code item on.
 * @type {object}
 */
const settings = { warningThreshold: 25, errorThreshold: 10, timeFormat: '12h', highlightWaitingChats: true, tools: { claude: { enabled: true, clickCommand: 'claude-vscode.focus' } } }

/**
 * Build Claude Code usage with a session.
 * @param {'working' | 'idle'} activity - The session's activity.
 * @param {number} [fiveHourUsed] - How much of the 5-hour limit is used.
 * @param {string | null} [waiting] - What the session's one process waits for.
 * @returns {object} The usage.
 */
function usageFor(activity, fiveHourUsed = 30, waiting = null) {
  return {
    session: { title: 'Chat', cwd: '/work/project', context: { tokens: 1000, window: 200_000, percent: 1 }, activity, statuses: [{ waiting, statusAt: now }], updatedAt: now },
    limits: { fiveHour: { percentUsed: fiveHourUsed, resetsAt: new Date(2026, 10, 22, 14, 30) }, sevenDay: null },
    limitsUpdatedAt: now,
    plan: null,
    access: null,
  }
}

beforeEach(() => reset())

test('assigns nothing when the same view is rendered again', () => {
  /** The item under test, and the fake VS Code item behind it. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  item.render(usageFor('idle'), settings, now)

  /** What the first render assigned. */
  const firstLog = fake.log.length

  assert.deepEqual(fake.log.map(entry => entry[0]), ['name', 'command', 'text', 'tooltip', 'backgroundColor', 'color', 'accessibilityInformation', 'show'])

  item.render(usageFor('idle'), settings, now)

  assert.equal(fake.log.length, firstLog)

  item.render(usageFor('idle', 95), settings, now)

  assert.deepEqual(fake.log.slice(firstLog).map(entry => entry[0]), ['text', 'tooltip', 'backgroundColor', 'color', 'accessibilityInformation'])
})

test('animates only while it is shown and its session is working', () => {
  /** The item under test. */
  const item = createStatusItem(tool, 0)

  assert.equal(item.isAnimating(), false)

  item.render(usageFor('working'), settings, now)

  assert.equal(item.isAnimating(), true)
  assert.match(statusBarItems[0].text, /^\$\(statumo-claude-working\)\$\(loading~spin\)/)

  item.hide()

  assert.equal(item.isAnimating(), false)

  item.render(usageFor('idle'), settings, now)

  assert.equal(item.isAnimating(), false)
})

test('renders all provider label options in both layouts while keeping the full usage breakdown', () => {
  /** The item and a reading with distinct values for every ring, including Fable. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems
  const usage = usageFor('idle')

  usage.limits.sevenDay = { percentUsed: 57, resetsAt: null }
  usage.limits.sevenDayFable = { percentUsed: 80, resetsAt: null }

  /** The expected provider labels and usage text for both layouts. */
  const labels = { icon: '$(statumo-claude)', text: 'Claude', iconAndText: '$(statumo-claude) Claude' }

  /** The expected usage text for each layout. */
  const layouts = {
    standard: '$(statumo-cx-5) 1% $(statumo-5h-30) 30% $(statumo-7d-55) 57% $(statumo-fb-80) 80%',
    compact: '$(statumo-compact-cx-5)$(statumo-compact-5h-30)$(statumo-compact-7d-55) $(statumo-compact-fb-80)',
  }

  for (const [statusBarLayout, rings] of Object.entries(layouts)) {
    for (const [statusBarLabel, label] of Object.entries(labels)) {
      item.render(usage, { ...settings, tools: { claude: { ...settings.tools.claude, statusBarLayout, statusBarLabel } } }, now)

      assert.equal(fake.text, [label, rings].join(' '))
      assert.equal(fake.backgroundColor.id, 'statusBarItem.warningBackground')
      assert.match(fake.tooltip.value, /Weekly Fable Limit/i)
      assert.equal(fake.accessibilityInformation.label, 'Claude Code idle, context 1% used, 5-hour limit 30% used, weekly limit 57% used, weekly Fable limit 80% used')
    }
  }
})

test('moves the weekly ring to the middle and the Fable ring outside in the compact icon when the plan has no 5-hour limit', () => {
  /** The compact Claude item, its settings, and a reading on a plan without a 5-hour window. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems
  const compactSettings = { ...settings, tools: { claude: { ...settings.tools.claude, statusBarLayout: 'compact' } } }
  const usage = usageFor('idle')

  usage.limits = { fiveHour: null, sevenDay: { percentUsed: 57, resetsAt: null }, sevenDayFable: { percentUsed: 80, resetsAt: null }, noFiveHour: true }
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, '$(statumo-claude)\u2002$(statumo-compact-cx-5)$(statumo-compact-5h-55)$(statumo-compact-7d-80)', 'the middle and outer glyphs draw the weekly and Fable rings')
  assert.doesNotMatch(fake.text, /compact-fb/)
  assert.equal(fake.accessibilityInformation.label, 'Claude Code idle, context 1% used, weekly limit 57% used, weekly Fable limit 80% used')

  usage.limits.sevenDayFable = null
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, '$(statumo-claude)\u2002$(statumo-compact-cx-5)$(statumo-compact-7d-55)', 'without Fable usage the weekly ring stays outside and the middle stays empty')
})

test('shows the compact Fable ring only when reported, including at zero and full usage', () => {
  /** The compact Claude item and its settings. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems
  const compactSettings = { ...settings, tools: { claude: { ...settings.tools.claude, statusBarLayout: 'compact' } } }

  /** The readings and the three-ring text shared by each case. */
  const usage = usageFor('idle')
  const label = '$(statumo-claude) $(statumo-compact-cx-5)$(statumo-compact-5h-30)$(statumo-compact-7d-0)'

  item.render(usage, compactSettings, now)
  assert.equal(fake.text, label)

  usage.limits.sevenDayFable = { percentUsed: 0, resetsAt: null }
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, `${label}\u2002$(statumo-compact-fb-0)`)

  usage.limits.sevenDayFable = { percentUsed: 100, resetsAt: new Date(2026, 10, 22, 12, 30) }
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, `${label}\u2002$(statumo-compact-fb-100)`)
  assert.equal(fake.backgroundColor.id, 'statusBarItem.warningBackground')
  assert.equal(fake.color.id, 'statusBarItem.warningForeground')
  assert.match(fake.accessibilityInformation.label, /weekly Fable limit 100% used$/)
  assert.match(fake.tooltip.value, /Weekly Fable limit.*Resets today at 12:30 PM/)
  assert.match(fake.tooltip.value, /<em><span style="color:var\(--vscode-descriptionForeground\);">Fable’s weekly limit reached\. Other Claude models are still available\.<\/span><\/em>/)

  usage.limits.fiveHour.percentUsed = 95
  item.render(usage, compactSettings, now)
  assert.equal(fake.backgroundColor.id, 'statusBarItem.errorBackground')

  usage.limits.fiveHour.percentUsed = 100
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, '$(statumo-claude) Resets 2:30 PM')
  assert.equal(fake.color.id, 'errorForeground')
  assert.match(fake.tooltip.value, /<em><span style="color:var\(--vscode-descriptionForeground\);">Fable’s weekly limit reached\. A shared limit also blocks other Claude models\.<\/span><\/em>/)

  usage.limits.fiveHour.percentUsed = 30
  item.render(usage, compactSettings, usage.limits.sevenDayFable.resetsAt)
  assert.equal(fake.backgroundColor, undefined)
  assert.doesNotMatch(fake.tooltip.value, /Fable’s weekly limit reached/)

  usage.limits.sevenDayFable = null
  item.render(usage, compactSettings, now)
  assert.equal(fake.text, label)
})

test('shows standalone chat status after a text-only label in both layouts', () => {
  /** The item and the fake VS Code item behind it. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  for (const statusBarLayout of ['standard', 'compact']) {
    /** The text-only label settings for this layout. */
    const textSettings = { ...settings, tools: { claude: { ...settings.tools.claude, statusBarLayout, statusBarLabel: 'text' } } }

    item.render(usageFor('working'), textSettings, now)
    assert.match(fake.text, /^Claude\s\$\(loading~spin\)\s\$\(statumo-(?:compact-)?cx-5\)/)
    assert.equal(item.isAnimating(), true)

    item.render(usageFor('working', 30, 'input'), textSettings, now)
    assert.match(fake.text, /^Claude\s\$\(statumo-waiting-arrow\)\s\$\(statumo-(?:compact-)?cx-5\)/)
    assert.equal(item.isAnimating(), false)

    item.render(usageFor('idle'), textSettings, now)
    assert.match(fake.text, /^Claude\s\$\(statumo-(?:compact-)?cx-5\)/)
    assert.equal(item.isAnimating(), false)
  }
})

test('keeps text-only chat status next to the name at a full limit and returns to rings after reset', () => {
  /** A compact item with a text-only label. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  /** The display preferences for that item. */
  const compactSettings = { ...settings, tools: { claude: { ...settings.tools.claude, statusBarLayout: 'compact', statusBarLabel: 'text' } } }

  item.render(usageFor('working', 100), compactSettings, now)

  assert.equal(fake.text, 'Claude $(loading~spin) Resets 2:30 PM')
  assert.equal(fake.color.id, 'errorForeground')
  assert.equal(item.isAnimating(), true)
  assert.equal(fake.accessibilityInformation.label, 'Claude Code working, 5-hour limit reached, resets today at 2:30 PM')

  item.render(usageFor('working', 100, 'approval'), compactSettings, now)

  assert.equal(fake.text, 'Claude $(statumo-waiting-arrow) Resets 2:30 PM')
  assert.equal(item.isAnimating(), false)

  item.render(usageFor('idle', 100), compactSettings, now)

  assert.equal(fake.text, 'Claude Resets 2:30 PM')

  item.render(usageFor('working', 100), compactSettings, new Date(2026, 10, 22, 14, 30))

  assert.equal(fake.text, 'Claude $(statumo-compact-cx-5)$(statumo-compact-5h-0)$(statumo-compact-7d-0)')
  assert.equal(fake.color, undefined)
  assert.equal(item.isAnimating(), false)
})

test('replaces the hover refresh link with a spinner and restores it when fetching finishes', () => {
  /** The item under test, and the fake VS Code item behind it. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  item.render(usageFor('idle'), settings, now)

  /** The original hover and assignment count. */
  const tooltip = fake.tooltip.value
  const assignments = fake.log.length

  item.setRefreshing(true)
  item.setRefreshing(true)

  assert.match(fake.tooltip.value, /<span class="codicon codicon-loading codicon-modifier-spin" title="Refreshing usage">/)
  assert.doesNotMatch(fake.tooltip.value, /command:statumo\.fetchClaudeUsage/)
  assert.deepEqual(fake.log.slice(assignments).map(entry => entry[0]), ['tooltip'])

  item.render(usageFor('idle', 40), settings, now)
  assert.match(fake.tooltip.value, /codicon-modifier-spin/)

  item.setRefreshing(false)
  item.render(usageFor('idle'), settings, now)
  assert.equal(fake.tooltip.value, tooltip)
})

test('compacts with an error foreground and expands when the limit clears', () => {
  /** The item under test, and the fake VS Code item behind it. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  item.render(usageFor('working', 95), settings, now)

  assert.equal(fake.backgroundColor.id, 'statusBarItem.errorBackground')

  item.render(usageFor('working', 100), settings, now)

  assert.equal(fake.text, '$(statumo-claude) Resets 2:30 PM')
  assert.equal(fake.backgroundColor, undefined)
  assert.equal(fake.color.id, 'errorForeground')
  assert.equal(fake.accessibilityInformation.label, 'Claude Code 5-hour limit reached, resets today at 2:30 PM')
  assert.equal(item.isAnimating(), false)

  item.render(usageFor('working', 95), settings, now)

  assert.equal(fake.backgroundColor.id, 'statusBarItem.errorBackground')
  assert.equal(fake.color.id, 'statusBarItem.errorForeground')
  assert.equal(item.isAnimating(), true)

  item.render(usageFor('idle', 100), settings, new Date(2026, 10, 22, 14, 30))

  assert.match(fake.text, /statumo-5h-0/)
  assert.equal(fake.color, undefined)
})

test('takes the waiting color while a chat waits with the accent on, keeps the colors of a low limit, and restores the foreground once the wait clears', () => {
  /** The item under test, and the fake VS Code item behind it. */
  const item = createStatusItem(tool, 0)
  const [fake] = statusBarItems

  item.render(usageFor('working'), settings, now)

  assert.equal(fake.color, undefined)

  item.render(usageFor('working', 30, 'approval'), settings, now)

  assert.match(fake.text, /^\$\(statumo-claude-waiting\)\s/)
  assert.equal(fake.color.id, 'statumo.waitingForeground')
  assert.equal(fake.backgroundColor, undefined)
  assert.equal(item.isAnimating(), false)
  assert.match(fake.accessibilityInformation.label, /^Claude Code waiting for approval,/)

  item.render(usageFor('working', 30, 'approval'), { ...settings, highlightWaitingChats: false }, now)

  assert.equal(fake.color, undefined)
  assert.match(fake.text, /^\$\(statumo-claude-waiting\)\s/)

  item.render(usageFor('working', 80, 'approval'), settings, now)

  assert.equal(fake.color.id, 'statusBarItem.warningForeground')
  assert.equal(fake.backgroundColor.id, 'statusBarItem.warningBackground')

  item.render(usageFor('working', 100, 'approval'), settings, now)

  assert.match(fake.text, /^\$\(statumo-claude-waiting\)\sResets 2:30\sPM$/)
  assert.equal(fake.color.id, 'errorForeground')

  item.render(usageFor('working', 30, 'approval'), settings, now)

  assert.equal(fake.color.id, 'statumo.waitingForeground')

  item.render(usageFor('working'), settings, now)

  assert.equal(fake.color, undefined)
  assert.match(fake.text, /^\$\(statumo-claude-working\)\$\(loading~spin\)/)
  assert.equal(item.isAnimating(), true)
})
