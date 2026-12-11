/**
 * Codex app server protocol names.
 * @file Name the app server methods, parameters, notifications and reset outcomes Statumo sends and reads, in the one list the client and the scheduled schema check both read.
 */

/**
 * One request Statumo sends: its method, and a function that builds its parameters, so the names it
 * sends are the names the schema check compares.
 * @template {unknown[]} A
 * @typedef {object} SentRequest
 * @property {string} method - The request's method.
 * @property {(...args: A) => object} params - Builds the request's parameters.
 */

/**
 * The app server's handshake, which `app-server.js` sends before any other request.
 * @type {Readonly<SentRequest<[]>>}
 */
const initializeRequest = Object.freeze({
  method: 'initialize',

  /**
   * Name Statumo to the app server.
   * @returns {{ clientInfo: { name: string, version: string } }} The handshake's parameters.
   */
  params: () => ({ clientInfo: { name: 'statumo', version: '1' } }),
})

/**
 * The notification that ends the handshake.
 * @type {string}
 */
const initializedNotification = 'initialized'

/**
 * The request that reads the account's rate limits and usage resets, with the resets' details.
 * @type {Readonly<SentRequest<[]>>}
 */
const readRateLimitsRequest = Object.freeze({
  method: 'account/rateLimits/read',

  /**
   * Ask for the resets' details too.
   * @returns {{ excludeResetCreditDetails: boolean }} The request's parameters.
   */
  params: () => ({ excludeResetCreditDetails: false }),
})

/**
 * The request that uses one usage reset.
 * @type {Readonly<SentRequest<[string, string]>>}
 */
const consumeResetRequest = Object.freeze({
  method: 'account/rateLimitResetCredit/consume',

  /**
   * Name the reset and the attempt.
   * @param {string} creditId - The reset's id.
   * @param {string} idempotencyKey - The attempt's key.
   * @returns {{ creditId: string, idempotencyKey: string }} The request's parameters.
   */
  params: (creditId, idempotencyKey) => ({ creditId, idempotencyKey }),
})

/**
 * What using a reset can come back with, as the protocol schema names them: `reset` when it went
 * through now, `nothingToReset` when no window needs one, `noCredit` when none is left, and
 * `alreadyRedeemed` when an earlier request with the same key went through.
 * @typedef {'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed'} ResetOutcome
 */

/**
 * Every outcome the protocol schema names for using a reset.
 * @type {readonly ResetOutcome[]}
 */
const resetOutcomes = Object.freeze(['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed'])

/**
 * The thread requests the Codex extension sends that the waiting wrapper watches, by what they do.
 * @type {Readonly<{ start: string, resume: string, read: string, unsubscribe: string, archive: string, delete: string }>}
 */
const threadRequests = Object.freeze({
  start: 'thread/start',
  resume: 'thread/resume',
  read: 'thread/read',
  unsubscribe: 'thread/unsubscribe',
  archive: 'thread/archive',
  delete: 'thread/delete',
})

/**
 * The thread notifications the waiting wrapper reads, by what they say.
 * @type {Readonly<{ statusChanged: string, started: string, archived: string, closed: string, deleted: string }>}
 */
const threadNotifications = Object.freeze({
  statusChanged: 'thread/status/changed',
  started: 'thread/started',
  archived: 'thread/archived',
  closed: 'thread/closed',
  deleted: 'thread/deleted',
})

/**
 * Every request Statumo sends itself, for the schema check.
 * @type {ReadonlyArray<Readonly<SentRequest<any[]>>>}
 */
const sentRequests = Object.freeze([initializeRequest, readRateLimitsRequest, consumeResetRequest])
export { consumeResetRequest, initializedNotification, initializeRequest, readRateLimitsRequest, resetOutcomes, sentRequests, threadNotifications, threadRequests }
