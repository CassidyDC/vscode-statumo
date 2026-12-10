/**
 * Codex usage resets.
 * @file Keep the Codex app server's live status current, and use a usage reset after asking first.
 */

import * as vscode from 'vscode'
import { findCodexProgram, requestAppServer } from '../providers/codex/app-server.js'
import { createCodexAccount } from '../providers/codex/account.js'
import { consumeReset, createLivePoller, mergeLiveStatus, readLiveStatus } from '../providers/codex/live.js'
import { formatReset } from '../view/format.js'
import { createSharedCodexStatus } from './shared-codex-status.js'

/**
 * The Codex extension's id, whose folder holds the Codex program.
 * @type {string}
 */
const codexExtensionId = 'openai.chatgpt'

/**
 * How old the live status may be when the window gets focus before it's read again, in milliseconds.
 * @type {number}
 */
const focusReadAgeMs = 60_000

/**
 * How many times using a reset reads the status while the app server leaves out the reset details.
 * @type {number}
 */
const detailReadAttempts = 3

/**
 * Create the Codex live status poller, and the commands that read it now and use a usage reset.
 * @param {object} options - Where settings come from, and what to tell.
 * @param {() => import('../settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {string} [options.storageDirectory] - The profile folder where windows share live readings.
 * @param {() => boolean} options.isFocused - Whether the window has focus.
 * @param {() => void} options.onChange - Called after each live read, to redraw the items.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when a live read starts or finishes.
 * @param {{ warn: (message: string) => void, info: (message: string) => void }} options.log - Where failures and resets are logged.
 * @param {ReturnType<typeof createCodexAccount>} [options.account] - The Codex account tracker the usage reader shares.
 * @param {number} [options.requestTimeoutMs] - How long each app server request may take, which tests shorten.
 * @returns {{ latest: (home: string) => Promise<import('../providers/codex/live.js').LiveStatus | null>, readIfOld: () => Promise<void>, fetchNow: () => Promise<void>, useReset: () => Promise<void>, dispose: () => void }} The poller and commands.
 */
function createCodexResets({ readSettings, storageDirectory, isFocused, onChange, onFetchingChange, log, account = createCodexAccount(), requestTimeoutMs }) {
  /**
   * Give where app server requests go, or null while the Codex item is off. The Codex program is found when a request is sent.
   * @returns {import('../providers/codex/live.js').LiveTarget | null} The target.
   */
  const getTarget = () => {
    /** The current settings. */
    const settings = readSettings()

    if (!settings.tools.codex.enabled) return null

    /** The Codex home folder. */
    const home = settings.codexDirectory

    return {
      home,

      /**
       * Send one request to the app server for this home folder.
       * @param {string} method - The request's method.
       * @param {object} params - The request's parameters.
       * @returns {Promise<any>} The request's result.
       */
      request: (method, params) => requestAppServer({
        program: findCodexProgram(vscode.extensions.getExtension(codexExtensionId)?.extensionPath),
        codexHome: home,
        method,
        params,
        timeoutMs: requestTimeoutMs,
      }),

      /**
       * Read how Codex signs in for this home folder.
       * @returns {Promise<'subscription' | 'api' | null>} How Codex signs in, or null when its sign-in file doesn't say.
       */
      readAccess: async () => (await account.read(home)).access,
    }
  }

  /** The profile's shared cache, and the last write from this window. */
  const shared = storageDirectory ? createSharedCodexStatus(storageDirectory) : null
  let lastWrite = Promise.resolve()

  /** The live status poller. */
  const poller = createLivePoller({
    getTarget,
    isWanted: isFocused,
    onFetchingChange,

    /**
     * Share a successful read and redraw this window.
     * @param {import('../providers/codex/live.js').LiveStatus} status - The new status.
     * @param {string} home - The Codex home folder it belongs to.
     * @returns {void}
     */
    onChange: (status, home) => {
      if (shared) {
        lastWrite = lastWrite.then(() => shared.write(home, status)).catch(error => {
          log.warn(`Couldn't share Codex usage: ${error.message}`)
        })
      }

      onChange()
    },

    /**
     * Log a failure to read the live status.
     * @param {string} message - The failure's message.
     * @returns {void}
     */
    warn: message => log.warn(message),
  })

  /**
   * Give the newest reading from this window or another window in the profile, each part the newer
   * of the two by its own read time.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<import('../providers/codex/live.js').LiveStatus | null>} The newest reading.
   */
  async function latest(home) {
    if (getTarget()?.home !== home) return null

    /** The shared reading and this window's most recent read. */
    const saved = await shared?.read(home).catch(() => null)
    const local = poller.latest()

    if (getTarget()?.home !== home) return null

    return mergeLiveStatus(local, saved ?? null)
  }

  /**
   * Fetch while focused if neither this window nor another has a recent reading.
   * @returns {Promise<void>} Resolves after any needed read.
   */
  async function readIfOld() {
    /** The current Codex home and its latest status. */
    const home = getTarget()?.home
    const status = home ? await latest(home) : null

    if (home && isFocused() && (!status || Date.now() - status.readAt.getTime() > focusReadAgeMs)) await poller.read()
  }

  /**
   * Use the Codex usage reset that expires soonest, after asking to confirm.
   * @returns {Promise<void>} Resolves once the reset is used, declined, or fails.
   */
  async function useReset() {
    /** Where the reset's requests go, so the status read and the reset used belong to one account. */
    const target = getTarget()

    if (!target) {
      void vscode.window.showInformationMessage('Turn on the Codex item to use a Codex usage reset.')
      return
    }

    /**
     * The status read now, again while the app server leaves out the reset details, or null when a read fails.
     * Only this read's details are used, never ones kept from an earlier read.
     */
    const status = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Reading Codex usage resets…' },
      async () => {
        /** The latest status. */
        let latest = null

        for (let attempt = 0; attempt < detailReadAttempts; attempt += 1) {
          try {
            latest = await readLiveStatus(target.request, new Date(), target.readAccess)
          } catch (error) {
            poller.fail(error)
            return null
          }

          poller.accept(latest, target.home)

          if (!latest.resets || latest.resets.availableCount === 0 || latest.resets.credits?.length) break
        }

        return latest
      },
    )

    /** The account's resets, and the one that expires soonest. */
    const resets = status?.resets ?? null
    const credit = resets?.credits?.[0]

    if (!credit) {
      /** Why no reset can be used. */
      const reason = !resets
        ? 'Couldn’t read Codex usage resets. See the Statumo output for details.'
        : resets.availableCount === 0
          ? 'No Codex usage resets are available.'
          : `Codex reports ${resets.availableCount} usage resets, but didn’t send their details, which using one needs. This happens when Codex can’t reach OpenAI in time. Try again in a moment.`

      void vscode.window.showWarningMessage(reason)

      return
    }

    /** When the reset expires, and how many are left after it. */
    const expires = credit.expiresAt ? ` It expires ${formatReset(credit.expiresAt, new Date(), { timeFormat: readSettings().timeFormat })}.` : ''
    const left = Math.max(0, resets.availableCount - 1)

    /** The confirm button's label. */
    const confirm = 'Use Reset'

    /** The choice made. */
    const choice = await vscode.window.showWarningMessage(
      'Use a Codex usage reset?',
      {
        modal: true,
        detail: `This uses “${credit.title}” to reset your Codex usage limits now, and can’t be undone.${expires} You’ll have ${left} left.`,
      },
      confirm,
    )

    if (choice !== confirm) return

    try {
      /** What using the reset did. */
      const { outcome, message } = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Resetting Codex usage…' },
        () => consumeReset(target.request, credit.id),
      )

      log.info(`Used Codex usage reset ${credit.id}: ${outcome}`)

      if (outcome === 'reset') void vscode.window.showInformationMessage(message)
      else void vscode.window.showWarningMessage(message)
    } catch (error) {
      void vscode.window.showErrorMessage(`Couldn’t reset Codex usage: ${error instanceof Error ? error.message : String(error)}`)
    }

    await poller.read()
    await lastWrite
  }

  /**
   * Read the live status now, showing progress in the status bar and a warning when it fails.
   * @returns {Promise<void>} Resolves once the read finishes or fails.
   */
  async function fetchNow() {
    /** The status read, or null when it couldn't be read. */
    const status = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Reading Codex usage' }, () => poller.read())

    await lastWrite

    if (!status) void vscode.window.showWarningMessage('Couldn’t read Codex usage. See the Statumo output for details.')
  }

  return { latest, readIfOld, fetchNow, useReset, dispose: poller.dispose }
}

export { createCodexResets }
