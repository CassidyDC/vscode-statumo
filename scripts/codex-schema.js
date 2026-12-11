/**
 * Codex app server schema check.
 * @file Check that the Codex app server schema at the latest release and at `main` still defines every name Statumo sends and reads, or check a schema file given with `--file`.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { initializedNotification, sentRequests, threadNotifications, threadRequests } from '../src/providers/codex/protocol.js'
import { codexSamples } from '../test/support/codex-samples.js'
import { findMissing } from './codex-schema/check.js'
import { createTerminalProgress } from './terminal-progress.js'

/**
 * The public repository the schema comes from, and the bundled schema's path in it.
 * @type {{ repository: string, schemaPath: string }}
 */
const source = { repository: 'openai/codex', schemaPath: 'codex-rs/app-server-protocol/schema/json/codex_app_server_protocol.schemas.json' }

/**
 * How long one download may take, in milliseconds.
 * @type {number}
 */
const fetchTimeoutMs = 30_000

/**
 * The methods to look for besides the samples' own: every one Statumo sends or reads.
 * @type {import('./codex-schema/check.js').CheckedMethods}
 */
const methods = {
  requests: [...sentRequests.map(request => request.method), ...Object.values(threadRequests)],
  notifications: Object.values(threadNotifications),
  clientNotifications: [initializedNotification],
}

/**
 * A download that failed, which says nothing about the schema.
 */
class FetchError extends Error {}

/**
 * Download a URL's body, sending the GitHub token to GitHub's API when there is one.
 * @param {string} url - The URL.
 * @param {Record<string, string>} [headers] - Extra request headers.
 * @returns {Promise<string>} The body.
 * @throws {FetchError} When the request fails or answers with an error status.
 */
async function download(url, headers = {}) {
  /** The token, sent only to GitHub's API. */
  const token = url.startsWith('https://api.github.com/') ? process.env.GITHUB_TOKEN : undefined

  /** The response. */
  let response

  try {
    response = await fetch(url, { headers: { 'User-Agent': 'statumo-schema-check', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, signal: AbortSignal.timeout(fetchTimeoutMs) })
  } catch (error) {
    throw new FetchError(`Couldn't fetch ${url}: ${error.message}`)
  }

  if (!response.ok) throw new FetchError(`Couldn't fetch ${url}: HTTP ${response.status}`)

  return response.text()
}

/**
 * Parse a downloaded schema.
 * @param {string} text - The schema's text.
 * @param {string} from - Where it came from, for the error.
 * @returns {object} The schema.
 * @throws {FetchError} When the text isn't JSON.
 */
function parseSchema(text, from) {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new FetchError(`The schema from ${from} isn't JSON: ${error.message}`)
  }
}

/**
 * Find the refs to check: the latest release's tag, and the commit `main` is on.
 * @returns {Promise<{ name: string, ref: string }[]>} Each ref's name and the ref to read the schema at.
 * @throws {FetchError} When GitHub's API can't be read.
 */
async function findRefs() {
  /** The latest release's tag, and `main`'s commit. */
  const release = parseSchema(await download(`https://api.github.com/repos/${source.repository}/releases/latest`), 'the latest release')
  const mainCommit = (await download(`https://api.github.com/repos/${source.repository}/commits/main`, { Accept: 'application/vnd.github.sha' })).trim()

  if (typeof release?.tag_name !== 'string' || !release.tag_name) throw new FetchError('The latest release has no tag.')

  if (!/^[0-9a-f]{40}$/.test(mainCommit)) throw new FetchError('GitHub didn\'t give main\'s commit.')

  return [{ name: release.tag_name, ref: release.tag_name }, { name: `main (${mainCommit.slice(0, 12)})`, ref: mainCommit }]
}

/**
 * Append Markdown to the GitHub Actions job summary, when the script runs in a job.
 * @param {string} markdown - The text.
 * @returns {Promise<void>}
 */
async function writeSummary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
}

/**
 * Describe each schema's result as Markdown.
 * @param {{ name: string, missing: string[] }[]} results - Each schema's name and what it lacks.
 * @returns {string} The report.
 */
function formatReport(results) {
  /** Whether any schema lacks a name. */
  const hasMissing = results.some(result => result.missing.length)

  /** One section per schema. */
  const sections = results.map(({ name, missing }) => missing.length
    ? `### ${name}\n\nMissing ${missing.length === 1 ? 'one name' : `${missing.length} names`}:\n\n${missing.map(item => `- \`${item}\``).join('\n')}`
    : `### ${name}\n\nDefines every name Statumo sends and reads.`)

  /** What a missing name means. */
  const advice = hasMissing
    ? '\n\nThe Codex extension can ship a different build. Before changing Statumo, generate its schema with `codex app-server generate-json-schema --out <folder>` from the extension\'s own Codex, with `CODEX_HOME` set to an empty folder, and check it with `npm run check:codex-schema -- --file <folder>/codex_app_server_protocol.schemas.json`.'
    : ''
  return `## Codex app server schema\n\n${sections.join('\n\n')}${advice}`
}

/**
 * Read the schemas, check them, and report. Exits with 1 when a schema lacks a name, and 2 when a
 * schema couldn't be read, which isn't an upstream change.
 * @returns {Promise<void>}
 */
async function main() {
  /** A schema file to check in place of the repository's, from `--file <path>`. */
  const fileIndex = process.argv.indexOf('--file')
  const file = fileIndex >= 0 ? process.argv[fileIndex + 1] : undefined

  if (fileIndex >= 0 && !file) {
    console.error('Name the schema file after --file.')
    process.exitCode = 2
    return
  }

  /** The progress shown while the schemas download. */
  const progress = createTerminalProgress(file ? `Reading ${file}` : `Finding ${source.repository}'s latest release`)

  /** Each schema's name and what it lacks. */
  const results = []

  try {
    if (file) {
      /** The schema file's text. */
      const text = await fs.readFile(path.resolve(file), 'utf8').catch(error => {
        throw new FetchError(`Couldn't read ${file}: ${error.message}`)
      })
      results.push({ name: file, missing: findMissing(parseSchema(text, file), codexSamples, methods) })
    } else {
      for (const { name, ref } of await findRefs()) {
        progress.update(`Reading the app server schema at ${name}`)

        /** The schema's text at this ref. */
        const text = await download(`https://raw.githubusercontent.com/${source.repository}/${encodeURIComponent(ref)}/${source.schemaPath}`)

        results.push({ name, missing: findMissing(parseSchema(text, name), codexSamples, methods) })
      }
    }
  } catch (error) {
    progress.stop()

    /** What went wrong, which says nothing about whether the protocol changed. */
    const message = error instanceof FetchError
      ? `${error.message}\n\nThe schema couldn't be read, so this run says nothing about whether the Codex app server changed. Run it again later.`
      : `The schema couldn't be checked: ${error.message}\n\nIts format may have changed, so check it by hand.`

    console.error(message)
    await writeSummary(`## Codex app server schema\n\n${message}`)
    process.exitCode = 2

    return
  }

  progress.stop()

  /** The report. */
  const report = formatReport(results)

  console.log(report)
  await writeSummary(report)

  if (results.some(result => result.missing.length)) process.exitCode = 1
}

await main()
