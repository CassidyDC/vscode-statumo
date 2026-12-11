/**
 * Codex fixture replay tests.
 * @file Replay each saved Codex session log under `fixtures/codex/` through the reader the extension uses, check what the item shows against the expected reading beside it, and check that the next valid line restores the reading.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { createCodexReader } from '../../src/providers/codex/index.js'
import { buildItemView } from '../../src/view/item-view.js'

/**
 * The folder of saved Codex inputs. Each `<version>-<case>.jsonl` is the smallest session log that
 * shows the case on that Codex version, and `<version>-<case>.expected.json` beside it holds what
 * the item shows for it.
 * @type {string}
 */
const fixtures = path.join(import.meta.dirname, 'fixtures', 'codex')

/**
 * The time each fixture is read at, after its lines and before its windows reset.
 * @type {Date}
 */
const now = new Date('2026-11-22T10:00:00.000Z')

/**
 * The session the fixtures log, as their `session_meta` lines name it.
 * @type {string}
 */
const sessionId = '00000000-0000-7000-8000-000000000001'

/**
 * A valid token count newer than every fixture's lines, which restores the reading.
 * @type {string}
 */
const validLine = JSON.stringify({
  timestamp: '2026-11-22T09:30:00.000Z',
  type: 'event_msg',
  payload: {
    type: 'token_count',
    info: { last_token_usage: { total_tokens: 60_000 }, model_context_window: 400_000 },
    rate_limits: {
      limit_id: 'codex',
      primary: { used_percent: 50, window_minutes: 300, resets_at: 1_795_348_800 },
      secondary: { used_percent: 25, window_minutes: 10_080, resets_at: 1_795_737_600 },
      plan_type: 'plus',
    },
  },
})

/**
 * The item's settings, which the defaults match.
 * @type {{ warningThreshold: number, errorThreshold: number }}
 */
const settings = { warningThreshold: 25, errorThreshold: 10 }

/**
 * The temporary Codex homes the fixtures are copied into.
 * @type {string}
 */
let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-codex-fixtures-'))
})

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/**
 * Read the Codex usage and what the item shows for it.
 * @param {ReturnType<typeof createCodexReader>} reader - The reader.
 * @param {string} homeDirectory - The Codex home folder.
 * @returns {Promise<{ text: string, label: string, failure: string | null, isKept: boolean }>} The item's text and label, why the logs failed, and whether the limits are kept from before.
 */
async function readItem(reader, homeDirectory) {
  /** The usage, and the item built from it. */
  const usage = await reader({ homeDirectory, folders: ['/workspace/project'], now })
  const view = buildItemView({ label: 'Codex', name: 'Codex' }, usage, settings, now)

  return { text: view.text, label: view.label, failure: reader.failures().logs, isKept: Boolean(usage.limits.fiveHour?.isKept) }
}

/**
 * The fixtures' names, without their extension.
 * @type {string[]}
 */
const names = (await fs.readdir(fixtures)).filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -'.jsonl'.length)).sort()

test('Codex fixtures: every saved log has its expected reading beside it, and the three cases are covered', async () => {
  for (const name of names) await fs.access(path.join(fixtures, `${name}.expected.json`))

  for (const kind of ['added-field', 'missing-field', 'truncated-write']) assert.ok(names.some(name => name.endsWith(`-${kind}`)), `no fixture for ${kind}`)
})

for (const name of names) {
  test(`Codex fixtures: ${name} shows its expected reading, and the next valid line restores it`, async () => {
    /** What the item should show, and the session log the fixture becomes. */
    const { case: description, ...expected } = JSON.parse(await fs.readFile(path.join(fixtures, `${name}.expected.json`), 'utf8'))
    const homeDirectory = path.join(root, name)

    /** Today's log folder, as the reader looks for it. */
    const day = path.join(homeDirectory, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'))
    const logPath = path.join(day, `rollout-2026-11-22T09-00-00-${sessionId}.jsonl`)

    await fs.mkdir(day, { recursive: true })
    await fs.copyFile(path.join(fixtures, `${name}.jsonl`), logPath)

    /** The reader under test. */
    const reader = createCodexReader()

    assert.deepEqual(await readItem(reader, homeDirectory), expected, description)

    /** The log's text, which a cut-off write leaves without a line end. */
    const text = await fs.readFile(logPath, 'utf8')

    // A writer that stopped mid-line never finishes it, so the next line starts after it.
    await fs.appendFile(logPath, `${text.endsWith('\n') ? '' : '\n'}${validLine}\n`)

    assert.deepEqual(await readItem(reader, homeDirectory), {
      text: 'Codex\u2002$(statumo-cx-15) 15%\u2002$(statumo-5h-50) 50%\u2002$(statumo-7d-25) 25%',
      label: 'Codex context 15% used, 5-hour limit 50% used, weekly limit 25% used',
      failure: null,
      isKept: false,
    })
  })
}
