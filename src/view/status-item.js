/**
 * Status bar item.
 * @file Create a tool's status bar item and redraw it, changing only what changed since the last redraw.
 */

import * as vscode from 'vscode'
import { hoverCommandIds } from '../commands.js'
import { buildItemView } from './item-view.js'

/**
 * A tool's status bar item.
 * @typedef {object} StatusItem
 * @property {(usage: import('../usage/model.js').ToolUsage | null, settings: import('../settings.js').Settings, now: Date) => void} render - Draws the tool's usage, or hides the item when there's none.
 * @property {() => void} hide - Hides the item.
 * @property {() => boolean} isAnimating - Whether the item is animating its logo while a session works.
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
 * How long each frame of the logo's turning arc shows, in milliseconds; 12 frames make a turn about every 1.2 seconds.
 * @type {number}
 */
const frameMs = 100

/**
 * Create a tool's status bar item, hidden until its first render.
 * @param {import('../providers/index.js').Tool} tool - The tool.
 * @returns {StatusItem} The item.
 */
function createStatusItem(tool) {
  /** The VS Code item. */
  const item = vscode.window.createStatusBarItem(`statumo.${tool.id}`, vscode.StatusBarAlignment.Right, tool.priority)

  /**
   * What the item showed at its last render, and whether it's showing.
   * @type {{ view: import('./item-view.js').ItemView | null, command: string | undefined, isShown: boolean }}
   */
  const last = { view: null, command: undefined, isShown: false }

  item.name = `Statumo: ${tool.name}`

  /**
   * The text the item shows, the timer that turns the logo's arc while a session works, and the frame showing.
   * @type {{ text: string | null, timer: ReturnType<typeof setInterval> | null, frame: number }}
   */
  const shown = { text: null, timer: null, frame: 0 }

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
   * Show the next frame of the logo's animation. It goes on while another window has focus, since the
   * refresh loop keeps reading while an item animates, and stops it once the session goes idle.
   * @returns {void}
   */
  function advanceFrame() {
    if (!last.view?.frames) return

    shown.frame = (shown.frame + 1) % last.view.frames.length
    showText(last.view.frames[shown.frame])
  }

  /**
   * Stop turning the logo's arc.
   * @returns {void}
   */
  function stopFrames() {
    if (shown.timer) clearInterval(shown.timer)

    shown.timer = null
    shown.frame = 0
  }

  /**
   * Hide the item.
   * @returns {void}
   */
  function hide() {
    stopFrames()

    if (!last.isShown) return

    item.hide()
    last.isShown = false
  }

  /**
   * Draw the tool's usage on the item, or hide it when there's nothing to show or it's turned off.
   *
   * Only the parts that changed are assigned, since each assignment redraws the item. The tooltip is
   * only assigned when its Markdown changes, so an open tooltip isn't rebuilt by a new frame of the logo.
   * @param {import('../usage/model.js').ToolUsage | null} usage - The tool's usage.
   * @param {import('../settings.js').Settings} settings - The current settings.
   * @param {Date} now - The current time.
   * @returns {void}
   */
  function render(usage, settings, now) {
    /** The tool's settings. */
    const { enabled, clickCommand } = settings.tools[tool.id]

    if (!usage || !enabled) {
      hide()
      return
    }

    /** What the item shows now, and the command a click runs. */
    const view = buildItemView(tool, usage, settings, now)
    const command = clickCommand || undefined

    if (command !== last.command) item.command = command

    if (!view.frames) stopFrames()
    else shown.timer ??= setInterval(advanceFrame, frameMs)

    showText(view.frames ? view.frames[shown.frame % view.frames.length] : view.text)

    if (view.tooltip !== last.view?.tooltip) item.tooltip = toTooltip(view.tooltip)

    if (!last.view || view.level !== last.view.level) {
      item.backgroundColor = view.level ? new vscode.ThemeColor(`statusBarItem.${view.level}Background`) : undefined
      item.color = view.level ? new vscode.ThemeColor(`statusBarItem.${view.level}Foreground`) : undefined
    }

    if (view.label !== last.view?.label) item.accessibilityInformation = { label: view.label }

    last.view = view
    last.command = command

    if (!last.isShown) item.show()

    last.isShown = true
  }

  return {
    render,
    hide,

    /**
     * Whether the item is animating its logo.
     * @returns {boolean} True while a session works.
     */
    isAnimating: () => shown.timer !== null,

    /**
     * Remove the item.
     * @returns {void}
     */
    dispose: () => {
      stopFrames()
      item.dispose()
    },
  }
}

export { createStatusItem }
