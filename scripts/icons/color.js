/**
 * Color glyph tables.
 * @file Add OpenType COLR and CPAL tables to a TrueType font, so chosen glyphs draw one or more layers in the text's own color, each at a set opacity.
 */

/**
 * How a glyph paints: other glyphs' outlines, each filled with the text's color at an opacity, from the bottom layer up.
 * @typedef {object} GlyphPaint
 * @property {number} codePoint - The code point of the glyph that paints.
 * @property {PaintLayer[]} layers - The layers; one layer paints alone, and more paint as a stack.
 */

/**
 * One layer of a glyph's paint.
 * @typedef {object} PaintLayer
 * @property {number} outlineCodePoint - The code point of the glyph whose outline the layer fills.
 * @property {number} alpha - The fill's opacity, from 0 to 1.
 */

/**
 * The palette index that means the text's own color, so a paint follows the theme.
 * @type {number}
 */
const foregroundPaletteIndex = 0xffff

/**
 * The size of a COLR version 1 header, which the base glyph list follows.
 * @type {number}
 */
const colrHeaderSize = 34

/**
 * The size of a PaintGlyph table, which its PaintSolid follows.
 * @type {number}
 */
const paintGlyphSize = 6

/**
 * The size of a PaintSolid table.
 * @type {number}
 */
const paintSolidSize = 5

/**
 * The size of a PaintGlyph table with the PaintSolid it fills with.
 * @type {number}
 */
const filledGlyphSize = paintGlyphSize + paintSolidSize

/**
 * The size of a PaintColrLayers table.
 * @type {number}
 */
const paintColrLayersSize = 6

/**
 * Read a font's tables.
 * @param {Buffer} font - The TrueType font.
 * @returns {Map<string, Buffer>} Each table's data by tag.
 */
function readTables(font) {
  /** The tables, and how many there are. */
  const tables = new Map()
  const count = font.readUInt16BE(4)

  for (let index = 0; index < count; index++) {
    /** Where the table's directory entry starts. */
    const entry = 12 + index * 16

    tables.set(font.toString('latin1', entry, entry + 4), font.subarray(font.readUInt32BE(entry + 8), font.readUInt32BE(entry + 8) + font.readUInt32BE(entry + 12)))
  }

  return tables
}

/**
 * Find the glyph id each code point maps to, from the font's format 4 cmap subtable.
 * @param {Buffer} cmap - The cmap table.
 * @returns {Map<number, number>} Glyph ids by code point.
 * @throws {Error} When the cmap has no format 4 subtable.
 */
function readGlyphIds(cmap) {
  /** How many subtables there are, and the glyph ids found. */
  const count = cmap.readUInt16BE(2)
  const glyphIds = new Map()

  for (let index = 0; index < count; index++) {
    /** Where the subtable starts. */
    const start = cmap.readUInt32BE(4 + index * 8 + 4)

    if (cmap.readUInt16BE(start) !== 4) continue

    /** The segment count, and where each of the segment arrays starts. */
    const segments = cmap.readUInt16BE(start + 6) / 2
    const endCodes = start + 14
    const startCodes = endCodes + segments * 2 + 2
    const deltas = startCodes + segments * 2
    const rangeOffsets = deltas + segments * 2

    for (let segment = 0; segment < segments; segment++) {
      /** The segment's code points, delta, and range offset. */
      const first = cmap.readUInt16BE(startCodes + segment * 2)
      const last = cmap.readUInt16BE(endCodes + segment * 2)
      const delta = cmap.readInt16BE(deltas + segment * 2)
      const rangeOffset = cmap.readUInt16BE(rangeOffsets + segment * 2)

      for (let codePoint = first; codePoint <= last && codePoint !== 0xffff; codePoint++) {
        /** The glyph id before the delta, read from the glyph id array when the segment has one. */
        const raw = rangeOffset ? cmap.readUInt16BE(rangeOffsets + segment * 2 + rangeOffset + (codePoint - first) * 2) : codePoint

        if (raw) glyphIds.set(codePoint, (raw + delta) & 0xffff)
      }
    }

    return glyphIds
  }

  throw new Error('The font has no format 4 cmap subtable.')
}

/**
 * Write a PaintGlyph table that fills a glyph's outline, followed by the PaintSolid it fills with: the
 * text's color at an opacity.
 * @param {Buffer} table - The table being built.
 * @param {number} start - Where the PaintGlyph starts.
 * @param {number} outlineId - The glyph id whose outline it fills.
 * @param {number} alpha - The fill's opacity, from 0 to 1.
 * @returns {void}
 */
function writeFilledGlyph(table, start, outlineId, alpha) {
  table.writeUInt8(10, start)
  table.writeUIntBE(paintGlyphSize, start + 1, 3)
  table.writeUInt16BE(outlineId, start + 4)
  table.writeUInt8(2, start + paintGlyphSize)
  table.writeUInt16BE(foregroundPaletteIndex, start + paintGlyphSize + 1)
  table.writeInt16BE(Math.round(alpha * 0x4000), start + paintGlyphSize + 3)
}

/**
 * Build a COLR version 1 table. A glyph with one layer fills that layer's outline in the text's color at
 * its opacity. A glyph with more paints a PaintColrLayers whose layers, kept in the table's LayerList,
 * each fill an outline the same way, from the bottom up.
 * @param {Array<{ glyphId: number, layers: Array<{ outlineId: number, alpha: number }> }>} paints - The paints, by glyph id.
 * @returns {Buffer} The COLR table.
 */
function buildColr(paints) {
  /** The paints in glyph id order, and the stacked ones. */
  const sorted = [...paints].sort((a, b) => a.glyphId - b.glyphId)
  const stacked = sorted.filter(paint => paint.layers.length > 1)

  /** The base glyph list's size before its paints, each base paint's size, and the base glyph list's whole size. */
  const listHeaderSize = 4 + sorted.length * 6
  const basePaintSizes = sorted.map(paint => (paint.layers.length > 1 ? paintColrLayersSize : filledGlyphSize))
  const listSize = listHeaderSize + basePaintSizes.reduce((sum, size) => sum + size, 0)

  /** Every stacked layer in order, and the layer list's size before its paints. */
  const layers = stacked.flatMap(paint => paint.layers)
  const layerHeaderSize = 4 + layers.length * 4

  /** Where the layer list starts, and the table. */
  const layerListStart = colrHeaderSize + listSize
  const table = Buffer.alloc(layerListStart + (layers.length ? layerHeaderSize + layers.length * filledGlyphSize : 0))

  table.writeUInt16BE(1, 0)
  table.writeUInt32BE(colrHeaderSize, 14)
  table.writeUInt32BE(layers.length ? layerListStart : 0, 18)
  table.writeUInt32BE(sorted.length, colrHeaderSize)

  /** Where the next base paint starts, from the base glyph list, and the next stacked glyph's first layer. */
  let paintOffset = listHeaderSize
  let firstLayer = 0

  sorted.forEach(({ glyphId, layers: glyphLayers }, index) => {
    /** The glyph's record, and where its paint starts in the table. */
    const record = colrHeaderSize + 4 + index * 6
    const paintStart = colrHeaderSize + paintOffset

    table.writeUInt16BE(glyphId, record)
    table.writeUInt32BE(paintOffset, record + 2)

    if (glyphLayers.length > 1) {
      table.writeUInt8(1, paintStart)
      table.writeUInt8(glyphLayers.length, paintStart + 1)
      table.writeUInt32BE(firstLayer, paintStart + 2)
      firstLayer += glyphLayers.length
    } else {
      writeFilledGlyph(table, paintStart, glyphLayers[0].outlineId, glyphLayers[0].alpha)
    }

    paintOffset += basePaintSizes[index]
  })

  if (!layers.length) return table

  table.writeUInt32BE(layers.length, layerListStart)

  layers.forEach(({ outlineId, alpha }, index) => {
    /** Where the layer's paint starts, from the layer list. */
    const layerOffset = layerHeaderSize + index * filledGlyphSize

    table.writeUInt32BE(layerOffset, layerListStart + 4 + index * 4)
    writeFilledGlyph(table, layerListStart + layerOffset, outlineId, alpha)
  })

  return table
}

/**
 * Build a CPAL table with one palette of one black entry. The paints use only the text's color, but
 * renderers expect a palette beside a COLR table.
 * @returns {Buffer} The CPAL table.
 */
function buildCpal() {
  /** The table: its header, its one palette's first index, then its one color as blue, green, red, alpha. */
  const table = Buffer.alloc(18)

  table.writeUInt16BE(1, 2)
  table.writeUInt16BE(1, 4)
  table.writeUInt16BE(1, 6)
  table.writeUInt32BE(14, 8)
  table.writeUInt8(0xff, 17)
  return table
}

/**
 * Add up a table's data as 32-bit words, padding the end with zeros.
 * @param {Buffer} data - The data.
 * @returns {number} The checksum.
 */
function checksum(data) {
  /** The data padded to a whole number of words, and the running sum. */
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
  let sum = 0

  for (let offset = 0; offset < padded.length; offset += 4) sum = (sum + padded.readUInt32BE(offset)) >>> 0
  return sum
}

/**
 * Write a font from its tables, with a fresh table directory and checksums.
 * @param {number} version - The font's sfnt version.
 * @param {Map<string, Buffer>} tables - Each table's data by tag.
 * @returns {Buffer} The font.
 */
function writeFont(version, tables) {
  /** The tags in order, the directory's search fields, and the font so far. */
  const tags = [...tables.keys()].sort()
  const entrySelector = Math.floor(Math.log2(tags.length))
  const searchRange = 16 * 2 ** entrySelector
  const header = Buffer.alloc(12 + tags.length * 16)
  const parts = [header]
  let offset = header.length

  header.writeUInt32BE(version, 0)
  header.writeUInt16BE(tags.length, 4)
  header.writeUInt16BE(searchRange, 6)
  header.writeUInt16BE(entrySelector, 8)
  header.writeUInt16BE(tags.length * 16 - searchRange, 10)

  tags.forEach((tag, index) => {
    /** The table's data, with the head table's whole-font checksum cleared, and where its entry goes. */
    const data = Buffer.from(tables.get(tag))
    const entry = 12 + index * 16

    if (tag === 'head') data.writeUInt32BE(0, 8)

    header.write(tag, entry, 'latin1')
    header.writeUInt32BE(checksum(data), entry + 4)
    header.writeUInt32BE(offset, entry + 8)
    header.writeUInt32BE(data.length, entry + 12)
    parts.push(data, Buffer.alloc((4 - (data.length % 4)) % 4))
    offset += data.length + ((4 - (data.length % 4)) % 4)
  })

  /** The font, and where its head table starts. */
  const font = Buffer.concat(parts)
  const head = header.readUInt32BE(12 + tags.indexOf('head') * 16 + 8)

  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, head + 8)

  return font
}

/**
 * Add COLR and CPAL tables to a TrueType font so each painting glyph fills other glyphs' outlines
 * with the text's color, each at an opacity.
 * @param {Buffer} font - The TrueType font.
 * @param {GlyphPaint[]} paints - The paints.
 * @returns {Buffer} The font with the color tables.
 * @throws {Error} When a paint names a code point the font doesn't map, or two paints share a glyph.
 */
function addColorPaints(font, paints) {
  /** The font's tables, and its glyph ids by code point. */
  const tables = readTables(font)
  const glyphIds = readGlyphIds(tables.get('cmap'))

  /**
   * Find a code point's glyph id.
   * @param {number} codePoint - The code point.
   * @returns {number} The glyph id.
   * @throws {Error} When the font doesn't map the code point.
   */
  const glyphIdFor = codePoint => {
    if (!glyphIds.has(codePoint)) throw new Error(`The font has no glyph for U+${codePoint.toString(16).toUpperCase()}.`)
    return glyphIds.get(codePoint)
  }

  /** Each paint with glyph ids in place of code points. */
  const resolved = paints.map(({ codePoint, layers }) => ({
    glyphId: glyphIdFor(codePoint),
    layers: layers.map(({ outlineCodePoint, alpha }) => ({ outlineId: glyphIdFor(outlineCodePoint), alpha })),
  }))

  /** The painted glyph ids. */
  const painted = new Set(resolved.map(({ glyphId }) => glyphId))

  if (painted.size < resolved.length) throw new Error('Two painted code points share one glyph, so only one paint would show. Give their outlines different shapes or widths.')

  tables.set('COLR', buildColr(resolved))

  tables.set('CPAL', buildCpal())

  return writeFont(font.readUInt32BE(0), tables)
}

export { addColorPaints, readGlyphIds, readTables }
