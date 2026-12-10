/**
 * Windows program lookup.
 * @file Find a program named without a folder, such as `claude` or `codex`, on Windows: an `.exe` on the `PATH`, or the program an npm `.cmd` shim runs, so it starts without a shell. A shim that can't be read runs through `cmd.exe`, with every argument quoted.
 */

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

/**
 * Windows's path functions, which the lookup uses on any platform, so its tests run on Linux.
 * @type {path.PlatformPath}
 */
const winPath = path.win32

/**
 * The characters `cmd.exe` treats specially outside quotes, each escaped with `^`, as `cross-spawn` escapes them.
 * @type {RegExp}
 */
const cmdMetaCharacters = /([()\][%!^"`<>&|;, *?])/g

/**
 * The characters no argument passed through `cmd.exe` may hold: `%`, which it expands, and line breaks and NUL, which end its command.
 * @type {RegExp}
 */
const unsafeForCmd = /[%\r\n\0]/

/**
 * How the lookup reads files: whether a path names a file, and a file's text.
 * @typedef {object} LookupFiles
 * @property {(filePath: string) => Promise<boolean>} isFile - Tells whether a path names a file.
 * @property {(filePath: string) => Promise<string>} read - Reads a file's text.
 */

/**
 * A program to start, as the lookup found it.
 * @typedef {object} ProgramCommand
 * @property {string} file - The program.
 * @property {string[]} args - Its arguments.
 * @property {boolean} [windowsVerbatimArguments] - Whether Node passes the arguments as they are, which only the `cmd.exe` fallback needs.
 */

/**
 * The files on disk.
 * @type {LookupFiles}
 */
const diskFiles = {
  /**
   * Tell whether a path names a file.
   * @param {string} filePath - The path.
   * @returns {Promise<boolean>} True when a file is there.
   */
  async isFile(filePath) {
    try {
      return (await stat(filePath)).isFile()
    } catch {
      return false
    }
  },

  /**
   * Read a file's text.
   * @param {string} filePath - The file.
   * @returns {Promise<string>} Its text.
   */
  read(filePath) {
    return readFile(filePath, 'utf8')
  },
}

/**
 * Read an environment variable whatever its letter case, as Windows does, since a copy of
 * `process.env` is a plain object that may hold `Path` rather than `PATH`.
 * @param {NodeJS.ProcessEnv} env - The environment.
 * @param {string} name - The variable's name.
 * @returns {string | undefined} Its value.
 */
function readVariable(env, name) {
  /** The key that names the variable. */
  const key = Object.keys(env).find(candidate => candidate.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}

/**
 * Find a file in the folders on the `PATH`, skipping relative ones, which would name folders inside
 * the private folder programs run in.
 * @param {string} name - The file's name, such as `claude.exe`.
 * @param {NodeJS.ProcessEnv} env - The environment whose `PATH` is searched.
 * @param {LookupFiles} files - How to check for the file.
 * @returns {Promise<string | null>} The first match, or null when no folder holds it.
 */
async function findOnPath(name, env, files) {
  /** The folders on the PATH, without the quotes Windows allows around one. */
  const folders = (readVariable(env, 'PATH') ?? '').split(winPath.delimiter).map(folder => folder.trim().replace(/^"(.*)"$/, '$1'))

  for (const folder of folders) {
    if (!folder || !winPath.isAbsolute(folder)) continue

    /** The file in this folder. */
    const candidate = winPath.join(folder, name)

    if (await files.isFile(candidate)) return candidate
  }

  return null
}

/**
 * Split the end of a shim's command line into its words: the program, its own arguments, and the
 * `%*` that passes on the shim's arguments. Only the part after the last `&` outside quotes is the
 * command, as in `endLocal & goto … & "%_prog%" "%dp0%\…\cli.js" %*`.
 * @param {string} line - The line.
 * @returns {string[] | null} The words, without their quotes, or null when the line holds something else `cmd.exe` would act on.
 */
function splitShimLine(line) {
  /** Whether the scan is inside quotes, and where the command starts. */
  let isQuoted = false
  let start = 0

  for (let index = 0; index < line.length; index++) {
    if (line[index] === '"') isQuoted = !isQuoted
    else if (line[index] === '&' && !isQuoted) start = index + 1
  }

  /** The command, without the `@` that hides it. */
  const command = line.slice(start).trim().replace(/^@/, '')

  /** The words, each quoted or unquoted. */
  const words = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => ({ text: match[1] ?? match[2], isQuoted: match[1] !== undefined }))

  if (words.some(word => !word.isQuoted && /[()<>|^"]/.test(word.text))) return null

  return words.map(word => word.text)
}

/**
 * Tell whether a program a shim names is Node: `node`, or a `node.exe` in some folder.
 * @param {string} program - The program, with the shim's folder filled in.
 * @returns {boolean} True for Node.
 */
function isNode(program) {
  return ['node', 'node.exe'].includes(winPath.basename(program).toLowerCase())
}

/**
 * Read the program an npm shim runs and the arguments it adds, from the last line that passes on
 * the shim's arguments with `%*`. It reads the shims of npm's `cmd-shim`, which pnpm and Yarn use
 * too, in their current and earlier forms.
 * @param {string} text - The shim's text.
 * @param {string} folder - The shim's folder, which `%~dp0` and `%dp0%` name.
 * @returns {{ program: string, args: string[] } | null} The program and its arguments before the shim's, or null when the shim can't be read.
 */
function parseShim(text, folder) {
  /** The last line that passes on the shim's arguments. */
  const line = text.split(/\r?\n/).findLast(candidate => /%\*\s*$/.test(candidate))

  if (!line) return null

  /** The line's words, which end with `%*`. */
  const words = splitShimLine(line)

  if (!words || words.length < 2 || words.at(-1) !== '%*') return null

  /** The shim's folder as `%~dp0` gives it, with a trailing backslash. */
  const prefix = `${folder.replace(/\\+$/, '')}\\`

  /** Every word but `%*`, with the shim's folder filled in. */
  const filled = words.slice(0, -1).map(word => word.replace(/%~dp0|%dp0%/gi, () => prefix))

  /** The program the shim runs. */
  let program = filled[0]

  if (program.toLowerCase() === '%_prog%') {
    /** Each program the shim may set, which must be Node. */
    const choices = [...text.matchAll(/SET\s+"_prog=([^"]*)"/gi)].map(match => match[1])
    if (choices.length === 0 || !choices.every(isNode)) return null
    program = 'node'
  }

  /** The arguments the shim adds before its own, with paths tidied. */
  const args = filled.slice(1).map(word => (winPath.isAbsolute(word) ? winPath.normalize(word) : word))

  if ([program, ...args].some(word => word.includes('%'))) return null

  if (isNode(program)) return args.length > 0 ? { program: 'node', args } : null

  return { program: winPath.normalize(program), args }
}

/**
 * Quote one argument for a batch file run through `cmd.exe /d /s /c`, as `cross-spawn` quotes one for an npm shim. The
 * argument is quoted for the program's own parser, then every character `cmd.exe` would act on is
 * escaped with `^`, twice, since `cmd.exe` reads the line once and the shim reads it again where it
 * passes it on with `%*`. Never give it user input.
 * @param {string} argument - The argument.
 * @returns {string} The quoted argument.
 */
function quoteCmdArgument(argument) {
  /** The argument quoted for the program's parser, where backslashes before a quote double. */
  const quoted = `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`
  return quoted.replace(cmdMetaCharacters, '^$1').replace(cmdMetaCharacters, '^$1')
}

/**
 * Build the line `cmd.exe /s /c` runs for a shim, with the shim in quotes and each argument quoted.
 * @param {string} shimPath - The shim.
 * @param {string[]} args - Its arguments.
 * @returns {string} The line, before `cmd.exe /s` takes off its outer quotes.
 */
function cmdCommandLine(shimPath, args) {
  return `"${[`"${shimPath}"`, ...args.map(quoteCmdArgument)].join(' ')}"`
}

/**
 * Run a shim through `cmd.exe`, the fallback when the shim can't be read. It refuses a shim or
 * argument that holds `%` or a line break, which quoting can't make safe.
 * @param {string} shimPath - The shim.
 * @param {string[]} args - Its arguments.
 * @param {NodeJS.ProcessEnv} env - The environment, whose `ComSpec` names `cmd.exe`.
 * @returns {ProgramCommand | null} The command, or null when it can't be passed safely.
 */
function cmdCommand(shimPath, args, env) {
  if ([shimPath, ...args].some(part => unsafeForCmd.test(part)) || shimPath.includes('"')) return null

  return { file: readVariable(env, 'ComSpec') || 'cmd.exe', args: ['/d', '/s', '/c', cmdCommandLine(shimPath, args)], windowsVerbatimArguments: true }
}

/**
 * Find what an npm shim runs, and run it directly with the shim's own arguments: an `.exe` as it is,
 * and a Node script with the `node.exe` the shim would use, the one beside the shim or else the one
 * on the `PATH`. Never `process.execPath`, which in the extension host is VS Code itself.
 * @param {string} shimPath - The shim.
 * @param {string[]} args - The arguments for the shim.
 * @param {NodeJS.ProcessEnv} env - The environment.
 * @param {LookupFiles} files - How to read the shim and check for Node.
 * @returns {Promise<ProgramCommand | null>} The command, or null when it can't be run without a shell or through one.
 */
async function shimCommand(shimPath, args, env, files) {
  /** The shim's text. */
  let text

  try {
    text = await files.read(shimPath)
  } catch {
    return null
  }

  /** The shim's folder, and what it runs. */
  const folder = winPath.dirname(shimPath)
  const target = parseShim(text, folder)

  if (!target) return cmdCommand(shimPath, args, env)

  if (target.program !== 'node') {
    if (!/\.(exe|com)$/i.test(target.program)) return cmdCommand(shimPath, args, env)
    return { file: target.program, args: [...target.args, ...args] }
  }

  /** The Node beside the shim, which the shim prefers. */
  const besideShim = winPath.join(folder, 'node.exe')

  /** The Node the shim would run. */
  const node = (await files.isFile(besideShim)) ? besideShim : await findOnPath('node.exe', env, files)
  return { file: node ?? 'node.exe', args: [...target.args, ...args] }
}

/**
 * Find the program to start for a file and its arguments. Only on Windows, and only for a program
 * named without a folder or extension, such as `claude`: an `.exe` on the `PATH` runs as it is, and
 * when there's none, the `.cmd` shim npm installs runs what it names, without a shell. Everything
 * else, and a program found nowhere, is returned unchanged.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {object} [options] - Where to look.
 * @param {string} [options.platform] - Node's name for the platform, such as `win32`.
 * @param {NodeJS.ProcessEnv} [options.env] - The environment whose `PATH` is searched.
 * @param {LookupFiles} [options.files] - How to read files.
 * @returns {Promise<ProgramCommand>} The program to start.
 */
async function resolveProgram(file, args, { platform = process.platform, env = process.env, files = diskFiles } = {}) {
  /** The program unchanged. */
  const unchanged = { file, args }

  if (platform !== 'win32' || winPath.basename(file) !== file || winPath.extname(file) !== '') return unchanged

  /** The program's `.exe` on the PATH. */
  const exe = await findOnPath(`${file}.exe`, env, files)
  if (exe) return { file: exe, args }

  /** The npm shim on the PATH. */
  const shim = await findOnPath(`${file}.cmd`, env, files)
  if (!shim) return unchanged

  return (await shimCommand(shim, args, env, files)) ?? unchanged
}

export { cmdCommandLine, parseShim, quoteCmdArgument, resolveProgram }
