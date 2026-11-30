/**
 * Fake VS Code API.
 * @file Stand in for the `vscode` module in unit tests with only what Statumo's VS Code glue uses, recording each call and answering each dialog from a queue.
 */

/**
 * Every call made to the fake, in order: the function's name and its arguments.
 * @type {Array<{ name: string, args: unknown[] }>}
 */
const calls = []

/**
 * The answers each dialog gives, by function name, first in first out.
 * @type {Map<string, unknown[]>}
 */
const answers = new Map()

/**
 * The settings `workspace.getConfiguration` reads, by full key, such as `statumo.contextIdleHours`.
 * @type {Map<string, unknown>}
 */
const configuration = new Map()

/**
 * The installed extensions' folders, by extension id.
 * @type {Map<string, string>}
 */
const installedExtensions = new Map()

/**
 * Every status bar item created, in order.
 * @type {object[]}
 */
const statusBarItems = []

/**
 * The status bar item properties whose assignments a fake item logs.
 * @type {readonly string[]}
 */
const itemProperties = ['text', 'tooltip', 'color', 'backgroundColor', 'accessibilityInformation', 'command', 'name']

/**
 * Record a call.
 * @param {string} name - The function's name.
 * @param {unknown[]} args - Its arguments.
 * @returns {void}
 */
function record(name, args) {
  calls.push({ name, args })
}

/**
 * Give a dialog's next queued answer.
 * @param {string} name - The dialog function's name.
 * @returns {unknown} The answer, or undefined, as when the dialog is dismissed, once the queue is empty.
 */
function nextAnswer(name) {
  return answers.get(name)?.shift()
}

/**
 * Queue answers for a dialog, given in order to its next calls.
 * @param {string} name - The dialog function's name, such as `showWarningMessage`.
 * @param {...unknown} values - The answers.
 * @returns {void}
 */
function answerWith(name, ...values) {
  answers.set(name, [...(answers.get(name) ?? []), ...values])
}

/**
 * The calls made to one function.
 * @param {string} name - The function's name.
 * @returns {unknown[][]} Each call's arguments.
 */
function callsTo(name) {
  return calls.filter(call => call.name === name).map(call => call.args)
}

/**
 * Set the settings `workspace.getConfiguration` reads.
 * @param {Record<string, unknown>} values - The values, by full key.
 * @returns {void}
 */
function setConfiguration(values) {
  for (const [key, value] of Object.entries(values)) configuration.set(key, value)
}

/**
 * Install a fake extension, or remove it with no folder.
 * @param {string} id - The extension's id.
 * @param {string | null} extensionPath - Its folder, or null to remove it.
 * @returns {void}
 */
function setExtension(id, extensionPath) {
  if (extensionPath) installedExtensions.set(id, extensionPath)
  else installedExtensions.delete(id)
}

/**
 * Clear every call, answer, setting, extension and item, and give the window focus again, between tests.
 * @returns {void}
 */
function reset() {
  calls.length = 0
  answers.clear()
  configuration.clear()
  installedExtensions.clear()
  statusBarItems.length = 0
  window.state.focused = true
}

/**
 * A theme color, kept by id.
 */
class ThemeColor {
  /**
   * Name a theme color.
   * @param {string} id - The color's id.
   */
  constructor(id) {
    /** The color's id. */
    this.id = id
  }
}

/**
 * A Markdown string, kept as its value and options.
 */
class MarkdownString {
  /**
   * Wrap Markdown.
   * @param {string} [value] - The Markdown.
   */
  constructor(value = '') {
    /** The Markdown. */
    this.value = value

    /** Which commands its links may run. */
    this.isTrusted = false

    /** Whether it renders HTML. */
    this.supportHtml = false
  }
}

/**
 * Which side of the status bar an item sits on.
 * @type {{ Left: number, Right: number }}
 */
const StatusBarAlignment = { Left: 1, Right: 2 }

/**
 * Where progress shows.
 * @type {{ SourceControl: number, Window: number, Notification: number }}
 */
const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 }

/**
 * How the extension was started.
 * @type {{ Production: number, Development: number, Test: number }}
 */
const ExtensionMode = { Production: 1, Development: 2, Test: 3 }

/**
 * Create a fake status bar item, whose property assignments and calls are logged in order, so a test
 * can see what each render changed.
 * @param {unknown[]} args - What it was created with.
 * @returns {{ args: unknown[], log: unknown[][], isShown: boolean, show: () => void, hide: () => void, dispose: () => void }} The item.
 */
function createFakeStatusBarItem(args) {
  /** The properties' current values. */
  const values = {}

  /** The item. */
  const item = {
    args,
    log: [],
    isShown: false,

    /**
     * Show the item.
     * @returns {void}
     */
    show: () => {
      item.log.push(['show'])
      item.isShown = true
    },

    /**
     * Hide the item.
     * @returns {void}
     */
    hide: () => {
      item.log.push(['hide'])
      item.isShown = false
    },

    /**
     * Remove the item.
     * @returns {void}
     */
    dispose: () => {
      item.log.push(['dispose'])
    },
  }

  for (const property of itemProperties) {
    Object.defineProperty(item, property, {
      enumerable: true,

      /**
       * Read the property.
       * @returns {unknown} Its value.
       */
      get: () => values[property],

      /**
       * Assign the property, logging it.
       * @param {unknown} value - The new value.
       * @returns {void}
       */
      set: value => {
        values[property] = value
        item.log.push([property, value])
      },
    })
  }

  return item
}

/**
 * The fake `vscode.window`.
 */
const window = {
  /** The window's state, which tests can change. */
  state: { focused: true },

  /**
   * Create a fake status bar item.
   * @param {...unknown} args - What it's created with.
   * @returns {object} The item.
   */
  createStatusBarItem: (...args) => {
    record('createStatusBarItem', args)

    /** The item. */
    const item = createFakeStatusBarItem(args)

    statusBarItems.push(item)

    return item
  },

  /**
   * Show a warning, answering with the next queued answer.
   * @param {...unknown} args - The message, options and buttons.
   * @returns {Promise<unknown>} The answer.
   */
  showWarningMessage: async (...args) => {
    record('showWarningMessage', args)
    return nextAnswer('showWarningMessage')
  },

  /**
   * Show a message, answering with the next queued answer.
   * @param {...unknown} args - The message, options and buttons.
   * @returns {Promise<unknown>} The answer.
   */
  showInformationMessage: async (...args) => {
    record('showInformationMessage', args)
    return nextAnswer('showInformationMessage')
  },

  /**
   * Show an error, answering with the next queued answer.
   * @param {...unknown} args - The message, options and buttons.
   * @returns {Promise<unknown>} The answer.
   */
  showErrorMessage: async (...args) => {
    record('showErrorMessage', args)
    return nextAnswer('showErrorMessage')
  },

  /**
   * Run a task with progress, recording the progress it reports.
   * @param {object} options - Where the progress shows, and its title.
   * @param {(progress: { report: (value: object) => void }) => Promise<unknown>} task - The task.
   * @returns {Promise<unknown>} The task's result.
   */
  withProgress: async (options, task) => {
    record('withProgress', [options])

    return task({
      /**
       * Record reported progress.
       * @param {object} value - The progress.
       * @returns {void}
       */
      report: value => record('progress.report', [value]),
    })
  },
}

/**
 * The fake `vscode.workspace`.
 */
const workspace = {
  /**
   * Read a settings section.
   * @param {string} section - The section, such as `statumo`.
   * @returns {{ get: (key: string, defaultValue?: unknown) => unknown }} The section.
   */
  getConfiguration: section => ({
    /**
     * Read a setting, or its default when it isn't set.
     * @param {string} key - The key within the section.
     * @param {unknown} [defaultValue] - The default.
     * @returns {unknown} The value.
     */
    get: (key, defaultValue) => (configuration.has(`${section}.${key}`) ? configuration.get(`${section}.${key}`) : defaultValue),
  }),
}

/**
 * The fake `vscode.extensions`.
 */
const extensions = {
  /**
   * Find an installed extension.
   * @param {string} id - The extension's id.
   * @returns {{ id: string, extensionPath: string } | undefined} The extension, or undefined when it isn't installed.
   */
  getExtension: id => (installedExtensions.has(id) ? { id, extensionPath: installedExtensions.get(id) } : undefined),
}

/**
 * Create a fake extension context, whose global state is kept in a map tests can read.
 * @param {object} [options] - The context's folder.
 * @param {string} [options.extensionPath] - The extension's folder.
 * @returns {{ extensionPath: string | undefined, extensionMode: number, subscriptions: unknown[], globalState: { values: Map<string, unknown>, get: (key: string, defaultValue?: unknown) => unknown, update: (key: string, value: unknown) => Promise<void> } }} The context.
 */
function fakeContext({ extensionPath } = {}) {
  /** The stored values. */
  const values = new Map()

  return {
    extensionPath,
    extensionMode: ExtensionMode.Test,
    subscriptions: [],
    globalState: {
      values,

      /**
       * Read a stored value, or the default.
       * @param {string} key - The value's key.
       * @param {unknown} [defaultValue] - The default.
       * @returns {unknown} The value.
       */
      get: (key, defaultValue) => (values.has(key) ? values.get(key) : defaultValue),

      /**
       * Store a value, or delete it when it's undefined.
       * @param {string} key - The value's key.
       * @param {unknown} value - The value.
       * @returns {Promise<void>} Resolves once stored.
       */
      update: async (key, value) => {
        if (value === undefined) values.delete(key)
        else values.set(key, value)
      },
    },
  }
}

export { ExtensionMode, MarkdownString, ProgressLocation, StatusBarAlignment, ThemeColor, answerWith, calls, callsTo, extensions, fakeContext, reset, setConfiguration, setExtension, statusBarItems, window, workspace }
