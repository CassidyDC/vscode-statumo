/**
 * Journal trigger tests.
 * @file Check that the trigger phrases hand over, close and resume TODO items, and that an "All next todos" run names the next item in each commit's output.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inProgress } from '../../scripts/journal/todo-file.js'
import { agents, commit, createRepo, entries, handed, read, send, status, todo } from '../support/journal-repo.js'

test('hands over, closes and resumes TODO items from the trigger phrases', async () => {
  /** A repository, with its first item handed to Claude. */
  const root = await createRepo()

  assert.match(handed(await send(root, 'claude', 'prompt', 'Next todo')), /\nFirst task\nwith a second line$/)

  await send(root, 'claude', 'stop', 'I looked into it. Nothing needs to change.')

  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')).map(item => item.session), ['claude-1'])
  assert.match(handed(await send(root, 'claude', 'prompt', 'Next todo.')), /\nIs the second one a question\?$/)

  await send(root, 'claude', 'stop', 'Yes. It ends with a question mark.')

  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')), [])
  assert.match(handed(await send(root, 'claude', 'prompt', 'next todo')), /\nThird task$/)
  assert.match(handed(await send(root, 'claude', 'prompt', 'Next todo')), /\nThird task$/)
  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')).map(item => item.session), ['claude-1'])

  assert.match(handed(await send(root, 'codex', 'prompt', 'Resume todo')), /\nThird task$/)
  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')).map(item => item.session), ['codex-1'])
  assert.match(handed(await send(root, 'codex', 'prompt', 'Resume todo')), /\nThird task$/)

  await commit(root, 'third.txt', agents.codex)

  assert.deepEqual((await entries(root)).sort(), [
    'First task with a second line — I looked into it. (Claude)',
    'Is the second one a question? — Yes. (Claude)',
    'Third task (Codex GPT-6.2 Sol)',
  ])

  assert.equal(status(root), '')
  assert.equal(handed(await send(root, 'claude', 'prompt', 'Next todo')), 'Next is empty.')
  assert.equal(handed(await send(root, 'codex', 'prompt', 'Resume todo')), 'Nothing is In Progress.')
  assert.equal(handed(await send(root, 'codex', 'prompt', 'What is the next todo?')), '')
})

test('closes an item whose prompt ended without a commit when a later prompt commits', async () => {
  /** A repository, with an item whose first prompt ended with a question for the user. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Next todo')
  await send(root, 'claude', 'stop', 'Which of the two files should change?')
  await send(root, 'claude', 'prompt', 'The first one')
  await commit(root, 'first.txt', agents.claude)

  assert.deepEqual(await entries(root), ['First task with a second line (Claude)'])
  assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')), [])
  assert.equal(status(root), '')
})

test('runs every Next item, naming the next one in each commit\'s output', async () => {
  /** A repository, with an "All next todos" run under way. */
  const root = await createRepo()
  const first = handed(await send(root, 'antigravity', 'prompt', 'All next todos'))

  assert.match(first, /\nFirst task\nwith a second line\nThis is an "All next todos" run\./)
  assert.equal((await send(root, 'antigravity', 'prompt', 'All next todos')).stdout, '{}')
  assert.equal(inProgress(await read(root, 'docs/tasks/TODO.md')).length, 1)

  /** The commit that finishes the first item. Git sends what its hooks print to standard error. */
  const one = await commit(root, 'one.txt', agents.antigravity)

  assert.equal(one.stderr, 'Next TODO, already moved to In Progress. Commit it once, when it is complete:\nIs the second one a question?\n')
  assert.deepEqual(JSON.parse(todo(root, ['answer', 'Yes.'], agents.antigravity).stdout), { status: 'claimed', task: 'Third task' })

  /** The commit that finishes the last item. */
  const three = await commit(root, 'three.txt', agents.antigravity)

  assert.equal(three.stderr, 'Next is empty. Every TODO in this run is done.\n')

  await send(root, 'antigravity', 'stop')

  assert.deepEqual((await entries(root)).sort(), [
    'First task with a second line (Antigravity Gemini 3 Pro)',
    'Is the second one a question? — Yes. (Antigravity Gemini 3 Pro)',
    'Third task (Antigravity Gemini 3 Pro)',
  ])

  assert.doesNotMatch(await read(root, 'docs/tasks/TODO.md'), /task|question/i)
  assert.equal(status(root), '')
})
