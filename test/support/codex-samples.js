/**
 * Codex app server samples.
 * @file Give the app server messages the Codex readers' tests use, carrying every field the readers read, and list them for the scheduled schema check.
 */

import { consumeResetRequest, initializedNotification, initializeRequest, readRateLimitsRequest, resetOutcomes, threadNotifications, threadRequests } from '../../src/providers/codex/protocol.js'

/**
 * When the sample windows reset and the sample reset expires, in epoch seconds: 2100-01-01, far
 * enough ahead that no test's clock passes it.
 * @type {number}
 */
const farFuture = 4_102_444_800

/**
 * One window of a sample rate limit bucket.
 * @param {number} usedPercent - How much of the window is used.
 * @param {number} windowDurationMins - The window's length in minutes.
 * @returns {{ usedPercent: number, windowDurationMins: number, resetsAt: number }} The window.
 */
function sampleWindow(usedPercent, windowDurationMins) {
  return { usedPercent, windowDurationMins, resetsAt: farFuture }
}

/**
 * The `codex` bucket of the sample answer, with both windows.
 * @type {object}
 */
const codexBucket = { limitId: 'codex', primary: sampleWindow(40, 300), secondary: sampleWindow(20, 10_080) }

/**
 * What a fake Codex answers the live status read with: the account, Codex's own bucket in both
 * views, and one reset available with its details beside one already used.
 * @type {{ result: object }}
 */
const rateLimitsAnswer = {
  result: {
    accountId: 'smoke-account',
    rateLimits: codexBucket,
    rateLimitsByLimitId: { codex: codexBucket },
    rateLimitResetCredits: {
      availableCount: 1,
      credits: [
        { id: 'smoke-credit', status: 'available', title: 'Full reset', expiresAt: farFuture },
        { id: 'used-credit', status: 'redeemed', title: 'Full reset', expiresAt: farFuture },
      ],
    },
  },
}

/**
 * The thread the waiting samples describe, and the Codex home the handshake names.
 * @type {string}
 */
const threadId = 'thread-under-test'

/**
 * The Codex home the sample handshake answers with.
 * @type {string}
 */
const codexHome = '/profiles/selected'

/**
 * A status change for the sample thread.
 * @param {object} status - The thread's new status.
 * @returns {{ method: string, params: { threadId: string, status: object } }} The notification.
 */
function statusChanged(status) {
  return { method: threadNotifications.statusChanged, params: { threadId, status } }
}

/**
 * A request about the sample thread.
 * @param {string} method - The request's method.
 * @param {number} id - The request's id.
 * @returns {{ method: string, id: number, params: { threadId: string } }} The request.
 */
function threadRequest(method, id) {
  return { method, id, params: { threadId } }
}

/**
 * The app server messages the waiting wrapper reads, by what they are. A reply's sample is named for
 * its request, with `Answer` added.
 * @type {Readonly<Record<string, object>>}
 */
const threadMessages = Object.freeze({
  initialize: { method: initializeRequest.method, id: 'initialize', params: initializeRequest.params() },
  initializeAnswer: { id: 'initialize', result: { codexHome } },
  start: { method: threadRequests.start, id: 1, params: {} },
  startAnswer: { id: 1, result: { thread: { id: threadId, status: { type: 'idle' } } } },
  read: threadRequest(threadRequests.read, 2),
  readAnswer: { id: 2, result: { thread: { id: threadId, status: { type: 'idle' } } } },
  resume: threadRequest(threadRequests.resume, 3),
  resumeAnswer: { id: 3, result: { thread: { id: threadId, status: { type: 'active', activeFlags: ['waitingOnApproval'] } } } },
  unsubscribe: threadRequest(threadRequests.unsubscribe, 4),
  unsubscribeAnswer: { id: 4, result: { status: 'unsubscribed' } },
  archive: threadRequest(threadRequests.archive, 5),
  archiveAnswer: { id: 5, result: {} },
  delete: threadRequest(threadRequests.delete, 6),
  deleteAnswer: { id: 6, result: {} },
  idle: statusChanged({ type: 'idle' }),
  working: statusChanged({ type: 'active', activeFlags: [] }),
  waitingOnApproval: statusChanged({ type: 'active', activeFlags: ['waitingOnApproval'] }),
  waitingOnUserInput: statusChanged({ type: 'active', activeFlags: ['waitingOnUserInput'] }),
  waitingOnBoth: statusChanged({ type: 'active', activeFlags: ['waitingOnUserInput', 'waitingOnApproval'] }),
  started: { method: threadNotifications.started, params: { thread: { id: threadId, status: { type: 'active', activeFlags: ['waitingOnUserInput'] } } } },
  archived: { method: threadNotifications.archived, params: { threadId } },
  closed: { method: threadNotifications.closed, params: { threadId } },
  deleted: { method: threadNotifications.deleted, params: { threadId } },
})

/**
 * One message the schema check compares with the schema: who sends it, the message, and, for a
 * reply, the method of the request it answers.
 * @typedef {object} CodexSample
 * @property {string} name - What the sample is, for the check's report.
 * @property {'client' | 'server'} from - Who sends the message.
 * @property {object} message - The message: a request or notification with a `method`, or a reply with a `result`.
 * @property {string} [answers] - The method of the request a reply answers.
 */

/**
 * Every sample message, for the schema check.
 * @type {readonly CodexSample[]}
 */
const codexSamples = Object.freeze([
  { name: 'initialize', from: 'client', message: threadMessages.initialize },
  { name: 'initializeAnswer', from: 'server', answers: initializeRequest.method, message: threadMessages.initializeAnswer },
  { name: 'initialized', from: 'client', message: { method: initializedNotification } },
  { name: 'rateLimits', from: 'client', message: { method: readRateLimitsRequest.method, id: 2, params: readRateLimitsRequest.params() } },
  { name: 'rateLimitsAnswer', from: 'server', answers: readRateLimitsRequest.method, message: rateLimitsAnswer },
  { name: 'consumeReset', from: 'client', message: { method: consumeResetRequest.method, id: 2, params: consumeResetRequest.params('smoke-credit', 'attempt-key') } },
  ...resetOutcomes.map(outcome => ({ name: `consumeResetAnswer.${outcome}`, from: 'server', answers: consumeResetRequest.method, message: { result: { outcome } } })),
  ...Object.entries(threadMessages)
    .filter(([name]) => !name.startsWith('initialize'))
    .map(([name, message]) => {
      /** The request a reply answers, found by its id. */
      const request = 'result' in message ? Object.values(threadMessages).find(other => other.method && other.id === message.id) : null

      return request ? { name, from: 'server', answers: request.method, message } : { name, from: message.id === undefined ? 'server' : 'client', message }
    }),
])
export { codexSamples, rateLimitsAnswer, threadId, threadMessages }
