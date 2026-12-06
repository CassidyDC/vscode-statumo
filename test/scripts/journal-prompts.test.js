/**
 * Journal prompt tests.
 * @file Check, with the real git hooks, which prompts get an entry and what it says: prompts with no commit, commits that skip the hooks, interrupted and canceled prompts, model changes and subagents.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { agents, commit, committed, createRepo, entries, projectRoot, send, status } from '../support/journal-repo.js'

test('holds the entry of a prompt with no commit until the next commit', async () => {
  /** A repository, with prompts that only ask something. */
  const root = await createRepo()

  assert.deepEqual([(await send(root, 'codex', 'prompt', 'Why is the refresh loop slow?')).stdout, (await send(root, 'antigravity', 'prompt', 'Explain it')).stdout], ['', '{}'])
  assert.equal((await send(root, 'codex', 'stop', 'It reads every log on each pass. Caching fixes it.')).stdout, '')
  assert.equal((await send(root, 'antigravity', 'stop')).stdout, '{}')
  assert.equal(status(root), '')
  assert.deepEqual(await entries(root), [])

  await commit(root, 'human.txt')

  assert.deepEqual((await entries(root)).sort(), ['Explain it (Antigravity Gemini 3 Pro)', 'Why is the refresh loop slow? — It reads every log on each pass. (Codex GPT-6.2 Sol)'])
  assert.equal(committed(root).length, 2)
  assert.equal(status(root), '')
})

test('logs a commit made with --no-verify when the prompt ends', async () => {
  /** A repository, with a prompt whose commit skips the hooks. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Skip the hooks')
  await commit(root, 'skipped.txt', agents.claude, ['--no-verify'])
  await send(root, 'claude', 'stop', 'Committed without the hooks.')

  assert.deepEqual(await entries(root), [])

  await commit(root, 'later.txt')

  assert.deepEqual(await entries(root), ['Skip the hooks (Claude)'])
})

test('drops an interrupted prompt and a canceled turn', async () => {
  /** A repository, with a prompt that's replaced before it ends and a turn the user cancels. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Interrupted before it ended')
  await send(root, 'claude', 'prompt', 'The prompt that replaced it')
  await send(root, 'claude', 'stop', 'Done.')
  await send(root, 'antigravity', 'prompt', 'Canceled by the user')
  await send(root, 'antigravity', 'stop', undefined, { terminationReason: 'USER_CANCELED' })
  await commit(root, 'later.txt')

  assert.deepEqual(await entries(root), ['The prompt that replaced it — Done. (Claude)'])
})

test('reads Claude\'s model from its transcript when the entry is written', async () => {
  /** A repository, with a prompt from a session whose transcript ends on a different model than it began. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Switch models midway', { transcript_path: path.join(projectRoot, 'test/scripts/fixtures/journal/claude-transcript.jsonl') })
  await commit(root, 'switched.txt', agents.claude)

  assert.deepEqual(await entries(root), ['Switch models midway (Claude Fable 5.2)'])
})

test('uses the provider\'s newest unlogged prompt for a subagent\'s commit', async () => {
  /** A repository, with a prompt whose commit comes from another session of the same provider. */
  const root = await createRepo()

  await send(root, 'claude', 'prompt', 'Delegate the work')

  assert.equal((await commit(root, 'delegated.txt', { CLAUDE_CODE_SESSION_ID: 'claude-subagent' })).status, 0)
  assert.deepEqual(await entries(root), ['Delegate the work (Claude)'])
})
