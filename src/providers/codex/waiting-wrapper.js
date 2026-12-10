/**
 * Opt-in Codex CLI wrapper.
 * @file Forward Codex traffic unchanged and publish only the IDE connection's live thread status.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { heartbeatMs, statusDirectory, statusExpiryMs, waitingFormats, writerName } from './waiting-files.js'
import { createWaitingProtocol } from './waiting-protocol.js'

/** The largest frame to inspect and the maximum number of bytes queued away from the pipes. */
const maxFrameBytes = 4 * 1024 * 1024

/**
 * The code the wrapper exits with when Codex can't be started, as a shell does for a missing command,
 * so the Codex extension sees the failure.
 * @type {number}
 */
const launchFailedCode = 127

/** Newline in the app-server's JSONL transport. */
const newline = 10

/**
 * Create a bounded decoder for one direction of the connection.
 * @param {(message: object) => void} observe - Read a complete message.
 * @param {() => void} invalidate - Discard observations whose continuity is uncertain.
 * @returns {{feed: function, skip: function}} Operations to decode or resynchronize the stream.
 */
function createFramer(observe, invalidate) {
  /** Pieces of the current frame and their byte count. */
  let fragments = []
  let size = 0
  let skipping = false

  /** Clear the incomplete frame and resume at the next newline. */
  function skip() {
    fragments = []
    size = 0
    skipping = true
  }

  /**
   * Interpret a chunk, buffering only a bounded incomplete frame.
   * @param {Buffer} chunk - Bytes already relayed to the other side.
   */
  function feed(chunk) {
    for (let start = 0; start < chunk.length;) {
      /** This fragment stops at the next newline or the end of the chunk. */
      const end = chunk.indexOf(newline, start)
      const part = chunk.subarray(start, end === -1 ? chunk.length : end)

      start = end === -1 ? chunk.length : end + 1

      if (!skipping && size + part.length > maxFrameBytes) {
        skip()
        invalidate()
      }

      if (!skipping && part.length) {
        fragments.push(part)
        size += part.length
      }

      if (end === -1) continue

      if (!skipping && size) {
        try {
          /** The decoded JSONL message. */
          const message = JSON.parse(Buffer.concat(fragments, size).toString('utf8'))

          if (message && typeof message === 'object') observe(message)
        } catch {
          invalidate()
        }
      }

      fragments = []
      size = 0
      skipping = false
    }
  }

  return { feed, skip }
}

/**
 * Observe the forwards in order, outside the stream handlers that relay the chat.
 * @param {ReturnType<typeof createWaitingProtocol>} protocol - The thread-status observer.
 * @returns {{queue: function, close: function}} Operations to enqueue bytes or stop processing.
 */
function createObserver(protocol) {
  /** Each half of the connection has its own incomplete line. */
  const client = createFramer(message => protocol.observe('client', message), protocol.invalidate)
  const server = createFramer(message => protocol.observe('server', message), protocol.invalidate)

  /** The bounded queue of chunks waiting to be inspected. */
  let pending = []
  let bytes = 0
  let scheduled = null
  let lost = false

  /** Rearm the decoder after a gap and inspect the queued forwards. */
  function drain() {
    scheduled = null

    if (lost) {
      protocol.invalidate()
      client.skip()
      server.skip()
      lost = false
    }

    for (const [direction, chunk] of pending) (direction === 'client' ? client : server).feed(chunk)

    pending = []
    bytes = 0
  }

  /**
   * Queue a copy of the reference to an already forwarded chunk.
   * @param {'client'|'server'} direction - The sender of the chunk.
   * @param {Buffer} chunk - The forwarded bytes.
   */
  function queue(direction, chunk) {
    if (bytes + chunk.length > 2 * maxFrameBytes) {
      pending = []
      bytes = 0
      lost = true
    }

    if (chunk.length <= maxFrameBytes) {
      pending.push([direction, chunk])
      bytes += chunk.length
    } else {
      pending = []
      bytes = 0
      lost = true
    }

    scheduled ??= setImmediate(drain)
  }

  /** Stop examining the connection and drop any frames still queued. */
  function close() {
    clearImmediate(scheduled)
    pending = []
  }

  return { queue, close }
}

/**
 * Remove expired snapshots from writers whose processes have exited.
 * @param {string} directory - The verified, private status directory.
 */
async function pruneWriters(directory) {
  /** The oldest timestamps to retain even if a process has died. */
  const cutoff = Date.now() - statusExpiryMs

  for (const name of await fs.readdir(directory)) {
    /** The process ID from a recognized snapshot name. */
    const pid = Number(name.replace(/\.tmp$/u, '').match(writerName)?.[1])

    if (!Number.isSafeInteger(pid) || pid <= 0) continue

    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code !== 'ESRCH') continue

      /** The snapshot of this inactive writer. */
      const file = path.join(directory, name)

      try {
        if ((await fs.lstat(file)).mtimeMs < cutoff) await fs.unlink(file)
      } catch {
        // Another wrapper may already have removed it.
      }
    }
  }
}

/**
 * Write atomic snapshots for one connection without blocking either of its streams.
 * @param {import('../../files/formats.js').FileFormats} [formats] - The format to write.
 * @returns {{publish: function, close: function}} Operations to update and retire a writer.
 */
function createPublisher(formats = waitingFormats) {
  /** The writer's unique file name, including the PID used to prune abandoned writers. */
  const name = `${process.pid}-${randomUUID()}.json`

  /** The latest profile and thread state, and the active write, if any. */
  let home = null
  let threads = []
  let canonicalHome = null
  let verifiedHome = null
  let directory = null
  let writing = null
  let dirty = false
  let closed = false

  /** Resolve the private folder and write the newest snapshot on each pass. */
  async function write() {
    try {
      while (dirty && !closed) {
        dirty = false

        if (verifiedHome !== home) {
          /** Resolve the reported profile once, so a later symlink change cannot redirect live writes. */
          const reportedHome = home
          const canonical = await fs.realpath(reportedHome)

          if (reportedHome !== home) continue

          verifiedHome = reportedHome
          canonicalHome = canonical
        }

        /** The canonical profile and private folder for this snapshot. */
        const codexHome = canonicalHome
        const resolved = await statusDirectory(codexHome, true)

        if (verifiedHome !== home) continue

        if (directory !== resolved) {
          if (directory) await fs.rm(path.join(directory, name), { force: true })

          directory = resolved
          void pruneWriters(directory).catch(() => {})
        }

        if (closed) break

        /** The temporary and visible paths. */
        const file = path.join(directory, name)
        const temporary = `${file}.tmp`

        /** Only the status, confirmation time, and identities are written. */
        const snapshot = JSON.stringify({ version: formats.write, codexHome, confirmedAt: Date.now(), threads })

        await fs.writeFile(temporary, snapshot, { mode: 0o600 })
        await fs.rename(temporary, file)
      }
    } catch {
      // An unavailable status file must expire without interfering with the Codex conversation.
    } finally {
      writing = null
    }
  }

  /** Schedule a write once profile identity is known. */
  function confirm() {
    if (!home || closed) return

    dirty = true
    writing ??= write()
  }

  /** The timer confirms state even if an open prompt produces no more messages. */
  const heartbeat = setInterval(confirm, heartbeatMs)

  heartbeat.unref()

  /**
   * Update the metadata to confirm in this writer's next snapshot.
   * @param {string} codexHome - Profile reported by the actual IDE server.
   * @param {object[]} states - The latest thread states from that server.
   */
  function publish(codexHome, states) {
    home = codexHome
    threads = states
    confirm()
  }

  /** Stop confirming the snapshot and remove this writer's own files. */
  async function close() {
    closed = true
    clearInterval(heartbeat)
    await writing

    if (!directory) return

    await Promise.all([name, `${name}.tmp`].map(file => fs.rm(path.join(directory, file), { force: true }).catch(() => {})))
  }

  return { publish, close }
}

/**
 * Launch the real Codex executable and preserve its arguments, environment, and exit status.
 * @param {string} executable - The absolute path to the bundled Codex CLI.
 * @param {string[]} args - The original arguments from the Codex extension.
 */
function run(executable, args) {
  /** Only app-server invocations use the observable JSONL pipes. */
  const observe = args.includes('app-server')
  const child = spawn(executable, args, { stdio: observe ? ['pipe', 'pipe', 'inherit'] : 'inherit' })

  /** The signals to relay on supported Unix hosts. */
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']

  /**
   * Send an incoming shutdown signal to the owned Codex process.
   * @param {NodeJS.Signals} signal - The signal received by the wrapper.
   */
  const relaySignal = signal => child.kill(signal)

  for (const signal of signals) process.on(signal, relaySignal)

  /** The optional metadata operations alongside the forwards. */
  const publisher = observe ? createPublisher() : null
  const observer = publisher ? createObserver(createWaitingProtocol(publisher.publish)) : null

  /** Cleanup of this writer once either side disconnects. */
  let stopping = null

  /**
   * Inspect an IDE-to-Codex chunk after it has been forwarded.
   * @param {Buffer} chunk - The original IDE message bytes.
   */
  const fromClient = chunk => observer.queue('client', chunk)

  /**
   * Inspect a Codex-to-IDE chunk after it has been forwarded.
   * @param {Buffer} chunk - The original app-server message bytes.
   */
  const fromServer = chunk => observer.queue('server', chunk)

  /** Stop confirming status when the IDE or server closes its end of the connection. */
  function stopObservation() {
    if (!observer || stopping) return stopping

    observer.close()
    process.stdin.off('data', fromClient)
    child.stdout.off('data', fromServer)
    stopping = publisher.close()
    return stopping
  }

  if (observer) {
    process.stdin.pipe(child.stdin)
    child.stdout.pipe(process.stdout, { end: false })
    process.stdin.on('data', fromClient)
    process.stdin.once('end', stopObservation)
    child.stdout.on('data', fromServer)
    child.stdin.on('error', () => child.kill())
    process.stdout.on('error', () => child.kill())
  }

  /** Whether Codex couldn't be started, which ends the wrapper with a failure code. */
  let launchFailed = false

  child.on('error', error => {
    if (child.pid !== undefined) {
      console.error(`Codex failed: ${error.message}`)
      return
    }

    launchFailed = true
    process.exitCode = launchFailedCode
    console.error(`Could not launch Codex: ${error.message}`)
  })

  child.on('close', async (code, signal) => {
    if (observer) {
      process.stdin.off('end', stopObservation)
      process.stdin.unpipe(child.stdin)
      process.stdin.pause()
      await stopObservation()
    }

    for (const forwarded of signals) process.off(forwarded, relaySignal)

    if (launchFailed) process.exitCode = launchFailedCode
    else if (signal) process.kill(process.pid, signal)
    else process.exitCode = code === null || code < 0 ? 1 : code
  })
}

/** The manually configured bundled CLI path, followed by the extension's original arguments. */
const [executable, ...args] = process.argv.slice(2)

if (executable && path.isAbsolute(executable)) run(executable, args)
else {
  console.error('Pass the absolute path to the Codex CLI as the first argument.')
  process.exitCode = 1
}
