/**
 * Usage mod check and installer.
 * @file Keep the Usage mod that ships with Statumo running: point Claude Code's `statumo` marketplace at this Statumo's copy and update the installed mod without asking, offer to install the mod when it's missing, install or update it on request, and remove it and its marketplace on request, through Claude Code's command line.
 */

import { access, lstat, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import * as vscode from 'vscode'
import { locateClaudeCli } from '../host/claude-cli.js'
import { createClaudeVersionStore } from '../host/claude-version.js'
import { machineKey } from '../host/machine.js'
import { readClaudeVersion, runClaudeJson } from '../providers/claude/cli.js'
import { readSettings } from '../settings.js'
import { programReason } from '../usage/reasons.js'
import { isCheckDue, isClaudeTooOld, isModCurrent, isRunningNewer, isSameFolder, isWindowBehind, marketplaceName, minimumClaudeVersion, modFolderName, modId, planRepair, readMarketplaceAdded, readMarketplaceList, readPluginList } from './plan.js'

/**
 * How long one check may run, in milliseconds. It runs up to six `claude` commands.
 * @type {number}
 */
const checkDeadlineMs = 300_000

/**
 * How often a window that gains focus checks whether the marketplace's folder is gone, in milliseconds.
 * @type {number}
 */
const focusIntervalMs = 600_000

/**
 * The global state keys of what the check keeps, each followed by a dot and the machine key for this
 * machine and Claude config folder.
 * @type {Readonly<{ finished: string, attempt: string, startedAt: string, removed: string, dontAsk: string }>}
 */
const modStateKeys = Object.freeze({
  finished: 'statumo.claudeMod.finished',
  attempt: 'statumo.claudeMod.attempt',
  startedAt: 'statumo.claudeMod.startedAt',
  removed: 'statumo.claudeMod.removed',
  dontAsk: 'statumo.claudeMod.dontAsk',
})

/**
 * What Statumo found out about the Usage mod.
 * @typedef {object} Inspection
 * @property {string} cli - The Claude Code command line to run.
 * @property {NodeJS.ProcessEnv} env - The environment to run it in.
 * @property {string} bundledVersion - The version of this Statumo's copy of the mod.
 * @property {string | null} claudeVersion - The Claude Code command line's version, or null when it couldn't be read.
 * @property {import('./plan.js').InstalledMod | null} installed - The installed mod, or null.
 * @property {string | null} marketplaceFolder - The folder the `statumo` marketplace names, or null when it isn't added.
 * @property {boolean} folderExists - Whether that folder exists.
 */

/**
 * What a repair left behind.
 * @typedef {object} RepairResult
 * @property {string | null} marketplaceFolder - The folder the marketplace names afterward.
 * @property {import('./plan.js').InstalledMod | null} installed - The installed mod afterward.
 * @property {boolean} changed - Whether the marketplace now points at this Statumo's copy, or `claude plugin update` ran and the installed version now matches.
 * @property {string | null} failure - What went wrong, or null.
 */

/**
 * The state the check keeps for one machine and Claude config folder.
 * @typedef {object} ModState
 * @property {() => import('./plan.js').FinishedCheck | null} finished - Reads the last check that finished.
 * @property {() => import('./plan.js').CheckAttempt | null} attempt - Reads the last check that didn't finish.
 * @property {() => number | null} startedAt - Reads when a check last started without ending.
 * @property {() => boolean} removed - Reads whether the mod was removed, so the check makes no repair.
 * @property {() => boolean} dontAsk - Reads whether the user chose **Don't Ask Again**.
 * @property {(name: keyof typeof modStateKeys, value: unknown) => Thenable<void>} set - Saves one value, or clears it with undefined.
 */

/**
 * Open the state the check keeps for one machine and Claude config folder. A saved value in a shape
 * this build doesn't know, as from another version of Statumo, reads as nothing.
 * @param {vscode.Memento} globalState - Statumo's global state.
 * @param {string} key - The machine key for this machine and Claude config folder.
 * @returns {ModState} The state.
 */
function openModState(globalState, key) {
  /**
   * Read one saved value.
   * @param {keyof typeof modStateKeys} name - The value's name.
   * @returns {unknown} The value, or undefined.
   */
  const read = name => globalState.get(`${modStateKeys[name]}.${key}`)

  /**
   * Read a saved record that names Statumo's folder and a time, or null.
   * @param {'finished' | 'attempt'} name - The record's name.
   * @returns {any} The record, or null.
   */
  const readRecord = name => {
    /** The saved record. */
    const value = read(name)

    return value && typeof value === 'object' && typeof value.statumoFolder === 'string' && Number.isFinite(value.at) ? value : null
  }

  return {
    /**
     * Read the last check that finished.
     * @returns {import('./plan.js').FinishedCheck | null} The check, or null.
     */
    finished: () => readRecord('finished'),

    /**
     * Read the last check that didn't finish.
     * @returns {import('./plan.js').CheckAttempt | null} The check, or null.
     */
    attempt: () => readRecord('attempt'),

    /**
     * Read when a check last started without ending.
     * @returns {number | null} The time, or null.
     */
    startedAt: () => (Number.isFinite(read('startedAt')) ? Number(read('startedAt')) : null),

    /**
     * Read whether the mod was removed.
     * @returns {boolean} True after Remove, until the mod is installed again.
     */
    removed: () => read('removed') === true,

    /**
     * Read whether the user chose **Don't Ask Again**.
     * @returns {boolean} True when the install offer is off.
     */
    dontAsk: () => read('dontAsk') === true,

    /**
     * Save one value, or clear it.
     * @param {keyof typeof modStateKeys} name - The value's name.
     * @param {unknown} value - The value, or undefined to clear it.
     * @returns {Thenable<void>} Resolves once saved.
     */
    set: (name, value) => globalState.update(`${modStateKeys[name]}.${key}`, value),
  }
}

/**
 * Check whether a file or folder exists.
 * @param {string} filePath - Its path.
 * @returns {Promise<boolean>} True when it exists.
 */
async function exists(filePath) {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Describe an error for the log.
 * @param {unknown} error - The error.
 * @returns {string} Its message.
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read the version of the Usage mod in a folder.
 * @param {string} folder - The mod's folder.
 * @returns {Promise<string>} The version.
 */
async function readBundledVersion(folder) {
  /** The mod's manifest. */
  const manifest = JSON.parse(await readFile(path.join(folder, '.claude-plugin', 'plugin.json'), 'utf8'))
  return String(manifest.version)
}

/**
 * Run a Claude Code command that prints JSON, reading output that isn't JSON as nothing, so the list
 * readers count it as `invalidResponse`. A command that fails or is stopped still throws.
 * @param {Inspection | { cli: string, env: NodeJS.ProcessEnv }} target - The command line and environment.
 * @param {string[]} args - The command's arguments.
 * @param {AbortSignal} signal - Stops it at the check's deadline.
 * @returns {Promise<unknown>} The parsed output, or undefined when it isn't JSON.
 * @throws {Error} When the command fails or is stopped.
 */
async function readJson({ cli, env }, args, signal) {
  try {
    return await runClaudeJson(cli, args, env, { signal })
  } catch (error) {
    if (error instanceof Error && 'kind' in error) throw error
    return undefined
  }
}

/**
 * Run one Claude Code plugin command, failing when its result isn't `ok`, since some fail with exit code 0.
 * @param {Inspection} inspection - The command line and environment.
 * @param {string[]} args - The command's arguments.
 * @param {AbortSignal} signal - Stops it at the check's deadline.
 * @returns {Promise<void>} Resolves once the command succeeds.
 * @throws {Error} When the command fails, with the `kind` of a program that exited with an error when it answers with a failure.
 */
async function runPluginCommand(inspection, args, signal) {
  /** The command's result. */
  const result = await runClaudeJson(inspection.cli, args, inspection.env, { signal })
  // A command that answers with a failure counts as one that exited with an error, so its reason code is `refused`.
  if (result?.outcome && result.outcome !== 'ok') throw Object.assign(new Error(String(result.message ?? `\`claude ${args.join(' ')}\` didn't finish.`)), { kind: 'exited' })
}

/**
 * Find Claude Code's command line and ask it about the Usage mod and its marketplace.
 * @param {string} statumoFolder - This Statumo's folder.
 * @param {import('../settings.js').Settings} settings - The settings whose Claude profile to ask about.
 * @param {AbortSignal} signal - Stops the commands at the check's deadline.
 * @returns {Promise<{ inspection: Inspection } | { reason: 'notFound' | 'invalidResponse' }>} What Statumo found, or why it couldn't.
 * @throws {Error} When a command fails or is stopped.
 */
async function inspectMod(statumoFolder, settings, signal) {
  /** Claude Code's command line and its environment. */
  const located = await locateClaudeCli(settings)

  if (!located) return { reason: 'notFound' }

  signal.throwIfAborted()

  /** The version of this Statumo's copy, Claude Code's version, and the two lists. */
  const bundledVersion = await readBundledVersion(path.join(statumoFolder, modFolderName))
  const claudeVersion = await readClaudeVersion(located.cli, located.env, { signal }).catch(() => null)
  const plugins = readPluginList(await readJson(located, ['plugin', 'list'], signal))
  const marketplaces = readMarketplaceList(await readJson(located, ['plugin', 'marketplace', 'list'], signal))

  if ('reason' in plugins || 'reason' in marketplaces) return { reason: 'invalidResponse' }

  return {
    inspection: {
      ...located,
      bundledVersion,
      claudeVersion,
      installed: plugins.value,
      marketplaceFolder: marketplaces.value,
      folderExists: marketplaces.value !== null && await exists(marketplaces.value),
    },
  }
}

/**
 * What Claude Code lists about the Usage mod and its marketplace, for the remove command.
 * @typedef {object} RemovalReading
 * @property {string} cli - The Claude Code command line to run.
 * @property {NodeJS.ProcessEnv} env - The environment to run it in.
 * @property {import('./plan.js').InstalledMod | null} installed - The installed mod, or null.
 * @property {boolean} marketplaceAdded - Whether the `statumo` marketplace is added, whatever its source.
 */

/**
 * Find Claude Code's command line and list the Usage mod and the `statumo` marketplace, for the
 * remove command, before the removal and again to confirm it.
 * @param {import('../settings.js').Settings} settings - The settings whose Claude profile to ask about.
 * @param {AbortSignal} signal - Stops the commands at the deadline.
 * @returns {Promise<RemovalReading | { reason: 'notFound' | 'invalidResponse' }>} What Claude Code lists, or why Statumo couldn't tell.
 * @throws {Error} When a command fails or is stopped.
 */
async function inspectRemoval(settings, signal) {
  /** Claude Code's command line and its environment. */
  const located = await locateClaudeCli(settings)

  if (!located) return { reason: 'notFound' }

  signal.throwIfAborted()

  /** The two lists. */
  const plugins = readPluginList(await readJson(located, ['plugin', 'list'], signal))
  const marketplaces = readMarketplaceAdded(await readJson(located, ['plugin', 'marketplace', 'list'], signal))

  if ('reason' in plugins || 'reason' in marketplaces) return { reason: 'invalidResponse' }
  return { ...located, installed: plugins.value, marketplaceAdded: marketplaces.value }
}

/**
 * Run a task with a deadline that stops its commands.
 * @template T
 * @param {number} deadlineMs - How long it may run, in milliseconds.
 * @param {(signal: AbortSignal) => Promise<T>} task - The task, which stops its commands when the signal aborts.
 * @returns {Promise<T>} What the task gives.
 * @throws {Error} The task's error, or one that says Claude Code didn't answer in time.
 */
async function withDeadline(deadlineMs, task) {
  /** Stops the task's commands at the deadline. */
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deadlineMs)

  try {
    return await task(controller.signal)
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Claude Code didn\'t answer in time.', { cause: error })
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Whether an installed mod loads from a folder that exists, as after a reinstall by hand.
 * @param {Inspection} inspection - What Statumo found.
 * @returns {boolean} True when it's installed and loading.
 */
function isLoading({ installed, folderExists }) {
  return Boolean(installed) && folderExists && !installed.loadFailed && !installed.otherErrors.length
}

/**
 * Create the Usage mod check for one window: it repairs and updates the installed mod without asking,
 * offers to install a missing one, installs or updates it on request, and removes it on request.
 * @param {object} options - What the check needs.
 * @param {vscode.ExtensionContext} options.context - Statumo's context.
 * @param {vscode.LogOutputChannel} options.log - Statumo's log.
 * @param {string} options.machineId - The machine's ID, which keys what the check keeps.
 * @param {() => number} [options.now] - The clock.
 * @param {number} [options.deadlineMs] - How long one check may run.
 * @returns {{ check: (trigger: 'start' | 'focus') => Promise<void>, install: () => Promise<void>, remove: () => Promise<void> }} The check.
 */
function createModCheck({ context, log, machineId, now = Date.now, deadlineMs = checkDeadlineMs }) {
  /** Statumo's folder, and its copy of the mod. */
  const statumoFolder = context.extensionPath
  const bundledFolder = path.join(statumoFolder, modFolderName)

  /**
   * The messages this window has logged once.
   * @type {Set<string>}
   */
  const logged = new Set()

  /**
   * The check running in this window, which resolves to whether to offer the install.
   * @type {Promise<ModState | null> | null}
   */
  let running = null

  /** When this window last looked at the marketplace's folder. */
  let lookedAt = -Infinity

  /**
   * Log a message the first time this window sees it.
   * @param {'debug' | 'info' | 'warn' | 'error'} level - The level.
   * @param {string} message - The message.
   * @returns {boolean} True when it was logged now.
   */
  const logOnce = (level, message) => {
    if (logged.has(message)) return false

    logged.add(message)
    log[level]?.(message)

    return true
  }

  /**
   * Open the state for the current machine and Claude config folder.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @returns {ModState} The state.
   */
  const openState = settings => openModState(context.globalState, machineKey(machineId, settings.claudeProfile.configDirectory))

  /** The Claude Code version last found for each config folder, kept for this machine. */
  const versions = createClaudeVersionStore({ globalState: context.globalState, machineId })

  /**
   * Find Claude Code's command line and ask it about the Usage mod, saving the Claude Code version it
   * read, so the hover and the diagnostics can tell a Claude Code too old for the mod.
   * @param {import('../settings.js').Settings} settings - The settings whose Claude profile to ask about.
   * @param {AbortSignal} signal - Stops the commands at the deadline.
   * @returns {ReturnType<typeof inspectMod>} What Statumo found, or why it couldn't.
   * @throws {Error} When a command fails or is stopped.
   */
  const inspect = async (settings, signal) => {
    /** What Statumo found. */
    const inspected = await inspectMod(statumoFolder, settings, signal)

    if ('inspection' in inspected && inspected.inspection.claudeVersion) await versions.save(settings.claudeProfile.configDirectory, inspected.inspection.claudeVersion, new Date(now()))

    return inspected
  }

  /**
   * Log the errors Claude Code reports for the mod, once each, without keeping their text, which goes
   * only to the debug level, since it can hold paths.
   * @param {import('./plan.js').InstalledMod | null} installed - The installed mod.
   * @returns {void}
   */
  const logModErrors = installed => {
    if (installed?.errors.length) {
      logOnce('warn', installed.loadFailed ? 'Claude Code reports that the Usage mod’s marketplace failed to load.' : 'Claude Code reports a problem with the Usage mod.')
      logOnce('debug', `Claude Code reports a problem with the Usage mod: ${installed.errors.join('; ')}`)
    }

    if (installed?.otherErrors.length) logOnce('warn', `Claude Code reports errors of type ${installed.otherErrors.join(', ')} for the Usage mod, so Statumo leaves it as it is.`)
  }

  /**
   * Tell the person that Claude Code is too old for the Usage mod, naming the version it needs.
   * @param {Inspection} inspection - What Statumo found.
   * @param {boolean} always - Whether to tell even when this window already did.
   * @returns {void}
   */
  const warnClaudeTooOld = (inspection, always) => {
    /** The note for the log. */
    const message = `Claude Code ${inspection.claudeVersion} is older than ${minimumClaudeVersion}, so Statumo didn't change the Usage mod.`

    /** Whether this window hasn't told it before. */
    const isFirst = logOnce('warn', message)

    if (!isFirst && always) log.warn(message)
    if (!isFirst && !always) return

    void vscode.window.showWarningMessage(`The Usage mod for Claude Code needs Claude Code ${minimumClaudeVersion} or later, and Statumo found ${inspection.claudeVersion}. Update Claude Code, then run Statumo: Install or Update the Usage Mod for Claude Code.`)
  }

  /**
   * Point the marketplace at this Statumo's copy of the mod and update the installed mod, as the plan
   * says, then list the plugins again to confirm. Claude Code runs the mod from the marketplace's
   * folder, so pointing it there is what updates the mod; the update brings the installed version
   * number in line.
   * @param {Inspection} inspection - What Statumo found, with the mod installed.
   * @param {import('./plan.js').Repair} plan - What to do.
   * @param {AbortSignal} signal - Stops the commands at the check's deadline.
   * @param {(message: string) => void} [report] - Shows each step's progress.
   * @returns {Promise<RepairResult>} What the repair left behind.
   */
  const applyRepair = async (inspection, plan, signal, report = () => {}) => {
    /** The folder the marketplace names, what went wrong, and why the update failed. */
    let marketplaceFolder = inspection.marketplaceFolder
    let failure = null
    let updateError = null

    if (plan.repoint) {
      report('Pointing the Statumo marketplace at this version\'s copy…')

      try {
        await runPluginCommand(inspection, ['plugin', 'marketplace', 'add', bundledFolder], signal)
        marketplaceFolder = bundledFolder
        log.info(`Pointed the Statumo marketplace at this Statumo’s copy of the Usage mod (${plan.repoint}).`)
        log.debug?.(`Pointed the Statumo marketplace at ${bundledFolder}.`)
      } catch (error) {
        signal.throwIfAborted()
        failure = `Couldn't point the Statumo marketplace at this Statumo’s copy of the Usage mod: ${programReason(error)}.`
        log.debug?.(`Couldn't point the Statumo marketplace at ${bundledFolder}: ${describeError(error)}`)
      }
    }

    /** Whether the marketplace now names this Statumo's copy, and whether to update. */
    const repointed = Boolean(plan.repoint) && failure === null
    const update = plan.update && (!plan.repoint || repointed)

    if (update) {
      report('Updating the mod…')

      try {
        await runPluginCommand(inspection, ['plugin', 'update', modId, '--scope', inspection.installed.scope], signal)
      } catch (error) {
        signal.throwIfAborted()
        updateError = `\`claude plugin update\` failed with ${programReason(error)}.`
        log.debug?.(`\`claude plugin update\` failed: ${describeError(error)}`)
      }
    }

    if (!repointed && !update) return { marketplaceFolder, installed: inspection.installed, changed: false, failure }

    /** The mod as Claude Code lists it after the repair. */
    const after = readPluginList(await readJson(inspection, ['plugin', 'list'], signal))

    /** The installed mod afterward. */
    const installed = 'reason' in after ? inspection.installed : after.value

    if (update && ('reason' in after || !installed || !isModCurrent(installed, inspection.bundledVersion))) {
      /** Why the update didn't take. */
      const why = updateError ?? ('reason' in after ? 'Claude Code\'s plugin list couldn\'t be read afterward.' : `Claude Code still lists ${installed?.version ?? 'no version'} where the folder holds ${installed?.folderVersion ?? inspection.bundledVersion}.`)

      failure = `Couldn't update the Usage mod: ${why}`
    }

    if (update && failure === null && installed.version !== inspection.installed.version) log.info(`Updated the Usage mod to ${installed.version}.`)

    return { marketplaceFolder, installed, changed: failure === null, failure }
  }

  /**
   * Save a check that finished.
   * @param {ModState} state - The state.
   * @param {Inspection} inspection - What Statumo found.
   * @param {RepairResult} result - What the repair left behind.
   * @returns {Promise<void>} Resolves once saved.
   */
  const saveFinished = async (state, inspection, result) => {
    /** The folder the marketplace names afterward. */
    const { marketplaceFolder } = result

    await state.set('finished', {
      statumoFolder,
      marketplaceFolder,
      marketplaceFolderExisted: marketplaceFolder !== null && await exists(marketplaceFolder),
      installed: Boolean(result.installed),
      loadError: Boolean(result.installed?.loadFailed),
      at: now(),
    })
  }

  /**
   * Run the check once it's due: find Claude Code, repair and update an installed mod, and save what
   * it found. A check that can't finish saves its attempt instead, so the next waits a day.
   * @param {'start' | 'focus'} trigger - What asks for the check.
   * @returns {Promise<ModState | null>} The state to offer the install with, or null for no offer.
   */
  const runCheck = async trigger => {
    /** The settings. */
    const settings = readSettings()

    if (!settings.tools.claude.enabled) return null

    /** The state for this machine and Claude config folder, and the last check that finished. */
    const state = openState(settings)
    const finished = state.finished()

    if (finished && isWindowBehind(statumoFolder, finished.statumoFolder, await exists(finished.statumoFolder))) return null

    /** Whether the marketplace's folder existed at the last finished check and is gone now. */
    const folderGone = Boolean(finished?.marketplaceFolder && finished.marketplaceFolderExisted) && !await exists(finished.marketplaceFolder)

    if (!isCheckDue({ trigger, finished, attempt: state.attempt(), startedAt: state.startedAt(), dontAsk: state.dontAsk(), statumoFolder, folderGone, now: now() })) return null

    await state.set('startedAt', now())

    /** Stops the check's commands at its deadline. */
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), deadlineMs)

    /**
     * Save a check that didn't finish, and log why once.
     * @param {import('../usage/reasons.js').ReasonCode} reason - Why.
     * @param {string} message - What to log.
     * @returns {Promise<null>} No offer.
     */
    const saveAttempt = async (reason, message) => {
      logOnce('warn', message)
      await state.set('attempt', { statumoFolder, reason, at: now() })

      return null
    }

    try {
      /** What Statumo found. */
      const inspected = await inspect(settings, controller.signal)

      if ('reason' in inspected) {
        return saveAttempt(inspected.reason, inspected.reason === 'notFound'
          ? 'Claude Code\'s command line wasn\'t found, so Statumo can\'t check the Usage mod.'
          : 'Statumo couldn\'t read Claude Code\'s plugin list, so it leaves the Usage mod as it is and offers nothing.')
      }

      /** What Statumo found, and the installed mod. */
      const { inspection } = inspected
      const { installed } = inspection

      logModErrors(installed)

      /** Whether the mod was removed and hasn't been installed again since. */
      const isRemoved = state.removed() && !isLoading(inspection)

      if (state.removed() && !isRemoved) await state.set('removed', undefined)

      /** What to do to the installed mod. */
      const plan = installed && !isRemoved
        ? planRepair({ installed, marketplaceFolder: inspection.marketplaceFolder, folderExists: inspection.folderExists, statumoFolder, bundledVersion: inspection.bundledVersion, folderChanged: !finished || !isSameFolder(finished.statumoFolder, statumoFolder) })
        : { repoint: null, update: false }

      /** Whether to offer the install. */
      const offer = !installed && !state.dontAsk()

      if (isClaudeTooOld(inspection.claudeVersion)) {
        if (offer || plan.repoint || plan.update) warnClaudeTooOld(inspection, false)

        return saveAttempt('unsupportedVersion', `Claude Code ${inspection.claudeVersion} is older than ${minimumClaudeVersion}, so Statumo didn't change the Usage mod.`)
      }

      /** What the repair left behind. */
      const result = await applyRepair(inspection, plan, controller.signal)

      if (result.failure) logOnce('warn', result.failure)

      await saveFinished(state, inspection, result)

      return offer ? state : null
    } catch (error) {
      /** Why the check stopped. */
      const reason = controller.signal.aborted ? 'timeout' : programReason(error)

      if (reason !== 'timeout') logOnce('debug', `Couldn't check the Usage mod: ${describeError(error)}`)

      return saveAttempt(reason, reason === 'timeout' ? `The Usage mod check didn't finish in ${Math.round(deadlineMs / 60_000)} minutes, so Statumo tries again later.` : `Couldn't check the Usage mod: ${reason}.`)
    } finally {
      clearTimeout(timer)
      await state.set('startedAt', undefined)
    }
  }

  /**
   * Offer to install the missing mod, remembering **Don't Ask Again** for this machine and Claude config folder.
   * @param {ModState} state - The state to remember the answer in.
   * @returns {Promise<void>} Resolves once the offer is answered.
   */
  const offerInstall = async state => {
    /** The button the user chose. */
    const choice = await vscode.window.showInformationMessage('Statumo needs the Usage mod for Claude Code to show Claude\'s context and rate limits. Install it?', 'Install', 'Not Now', 'Don\'t Ask Again')

    if (choice === 'Install') await install()
    else if (choice === 'Don\'t Ask Again') await state.set('dontAsk', true)
  }

  /**
   * Check the mod when it's due: at a start, which includes turning the Claude item on, and when the
   * window gains focus, at most every 10 minutes, for a marketplace folder that's gone. It does nothing
   * when Statumo runs from a development folder.
   * @param {'start' | 'focus'} trigger - What asks for the check.
   * @returns {Promise<void>} Resolves once the check, and any install offer, is done.
   */
  const check = async trigger => {
    if (context.extensionMode === vscode.ExtensionMode.Development) return

    if (trigger === 'focus' && now() - lookedAt < focusIntervalMs) return

    lookedAt = now()

    if (running) {
      await running
      return
    }

    running = runCheck(trigger).finally(() => {
      running = null
    })

    /** The state to offer the install with, or null. */
    const offerState = await running
    if (offerState) await offerInstall(offerState)
  }

  /**
   * Install the mod, or repair and update it, on request, and say how it went. It always checks, also
   * from a development folder, and judges the mod up to date by the version Claude Code runs. When
   * Claude Code runs a newer mod, it asks before putting this Statumo's mod in its place.
   * @returns {Promise<void>} Resolves once the outcome is shown.
   */
  const install = async () => {
    /** The settings, the state for this machine and Claude config folder, and the deadline. */
    const settings = readSettings()
    const state = openState(settings)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), deadlineMs)

    try {
      await installNow(settings, state, controller.signal)
    } catch (error) {
      log.error(error?.isOwnMessage ? describeError(error) : `Couldn't install or update the Usage mod: ${controller.signal.aborted ? 'timeout' : programReason(error)}.`)
      log.debug?.(`Couldn't install or update the Usage mod: ${describeError(error)}`)

      /** The button the user chose. */
      const choice = await vscode.window.showErrorMessage(`Statumo couldn't install or update the Usage mod for Claude Code: ${controller.signal.aborted ? 'Claude Code didn\'t answer in time.' : describeError(error)}`, 'Show Log')
      if (choice === 'Show Log') log.show()
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Install, repair or update the mod for the install command.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @param {ModState} state - The state for this machine and Claude config folder.
   * @param {AbortSignal} signal - Stops the commands at the deadline.
   * @returns {Promise<void>} Resolves once the outcome is shown.
   * @throws {Error} When a step fails.
   */
  const installNow = async (settings, state, signal) => {
    /** What Statumo found. */
    const inspected = await inspect(settings, signal)

    if ('reason' in inspected) {
      void vscode.window.showErrorMessage(inspected.reason === 'notFound'
        ? 'Statumo couldn\'t find Claude Code\'s command line. Install Claude Code, then try again.'
        : 'Statumo couldn\'t read Claude Code\'s plugin list, so it can\'t tell whether the Usage mod is installed.')

      return
    }

    /** What Statumo found, and the installed mod. */
    const { inspection } = inspected
    const { installed } = inspection

    logModErrors(installed)

    if (isClaudeTooOld(inspection.claudeVersion)) {
      warnClaudeTooOld(inspection, true)
      return
    }

    await state.set('removed', undefined)

    if (!installed) {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing the Usage mod for Claude Code' }, async progress => {
        progress.report({ message: 'Adding the Statumo marketplace…' })
        await runPluginCommand(inspection, ['plugin', 'marketplace', 'add', bundledFolder], signal)
        progress.report({ message: 'Installing the mod…' })
        await runPluginCommand(inspection, ['plugin', 'install', modId, '--scope', 'user'], signal)
      })

      await saveFinished(state, inspection, { marketplaceFolder: bundledFolder, installed: modWithVersion(inspection.bundledVersion), changed: true, failure: null })
      log.info(`Installed the Usage mod ${inspection.bundledVersion}.`)
      void vscode.window.showInformationMessage('Installed the Usage mod for Claude Code. New Claude Code sessions will report usage to Statumo; restart any that are running.')

      return
    }

    /** The last check that finished, and what the repair would do by itself. */
    const finished = state.finished()
    const found = { installed, marketplaceFolder: inspection.marketplaceFolder, folderExists: inspection.folderExists, statumoFolder, bundledVersion: inspection.bundledVersion, folderChanged: !finished || !isSameFolder(finished.statumoFolder, statumoFolder) }
    const repair = planRepair(found)

    /** Whether Claude Code runs a newer mod that the repair would keep, or point away from only as this build's other version, so the person decides. */
    const isNewer = isRunningNewer(found) && (!repair.repoint || repair.repoint === 'sibling')

    /** Whether the person chose this Statumo's mod over the newer one. */
    const useBundled = isNewer && await askToUseBundled(installed.folderVersion ?? installed.version, inspection.bundledVersion)

    /** What to do: once declined, keep the newer folder, and only bring the installed version in line with it. */
    const plan = isNewer ? planRepair(useBundled ? { ...found, useBundled } : { ...found, folderChanged: false }) : repair

    /** What the repair left behind. */
    const result = plan.repoint || plan.update
      ? await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Updating the Usage mod for Claude Code' }, progress => applyRepair(inspection, plan, signal, message => progress.report({ message })))
      : { marketplaceFolder: inspection.marketplaceFolder, installed, changed: false, failure: null }

    await saveFinished(state, inspection, result)

    if (result.failure) throw Object.assign(new Error(result.failure), { isOwnMessage: true })

    if (isNewer && !useBundled) return

    /** The version Claude Code runs now. */
    const running = result.installed?.folderVersion ?? result.installed?.version ?? inspection.bundledVersion

    if (useBundled) {
      void vscode.window.showInformationMessage(`Claude Code now runs the Usage mod ${running} that this version of Statumo ships. New Claude Code sessions will use it; restart any that are running.`)
      return
    }

    void vscode.window.showInformationMessage(result.changed
      ? `Updated the Usage mod for Claude Code to ${running}. New Claude Code sessions will use it; restart any that are running.`
      : `The Usage mod for Claude Code is up to date (${running}).`)
  }

  /**
   * Say that Claude Code runs a newer mod than this Statumo ships, and ask whether to use this one.
   * @param {string} running - The version Claude Code runs.
   * @param {string} bundled - The version this Statumo ships.
   * @returns {Promise<boolean>} True when the person chose this Statumo's mod.
   */
  const askToUseBundled = async (running, bundled) => {
    /** The button that uses this Statumo's mod. */
    const useLabel = 'Use This Version'

    /** The button the user chose. */
    const choice = await vscode.window.showWarningMessage(
      `Claude Code runs the Usage mod ${running}, which is newer than the ${bundled} that this version of Statumo ships. Use this version's mod?`,
      {
        modal: true,
        detail: `Statumo points the statumo marketplace at its own copy of the mod and moves the installed mod back to ${bundled}. If another VS Code build runs a newer Statumo, it puts its newer mod back at its next check, unless you go back to this version of Statumo there too.`,
      },
      useLabel,
    )
    return choice === useLabel
  }

  /**
   * Remove the mod and its marketplace on request, once the user confirms, and say how it went.
   * @returns {Promise<void>} Resolves once the outcome is shown.
   */
  const remove = async () => {
    /** The settings. */
    const settings = readSettings()

    try {
      await removeNow(settings, openState(settings))
    } catch (error) {
      log.error(`Couldn't remove the Usage mod: ${programReason(error)}.`)
      log.debug?.(`Couldn't remove the Usage mod: ${describeError(error)}`)

      /** The button the user chose. */
      const choice = await vscode.window.showErrorMessage(`Statumo couldn't remove the Usage mod for Claude Code: ${describeError(error)}`, 'Show Log')
      if (choice === 'Show Log') log.show()
    }
  }

  /**
   * Remove the mod for the remove command: after the user confirms, save the removal and **Don't Ask
   * Again** for this machine and Claude config folder, uninstall the mod with its installed scope,
   * remove the `statumo` marketplace, and list both again, since `claude plugin` commands can exit
   * with code 0 when they fail.
   * @param {import('../settings.js').Settings} settings - The settings.
   * @param {ModState} state - The state for this machine and Claude config folder.
   * @returns {Promise<void>} Resolves once the outcome is shown.
   * @throws {Error} When a step fails or Claude Code doesn't answer in time.
   */
  const removeNow = async (settings, state) => {
    /** What Claude Code lists before the removal. */
    const before = await withDeadline(deadlineMs, signal => inspectRemoval(settings, signal))

    if ('reason' in before) {
      void vscode.window.showErrorMessage(before.reason === 'notFound'
        ? 'Statumo couldn\'t find Claude Code\'s command line, so it can\'t remove the Usage mod.'
        : 'Statumo couldn\'t read Claude Code\'s plugin list, so it can\'t tell whether the Usage mod is installed.')

      return
    }

    logModErrors(before.installed)

    if (!before.installed && !before.marketplaceAdded) {
      /** The button the user chose. */
      const choice = await vscode.window.showInformationMessage('The Usage mod for Claude Code isn\'t installed, so there\'s nothing to remove.', ...(state.dontAsk() ? [] : ['Don\'t Offer It Again']))

      if (choice === 'Don\'t Offer It Again') await state.set('dontAsk', true)

      return
    }

    /** The button the user chose. */
    const choice = await vscode.window.showWarningMessage('Remove the Usage mod for Claude Code?', {
      modal: true,
      detail: `Statumo will uninstall ${modId} and remove the ${marketplaceName} marketplace from Claude Code, and stop offering to install the mod in this VS Code build and profile. Statumo then shows no context for Claude Code. Another VS Code build or profile running Statumo will offer to install it again; choose Don't Ask Again there too.`,
    }, 'Remove')

    if (choice !== 'Remove') return

    await state.set('removed', true)
    await state.set('dontAsk', true)

    /** What Claude Code lists after the removal. */
    const after = await withDeadline(deadlineMs, signal => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Removing the Usage mod for Claude Code' }, async progress => {
      /**
       * Run one removal command, logging a failure, since the lists afterward decide.
       * @param {string} message - The progress to show.
       * @param {string[]} args - The command's arguments.
       * @returns {Promise<void>} Resolves once it's done or has failed.
       * @throws {Error} When it's stopped at the deadline.
       */
      const run = async (message, args) => {
        progress.report({ message })

        try {
          await runPluginCommand(before, args, signal)
        } catch (error) {
          signal.throwIfAborted()
          log.warn(`\`claude ${args.slice(0, 3).join(' ')}\` failed with ${programReason(error)}.`)
          log.debug?.(`\`claude ${args.join(' ')}\` failed: ${describeError(error)}`)
        }
      }

      if (before.installed) await run('Uninstalling the mod…', ['plugin', 'uninstall', modId, '--scope', before.installed.scope])

      if (before.marketplaceAdded) await run('Removing the Statumo marketplace…', ['plugin', 'marketplace', 'remove', marketplaceName])

      return inspectRemoval(settings, signal)
    }))

    if ('reason' in after) {
      log.warn('Statumo removed the Usage mod but couldn\'t read Claude Code\'s lists afterward to confirm it.')
      await showWarning('Statumo ran Claude Code\'s commands to remove the Usage mod, but couldn\'t read its plugin list afterward to confirm they worked.')

      return
    }

    /** The commands that would remove what's left. */
    const left = [
      ...(after.installed ? [`claude plugin uninstall ${modId} --scope ${after.installed.scope}`] : []),
      ...(after.marketplaceAdded ? [`claude plugin marketplace remove ${marketplaceName}`] : []),
    ]

    if (left.length) {
      /** What's left. */
      const what = after.installed ? `the Usage mod${after.marketplaceAdded ? ' and its marketplace' : ''}` : 'the Statumo marketplace'

      log.warn(`Claude Code still lists ${what} after the removal.`)
      await showWarning(`Claude Code still lists ${what}. To remove ${left.length > 1 ? 'them' : 'it'}, run ${left.map(command => `\`${command}\``).join(' and ')} in a terminal.`)

      return
    }

    log.info('Removed the Usage mod and its marketplace.')
    await offerDataDeletion(settings.claudeProfile.configDirectory)
  }

  /**
   * Show a warning with a button that shows the log.
   * @param {string} message - The warning.
   * @returns {Promise<void>} Resolves once it's answered.
   */
  const showWarning = async message => {
    /** The button the user chose. */
    const choice = await vscode.window.showWarningMessage(message, 'Show Log')
    if (choice === 'Show Log') log.show()
  }

  /**
   * Say that the mod was removed, and offer to delete what it wrote: only the `statumo` folder in the
   * Claude config folder, only when it's a folder and not a link, and only after its own confirmation.
   * @param {string} configDirectory - The Claude config folder.
   * @returns {Promise<void>} Resolves once the answers are handled.
   */
  const offerDataDeletion = async configDirectory => {
    /** The folder the mod wrote to, and whether it's there to delete. */
    const dataFolder = path.join(configDirectory, 'statumo')
    const canDelete = path.isAbsolute(configDirectory) && Boolean((await lstat(dataFolder).catch(() => null))?.isDirectory())

    /** The button the user chose. */
    const choice = await vscode.window.showInformationMessage(`Removed the Usage mod for Claude Code. Restart any running Claude Code sessions to stop it there.${canDelete ? ` What it wrote stays in ${dataFolder}.` : ''}`, ...(canDelete ? ['Delete Its Files…'] : []))

    if (choice !== 'Delete Its Files…') return

    /** The button the user chose to confirm. */
    const confirmation = await vscode.window.showWarningMessage(`Delete ${dataFolder}?`, {
      modal: true,
      detail: 'It holds the context and limits the Usage mod wrote for each Claude Code session. Statumo deletes only this folder.',
    }, 'Delete')

    if (confirmation !== 'Delete') return

    try {
      await rm(dataFolder, { recursive: true, force: true })
      log.info('Deleted the files the Usage mod wrote.')
      log.debug?.(`Deleted ${dataFolder}.`)
    } catch (error) {
      log.error('Couldn\'t delete the files the Usage mod wrote.')
      log.debug?.(`Couldn't delete ${dataFolder}: ${describeError(error)}`)
      void vscode.window.showErrorMessage(`Statumo couldn't delete ${dataFolder}: ${describeError(error)}`)
    }
  }
  return { check, install, remove }
}

/**
 * The Usage mod as just installed from this Statumo's copy.
 * @param {string} version - The copy's version.
 * @returns {import('./plan.js').InstalledMod} The mod.
 */
function modWithVersion(version) {
  return { version, folderVersion: version, scope: 'user', loadFailed: false, otherErrors: [], errors: [] }
}

export { checkDeadlineMs, createModCheck, focusIntervalMs, modStateKeys, openModState }
