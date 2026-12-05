/**
 * Ring glyphs.
 * @file Draw the standard and compact progress ring glyphs and the symbols used in hovers.
 */

import { compactRingIconId, ringIconId, ringKinds, ringSteps, symbolIconId } from '../../src/view/rings.js'
import { collectLogoGlyphs } from './logos.js'
import { boundingCircle, fitPath, outlinePoints } from './paths.js'
import { annulus, arcBand, bar, polygon, roundedRect, strokedFigure } from './shapes.js'

/**
 * The first code point of the ring glyphs; each kind gets a block of 32.
 * @type {number}
 */
const ringCodePointBase = 0xe100

/** The first code point of the compact ring glyphs, with a block of 32 for each layer. */
const compactCodePointBase = 0xe1a0

/** The first code point of the used-arc helpers, with the same block layout as the compact rings. */
const compactHelperCodePointBase = 0xe220

/** The outline used to paint the compact Fable ring's star at full opacity. */
const compactFableStarId = 'statumo-compact-fb-star'

/** The centerline radius shared by the outer compact ring and the separate Fable ring. */
const compactOuterRadius = 7.1

/** The unused portion's opacity in the status bar's foreground color. */
const compactTrackAlpha = 0.35

/**
 * The concentric compact ring layers from inner to outer, followed by the standalone Fable ring.
 * @type {Array<{ kind: import('../../src/view/rings.js').RingKind, description: string, radius: number }>}
 */
const compactRings = [
  { kind: 'cx', description: 'context', radius: 2.6 },
  { kind: '5h', description: '5-hour limit', radius: 4.85 },
  { kind: '7d', description: 'weekly limit', radius: compactOuterRadius },
  { kind: 'fb', description: 'weekly Fable limit', radius: compactOuterRadius },
]

/**
 * One glyph to put in the font.
 * @typedef {object} Glyph
 * @property {string} id - The icon id in `contributes.icons`.
 * @property {string} description - The icon's description.
 * @property {number} codePoint - The glyph's code point.
 * @property {Buffer} svg - The glyph's SVG.
 * @property {boolean} [isOverlay] - Whether the glyph takes no width, so it draws over the icon after it.
 * @property {boolean} [isHelper] - Whether the glyph only lends its outline to another glyph's paint, so the manifest leaves it out.
 * @property {GlyphLayer | GlyphLayer[]} [paint] - Fill another glyph's outline, by icon id, with the text's color at an opacity, in place of the glyph's own outline; a list paints its layers in order, bottom first.
 */

/**
 * One layer of a glyph's paint.
 * @typedef {object} GlyphLayer
 * @property {string} outlineId - The icon id of the glyph whose outline the layer fills.
 * @property {number} alpha - The fill's opacity, from 0 to 1.
 */

/**
 * A symbol drawn inside a ring.
 * @typedef {'layers' | 'clock' | 'calendar' | 'star' | 'diamond'} SymbolName
 */

/**
 * The share of a star's outer radius its inner corners sit at.
 * @type {number}
 */
const starInnerRatio = 0.47

/**
 * Outline the diamond, a line icon on a 24-unit grid scaled into the 16-unit one: a table across
 * the top, a girdle across the middle, and lines from the table down through the girdle to the point,
 * drawn 1.65 units wide with round joins.
 * @returns {string} The path data.
 */
function diamondSymbol() {
  /**
   * Scale a point from the 24-unit grid into the 16-unit one.
   * @param {number} x - The point's x.
   * @param {number} y - The point's y.
   * @returns {[number, number]} The scaled point.
   */
  const at = (x, y) => [(x * 2) / 3, (y * 2) / 3]

  /** The table's ends and where the crown lines leave it, the girdle's ends and where the crown lines meet it, and the point. */
  const [tableLeft, crownLeft, crownRight, tableRight] = [5.652393, 9.279597, 14.720403, 18.347607].map(x => at(x, 3.838791))
  const [girdleLeft, pavilionLeft, pavilionRight, girdleRight] = [2.025189, 5.652393, 18.347607, 21.974811].map(x => at(x, 9.279597))
  const point = at(12, 21.06801)

  return strokedFigure([tableLeft, tableRight, girdleRight, point, girdleLeft], [
    [tableLeft, crownLeft, pavilionLeft, girdleLeft],
    [crownLeft, crownRight, pavilionRight, pavilionLeft],
    [crownRight, tableRight, girdleRight, pavilionRight],
    [girdleLeft, pavilionLeft, point],
    [pavilionLeft, pavilionRight, point],
    [pavilionRight, girdleRight, point],
  ], (1.65 * 2) / 3)
}

/**
 * The symbols drawn inside each ring, as path data in the 16-unit grid. No ring uses the diamond
 * yet; it's kept as a ready alternative to the star.
 * @type {Record<SymbolName, string>}
 */
const symbols = {
  layers: [
    polygon([[8, 4.1], [11.6, 5.9], [8, 7.7], [4.4, 5.9]]),
    polygon([[4.4, 7.1], [8, 8.9], [11.6, 7.1], [11.6, 8], [8, 9.8], [4.4, 8]]),
    polygon([[4.4, 9.2], [8, 11], [11.6, 9.2], [11.6, 10.1], [8, 11.9], [4.4, 10.1]]),
  ].join(''),
  clock: [
    annulus(4.3, 3.4),
    bar([8, 8.45], [8, 5.6], 0.9),
    bar([7.7, 7.7], [10, 9.6], 0.9),
  ].join(''),
  calendar: [
    roundedRect(4.3, 4.9, 7.4, 6.9, 1.6),
    roundedRect(5.2, 7.1, 5.6, 3.8, 0.7, true),
    roundedRect(5.4, 3.9, 0.9, 1.6, 0.45),
    roundedRect(9.7, 3.9, 0.9, 1.6, 0.45),
    ...[5.9, 7.5, 9.1].flatMap(x => [roundedRect(x, 7.75, 1, 1, 0.25), roundedRect(x, 9.35, 1, 1, 0.25)]),
  ].join(''),
  star: polygon(Array.from({ length: 10 }, (_, index) => {
    /** The corner's distance from the center, and its angle clockwise from 12 o'clock. */
    const radius = index % 2 === 0 ? 4 : 4 * starInnerRatio
    const angle = (index / 10) * 2 * Math.PI
    return [8 + radius * Math.sin(angle), 8 - radius * Math.cos(angle)]
  })),
  diamond: diamondSymbol(),
}

/**
 * Outline one ring without its symbol: a thin track and the filled arc over it.
 * @param {number} step - How full the ring is, in percent.
 * @returns {string} The path data, in the 16-unit grid.
 */
function ringBandPath(step) {
  return annulus(7.2, 6.8) + arcBand(ringOuterRadius, ringInnerRadius, step / 100)
}

/**
 * The outer and inner radii of a ring's filled arc; the outer is its outermost ink.
 * @type {number}
 */
const ringOuterRadius = 7.85
const ringInnerRadius = 6.15

/**
 * Each symbol's bounding circle, found once, since every fill step draws the symbol the same way.
 * @type {Map<SymbolName, { x: number, y: number, radius: number }>}
 */
const symbolBounds = new Map()

/**
 * Find the circle around a symbol, the first time only.
 * @param {SymbolName} symbol - The symbol.
 * @returns {{ x: number, y: number, radius: number }} The circle's center and radius.
 */
function symbolBoundingCircle(symbol) {
  if (!symbolBounds.has(symbol)) symbolBounds.set(symbol, boundingCircle(outlinePoints(symbols[symbol])))

  return symbolBounds.get(symbol)
}

/**
 * Draw one ring glyph: a thin track and the filled arc over it, filling the whole 16-unit box, with
 * the kind's symbol inside, grown until the gap between the arc and the symbol's nearest point
 * matches the arc's thickness.
 * @param {SymbolName} symbol - The symbol inside the ring.
 * @param {number} step - How full the ring is, in percent.
 * @returns {string} The glyph's SVG.
 */
function ringSvg(symbol, step) {
  /** How much to scale the ring by so its outermost ink reaches the box's edges. */
  const k = 8 / ringOuterRadius

  /** The arc's thickness and inner radius at that scale, and how far from the center the symbol reaches. */
  const thickness = (ringOuterRadius - ringInnerRadius) * k
  const innerRadius = ringInnerRadius * k
  const symbolRadius = innerRadius - thickness

  /** The circle around the symbol, and how much to scale the symbol by to fill the space inside the gap. */
  const bounds = symbolBoundingCircle(symbol)
  const symbolK = symbolRadius / bounds.radius

  /** The ring, scaled around the center, then the symbol, centered on its circle. */
  const d = fitPath(ringBandPath(step), 8 - 8 / k, 8 - 8 / k, k)
    + fitPath(symbols[symbol], bounds.x - 8 / symbolK, bounds.y - 8 / symbolK, symbolK)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${d}"/></svg>`
}

/**
 * Draw compact ring paths in a 16-unit box.
 * @param {string} d - The path data.
 * @returns {Buffer} The glyph's SVG.
 */
function compactRingSvg(d) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${d}"/></svg>`)
}

/**
 * Draw each step of one compact ring with an opaque used arc over a dimmed ring of the same width.
 * The monochrome outline uses a thin track so the used arc is still visible without color font support.
 * @param {typeof compactRings[number]} ring - The ring to draw.
 * @param {number} index - The ring's code point block index.
 * @returns {Glyph[]} The ring and helper glyphs.
 */
function compactRingGlyphs({ kind, description, radius }, index) {
  /** The Fable ring shares the outer ring's track and paints its own star at full opacity. */
  const hasStar = kind === 'fb'
  const center = hasStar ? symbols.star : ''
  const trackPaint = { outlineId: compactRingIconId(hasStar ? '7d' : kind, 100), alpha: compactTrackAlpha }
  const basePaint = hasStar ? [trackPaint, { outlineId: compactFableStarId, alpha: 1 }] : [trackPaint]

  /** The ring's edges and its monochrome fallback track. */
  const outer = radius + 0.7
  const inner = radius - 0.7
  const fallbackTrack = annulus(radius + 0.25, radius - 0.25)

  return ringSteps.flatMap((step, stepIndex) => {
    /** The contributed icon id and the outline of the used portion. */
    const id = compactRingIconId(kind, step)
    const usedArc = arcBand(outer, inner, step / 100)

    /** The status bar glyph with its monochrome outline. */
    const glyph = {
      id,
      description: `Compact ${description} ring at ${step}%`,
      codePoint: compactCodePointBase + index * 0x20 + stepIndex,
      svg: compactRingSvg((step === 100 ? usedArc : fallbackTrack + usedArc) + center),
      isOverlay: kind === 'cx' || kind === '5h',
    }

    if (step === 100) return [glyph]

    if (step === 0) return [{ ...glyph, paint: basePaint }]

    /** A helper whose outline paints only the used portion at full opacity. */
    const usedId = `${id}-used`

    return [
      { ...glyph, paint: [...basePaint, { outlineId: usedId, alpha: 1 }] },
      { id: usedId, description: '', codePoint: compactHelperCodePointBase + index * 0x20 + stepIndex, svg: compactRingSvg(usedArc), isHelper: true },
    ]
  })
}

/**
 * The first code point of the ringless symbol glyphs, one per ring kind.
 * @type {number}
 */
const symbolCodePointBase = 0xe180

/**
 * The size codicons draw at inside their 16-unit box, leaving half a unit around each edge.
 * @type {number}
 */
const symbolSize = 15

/**
 * The point to center a symbol on when the middle of its bounds isn't its visual middle. The star's
 * top point reaches farther from its center than its lower points, so centering its bounds would
 * sit it low.
 * @type {Partial<Record<SymbolName, [number, number]>>}
 */
const symbolCenters = { star: [8, 8] }

/**
 * How far to lift each symbol above the middle of its box, in grid units. A hover centers icons on
 * the middle of lowercase letters, which sits below the middle of the capitals that start each
 * section title, and its sanitizer won't let an icon's alignment change, so the glyph sits higher.
 * @type {number}
 */
const symbolLift = 1

/**
 * Draw one symbol without its ring, at the size codicons draw at, lifted to line up with a hover's titles.
 * @param {SymbolName} symbol - The symbol.
 * @returns {string} The glyph's SVG.
 */
function symbolSvg(symbol) {
  /** The symbol's outline points, its bounds, and the point to center it on. */
  const points = outlinePoints(symbols[symbol])
  const [left, top] = [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))]
  const [right, bottom] = [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))]
  const [centerX, centerY] = symbolCenters[symbol] ?? [(left + right) / 2, (top + bottom) / 2]

  /** Half the side of the square around that point that holds the symbol, the side, and the square's corner. */
  const half = Math.max(centerX - left, right - centerX, centerY - top, bottom - centerY)
  const side = 2 * half
  const x = centerX - half
  const y = centerY - half

  /** How much to scale the symbol by, and the margin around it in the original grid. */
  const k = symbolSize / side
  const margin = (16 - symbolSize) / 2 / k

  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${fitPath(symbols[symbol], x - margin, y - margin + symbolLift / k, k)}"/></svg>`
}

/**
 * Every glyph in the font: standard rings, hover symbols, tool logos, and compact ring layers.
 * @returns {Glyph[]} The glyphs.
 */
function collectGlyphs() {
  return [
    ...ringKinds.flatMap(({ kind, symbol, description }, kindIndex) => ringSteps.map((step, stepIndex) => ({
      id: ringIconId(kind, step),
      description: `${description} at ${step}%`,
      codePoint: ringCodePointBase + kindIndex * 0x20 + stepIndex,
      svg: Buffer.from(ringSvg(symbol, step)),
    }))),
    ...ringKinds.map(({ kind, symbol, description }, kindIndex) => ({
      id: symbolIconId(kind),
      description: `${description} symbol`,
      codePoint: symbolCodePointBase + kindIndex,
      svg: Buffer.from(symbolSvg(symbol)),
    })),
    ...collectLogoGlyphs(),
    ...compactRings.flatMap(compactRingGlyphs),
    { id: compactFableStarId, description: '', codePoint: 0xe2a0, svg: compactRingSvg(symbols.star), isHelper: true },
  ]
}

export { collectGlyphs }
