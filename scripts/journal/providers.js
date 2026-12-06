/**
 * Journal providers.
 * @file Read what each agent tool hands its hooks, answer in the format each expects, and tell which agent is running a command.
 */

import { parseJson, readLines, statFile } from '../../src/files/files.js'

/**
 * The environment variables that carry each provider's session ID. An agent started by another agent is listed first.
 * @type {[string, string[]][]}
 */
const sessionVariables = [
  ['codex', ['CODEX_SESSION_ID', 'CODEX_THREAD_ID']],
  ['antigravity', ['ANTIGRAVITY_CONVERSATION_ID']],
  ['claude', ['CLAUDE_CODE_SESSION_ID']],
]

/** How much of a transcript's end is read first, and the most that's read, in bytes. */
const tailLength = 64 * 1024
const maxTailLength = 4 * 1024 * 1024

/**
 * What a hook call says, in one shape for every provider.
 * @typedef {object} HookCall
 * @property {string} [session] - The session ID.
 * @property {string} [prompt] - The user's prompt.
 * @property {string} [model] - The model's ID, when the provider gives it.
 * @property {string} [transcript] - The session's transcript file.
 * @property {string} [reply] - The agent's final reply, when the provider gives it.
 * @property {boolean} canceled - Whether the user canceled the turn.
 */

/**
 * Tell which agent is running this command, from the session variable its shell carries.
 * @param {Record<string, string | undefined>} env - The environment.
 * @returns {{ provider: string, session: string } | null} The agent, or null for a person or when `TODO_JOURNAL_HUMAN=1`.
 */
function detectAgent(env) {
  if (env.TODO_JOURNAL_HUMAN === '1') return null

  for (const [provider, names] of sessionVariables) {
    /** The provider's session ID. */
    const session = names.map(name => env[name]).find(Boolean)

    if (session) return { provider, session }
  }

  return null
}

/**
 * Read what a hook was handed.
 * @param {string} provider - The provider whose hook it is.
 * @param {unknown} payload - The parsed JSON from standard input.
 * @returns {HookCall} The call, with only the fields the provider gave.
 */
function readHookCall(provider, payload) {
  /** The payload, or an empty one. */
  const call = payload && typeof payload === 'object' ? payload : {}

  if (provider === 'antigravity') {
    return {
      session: call.conversationId,
      prompt: call.lastUserInput,
      model: call.modelName,
      transcript: call.transcriptPath,
      canceled: call.terminationReason === 'USER_CANCELED',
    }
  }

  return {
    session: call.session_id,
    prompt: call.prompt,
    model: call.model,
    transcript: call.transcript_path ?? undefined,
    reply: call.last_assistant_message ?? undefined,
    canceled: false,
  }
}

/**
 * Answer a prompt hook with context for the agent.
 * @param {string} provider - The provider whose hook it is.
 * @param {string} text - The context.
 * @returns {string} What the hook prints.
 */
function contextOutput(provider, text) {
  if (provider === 'antigravity') return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })

  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } })
}

/**
 * Answer a hook with nothing to say.
 * @param {string} provider - The provider whose hook it is.
 * @returns {string} What the hook prints: an empty object for Antigravity, which expects JSON, and nothing for the others.
 */
function quietOutput(provider) {
  return provider === 'antigravity' ? '{}' : ''
}

/**
 * Find something in the latest lines of a transcript, reading further back until it's found.
 * @template T
 * @param {string | undefined} transcript - The transcript file, in JSON Lines.
 * @param {(rows: any[]) => T | undefined} find - Finds it in the parsed lines, given newest first.
 * @returns {Promise<T | undefined>} What was found, or undefined.
 */
async function findInTail(transcript, find) {
  /** The transcript's size. */
  const stats = transcript ? await statFile(transcript) : undefined

  if (!stats) return undefined

  for (let length = tailLength; ; length *= 4) {
    /** Where this read starts, and the complete lines from there. */
    const start = Math.max(0, stats.size - length)
    const { lines } = await readLines(transcript, { start, end: stats.size, skipPartialStart: true })

    /** What the lines hold. */
    const found = find(lines.map(parseJson).reverse())

    if (found !== undefined || start === 0 || length >= maxTailLength) return found
  }
}

/**
 * Read the model a session last used from its transcript.
 * @param {string} provider - The provider whose transcript it is.
 * @param {string | undefined} transcript - The transcript file.
 * @returns {Promise<string>} The model ID, or an empty string when none is found.
 */
async function readTranscriptModel(provider, transcript) {
  /** The models the transcript's rows name, newest first: on Claude's messages, and on Antigravity's model responses. */
  const model = await findInTail(transcript, rows => rows
    .map(row => (provider === 'claude' ? row?.message?.model : provider === 'antigravity' && row?.type === 'PLANNER_RESPONSE' ? row.model : undefined))
    .find(value => typeof value === 'string' && !value.startsWith('<')))
  return model ?? ''
}

/**
 * Read an agent's final reply from its transcript, for a provider whose hooks aren't handed it.
 * @param {string} provider - The provider whose transcript it is.
 * @param {string | undefined} transcript - The transcript file.
 * @returns {Promise<string | undefined>} The reply, or undefined when the provider or the transcript has none.
 */
async function readTranscriptReply(provider, transcript) {
  if (provider !== 'antigravity') return undefined

  return findInTail(transcript, rows => rows.find(row => row?.type === 'PLANNER_RESPONSE' && typeof row.content === 'string' && row.content.trim() !== '')?.content)
}

export { contextOutput, detectAgent, quietOutput, readHookCall, readTranscriptModel, readTranscriptReply }
