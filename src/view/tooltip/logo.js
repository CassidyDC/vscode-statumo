/**
 * Tooltip logo.
 * @file Build the Statumo logo as an image a hover tooltip shows at the start of its title.
 */

import { readFileSync } from 'node:fs'

/**
 * The part of the logo's 256px canvas that the gauge covers, down to the ends of its arc. The
 * image is cropped to it so the gauge fills the image and its ends rest on the title's baseline,
 * where the hover sets an image's bottom edge and the sanitizer keeps no style that could move it.
 * @type {{ x: number, y: number, width: number, height: number }}
 */
const logoCrop = { x: 14, y: 38, width: 228, height: 174 }

/**
 * How many pixels tall the logo is drawn, a little taller than the title's capital letters.
 * @type {number}
 */
const logoHeight = 16

/**
 * How many pixels wide the logo is drawn, keeping the crop's proportions.
 * @type {number}
 */
const logoWidth = Math.round(logoHeight * logoCrop.width / logoCrop.height)

/** The logo's SVG, read once from the image the extension ships. */
const logoSource = readFileSync(new URL('../../../images/logo.svg', import.meta.url), 'utf8')

/** The logo's SVG inside an outer SVG whose view box crops it to the gauge. */
const croppedLogo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${logoCrop.x} ${logoCrop.y} ${logoCrop.width} ${logoCrop.height}">${logoSource}</svg>`

/**
 * The logo as HTML the hover sanitizer keeps: an image whose source is a data URI, which loads
 * the same in local and remote windows, where a file path would name a file on the wrong machine.
 * Its text alternative is empty, since the title beside it already names Statumo.
 * @type {string}
 */
const logoImage = `<img src="data:image/svg+xml;base64,${Buffer.from(croppedLogo).toString('base64')}" width="${logoWidth}" height="${logoHeight}" alt="">`
export { logoImage }
