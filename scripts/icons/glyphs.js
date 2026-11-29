/**
 * Ring glyphs.
 * @file Draw each ring kind at each step as an SVG glyph, with the symbol that marks its kind inside.
 */

import { claudeIconIds, ringIconId, ringKinds, ringSteps, symbolIconId } from '../../src/view/rings.js'
import { annulus, arcBand, arcSegment, bar, polygon, roundedRect, strokedFigure } from './shapes.js'

/**
 * The first code point of the ring glyphs; each kind gets a block of 32.
 * @type {number}
 */
const ringCodePointBase = 0xe100

/**
 * One glyph to put in the font.
 * @typedef {object} Glyph
 * @property {string} id - The icon id in `contributes.icons`.
 * @property {string} description - The icon's description.
 * @property {number} codePoint - The glyph's code point.
 * @property {Buffer} svg - The glyph's SVG.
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
 * The Claude logo, as the Claude Code extension's `claude-logo.svg` draws it on a 24-unit grid.
 * @type {string}
 */
const claudeLogo = 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z'

/**
 * Rewrite path data that may use relative and shorthand line commands as absolute `M`, `L`, `A`, and `Z`
 * commands, which the other path helpers read.
 * @param {string} d - The path data, made of `M`, `L`, `H`, `V`, `A`, and `Z` commands in either case.
 * @returns {string} The absolute path data.
 */
function absolutePath(d) {
  /** The path's commands and the numbers after each, with an arc's one-digit flags split apart. */
  const tokens = [...d.matchAll(/([MLHVAZmlhvaz])([^MLHVAZmlhvaz]*)/g)]

  /** The output, the current point, and where the current subpath started. */
  const out = []
  let [x, y] = [0, 0]
  let [startX, startY] = [0, 0]

  for (const [, command, args] of tokens) {
    /** Whether the command is relative, its absolute letter, and its numbers. */
    const isRelative = command === command.toLowerCase()
    const letter = command.toUpperCase()
    const values = letter === 'A' ? arcNumbers(args) : (args.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number)

    if (letter === 'Z') {
      out.push('Z')
      x = startX
      y = startY

      continue
    }

    /** How many numbers each repeat of the command takes. */
    const size = { M: 2, L: 2, H: 1, V: 1, A: 7 }[letter]

    for (let index = 0; index < values.length; index += size) {
      /** This repeat's numbers. */
      const group = values.slice(index, index + size)

      if (letter === 'H') x = isRelative ? x + group[0] : group[0]
      else if (letter === 'V') y = isRelative ? y + group[0] : group[0]
      else {
        /** The repeat's end point. */
        const [endX, endY] = group.slice(-2)
        x = isRelative ? x + endX : endX
        y = isRelative ? y + endY : endY
      }

      /** Whether this repeat starts a subpath; a move's later pairs are lines. */
      const isMove = letter === 'M' && index === 0

      if (isMove) [startX, startY] = [x, y]

      out.push(letter === 'A' ? `A${[...group.slice(0, 5), x, y].join(' ')}` : `${isMove ? 'M' : 'L'}${x} ${y}`)
    }
  }

  return out.join('')
}

/**
 * Read an arc command's numbers, whose large-arc and sweep flags may be single digits run together, as in `0 01-.104-.729`.
 * @param {string} args - The command's numbers as written.
 * @returns {number[]} The numbers, seven per arc.
 */
function arcNumbers(args) {
  /** The numbers so far, and what's left to read. */
  const values = []
  let rest = args

  while (rest.trim()) {
    /** Where in its arc the next number falls; the fourth and fifth are flags. */
    const position = values.length % 7

    /** The next number. */
    const match = position === 3 || position === 4 ? /^[\s,]*([01])/.exec(rest) : /^[\s,]*(-?(?:\d+\.?\d*|\.\d+))/.exec(rest)

    if (!match) break

    values.push(Number(match[1]))
    rest = rest.slice(match[0].length)
  }

  return values
}

/**
 * The outer radius and thickness of the arc that spins around the Claude logo while a session works,
 * and the gap between it and the logo.
 * @type {number}
 */
const claudeArcOuter = 8
const claudeArcThickness = 1.1
const claudeArcGap = 0.75

/**
 * How much of a turn the turning arc covers.
 * @type {number}
 */
const claudeArcFraction = 0.3

/**
 * Fit the Claude logo inside the arc's gap, centered on the grid, so the arc turns around it.
 * @returns {string} The logo's path data, in the 16-unit grid.
 */
function fitClaudeLogo() {
  /** The logo's outline, the circle around it, and how much to scale it by to fit inside the arc's gap. */
  const logo = absolutePath(claudeLogo)
  const bounds = boundingCircle(outlinePoints(logo))
  const k = (claudeArcOuter - claudeArcThickness - claudeArcGap) / bounds.radius
  return fitPath(logo, bounds.x - 8 / k, bounds.y - 8 / k, k)
}

/**
 * Draw the Claude logo glyph, centered, with an arc around it at one frame of its turn while a session
 * works. The logo is the same size either way, so the item doesn't jump between them.
 * @param {number | null} frame - Which frame of the arc's turn to draw, or null for the logo alone.
 * @param {string} logo - The logo's path data, fitted inside the arc by `fitClaudeLogo`.
 * @returns {string} The glyph's SVG.
 */
function claudeSvg(frame, logo) {
  /** The arc at this frame, when there is one. */
  const arc = frame === null ? '' : arcSegment(claudeArcOuter, claudeArcOuter - claudeArcThickness, frame / claudeIconIds.working.length, claudeArcFraction)

  /** The arc, then the logo. */
  const d = arc + logo
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${d}"/></svg>`
}

/**
 * The first code point of the Claude logo glyphs.
 * @type {number}
 */
const claudeCodePointBase = 0xe190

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
 * The points of a symbol's outline, with each arc sampled along its length, to find what bounds it.
 * @param {string} d - The path data, made of absolute `M`, `L`, `A`, and `Z` commands with circular arcs.
 * @returns {Array<[number, number]>} The points.
 */
function outlinePoints(d) {
  /** The points so far. */
  const points = []

  for (const [, command, args] of d.matchAll(/([MLAZ])([^MLAZ]*)/g)) {
    /** The command's numbers. */
    const values = args.trim() ? args.trim().split(/\s+/).map(Number) : []

    if (command === 'A') {
      /** Where the arc starts and ends, its radius, and which way it turns. */
      const [fromX, fromY] = points.at(-1)
      const [toX, toY] = values.slice(5)
      const [radius, , , large, sweep] = values

      /** Half the chord between the ends, and how far the center sits from the chord's middle, per unit of it. */
      const [halfX, halfY] = [(fromX - toX) / 2, (fromY - toY) / 2]
      const offset = (large === sweep ? -1 : 1)
        * Math.sqrt(Math.max(0, radius ** 2 / (halfX ** 2 + halfY ** 2) - 1))

      /** The circle's center, and the angles the arc starts at and turns through. */
      const [centerX, centerY] = [(fromX + toX) / 2 + offset * halfY, (fromY + toY) / 2 - offset * halfX]
      const start = Math.atan2(fromY - centerY, fromX - centerX)
      let turn = Math.atan2(toY - centerY, toX - centerX) - start

      if (sweep === 1 && turn < 0) turn += 2 * Math.PI

      if (sweep === 0 && turn > 0) turn -= 2 * Math.PI

      for (let index = 1; index <= 64; index++) {
        /** The sample's angle. */
        const angle = start + (index / 64) * turn
        points.push([centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle)])
      }

      continue
    }

    for (let index = 0; index < values.length; index += 2) points.push([values[index], values[index + 1]])
  }

  return points
}

/**
 * Find the smallest circle around a set of points, closely enough for drawing.
 * @param {Array<[number, number]>} points - The points.
 * @returns {{ x: number, y: number, radius: number }} The circle's center and radius.
 */
function boundingCircle(points) {
  /**
   * The farthest point from a center, and its distance.
   * @param {number} x - The center's x.
   * @param {number} y - The center's y.
   * @returns {{ point: [number, number], distance: number }} The farthest point.
   */
  const farthest = (x, y) => points.reduce((best, point) => {
    /** The point's distance from the center. */
    const distance = Math.hypot(point[0] - x, point[1] - y)
    return distance > best.distance ? { point, distance } : best
  }, { point: points[0], distance: -1 })

  /** The center, stepped toward the farthest point by less each time. */
  let [x, y] = points[0]

  for (let index = 1; index <= 20000; index++) {
    /** The farthest point from the current center. */
    const { point } = farthest(x, y)
    x += (point[0] - x) / (index + 1)
    y += (point[1] - y) / (index + 1)
  }

  return { x, y, radius: farthest(x, y).distance }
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
  const bounds = boundingCircle(outlinePoints(symbols[symbol]))
  const symbolK = symbolRadius / bounds.radius

  /** The ring, scaled around the center, then the symbol, centered on its circle. */
  const d = fitPath(ringBandPath(step), 8 - 8 / k, 8 - 8 / k, k)
    + fitPath(symbols[symbol], bounds.x - 8 / symbolK, bounds.y - 8 / symbolK, symbolK)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${d}"/></svg>`
}

/**
 * The first code point of the ringless symbol glyphs, one per ring kind.
 * @type {number}
 */
const symbolCodePointBase = 0xe180

/**
 * Move and scale path data made of absolute `M`, `L`, `A`, and `Z` commands.
 * @param {string} d - The path data.
 * @param {number} x - The left edge of the square to fit into the grid.
 * @param {number} y - The top edge of the square to fit into the grid.
 * @param {number} k - How much to scale by.
 * @returns {string} The moved path data.
 */
function fitPath(d, x, y, k) {
  return d.replace(/([MLAZ])([^MLAZ]*)/g, (_, command, args) => {
    /** The command's numbers. */
    const values = args.trim() ? args.trim().split(/\s+/).map(Number) : []

    /** The numbers, moved and scaled. */
    const moved = command === 'A'
      ? [values[0] * k, values[1] * k, values[2], values[3], values[4], (values[5] - x) * k, (values[6] - y) * k]
      : values.map((value, index) => (index % 2 === 0 ? (value - x) * k : (value - y) * k))
    return command + moved.map(value => String(Math.round(value * 1000) / 1000)).join(' ')
  })
}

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
 * Every glyph in the font: each ring kind at each step, each kind's symbol alone for the hover, then the Claude logo, still and at each frame of its working arc.
 * @returns {Glyph[]} The glyphs.
 */
function collectGlyphs() {
  /** The Claude logo, fitted once for every Claude glyph. */
  const logo = fitClaudeLogo()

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
    { id: claudeIconIds.idle, description: 'Claude logo', codePoint: claudeCodePointBase, svg: Buffer.from(claudeSvg(null, logo)) },
    ...claudeIconIds.working.map((id, frame) => ({
      id,
      description: `Claude logo with its working arc at frame ${frame + 1}`,
      codePoint: claudeCodePointBase + 1 + frame,
      svg: Buffer.from(claudeSvg(frame, logo)),
    })),
  ]
}

export { collectGlyphs }
