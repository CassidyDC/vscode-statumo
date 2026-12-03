/**
 * Icon font build.
 * @file Build the ring and logo glyphs into the icon font the status bar items use, color the glyphs that paint, and register its icons in the manifest.
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import svg2ttf from 'svg2ttf'
import { SVGIcons2SVGFontStream } from 'svgicons2svgfont'
import ttf2woff from 'ttf2woff'
import { addColorPaints } from './icons/color.js'
import { collectGlyphs } from './icons/glyphs.js'
import { createTerminalProgress } from './terminal-progress.js'

/**
 * The repository's root folder.
 * @type {string}
 */
const root = path.join(import.meta.dirname, '..')

/**
 * The folder the built font goes in.
 * @type {string}
 */
const imagesFolder = path.join(root, 'images')

/**
 * Matches a built font's file name, which ends with a hash of its contents.
 * @type {RegExp}
 */
const fontNamePattern = /^statumo-icons(?:-[0-9a-f]+)?\.woff$/

/**
 * Name the font file after a hash of its contents, so a changed font gets a new path that VS Code
 * hasn't cached. VS Code keeps a font it loaded from a path, so new glyphs in a font at the same path
 * draw as blanks until it fully restarts.
 * @param {Buffer} woff - The font's contents.
 * @returns {string} The font's path.
 */
function fontPathFor(woff) {
  return path.join(imagesFolder, `statumo-icons-${createHash('sha256').update(woff).digest('hex').slice(0, 8)}.woff`)
}

/**
 * Delete every built font but the current one.
 * @param {string} output - The current font's path.
 * @returns {void}
 */
function removeOldFonts(output) {
  for (const name of fs.readdirSync(imagesFolder)) {
    if (fontNamePattern.test(name) && name !== path.basename(output)) fs.rmSync(path.join(imagesFolder, name))
  }
}

/**
 * The extension manifest, whose `contributes.icons` this script rewrites.
 * @type {string}
 */
const manifestPath = path.join(root, 'package.json')

/**
 * Build the SVG font from the glyphs.
 * @param {import('./icons/glyphs.js').Glyph[]} glyphs - The glyphs.
 * @returns {Promise<string>} The SVG font's text.
 */
async function buildSvgFont(glyphs) {
  /** The font stream. */
  const stream = new SVGIcons2SVGFontStream({
    fontName: 'statumo-icons',
    fontHeight: 1000,
    normalize: true,

    /**
     * Discard the stream's progress messages.
     * @returns {void}
     */
    log: () => {},
  })

  /** The font's text so far. */
  const chunks = []

  /**
   * Resolves with the font once the stream ends.
   * @type {Promise<string>}
   */
  const done = new Promise((resolve, reject) => {
    stream.on('data', chunk => chunks.push(chunk))
    stream.on('end', () => resolve(chunks.map(String).join('')))
    stream.on('error', reject)
  })

  for (const { id, codePoint, svg } of glyphs) {
    /** The glyph's SVG as a stream. */
    const glyph = Readable.from([svg])
    glyph.metadata = { name: id, unicode: [String.fromCodePoint(codePoint)] }
    stream.write(glyph)
  }

  stream.end()

  /** The overlay glyphs' names, and the font with their advance widths set to 0. */
  const overlays = new Set(glyphs.filter(glyph => glyph.isOverlay).map(glyph => glyph.id))

  return (await done).replace(/<glyph\b[^>]*>/g, element => {
    /** The glyph's name. */
    const name = element.match(/glyph-name="([^"]*)"/)?.[1]

    return overlays.has(name) ? element.replace(/horiz-adv-x="[^"]*"/, 'horiz-adv-x="0"') : element
  })
}

/**
 * The color paints of the glyphs that have one, by code point, each as its layers from the bottom up.
 * @param {import('./icons/glyphs.js').Glyph[]} glyphs - The glyphs.
 * @returns {import('./icons/color.js').GlyphPaint[]} The paints.
 * @throws {Error} When a paint names an icon id that isn't among the glyphs.
 */
function colorPaints(glyphs) {
  /** The glyphs' code points by icon id. */
  const codePoints = new Map(glyphs.map(({ id, codePoint }) => [id, codePoint]))

  return glyphs.filter(glyph => glyph.paint).map(({ id, codePoint, paint }) => ({
    codePoint,
    layers: [paint].flat().map(({ outlineId, alpha }) => {
      if (!codePoints.has(outlineId)) throw new Error(`The ${id} glyph paints the outline of ${outlineId}, which isn't a glyph.`)
      return { outlineCodePoint: codePoints.get(outlineId), alpha }
    }),
  }))
}

/**
 * Point `contributes.icons` in `package.json` at the glyphs, leaving out the helpers that only lend their outlines to paints.
 * @param {import('./icons/glyphs.js').Glyph[]} glyphs - The glyphs.
 * @param {string} output - The font's path.
 * @returns {void}
 */
function writeManifestIcons(glyphs, output) {
  /** The manifest, and the font's path relative to it. */
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const fontPath = `./${path.relative(root, output)}`

  manifest.contributes.icons = Object.fromEntries(glyphs.filter(glyph => !glyph.isHelper).map(({ id, description, codePoint }) => [
    id,
    { description, default: { fontPath, fontCharacter: `\\${codePoint.toString(16).toUpperCase()}` } },
  ]))

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

/**
 * Build the icon font, write it as WOFF, and register its icons.
 * @returns {Promise<void>} Resolves once the font and manifest are written.
 */
async function main() {
  /** The build's progress, shown until the result is printed. */
  const progress = createTerminalProgress('Drawing the glyphs')

  /** The glyphs, and the font's path. */
  let glyphs
  let output

  try {
    glyphs = collectGlyphs()
    progress.update('Building the SVG font')

    /** The SVG font. */
    const svgFont = await buildSvgFont(glyphs)

    progress.update('Converting the font to TrueType and WOFF')

    /** The font as TrueType, with the color tables, and as WOFF, raw and as a buffer. */
    const ttf = addColorPaints(Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer), colorPaints(glyphs))
    const converted = ttf2woff(ttf)
    const woff = Buffer.from(converted.buffer ?? converted)

    output = fontPathFor(woff)
    progress.update('Writing the font and package.json icons')
    fs.writeFileSync(output, woff)
    removeOldFonts(output)
    writeManifestIcons(glyphs, output)
  } finally {
    progress.stop()
  }

  console.log(`Wrote ${path.relative(root, output)} with ${glyphs.length} glyphs and updated package.json icons.`)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
