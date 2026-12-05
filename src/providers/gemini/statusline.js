/**
 * Antigravity CLI status-line helper.
 * @file Publish a local usage snapshot from Antigravity's documented status-line JSON.
 */

import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { snapshotFolder, writeReading } from './snapshots.js'

/** The largest status-line payload Statumo inspects. */
const maxInputBytes = 256 * 1024

/** Stop forwarding when the formatter closes its input early. */
function stopForwarding() {
  // The helper can still use the CLI payload after the downstream command exits.
}

/**
 * Consume one status-line payload, optionally forwarding the original bytes to the user's formatter.
 * @returns {Promise<void>} Resolves after input has been forwarded and the snapshot attempted.
 */
async function main() {
  /** The optional destination, whether stdout is a pipeline, and the bounded copy of the input. */
  const directory = process.env.STATUMO_GEMINI_STATUS_DIRECTORY || path.join(os.homedir(), snapshotFolder)
  const passthrough = process.argv.includes('--passthrough')
  const chunks = []

  /** The bytes read so far. */
  let size = 0

  if (passthrough) process.stdout.on('error', stopForwarding)

  for await (const chunk of process.stdin) {
    if (passthrough && !process.stdout.destroyed && !process.stdout.write(chunk)) await once(process.stdout, 'drain').catch(stopForwarding)
    size += chunk.length

    if (size <= maxInputBytes) chunks.push(chunk)
  }

  if (size > maxInputBytes) return

  await writeReading(directory, JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

main().catch(() => {
  // A snapshot error must never replace the user's terminal status line or expose the input.
})
