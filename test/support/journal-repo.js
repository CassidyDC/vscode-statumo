/**
 * Journal test repositories.
 * @file Create throwaway git repositories that use the real journal hooks, and run git, the journal commands and the agent hooks in them with a controlled environment. The repositories are removed when the test file ends.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createContext, onPrompt, onStop } from '../../scripts/journal/workflow.js'

/**
 * This repository's root folder.
 * @type {string}
 */
const projectRoot = fileURLToPath(new URL('../../', import.meta.url))

/**
 * The environment every command runs in. It names no agent, because the tests themselves may run inside one.
 * @type {Record<string, string>}
 */
const baseEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TZ: 'UTC',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

/**
 * The session variable each provider's shell carries, with a test session.
 * @type {Record<string, Record<string, string>>}
 */
const agents = {
  claude: { CLAUDE_CODE_SESSION_ID: 'claude-1' },
  codex: { CODEX_SESSION_ID: 'codex-1' },
  antigravity: { ANTIGRAVITY_CONVERSATION_ID: 'antigravity-1' },
}

/**
 * A TODO file shaped like the repository's own: notes under the title and a heading, and a continuation line.
 * @type {string}
 */
const todoText = [
  '# Agents Todos',
  '',
  'Agent prompts:',
  '',
  '- `Next todo`: Does the first item in the Next list.',
  '',
  '## Next',
  '',
  '- First task',
  '  with a second line',
  '- Is the second one a question?',
  '- Third task',
  '',
  '## Waiting',
  '',
  'Manually move waiting items to the Next list:',
  '',
  '- Waiting item',
  '',
  '## In Progress',
  '',
].join('\n')

/**
 * The folders this test file created.
 * @type {string[]}
 */
const created = []

after(async () => {
  await Promise.all(created.map(folder => fs.rm(folder, { recursive: true, force: true })))
})

/**
 * Create a temporary folder that's removed when the test file ends.
 * @param {string} prefix - What the folder's name starts with.
 * @returns {Promise<string>} The folder, as git would name it.
 */
async function createFolder(prefix) {
  /** The folder. */
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))

  created.push(folder)

  return folder
}

/**
 * Run a command in a repository.
 * @param {string} root - The repository.
 * @param {string} command - The program.
 * @param {string[]} args - Its arguments.
 * @param {object} [options] - How to run it.
 * @param {Record<string, string>} [options.env] - Variables added to the base environment.
 * @param {string} [options.input] - What to write to its standard input.
 * @returns {{ status: number, stdout: string, stderr: string }} How it ended, and what it printed.
 */
function run(root, command, args, { env = {}, input } = {}) {
  /** The finished process. */
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, env: { ...baseEnv, ...env }, input, encoding: 'utf8' })

  return { status, stdout, stderr }
}

/**
 * Run git in a repository.
 * @param {string} root - The repository.
 * @param {string[]} args - The arguments.
 * @param {Record<string, string>} [env] - Variables added to the base environment.
 * @returns {{ status: number, stdout: string, stderr: string }} How it ended, and what it printed.
 */
function git(root, args, env) {
  return run(root, 'git', args, { env })
}

/**
 * Run a journal step in a repository.
 * @param {string} root - The repository.
 * @param {string[]} args - The step and its options.
 * @param {object} [options] - How to run it.
 * @param {Record<string, string>} [options.env] - Variables added to the base environment.
 * @param {unknown} [options.payload] - What the hook is handed, sent as JSON on standard input.
 * @returns {{ status: number, stdout: string, stderr: string }} How it ended, and what it printed.
 */
function journal(root, args, { env, payload } = {}) {
  return run(root, process.execPath, [path.join(projectRoot, 'scripts/journal.js'), ...args], { env, input: JSON.stringify(payload ?? {}) })
}

/**
 * Run a TODO step in a repository.
 * @param {string} root - The repository.
 * @param {string[]} args - The step and its options.
 * @param {Record<string, string>} [env] - Variables added to the base environment.
 * @returns {{ status: number, stdout: string, stderr: string }} How it ended, and what it printed.
 */
function todo(root, args, env) {
  return run(root, process.execPath, [path.join(projectRoot, 'scripts/todo.js'), ...args], { env })
}

/**
 * Start a TODO step without waiting for it, to run two at once.
 * @param {string} root - The repository.
 * @param {string[]} args - The step and its options.
 * @param {Record<string, string>} env - Variables added to the base environment.
 * @returns {Promise<string>} What it printed.
 */
function todoAsync(root, args, env) {
  return new Promise(resolve => {
    /** The running step, and what it has printed. */
    const child = spawn(process.execPath, [path.join(projectRoot, 'scripts/todo.js'), ...args], { cwd: root, env: { ...baseEnv, ...env } })
    let output = ''

    child.stdout.on('data', chunk => {
      output += chunk
    })

    child.on('close', () => resolve(output))
  })
}

/**
 * Read a file in a repository.
 * @param {string} root - The repository.
 * @param {string} file - The file, from the root.
 * @returns {Promise<string | undefined>} Its content, or undefined when it's missing.
 */
async function read(root, file) {
  try {
    return await fs.readFile(path.join(root, file), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Write a file and commit it.
 * @param {string} root - The repository.
 * @param {string} name - The file, which also names the commit.
 * @param {Record<string, string>} [env] - Variables added to the base environment, such as an agent's session.
 * @param {string[]} [args] - Extra arguments for `git commit`.
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>} How the commit ended, and what it printed.
 */
async function commit(root, name, env, args = []) {
  await fs.writeFile(path.join(root, name), `${name}\n`)
  git(root, ['add', '--', name])

  return git(root, ['commit', '-q', '-m', name, ...args], env)
}

/**
 * Create a repository with a TODO file and one commit, using the real git hooks.
 * @param {string} [text] - The TODO file's content.
 * @returns {Promise<string>} The repository's root folder.
 */
async function createRepo(text = todoText) {
  /** The repository's root. */
  const root = await createFolder('statumo-journal-')

  git(root, ['init', '-q', '-b', 'main'])
  await fs.mkdir(path.join(root, 'docs/tasks'), { recursive: true })
  await fs.writeFile(path.join(root, 'docs/tasks/TODO.md'), text)
  await fs.writeFile(path.join(root, '.gitattributes'), await fs.readFile(path.join(projectRoot, '.gitattributes'), 'utf8'))
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'Start'])
  git(root, ['config', 'core.hooksPath', path.join(projectRoot, '.githooks')])

  return root
}

/**
 * Where an in-process journal step runs.
 * @param {string} root - The repository.
 * @param {Record<string, string>} [env] - Variables added to the base environment.
 * @param {Date} [now] - The current time.
 * @returns {import('../../scripts/journal/workflow.js').Context} The context, in UTC.
 */
function contextFor(root, env = {}, now = new Date('2026-12-06T06:46:31Z')) {
  return createContext({ cwd: root, env: { ...baseEnv, ...env }, now, timeZone: 'UTC' })
}

/**
 * Run an agent hook the way a provider would, in this process to keep the tests fast.
 * @param {string} root - The repository.
 * @param {string} provider - The provider.
 * @param {'prompt' | 'stop'} step - The hook.
 * @param {string} [text] - The prompt, or the final reply.
 * @param {object} [extra] - Fields that replace the usual ones.
 * @returns {Promise<{ stdout: string }>} What the hook prints.
 */
async function send(root, provider, step, text, extra = {}) {
  /** The provider's test session. */
  const [session] = Object.values(agents[provider])

  /** What the provider hands the hook. */
  const payload = provider === 'antigravity'
    ? { conversationId: session, lastUserInput: step === 'prompt' ? text : undefined, modelName: 'gemini-3-pro', terminationReason: 'NO_TOOL_CALL', ...extra }
    : { session_id: session, ...(step === 'prompt' ? { prompt: text } : { last_assistant_message: text }), ...(provider === 'codex' ? { model: 'gpt-6.2-sol' } : {}), ...extra }
  return { stdout: await (step === 'prompt' ? onPrompt : onStop)(contextFor(root, {}, new Date()), provider, payload) }
}

/**
 * Read the context a prompt hook handed the agent.
 * @param {{ stdout: string }} result - How the hook ended.
 * @returns {string} The context, or an empty string when it handed over nothing.
 */
function handed({ stdout }) {
  /** What the hook printed, parsed. */
  const output = stdout ? JSON.parse(stdout) : {}

  return output.hookSpecificOutput?.additionalContext ?? output.injectSteps?.[0].systemMessage.systemMessage ?? ''
}

/**
 * Read every journal entry in a repository.
 * @param {string} root - The repository.
 * @returns {Promise<string[]>} The entry lines, newest first within each day, without their times.
 */
async function entries(root) {
  /** The day files. */
  const names = await fs.readdir(path.join(root, 'docs/journal')).catch(() => [])

  /** Each file's content. */
  const contents = await Promise.all(names.sort().map(name => read(root, `docs/journal/${name}`)))

  return contents.flatMap(content => content.split('\n')).filter(line => line.startsWith('- ')).map(line => line.replace(/^- \[\*\*[\d:]+\*\*\] /, ''))
}

/**
 * List what's uncommitted in a repository.
 * @param {string} root - The repository.
 * @returns {string} The short status, empty when the tree and the staging area are clean.
 */
function status(root) {
  return git(root, ['status', '--porcelain']).stdout
}

/**
 * List the files in the latest commit.
 * @param {string} root - The repository.
 * @returns {string[]} The files' paths.
 */
function committed(root) {
  return git(root, ['show', '--name-only', '--format=', 'HEAD']).stdout.trim().split('\n')
}

export { agents, baseEnv, commit, committed, contextFor, createFolder, createRepo, entries, git, handed, journal, projectRoot, read, run, send, status, todo, todoAsync, todoText }
