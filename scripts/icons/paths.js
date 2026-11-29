/**
 * Icon path data.
 * @file Read SVG path data into absolute commands, find what bounds it, and move, scale, and turn it in the 16-unit icon grid.
 */

/**
 * Rewrite path data that may use relative and shorthand line commands as absolute `M`, `L`, `Q`, `A`,
 * and `Z` commands, which the other path helpers read.
 * @param {string} d - The path data, made of `M`, `L`, `H`, `V`, `Q`, `A`, and `Z` commands in either case.
 * @returns {string} The absolute path data.
 */
function absolutePath(d) {
  /** The path's commands and the numbers after each, with an arc's one-digit flags split apart. */
  const tokens = [...d.matchAll(/([MLHVQAZmlhvqaz])([^MLHVQAZmlhvqaz]*)/g)]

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
    const size = { M: 2, L: 2, H: 1, V: 1, Q: 4, A: 7 }[letter]

    for (let index = 0; index < values.length; index += size) {
      /** This repeat's numbers, and where it starts. */
      const group = values.slice(index, index + size)
      const [fromX, fromY] = [x, y]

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

      if (letter === 'A') out.push(`A${[...group.slice(0, 5), x, y].join(' ')}`)
      else if (letter === 'Q') out.push(`Q${isRelative ? fromX + group[0] : group[0]} ${isRelative ? fromY + group[1] : group[1]} ${x} ${y}`)
      else out.push(`${isMove ? 'M' : 'L'}${x} ${y}`)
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
 * The points of a symbol's outline, with each arc and curve sampled along its length, to find what bounds it.
 * @param {string} d - The path data, made of absolute `M`, `L`, `Q`, `A`, and `Z` commands with circular arcs.
 * @returns {Array<[number, number]>} The points.
 */
function outlinePoints(d) {
  /** The points so far. */
  const points = []

  for (const [, command, args] of d.matchAll(/([MLQAZ])([^MLQAZ]*)/g)) {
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

    if (command === 'Q') {
      /** Where the curve starts, its control point, and where it ends. */
      const [fromX, fromY] = points.at(-1)
      const [controlX, controlY, toX, toY] = values

      for (let index = 1; index <= 16; index++) {
        /** How far along the curve the sample is. */
        const t = index / 16

        points.push([
          (1 - t) ** 2 * fromX + 2 * (1 - t) * t * controlX + t ** 2 * toX,
          (1 - t) ** 2 * fromY + 2 * (1 - t) * t * controlY + t ** 2 * toY,
        ])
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
 * Move and scale path data made of absolute `M`, `L`, `Q`, `A`, and `Z` commands.
 * @param {string} d - The path data.
 * @param {number} x - The left edge of the square to fit into the grid.
 * @param {number} y - The top edge of the square to fit into the grid.
 * @param {number} k - How much to scale by.
 * @returns {string} The moved path data.
 */
function fitPath(d, x, y, k) {
  return d.replace(/([MLQAZ])([^MLQAZ]*)/g, (_, command, args) => {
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
 * Turn path data made of absolute `M`, `L`, `Q`, `A`, and `Z` commands around the 16-unit grid's center.
 * Arcs must be circular, so turning them only moves their ends.
 * @param {string} d - The path data.
 * @param {number} turns - How far to turn, as a fraction of a turn clockwise.
 * @returns {string} The turned path data.
 */
function rotatePath(d, turns) {
  /** The turn's cosine and sine. */
  const [cos, sin] = [Math.cos(turns * 2 * Math.PI), Math.sin(turns * 2 * Math.PI)]

  /**
   * Turn one point around the center.
   * @param {number} x - The point's x.
   * @param {number} y - The point's y.
   * @returns {number[]} The turned point.
   */
  const turn = (x, y) => [8 + (x - 8) * cos - (y - 8) * sin, 8 + (x - 8) * sin + (y - 8) * cos]

  return d.replace(/([MLQAZ])([^MLQAZ]*)/g, (_, command, args) => {
    /** The command's numbers. */
    const values = args.trim() ? args.trim().split(/\s+/).map(Number) : []

    /** The numbers, with each point turned. */
    const turned = command === 'A'
      ? [...values.slice(0, 5), ...turn(values[5], values[6])]
      : values.flatMap((value, index) => (index % 2 === 0 ? turn(value, values[index + 1]) : []))
    return command + turned.map(value => String(Math.round(value * 1000) / 1000)).join(' ')
  })
}

export { absolutePath, boundingCircle, fitPath, outlinePoints, rotatePath }
