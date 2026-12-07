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
 * The icon id of a compact ring at a given step.
 * @param {RingKind} kind - Which ring.
 * @param {number} step - The ring step.
 * @returns {string} The contributed icon id.
 */
function compactRingIconId(kind, step) {
  return `statumo-compact-${kind}-${step}`
}

/**
 * Draw three concentric rings in one icon cell. The inner and middle glyphs have zero advance,
 * so both draw in the same cell as the outer glyph which follows them.
 * @param {number | null} context - Context used, in percent.
 * @param {number | null} fiveHour - 5-hour limit used, in percent.
 * @param {number | null} sevenDay - Weekly limit used, in percent.
 * @returns {string} The status bar icon references.
 */
function compactRingIcon(context, fiveHour, sevenDay) {
  return `$(${compactRingIconId('cx', ringStep(context))})`
    + `$(${compactRingIconId('5h', ringStep(fiveHour))})`
    + `$(${compactRingIconId('7d', ringStep(sevenDay))})`
}

/**
 * Draw the compact icon for a plan without a 5-hour limit and with no Fable usage reported: the
 * context ring inside and the weekly ring outside, with no middle ring.
 * @param {number | null} context - Context used, in percent.
 * @param {number | null} sevenDay - Weekly limit used, in percent.
 * @returns {string} The status bar icon references.
 */
function compactWeeklyRingIcon(context, sevenDay) {
  return `$(${compactRingIconId('cx', ringStep(context))})$(${compactRingIconId('7d', ringStep(sevenDay))})`
}

/**
 * Draw Claude's compact icon for a plan without a 5-hour limit, such as Ultra: the context ring
 * inside, the weekly ring in the middle, and the Fable ring outside, in place of the separate
 * star-marked Fable ring. The compact rings carry no symbols, so the middle and outer places reuse
 * the 5-hour and weekly ring glyphs, which a font couldn't tell apart from new ones anyway.
 * @param {number | null} context - Context used, in percent.
 * @param {number | null} sevenDay - Weekly limit used, in percent.
 * @param {number | null} fable - The Fable limit used, in percent.
 * @returns {string} The status bar icon references.
 */
function compactWeeklyFableRingIcon(context, sevenDay, fable) {
  return compactRingIcon(context, sevenDay, fable)
}

/**
 * Draw the separate star-marked ring that follows Claude's compact icon when Fable usage is reported.
 * @param {number | null} percent - The Fable limit used, in percent.
 * @returns {string} The status bar icon reference.
 */
function compactFableRingIcon(percent) {
  return `$(${compactRingIconId('fb', ringStep(percent))})`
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
 * The icon ids of the Claude logo that starts the Claude Code item: one while idle, one the same size
 * while working that takes no width, so the spinner after it draws over it, and one crossed by an
 * arrow while a chat waits on the person.
 * @type {{ idle: string, working: string, waiting: string }}
 */
const claudeIconIds = { idle: 'statumo-claude', working: 'statumo-claude-working', waiting: 'statumo-claude-waiting' }

/**
 * The icon ids of the Codex logo that starts the Codex item: one while idle, one the same size
 * while working that takes no width, so the spinner after it draws over it, and one crossed by an
 * arrow while a chat waits on the person.
 * @type {{ idle: string, working: string, waiting: string }}
 */
const codexIconIds = { idle: 'statumo-codex', working: 'statumo-codex-working', waiting: 'statumo-codex-waiting' }

/** Gemini's status bar and hover glyph. */
const geminiIconIds = { idle: 'statumo-gemini' }

/**
 * VS Code's own icon that draws over a working logo. VS Code spins only a few of its own icons with
 * `~spin`, such as this one, and none an extension contributes.
 * @type {string}
 */
const spinnerIconId = 'loading'

/** The standalone chat waiting arrow, also painted over the provider logos. */
const waitingIconId = 'statumo-waiting-arrow'
export { claudeIconIds, codexIconIds, compactFableRingIcon, compactRingIcon, compactRingIconId, compactWeeklyFableRingIcon, compactWeeklyRingIcon, geminiIconIds, ringIcon, ringIconId, ringKinds, ringStep, ringSteps, spinnerIconId, symbolIconId, waitingIconId }
