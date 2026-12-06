/**
 * TODO command.
 * @file Take, resume or answer a TODO item by hand, for an agent whose prompt hook didn't run. Prints one JSON line.
 */

import { parseArgs } from 'node:util'
import { detectAgent } from './journal/providers.js'
import { providerNames } from './journal/text.js'
import { answerTodo, createContext, resumeTodo, startTodo } from './journal/workflow.js'

/** The step to run, its text, and its options. */
const { positionals: [command, text], values: options } = parseArgs({
  allowPositionals: true,
  options: { 'from-session': { type: 'string' }, provider: { type: 'string' }, session: { type: 'string' } },
})

/**
 * Run the step.
 * @returns {Promise<object>} What happened, and the item's text.
 * @throws {Error} When no agent can be told, an argument is missing or invalid, or the TODO file can't be used.
 */
async function run() {
  /** The agent taking the item: the one named, or the one whose shell this is. */
  const agent = options.provider && options.session ? { provider: options.provider.toLowerCase(), session: options.session } : detectAgent(process.env)

  if (!agent) throw new Error('No agent session found. Pass --provider and --session.')

  if (!providerNames[agent.provider]) throw new Error(`Unknown provider "${agent.provider}". Use claude, codex or antigravity.`)

  if (!/^[\w.:-]+$/.test(agent.session)) throw new Error('The session ID is invalid.')

  /** Where the step runs. */
  const context = createContext({ cwd: process.cwd(), env: process.env })

  if (command === 'start') return startTodo(context, agent)

  if (command === 'resume') {
    if (!options['from-session']) throw new Error('Pass --from-session <id>.')

    return resumeTodo(context, agent, options['from-session'])
  }

  if (command === 'answer') {
    if (!text) throw new Error('Pass the short answer: node scripts/todo.js answer "<short answer>".')

    return answerTodo(context, agent, text)
  }

  throw new Error(`Unknown command "${command}". Use start, resume or answer.`)
}

try {
  process.stdout.write(`${JSON.stringify(await run())}\n`)
} catch (error) {
  process.stderr.write(`todo: ${error.message}\n`)
  process.exitCode = 1
}
