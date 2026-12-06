/**
 * Journal workflow.
 * @file Run each journal step: record a prompt, hand over TODO items, write entries into a commit, log what's left when a prompt ends, and check the setup.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { listNames, parseJson, statFile } from '../../src/files/files.js'
import { checkJournal, dayFilePattern, dayHeading, dayParts, formatEntry, mergeJournal } from './entries.js'
import { contextOutput, detectAgent, quietOutput, readHookCall, readTranscriptModel, readTranscriptReply } from './providers.js'
import { readText, replaceText, withState, writeText } from './state.js'
import { cleanText, matchTrigger, maxAnswerLength, modelName, providerNames, shortAnswer } from './text.js'
import { claimNext, closeItem, inProgress, isQuestion, TodoError, transferItem } from './todo-file.js'

/** The TODO file, the journal folder and the git hooks folder, from the repository's root. */
const todoPath = 'docs/tasks/TODO.md'
const journalDir = 'docs/journal'
const hooksDir = '.githooks'

/**
 * The git hooks.
 * @type {string[]}
 */
const gitHooks = [`${hooksDir}/pre-commit`, `${hooksDir}/post-commit`]

/**
 * Each provider's hook file.
 * @type {Record<string, string>}
 */
const hookFiles = { claude: '.claude/settings.json', codex: '.codex/hooks.json', antigravity: '.agents/hooks.json' }

/** How long a record is kept, and how long before waiting work counts as stale, in milliseconds. */
const recordLifetime = 7 * 24 * 60 * 60 * 1000
const staleAfter = 24 * 60 * 60 * 1000

/**
 * What an "All next todos" run adds to the first item it hands over.
 * @type {string}
 */
const allRunNote = 'This is an "All next todos" run. Commit this TODO once, when it is complete; the commit output then names the next TODO. Repeat until it says Next is empty. For a TODO that needs no commit, run `node scripts/todo.js answer "<short answer>"` to get the next one.'

/**
 * Where and when a step runs.
 * @typedef {object} Context
 * @property {string} root - The worktree's root folder.
 * @property {string} stateDir - The state folder inside the worktree's git folder.
 * @property {Record<string, string | undefined>} env - The environment.
 * @property {Date} now - The current time.
 * @property {string} [timeZone] - The IANA time zone for entries, or the local one when omitted.
 */

/**
 * The agent running a command.
 * @typedef {{ provider: string, session: string }} Agent
 */

/**
 * Run git in the worktree.
 * @param {Pick<Context, 'root' | 'env'>} context - Where to run it.
 * @param {string[]} args - The arguments.
 * @returns {{ ok: boolean, stdout: string }} Whether it succeeded, and what it printed.
 */
function runGit({ root, env }, args) {
  /** The finished process. */
  const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' })

  return { ok: result.status === 0, stdout: (result.stdout ?? '').trim() }
}

/**
 * Work out where a step runs.
 * @param {object} options - The process's surroundings.
 * @param {string} options.cwd - The working folder, anywhere inside the repository.
 * @param {Record<string, string | undefined>} options.env - The environment.
 * @param {Date} [options.now] - The current time.
 * @param {string} [options.timeZone] - The IANA time zone for entries.
 * @returns {Context} The context.
 * @throws {Error} When the folder isn't inside a git repository.
 */
function createContext({ cwd, env, now = new Date(), timeZone }) {
  /** The worktree's root, and its state folder from there. */
  const [root, statePath] = runGit({ root: cwd, env }, ['rev-parse', '--show-toplevel', '--git-path', 'statumo-journal']).stdout.split('\n')

  if (!root || !statePath) throw new Error('Not inside a git repository.')

  return { root, env, now, timeZone, stateDir: path.resolve(cwd, statePath) }
}

/**
 * The key a session's record is kept under.
 * @param {string} provider - The provider.
 * @param {string} session - The session ID.
 * @returns {string} The key.
 */
function recordKey(provider, session) {
  return `${provider}:${session}`
}

/**
 * The note that marks an In Progress item as a session's.
 * @param {Agent} agent - The agent.
 * @returns {string} The note, such as "Claude session: abc".
 */
function sessionNote({ provider, session }) {
  return `${providerNames[provider]} session: ${session}`
}

/**
 * Put an item's text on one line.
 * @param {string} task - The item's text.
 * @returns {string} The text with its continuation lines joined.
 */
function oneLine(task) {
  return task.replace(/\s*\n\s*/g, ' ')
}

/**
 * The commit HEAD points at.
 * @param {Context} context - Where the step runs.
 * @returns {string} The commit, or an empty string before the first commit.
 */
function headCommit(context) {
  return runGit(context, ['rev-parse', '-q', '--verify', 'HEAD']).stdout
}

/**
 * Find the model a record's prompt ran on.
 * @param {import('./state.js').PromptRecord} record - The record.
 * @returns {Promise<string>} The model's ID or display name, or an empty string.
 */
async function resolveModel(record) {
  if (modelName(record.model)) return record.model

  return readTranscriptModel(record.provider, record.transcript)
}

/**
 * Add entry lines to a day file.
 * @param {Context} context - Where the step runs.
 * @param {string} day - The day as `YYYY-MM-DD`.
 * @param {string[]} lines - The entry lines.
 * @returns {Promise<void>} Resolves once the file is written.
 */
async function addLines(context, day, lines) {
  /** The day file. */
  const file = path.join(context.root, journalDir, `${day}.md`)

  await writeText(file, mergeJournal(await readText(file), dayHeading(day), lines))
}

/**
 * Write entries into their day files.
 * @param {Context} context - Where the step runs.
 * @param {import('./state.js').QueuedEntry[]} entries - The entries.
 * @returns {Promise<{ day: string, line: string }[]>} Each entry's day and line, in the order given.
 */
async function writeEntries(context, entries) {
  /** Each entry's day and line. */
  const written = entries.map(entry => {
    /** When the entry happened. */
    const { day, time } = dayParts(new Date(entry.at), context.timeZone)

    return { day, line: formatEntry(entry, time) }
  })

  for (const day of new Set(written.map(entry => entry.day))) {
    await addLines(context, day, written.filter(entry => entry.day === day).map(entry => entry.line))
  }

  return written
}

/**
 * Put every day file back in order, such as after a merge joined two branches' entries.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<void>} Resolves once the files are in order.
 */
async function repairJournals(context) {
  for (const name of await listNames(path.join(context.root, journalDir))) {
    /** The day the file is named for. */
    const day = name.match(dayFilePattern)?.[1]

    if (!day) continue

    /** The file, its content, and the content in order. */
    const file = path.join(context.root, journalDir, name)
    const content = await readText(file)
    const repaired = mergeJournal(content, dayHeading(day))

    if (content !== repaired) await writeText(file, repaired)
  }
}

/**
 * Read the TODO file.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<{ file: string, text: string | undefined }>} The file's path and content.
 */
async function readTodo(context) {
  /** The TODO file. */
  const file = path.join(context.root, todoPath)

  return { file, text: await readText(file) }
}

/**
 * Find a session's In Progress item, treating a file that can't be read as having none.
 * @param {string | undefined} text - The TODO file's content.
 * @param {string} session - The session ID.
 * @returns {import('./todo-file.js').ProgressItem | undefined} The item, or undefined.
 */
function ownItem(text, session) {
  try {
    return text === undefined ? undefined : inProgress(text).find(item => item.session === session)
  } catch {
    return undefined
  }
}

/**
 * Move the first Next item to In Progress for a session.
 * @param {Context} context - Where the step runs.
 * @param {Agent} agent - The agent taking the item.
 * @returns {Promise<string | null>} The item's text, or null when Next is empty.
 * @throws {TodoError} When the TODO file is missing or malformed.
 */
async function claim(context, agent) {
  /** The TODO file. */
  const { file, text } = await readTodo(context)

  if (text === undefined) throw new TodoError(`${todoPath} is missing.`)

  /** The file with the item moved. */
  const claimed = claimNext(text, sessionNote(agent))

  if (!claimed) return null

  await replaceText(file, text, claimed.text)

  return claimed.task
}

/**
 * Word the hand-over of a TODO item.
 * @param {string} task - The item's text.
 * @param {boolean} all - Whether the session runs every Next item.
 * @returns {string} The context for the agent.
 */
function handover(task, all) {
  return [`TODO from ${todoPath}, already moved to In Progress. Don't open or edit that file.`, task, ...(all ? [allRunNote] : [])].join('\n')
}

/**
 * Act on a TODO trigger.
 * @param {Context} context - Where the step runs.
 * @param {import('./state.js').State} state - The journal's state.
 * @param {import('./state.js').PromptRecord} record - The prompt's record.
 * @param {'next' | 'all' | 'resume'} trigger - The trigger.
 * @returns {Promise<string>} The context for the agent, or an empty string when there's no TODO file.
 * @throws {TodoError} When the TODO file is malformed.
 */
async function handleTrigger(context, state, record, trigger) {
  /** The TODO file. */
  const { file, text } = await readTodo(context)

  if (text === undefined) return ''

  /** The session's own In Progress item, and the note that marks one. */
  const own = inProgress(text).find(item => item.session === record.session)
  const note = sessionNote(record)

  if (trigger === 'resume') {
    /** Another session's item, handed to this one. */
    const moved = own ? null : transferItem(text, note)

    if (!own && !moved) return 'Nothing is In Progress.'
    if (moved) await replaceText(file, text, moved.text)

    record.ended = undefined

    return handover(own?.task ?? moved.task, false)
  }

  if (trigger === 'all') record.mode = 'all'

  if (own && !record.ended) return handover(own.task, trigger === 'all')

  /** The file once the session's finished item is closed. */
  const closed = own ? closeItem(text, record.session) : null

  if (closed) {
    state.queue.push({ at: record.ended.at, text: oneLine(closed.task), answer: record.ended.answer, provider: record.provider, model: record.ended.model, todo: true })
    record.ended = undefined
  }

  /** The file with the first Next item moved. */
  const claimed = claimNext(closed?.text ?? text, note)

  if (closed || claimed) await replaceText(file, text, claimed?.text ?? closed.text)

  return claimed ? handover(claimed.task, trigger === 'all') : 'Next is empty.'
}

/**
 * Turn the git hooks on when the repository has them and they're off.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<void>} Resolves once they're on.
 */
async function setUp(context) {
  if (!(await statFile(path.join(context.root, gitHooks[0])))) return
  if (runGit(context, ['config', '--get', 'core.hooksPath']).stdout !== hooksDir) runGit(context, ['config', 'core.hooksPath', hooksDir])
}

/**
 * Record a prompt, and hand over a TODO item when the prompt is a trigger.
 * @param {Context} context - Where the step runs.
 * @param {string} provider - The provider whose hook it is.
 * @param {unknown} payload - What the hook was handed.
 * @returns {Promise<string>} What the hook prints.
 */
async function onPrompt(context, provider, payload) {
  /** What the hook was handed. */
  const call = readHookCall(provider, payload)

  if (!call.session || typeof call.prompt !== 'string') return quietOutput(provider)

  /** The context for the agent, when the prompt is a trigger. */
  const handed = await withState(context.stateDir, async state => {
    /** The session's key, its earlier record, and the prompt as entry text. */
    const key = recordKey(provider, call.session)
    const earlier = state.records[key]
    const prompt = cleanText(call.prompt) || '(pasted content)'

    state.seen[provider] = context.now.toISOString()

    if (provider === 'antigravity' && earlier?.open && earlier.prompt === prompt) return ''

    /**
     * The prompt's record. An unlogged earlier record means that prompt was interrupted, and it's dropped.
     * @type {import('./state.js').PromptRecord}
     */
    const record = {
      provider,
      session: call.session,
      prompt,
      at: context.now.toISOString(),
      model: call.model,
      transcript: call.transcript,
      head: headCommit(context),
      open: true,
      logged: false,
      ended: earlier?.ended,
    }

    state.records[key] = record

    for (const [other, { at }] of Object.entries(state.records)) {
      if (context.now - new Date(at) > recordLifetime) delete state.records[other]
    }

    /** The TODO trigger the prompt is, if any. */
    const trigger = matchTrigger(call.prompt)
    return trigger ? handleTrigger(context, state, record, trigger) : ''
  })

  await setUp(context)

  return handed ? contextOutput(provider, handed) : quietOutput(provider)
}

/**
 * Find the record a commit belongs to: the agent's own, or the newest of its provider in a given state.
 * @param {import('./state.js').State} state - The journal's state.
 * @param {Agent} agent - The agent making the commit.
 * @param {false | 'pending'} logged - The state a record of another session must be in.
 * @returns {import('./state.js').PromptRecord | undefined} The record, or undefined.
 */
function findRecord(state, agent, logged) {
  return state.records[recordKey(agent.provider, agent.session)] ?? Object.values(state.records)
    .filter(record => record.provider === agent.provider && record.logged === logged)
    .sort((a, b) => b.at.localeCompare(a.at))[0]
}

/**
 * Write a commit's entry, closing the session's In Progress item when it has one.
 * @param {Context} context - Where the step runs.
 * @param {import('./state.js').PromptRecord} record - The record the commit belongs to.
 * @returns {Promise<boolean>} Whether the TODO file changed.
 */
async function logCommit(context, record) {
  if (record.logged === 'pending') {
    /** The day file an earlier attempt at this commit wrote to. */
    const content = await readText(path.join(context.root, journalDir, `${record.pending.day}.md`))

    if (!content?.includes(record.pending.line)) await addLines(context, record.pending.day, [record.pending.line])

    return false
  }

  /** The TODO file, and the file once the session's item is closed. */
  const { file, text } = await readTodo(context)
  const closed = ownItem(text, record.session) ? closeItem(text, record.session) : null

  if (!closed && record.logged) return false

  if (closed) await replaceText(file, text, closed.text)

  /** The entry: the item's own text, or the prompt's. */
  const [pending] = await writeEntries(context, [{
    at: context.now.toISOString(),
    text: closed ? oneLine(closed.task) : record.prompt,
    provider: record.provider,
    model: await resolveModel(record),
  }])

  Object.assign(record, { logged: 'pending', pending, ended: undefined, advance: Boolean(closed) && record.mode === 'all' })

  return Boolean(closed)
}

/**
 * Prepare a commit: write the waiting entries and the commit's own, and stage them.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<string>} Why the commit is stopped, or an empty string to let it through.
 */
async function onCommit(context) {
  return withState(context.stateDir, async state => {
    /** Whether the TODO file goes into the commit, and the agent making it. */
    let stageTodo = state.queue.some(entry => entry.todo)
    const agent = detectAgent(context.env)

    /** Why the commit is stopped. */
    let rejection = ''

    await writeEntries(context, state.queue)
    state.queue = []
    await repairJournals(context)

    /** The record the commit belongs to. */
    const record = agent && findRecord(state, agent, false)

    if (record) {
      stageTodo = (await logCommit(context, record)) || stageTodo
    } else if (agent) {
      /** The provider's display name. */
      const name = providerNames[agent.provider]

      rejection = `Journal: this ${name} session has no prompt record, so the commit was stopped. Run \`node scripts/journal.js log --task "<what this commit does>" --model "<your model name>"\`, then commit again.${state.seen[agent.provider] ? '' : ` ${name}'s hooks have never run in this repository. Tell the user to approve the project hooks in ${name}.`}`
    }

    if (await statFile(path.join(context.root, journalDir))) runGit(context, ['add', '--', journalDir])

    if (stageTodo) runGit(context, ['add', '--', todoPath])

    return rejection
  })
}

/**
 * Finish a commit: confirm its entry, bring the staging area in step, and hand over the next item in an "All next todos" run.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<string>} What to print, or an empty string.
 */
async function onCommitted(context) {
  return withState(context.stateDir, async state => {
    /** The journal and TODO files whose staged content differs from the commit, as after `git commit <path>`. */
    const staged = runGit(context, ['diff', '--cached', '--name-only', 'HEAD', '--', journalDir, todoPath]).stdout

    for (const file of staged ? staged.split('\n') : []) {
      if (runGit(context, ['diff', '--quiet', 'HEAD', '--', file]).ok) runGit(context, ['add', '--', file])
    }

    /** The agent that made the commit, and its record. */
    const agent = detectAgent(context.env)
    const record = agent && findRecord(state, agent, 'pending')

    if (!record) return ''

    if (record.logged === 'pending') Object.assign(record, { logged: true, pending: undefined })

    if (record.manual) delete state.records[recordKey(record.provider, record.session)]

    if (!record.advance) return ''

    record.advance = false

    /** The next item. */
    const task = await claim(context, record)
    return task === null ? 'Next is empty. Every TODO in this run is done.' : `Next TODO, already moved to In Progress. Commit it once, when it is complete:\n${task}`
  })
}

/**
 * Log a prompt that ended without its entry being written.
 * @param {Context} context - Where the step runs.
 * @param {string} provider - The provider whose hook it is.
 * @param {unknown} payload - What the hook was handed.
 * @returns {Promise<string>} What the hook prints.
 */
async function onStop(context, provider, payload) {
  /** What the hook was handed. */
  const call = readHookCall(provider, payload)

  if (!call.session) return quietOutput(provider)

  await withState(context.stateDir, async state => {
    /** The prompt's record. */
    const record = state.records[recordKey(provider, call.session)]

    if (!record) return

    record.open = false

    if (record.logged) return

    record.logged = true

    if (call.canceled) return

    /** Whether the prompt made a commit that went unlogged, and the short answer when it made none. */
    const committed = Boolean(record.head) && headCommit(context) !== record.head
    const answer = committed ? '' : shortAnswer(call.reply ?? (await readTranscriptReply(provider, record.transcript)))

    /** When the prompt ended, and the model it ran on. */
    const at = context.now.toISOString()
    const model = await resolveModel(record)

    /** The TODO file, and the session's In Progress item. */
    const { file, text } = await readTodo(context)
    const own = ownItem(text, call.session)

    if (own && (committed || isQuestion(own.task))) {
      await replaceText(file, text, closeItem(text, call.session).text)
      state.queue.push({ at, text: oneLine(own.task), answer, provider, model, todo: true })
    } else if (own) {
      record.ended = { at, answer, model }
    } else {
      state.queue.push({ at, text: record.prompt, answer, provider, model })
    }
  })

  return quietOutput(provider)
}

/**
 * Record a prompt by hand, for an agent whose hooks didn't run. The record covers one commit, so the next one asks again.
 * @param {Context} context - Where the step runs.
 * @param {object} options - What to record.
 * @param {string} [options.task] - What the prompt asked for.
 * @param {string} [options.model] - The model's name.
 * @param {string} [options.answer] - The short answer, for a prompt that makes no commit.
 * @returns {Promise<void>} Resolves once it's recorded.
 * @throws {Error} When no agent is running the command, or the task or model is missing.
 */
async function logByHand(context, { task, model, answer }) {
  /** The agent running the command. */
  const agent = detectAgent(context.env)

  if (!agent) throw new Error('No agent session found. This command is for an agent whose commit was stopped.')

  if (!task || !model) throw new Error('Pass --task "<text>" and --model "<model name>".')

  await withState(context.stateDir, state => {
    /** The session's key, the time, and the task as entry text. */
    const key = recordKey(agent.provider, agent.session)
    const at = context.now.toISOString()
    const prompt = cleanText(task)

    if (answer) state.queue.push({ at, text: prompt, answer: cleanText(answer, maxAnswerLength), provider: agent.provider, model })
    else state.records[key] = { ...state.records[key], ...agent, prompt, at, model, head: headCommit(context), open: false, logged: false, manual: true }
  })
}

/**
 * Take a TODO item by hand: the session's own In Progress item, or the first Next item.
 * @param {Context} context - Where the step runs.
 * @param {Agent} agent - The agent taking the item.
 * @returns {Promise<{ status: 'resumed' | 'claimed' | 'empty', task?: string }>} What happened, and the item's text.
 * @throws {TodoError} When the TODO file is missing or malformed, or the session has more than one item.
 */
async function startTodo(context, agent) {
  return withState(context.stateDir, async () => {
    /** The TODO file, and the session's In Progress items. */
    const { text } = await readTodo(context)
    const own = text === undefined ? [] : inProgress(text).filter(item => item.session === agent.session)

    if (own.length > 1) throw new TodoError(`More than one In Progress item belongs to this session. Fix ${todoPath} by hand.`)
    if (own.length) return { status: 'resumed', task: own[0].task }

    /** The first Next item. */
    const task = await claim(context, agent)

    return task === null ? { status: 'empty' } : { status: 'claimed', task }
  })
}

/**
 * Hand another session's In Progress item to this one.
 * @param {Context} context - Where the step runs.
 * @param {Agent} agent - The agent taking the item.
 * @param {string} fromSession - The session that owns the item.
 * @returns {Promise<{ status: 'resumed', task: string }>} The item's text.
 * @throws {TodoError} When the TODO file is missing or malformed, or the session owns no item.
 */
async function resumeTodo(context, agent, fromSession) {
  return withState(context.stateDir, async () => {
    /** The TODO file, and the file with the item handed over. */
    const { file, text } = await readTodo(context)
    const moved = text === undefined ? null : transferItem(text, sessionNote(agent), fromSession)

    if (!moved) throw new TodoError(`No In Progress item belongs to session ${fromSession}.`)

    await replaceText(file, text, moved.text)

    return { status: 'resumed', task: moved.task }
  })
}

/**
 * Close the session's In Progress item with a short answer, and take the next one.
 * @param {Context} context - Where the step runs.
 * @param {Agent} agent - The agent answering.
 * @param {string} answer - The short answer.
 * @returns {Promise<{ status: 'claimed' | 'empty', task?: string }>} What happened, and the next item's text.
 * @throws {TodoError} When the TODO file is missing or malformed, or the session has no item.
 */
async function answerTodo(context, agent, answer) {
  return withState(context.stateDir, async state => {
    /** The TODO file, and the file once the session's item is closed. */
    const { file, text } = await readTodo(context)
    const closed = text === undefined ? null : closeItem(text, agent.session)

    if (!closed) throw new TodoError('This session has no In Progress item to answer.')

    /** The session's record, and the file with the next item moved. */
    const record = state.records[recordKey(agent.provider, agent.session)]
    const claimed = claimNext(closed.text, sessionNote(agent))

    state.queue.push({
      at: context.now.toISOString(),
      text: oneLine(closed.task),
      answer: cleanText(answer, maxAnswerLength),
      provider: agent.provider,
      model: record ? await resolveModel(record) : '',
      todo: true,
    })

    if (record) Object.assign(record, { logged: true, ended: undefined })

    await replaceText(file, text, claimed?.text ?? closed.text)

    return claimed ? { status: 'claimed', task: claimed.task } : { status: 'empty' }
  })
}

/**
 * Collect the hook commands in a hook file.
 * @param {unknown} value - The parsed file, or a part of it.
 * @returns {{ command: string, timeout?: number }[]} Every object with a `command`.
 */
function findHandlers(value) {
  if (!value || typeof value !== 'object') return []

  return [...(typeof value.command === 'string' ? [value] : []), ...Object.values(value).flatMap(findHandlers)]
}

/**
 * Check the git hooks and each provider's hook file.
 * @param {string} root - The worktree's root folder.
 * @returns {Promise<string[]>} What's wrong with them, or an empty list.
 */
async function checkHookFiles(root) {
  /**
   * What's wrong.
   * @type {string[]}
   */
  const problems = []

  for (const file of gitHooks) {
    try {
      await fs.access(path.join(root, file), fs.constants.X_OK)
    } catch {
      problems.push(`${file} is missing or isn't executable.`)
    }
  }

  for (const [provider, file] of Object.entries(hookFiles)) {
    /** The file's hook commands. */
    const handlers = findHandlers(parseJson((await readText(path.join(root, file))) ?? ''))

    /** Whether the file calls both journal steps, each with a timeout. */
    const complete = ['prompt', 'stop'].every(step => handlers.some(({ command, timeout }) => new RegExp(`journal\\.js"? ${step} --provider ${provider}\\b`).test(command) && Number.isFinite(timeout)))

    if (!complete) problems.push(`${file} is missing or invalid, or doesn't call the journal's prompt and stop steps with a timeout.`)
  }

  return problems
}

/**
 * Check that the journal is set up and in sync.
 * @param {Context} context - Where the step runs.
 * @returns {Promise<string[]>} One line per problem, or an empty list when all is well.
 */
async function doctor(context) {
  /** What's wrong, starting with the hooks. */
  const problems = await checkHookFiles(context.root)

  if (runGit(context, ['config', '--get', 'core.hooksPath']).stdout !== hooksDir) problems.push('The git hooks are off. Run `npm run prepare`.')

  for (const name of await listNames(path.join(context.root, journalDir))) {
    problems.push(...checkJournal(name, await readText(path.join(context.root, journalDir, name))))
  }

  await withState(context.stateDir, async state => {
    /** The time before which waiting work is stale. */
    const stale = new Date(context.now - staleAfter).toISOString()

    for (const [provider, name] of Object.entries(providerNames)) {
      if (!state.seen[provider]) problems.push(`${name}'s hooks have never run here. Approve the project hooks in ${name}, then send it a prompt.`)
    }

    /** How many entries have waited too long for a commit. */
    const waiting = state.queue.filter(entry => entry.at < stale).length

    if (waiting) problems.push(`${waiting} journal ${waiting === 1 ? 'entry has' : 'entries have'} waited more than a day for a commit.`)

    try {
      for (const { task, provider, session } of inProgress((await readTodo(context)).text ?? '')) {
        /** The record of the session that owns the item. */
        const record = state.records[recordKey(String(provider).toLowerCase(), session)]

        if (!record || record.at < stale) problems.push(`An In Progress item has had no activity for a day: "${cleanText(task, 60)}". Send "Resume todo" to continue it.`)
      }
    } catch (error) {
      if (!(error instanceof TodoError)) throw error

      problems.push(error.message)
    }
  })

  return problems
}

export { answerTodo, checkHookFiles, createContext, doctor, journalDir, logByHand, onCommit, onCommitted, onPrompt, onStop, resumeTodo, setUp, startTodo, todoPath }
