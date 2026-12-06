/**
 * TODO tests.
 * @file Check that TODO items move between Next and In Progress without disturbing other lines, and that the TODO command claims, resumes and answers items safely.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { ConflictError, replaceText } from '../../scripts/journal/state.js'
import { claimNext, closeItem, inProgress, isQuestion, TodoError, transferItem } from '../../scripts/journal/todo-file.js'
import { agents, commit, createRepo, journal, read, todo, todoAsync, todoText } from '../support/journal-repo.js'

test('moves the first Next item to In Progress, continuation lines included', () => {
  /** The file with the first item claimed. */
  const claimed = claimNext(todoText, 'Claude session: abc')

  assert.equal(claimed.task, 'First task\nwith a second line')
  assert.equal(claimed.text, todoText
    .replace('- First task\n  with a second line\n', '')
    .replace('## In Progress\n', '## In Progress\n\n- [ ] First task (Claude session: abc)\n  with a second line\n'))

  assert.deepEqual(inProgress(claimed.text), [{ task: 'First task\nwith a second line', provider: 'Claude', session: 'abc' }])
})

test('leaves notes, other sections and line endings as they were', () => {
  /** The same file with Windows line endings, and a second claim after the first. */
  const windows = todoText.replaceAll('\n', '\r\n')
  const twice = claimNext(claimNext(windows, 'Claude session: a').text, 'Codex session: b')

  assert.equal(twice.task, 'Is the second one a question?')
  assert.equal(twice.text.includes('\r\n- [ ] First task (Claude session: a)\r\n  with a second line\r\n- [ ] Is the second one a question? (Codex session: b)\r\n'), true)
  assert.equal(twice.text.replaceAll('\r\n', '').includes('\n'), false)

  for (const kept of ['- `Next todo`: Does the first item in the Next list.', 'Manually move waiting items to the Next list:', '- Waiting item', '- Third task']) {
    assert.equal(twice.text.includes(kept), true, kept)
  }
})

test('reports an empty list, and a file with a missing section', () => {
  assert.equal(claimNext('# Todos\n\n## Next\n\nNothing yet.\n\n## In Progress\n', 'Claude session: a'), null)
  assert.throws(() => claimNext('# Todos\n\n## Next\n\n- Task\n', 'Claude session: a'), TodoError)
  assert.throws(() => inProgress('# Todos\n\n## Next\n'), /no "## In Progress" section/)
})

test('closes and hands over In Progress items', () => {
  /** A file with two claimed items. */
  const { text } = claimNext(claimNext(todoText, 'Claude session: a').text, 'Codex session: b')

  /** The file with the first session's item closed. */
  const closed = closeItem(text, 'a')

  assert.equal(closed.task, 'First task\nwith a second line')
  assert.deepEqual(inProgress(closed.text).map(item => item.session), ['b'])
  assert.equal(closeItem(text, 'nobody'), null)
  assert.equal(closeItem(closeItem(text, 'a').text, 'b').text.endsWith('## In Progress\n'), true)

  /** The file with an item handed to a third session, by owner and by position. */
  const moved = transferItem(text, 'Antigravity session: c', 'b')

  assert.equal(moved.task, 'Is the second one a question?')
  assert.deepEqual(inProgress(moved.text).map(item => item.session), ['a', 'c'])
  assert.deepEqual(inProgress(transferItem(text, 'Antigravity session: c').text).map(item => item.session), ['c', 'b'])
  assert.equal(transferItem(text, 'Antigravity session: c', 'nobody'), null)
})

test('reads items written by hand or by an earlier workflow', () => {
  /** Items with and without a checkbox or session note. */
  const items = inProgress('## In Progress\n\n- Plain item\n- [ ] Old item (Codex session: 01a2485d-47cf)\n- [x] Done item (not a session)\n')

  assert.deepEqual(items, [
    { task: 'Plain item', provider: undefined, session: undefined },
    { task: 'Old item', provider: 'Codex', session: '01a2485d-47cf' },
    { task: 'Done item (not a session)', provider: undefined, session: undefined },
  ])

  assert.equal(isQuestion('Is it?\n'), true)
  assert.equal(isQuestion('Do it.'), false)
})

test('leaves a file alone when it changed after it was read', async () => {
  /** A repository, and its TODO file. */
  const root = await createRepo()
  const file = path.join(root, 'docs/tasks/TODO.md')

  await assert.rejects(replaceText(file, 'what it used to say', 'new content'), ConflictError)
  assert.equal(await read(root, 'docs/tasks/TODO.md'), todoText)
})

test('claims, resumes and reports an empty list by hand', async () => {
  /** A repository with one Next item. */
  const root = await createRepo('# Todos\n\n## Next\n\n- Only task\n\n## In Progress\n')

  assert.deepEqual(JSON.parse(todo(root, ['start'], agents.codex).stdout), { status: 'claimed', task: 'Only task' })
  assert.deepEqual(JSON.parse(todo(root, ['start'], agents.codex).stdout), { status: 'resumed', task: 'Only task' })
  assert.deepEqual(JSON.parse(todo(root, ['start'], agents.claude).stdout), { status: 'empty' })
  assert.match(await read(root, 'docs/tasks/TODO.md'), /- \[ \] Only task \(Codex session: codex-1\)\n$/)

  assert.deepEqual(JSON.parse(todo(root, ['resume', '--from-session', 'codex-1'], agents.claude).stdout), { status: 'resumed', task: 'Only task' })
  assert.match(await read(root, 'docs/tasks/TODO.md'), /- \[ \] Only task \(Claude session: claude-1\)\n$/)
  assert.deepEqual(JSON.parse(todo(root, ['start', '--provider', 'Antigravity', '--session', 'named'], {}).stdout), { status: 'empty' })
})

test('answers an item that needs no commit, and takes the next one', async () => {
  /** A repository, with its first item claimed. */
  const root = await createRepo()

  todo(root, ['start'], agents.claude)

  assert.deepEqual(JSON.parse(todo(root, ['answer', 'Done by hand.'], agents.claude).stdout), { status: 'claimed', task: 'Is the second one a question?' })
  assert.deepEqual(JSON.parse(todo(root, ['answer', 'Yes.'], agents.claude).stdout), { status: 'claimed', task: 'Third task' })
  assert.deepEqual(JSON.parse(todo(root, ['answer', 'Also done.'], agents.claude).stdout), { status: 'empty' })
  assert.equal((await read(root, 'docs/tasks/TODO.md')).endsWith('## In Progress\n'), true)
  assert.equal(await read(root, 'docs/journal/2026-12-06.md'), undefined)

  await commit(root, 'next.txt')

  /** The journal, once a commit has written the waiting entries. */
  const [day] = await fs.readdir(path.join(root, 'docs/journal'))
  const entries = (await read(root, `docs/journal/${day}`)).split('\n').filter(line => line.startsWith('- '))

  assert.equal(entries.length, 3)
  assert.match(entries.join('\n'), /First task with a second line — Done by hand\. \(Claude\)/)
  assert.match(entries.join('\n'), /Is the second one a question\? — Yes\. \(Claude\)/)
})

test('fails with a short message and leaves the file intact', async () => {
  /** A repository whose TODO file has no In Progress section, and one where a session owns two items. */
  const malformed = await createRepo('# Todos\n\n## Next\n\n- Task\n')
  const doubled = await createRepo('# Todos\n\n## Next\n\n- Task\n\n## In Progress\n\n- [ ] One (Claude session: claude-1)\n- [ ] Two (Claude session: claude-1)\n')

  for (const [root, args, env, message] of [
    [malformed, ['start'], agents.claude, /no "## In Progress" section/],
    [doubled, ['start'], agents.claude, /More than one In Progress item/],
    [malformed, ['start'], {}, /No agent session found/],
    [malformed, ['start', '--provider', 'claude', '--session', 'bad id!'], {}, /session ID is invalid/],
    [malformed, ['start', '--provider', 'other', '--session', 'a'], {}, /Unknown provider/],
    [doubled, ['resume'], agents.codex, /--from-session/],
    [doubled, ['resume', '--from-session', 'nobody'], agents.codex, /No In Progress item belongs to session nobody/],
    [doubled, ['answer'], agents.claude, /Pass the short answer/],
    [doubled, ['answer', 'Yes'], agents.codex, /no In Progress item to answer/],
    [doubled, ['finish'], agents.codex, /Unknown command/],
  ]) {
    /** The file before the command, and how the command ended. */
    const before = await read(root, 'docs/tasks/TODO.md')
    const result = todo(root, args, env)

    assert.equal(result.status, 1, args.join(' '))
    assert.equal(result.stdout, '')
    assert.match(result.stderr, message)
    assert.equal(result.stderr.trim().split('\n').length, 1)
    assert.equal(await read(root, 'docs/tasks/TODO.md'), before)
  }
})

test('gives two sessions that claim at once different items', async () => {
  /** A repository, and two claims started together. */
  const root = await createRepo()
  const claims = await Promise.all([todoAsync(root, ['start'], agents.claude), todoAsync(root, ['start'], agents.codex)])

  assert.deepEqual(claims.map(output => JSON.parse(output).task).sort(), ['First task\nwith a second line', 'Is the second one a question?'])
  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')).map(item => item.session).sort(), ['claude-1', 'codex-1'])
})

test('returns the same output however many journal entries exist', async () => {
  /** Two repositories: one with no journal, and one with thousands of entries. */
  const empty = await createRepo()
  const full = await createRepo()

  /** A day file with thousands of entries. */
  const entries = Array.from({ length: 3000 }, (_, index) => `- [**${String(Math.floor(index / 150)).padStart(2, '0')}:00:00**] Entry ${index} (Claude Opus 5.5)`)

  await fs.mkdir(path.join(full, 'docs/journal'))
  await fs.writeFile(path.join(full, 'docs/journal/2026-12-05.md'), `# Saturday, Dec 5, 2026\n\n${entries.reverse().join('\n')}\n`)

  assert.equal(todo(full, ['start'], agents.claude).stdout, todo(empty, ['start'], agents.claude).stdout)

  /** What the prompt hook hands a second session in each repository. */
  const [handedFull, handedEmpty] = [full, empty].map(root => journal(root, ['prompt', '--provider', 'codex'], { payload: { session_id: 'codex-1', prompt: 'Next todo' } }).stdout)

  assert.match(handedFull, /Is the second one a question\?/)
  assert.equal(handedFull, handedEmpty)
})
