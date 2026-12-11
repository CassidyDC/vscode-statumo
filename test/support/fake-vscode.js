/**
 * Fake VS Code API.
 * @file Stand in for the `vscode` module in unit tests with only what Statumo's VS Code glue and `activate` use, recording each call, answering each dialog from a queue, and firing events on demand.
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
 * Every output channel created, in order.
 * @type {object[]}
 */
const outputChannels = []

/**
 * The registered commands' handlers, by command id.
 * @type {Map<string, (...args: unknown[]) => unknown>}
 */
const registeredCommands = new Map()

/**
 * The registered text document content providers, by URI scheme.
 * @type {Map<string, { provideTextDocumentContent: (uri: Uri) => string }>}
 */
const contentProviders = new Map()

/**
 * The commands VS Code itself registers, which `commands.getCommands` lists beside Statumo's. Tests change it.
 * @type {Set<string>}
 */
const builtInCommands = new Set(['workbench.action.openIssueReporter'])

/**
 * The listeners of each event, by the event's name, such as `workspace.onDidChangeConfiguration`.
 * @type {Map<string, Set<(value: unknown) => unknown>>}
 */
const listeners = new Map()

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
 * Build an event that tests fire with `fire`, whose listeners each get a disposable that removes them.
 * @param {string} name - The event's name, such as `workspace.onDidChangeConfiguration`.
 * @returns {(listener: (value: unknown) => unknown) => { dispose: () => void }} The event.
 */
function fakeEvent(name) {
  return listener => {
    record(name, [listener])

    if (!listeners.has(name)) listeners.set(name, new Set())

    listeners.get(name).add(listener)

    return {
      /**
       * Remove the listener.
       * @returns {void}
       */
      dispose: () => listeners.get(name)?.delete(listener),
    }
  }
}

/**
 * Fire an event, calling each of its listeners in turn.
 * @param {string} name - The event's name, such as `window.onDidChangeWindowState`.
 * @param {unknown} value - What the listeners get.
 * @returns {void}
 */
function fire(name, value) {
  for (const listener of [...(listeners.get(name) ?? [])]) listener(value)
}

/**
 * Clear every call, answer, setting, extension, item, output channel, command, content provider,
 * listener and workspace folder, give the window focus again, and put back VS Code's own commands,
 * between tests.
 * @returns {void}
 */
function reset() {
  contentProviders.clear()
  builtInCommands.clear()
  builtInCommands.add('workbench.action.openIssueReporter')
  calls.length = 0
  answers.clear()
  configuration.clear()
  installedExtensions.clear()
  statusBarItems.length = 0
  outputChannels.length = 0
  registeredCommands.clear()
  listeners.clear()
  workspace.workspaceFolders = undefined
  window.state.focused = true
}

/**
 * A URI, kept as its parts.
 */
class Uri {
  /**
   * Make a URI from its parts.
   * @param {{ scheme: string, path?: string, query?: string }} parts - Its scheme, path and query.
   */
  constructor({ scheme, path = '', query = '' }) {
    /** The scheme. */
    this.scheme = scheme

    /** The path. */
    this.path = path

    /** The query. */
    this.query = query
  }

  /**
   * Make a URI from its parts.
   * @param {{ scheme: string, path?: string, query?: string }} parts - Its scheme, path and query.
   * @returns {Uri} The URI.
   */
  static from(parts) {
    return new Uri(parts)
  }

  /**
   * Parse a URI.
   * @param {string} text - The URI.
   * @returns {Uri} The URI.
   */
  static parse(text) {
    /** The scheme, and the rest. */
    const [scheme, ...rest] = text.split(':')

    return new Uri({ scheme, path: rest.join(':') })
  }

  /**
   * Give the URI as text.
   * @returns {string} The URI.
   */
  toString() {
    return `${this.scheme}:${this.path}${this.query ? `?${this.query}` : ''}`
  }
}

/**
 * The VS Code version the fake reports.
 * @type {string}
 */
const version = '1.101.0'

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
 * Where a settings change is saved.
 * @type {{ Global: number, Workspace: number, WorkspaceFolder: number }}
 */
const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 }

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
 * Create a fake log output channel, which keeps each message with its level.
 * @param {string} name - The channel's name.
 * @returns {{ name: string, lines: Array<[string, string]>, trace: (message: string) => void, debug: (message: string) => void, info: (message: string) => void, warn: (message: string) => void, error: (message: string) => void, show: () => void, dispose: () => void }} The channel.
 */
function createFakeOutputChannel(name) {
  /** The messages logged, each with its level. */
  const lines = []

  /**
   * Build a function that logs at one level.
   * @param {string} level - The level.
   * @returns {(message: string) => void} The function.
   */
  const at = level => message => {
    lines.push([level, message])
  }

  return {
    name,
    lines,
    trace: at('trace'),
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),

    /**
     * Record that the channel was shown.
     * @returns {void}
     */
    show: () => record('outputChannel.show', [name]),

    /**
     * Record that the channel was removed.
     * @returns {void}
     */
    dispose: () => record('outputChannel.dispose', [name]),
  }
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
   * Create a fake log output channel.
   * @param {string} name - The channel's name.
   * @param {object} [options] - Whether it's a log channel.
   * @returns {object} The channel.
   */
  createOutputChannel: (name, options) => {
    record('createOutputChannel', [name, options])

    /** The channel. */
    const channel = createFakeOutputChannel(name)

    outputChannels.push(channel)

    return channel
  },

  /** Listen for a change of the window's focus, which tests fire as `window.onDidChangeWindowState`. */
  onDidChangeWindowState: fakeEvent('window.onDidChangeWindowState'),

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
   * Ask for text, answering with the next queued answer.
   * @param {object} options - The box's title, prompt, starting value and validation.
   * @returns {Promise<string | undefined>} The answer, or undefined, as when the box is dismissed.
   */
  showInputBox: async options => {
    record('showInputBox', [options])
    return nextAnswer('showInputBox')
  },

  /**
   * Show a document, recording it.
   * @param {{ uri: Uri, getText: () => string }} document - The document.
   * @param {object} [options] - How to show it.
   * @returns {Promise<object>} The editor.
   */
  showTextDocument: async (document, options) => {
    record('showTextDocument', [document, options])
    return { document }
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

    /**
     * Change a setting, recording where, so later reads get the new value.
     * @param {string} key - The key within the section.
     * @param {unknown} value - The new value, or undefined to clear it.
     * @param {number} [target] - Where it's saved, a `ConfigurationTarget`.
     * @returns {Promise<void>} Resolves once it's changed.
     */
    update: async (key, value, target) => {
      record('configuration.update', [`${section}.${key}`, value, target])

      if (value === undefined) configuration.delete(`${section}.${key}`)
      else configuration.set(`${section}.${key}`, value)
    },
  }),

  /**
   * The workspace folders, which tests set, or undefined when no folder is open.
   * @type {Array<{ uri: { fsPath: string } }> | undefined}
   */
  workspaceFolders: undefined,

  /**
   * Register a content provider for a URI scheme.
   * @param {string} scheme - The scheme.
   * @param {{ provideTextDocumentContent: (uri: Uri) => string }} provider - The provider.
   * @returns {{ dispose: () => void }} Removes the provider.
   */
  registerTextDocumentContentProvider: (scheme, provider) => {
    record('registerTextDocumentContentProvider', [scheme])
    contentProviders.set(scheme, provider)

    return {
      /**
       * Remove the provider.
       * @returns {void}
       */
      dispose: () => contentProviders.delete(scheme),
    }
  },

  /**
   * Open a document from its scheme's content provider.
   * @param {Uri} uri - The document's URI.
   * @returns {Promise<{ uri: Uri, getText: () => string }>} The document.
   * @throws {Error} When no provider serves the scheme.
   */
  openTextDocument: async uri => {
    record('openTextDocument', [uri])

    /** The scheme's provider. */
    const provider = contentProviders.get(uri.scheme)

    if (!provider) throw new Error(`No content provider for ${uri.scheme}.`)

    /** The document's text. */
    const text = provider.provideTextDocumentContent(uri)

    return {
      uri,

      /**
       * Give the document's text.
       * @returns {string} The text.
       */
      getText: () => text,
    }
  },

  /** Listen for a settings change, which tests fire as `workspace.onDidChangeConfiguration`. */
  onDidChangeConfiguration: fakeEvent('workspace.onDidChangeConfiguration'),

  /** Listen for a change of the workspace folders, which tests fire as `workspace.onDidChangeWorkspaceFolders`. */
  onDidChangeWorkspaceFolders: fakeEvent('workspace.onDidChangeWorkspaceFolders'),
}

/**
 * The fake `vscode.commands`.
 */
const commands = {
  /**
   * Register a command's handler.
   * @param {string} id - The command's id.
   * @param {(...args: unknown[]) => unknown} handler - What it runs.
   * @returns {{ dispose: () => void }} Removes the command.
   */
  registerCommand: (id, handler) => {
    record('registerCommand', [id])
    registeredCommands.set(id, handler)

    return {
      /**
       * Remove the command.
       * @returns {void}
       */
      dispose: () => registeredCommands.delete(id),
    }
  },

  /**
   * Run a registered command, or record a call to one Statumo doesn't register, such as VS Code's own.
   * @param {string} id - The command's id.
   * @param {...unknown} args - Its arguments.
   * @returns {Promise<unknown>} What the handler returns, or undefined for a command that isn't registered.
   */
  executeCommand: async (id, ...args) => {
    record('executeCommand', [id, ...args])
    return registeredCommands.get(id)?.(...args)
  },

  /**
   * List every command: VS Code's own that the test keeps, and the registered ones.
   * @returns {Promise<string[]>} The commands' ids.
   */
  getCommands: async () => [...builtInCommands, ...registeredCommands.keys()],
}

/**
 * The fake `vscode.env`.
 */
const env = {
  /** The app's name. */
  appName: 'Visual Studio Code',

  /** The machine's identifier. */
  machineId: 'test-machine',

  /** The clipboard, which records what's written to it. */
  clipboard: {
    /**
     * Record text written to the clipboard.
     * @param {string} text - The text.
     * @returns {Promise<void>} Resolves at once.
     */
    writeText: async text => record('clipboard.writeText', [text]),
  },

  /** The kind of remote the window runs in, or undefined for a local window. */
  remoteName: undefined,

  /**
   * Record a link opened outside VS Code.
   * @param {Uri} uri - The link.
   * @returns {Promise<boolean>} True, as when it opened.
   */
  openExternal: async uri => {
    record('openExternal', [uri.toString()])
    return true
  },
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
 * @param {object} [options] - The context's folders.
 * @param {string} [options.extensionPath] - The extension's folder.
 * @param {string} [options.globalStoragePath] - The extension's global storage folder.
 * @param {number} [options.extensionMode] - How the extension was started, an `ExtensionMode`, by default `Test`.
 * @returns {{ extensionPath: string | undefined, extension: { id: string, extensionPath: string | undefined, packageJSON: { version: string } }, globalStorageUri: { fsPath: string } | undefined, extensionMode: number, subscriptions: Array<{ dispose: () => unknown }>, globalState: { values: Map<string, unknown>, get: (key: string, defaultValue?: unknown) => unknown, update: (key: string, value: unknown) => Promise<void> } }} The context.
 */
function fakeContext({ extensionPath, globalStoragePath, extensionMode = ExtensionMode.Test } = {}) {
  /** The stored values. */
  const values = new Map()

  return {
    extensionPath,
    extension: { id: 'jacobcassidy.statumo', extensionPath, packageJSON: { version: '0.1.0' } },
    globalStorageUri: globalStoragePath ? { fsPath: globalStoragePath } : undefined,
    extensionMode,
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

export { ConfigurationTarget, ExtensionMode, MarkdownString, ProgressLocation, StatusBarAlignment, ThemeColor, Uri, answerWith, builtInCommands, calls, callsTo, commands, contentProviders, env, extensions, fakeContext, fire, outputChannels, registeredCommands, reset, setConfiguration, setExtension, statusBarItems, version, window, workspace }
