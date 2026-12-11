/**
 * Codex schema check tests.
 * @file Check the scheduled Codex schema check against a small sample schema, with each name present and missing, without the network.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMissing } from '../../scripts/codex-schema/check.js'

/**
 * A small schema shaped like the app server's bundle: requests and notifications by method, with
 * the reply type named like the request's parameters, and the types under `definitions.v2`.
 * @type {object}
 */
const schema = {
  definitions: {
    ClientRequest: {
      oneOf: [
        { properties: { method: { enum: ['usage/read'] }, params: { anyOf: [{ $ref: '#/definitions/v2/UsageReadParams' }, { type: 'null' }] } } },
        { properties: { method: { enum: ['thread/read'] }, params: { $ref: '#/definitions/v2/ThreadReadParams' } } },
        { properties: { method: { enum: ['thread/forget'] }, params: { $ref: '#/definitions/v2/ThreadForgetParams' } } },
      ],
    },
    ServerNotification: {
      oneOf: [{ properties: { method: { enum: ['thread/changed'] }, params: { $ref: '#/definitions/v2/ThreadChanged' } } }],
    },
    ClientNotification: { oneOf: [{ properties: { method: { enum: ['ready'] } } }] },
    v2: {
      UsageReadParams: { properties: { includeDetails: { type: 'boolean' } }, type: 'object' },
      UsageReadResponse: {
        properties: {
          window: { allOf: [{ $ref: '#/definitions/v2/Window' }], description: 'The window.' },
          byBucket: { additionalProperties: { $ref: '#/definitions/v2/Window' }, type: ['object', 'null'] },
          outcome: { oneOf: [{ enum: ['done'], type: 'string' }, { enum: ['none'], type: 'string' }] },
          extra: { description: 'Anything.' },
        },
        type: 'object',
      },
      Window: { properties: { usedPercent: { type: 'integer' }, resetsAt: { type: ['integer', 'null'] } }, type: 'object' },
      ThreadReadParams: { properties: { threadId: { type: 'string' } }, type: 'object' },
      ThreadReadResponse: { properties: { thread: { $ref: '#/definitions/v2/Thread' } }, type: 'object' },
      ThreadForgetParams: { properties: { threadId: { type: 'string' } }, type: 'object' },
      Thread: { properties: { id: { type: 'string' }, status: { $ref: '#/definitions/v2/Status' } }, type: 'object' },
      Status: {
        oneOf: [
          { properties: { type: { enum: ['idle'] } }, type: 'object' },
          { properties: { type: { enum: ['active'] }, flags: { items: { enum: ['waitingOnApproval'] }, type: 'array' } }, type: 'object' },
        ],
      },
      ThreadChanged: { properties: { threadId: { type: 'string' }, status: { $ref: '#/definitions/v2/Status' } }, type: 'object' },
    },
  },
}

/**
 * Samples that use every name the schema defines, each where it defines it.
 * @type {import('../support/codex-samples.js').CodexSample[]}
 */
const presentSamples = [
  { name: 'usageRead', from: 'client', message: { method: 'usage/read', id: 1, params: { includeDetails: true } } },
  { name: 'usageAnswer', from: 'server', answers: 'usage/read', message: { result: { window: { usedPercent: 40, resetsAt: null }, byBucket: { codex: { usedPercent: 10 } }, outcome: 'none', extra: { anything: [1] } } } },
  { name: 'threadRead', from: 'client', message: { method: 'thread/read', id: 2, params: { threadId: 't' } } },
  { name: 'threadAnswer', from: 'server', answers: 'thread/read', message: { result: { thread: { id: 't', status: { type: 'active', flags: ['waitingOnApproval'] } } } } },
  { name: 'changed', from: 'server', message: { method: 'thread/changed', params: { threadId: 't', status: { type: 'idle' } } } },
  { name: 'ready', from: 'client', message: { method: 'ready' } },
]

test('Codex schema check: finds nothing missing when the schema defines every name where the samples use it', () => {
  assert.deepEqual(findMissing(schema, presentSamples, { requests: ['usage/read', 'thread/read'], notifications: ['thread/changed'], clientNotifications: ['ready'] }), [])
})

test('Codex schema check: names each property, enum value and method the schema lacks, by its path', () => {
  /** Samples with one name each that the schema doesn't define. */
  const samples = [
    { name: 'usageRead', from: 'client', message: { method: 'usage/read', id: 1, params: { includeDetail: true } } },
    { name: 'usageAnswer', from: 'server', answers: 'usage/read', message: { result: { window: { usedPct: 40 }, byBucket: { codex: { usedPercent: 10, limit: 5 } }, outcome: 'gone' } } },
    { name: 'threadAnswer', from: 'server', answers: 'thread/read', message: { result: { thread: { id: 't', status: { type: 'active', flags: ['waitingOnInput'] } } } } },
    { name: 'changed', from: 'server', message: { method: 'thread/changed', params: { threadId: 't', status: { type: 'paused' } } } },
    { name: 'renamed', from: 'server', message: { method: 'thread/updated', params: {} } },
  ]

  assert.deepEqual(findMissing(schema, samples, { requests: ['thread/start'], notifications: ['thread/closed'], clientNotifications: ['initialized'] }), [
    'thread/start: not in ClientRequest',
    'thread/closed: not in ServerNotification',
    'initialized: not in ClientNotification',
    'usageRead: params.includeDetail',
    'usageAnswer: result.window.usedPct',
    'usageAnswer: result.byBucket.codex.limit',
    'usageAnswer: result.outcome = "gone"',
    'threadAnswer: result.thread.status.flags[0] = "waitingOnInput"',
    'changed: params.status.type = "paused"',
    'renamed: thread/updated (not in ServerNotification)',
  ])
})

test('Codex schema check: a name defined only in another type doesn\'t count', () => {
  // `id` is a Thread property, but not one of the reply's own.
  assert.deepEqual(findMissing(schema, [{ name: 'threadAnswer', from: 'server', answers: 'thread/read', message: { result: { id: 't', thread: { id: 't' } } } }]), ['threadAnswer: result.id'])

  // A value of a kind the schema doesn't allow there is named too.
  assert.deepEqual(findMissing(schema, [{ name: 'threadAnswer', from: 'server', answers: 'thread/read', message: { result: { thread: 't' } } }]), ['threadAnswer: result.thread (a string, which the schema doesn\'t allow there)'])
})

test('Codex schema check: names a reply whose type is gone, and refuses a schema it can\'t walk', () => {
  assert.deepEqual(findMissing(schema, [{ name: 'forgetAnswer', from: 'server', answers: 'thread/forget', message: { result: {} } }]), ['forgetAnswer: thread/forget answer (no ThreadForgetResponse in the schema)'])
  assert.throws(() => findMissing({}, presentSamples), /no definitions/)

  /** A schema whose reference names nothing. */
  const broken = structuredClone(schema)

  broken.definitions.v2.Thread.properties.status.$ref = '#/definitions/v2/Missing'
  assert.throws(() => findMissing(broken, presentSamples), /names nothing/)
})
