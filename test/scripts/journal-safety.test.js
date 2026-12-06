/**
 * Journal safety tests.
 * @file Check that the journal never stops a commit by accident, stops an agent commit only when it has no prompt record, survives merges, and reports what's wrong with its setup.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { checkJournal } from '../../scripts/journal/entries.js'
import { onPrompt, onStop } from '../../scripts/journal/workflow.js'
import { agents, commit, committed, contextFor, createFolder, createRepo, entries, git, journal, projectRoot, read, run, send, status } from '../support/journal-repo.js'

test('never stops a commit because the journal failed or node is missing', async () => {
  /** A repository whose state folder can't be created, and a folder with no programs. */
  const root = await createRepo()
  const empty = await createFolder('statumo-no-node-')

  await fs.rm(path.join(root, '.git/statumo-journal'), { recursive: true, force: true })
  await fs.writeFile(path.join(root, '.git/statumo-journal'), 'in the way')

  /** A person's commit and an agent's, with the journal failing. */
  const person = await commit(root, 'person.txt')
  const agent = await commit(root, 'agent.txt', agents.claude)

  assert.deepEqual([person.status, agent.status], [0, 0])
  assert.match(agent.stderr, /^journal: /)

  /** Git's own path, so it can run with nothing else on the PATH. */
  const gitPath = run(root, 'which', ['git']).stdout.trim()

  await fs.writeFile(path.join(root, 'no-node.txt'), 'no node\n')
  run(root, gitPath, ['add', 'no-node.txt'])

  /** A commit with node missing. */
  const withoutNode = run(root, gitPath, ['commit', '-q', '-m', 'No node'], { env: { ...agents.claude, PATH: empty } })

  assert.deepEqual([withoutNode.status, withoutNode.stderr], [0, ''])
  assert.deepEqual(committed(root), ['no-node.txt'])
})

test('stops an agent commit with no prompt record, and takes the entry by hand', async () => {
  /** A repository, and an agent whose hooks never ran. */
  const root = await createRepo()
  const stopped = await commit(root, 'work.txt', agents.claude)

  assert.equal(stopped.status, 1)
  assert.match(stopped.stderr, /^Journal: this Claude session has no prompt record, so the commit was stopped\. Run `node scripts\/journal\.js log --task "<what this commit does>" --model "<your model name>"`, then commit again\. Claude's hooks have never run in this repository\. Tell the user to approve the project hooks in Claude\.\n$/)
  assert.deepEqual(committed(root).includes('work.txt'), false)

  assert.match(journal(root, ['log', '--task', 'Add the work file'], { env: agents.claude }).stderr, /Pass --task "<text>" and --model/)
  assert.match(journal(root, ['log', '--task', 'Add the work file', '--model', 'Fable 5.2']).stderr, /No agent session found/)
  assert.equal(journal(root, ['log', '--task', 'Add the work file', '--model', 'Fable 5.2'], { env: agents.claude }).status, 0)
  assert.equal(git(root, ['commit', '-q', '-m', 'Add the work file'], agents.claude).status, 0)
  assert.deepEqual(await entries(root), ['Add the work file (Claude Fable 5.2)'])
  assert.equal((await commit(root, 'again.txt', agents.claude)).status, 1)

  await send(root, 'claude', 'prompt', 'Run the hooks once')
  await send(root, 'claude', 'stop', 'Done.')

  /** A commit by a person in the agent's shell, and one by another session once the provider's hooks have run. */
  const person = await commit(root, 'person.txt', { ...agents.claude, TODO_JOURNAL_HUMAN: '1' })
  const other = await commit(root, 'other.txt', { CLAUDE_CODE_SESSION_ID: 'claude-2' })

  assert.equal(person.status, 0)
  assert.equal(other.status, 1)
  assert.doesNotMatch(other.stderr, /never run/)

  journal(root, ['log', '--task', 'Answer a question', '--model', 'Fable 5.2', '--answer', 'Yes.'], { env: agents.claude })
  await commit(root, 'flush.txt')

  assert.deepEqual((await entries(root))[0], 'Answer a question — Yes. (Claude Fable 5.2)')
})

test('merges two branches that added entries to the same day', async () => {
  /** A repository with a branch that journals on the same day as main. */
  const root = await createRepo()

  git(root, ['branch', 'side'])
  await send(root, 'claude', 'prompt', 'Work on main')
  await commit(root, 'main.txt', agents.claude)
  git(root, ['checkout', '-q', 'side'])
  await send(root, 'codex', 'prompt', 'Work on the side branch')
  await commit(root, 'side.txt', agents.codex)
  git(root, ['checkout', '-q', 'main'])

  assert.equal(git(root, ['merge', '-q', '-m', 'Merge side', 'side']).status, 0)
  assert.deepEqual((await entries(root)).sort(), ['Work on main (Claude)', 'Work on the side branch (Codex GPT-6.2 Sol)'])

  await commit(root, 'after.txt')

  /** The day file, once a commit has put it back in order. */
  const [name] = await fs.readdir(path.join(root, 'docs/journal'))

  assert.deepEqual(checkJournal(name, await read(root, `docs/journal/${name}`)), [])
  assert.equal(status(root), '')
})

test('never fails or prints for a hook call it can\'t use', async () => {
  /** A repository, and hook calls with no session, no prompt and invalid JSON. */
  const root = await createRepo()

  for (const result of [
    journal(root, ['prompt', '--provider', 'claude'], { payload: {} }),
    journal(root, ['stop', '--provider', 'codex'], { payload: { session_id: 'unknown' } }),
    run(root, process.execPath, [path.join(projectRoot, 'scripts/journal.js'), 'prompt', '--provider', 'claude'], { input: 'not json' }),
  ]) {
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', ''])
  }

  assert.deepEqual([journal(root, ['prompt', '--provider', 'antigravity'], { payload: {} }).stdout, status(root)], ['{}', ''])
})

test('saves hook calls and session variables when capturing is on', async () => {
  /** A repository, and the folder to capture into. */
  const root = await createRepo()
  const folder = path.join(root, '.git/captured')

  journal(root, ['prompt', '--provider', 'claude'], { env: { JOURNAL_CAPTURE: folder }, payload: { session_id: 'claude-1', prompt: 'Captured' } })

  /** The `env` step, run in an agent's shell. */
  const names = journal(root, ['env'], { env: { ...agents.codex, JOURNAL_CAPTURE: folder } })

  assert.equal(names.stdout, 'CODEX_SESSION_ID\n')
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'claude-prompt.json'), 'utf8')), { session_id: 'claude-1', prompt: 'Captured' })
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'env-codex.json'), 'utf8')), ['CODEX_SESSION_ID'])
})

test('reports each problem with the setup, and nothing when all is well', async () => {
  /** A repository with none of the hooks set up, and what's wrong with it. */
  const root = await createRepo()
  const bare = journal(root, ['doctor'])

  assert.equal(bare.status, 1)
  assert.deepEqual(bare.stdout.trim().split('\n'), [
    '.githooks/pre-commit is missing or isn\'t executable.',
    '.githooks/post-commit is missing or isn\'t executable.',
    '.claude/settings.json is missing or invalid, or doesn\'t call the journal\'s prompt and stop steps with a timeout.',
    '.codex/hooks.json is missing or invalid, or doesn\'t call the journal\'s prompt and stop steps with a timeout.',
    '.agents/hooks.json is missing or invalid, or doesn\'t call the journal\'s prompt and stop steps with a timeout.',
    'The git hooks are off. Run `npm run prepare`.',
    'Claude\'s hooks have never run here. Approve the project hooks in Claude, then send it a prompt.',
    'Codex\'s hooks have never run here. Approve the project hooks in Codex, then send it a prompt.',
    'Antigravity\'s hooks have never run here. Approve the project hooks in Antigravity, then send it a prompt.',
  ])

  for (const folder of ['.githooks', '.claude', '.codex', '.agents']) {
    await fs.cp(path.join(projectRoot, folder), path.join(root, folder), { recursive: true })
  }

  for (const provider of ['claude', 'codex', 'antigravity']) {
    await send(root, provider, 'prompt', 'Hello')
    await send(root, provider, 'stop', 'Hello.')
  }

  assert.equal(git(root, ['config', 'core.hooksPath']).stdout.trim(), '.githooks')
  assert.deepEqual([journal(root, ['doctor']).status, journal(root, ['doctor']).stdout], [0, ''])

  /** A prompt that ended two days ago and still waits for a commit. */
  const old = contextFor(root, {}, new Date(Date.now() - 2 * 24 * 60 * 60 * 1000))

  await onPrompt(old, 'claude', { session_id: 'old', prompt: 'An old question' })
  await onStop(old, 'claude', { session_id: 'old', last_assistant_message: 'An old answer.' })
  await fs.mkdir(path.join(root, 'docs/journal'), { recursive: true })
  await fs.writeFile(path.join(root, 'docs/journal/2026-12-01.md'), '# Sunday, Dec 6, 2026\n\n- [**05:00:00**] Entry\n')
  await fs.appendFile(path.join(root, 'docs/tasks/TODO.md'), '\n- [ ] Left behind (Codex session: gone)\n')

  assert.deepEqual(journal(root, ['doctor']).stdout.trim().split('\n'), [
    '2026-12-01.md has the wrong heading or is out of order.',
    '1 journal entry has waited more than a day for a commit.',
    'An In Progress item has had no activity for a day: "Left behind". Send "Resume todo" to continue it.',
  ])
})
