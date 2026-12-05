/**
 * Color glyph table tests.
 * @file Check that the icon build's COLR and CPAL tables paint the right outlines at the right opacity, alone or in layers, that the font stays valid, and that the built waiting glyphs keep their widths, paints, fallbacks, and manifest entries, and that no two painted glyphs merge.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import svg2ttf from 'svg2ttf'
import { addColorPaints, readGlyphIds, readTables } from '../../scripts/icons/color.js'
import { collectGlyphs } from '../../scripts/icons/glyphs.js'
import { collectLogoGlyphs } from '../../scripts/icons/logos.js'
import { annulus, arcBand } from '../../scripts/icons/shapes.js'
import { claudeIconIds, codexIconIds, compactRingIconId, waitingIconId } from '../../src/view/rings.js'

/**
 * A three-glyph SVG font: a square at U+E000, a narrower square at U+E001, and a third square at U+E002.
 * @type {string}
 */
const svgFont = `<svg xmlns="http://www.w3.org/2000/svg"><defs><font id="t" horiz-adv-x="1000"><font-face font-family="t" units-per-em="1000" ascent="1000" descent="0"/>
<glyph glyph-name="a" unicode="&#xE000;" d="M0 0H1000V1000H0Z"/>
<glyph glyph-name="b" unicode="&#xE001;" horiz-adv-x="0" d="M0 0H500V500H0Z"/>
<glyph glyph-name="c" unicode="&#xE002;" d="M0 0H250V250H0Z"/>
</font></defs></svg>`

/**
 * The extension manifest.
 * @type {any}
 */
const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

/**
 * Read a PaintGlyph and the PaintSolid it fills with.
 * @param {Buffer} colr - The COLR table.
 * @param {number} paint - Where the PaintGlyph starts.
 * @returns {{ format: number, outlineId: number, solidFormat: number, paletteIndex: number, alpha: number }} What it paints.
 */
function readFilledGlyph(colr, paint) {
  /** Where the paint's solid fill starts. */
  const solid = paint + colr.readUIntBE(paint + 1, 3)

  return {
    format: colr.readUInt8(paint),
    outlineId: colr.readUInt16BE(paint + 4),
    solidFormat: colr.readUInt8(solid),
    paletteIndex: colr.readUInt16BE(solid + 1),
    alpha: colr.readInt16BE(solid + 3),
  }
}

/**
 * Add up data as 32-bit words, padding the end with zeros.
 * @param {Buffer} data - The data.
 * @returns {number} The sum.
 */
function sum(data) {
  /** The padded data, and the running sum. */
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
  let total = 0

  for (let offset = 0; offset < padded.length; offset += 4) total = (total + padded.readUInt32BE(offset)) >>> 0
  return total
}

test('paints the outline glyph with the text color at the given opacity', () => {
  /** The plain font, its glyph ids, and the font with color tables. */
  const plain = Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer)
  const glyphIds = readGlyphIds(readTables(plain).get('cmap'))
  const font = addColorPaints(plain, [{ codePoint: 0xe001, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }] }])
  const tables = readTables(font)
  const colr = tables.get('COLR')
  const cpal = tables.get('CPAL')

  assert.equal(colr.readUInt16BE(0), 1)
  assert.equal(colr.readUInt16BE(2), 0)

  /** Where the base glyph list starts, and where its one paint starts. */
  const list = colr.readUInt32BE(14)
  const paint = list + colr.readUInt32BE(list + 6)

  assert.equal(colr.readUInt32BE(list), 1)
  assert.equal(colr.readUInt16BE(list + 4), glyphIds.get(0xe001))
  assert.equal(colr.readUInt32BE(18), 0)
  assert.deepEqual(readFilledGlyph(colr, paint), { format: 10, outlineId: glyphIds.get(0xe000), solidFormat: 2, paletteIndex: 0xffff, alpha: 0x2000 })
  assert.equal(cpal.readUInt16BE(4), 1)
  assert.deepEqual(readGlyphIds(tables.get('cmap')), glyphIds)
})

test('keeps every table and checksum valid', () => {
  /** The font with color tables, how many tables it has, and the plain font's tables. */
  const font = addColorPaints(Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer), [
    { codePoint: 0xe001, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }] },
    { codePoint: 0xe002, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }, { outlineCodePoint: 0xe001, alpha: 1 }] },
  ])

  /** How many tables the font has, and the plain font's tables. */
  const count = font.readUInt16BE(4)
  const plain = readTables(Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer))

  for (let index = 0; index < count; index++) {
    /** The table's directory entry, tag, and data, with the head table's whole-font checksum cleared. */
    const entry = 12 + index * 16
    const tag = font.toString('latin1', entry, entry + 4)
    const data = Buffer.from(font.subarray(font.readUInt32BE(entry + 8), font.readUInt32BE(entry + 8) + font.readUInt32BE(entry + 12)))

    if (tag === 'head') data.writeUInt32BE(0, 8)

    assert.equal(font.readUInt32BE(entry + 4), sum(data), tag)
    if (tag !== 'head' && plain.has(tag)) assert.deepEqual(data, plain.get(tag), tag)
  }

  assert.equal(sum(font), 0xb1b0afba)
})

test('rejects a paint for a code point the font lacks', () => {
  /** The plain font. */
  const plain = Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer)

  assert.throws(() => addColorPaints(plain, [{ codePoint: 0xe003, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }] }]), /U\+E003/)
  assert.throws(() => addColorPaints(plain, [{ codePoint: 0xe002, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }, { outlineCodePoint: 0xe004, alpha: 1 }] }]), /U\+E004/)
})

test('rejects two paints on code points the font build merged into one glyph', () => {
  /** A font whose first and last code points set the same outline and width, so svg2ttf merges them. */
  const sameWidth = svgFont.replace('unicode="&#xE000;"', 'unicode="&#xE000;" horiz-adv-x="1000"')
  const merged = Buffer.from(svg2ttf(sameWidth.replace('unicode="&#xE002;" d="M0 0H250V250H0Z"', 'unicode="&#xE002;" horiz-adv-x="1000" d="M0 0H1000V1000H0Z"'), { ts: 0 }).buffer)
  const glyphIds = readGlyphIds(readTables(merged).get('cmap'))

  assert.equal(glyphIds.get(0xe002), glyphIds.get(0xe000))
  assert.throws(() => addColorPaints(merged, [
    { codePoint: 0xe000, layers: [{ outlineCodePoint: 0xe001, alpha: 0.5 }] },
    { codePoint: 0xe002, layers: [{ outlineCodePoint: 0xe001, alpha: 1 }] },
  ]), /share one glyph/)
})

test('stacks the layers of a glyph through a layer list, bottom first, beside a one-layer paint', () => {
  /** The plain font, its glyph ids, and the COLR table with one single-layer and one two-layer paint. */
  const plain = Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer)
  const glyphIds = readGlyphIds(readTables(plain).get('cmap'))

  /** The COLR table. */
  const colr = readTables(addColorPaints(plain, [
    { codePoint: 0xe002, layers: [{ outlineCodePoint: 0xe000, alpha: 0.5 }, { outlineCodePoint: 0xe001, alpha: 1 }] },
    { codePoint: 0xe001, layers: [{ outlineCodePoint: 0xe000, alpha: 0.25 }] },
  ])).get('COLR')

  /** Where the base glyph list and the layer list start. */
  const list = colr.readUInt32BE(14)
  const layerList = colr.readUInt32BE(18)

  assert.equal(colr.readUInt32BE(list), 2)
  assert.equal(colr.readUInt16BE(list + 4), glyphIds.get(0xe001))
  assert.equal(colr.readUInt16BE(list + 10), glyphIds.get(0xe002))
  assert.equal(readFilledGlyph(colr, list + colr.readUInt32BE(list + 6)).alpha, 0x1000)

  /** The stacked glyph's PaintColrLayers. */
  const stack = list + colr.readUInt32BE(list + 12)

  assert.equal(colr.readUInt8(stack), 1)
  assert.equal(colr.readUInt8(stack + 1), 2)
  assert.equal(colr.readUInt32BE(stack + 2), 0)
  assert.ok(layerList > stack)
  assert.equal(colr.readUInt32BE(layerList), 2)

  /** Each layer's paint. */
  const layers = [0, 1].map(index => readFilledGlyph(colr, layerList + colr.readUInt32BE(layerList + 4 + index * 4)))

  assert.deepEqual(layers, [
    { format: 10, outlineId: glyphIds.get(0xe000), solidFormat: 2, paletteIndex: 0xffff, alpha: 0x2000 },
    { format: 10, outlineId: glyphIds.get(0xe001), solidFormat: 2, paletteIndex: 0xffff, alpha: 0x4000 },
  ])
})

test('builds the standalone waiting arrow and uses its outline over each dimmed provider logo', () => {
  /** The logo glyphs by icon id. */
  const glyphs = new Map(collectLogoGlyphs().map(glyph => [glyph.id, glyph]))

  /**
   * Read a glyph SVG's width and path data.
   * @param {string} id - The glyph's icon id.
   * @returns {{ width: string, d: string }} The SVG's width and path data.
   */
  const svgOf = id => {
    /** The glyph's SVG. */
    const svg = String(glyphs.get(id).svg)
    return { width: svg.match(/width="([^"]*)"/)[1], d: svg.match(/ d="([^"]*)"/)[1] }
  }

  for (const ids of [claudeIconIds, codexIconIds]) {
    /** The waiting glyph. */
    const waiting = glyphs.get(ids.waiting)

    assert.equal(svgOf(ids.waiting).width, svgOf(ids.idle).width)
    assert.ok(!waiting.isOverlay)
    assert.equal(svgOf(ids.waiting).d, `${svgOf(ids.idle).d} ${svgOf(waitingIconId).d}`)
    assert.deepEqual(waiting.paint, [{ outlineId: ids.idle, alpha: 0.5 }, { outlineId: waitingIconId, alpha: 1 }])
    assert.ok(manifest.contributes.icons[ids.waiting])
  }

  for (const glyph of glyphs.values()) {
    assert.equal(manifest.contributes.icons[glyph.id]?.default.fontCharacter, `\\${glyph.codePoint.toString(16).toUpperCase()}`, glyph.id)
  }
})

test('paints compact rings with the same edges for dimmed tracks and opaque used arcs', () => {
  /** The generated icons and paint helpers by id. */
  const glyphs = new Map(collectGlyphs().map(glyph => [glyph.id, glyph]))

  for (const [kind, radius] of [['cx', 2.6], ['5h', 4.85], ['7d', 7.1]]) {
    /** The empty, half-used, and full ring glyphs. */
    const empty = glyphs.get(compactRingIconId(kind, 0))
    const halfUsed = glyphs.get(compactRingIconId(kind, 50))
    const full = glyphs.get(compactRingIconId(kind, 100))

    /** The painted portions of the half-used ring and the helper that draws its opaque arc. */
    const [track, used] = halfUsed.paint
    const arc = glyphs.get(used.outlineId)

    assert.equal(track.outlineId, full.id)
    assert.ok(track.alpha > 0 && track.alpha < 1)
    assert.deepEqual(empty.paint, [track])
    assert.equal(full.paint, undefined)
    assert.equal(used.alpha, 1)
    assert.ok(full.svg.toString().includes(`d="${annulus(radius + 0.7, radius - 0.7)}"`))
    assert.ok(arc.svg.toString().includes(`d="${arcBand(radius + 0.7, radius - 0.7, 0.5)}"`))
    assert.equal(manifest.contributes.icons[arc.id], undefined)
  }
})

test('gives the compact Fable ring its own cell and an opaque star at every usage level', () => {
  /** The icon glyphs and helpers by id. */
  const glyphs = new Map(collectGlyphs().map(glyph => [glyph.id, glyph]))

  /** The empty, half-used, and full Fable rings. */
  const empty = glyphs.get(compactRingIconId('fb', 0))
  const halfUsed = glyphs.get(compactRingIconId('fb', 50))
  const full = glyphs.get(compactRingIconId('fb', 100))

  /** The three painted shapes and the star's outline. */
  const [track, star, used] = halfUsed.paint
  const starPath = glyphs.get(star.outlineId).svg.toString().match(/ d="([^"]*)"/)[1]

  assert.equal(track.outlineId, compactRingIconId('7d', 100))
  assert.equal(track.alpha, glyphs.get(compactRingIconId('7d', 50)).paint[0].alpha)
  assert.equal(star.alpha, 1)
  assert.equal(used.alpha, 1)
  assert.deepEqual(empty.paint, [track, star])
  assert.ok(full.svg.toString().includes(`d="${annulus(7.8, 6.4)}${starPath}"`))
  assert.equal(manifest.contributes.icons[star.outlineId], undefined)

  for (const glyph of [empty, halfUsed, full]) {
    assert.equal(glyph.isOverlay, false)
    assert.equal(manifest.contributes.icons[glyph.id]?.default.fontCharacter, `\\${glyph.codePoint.toString(16).toUpperCase()}`)
  }
})
