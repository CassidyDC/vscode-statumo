/**
 * Color glyph table tests.
 * @file Check that the icon build's COLR and CPAL tables paint the right outlines at the right opacity, and that the font stays valid.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import svg2ttf from 'svg2ttf'
import { addColorPaints, readGlyphIds, readTables } from '../../scripts/icons/color.js'

/**
 * A two-glyph SVG font: a square at U+E000 and a narrower square at U+E001.
 * @type {string}
 */
const svgFont = `<svg xmlns="http://www.w3.org/2000/svg"><defs><font id="t" horiz-adv-x="1000"><font-face font-family="t" units-per-em="1000" ascent="1000" descent="0"/>
<glyph glyph-name="a" unicode="&#xE000;" d="M0 0H1000V1000H0Z"/>
<glyph glyph-name="b" unicode="&#xE001;" horiz-adv-x="0" d="M0 0H500V500H0Z"/>
</font></defs></svg>`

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
  const font = addColorPaints(plain, [{ codePoint: 0xe001, outlineCodePoint: 0xe000, alpha: 0.5 }])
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
  assert.equal(colr.readUInt8(paint), 10)
  assert.equal(colr.readUInt16BE(paint + 4), glyphIds.get(0xe000))

  /** Where the paint's solid fill starts. */
  const solid = paint + colr.readUIntBE(paint + 1, 3)

  assert.equal(colr.readUInt8(solid), 2)
  assert.equal(colr.readUInt16BE(solid + 1), 0xffff)
  assert.equal(colr.readInt16BE(solid + 3), 0x2000)
  assert.equal(cpal.readUInt16BE(4), 1)
  assert.deepEqual(readGlyphIds(tables.get('cmap')), glyphIds)
})

test('keeps every table and checksum valid', () => {
  /** The font with color tables, how many tables it has, and the plain font's tables. */
  const font = addColorPaints(Buffer.from(svg2ttf(svgFont, { ts: 0 }).buffer), [{ codePoint: 0xe001, outlineCodePoint: 0xe000, alpha: 0.5 }])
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

  assert.throws(() => addColorPaints(plain, [{ codePoint: 0xe002, outlineCodePoint: 0xe000, alpha: 0.5 }]), /U\+E002/)
})
