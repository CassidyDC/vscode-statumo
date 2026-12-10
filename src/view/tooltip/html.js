/**
 * Tooltip HTML pieces.
 * @file Build the escaped text, progress bars, and tables a hover tooltip is made of, within what the hover sanitizer keeps.
 */

/**
 * Minimum width in pixels for a tooltip section with a progress bar.
 * @type {number}
 */
const barWidth = 325

/** Transparent 1×1 GIF for sizing the colored spans with HTML image width attributes. */
const barSpacer = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * How many times a tooltip progress bar's text is made smaller, from the sixth-level heading's
 * 8.7px to about 4.2px, which sets how tall the bar's background is: about 5px.
 * @type {number}
 */
const barShrinks = 4

/**
 * How many pixels the corners of a progress bar's fill and track are rounded by.
 * @type {number}
 */
const barRadius = 2

/**
 * Theme colors for a progress bar's fill, by warning level: the primary button's color, the theme's
 * main interactive color, or the warning or error color.
 * @type {Record<'normal' | 'warning' | 'error', string>}
 */
const barFills = {
  normal: 'var(--vscode-button-background)',
  warning: 'var(--vscode-editorWarning-foreground)',
  error: 'var(--vscode-editorError-foreground)',
}

/**
 * Theme color for the unfilled part of a progress bar: the hover's border, which is opaque so the fill covers it.
 * @type {string}
 */
const barTrack = 'var(--vscode-editorHoverWidget-border)'

/**
 * How many pixels tall the empty row above each section heading is.
 *
 * The hover pulls whatever follows a rule up by 4px, and the sanitizer drops padding and margin
 * styles, so this row's `height` attribute is what keeps a heading off the rule above it.
 * @type {number}
 */
const headingGap = 8

/**
 * How many pixels wide the empty column between the footer's labels and details is, since the
 * hover sanitizer drops padding styles.
 * @type {number}
 */
const footerColumnGap = 12

/**
 * How many pixels tall the empty row after the footer's last row is. With the row's own spacing
 * and padding, it leaves as much space below the footer as there is above the title.
 * @type {number}
 */
const footerEndGap = 1

/**
 * How many pixels tall the empty row above a section's status is. The hover drops the top margin
 * of a paragraph that starts a table cell, so this row spaces the status from the label as far as
 * the amount's heading margin does.
 * @type {number}
 */
const statusGap = 3

/**
 * Escape text so HTML shows it literally, for text inside HTML blocks, where Markdown escapes don't apply.
 * @param {string} text - The text to escape.
 * @returns {string} The escaped text.
 */
function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * Show escaped text in the theme's dimmer description color.
 * @param {string} text - The escaped text.
 * @returns {string} The text's HTML.
 */
function dim(text) {
  return `<span style="color:var(--vscode-descriptionForeground);">${text}</span>`
}

/**
 * Draw the track and fill as rounded backgrounds on inline spans. The hover sanitizer keeps
 * image width attributes, so transparent images size the spans relative to the containing row.
 *
 * Nested small text keeps the backgrounds thin. The bar sits in a sixth-level heading, whose lines are
 * only a little taller than its text, where other lines are 19px, and whose top margin merges with
 * the bottom margin of the amount's heading above it, so the bar sits close under the amount.
 * @param {number} percent - How full the bar is, from 0 to 100.
 * @param {'error' | 'warning' | null} [level] - The warning level that colors the fill.
 * @returns {string} The bar's HTML.
 */
function progressBar(percent, level = null) {
  /** The fill's percentage of the row's width. */
  const filled = Math.max(0, Math.min(100, percent))

  /**
   * Draw a rounded background behind its contents.
   * @param {string} color - The background's color.
   * @param {string} content - The span's contents.
   * @returns {string} The span's HTML.
   */
  const run = (color, content) => `<span style="background-color:${color};border-radius:${barRadius}px;">${content}</span>`

  /**
   * Size a segment without adding visible content.
   * @param {number} width - The segment's percentage of the row's width.
   * @returns {string} The spacer's HTML.
   */
  const spacer = width => `<img src="${barSpacer}" width="${width}%" height="1" alt="">`

  /** The filled and unfilled portions of the track. */
  const fill = filled ? run(barFills[level ?? 'normal'], spacer(filled)) : ''
  const rest = filled < 100 ? spacer(100 - filled) : ''

  return `<h6>${'<small>'.repeat(barShrinks)}${run(barTrack, fill + rest)}${'</small>'.repeat(barShrinks)}</h6>`
}

/**
 * Format a section's amount as a second-level heading, the only way a hover shows text larger than
 * normal: the percent, then a dimmed word made smaller twice.
 * @param {number} percent - The percent.
 * @param {string} word - What the percent measures, such as `used`, unescaped.
 * @returns {string} The amount's HTML.
 */
function amount(percent, word) {
  return `<h2>${percent}% ${dim(`<small><small>${escapeHtml(word)}</small></small>`)}</h2>`
}

/**
 * Build an empty table row that spaces the rows around it, such as the one that starts a section's
 * table and spaces it from the rule above.
 * @param {number} columns - How many columns the row spans.
 * @param {number} [height] - How many pixels tall the row is.
 * @param {number | null} [width] - The cell's preferred width in pixels, if specified.
 * @returns {string} The row's HTML.
 */
function gapRow(columns, height = headingGap, width = null) {
  return `<tr><td colspan="${columns}" height="${height}"${width ? ` width="${width}"` : ''}></td></tr>`
}

/**
 * Build the tooltip's title with the tool's icon on the left and the dimmed Statumo label and
 * optional refresh control on the right. Use a full-width table to match the section insets.
 *
 * The control gets its own cell, outside the label's heading, so the cell centers it on the row.
 * Inside the heading, the hover aligns the icon on the middle of the lowercase letters, which sits it
 * below the label's middle, and its sanitizer won't let an icon's alignment change. The label's and
 * control's cells shrink to fit, so the heading's cell takes the spare width and they stay together
 * on the right.
 * @param {string} text - The title, unescaped.
 * @param {string | null} [link] - The link, as HTML, or null for none.
 * @param {string | null} [icon] - The tool icon id, or null for none.
 * @returns {string} The title's HTML.
 */
function tooltipTitle(text, link = null, icon = null) {
  /** The heading's cell. */
  const heading = `<td><h2>${icon ? `<span class="codicon codicon-${icon}"></span>\u00a0` : ''}${escapeHtml(text)}</h2></td>`

  /** The label, in a smaller text size. */
  const label = `<h2><small>${dim('Statumo')}</small></h2>`

  if (!link) return `<table width="100%"><tr>${heading}<td align="right">${label}</td></tr></table>`

  return `<table width="100%"><tr>${heading}<td align="right" width="1">${label}</td><td width="1">${link}</td></tr></table>`
}

/**
 * Build a section's label: its icon, then its name. The icon is a codicon span, which the hover
 * sanitizer keeps when the icon id has only letters and hyphens.
 * @param {string} icon - The icon id, such as `statumo-context-symbol`.
 * @param {string} text - The label's text, unescaped.
 * @returns {string} The label's HTML.
 */
function sectionLabel(icon, text) {
  return `<span class="codicon codicon-${icon}"></span>\u00a0${escapeHtml(text)}`
}

/**
 * Dim and escape a section's note.
 * @param {string | null} note - The note, unescaped, or null for none.
 * @returns {string | null} The note's HTML, or null.
 */
function dimNote(note) {
  return note ? dim(escapeHtml(note)) : null
}

/**
 * Build a link that runs a command when clicked. The hover only runs commands it's trusted to run.
 * @param {string} command - The command's id.
 * @param {string} text - The link's text, unescaped.
 * @param {string | null} [title] - What the link does, unescaped, which shows when the pointer rests on it, or null for none.
 * @returns {string} The link's HTML.
 */
function commandLink(command, text, title = null) {
  return `<a href="command:${command}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text)}</a>`
}

/**
 * Build an icon link that runs a command when clicked.
 * @param {string} command - The command's id.
 * @param {string} icon - The codicon id, such as `refresh`.
 * @param {string} title - What the link does, unescaped.
 * @returns {string} The link's HTML.
 */
function commandIconLink(command, icon, title) {
  return `<a href="command:${command}" title="${escapeHtml(title)}"><span class="codicon codicon-${icon}"></span></a>`
}

/**
 * Format a count as a second-level heading, like an amount: the number, then a dimmed word made smaller twice.
 * @param {number} count - The count.
 * @param {string} word - What is counted, such as `available`, unescaped.
 * @returns {string} The count's HTML.
 */
function countAmount(count, word) {
  return `<h2>${count} ${dim(`<small><small>${escapeHtml(word)}</small></small>`)}</h2>`
}

/**
 * Build a section's table: an empty row that spaces it from the rule above, a bold label with an
 * optional dimmed note aligned to the right edge, then the content across the full width, or with an
 * optional detail aligned to the right edge across from it. Any bar below that detail spans both cells.
 *
 * A full-width table is the only way the hover sanitizer allows right alignment, so the note and detail
 * end where the bar ends. The content sits in the table too, so it has the same inset as the label and
 * note, since the sanitizer won't let table cells lose their default padding and spacing.
 * @param {string} label - The section's label, as HTML.
 * @param {string | null} note - The note across from the label, as HTML, or null for none.
 * @param {string} content - The section's content, as HTML.
 * @param {number} contentGap - How many pixels tall the empty row above the content is, or 0 for none.
 * @param {string | null} [detail] - A note or link across from the content, as HTML, or null for none.
 * @param {string | null} [bar] - The bar below the content, as HTML, or null for none.
 * @returns {string} The section's HTML.
 */
function sectionTable(label, note, content, contentGap, detail = null, bar = null) {
  /** How many columns the table has, and the note's table cell. */
  const columns = note || detail ? 2 : 1
  const noteCell = note ? `<td align="right">${note}</td>` : ''

  /** The row that holds the label and note, the empty row above the content, and the content's row. */
  const heading = `<tr><td><b>${label}</b></td>${noteCell}</tr>`
  const spacer = contentGap ? gapRow(columns, contentGap) : ''
  const body = detail ? `<tr><td>${content}</td><td align="right">${detail}</td></tr>` : `<tr><td colspan="${columns}">${content}${bar ?? ''}</td></tr>`
  const barRow = detail && bar ? `<tr><td colspan="${columns}">${bar}</td></tr>` : ''

  return `<table width="100%">${gapRow(columns, headingGap, bar ? barWidth : null)}${heading}${spacer}${body}${barRow}</table>`
}

/**
 * Build one tooltip section: the label and an optional note, the amount, then an optional bar.
 * @param {string} label - The section's label, as HTML.
 * @param {string | null} note - The note across from the label, unescaped, or null for none.
 * @param {string} value - The section's amount, as HTML.
 * @param {string | null} bar - The section's progress bar, or null for none.
 * @param {string | null} [detail] - The note across from the amount, unescaped, or null for none.
 * @returns {string} The section's HTML.
 */
function tooltipSection(label, note, value, bar, detail = null) {
  return sectionTable(label, dimNote(note), value, 0, dimNote(detail), bar)
}

/**
 * Build one tooltip section that shows a count with an optional link across from it: the label
 * and an optional note, then the count, with the link aligned to the right edge in the hover's normal text.
 * @param {string} label - The section's label, as HTML.
 * @param {string | null} note - The note across from the label, unescaped, or null for none.
 * @param {string} value - The section's count, as HTML.
 * @param {string | null} link - The link across from the count, as HTML, or null for none.
 * @returns {string} The section's HTML.
 */
function countSection(label, note, value, link) {
  return sectionTable(label, dimNote(note), value, 0, link)
}

/**
 * Build one tooltip section that shows a dimmed status in place of an amount: the label and an
 * optional note, the status, then an optional bar.
 * @param {string} label - The section's label, as HTML.
 * @param {string | null} note - The note across from the label, unescaped, or null for none.
 * @param {string} text - The status, unescaped.
 * @param {string | null} bar - The section's progress bar, or null for none.
 * @returns {string} The section's HTML.
 */
function statusSection(label, note, text, bar) {
  return sectionTable(label, dimNote(note), `<p>${dim(escapeHtml(text))}</p>${bar ?? ''}`, statusGap)
}

/**
 * Build one footer table row: a dimmed label, the gap column, then the dimmed detail.
 * @param {string} label - The row's label, unescaped.
 * @param {string} detail - The row's detail, unescaped.
 * @returns {string} The row's HTML.
 */
function footerRow(label, detail) {
  return `<tr><td>${dim(escapeHtml(label))}</td><td width="${footerColumnGap}"></td><td>${dim(escapeHtml(detail))}</td></tr>`
}

export { amount, commandIconLink, commandLink, countAmount, countSection, dim, escapeHtml, footerEndGap, footerRow, gapRow, progressBar, sectionLabel, statusSection, tooltipSection, tooltipTitle }
