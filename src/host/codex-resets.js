/**
 * Codex usage resets.
 * @file Keep the Codex app server's live status current, and use a usage reset after asking first, keeping its key in the Codex home until its outcome is known.
 */

import { randomUUID } from 'node:crypto'
import * as vscode from 'vscode'
import { AppServerError, findCodexProgram, invalidRequestCode, requestAppServer } from '../providers/codex/app-server.js'
import { createCodexAccount } from '../providers/codex/account.js'
import { consumeReset, createLivePoller, forSignIn, mergeLiveStatus, readLiveStatus } from '../providers/codex/live.js'
import { createRememberedReset, forgetDamagedReset, forgetRememberedReset, readRememberedReset, rememberedResetPath, resolveResetAccount, rewriteRememberedReset } from '../providers/codex/remembered-reset.js'
import { createSourceTracker, readClock, timeRead } from '../usage/sources.js'
import { formatReset } from '../view/format.js'
import { createCodexWaits } from './codex-waits.js'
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
 * How long after another window sent a remembered reset that window may still be waiting for its
 * answer, in milliseconds.
 * @type {number}
 */
const otherWindowMs = 60_000

/**
 * The messages the reset command shows. None holds the server's own text, which goes to the debug log.
 * @type {Record<string, string>}
 */
const resetMessages = {
  running: 'A Codex usage reset is already running in this window.',
  unreadable: 'Statumo can’t read Codex’s sign-in file, so it can’t tell which Codex account is signed in, and won’t use a reset until it can.',
  unknown: 'Statumo can’t tell which Codex account is signed in, so it can’t use a reset safely.',
  mismatch: 'Codex’s sign-in file and the Codex app server name different accounts, so Statumo won’t use a reset until Codex’s sign-in is consistent. Run `codex logout`, then sign in to Codex again.',
  newer: 'A newer version of Statumo is waiting to learn whether a Codex usage reset went through, so this one won’t use another. Reload this window or update Statumo.',
  otherWindow: 'Another window is using a Codex usage reset. Try again in a minute.',
  cantSave: 'Couldn’t save the Codex usage reset in the Codex home folder before using it, so it wasn’t used. Check that the folder can be written.',
  cantWrite: 'Couldn’t update Statumo’s note of the Codex usage reset in the Codex home folder, so it will check the same reset next time and offer no other. Check that the folder can be written.',
  changed: 'Statumo’s note of the earlier Codex usage reset changed since it was read, so it was left alone. Run the command again.',
  reset: 'Your Codex usage limits were reset.',
  alreadyRedeemed: 'Your earlier request to use the Codex usage reset went through, so your limits were reset.',
  nothingToReset: 'Your Codex usage doesn’t need a reset right now, so the reset wasn’t used.',
  noCredit: 'No Codex usage resets are available.',
  mayHaveBeenUsed: 'The Codex usage reset may have been used. Codex now says there’s nothing to reset or no reset left, which is also what follows an earlier request that went through, so Statumo has stopped checking it.',
  expiredMayHaveBeenUsed: 'The earlier Codex usage reset may have been used. It has expired, and Codex gave no clear answer, so Statumo has stopped checking it.',
  redeemed: 'Your earlier Codex usage reset went through, so your limits were reset.',
  redeeming: 'Your earlier Codex usage reset is still being applied. Try again in a moment.',
  forgotten: 'Statumo forgot the earlier Codex usage reset. It may have been used.',
  notUsed: 'The Codex usage reset wasn’t used:',
  outcomeUnknown: 'Statumo doesn’t know whether the Codex usage reset was used:',
  stillUnknown: 'Statumo still doesn’t know whether the earlier Codex usage reset was used:',
  runAgain: 'Run the command again to check the same reset, which can’t use a second one.',
  appServerOff: 'Statumo reads Codex usage resets from the Codex app server, which it doesn’t start while `statumo.codex.fetchLimitsFromAppServer` is off. Turn the setting on to use a reset.',
}

/**
 * What the fetch command says while `statumo.codex.fetchLimitsFromAppServer` is off.
 * @type {string}
 */
const fetchOffMessage = 'Statumo shows the limits in Codex’s session logs, since `statumo.codex.fetchLimitsFromAppServer` is off. Turn the setting on to read Codex’s current limits from the Codex app server.'

/**
 * What one request to use a reset came back with:
 * - `outcome`: one of the four outcomes the schema names, which settles the reset;
 * - `notSent`: a request that surely reached nobody, since it wasn't sent, or the app server refused it with `-32600` before forwarding anything;
 * - `unknown`: anything else, with its reason code and whether the app server answered it, with an outcome the schema doesn't name.
 * @typedef {{ kind: 'outcome', outcome: import('../providers/codex/live.js').ResetOutcome } | { kind: 'notSent', reason: import('../usage/reasons.js').ReasonCode } | { kind: 'unknown', reason: import('../usage/reasons.js').ReasonCode, isAnswer: boolean }} SendResult
 */

/**
 * Say why a request's outcome is unknown, by its reason code.
 * @param {import('../usage/reasons.js').ReasonCode} reason - The reason code.
 * @returns {string} The reason, to follow a colon.
 */
function failureText(reason) {
  return {
    timeout: 'Codex didn’t answer in time',
    notFound: 'Statumo couldn’t start the Codex program',
    refused: 'the Codex app server answered with an error or stopped',
    invalidResponse: 'Codex answered in a way Statumo can’t read',
  }[reason] ?? 'something unexpected went wrong'
}

/**
 * Say why a request reached nobody, by its reason code.
 * @param {import('../usage/reasons.js').ReasonCode} reason - The reason code.
 * @returns {string} The reason, to follow a colon.
 */
function notSentText(reason) {
  return {
    timeout: 'the Codex app server didn’t start in time',
    notFound: 'Statumo couldn’t start the Codex program',
    refused: 'Codex refused it before sending it to OpenAI',
  }[reason] ?? 'the Codex app server didn’t start'
}

/**
 * Create the Codex live status poller, and the commands that read it now and use a usage reset.
 * @param {object} options - Where settings come from, and what to tell.
 * @param {() => import('../settings.js').Settings} options.readSettings - Reads the current settings.
 * @param {string} [options.storageDirectory] - The profile folder where windows share live readings, and how long the app server's automatic reads wait after failures.
 * @param {string} [options.machineId] - The machine's ID, which keys each Codex home's wait with the home.
 * @param {() => boolean} options.isFocused - Whether the window has focus.
 * @param {() => void} options.onChange - Called after each live read, and by the fetch command while the app server is off, to redraw the items.
 * @param {(fetching: boolean) => void} [options.onFetchingChange] - Reports when a live read starts or finishes.
 * @param {{ warn: (message: string) => void, info: (message: string) => void, debug?: (message: string) => void }} options.log - Where failures and resets are logged, with the server's own text at the debug level.
 * @param {ReturnType<typeof createCodexAccount>} [options.account] - The Codex account tracker the usage reader shares.
 * @param {number} [options.requestTimeoutMs] - How long each app server request may take, which tests shorten.
 * @param {() => Date} [options.now] - Gives the current time for the reset command's remembered reset, which tests move.
 * @returns {{ latest: (home: string) => Promise<import('../providers/codex/live.js').LiveStatus | null>, readIfOld: () => Promise<void>, fetchNow: () => Promise<void>, useReset: () => Promise<void>, sources: (settings: import('../settings.js').Settings) => import('../usage/sources.js').SourceState[], dispose: () => void }} The poller, the commands, and what the live reads last tried.
 */
function createCodexResets({ readSettings, storageDirectory, machineId = '', isFocused, onChange, onFetchingChange, log, account = createCodexAccount(), requestTimeoutMs, now = () => new Date() }) {
  /** This window's random ID, which names it in the requests of a remembered reset. */
  const windowId = randomUUID()

  /** Whether a reset is running in this window. */
  let isResetting = false

  /**
   * Give where app server requests go, or null while the Codex item or `statumo.codex.fetchLimitsFromAppServer`
   * is off, so no app server starts. The Codex program is found when a request is sent.
   * @returns {import('../providers/codex/live.js').LiveTarget | null} The target.
   */
  const getTarget = () => {
    /** The current settings. */
    const settings = readSettings()

    if (!settings.tools.codex.enabled || !settings.codexReadAppServer) return null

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

      /**
       * Give the account the tracker holds as current for this home folder, before a read begins.
       * @returns {Promise<string | null>} The account's fingerprint, or null when none is known.
       */
      identify: async () => (await account.identity(home)).current,

      /**
       * Decide whether an answer for this home folder can show, by the account it names.
       * @param {string | null} before - The current account's fingerprint when the read began.
       * @param {string | null | undefined} accountId - The account ID the answer names.
       * @param {Date} readAt - When the read began.
       * @returns {Promise<import('../providers/codex/account.js').AnswerVerdict>} Whether it shows, and its account.
       */
      admit: (before, accountId, readAt) => account.admit(home, before, accountId, readAt),
    }
  }

  /** The profile's shared cache, and the last write from this window. */
  const shared = storageDirectory ? createSharedCodexStatus(storageDirectory) : null
  let lastWrite = Promise.resolve()

  /** The shared cache's last read, as an input with its attempt, success, reading, and failure. */
  const sharedTracker = createSourceTracker(['sharedStatus'])

  /** The live status poller, whose automatic reads wait longer while the app server keeps failing, in every window. */
  const poller = createLivePoller({
    getTarget,
    isWanted: isFocused,
    onFetchingChange,
    ...(storageDirectory && { waits: createCodexWaits(storageDirectory, machineId) }),

    /**
     * Share a successful read and redraw this window.
     * @param {import('../providers/codex/live.js').LiveStatus} status - The new status.
     * @param {string} home - The Codex home folder it belongs to.
     * @returns {void}
     */
    onChange: (status, home) => {
      if (shared) {
        lastWrite = lastWrite.then(() => shared.write(home, status)).catch(error => {
          log.warn('Couldn\'t share Codex usage with other windows.')
          log.debug?.(`Couldn't share Codex usage: ${error.message}`)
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

    /**
     * Log a failure's own text.
     * @param {string} message - The text.
     * @returns {void}
     */
    debug: message => log.debug?.(message),
  })

  /**
   * Give the newest reading from this window or another window in the profile, each part the newer
   * of the two by its own read time. A reading for another account than the current one, or a part
   * read before the last sign-in change, is left out. The shared file stays, since another window may
   * have just written it.
   * @param {string} home - The Codex home folder.
   * @returns {Promise<import('../providers/codex/live.js').LiveStatus | null>} The newest reading.
   */
  async function latest(home) {
    if (getTarget()?.home !== home) return null

    /** When the shared reading was read, the reading with whether reading it threw and how long it took, and this window's most recent read. */
    const readAt = new Date()
    const { value: { saved, threw }, durationMs } = await timeRead(async () => (shared ? shared.read(home).then(value => ({ saved: value, threw: false }), () => ({ saved: null, threw: true })) : { saved: null, threw: false }))
    const local = poller.latest()

    if (shared) sharedTracker.record('sharedStatus', readAt, { reason: threw ? 'unexpected' : shared.reason(home), hasReading: Boolean(saved), durationMs })

    /** The current account, and when the last sign-in change was noticed. */
    const signIn = await account.identity(home)

    if (getTarget()?.home !== home) return null

    return mergeLiveStatus(forSignIn(local, signIn), forSignIn(saved ?? null, signIn))
  }

  /**
   * Fetch while focused if neither this window nor another has a recent reading, unless the app
   * server's reads wait after failures.
   * @returns {Promise<void>} Resolves after any needed read.
   */
  async function readIfOld() {
    /** The current Codex home and its latest status. */
    const home = getTarget()?.home
    const status = home ? await latest(home) : null

    if (home && isFocused() && (!status || Date.now() - status.readAt.getTime() > focusReadAgeMs)) await poller.read({ isAutomatic: true })
  }

  /**
   * Read the status for using a reset: again while the app server leaves out the reset details,
   * showing progress, and logging a failure.
   * @param {import('../providers/codex/live.js').LiveTarget} target - Where the requests go.
   * @returns {Promise<import('../providers/codex/live.js').LiveStatus | null>} The status, or null when a read fails.
   */
  function readForReset(target) {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Reading Codex usage resets…' },
      async () => {
        /** The latest status. */
        let latest = null

        for (let attempt = 0; attempt < detailReadAttempts; attempt += 1) {
          /** The current account before the read, and when the read began, by the wall clock and on the read clock. */
          const before = await target.identify()
          const startedAt = new Date()
          const startedAtMs = readClock()

          try {
            latest = await readLiveStatus(target.request, startedAt, target.readAccess)
          } catch (error) {
            poller.fail(error, startedAt, readClock() - startedAtMs, target.home)
            return null
          }

          // The reset goes by this read's own account check; only what shows goes by the tracker's.
          await poller.receive(latest, target, before, readClock() - startedAtMs)

          if (!latest.resets || latest.resets.availableCount === 0 || latest.resets.credits?.length) break
        }

        return latest
      },
    )
  }

  /**
   * Send one request for a reset with its key, and sort what came back.
   * @param {import('../providers/codex/live.js').LiveTarget} target - Where the request goes.
   * @param {import('../providers/codex/remembered-reset.js').RememberedReset} reset - The reset and its key.
   * @param {string} title - The progress notice's title.
   * @returns {Promise<SendResult>} What came back.
   */
  async function send(target, reset, title) {
    try {
      /** The answer's outcome, or null when the schema doesn't name it. */
      const outcome = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title },
        () => consumeReset(target.request, reset.creditId, reset.idempotencyKey),
      )

      log.info(`Codex usage reset: ${outcome ?? 'an outcome Statumo can’t read'}`)

      return outcome ? { kind: 'outcome', outcome } : { kind: 'unknown', reason: 'invalidResponse', isAnswer: true }
    } catch (error) {
      /** Why the request failed, and whether it surely reached nobody. */
      const reason = error instanceof AppServerError ? error.reason : 'unexpected'
      const isNotSent = error instanceof AppServerError && (error.delivery === 'notSent' || (error.delivery === 'refused' && error.code === invalidRequestCode))

      log.warn(`Codex usage reset failed with ${reason}${isNotSent ? ' before it reached OpenAI' : ''}.`)
      log.debug?.(`Codex usage reset: ${error instanceof Error ? error.message : String(error)}`)

      return isNotSent ? { kind: 'notSent', reason } : { kind: 'unknown', reason, isAnswer: false }
    }
  }

  /**
   * Save a request's time in the remembered reset before it's sent. A rewrite that fails still lets
   * the request go, since the same key keeps a resend safe.
   * @param {string} filePath - The remembered reset's file.
   * @param {import('../providers/codex/remembered-reset.js').RememberedReset} reset - The reset.
   * @param {'resend' | 'check'} kind - What the request is.
   * @returns {Promise<import('../providers/codex/remembered-reset.js').RememberedReset>} The reset with the request added.
   */
  async function addRequest(filePath, reset, kind) {
    /** The reset with the request added. */
    const next = { ...reset, requests: [...reset.requests, { sentAt: now(), window: windowId, kind }] }

    await rewriteRememberedReset(filePath, next).catch(error => {
      log.warn('Couldn\'t save the time of a Codex usage reset request.')
      log.debug?.(`Couldn't save the time of a Codex usage reset request: ${error instanceof Error ? error.message : String(error)}`)
    })

    return next
  }

  /**
   * Forget a reset whose outcome is known, and say when its file can't be deleted.
   * @param {string} filePath - The remembered reset's file.
   * @param {string} idempotencyKey - The reset's key.
   * @returns {Promise<void>} Resolves once it's forgotten or the failure is shown.
   */
  async function forget(filePath, idempotencyKey) {
    try {
      await forgetRememberedReset(filePath, idempotencyKey)
    } catch (error) {
      log.warn('Couldn\'t forget a Codex usage reset.')
      log.debug?.(`Couldn't forget a Codex usage reset: ${error instanceof Error ? error.message : String(error)}`)
      void vscode.window.showWarningMessage(resetMessages.cantWrite)
    }
  }

  /**
   * Report an outcome that settles a reset, and forget it.
   * @param {string} filePath - The remembered reset's file.
   * @param {import('../providers/codex/remembered-reset.js').RememberedReset} reset - The reset.
   * @param {import('../providers/codex/live.js').ResetOutcome} outcome - The outcome.
   * @param {boolean} isFirst - Whether it answers the attempt's first request, which alone proves a reset unused.
   * @returns {Promise<void>} Resolves once it's reported and forgotten.
   */
  async function settle(filePath, reset, outcome, isFirst) {
    if (outcome === 'reset') void vscode.window.showInformationMessage(resetMessages.reset)
    else if (outcome === 'alreadyRedeemed') void vscode.window.showInformationMessage(resetMessages.alreadyRedeemed)
    else if (isFirst) void vscode.window.showWarningMessage(resetMessages[outcome])
    else void vscode.window.showWarningMessage(resetMessages.mayHaveBeenUsed)

    await forget(filePath, reset.idempotencyKey)
  }

  /**
   * Use a reset the fresh read listed: remember it with a new key, send it, and send it again once
   * with the same key when the outcome is unknown.
   * @param {import('../providers/codex/live.js').LiveTarget} target - Where the requests go.
   * @param {string} filePath - The remembered reset's file.
   * @param {import('../providers/codex/live.js').LiveStatus} status - The fresh read.
   * @returns {Promise<boolean>} Whether a request went out.
   */
  async function useNewReset(target, filePath, status) {
    /** The account's resets, and the one that expires soonest. */
    const resets = status.resets
    const credit = resets?.credits?.[0]

    if (!credit) {
      /** Why no reset can be used. */
      const reason = !resets
        ? 'Couldn’t read Codex usage resets. See the Statumo output for details.'
        : resets.availableCount === 0
          ? 'No Codex usage resets are available.'
          : `Codex reports ${resets.availableCount} usage resets, but didn’t send their details, which using one needs. This happens when Codex can’t reach OpenAI in time. Try again in a moment.`

      void vscode.window.showWarningMessage(reason)

      return false
    }

    /** When the reset expires, and how many are left after it. */
    const expires = credit.expiresAt ? ` It expires ${formatReset(credit.expiresAt, new Date(), { timeFormat: readSettings().timeFormat, showYear: true })}.` : ''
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

    if (choice !== confirm) return false

    /** The reset to use, with a new key and the first request's time. */
    let reset = { creditId: credit.id, idempotencyKey: randomUUID(), expiresAt: credit.expiresAt, requests: [{ sentAt: now(), window: windowId, kind: 'first' }] }

    /** Whether the reset was remembered before its first request. */
    let isRemembered

    try {
      isRemembered = await createRememberedReset(filePath, reset)
    } catch (error) {
      log.warn('Couldn\'t save a Codex usage reset before using it.')
      log.debug?.(`Couldn't save a Codex usage reset before using it: ${error instanceof Error ? error.message : String(error)}`)
      void vscode.window.showWarningMessage(resetMessages.cantSave)

      return false
    }

    if (!isRemembered) {
      void vscode.window.showWarningMessage(resetMessages.otherWindow)
      return false
    }

    /** What the first request came back with. */
    const first = await send(target, reset, 'Resetting Codex usage…')

    if (first.kind === 'outcome') {
      await settle(filePath, reset, first.outcome, true)
      return true
    }

    if (first.kind === 'notSent') {
      void vscode.window.showWarningMessage(`${resetMessages.notUsed} ${notSentText(first.reason)}.`)
      await forget(filePath, reset.idempotencyKey)

      return true
    }

    if (first.isAnswer) {
      void vscode.window.showWarningMessage(`${resetMessages.outcomeUnknown} ${failureText(first.reason)}. ${resetMessages.runAgain}`)
      return true
    }

    reset = await addRequest(filePath, reset, 'resend')

    /** What the resend came back with. */
    const second = await send(target, reset, 'Resetting Codex usage…')

    if (second.kind === 'outcome') await settle(filePath, reset, second.outcome, false)
    else void vscode.window.showWarningMessage(`${resetMessages.outcomeUnknown} ${failureText(second.reason)}. ${resetMessages.runAgain}`)

    return true
  }

  /**
   * Offer to forget a remembered reset's file that can't be read, which otherwise blocks the command.
   * @param {string} filePath - The file.
   * @param {string | null} text - What it held when it was read.
   * @returns {Promise<void>} Resolves once the choice is made and carried out.
   */
  async function offerToForgetDamaged(filePath, text) {
    /** The button that forgets it. */
    const forgetLabel = 'Forget Reset'

    /** The choice made. */
    const choice = await vscode.window.showWarningMessage(
      'An earlier Codex usage reset may have been used.',
      {
        modal: true,
        detail: 'Statumo saved a reset in the Codex home folder before using it, but can’t read what it saved, so it can’t tell whether that reset went through. It won’t use another reset until you forget this one. Forgetting it doesn’t give the reset back if it was used.',
      },
      forgetLabel,
    )

    if (choice !== forgetLabel) return

    try {
      if (!await forgetDamagedReset(filePath, text)) void vscode.window.showWarningMessage(resetMessages.changed)
    } catch (error) {
      log.warn('Couldn\'t forget a Codex usage reset.')
      log.debug?.(`Couldn't forget a Codex usage reset: ${error instanceof Error ? error.message : String(error)}`)
      void vscode.window.showWarningMessage(resetMessages.cantWrite)
    }
  }

  /**
   * Check a remembered reset whose outcome is unknown: report it when the fresh read lists it as used
   * or in progress, or else offer to send it again with its key.
   * @param {import('../providers/codex/live.js').LiveTarget} target - Where the requests go.
   * @param {string} filePath - The remembered reset's file.
   * @param {import('../providers/codex/remembered-reset.js').RememberedReset} remembered - The reset.
   * @param {import('../providers/codex/live.js').LiveStatus} status - The fresh read.
   * @returns {Promise<boolean>} Whether a request went out.
   */
  async function checkRemembered(target, filePath, remembered, status) {
    /** The current time, and the last request sent for the reset. */
    const time = now()
    const last = remembered.requests.at(-1)

    /** How long ago the last request went out, which a time ahead of the clock makes negative. */
    const sinceLast = last ? time.getTime() - last.sentAt.getTime() : Infinity

    if (last && last.window !== windowId && sinceLast >= 0 && sinceLast < otherWindowMs) {
      void vscode.window.showWarningMessage(resetMessages.otherWindow)
      return false
    }

    /** What the fresh read says of the reset. */
    const listed = status.creditStatuses?.get(remembered.creditId)

    if (listed === 'redeemed') {
      void vscode.window.showInformationMessage(resetMessages.redeemed)
      await forget(filePath, remembered.idempotencyKey)

      return false
    }

    if (listed === 'redeeming') {
      void vscode.window.showInformationMessage(resetMessages.redeeming)
      return false
    }

    /** Whether the reset has expired, is still offered, and was checked before with no outcome. */
    const isExpired = Boolean(remembered.expiresAt && remembered.expiresAt.getTime() <= time.getTime())
    const credit = isExpired ? null : status.resets?.credits?.find(candidate => candidate.id === remembered.creditId)
    const wasChecked = remembered.requests.some(request => request.kind === 'check')

    /** The buttons. */
    const checkLabel = 'Check Reset'
    const forgetLabel = 'Forget Reset'

    /** What the dialog says. */
    const detail = [
      credit
        ? `An earlier request to use “${credit.title}” got no clear answer, so Statumo doesn’t know whether it went through. Checking sends the same request again, which can’t use a second reset: if the first went through, nothing more is used, and if it didn’t, this uses it now.`
        : `An earlier request to use a Codex usage reset got no clear answer${isExpired ? ', and that reset has expired since' : ', and Codex no longer lists that reset'}. Checking sends the same request again, which can’t use a second reset, to learn whether it went through.`,
      wasChecked ? 'An earlier check got no clear answer either. If you forget the reset, Statumo stops checking it, though it may have been used.' : '',
    ].filter(Boolean).join(' ')

    /** The choice made. */
    const choice = await vscode.window.showWarningMessage('Check an earlier Codex usage reset?', { modal: true, detail }, checkLabel, ...(wasChecked ? [forgetLabel] : []))

    if (choice === forgetLabel) {
      await forget(filePath, remembered.idempotencyKey)
      void vscode.window.showInformationMessage(resetMessages.forgotten)

      return false
    }

    if (choice !== checkLabel) return false

    /** The reset with this check's time, and what the check came back with. */
    const reset = await addRequest(filePath, remembered, 'check')
    const result = await send(target, reset, 'Checking the earlier Codex usage reset…')

    if (result.kind === 'outcome') await settle(filePath, reset, result.outcome, false)
    else if (isExpired && result.kind === 'unknown' && !result.isAnswer) {
      void vscode.window.showWarningMessage(resetMessages.expiredMayHaveBeenUsed)
      await forget(filePath, reset.idempotencyKey)
    } else void vscode.window.showWarningMessage(`${resetMessages.stillUnknown} ${failureText(result.reason)}. ${resetMessages.runAgain}`)

    return true
  }

  /**
   * Use a Codex usage reset after a fresh read: check one remembered from an attempt whose outcome
   * is unknown first, and otherwise offer the one that expires soonest. Every request for one
   * attempt carries the same key, kept in the Codex home before the first goes out, so a retry from
   * any window can't use a second reset.
   * @returns {Promise<void>} Resolves once the reset is used, declined, or fails.
   */
  async function runReset() {
    /** Where the reset's requests go, so the status read and the reset used belong to one account. */
    const target = getTarget()

    if (!target) {
      void vscode.window.showInformationMessage(readSettings().tools.codex.enabled ? resetMessages.appServerOff : 'Turn on the Codex item to use a Codex usage reset.')
      return
    }

    /**
     * The status read now, again while the app server leaves out the reset details, or null when a read fails.
     * Only this read's details are used, never ones kept from an earlier read.
     */
    const status = await readForReset(target)

    if (!status) {
      void vscode.window.showWarningMessage('Couldn’t read Codex usage resets. See the Statumo output for details.')
      return
    }

    /** The account the reset belongs to, from the sign-in file and the fresh read. */
    const signIn = await account.read(target.home)
    const resolved = resolveResetAccount(signIn, account.reason(), status.accountId)

    if ('problem' in resolved) {
      void vscode.window.showWarningMessage(resetMessages[resolved.problem])
      return
    }

    /** The account's remembered reset file, and what it holds. */
    const filePath = rememberedResetPath(target.home, resolved.fingerprint)
    const remembered = await readRememberedReset(filePath)

    if (remembered.state === 'newer') {
      void vscode.window.showWarningMessage(resetMessages.newer)
      return
    }

    if (remembered.state === 'damaged') {
      await offerToForgetDamaged(filePath, remembered.text)
      return
    }

    /** Whether a request went out. */
    const isSent = remembered.state === 'remembered' ? await checkRemembered(target, filePath, remembered.reset, status) : await useNewReset(target, filePath, status)

    if (!isSent) return

    await poller.read()
    await lastWrite
  }

  /**
   * Use a Codex usage reset, one at a time in this window.
   * @returns {Promise<void>} Resolves once the reset is used, declined, or fails, or at once while another runs.
   */
  async function useReset() {
    if (isResetting) {
      void vscode.window.showInformationMessage(resetMessages.running)
      return
    }

    isResetting = true

    try {
      await runReset()
    } finally {
      isResetting = false
    }
  }

  /**
   * Read the live status now, showing progress in the status bar and a warning when it fails. While
   * `statumo.codex.fetchLimitsFromAppServer` is off, redraw the items from the logs instead and say so.
   * @returns {Promise<void>} Resolves once the read finishes or fails.
   */
  async function fetchNow() {
    /** The current settings. */
    const settings = readSettings()

    if (settings.tools.codex.enabled && !settings.codexReadAppServer) {
      onChange()
      void vscode.window.showInformationMessage(fetchOffMessage)

      return
    }

    /** The status read, or null when it couldn't be read. */
    const status = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Reading Codex usage' }, () => poller.read())

    await lastWrite

    if (!status) void vscode.window.showWarningMessage('Couldn’t read Codex usage. See the Statumo output for details.')
  }

  /**
   * List what the live reads last tried: the app server's limits and resets, switched off while
   * `statumo.codex.fetchLimitsFromAppServer` is, and the status other windows share, which a newer Statumo can
   * write in a format this build can't read.
   * @param {import('../settings.js').Settings} settings - The current settings.
   * @returns {import('../usage/sources.js').SourceState[]} Each input's state.
   */
  function sources(settings) {
    return [...poller.sources().map(state => ({ ...state, isOff: !settings.codexReadAppServer })), ...(shared ? sharedTracker.list() : [])]
  }

  return { latest, readIfOld, fetchNow, useReset, sources, dispose: poller.dispose }
}

export { createCodexResets }
