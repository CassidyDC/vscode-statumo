/**
 * Fixture guard.
 * @file Find private data in a provider fixture: an absolute path, email address, ID or secret that isn't one of the named placeholders, or a string shaped like a JWT.
 */

/**
 * The IDs a fixture may hold: UUIDs, and longer IDs for keys such as `account_id`. Add one here
 * when a fixture needs another.
 * @type {readonly string[]}
 */
const placeholderIds = Object.freeze([
  '00000000-0000-7000-8000-000000000001',
  '00000000-0000-7000-8000-000000000002',
  '00000000-0000-7000-8000-000000000003',
  'placeholder-account-id-0001',
])

/**
 * The value a fixture holds under a key for a token, key or secret.
 * @type {string}
 */
const placeholderSecret = 'redacted'

/**
 * The folders an absolute path in a fixture may be in: working folders, and the home folder.
 * @type {readonly string[]}
 */
const placeholderFolders = Object.freeze(['/workspace', '/home/user'])

/**
 * The domain a fixture's email addresses use.
 * @type {string}
 */
const placeholderDomain = 'example.com'

/**
 * What private data looks like, each with what the guard calls it and whether a match is allowed.
 * A path is one that starts with `/` or a drive letter outside a URL, an ID is a UUID anywhere or a
 * string of 20 or more letters, digits, `-` and `_` under a key whose name ends in `id`, and a
 * secret is any string under a key whose name contains `token`, `key` or `secret`.
 * @type {ReadonlyArray<{ kind: string, pattern: RegExp, isAllowed: (match: RegExpMatchArray) => boolean }>}
 */
const rules = Object.freeze([
  {
    kind: 'absolute path',
    pattern: /(?<![\w.:/\\-])\/(?![/\s])[^\s"'<>]*/g,

    /**
     * Allow a path in a placeholder folder.
     * @param {RegExpMatchArray} match - The path.
     * @returns {boolean} True for a placeholder folder or a path inside one.
     */
    isAllowed: match => placeholderFolders.some(folder => match[0] === folder || match[0].startsWith(`${folder}/`)),
  },
  {
    kind: 'absolute path',
    pattern: /(?<![\w])[A-Za-z]:(?:\\\\|\\|\/)[^\s"'<>]*/g,

    /**
     * Allow no Windows path.
     * @returns {boolean} False.
     */
    isAllowed: () => false,
  },
  {
    kind: 'email address',
    pattern: /[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g,

    /**
     * Allow an address at the placeholder domain.
     * @param {RegExpMatchArray} match - The address, with its domain.
     * @returns {boolean} True at the placeholder domain.
     */
    isAllowed: match => match[1].toLowerCase() === placeholderDomain,
  },
  {
    kind: 'ID',
    pattern: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,

    /**
     * Allow a placeholder UUID.
     * @param {RegExpMatchArray} match - The UUID.
     * @returns {boolean} True for a placeholder.
     */
    isAllowed: match => placeholderIds.includes(match[0].toLowerCase()),
  },
  {
    kind: 'ID',
    pattern: /"[^"]*id"\s*:\s*"([A-Za-z0-9_-]{20,})"/gi,

    /**
     * Allow a placeholder ID.
     * @param {RegExpMatchArray} match - The key and value, with the value.
     * @returns {boolean} True for a placeholder.
     */
    isAllowed: match => placeholderIds.includes(match[1]),
  },
  {
    kind: 'secret',
    pattern: /"[^"]*(?:token|key|secret)[^"]*"\s*:\s*"((?:[^"\\]|\\.)*)"/gi,

    /**
     * Allow the placeholder secret.
     * @param {RegExpMatchArray} match - The key and value, with the value.
     * @returns {boolean} True for the placeholder.
     */
    isAllowed: match => match[1] === placeholderSecret,
  },
  {
    kind: 'JWT',
    pattern: /eyJ[\w-]*\.[\w-]+\.[\w-]*/g,

    /**
     * Allow no JWT.
     * @returns {boolean} False.
     */
    isAllowed: () => false,
  },
])

/**
 * Find the private data in a fixture's text. The text is searched as it is, so a truncated line is
 * checked too.
 * @param {string} text - The fixture's text.
 * @returns {{ kind: string, value: string }[]} Each match that isn't a placeholder, with what it is.
 */
function findPrivateData(text) {
  return rules.flatMap(({ kind, pattern, isAllowed }) => [...text.matchAll(pattern)]
    .filter(match => !isAllowed(match))
    .map(match => ({ kind, value: match[0] })))
}

export { findPrivateData, placeholderDomain, placeholderFolders, placeholderIds, placeholderSecret }
