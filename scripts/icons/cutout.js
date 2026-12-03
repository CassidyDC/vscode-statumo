/**
 * Cut-out outlines.
 * @file Flatten a logo into polygons and cut a convex shape's area out of them, so a mark laid across the logo has a gap around it.
 */

import { outlinePoints } from './paths.js'

/**
 * One point of an outline, in the 16-unit icon grid.
 * @typedef {[number, number]} Point
 */

/**
 * A line a polygon is clipped against, with the side it keeps: the points where `keep` is positive.
 * @typedef {(point: Point) => number} HalfPlane
 */

/**
 * The smallest area a clipped piece may have and still be kept, in square units; anything smaller is
 * a sliver left along the cut.
 * @type {number}
 */
const minimumArea = 0.02

/**
 * Format a number for path data.
 * @param {number} value - The number.
 * @returns {string} The number with at most three decimals.
 */
function num(value) {
  return String(Math.round(value * 1000) / 1000)
}

/**
 * Twice the signed area of a polygon; positive when it runs clockwise on screen.
 * @param {Point[]} points - The polygon's corners.
 * @returns {number} The signed area.
 */
function signedArea(points) {
  return points.reduce((sum, [x, y], index) => {
    /** The next corner. */
    const [nextX, nextY] = points[(index + 1) % points.length]
    return sum + x * nextY - nextX * y
  }, 0)
}

/**
 * Split absolute path data into its contours and flatten each one, sampling its arcs and curves.
 * @param {string} d - The path data, made of absolute `M`, `L`, `Q`, `A`, and `Z` commands with circular arcs.
 * @returns {Point[][]} Each contour's points, in drawing order.
 */
function flattenContours(d) {
  return d
    .split(/(?=M)/)
    .filter(part => part.startsWith('M'))
    .map(part => outlinePoints(part).filter((point, index, points) => index === 0 || Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]) > 1e-9))
    .filter(points => points.length >= 3)
}

/**
 * The convex hull of a set of points, clockwise on screen.
 * @param {Point[]} points - The points.
 * @returns {Point[]} The hull's corners.
 */
function convexHull(points) {
  /** The points sorted by x and then y. */
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])

  /**
   * The turn from `o` to `a` to `b`: positive for a counterclockwise turn in y-up terms.
   * @param {Point} o - The first point.
   * @param {Point} a - The second point.
   * @param {Point} b - The third point.
   * @returns {number} Twice the signed area of the triangle.
   */
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

  /**
   * One chain of the hull, built along the sorted points.
   * @param {Point[]} ordered - The points in the order to walk them.
   * @returns {Point[]} The chain, without its last point.
   */
  const chain = ordered => {
    /** The chain so far. */
    const result = []

    for (const point of ordered) {
      while (result.length >= 2 && cross(result.at(-2), result.at(-1), point) <= 0) result.pop()
      result.push(point)
    }

    result.pop()

    return result
  }

  /** The hull's corners. */
  const hull = [...chain(sorted), ...chain([...sorted].reverse())]
  return signedArea(hull) > 0 ? hull : hull.reverse()
}

/**
 * Grow a convex polygon by a distance in every direction, with round corners: the polygon's Minkowski
 * sum with a circle, which is convex too.
 * @param {Point[]} points - The polygon's corners.
 * @param {number} distance - How far to grow it.
 * @param {number} [steps] - How many sides the circle's outline has.
 * @returns {Point[]} The grown polygon's corners, clockwise on screen.
 */
function growConvex(points, distance, steps = 48) {
  return convexHull(points.flatMap(([x, y]) => Array.from({ length: steps }, (_, index) => {
    /** The angle of this step around the circle. */
    const angle = (index / steps) * 2 * Math.PI
    return [x + distance * Math.cos(angle), y + distance * Math.sin(angle)]
  })))
}

/**
 * The half-planes whose intersection is a convex polygon: one for each edge, keeping its inner side.
 * @param {Point[]} points - The polygon's corners, clockwise on screen.
 * @returns {HalfPlane[]} The half-planes, in edge order.
 */
function insideHalfPlanes(points) {
  return points.map(([ax, ay], index) => {
    /** The edge's end. */
    const [bx, by] = points[(index + 1) % points.length]

    /**
     * How far inside the edge a point lies, scaled by the edge's length; positive inside.
     * @param {Point} point - The point.
     * @returns {number} The signed distance, scaled.
     */
    const inside = ([x, y]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax)
    return inside
  })
}

/**
 * Clip a polygon to a half-plane, keeping the part on its kept side. A concave polygon may come back
 * with edges that run along the line and back, which enclose no area and leave its fill unchanged.
 * @param {Point[]} points - The polygon's corners.
 * @param {HalfPlane} keep - The half-plane.
 * @returns {Point[]} The clipped polygon's corners, which may be empty.
 */
function clipToHalfPlane(points, keep) {
  /** The clipped corners. */
  const out = []

  points.forEach((current, index) => {
    /** The previous corner, and how far each lies inside. */
    const previous = points[(index + points.length - 1) % points.length]
    const [d0, d1] = [keep(previous), keep(current)]

    if (d0 >= 0 !== d1 >= 0) {
      /** How far along the edge it crosses the line. */
      const t = d0 / (d0 - d1)
      out.push([previous[0] + t * (current[0] - previous[0]), previous[1] + t * (current[1] - previous[1])])
    }

    if (d1 >= 0) out.push(current)
  })

  return out
}

/**
 * Cut a convex polygon's area out of a filled outline. The area outside the polygon is split into one
 * convex piece per edge: the part beyond that edge but inside every edge before it. Clipping each
 * contour to each piece keeps how many times it winds around every point outside the polygon, so the
 * pieces fill exactly what the outline filled, less the polygon.
 * @param {Point[][]} contours - The outline's contours, filled by the nonzero rule.
 * @param {Point[]} convex - The polygon to cut out, clockwise on screen.
 * @returns {Point[][]} The cut outline's contours.
 */
function cutConvex(contours, convex) {
  /** Each edge's inner half-plane. */
  const inside = insideHalfPlanes(convex)

  return inside.flatMap((keep, index) => contours.map(contour => {
    /** The contour clipped to the area beyond this edge and inside each edge before it. */
    let piece = clipToHalfPlane(contour, point => -keep(point))

    for (const earlier of inside.slice(0, index)) piece = clipToHalfPlane(piece, earlier)
    return piece
  })).filter(piece => piece.length >= 3 && Math.abs(signedArea(piece)) / 2 > minimumArea)
}

/**
 * Write contours as path data.
 * @param {Point[][]} contours - The contours.
 * @returns {string} The path data.
 */
function contoursPath(contours) {
  return contours.map(points => `M${points.map(([x, y]) => `${num(x)} ${num(y)}`).join('L')}Z`).join('')
}

export { contoursPath, convexHull, cutConvex, flattenContours, growConvex, signedArea }
