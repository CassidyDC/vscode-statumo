/**
 * Journal text.
 * @file Turn prompts, replies and model IDs into the text of journal entries, and recognize the TODO trigger phrases.
 */

/**
 * The display name of each provider.
 * @type {Record<string, string>}
 */
const providerNames = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

/** The longest entry text and the longest short answer, in characters. */
const maxTextLength = 160
const maxAnswerLength = 100

/**
 * Pasted or injected content: tagged blocks and fenced code.
 * @type {RegExp[]}
 */
const blockPatterns = [/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, /```[\s\S]*?(?:```|$)/g]

/**
 * Strings that look like keys or tokens: known key prefixes, and long runs that mix letters and digits.
 * @type {RegExp[]}
 */
const secretPatterns = [
  /\b(?:sk|pk|rk)-[\w-]{12,}/g,
  /\b(?:gh[pousr]_|github_pat_|xox[abprs]-|AKIA|AIza|eyJ)[\w-]{10,}/g,
  /\b(?=\w*\d)(?=\w*[A-Za-z])\w{24,}\b/g,
]

/**
 * The trigger phrases at the start of a prompt, alone or followed by punctuation and further instructions.
 * @type {RegExp}
 */
const triggerPattern = /^\s*(next todo|all next todos|resume todo)\s*(?:$|[.,:;!\n–—-])/i

/**
 * The trigger each phrase stands for.
 * @type {Record<string, 'next' | 'all' | 'resume'>}
 */
const triggers = { 'next todo': 'next', 'all next todos': 'all', 'resume todo': 'resume' }

/**
 * Remove pasted and injected blocks from text.
 * @param {unknown} raw - The text, or nothing.
 * @returns {string} The text without the blocks.
 */
function stripBlocks(raw) {
  return blockPatterns.reduce((text, pattern) => text.replace(pattern, ' '), String(raw ?? ''))
}

/**
 * Cut text to a length at a word boundary, marking the cut with an ellipsis.
 * @param {string} text - The text.
 * @param {number} max - The most characters to keep.
 * @returns {string} The text, shortened when it was too long.
 */
function shorten(text, max) {
  if (text.length <= max) return text

  /** The text cut at the limit, and where its last full word ends. */
  const cut = text.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')

  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?\\-]+$/, '')}…`
}

/**
 * Strip or escape the Markdown that could break a list item or trip the linter.
 * @param {string} line - One line of text.
 * @returns {string} The line with list and heading markers and backticks removed, `*` and `<` escaped, and bare URLs bracketed.
 */
function cleanMarkup(line) {
  return line
    .replace(/^(?:\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+)+/, '')
    .replace(/`/g, '')
    .replace(/[*<]/g, '\\$&')
    .replace(/(?<![(<\w])https?:\/\/[^\s)>\]]+/g, url => {
      /** The URL without the sentence punctuation that follows it. */
      const bare = url.replace(/[.,;:!?]+$/, '')

      return `<${bare}>${url.slice(bare.length)}`
    })
}

/**
 * Turn a prompt or a reply into one clean line of entry text.
 * @param {unknown} raw - The prompt or reply.
 * @param {number} [max] - The most characters to keep.
 * @returns {string} The first line that says something, without pasted blocks, secrets or markup, shortened to fit.
 */
function cleanText(raw, max = maxTextLength) {
  /** The first line that says something, once the pasted blocks are gone. */
  const firstLine = stripBlocks(raw).split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''

  /** The line with secrets replaced. */
  const redacted = secretPatterns.reduce((text, pattern) => text.replace(pattern, '[redacted]'), firstLine)

  return shorten(cleanMarkup(redacted).replace(/\s+/g, ' ').trim(), max)
}

/**
 * Take the short answer from an agent's final reply.
 * @param {unknown} reply - The reply.
 * @returns {string} Its first sentence, cleaned and shortened, or an empty string.
 */
function shortAnswer(reply) {
  /** The reply's first line, cleaned. */
  const line = cleanText(reply, Infinity)

  return shorten(line.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? line, maxAnswerLength)
}

/**
 * Derive a model's display name from its ID.
 * @param {unknown} id - The model ID, such as `claude-opus-5-5`, or a display name.
 * @returns {string} The name, such as "Opus 5.5", or an empty string when the ID says nothing.
 */
function modelName(id) {
  /** The ID without a bracketed tag, a vendor prefix or a date suffix. */
  const slug = String(id ?? '').trim().replace(/\[[^\]]*\]$/, '').replace(/^claude-/i, '').replace(/-\d{8}$/, '')

  if (slug === '' || /^(?:auto|default|unknown)$/i.test(slug)) return ''

  if (/\s/.test(slug)) return slug

  /**
   * The ID's parts, with runs of plain numbers joined by dots.
   * @type {string[]}
   */
  const parts = []

  for (const part of slug.split('-')) {
    if (/^\d+$/.test(part) && /^\d+(?:\.\d+)*$/.test(parts.at(-1) ?? '')) parts[parts.length - 1] += `.${part}`
    else parts.push(part)
  }

  /** The parts as words. */
  const words = parts.map(part => (/^gpt$/i.test(part) ? 'GPT' : part.charAt(0).toUpperCase() + part.slice(1)))
  return words[0] === 'GPT' && words.length > 1 ? [`GPT-${words[1]}`, ...words.slice(2)].join(' ') : words.join(' ')
}

/**
 * Recognize a TODO trigger at the start of a prompt.
 * @param {unknown} prompt - The prompt.
 * @returns {'next' | 'all' | 'resume' | null} The trigger, or null when the prompt isn't one.
 */
function matchTrigger(prompt) {
  /** The phrase the prompt starts with. */
  const phrase = stripBlocks(prompt).match(triggerPattern)?.[1]

  return phrase ? triggers[phrase.toLowerCase()] : null
}

export { cleanText, matchTrigger, maxAnswerLength, modelName, providerNames, shortAnswer }
