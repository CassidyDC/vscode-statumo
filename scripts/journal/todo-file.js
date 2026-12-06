/**
 * TODO file edits.
 * @file Read the items in TODO.md and move them between Next and In Progress, leaving every other line as it was.
 */

/**
 * The session note that ends an In Progress item's first line, capturing the provider and the session.
 * @type {RegExp}
 */
const sessionPattern = / \((Claude|Codex|Antigravity) session: ([^()]+)\)\s*$/

/**
 * A problem with the TODO file's structure.
 */
class TodoError extends Error {}

/**
 * An item in a section.
 * @typedef {object} Block
 * @property {number} start - The index of the item's first line.
 * @property {number} end - The index after its last line.
 */

/**
 * An In Progress item.
 * @typedef {object} ProgressItem
 * @property {string} task - The item's text, continuation lines included.
 * @property {string} [provider] - The provider named in its session note.
 * @property {string} [session] - The session named in its session note.
 */

/**
 * Split the file into lines.
 * @param {string} text - The file's content.
 * @returns {{ lines: string[], eol: string }} The lines without the final newline, and the file's line ending.
 */
function splitLines(text) {
  /** The file's line ending. */
  const eol = text.includes('\r\n') ? '\r\n' : '\n'

  return { lines: text.replace(/\r?\n$/, '').split(/\r?\n/), eol }
}

/**
 * Find a section and its items. Only top-level `-` lines are items; notes are left alone.
 * @param {string[]} lines - The file's lines.
 * @param {string} name - The section's name.
 * @returns {{ heading: number, end: number, items: Block[] }} The heading's index, the index after the section, and its items.
 * @throws {TodoError} When the file has no such section.
 */
function findSection(lines, name) {
  /** The index of the section's heading. */
  const heading = lines.findIndex(line => line.trim().toLowerCase() === `## ${name.toLowerCase()}`)

  if (heading === -1) throw new TodoError(`docs/tasks/TODO.md has no "## ${name}" section.`)

  /** The index of the next heading, or the end of the file. */
  const next = lines.findIndex((line, index) => index > heading && /^#{1,2} /.test(line))
  const end = next === -1 ? lines.length : next

  /**
   * The section's items.
   * @type {Block[]}
   */
  const items = []

  for (let index = heading + 1; index < end; index += 1) {
    if (!lines[index].startsWith('- ')) continue

    /** The index after the item's continuation lines. */
    let last = index + 1

    while (last < end && /^\s+\S/.test(lines[last])) last += 1

    items.push({ start: index, end: last })
    index = last - 1
  }

  return { heading, end, items }
}

/**
 * Read an item's text.
 * @param {string[]} lines - The file's lines.
 * @param {Block} block - The item.
 * @returns {{ first: string, task: string, provider?: string, session?: string }} Its first line without the marker, checkbox and session note; its whole text; and whose it is.
 */
function readItem(lines, block) {
  /** The first line without its marker and checkbox, and the session note at its end. */
  const marked = lines[block.start].replace(/^- (?:\[[ xX]\] )?/, '')
  const [, provider, session] = marked.match(sessionPattern) ?? []

  /** The first line without the session note. */
  const first = marked.replace(sessionPattern, '').trimEnd()

  return { first, task: [first, ...lines.slice(block.start + 1, block.end).map(line => line.trim())].join('\n'), provider, session }
}

/**
 * Remove lines, and one of the blank lines the removal leaves side by side.
 * @param {string[]} lines - The file's lines, changed in place.
 * @param {Block} block - The lines to remove.
 * @returns {void}
 */
function removeBlock(lines, { start, end }) {
  lines.splice(start, end - start)

  if (start > 0 && lines[start - 1].trim() === '' && (start >= lines.length || lines[start].trim() === '')) lines.splice(start - 1, 1)
}

/**
 * Add an item to the end of a section, with blank lines around the list.
 * @param {string[]} lines - The file's lines, changed in place.
 * @param {string} name - The section's name.
 * @param {string[]} added - The item's lines.
 * @returns {void}
 */
function appendToSection(lines, name, added) {
  /** The section, and the index of its last line that carries content. */
  const { heading, end } = findSection(lines, name)
  let last = end - 1

  while (last > heading && lines[last].trim() === '') last -= 1

  /** Whether the item continues a list, which needs no blank line before it. */
  const continuesList = last > heading && /^(?:- |\s)/.test(lines[last])

  /** The item, with a blank line before it and one after it where the file has none. */
  const placed = [...(continuesList ? [] : ['']), ...added, ...(last + 1 < lines.length && lines[last + 1].trim() !== '' ? [''] : [])]

  lines.splice(last + 1, 0, ...placed)
}

/**
 * List the In Progress items.
 * @param {string} text - The file's content.
 * @returns {ProgressItem[]} The items, in file order.
 * @throws {TodoError} When the file has no In Progress section.
 */
function inProgress(text) {
  /** The file's lines. */
  const { lines } = splitLines(text)

  return findSection(lines, 'In Progress').items.map(block => {
    /** The item's text and owner. */
    const { task, provider, session } = readItem(lines, block)

    return { task, provider, session }
  })
}

/**
 * Move the first Next item to In Progress.
 * @param {string} text - The file's content.
 * @param {string} note - The session note, such as "Claude session: abc".
 * @returns {{ text: string, task: string } | null} The new content and the item's text, or null when Next is empty.
 * @throws {TodoError} When a section is missing.
 */
function claimNext(text, note) {
  /** The file's lines, and the first Next item. */
  const { lines, eol } = splitLines(text)
  const [block] = findSection(lines, 'Next').items

  findSection(lines, 'In Progress')

  if (!block) return null

  /** The item's text, and its continuation lines as written. */
  const { first, task } = readItem(lines, block)
  const rest = lines.slice(block.start + 1, block.end)

  removeBlock(lines, block)
  appendToSection(lines, 'In Progress', [`- [ ] ${first} (${note})`, ...rest])

  return { text: lines.join(eol) + eol, task }
}

/**
 * Remove a session's In Progress item.
 * @param {string} text - The file's content.
 * @param {string} session - The session that owns the item.
 * @returns {{ text: string, task: string } | null} The new content and the item's text, or null when the session has no item.
 * @throws {TodoError} When the file has no In Progress section.
 */
function closeItem(text, session) {
  /** The file's lines, and the session's item. */
  const { lines, eol } = splitLines(text)
  const block = findSection(lines, 'In Progress').items.find(item => readItem(lines, item).session === session)

  if (!block) return null

  /** The item's text. */
  const { task } = readItem(lines, block)

  removeBlock(lines, block)

  return { text: lines.join(eol) + eol, task }
}

/**
 * Hand an In Progress item to another session.
 * @param {string} text - The file's content.
 * @param {string} note - The new session note.
 * @param {string} [fromSession] - The session that owns the item, or the first item when omitted.
 * @returns {{ text: string, task: string } | null} The new content and the item's text, or null when there's no such item.
 * @throws {TodoError} When the file has no In Progress section.
 */
function transferItem(text, note, fromSession) {
  /** The file's lines, and the item to hand over. */
  const { lines, eol } = splitLines(text)
  const { items } = findSection(lines, 'In Progress')
  const block = fromSession ? items.find(item => readItem(lines, item).session === fromSession) : items[0]

  if (!block) return null

  /** The item's text. */
  const { first, task } = readItem(lines, block)

  lines[block.start] = `- [ ] ${first} (${note})`

  return { text: lines.join(eol) + eol, task }
}

/**
 * Whether an item only asks a question.
 * @param {string} task - The item's text.
 * @returns {boolean} True when it ends with a question mark.
 */
function isQuestion(task) {
  return task.trimEnd().endsWith('?')
}

export { claimNext, closeItem, inProgress, isQuestion, TodoError, transferItem }
