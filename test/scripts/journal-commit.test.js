/**
 * Journal commit tests.
 * @file Check, with the real git hooks, that each prompt's entry lands in its own commit: for every provider and commit form, and once per prompt.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { inProgress } from '../../scripts/journal/todo-file.js'
import { agents, commit, committed, createRepo, entries, git, handed, read, send, status } from '../support/journal-repo.js'

for (const [provider, handler] of [['claude', 'Claude'], ['codex', 'Codex GPT-6.2 Sol'], ['antigravity', 'Antigravity Gemini 3 Pro']]) {
  test(`puts the entry and the TODO change in a ${provider} commit`, async () => {
    /** A repository, and the hand-over of its first item. */
    const root = await createRepo()
    const context = handed(await send(root, provider, 'prompt', 'Next todo'))

    assert.match(context, /already moved to In Progress\. Don't open or edit that file\.\nFirst task\nwith a second line$/)

    /** The agent's commit. */
    const result = await commit(root, 'work.txt', agents[provider])

    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', ''])
    assert.deepEqual(committed(root).sort().map(file => file.replace(/\d{4}-\d\d-\d\d/, 'DAY')), ['docs/journal/DAY.md', 'docs/tasks/TODO.md', 'work.txt'])
    assert.deepEqual(await entries(root), [`First task with a second line (${handler})`])
    assert.deepEqual(inProgress(await read(root, 'docs/tasks/TODO.md')), [])
    assert.equal(status(root), '')
  })
}

test('leaves a clean staging area after every commit form', async () => {
  /** A repository with a tracked file to change. */
  const root = await createRepo()

  await commit(root, 'tracked.txt')

  /**
   * Each form: the prompt that precedes it, and the arguments that commit a change to the tracked file.
   * @type {[string, string[]][]}
   */
  const forms = [
    ['Staged first', ['commit', '-q', '-m', 'Staged first']],
    ['With -a', ['commit', '-q', '-a', '-m', 'With -a']],
    ['By path', ['commit', '-q', '-m', 'By path', '--', 'tracked.txt']],
  ]

  for (const [prompt, args] of forms) {
    await send(root, 'codex', 'prompt', prompt)
    await fs.appendFile(path.join(root, 'tracked.txt'), `${prompt}\n`)

    if (prompt === 'Staged first') git(root, ['add', 'tracked.txt'])

    assert.equal(git(root, args, agents.codex).status, 0, prompt)
    assert.equal(status(root), '', prompt)
    assert.equal(committed(root).length, 2, prompt)
  }

  await fs.appendFile(path.join(root, 'tracked.txt'), 'Amended\n')

  assert.equal(git(root, ['commit', '-q', '-a', '--amend', '-m', 'By path, amended'], agents.codex).status, 0)
  assert.equal(status(root), '')
  assert.deepEqual(await entries(root), ['By path (Codex GPT-6.2 Sol)', 'With -a (Codex GPT-6.2 Sol)', 'Staged first (Codex GPT-6.2 Sol)'])
})

test('adds one entry for a prompt that commits twice, or whose commit fails and is retried', async () => {
  /** A repository, with a prompt under way. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Make two commits')
  await commit(root, 'one.txt', agents.claude)
  await commit(root, 'two.txt', agents.claude)

  assert.deepEqual(await entries(root), ['Make two commits (Claude)'])
  assert.deepEqual(committed(root), ['two.txt'])

  await send(root, 'claude', 'prompt', 'Fail, then retry')
  await fs.writeFile(path.join(root, 'three.txt'), 'three\n')
  git(root, ['add', 'three.txt'])

  /** A commit that git abandons after the pre-commit hook ran, for want of a message. */
  const failed = git(root, ['commit', '-q', '-m', ''], agents.claude)

  assert.notEqual(failed.status, 0)
  assert.equal(git(root, ['commit', '-q', '-m', 'Retry'], agents.claude).status, 0)
  assert.deepEqual(await entries(root), ['Fail, then retry (Claude)', 'Make two commits (Claude)'])
  assert.equal(status(root), '')
})
