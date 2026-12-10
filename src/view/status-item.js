/**
 * Status bar item.
 * @file Create a tool's status bar item and redraw it, changing only what changed since the last redraw.
 */

import * as vscode from 'vscode'
import { hoverCommandIds } from '../commands.js'
import { buildItemView } from './item-view.js'

/**
 * The theme color an item whose chat waits on the person takes, which themes and settings can override.
 * @type {string}
 */
const waitingColorId = 'statumo.waitingForeground'

/** The highest Statumo priority, just left of Copilot and the editor status items. */
const firstPriority = 101.00002

/** The gap between neighboring priorities, keeping Statumo's items together. */
const priorityStep = 0.00001

/**
 * Pick an item's foreground: the error foreground for a collapsed item, a limit's own foreground while one is
 * low, the waiting color while a chat waits on the person and highlighting is on, or none, which VS Code
 * fills with the right status bar foreground in every state.
 * @param {import('./item-view.js').ItemView} view - What the item shows.
 * @param {boolean} highlightWaiting - Whether a waiting chat takes the waiting color.
 * @returns {string | undefined} The theme color's id, or undefined for none.
 */
function foregroundColorId(view, highlightWaiting) {
  if (view.isCollapsed) return 'errorForeground'
  if (view.level) return `statusBarItem.${view.level}Foreground`
  return view.isWaiting && highlightWaiting ? waitingColorId : undefined
}

/**
 * A tool's status bar item.
 * @typedef {object} StatusItem
 * @property {(usage: import('../usage/model.js').ToolUsage | null, settings: import('../settings.js').Settings, now: Date, sources?: readonly import('../usage/sources.js').SourceState[]) => void} render - Draws the tool's usage, collapses it while a limit is full, or hides the item when there's no usage. The tool's sources let the hover and the label say when a reading is older because its source failed.
 * @property {(isRefreshing: boolean) => void} setRefreshing - Updates the hover's refresh control immediately.
 * @property {() => void} hide - Hides the item.
 * @property {() => boolean} isAnimating - Whether the item shows a spinner for a working session.
 * @property {() => void} dispose - Removes the item.
 */

/**
 * Wrap tooltip Markdown so it renders the sanitized HTML of its progress bars, running only the commands its links use.
 * @param {string} markdown - The tooltip's Markdown.
 * @returns {vscode.MarkdownString} The tooltip.
 */
function toTooltip(markdown) {
  /** The tooltip. */
  const tooltip = new vscode.MarkdownString(markdown)
  tooltip.isTrusted = { enabledCommands: hoverCommandIds }
  tooltip.supportHtml = true
  return tooltip
}

/**
 * Create a tool's status bar item, hidden until its first render.
 * @param {import('../providers/index.js').Tool} tool - The tool.
 * @param {number} position - The item's index from the left.
 * @returns {StatusItem} The item.
 */
function createStatusItem(tool, position) {
  /** The VS Code item, with higher priority further left. */
  const item = vscode.window.createStatusBarItem(`statumo.${tool.id}`, vscode.StatusBarAlignment.Right, firstPriority - position * priorityStep)

  /**
   * What the item showed at its last render, and whether it's showing.
   * @type {{ view: import('./item-view.js').ItemView | null, command: string | undefined, color: string | undefined, isShown: boolean }}
   */
  const last = { view: null, command: undefined, color: undefined, isShown: false }

  /** The last visible render's inputs, kept so progress changes need no usage read. */
  let lastRender = null

  /** Whether the provider is fetching usage. */
  let isRefreshing = false

  item.name = `Statumo: ${tool.name}`

  /**
   * The text the item shows.
   * @type {{ text: string | null }}
   */
  const shown = { text: null }

  /**
   * Show text on the item when it differs from what it shows.
   * @param {string} text - The text.
   * @returns {void}
   */
  function showText(text) {
    if (text === shown.text) return

    item.text = text
    shown.text = text
  }

  /**
   * Hide the item.
   * @returns {void}
   */
  function hide() {
    if (!last.isShown) return

    item.hide()
    last.isShown = false
    lastRender = null
  }

  /**
   * Draw the tool's usage on the item, or hide it when there's nothing to show or it's turned off.
   *
   * Only the parts that changed are assigned, since each assignment redraws the item. The tooltip is
   * only assigned when its Markdown changes. The spinner turns with VS Code's `~spin` modifier, so a working
   * session changes nothing between reads, and an open tooltip stays put.
   * @param {import('../usage/model.js').ToolUsage | null} usage - The tool's usage.
   * @param {import('../settings.js').Settings} settings - The current settings.
   * @param {Date} now - The current time.
   * @param {readonly import('../usage/sources.js').SourceState[]} [sources] - What the tool last tried with each input.
   * @returns {void}
   */
  function render(usage, settings, now, sources = []) {
    /** The tool's settings. */
    const { enabled, clickCommand } = settings.tools[tool.id]

    if (!usage || !enabled) {
      hide()
      return
    }

    /** What the item shows now, the command a click runs, and its foreground's theme color. */
    const view = buildItemView(tool, usage, settings, now, isRefreshing, sources)
    const command = clickCommand || undefined
    const color = foregroundColorId(view, settings.highlightWaitingChats)

    if (command !== last.command) item.command = command

    showText(view.text)

    if (view.tooltip !== last.view?.tooltip) item.tooltip = toTooltip(view.tooltip)

    if (!last.view || view.level !== last.view.level || view.isCollapsed !== last.view.isCollapsed) {
      item.backgroundColor = view.level && !view.isCollapsed ? new vscode.ThemeColor(`statusBarItem.${view.level}Background`) : undefined
    }

    if (!last.view || color !== last.color) item.color = color && new vscode.ThemeColor(color)

    if (view.label !== last.view?.label) item.accessibilityInformation = { label: view.label }

    last.view = view
    last.command = command
    last.color = color
    lastRender = { usage, settings, now, sources }

    if (!last.isShown) item.show()

    last.isShown = true
  }

  return {
    render,
    hide,

    /**
     * Swap the refresh link for the spinner or restore the link using the last reading.
     * @param {boolean} fetching - Whether the provider is fetching usage.
     * @returns {void}
     */
    setRefreshing: fetching => {
      if (isRefreshing === fetching) return

      isRefreshing = fetching

      if (lastRender) render(lastRender.usage, lastRender.settings, lastRender.now, lastRender.sources)
    },

    /**
     * Whether the item shows a spinner.
     * @returns {boolean} True while the item shows a working session.
     */
    isAnimating: () => last.isShown && Boolean(last.view?.isWorking),

    /**
     * Remove the item.
     * @returns {void}
     */
    dispose: () => {
      lastRender = null
      item.dispose()
    },
  }
}

export { createStatusItem }
