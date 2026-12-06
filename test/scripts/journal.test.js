/**
 * Journal tests.
 * @file Check the journal's text, entries and provider handling, and that the repository's own TODO, journal and hook files are well formed.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { checkJournal, dayHeading, dayParts, formatEntry, mergeJournal } from '../../scripts/journal/entries.js'
import { contextOutput, detectAgent, quietOutput, readHookCall, readTranscriptModel, readTranscriptReply } from '../../scripts/journal/providers.js'
import { cleanText, matchTrigger, modelName, shortAnswer } from '../../scripts/journal/text.js'
import { claimNext, inProgress } from '../../scripts/journal/todo-file.js'
import { checkHookFiles, journalDir, todoPath } from '../../scripts/journal/workflow.js'
import { projectRoot } from '../support/journal-repo.js'

/**
 * The folder of hook calls and transcripts.
 * @type {string}
 */
const fixtures = path.join(projectRoot, 'test/scripts/fixtures/journal')

/**
 * Read a hook call fixture.
 * @param {string} name - The fixture's name, without its extension.
 * @returns {Promise<object>} The parsed hook call.
 */
async function fixture(name) {
  return JSON.parse(await fs.readFile(path.join(fixtures, `${name}.json`), 'utf8'))
}

test('takes the first line of a prompt, without pasted blocks', () => {
  assert.equal(cleanText('  \n<ide_opened_file>The user opened TODO.md</ide_opened_file>\nRename   the item\nand more'), 'Rename the item')
  assert.equal(cleanText('```js\nconst a = 1\n```\nExplain this'), 'Explain this')
  assert.equal(cleanText('<pasted_content id="1">all of it</pasted_content>'), '')
})

test('strips or escapes markup that could break a list item', () => {
  assert.equal(cleanText('## - Use `npm test` with **bold** and <b>'), 'Use npm test with \\*\\*bold\\*\\* and \\<b>')
  assert.equal(cleanText('See https://example.com/a. Then [docs](https://example.com/b)'), 'See <https://example.com/a>. Then [docs](https://example.com/b)')
})

test('redacts strings that look like keys or tokens', () => {
  assert.equal(cleanText('Use sk-abcdefghijklmnop123 for the API'), 'Use [redacted] for the API')
  assert.equal(cleanText('Token ghp_abcdefghij0123456789 leaked'), 'Token [redacted] leaked')
  assert.equal(cleanText('Commit 0e0806d4c2f1a9b7e6d5c4b3a2f1e0d9c8b7a6f5 broke it'), 'Commit [redacted] broke it')
  assert.equal(cleanText('Keep CLAUDE_CODE_SESSION_ID and journal-automation-plan.md'), 'Keep CLAUDE_CODE_SESSION_ID and journal-automation-plan.md')
})

test('shortens long text at a word boundary', () => {
  /** A prompt longer than an entry allows. */
  const long = `${'word '.repeat(40)}end`

  assert.equal(cleanText(long).length <= 161, true)
  assert.match(cleanText(long), /word…$/)
  assert.equal(cleanText('short'), 'short')
})

test('takes the first sentence of a reply as the short answer', () => {
  assert.equal(shortAnswer('It reads every log on each pass. Caching the index fixes it.'), 'It reads every log on each pass.')
  assert.equal(shortAnswer('**Yes.** It is.\n\nMore detail.'), '\\*\\*Yes.\\*\\* It is.')
  assert.equal(shortAnswer('No trailing period'), 'No trailing period')
  assert.equal(shortAnswer(undefined), '')
  assert.equal(shortAnswer(`${'long '.repeat(40)}.`).length <= 101, true)
})

test('derives model names by rule', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(modelName('claude-fable-5-2'), 'Fable 5.2')
  assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5')
  assert.equal(modelName('claude-opus-5-5[1m]'), 'Opus 5.5')
  assert.equal(modelName('gpt-6.2-sol'), 'GPT-6.2 Sol')
  assert.equal(modelName('gemini-3-pro'), 'Gemini 3 Pro')
  assert.equal(modelName('brand-new-model-9'), 'Brand New Model 9')
  assert.equal(modelName('Fable 5.2'), 'Fable 5.2')
  assert.equal(modelName('auto'), '')
  assert.equal(modelName(undefined), '')
})

test('recognizes the trigger phrases, and nothing near them', () => {
  assert.equal(matchTrigger('Next todo'), 'next')
  assert.equal(matchTrigger('  next TODO.  '), 'next')
  assert.equal(matchTrigger('All next todos'), 'all')
  assert.equal(matchTrigger('Resume todo'), 'resume')
  assert.equal(matchTrigger('Next todo, but skip the changelog'), 'next')
  assert.equal(matchTrigger('Next todo\nand run the tests twice'), 'next')
  assert.equal(matchTrigger('<ide_opened_file>TODO.md</ide_opened_file>Next todo'), 'next')

  for (const prompt of ['What is the next todo?', 'Next todo?', 'Next todos', 'Next todo list cleanup', 'Do all next todos', 'Resume todos', '']) {
    assert.equal(matchTrigger(prompt), null, prompt)
  }
})

test('writes times, headings and entries', () => {
  /** A moment, and how the journal writes it in two time zones. */
  const moment = new Date('2026-12-06T06:46:31Z')

  assert.deepEqual(dayParts(moment, 'UTC'), { day: '2026-12-06', heading: 'Sunday, Dec 6, 2026', time: '06:46:31' })
  assert.deepEqual(dayParts(moment, 'America/Los_Angeles'), { day: '2026-12-05', heading: 'Saturday, Dec 5, 2026', time: '22:46:31' })
  assert.equal(dayHeading('2026-12-06'), 'Sunday, Dec 6, 2026')
  assert.equal(formatEntry({ text: 'Rename it', provider: 'claude', model: 'claude-opus-5-5' }, '06:46:31'), '- [**06:46:31**] Rename it (Claude Opus 5.5)')
  assert.equal(formatEntry({ text: 'Why?', answer: 'Because.', provider: 'codex', model: 'gpt-6.2-sol' }, '18:05:09'), '- [**18:05:09**] Why? — Because. (Codex GPT-6.2 Sol)')
  assert.equal(formatEntry({ text: 'Fix it', provider: 'antigravity', model: 'auto' }, '00:00:00'), '- [**00:00:00**] Fix it (Antigravity)')
  assert.equal(formatEntry({ text: 'Old entry' }, '05:48:46'), '- [**05:48:46**] Old entry')
})

test('builds a day file newest first, and puts a disordered one back in order', () => {
  /** A new day's file, then the same file with entries added. */
  const created = mergeJournal(undefined, 'Sunday, Dec 6, 2026', ['- [**06:00:00**] First'])
  const grown = mergeJournal(created, 'Sunday, Dec 6, 2026', ['- [**05:00:00**] Earlier', '- [**06:00:00**] Same second', '- [**07:00:00**] Later'])

  assert.equal(created, '# Sunday, Dec 6, 2026\n\n- [**06:00:00**] First\n')
  assert.equal(grown, '# Sunday, Dec 6, 2026\n\n- [**07:00:00**] Later\n- [**06:00:00**] Same second\n- [**06:00:00**] First\n- [**05:00:00**] Earlier\n')
  assert.equal(mergeJournal(grown, 'Sunday, Dec 6, 2026', ['- [**07:00:00**] Later']), grown)

  /** Two branches' entries joined by a union merge: a repeated heading, and out of order. */
  const merged = '# Sunday, Dec 6, 2026\n\n- [**05:00:00**] Earlier\n# Sunday, Dec 6, 2026\n\n- [**07:00:00**] Later\n- [**05:00:00**] Earlier\n'

  assert.equal(mergeJournal(merged, 'Sunday, Dec 6, 2026'), '# Sunday, Dec 6, 2026\n\n- [**07:00:00**] Later\n- [**05:00:00**] Earlier\n')
})

test('checks a day file', () => {
  /** A well-formed file. */
  const good = '# Sunday, Dec 6, 2026\n\n- [**07:00:00**] Later\n- [**05:00:00**] Earlier\n'

  assert.deepEqual(checkJournal('2026-12-06.md', good), [])
  assert.match(checkJournal('notes.md', good)[0], /isn't named for a day/)
  assert.match(checkJournal('2026-12-07.md', good)[0], /wrong heading/)
  assert.match(checkJournal('2026-12-06.md', '# Sunday, Dec 6, 2026\n\n- [**05:00:00**] Earlier\n- [**07:00:00**] Later\n')[0], /out of order/)
  assert.match(checkJournal('2026-12-06.md', `${good}\nA stray note\n`)[0], /isn't a journal entry/)
})

test('tells which agent runs a command from its session variable', () => {
  assert.deepEqual(detectAgent({ CLAUDE_CODE_SESSION_ID: 'a' }), { provider: 'claude', session: 'a' })
  assert.deepEqual(detectAgent({ CODEX_THREAD_ID: 'b' }), { provider: 'codex', session: 'b' })
  assert.deepEqual(detectAgent({ CODEX_SESSION_ID: 'c', CODEX_THREAD_ID: 'b' }), { provider: 'codex', session: 'c' })
  assert.deepEqual(detectAgent({ ANTIGRAVITY_CONVERSATION_ID: 'd' }), { provider: 'antigravity', session: 'd' })
  assert.deepEqual(detectAgent({ CLAUDE_CODE_SESSION_ID: 'a', CODEX_SESSION_ID: 'c' }), { provider: 'codex', session: 'c' })
  assert.equal(detectAgent({ CLAUDE_CODE_SESSION_ID: 'a', TODO_JOURNAL_HUMAN: '1' }), null)
  assert.equal(detectAgent({ PATH: '/bin' }), null)
})

test('reads what each provider hands its hooks', async () => {
  assert.deepEqual(readHookCall('claude', await fixture('claude-prompt')), {
    session: '0b6f5c1e-claude',
    prompt: 'Rename the status bar item',
    model: undefined,
    transcript: '/home/user/.claude/projects/-repo/0b6f5c1e-claude.jsonl',
    reply: undefined,
    canceled: false,
  })

  assert.equal(readHookCall('claude', await fixture('claude-stop')).reply, 'The status bar item is renamed. Lint and tests pass.')
  assert.deepEqual(readHookCall('codex', await fixture('codex-prompt')), {
    session: '01a2485d-codex',
    prompt: 'Why is the refresh loop slow?',
    model: 'gpt-6.2-sol',
    transcript: undefined,
    reply: undefined,
    canceled: false,
  })

  assert.equal(readHookCall('codex', await fixture('codex-stop')).reply, 'It reads every log on each pass. Caching the index fixes it.')
  assert.deepEqual(readHookCall('antigravity', await fixture('antigravity-prompt')), {
    session: 'ec33ebf9-antigravity',
    prompt: 'Fix the failing unit test',
    model: 'gemini-4-hydrogen-high',
    transcript: '/home/user/.gemini/antigravity-cli/brain/ec33ebf9-antigravity/.system_generated/logs/transcript_full.jsonl',
    canceled: false,
  })

  assert.equal(readHookCall('antigravity', { ...(await fixture('antigravity-stop')), terminationReason: 'USER_CANCELED' }).canceled, true)
  assert.equal(readHookCall('claude', undefined).session, undefined)
})

test('answers each provider in the format it expects', () => {
  assert.deepEqual(JSON.parse(contextOutput('claude', 'A task')), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'A task' } })
  assert.deepEqual(JSON.parse(contextOutput('codex', 'A task')), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'A task' } })
  assert.deepEqual(JSON.parse(contextOutput('antigravity', 'A task')), { injectSteps: [{ systemMessage: { systemMessage: 'A task' } }] })
  assert.equal(quietOutput('claude'), '')
  assert.equal(quietOutput('codex'), '')
  assert.equal(quietOutput('antigravity'), '{}')
})

test('reads the latest real model, and Antigravity\'s final reply, from a transcript', async () => {
  /** A Claude transcript that changes model midway, and an Antigravity transcript. */
  const claude = path.join(fixtures, 'claude-transcript.jsonl')
  const antigravity = path.join(fixtures, 'antigravity-transcript.jsonl')

  assert.equal(await readTranscriptModel('claude', claude), 'claude-fable-5-2')
  assert.equal(await readTranscriptModel('antigravity', antigravity), 'gemini-4-hydrogen-high')
  assert.equal(await readTranscriptModel('codex', claude), '')
  assert.equal(await readTranscriptModel('claude', path.join(fixtures, 'missing.jsonl')), '')
  assert.equal(await readTranscriptModel('claude', undefined), '')
  assert.equal(await readTranscriptReply('antigravity', antigravity), 'The test passes now. It compared the wrong field.')
  assert.equal(await readTranscriptReply('claude', claude), undefined)
  assert.equal(await readTranscriptReply('antigravity', undefined), undefined)
})

test('the repository\'s TODO file parses', async () => {
  /** The TODO file. */
  const text = await fs.readFile(path.join(projectRoot, todoPath), 'utf8')

  assert.doesNotThrow(() => inProgress(text))
  assert.doesNotThrow(() => claimNext(text, 'Claude session: check'))
})

test('the repository\'s journal files are well formed', async () => {
  for (const name of await fs.readdir(path.join(projectRoot, journalDir))) {
    assert.deepEqual(checkJournal(name, await fs.readFile(path.join(projectRoot, journalDir, name), 'utf8')), [], name)
  }
})

test('the repository\'s hook files call the journal with a timeout', async () => {
  assert.deepEqual(await checkHookFiles(projectRoot), [])
})
