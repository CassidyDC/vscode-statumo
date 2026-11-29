/**
 * Progress ring icons.
 * @file Name the ring icons the icon font draws and pick the one that matches a percent.
 */

/**
 * How many percent each ring icon covers; the font has one icon per step from 0 to 100.
 * @type {number}
 */
const ringStepPercent = 5

/**
 * The ring kinds, each with the icon id part, the symbol drawn inside, a description, and the
 * digit-free name its symbol's icon id uses, since hovers drop icon classes with digits in them.
 * @type {Array<{ kind: RingKind, symbol: 'layers' | 'clock' | 'calendar' | 'star', description: string, name: string }>}
 */
const ringKinds = [
  { kind: 'cx', symbol: 'layers', description: 'Context ring', name: 'context' },
  { kind: '5h', symbol: 'clock', description: '5-hour limit ring', name: 'five-hour' },
  { kind: '7d', symbol: 'calendar', description: '7-day limit ring', name: 'weekly' },
  { kind: 'fb', symbol: 'star', description: 'Weekly Fable limit ring', name: 'fable' },
]

/**
 * Which ring an icon belongs to.
 * @typedef {'cx' | '5h' | '7d' | 'fb'} RingKind
 */

/**
 * Every ring step the font draws, from empty to full.
 * @type {number[]}
 */
const ringSteps = Array.from({ length: 100 / ringStepPercent + 1 }, (_, index) => index * ringStepPercent)

/**
 * Round a percent to the nearest ring step, keeping any nonzero value off the empty ring and anything short of 100 off the full one.
 * @param {number | null} percent - The percent to show, or null when unknown.
 * @returns {number} The ring step.
 */
function ringStep(percent) {
  if (percent === null || !(percent > 0)) return 0
  if (percent >= 100) return 100

  /** The nearest step, before keeping it off empty and full. */
  const step = Math.round(percent / ringStepPercent) * ringStepPercent
  return Math.max(ringStepPercent, Math.min(100 - ringStepPercent, step))
}

/**
 * The icon id of a ring at a given step.
 * @param {RingKind} kind - Which ring.
 * @param {number} step - The ring step.
 * @returns {string} The icon id, such as `statumo-5h-85`.
 */
function ringIconId(kind, step) {
  return `statumo-${kind}-${step}`
}

/**
 * The status bar text that draws a ring for a percent.
 * @param {RingKind} kind - Which ring.
 * @param {number | null} percent - The percent to show, or null for an empty ring.
 * @returns {string} The icon reference, such as `$(statumo-5h-85)`.
 */
function ringIcon(kind, percent) {
  return `$(${ringIconId(kind, ringStep(percent))})`
}

/**
 * The icon id of a ring kind's symbol drawn alone, without its ring. It has no digits, so a hover
 * keeps it.
 * @param {RingKind} kind - Which ring.
 * @returns {string} The icon id, such as `statumo-five-hour-symbol`.
 */
function symbolIconId(kind) {
  return `statumo-${ringKinds.find(ring => ring.kind === kind).name}-symbol`
}

/**
 * How many frames the arc around the Claude logo turns through in one full turn while a session works.
 * @type {number}
 */
const claudeSpinFrames = 12

/**
 * The icon ids of the Claude logo that starts the Claude Code item: still while idle, and while working,
 * one per frame of an arc that turns around it, starting at 12 o'clock.
 * @type {{ idle: string, working: string[] }}
 */
const claudeIconIds = {
  idle: 'statumo-claude',
  working: Array.from({ length: claudeSpinFrames }, (_, index) => `statumo-claude-spin-${index}`),
}

/**
 * How many frames the Codex logo turns through while a session works, each a thirty-sixth of a turn on.
 * Its six petals repeat every sixth of a turn, so these frames loop.
 * @type {number}
 */
const codexSpinFrames = 6

/**
 * The icon ids of the Codex logo that starts the Codex item: still while idle, and while working, one per frame of its turn.
 * @type {{ idle: string, working: string[] }}
 */
const codexIconIds = {
  idle: 'statumo-codex',
  working: Array.from({ length: codexSpinFrames }, (_, index) => `statumo-codex-spin-${index}`),
}
export { claudeIconIds, codexIconIds, ringIcon, ringIconId, ringKinds, ringStep, ringSteps, symbolIconId }
