/**
 * Windows program lookup tests.
 * @file Check that on a faked Windows, with a faked `PATH` and shim files, `claude` and `codex` are found as an `.exe`, or through the program an npm `.cmd` shim runs, without a shell, and that the `cmd.exe` fallback quotes Claude's `--settings` JSON and other awkward arguments so they arrive intact.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { cmdCommandLine, parseShim, quoteCmdArgument, resolveProgram } from '../src/windows-programs.js'

/**
 * The shim npm 7 and later writes for a Node script, with `cmd-shim`.
 * @type {string}
 */
const npmShim = `@ECHO off\r
GOTO start\r
:find_dp0\r
SET dp0=%~dp0\r
EXIT /b\r
:start\r
SETLOCAL\r
CALL :find_dp0\r
\r
IF EXIST "%dp0%\\node.exe" (\r
  SET "_prog=%dp0%\\node.exe"\r
) ELSE (\r
  SET "_prog=node"\r
  SET PATHEXT=%PATHEXT:;.JS;=;%\r
)\r
\r
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r
`

/**
 * The shim `cmd-shim` writes for an `.exe`.
 * @type {string}
 */
const exeShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@openai\\codex\\vendor\\codex.exe"   %*
`

/**
 * The shim earlier npm versions and pnpm write, which picks Node in each branch of an `IF`.
 * @type {string}
 */
const olderShim = `@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=C:\\pnpm\\global\\node_modules"
)
@IF EXIST "%~dp0\\node.exe" (
  "%~dp0\\node.exe"  "%~dp0\\..\\global\\node_modules\\@openai\\codex\\bin\\codex.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\\..\\global\\node_modules\\@openai\\codex\\bin\\codex.js" %*
)
`

/**
 * A shim for a script whose first line names Node with an option, which the shim passes before the script.
 * @type {string}
 */
const optionShim = npmShim.replace('"%_prog%"  "%dp0%', '"%_prog%" --no-warnings "%dp0%')

/**
 * A shim for a shell script, which needs `sh` and so runs through `cmd.exe`.
 * @type {string}
 */
const shellShim = npmShim.replaceAll('node.exe', 'sh.exe').replace('SET "_prog=node"', 'SET "_prog=sh"')

/**
 * The arguments Claude Code's usage fetch passes, with the JSON that a shell could mis-quote.
 * @type {string[]}
 */
const usageArgs = ['-p', '--no-session-persistence', '--settings', JSON.stringify({ disableAllHooks: true }), '/usage']

/**
 * The npm folder a Windows user's global tools go in.
 * @type {string}
 */
const npmFolder = 'C:\\Users\\Ada Lovelace\\AppData\\Roaming\\npm'

/**
 * Fake the files the lookup reads, by their Windows paths, letter case ignored as Windows ignores it.
 * @param {Record<string, string>} contents - Each file's text, by path.
 * @returns {import('../src/windows-programs.js').LookupFiles} How the lookup reads them.
 */
function fakeFiles(contents) {
  /** Each file's text, by its path in lowercase. */
  const byPath = new Map(Object.entries(contents).map(([filePath, text]) => [filePath.toLowerCase(), text]))

  return {
    /**
     * Tell whether a path names a faked file.
     * @param {string} filePath - The path.
     * @returns {Promise<boolean>} True when it does.
     */
    isFile: async filePath => byPath.has(filePath.toLowerCase()),

    /**
     * Read a faked file.
     * @param {string} filePath - The path.
     * @returns {Promise<string>} Its text.
     */
    read: async filePath => {
      if (!byPath.has(filePath.toLowerCase())) throw new Error(`ENOENT: ${filePath}`)
      return byPath.get(filePath.toLowerCase())
    },
  }
}

/**
 * Look a program up on a faked Windows.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {Record<string, string>} contents - The faked files.
 * @param {NodeJS.ProcessEnv} env - The environment.
 * @returns {Promise<import('../src/windows-programs.js').ProgramCommand>} What would start.
 */
function lookUp(file, args, contents, env) {
  return resolveProgram(file, args, { platform: 'win32', env, files: fakeFiles(contents) })
}

/**
 * Read a line as `cmd.exe` does before it runs it: `^` makes the next character plain outside quotes,
 * and a quote it escapes doesn't open or close quotes.
 * @param {string} line - The line.
 * @returns {string} The line `cmd.exe` runs.
 * @throws {Error} When the line holds a character `cmd.exe` would act on, such as `&`, unescaped outside quotes.
 */
function cmdPass(line) {
  /** What's read so far, and whether the read is inside quotes. */
  let result = ''
  let isQuoted = false

  for (let index = 0; index < line.length; index++) {
    /** The character. */
    const character = line[index]

    if (character === '"') {
      isQuoted = !isQuoted
      result += character
    } else if (isQuoted) {
      result += character
    } else if (character === '^') {
      index++
      result += line[index] ?? ''
    } else if ('&|<>()'.includes(character)) {
      throw new Error(`cmd.exe would act on ${character} in ${line}`)
    } else {
      result += character
    }
  }

  return result
}

/**
 * Split a command line into arguments as a Windows program's C runtime does.
 * @param {string} line - The command line, without the program.
 * @returns {string[]} The arguments.
 */
function splitWindowsArguments(line) {
  /** The arguments so far, the one being read, whether it has begun, and whether the read is inside quotes. */
  const args = []
  let current = ''
  let hasArgument = false
  let isQuoted = false

  for (let index = 0; index < line.length; index++) {
    /** The character. */
    const character = line[index]

    if (character === '\\') {
      /** How many backslashes run from here. */
      let count = 0

      while (line[index + count] === '\\') count++

      if (line[index + count] === '"') {
        current += '\\'.repeat(Math.floor(count / 2))

        if (count % 2 === 1) current += '"'
        else isQuoted = !isQuoted

        index += count
      } else {
        current += '\\'.repeat(count)
        index += count - 1
      }

      hasArgument = true
    } else if (character === '"') {
      isQuoted = !isQuoted
      hasArgument = true
    } else if (/\s/.test(character) && !isQuoted) {
      if (hasArgument) args.push(current)
      current = ''
      hasArgument = false
    } else {
      current += character
      hasArgument = true
    }
  }

  if (hasArgument) args.push(current)

  return args
}

test('leaves programs alone outside Windows, and programs named with a folder or an extension on Windows', async () => {
  /** A PATH that holds a shim for each name. */
  const env = { PATH: npmFolder }
  const contents = { [`${npmFolder}\\claude.cmd`]: npmShim }

  assert.deepEqual(await resolveProgram('claude', usageArgs, { platform: 'linux', env, files: fakeFiles(contents) }), { file: 'claude', args: usageArgs })
  assert.deepEqual(await lookUp('C:\\tools\\claude', ['--version'], contents, env), { file: 'C:\\tools\\claude', args: ['--version'] })
  assert.deepEqual(await lookUp('claude.exe', ['--version'], contents, env), { file: 'claude.exe', args: ['--version'] })
})

test('finds an .exe on the PATH before any shim, whatever the PATH variable’s letter case', async () => {
  /** A native install in one folder and an npm shim in an earlier one. */
  const contents = { [`${npmFolder}\\claude.cmd`]: npmShim, 'C:\\Users\\Ada Lovelace\\.local\\bin\\claude.exe': '' }
  const env = { Path: `${npmFolder};"C:\\Users\\Ada Lovelace\\.local\\bin";relative\\bin` }

  assert.deepEqual(await lookUp('claude', ['--version'], contents, env), { file: 'C:\\Users\\Ada Lovelace\\.local\\bin\\claude.exe', args: ['--version'] })
})

test('runs the Node script an npm shim names with the Node beside the shim, or else Node on the PATH, never VS Code', async () => {
  /** The shim's script, and the Node in Node's own folder. */
  const script = `${npmFolder}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`
  const nodeOnPath = 'C:\\Program Files\\nodejs\\node.exe'
  const env = { PATH: `${npmFolder};C:\\Program Files\\nodejs` }

  assert.deepEqual(await lookUp('claude', usageArgs, { [`${npmFolder}\\claude.cmd`]: npmShim, [nodeOnPath]: '' }, env), { file: nodeOnPath, args: [script, ...usageArgs] })
  assert.deepEqual(await lookUp('claude', usageArgs, { [`${npmFolder}\\claude.cmd`]: npmShim, [`${npmFolder}\\node.exe`]: '', [nodeOnPath]: '' }, env), { file: `${npmFolder}\\node.exe`, args: [script, ...usageArgs] })

  /** The lookup with no Node anywhere, which leaves the start to fail as not found. */
  const withoutNode = await lookUp('claude', ['--version'], { [`${npmFolder}\\claude.cmd`]: npmShim }, env)

  assert.equal(withoutNode.file, 'node.exe')
  assert.notEqual(withoutNode.file, process.execPath)
})

test('runs the .exe a shim names as it is, and reads earlier npm and pnpm shims and a script’s Node options', async () => {
  /** A PATH with the shim, and Node in its own folder. */
  const env = { PATH: `${npmFolder};C:\\nodejs` }
  const node = { 'C:\\nodejs\\node.exe': '' }

  assert.deepEqual(await lookUp('codex', ['app-server'], { [`${npmFolder}\\codex.cmd`]: exeShim }, env), { file: `${npmFolder}\\node_modules\\@openai\\codex\\vendor\\codex.exe`, args: ['app-server'] })
  assert.deepEqual(await lookUp('codex', ['app-server'], { [`${npmFolder}\\codex.cmd`]: olderShim, ...node }, env), { file: 'C:\\nodejs\\node.exe', args: [`${npmFolder.replace(/\\npm$/, '')}\\global\\node_modules\\@openai\\codex\\bin\\codex.js`, 'app-server'] })
  assert.deepEqual(await lookUp('claude', ['--version'], { [`${npmFolder}\\claude.cmd`]: optionShim, ...node }, env), { file: 'C:\\nodejs\\node.exe', args: ['--no-warnings', `${npmFolder}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`, '--version'] })
})

test('reads no shim that runs something other than Node or an .exe, or holds anything else for cmd.exe to expand', () => {
  /** The shim's folder. */
  const folder = 'C:\\npm'

  assert.equal(parseShim(shellShim, folder), null)
  assert.equal(parseShim('@ECHO off\r\necho no arguments passed on\r\n', folder), null)
  assert.equal(parseShim('"%dp0%\\%TOOL%\\tool.exe" %*\n', folder), null)
  assert.equal(parseShim('"%dp0%\\tool.exe" | more %*\n', folder), null)
  assert.equal(parseShim('node %*\n', folder), null)
})

test('runs a shim it can’t read through cmd.exe, with every argument quoted, and refuses arguments quoting can’t make safe', async () => {
  /** The shim, an environment that names cmd.exe, and the fallback's command. */
  const shim = `${npmFolder}\\claude.cmd`
  const env = { PATH: npmFolder, ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const command = await lookUp('claude', usageArgs, { [shim]: shellShim }, env)

  assert.deepEqual(command, { file: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', cmdCommandLine(shim, usageArgs)], windowsVerbatimArguments: true })
  assert.deepEqual(await lookUp('claude', ['100%'], { [shim]: shellShim }, env), { file: 'claude', args: ['100%'] })
  assert.deepEqual(await lookUp('claude', ['a\nb'], { [shim]: shellShim }, env), { file: 'claude', args: ['a\nb'] })
  assert.equal((await lookUp('claude', [], { [shim]: shellShim }, { PATH: npmFolder })).file, 'cmd.exe')
})

test('quotes the --settings JSON and other awkward arguments so they reach the program intact through cmd.exe and the shim', () => {
  /** The shim. */
  const shim = `${npmFolder}\\claude.cmd`

  /** Arguments with quotes, spaces, backslashes and characters cmd.exe acts on. */
  const args = [
    ...usageArgs,
    '{"nested":{"path":"C:\\\\Program Files (x86)\\\\x"},"list":[1,2]}',
    'a & b | c > d < e',
    'C:\\Program Files (x86)\\tool\\',
    'say "hi"',
    'caret ^ and bang !',
    '',
    'trailing\\\\',
  ]

  /** The line cmd.exe runs, once `/s` takes off its outer quotes. */
  const line = cmdCommandLine(shim, args).slice(1, -1)

  assert.ok(line.startsWith(`"${shim}" `))

  /** What the shim receives as `%*`, and what its line passes on once cmd.exe reads it again. */
  const shimArguments = cmdPass(line).slice(shim.length + 3)
  const passedOn = cmdPass(shimArguments)

  assert.deepEqual(splitWindowsArguments(passedOn), args)
  assert.equal(quoteCmdArgument(JSON.stringify({ disableAllHooks: true })), '^^^"{\\^^^"disableAllHooks\\^^^":true}^^^"')
})

test('the lookup uses Windows path functions on any platform', async () => {
  /** The shim's folder written with a trailing backslash, which the PATH allows. */
  const env = { PATH: `${npmFolder}\\` }
  const command = await lookUp('codex', [], { [`${npmFolder}\\codex.cmd`]: exeShim }, env)

  assert.equal(command.file, path.win32.join(npmFolder, 'node_modules', '@openai', 'codex', 'vendor', 'codex.exe'))
})
