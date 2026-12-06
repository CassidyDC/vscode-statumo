/**
 * Journal command.
 * @file Run one journal step for an agent hook, a git hook or a person: prompt, stop, commit, committed, log, doctor, env or setup.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { parseJson } from '../src/files/files.js'
import { detectAgent, quietOutput } from './journal/providers.js'
import { createContext, doctor, logByHand, onCommit, onCommitted, onPrompt, onStop, setUp } from './journal/workflow.js'

/** The step to run, and its options. */
const { positionals: [command], values: options } = parseArgs({
  allowPositionals: true,
  options: { provider: { type: 'string' }, task: { type: 'string' }, model: { type: 'string' }, answer: { type: 'string' } },
})

/**
 * The exit code that tells the pre-commit hook to stop the commit. Any other failure lets the commit through.
 * @type {number}
 */
const rejectedCode = 3

/**
 * Read everything on standard input.
 * @returns {Promise<string>} The input, or an empty string at a terminal.
 */
async function readInput() {
  if (process.stdin.isTTY) return ''

  /** The input so far. */
  let input = ''

  for await (const chunk of process.stdin) input += chunk

  return input
}

/**
 * Save a value for the live check, when `JOURNAL_CAPTURE` names a folder.
 * @param {string} name - The file's name, without its extension.
 * @param {unknown} value - The value to save.
 * @returns {Promise<void>} Resolves once it's saved, or at once when capturing is off.
 */
async function capture(name, value) {
  /** The folder to save into. */
  const folder = process.env.JOURNAL_CAPTURE

  if (!folder) return

  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Run the step.
 * @returns {Promise<void>} Resolves once the step is done.
 * @throws {Error} When the step fails or isn't known.
 */
async function run() {
  if (command === 'env') {
    /** The agent's session variables this command can see. */
    const names = Object.keys(process.env).filter(name => /^(?:CLAUDE|CODEX|ANTIGRAVITY|GEMINI)/.test(name)).sort()

    await capture(`env-${detectAgent(process.env)?.provider ?? 'unknown'}`, names)
    process.stdout.write(`${names.join(' ')}\n`)

    return
  }

  /** Where the step runs. */
  const context = createContext({ cwd: process.cwd(), env: process.env })

  if (command === 'prompt' || command === 'stop') {
    /** What the hook was handed. */
    const payload = parseJson(await readInput())

    await capture(`${options.provider}-${command}`, payload)
    process.stdout.write(await (command === 'prompt' ? onPrompt : onStop)(context, options.provider, payload))
  } else if (command === 'commit') {
    /** Why the commit is stopped, if it is. */
    const rejection = await onCommit(context)

    if (rejection) {
      process.stderr.write(`${rejection}\n`)
      process.exitCode = rejectedCode
    }
  } else if (command === 'committed') {
    /** The next item to hand over, if any. */
    const next = await onCommitted(context)

    if (next) process.stdout.write(`${next}\n`)
  } else if (command === 'log') {
    await logByHand(context, options)
  } else if (command === 'doctor') {
    /** What's wrong with the setup. */
    const problems = await doctor(context)

    if (problems.length) {
      process.stdout.write(`${problems.join('\n')}\n`)
      process.exitCode = 1
    }
  } else if (command === 'setup') {
    await setUp(context)
  } else {
    throw new Error(`Unknown command "${command}".`)
  }
}

try {
  await run()
} catch (error) {
  if (command === 'prompt' || command === 'stop') process.stdout.write(quietOutput(options.provider))
  if (command !== 'setup') process.stderr.write(`journal: ${error.message}\n`)

  process.exitCode = ['prompt', 'stop', 'committed', 'setup', 'env'].includes(command) ? 0 : 1
}
