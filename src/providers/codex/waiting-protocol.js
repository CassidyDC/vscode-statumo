/**
 * Codex waiting protocol observer.
 * @file Extract thread activity and identity from the existing app-server conversation.
 */

import path from 'node:path'
import { initializeRequest, threadNotifications, threadRequests } from './protocol.js'
import { maxThreads, threadIdPattern } from './waiting-files.js'

/** Requests whose replies can establish the profile or seed a thread's state. */
const statusRequests = new Set([initializeRequest.method, ...Object.values(threadRequests)])

/** Notifications that end this connection's ownership of a thread. */
const closedNotifications = new Set([threadNotifications.archived, threadNotifications.closed, threadNotifications.deleted])

/** Requests whose reply ends this connection's ownership of a thread. */
const closingRequests = new Set([threadRequests.unsubscribe, threadRequests.archive, threadRequests.delete])

/**
 * Interpret a supported thread status without keeping any other app-server data.
 * @param {object|undefined} status - A thread's app-server status.
 * @returns {{activity: 'working'|'idle', waiting: 'approval'|'input'|null}|null} The reading or a fallback to rollout activity.
 */
function decodeStatus(status) {
  if (status?.type === 'idle') return { activity: 'idle', waiting: null }
  if (status?.type !== 'active' || !Array.isArray(status.activeFlags)) return null
  if (status.activeFlags.some(flag => !['waitingOnApproval', 'waitingOnUserInput'].includes(flag))) return null
  if (status.activeFlags.includes('waitingOnApproval')) return { activity: 'working', waiting: 'approval' }
  if (status.activeFlags.includes('waitingOnUserInput')) return { activity: 'working', waiting: 'input' }
  return { activity: 'working', waiting: null }
}

/**
 * Track the statuses observed on one app-server connection.
 * @param {(home: string, threads: object[]) => void} publish - Receive the verified home and complete snapshot.
 * @returns {{observe: function, invalidate: function}} The observation and recovery entry points.
 */
function createWaitingProtocol(publish) {
  /** The verified home and the order in which status events occurred. */
  let home = null
  let revision = 0

  /** Outstanding status-related requests and the latest observations by thread. */
  const requests = new Map()
  const threads = new Map()

  /** Publish only the recognized status fields for this connection. */
  function report() {
    if (!home) return

    publish(home, [...threads].flatMap(([threadId, { reading }]) => reading ? [{ threadId, ...reading }] : []))
  }

  /** Forget state when a frame may have been lost, until another event establishes it. */
  function invalidate() {
    requests.clear()
    threads.clear()
    report()
  }

  /**
   * Update one thread, dropping a snapshot if a newer event already described it.
   * @param {string|undefined} threadId - The exact rollout thread ID.
   * @param {object|undefined} status - The thread status from the wire, if any.
   * @param {object} [options] - Whether to close or reopen ownership and when the snapshot was requested.
   * @param {boolean} [options.closed] - Whether the current subscription ended.
   * @param {boolean} [options.reopen] - Whether an event establishes a subscription again.
   * @param {number} [options.requestedAt] - The revision before sending the request, when this is a reply.
   */
  function update(threadId, status, { closed = false, reopen = false, requestedAt = Infinity } = {}) {
    if (typeof threadId !== 'string' || !threadIdPattern.test(threadId)) return

    /** The last observed state, including explicit subscription loss. */
    const previous = threads.get(threadId)

    if (previous?.revision > requestedAt || (previous?.closed && !closed && !reopen)) return

    threads.delete(threadId)
    threads.set(threadId, { revision: ++revision, closed, reading: closed ? null : decodeStatus(status) })

    if (threads.size > maxThreads) threads.delete(threads.keys().next().value)

    report()
  }

  /**
   * Observe one decoded message after the transport has forwarded its bytes.
   * @param {'client'|'server'} direction - Which side sent the message.
   * @param {object} message - One app-server message.
   */
  function observe(direction, message) {
    /** The fields necessary to identify the message. */
    const { method, id, params, result } = message

    if (direction === 'client') {
      if (id == null || !statusRequests.has(method)) return
      if (requests.size >= maxThreads) invalidate()

      requests.set(id, { method, threadId: params?.threadId, revision })
      return
    }

    if (method === threadNotifications.statusChanged) update(params?.threadId, params?.status)

    if (method === threadNotifications.started) update(params?.thread?.id, params?.thread?.status, { reopen: true })

    if (closedNotifications.has(method)) update(params?.threadId, undefined, { closed: true })

    if (method || !requests.has(id)) return

    /** The request that this reply answers. */
    const request = requests.get(id)

    requests.delete(id)

    if (!result || typeof result !== 'object') return

    if (request.method === initializeRequest.method) {
      if (typeof result.codexHome !== 'string' || !path.isAbsolute(result.codexHome)) return

      if (home && home !== result.codexHome) {
        requests.clear()
        threads.clear()
      }

      home = result.codexHome
      report()

      return
    }

    if (closingRequests.has(request.method)) {
      update(request.threadId, undefined, { closed: true })
      return
    }

    /** The status attached to the thread read or opened by the extension. */
    const thread = result.thread

    if (!thread || (request.threadId && thread.id !== request.threadId)) return

    update(thread.id, thread.status, { reopen: request.method !== threadRequests.read, requestedAt: request.revision })
  }

  return { observe, invalidate }
}

export { createWaitingProtocol }
