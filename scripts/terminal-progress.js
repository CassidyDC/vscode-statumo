/**
 * Terminal progress.
 * @file Show a script's current stage and elapsed time on an animated line, or as plain stage messages when output is redirected.
 */

/**
 * The spinner's frames.
 * @type {string[]}
 */
const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

/**
 * The ANSI colors that start and end the animated line.
 * @type {{ info: string, reset: string }}
 */
const colors = { info: '\u001b[34m', reset: '\u001b[0m' }

/**
 * Start showing progress, which the caller stops before printing its result and on every error path.
 * @param {string} initialMessage - The first stage.
 * @param {{ isTTY?: boolean, columns?: number, write: (chunk: string) => unknown }} [stream] - Where progress goes, apart from the script's results.
 * @returns {{ update: (message: string) => void, stop: () => void }} Reports the next stage, and stops; stopping twice does nothing.
 */
function createTerminalProgress(initialMessage, stream = process.stderr) {
  /** When the progress started. */
  const started = Date.now()

  /** The stage shown, the spinner's next frame, and whether the progress stopped. */
  let message = initialMessage
  let frame = 0
  let isStopped = false

  /**
   * Draw one frame on the line, clearing what a longer stage left behind.
   * @returns {void}
   */
  function render() {
    /** The seconds since the progress started, and the line, kept to one row of the terminal. */
    const elapsed = Math.floor((Date.now() - started) / 1000)
    const line = `${frames[frame++ % frames.length]} ${message} (${elapsed}s)`.slice(0, Math.max(1, (stream.columns || 80) - 1))

    stream.write(`\r\u001b[2K${colors.info}${line}${colors.reset}`)
  }

  if (stream.isTTY) render()
  else stream.write(`${message}\n`)

  /** The animation's timer, only on a terminal, which never keeps a finished script running. */
  const timer = stream.isTTY ? setInterval(render, 120) : undefined

  timer?.unref?.()

  return {
    /**
     * Show the next stage right away, without repeating an unchanged one when output is redirected.
     * @param {string} nextMessage - The stage.
     * @returns {void}
     */
    update(nextMessage) {
      if (isStopped || nextMessage === message) return

      message = nextMessage

      if (stream.isTTY) render()
      else stream.write(`${message}\n`)
    },

    /**
     * Stop the animation and clear its line before the script prints its result or failure.
     * @returns {void}
     */
    stop() {
      if (isStopped) return

      isStopped = true
      clearInterval(timer)

      if (stream.isTTY) stream.write('\r\u001b[2K')
    },
  }
}

/**
 * Show progress while asynchronous work runs, stopping it however the work ends.
 * @template T
 * @param {string} message - The first stage.
 * @param {(update: (message: string) => void) => Promise<T>} operation - The work, which may report later stages.
 * @returns {Promise<T>} The work's result.
 */
async function withTerminalProgress(message, operation) {
  /** The progress. */
  const progress = createTerminalProgress(message)

  try {
    return await operation(progress.update)
  } finally {
    progress.stop()
  }
}

export { createTerminalProgress, withTerminalProgress }
