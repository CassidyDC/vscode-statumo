/**
 * Codex waiting status tests.
 * @file Exercise the passive wrapper, status files, and profile-scoped background reader.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { readWaitingSnapshots, statusDirectory, statusExpiryMs, writerName } from '../../src/providers/codex/waiting-files.js'
import { createWaitingProtocol } from '../../src/providers/codex/waiting-protocol.js'
import { createCodexWaiting } from '../../src/providers/codex/waiting.js'
import { threadId, threadMessages as messages } from '../support/codex-samples.js'

/** The real wrapper entry point launched with an echo CLI in place of Codex. */
const wrapper = path.join(import.meta.dirname, '../../src/providers/codex/waiting-wrapper.js')

/**
 * A notification for the test thread.
 * @param {...string} activeFlags - Flags to include in the active state.
 * @returns {object} The app-server notification.
 */
function active(...activeFlags) {
  return { method: 'thread/status/changed', params: { threadId, status: { type: 'active', activeFlags } } }
}

/**
 * Wait for a local process or a snapshot to finish its asynchronous work.
 * @param {() => unknown} check - A probe whose truthy value signals completion.
 * @returns {Promise<unknown>} The successful probe value.
 */
async function waitFor(check) {
  /** The end of the local test's wait. */
  const end = Date.now() + 5_000

  while (Date.now() < end) {
    /** The latest value returned by the probe. */
    const result = await check()

    if (result) return result

    await delay(15)
  }

  assert.fail('Timed out waiting for the wrapper or reader')
}

test('Codex waiting: observes the initialized profile, combines flags, and ignores superseded replies', () => {
  /** The snapshots published from protocol inputs. */
  const published = []
  const { observe, invalidate } = createWaitingProtocol((home, threads) => published.push({ home, threads }))

  observe('server', messages.waitingOnApproval)
  assert.equal(published.length, 0)
  observe('client', messages.initialize)
  observe('server', messages.initializeAnswer)
  assert.deepEqual(published.at(-1), { home: '/profiles/selected', threads: [{ threadId, activity: 'working', waiting: 'approval' }] })

  observe('client', messages.read)
  observe('server', messages.waitingOnBoth)
  observe('server', messages.readAnswer)
  assert.equal(published.at(-1).threads[0].waiting, 'approval')

  observe('server', messages.waitingOnUserInput)
  assert.equal(published.at(-1).threads[0].waiting, 'input')
  observe('server', { method: 'serverRequest/resolved', params: { threadId, requestId: 0 } })
  assert.equal(published.at(-1).threads[0].waiting, 'input')
  observe('server', messages.working)
  assert.deepEqual(published.at(-1).threads, [{ threadId, activity: 'working', waiting: null }])

  observe('client', messages.unsubscribe)
  observe('server', messages.unsubscribeAnswer)
  observe('server', messages.waitingOnApproval)
  assert.deepEqual(published.at(-1).threads, [])

  observe('client', messages.resume)
  observe('server', messages.resumeAnswer)
  assert.equal(published.at(-1).threads[0].waiting, 'approval')
  observe('server', active('unrecognized'))
  assert.deepEqual(published.at(-1).threads, [])

  observe('server', messages.waitingOnApproval)
  invalidate()
  assert.deepEqual(published.at(-1).threads, [])
  observe('server', messages.waitingOnUserInput)
  observe('server', messages.archived)
  assert.deepEqual(published.at(-1).threads, [])
})

test('Codex waiting: reads every sample the schema check compares with the app server schema', () => {
  /** The snapshots published from protocol inputs. */
  const published = []
  const { observe } = createWaitingProtocol((home, threads) => published.push({ home, threads }))

  /**
   * The thread's reading after a message.
   * @param {'client' | 'server'} direction - Who sent the message.
   * @param {object} message - The sample message.
   * @returns {object | undefined} The thread's reading, or undefined when it has none.
   */
  const readingAfter = (direction, message) => {
    observe(direction, message)
    return published.at(-1)?.threads.find(thread => thread.threadId === threadId)
  }

  observe('client', messages.initialize)
  observe('server', messages.initializeAnswer)
  observe('client', messages.start)
  assert.deepEqual(readingAfter('server', messages.startAnswer), { threadId, activity: 'idle', waiting: null })
  assert.deepEqual(readingAfter('server', messages.waitingOnApproval), { threadId, activity: 'working', waiting: 'approval' })
  assert.deepEqual(readingAfter('server', messages.idle), { threadId, activity: 'idle', waiting: null })

  for (const [closing, opening] of [[messages.closed, messages.started], [messages.deleted, messages.started]]) {
    assert.equal(readingAfter('server', closing), undefined)
    assert.deepEqual(readingAfter('server', opening), { threadId, activity: 'working', waiting: 'input' })
  }

  for (const [request, answer] of [[messages.archive, messages.archiveAnswer], [messages.delete, messages.deleteAnswer]]) {
    observe('client', request)
    assert.equal(readingAfter('server', answer), undefined)
    assert.deepEqual(readingAfter('server', messages.started), { threadId, activity: 'working', waiting: 'input' })
  }
})

test('Codex waiting: relays exact bytes and retires the writer on exit', { skip: process.platform === 'win32' }, async t => {
  /** The canonical Codex home for the fake app server. */
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-waiting-')))

  /** This fake echoes every input byte unmodified. */
  const cli = spawn(process.execPath, [wrapper, process.execPath, '-e', 'process.stdin.pipe(process.stdout)', '--', 'app-server'])
  const exited = once(cli, 'close')

  t.after(async () => {
    cli.kill()
    await exited
    await fs.rm(home, { recursive: true, force: true })
  })

  /** The relayed output as received from the wrapper. */
  const output = []

  cli.stdout.on('data', chunk => output.push(chunk))

  /** A handshake and waiting transition with unrelated private payload data. */
  const messages = Buffer.from([
    { method: 'initialize', id: 1 },
    { id: 1, result: { codexHome: home } },
    { ...active('waitingOnApproval'), extra: 'private 🐈' },
  ].map(message => JSON.stringify(message)).join('\r\n') + '\r\n')

  cli.stdin.write(messages.subarray(0, -6))
  cli.stdin.write(messages.subarray(-6))

  /** The writer's on-disk state after the handshake. */
  const reading = await waitFor(async () => (await readWaitingSnapshots(home)).snapshots[0]?.statuses.get(threadId))

  assert.deepEqual(reading, { activity: 'working', waiting: 'approval' })
  assert.deepEqual(Buffer.concat(output), messages)

  /** The raw user-private file and its declared data fields. */
  const directory = await statusDirectory(home)
  const [name] = (await fs.readdir(directory)).filter(file => file.endsWith('.json'))
  const snapshot = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'))

  assert.deepEqual(Object.keys(snapshot).sort(), ['codexHome', 'confirmedAt', 'threads', 'version'])
  assert.deepEqual(snapshot.threads, [{ threadId, activity: 'working', waiting: 'approval' }])

  /** An oversized frame that must still be forwarded, even when it cannot be observed. */
  const oversized = Buffer.from(`{"method":"ignored","content":"${'x'.repeat(4 * 1024 * 1024)}"}\n${JSON.stringify(active('waitingOnUserInput'))}\n`)

  cli.stdin.write(oversized)
  await waitFor(async () => (await readWaitingSnapshots(home)).snapshots[0]?.statuses.get(threadId)?.waiting === 'input')
  assert.deepEqual(Buffer.concat(output), Buffer.concat([messages, oversized]))

  await fs.chmod(directory, 0o755)

  /** The chat continues to communicate when the writer cannot update the status directory. */
  const unavailable = Buffer.from(`${JSON.stringify(active())}\n`)

  cli.stdin.write(unavailable)
  await waitFor(() => Buffer.concat(output).length === messages.length + oversized.length + unavailable.length)
  assert.deepEqual(Buffer.concat(output).subarray(-unavailable.length), unavailable)
  assert.deepEqual(await readWaitingSnapshots(home), { snapshots: [], reason: null })

  await fs.chmod(directory, 0o700)
  cli.stdin.end()
  assert.deepEqual(await exited, [0, null])
  assert.deepEqual(await fs.readdir(directory), [])
})

test('Codex waiting: a stalled source cannot delay status access or revive a superseded profile', async t => {
  /** The old profile's unresolved read and a confirmation time shared by the fixtures. */
  const first = Promise.withResolvers()
  const now = Date.now()

  /** Two writers for the same thread and one for a different thread. */
  const input = { activity: 'working', waiting: 'input' }
  const approval = { activity: 'working', waiting: 'approval' }

  /** The selected profile state with one ambiguous and one unambiguous thread. */
  const snapshots = [
    { confirmedAt: now, statuses: new Map([[threadId, input], ['other-thread', input]]) },
    { confirmedAt: now, statuses: new Map([[threadId, approval]]) },
  ]

  /** The list of profiles the reader has checked. */
  const reads = []

  /** The running reader. */
  const reader = createCodexWaiting({
    /** Ignore redraw requests during this test. */
    onChange() {},

    /**
     * Simulate a fast or permanently stalled filesystem.
     * @param {string} home - The selected profile.
     * @returns {Promise<import('../../src/providers/codex/waiting-files.js').WaitingSnapshots>} This test's profile reads.
     */
    read: async home => {
      reads.push(home)
      return home === '/old' ? first.promise : { snapshots, reason: null }
    },
  })

  t.after(reader.dispose)
  reader.setHome('/old')
  assert.equal(reader.latest('/old', threadId, new Date(now)), null)
  reader.setHome('/new')
  await waitFor(() => reader.latest('/new', 'other-thread', new Date(now)))
  first.resolve({ snapshots: [{ confirmedAt: now, statuses: new Map([[threadId, approval]]) }], reason: null })
  await delay(0)
  assert.equal(reader.latest('/old', threadId, new Date(now)), null)
  assert.equal(reader.latest('/new', threadId, new Date(now)), null)
  assert.deepEqual(reader.latest('/new', 'other-thread', new Date(now)), { ...input, statusAt: new Date(now) })
  assert.equal(reader.latest('/new', 'other-thread', new Date(now + statusExpiryMs + 1)), null)

  reader.setHome(null)
  assert.equal(reader.latest('/new', 'other-thread', new Date(now)), null)
  reader.dispose()
  reader.setHome('/old')
  assert.deepEqual(reads, ['/old', '/new'])
})

test('Codex waiting: reads its own and the previous format, refuses a file without a version, and reports a live writer\'s newer format', { skip: process.platform === 'win32' }, async t => {
  /** A private Codex home and its status folder, a writer's file, and the formats of a build that teaches readers format 2. */
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'statumo-waiting-format-')))
  const directory = await statusDirectory(home, true)
  const file = path.join(directory, `${process.pid}-00000000-0000-4000-8000-000000000000.json`)
  const teaching = { write: 1, oldest: 1, newest: 2 }
  const now = Date.now()

  t.after(() => fs.rm(home, { recursive: true, force: true }))
  assert.match(path.basename(file), writerName)

  /**
   * Write the writer's file with a format and any added fields.
   * @param {object} fields - The fields to change.
   * @returns {Promise<void>} Resolves once it's written.
   */
  const write = fields => fs.writeFile(file, JSON.stringify({ version: 1, codexHome: home, confirmedAt: now, threads: [{ threadId, activity: 'working', waiting: null }], ...fields }), { mode: 0o600 })

  await write({ extra: 'added' })
  assert.equal((await readWaitingSnapshots(home)).snapshots.length, 1)

  // A reader built in the first version of a change reads the new format and the old one.
  await write({ version: 2 })
  assert.equal((await readWaitingSnapshots(home, { formats: teaching })).snapshots.length, 1)
  await write({})
  assert.equal((await readWaitingSnapshots(home, { formats: teaching })).snapshots.length, 1)

  // These files always named their format, so one without a version is refused.
  await write({ version: undefined })
  assert.deepEqual(await readWaitingSnapshots(home), { snapshots: [], reason: null })

  // A newer format counts only while its writer is live.
  await write({ version: 2 })
  assert.deepEqual(await readWaitingSnapshots(home), { snapshots: [], reason: 'newerFormat' })
  assert.deepEqual(await readWaitingSnapshots(home, { now: new Date(Date.now() + statusExpiryMs + 1_000) }), { snapshots: [], reason: null })
})
