/**
 * Terminal progress tests.
 * @file Check the animation, elapsed time, plain redirected output, and cleanup after a failed operation.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { createTerminalProgress } from '../../scripts/terminal-progress.js'

/**
 * Create a stream that keeps what's written to it.
 * @param {boolean} isTTY - Whether the stream is a terminal.
 * @returns {{ stream: { isTTY: boolean, columns: number, write: (chunk: string) => void }, chunks: string[] }} The stream, and what was written.
 */
function captureStream(isTTY) {
  /** What was written. */
  const chunks = []

  return {
    chunks,
    stream: {
      isTTY,
      columns: 100,

      /**
       * Keep a chunk.
       * @param {string} chunk - The chunk.
       * @returns {void}
       */
      write: chunk => {
        chunks.push(chunk)
      },
    },
  }
}

test('animates on a terminal while waiting, and stops cleanly after a failure', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })

  /** The terminal, and the progress under test. */
  const { stream, chunks } = captureStream(true)
  const progress = createTerminalProgress('Drawing glyphs', stream)

  await assert.rejects(async () => {
    try {
      assert.match(stripVTControlCharacters(chunks[0]), /Drawing glyphs \(0s\)/)
      t.mock.timers.tick(1200)
      assert.notEqual(chunks[0], chunks.at(-1))
      assert.match(stripVTControlCharacters(chunks.at(-1)), /\(1s\)/)
      progress.update('Building the font')
      assert.match(chunks.at(-1), /Building the font/)

      throw new Error('Font build failed')
    } finally {
      progress.stop()
    }
  }, /Font build failed/)

  assert.equal(chunks.at(-1), '\r\u001b[2K')

  /** How many chunks were written when the progress stopped. */
  const stoppedCount = chunks.length

  progress.stop()
  progress.update('Must stay stopped')
  t.mock.timers.tick(5000)

  assert.equal(chunks.length, stoppedCount)
})

test('prints each stage once without animation or control sequences when output is redirected', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })

  /** The redirected stream, and the progress under test. */
  const { stream, chunks } = captureStream(false)
  const progress = createTerminalProgress('Drawing glyphs', stream)

  progress.update('Building the font')
  progress.update('Building the font')
  t.mock.timers.tick(5000)
  progress.stop()

  assert.deepEqual(chunks, ['Drawing glyphs\n', 'Building the font\n'])
})
