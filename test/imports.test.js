/**
 * Module path tests.
 * @file Check that every relative module path in the repository's JavaScript names a file that exists, including the ones in JSDoc `import('…')` types, which lint checks only for syntax.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

/**
 * The repository's root folder.
 * @type {string}
 */
const root = path.join(import.meta.dirname, '..')

/**
 * The folders whose JavaScript is checked, besides the root's own files.
 * @type {readonly string[]}
 */
const folders = ['claude-mod', 'scripts', 'src', 'test', 'test-host']

/**
 * Relative module paths, which start with `./` or `../`: in a JSDoc type or dynamic import, as in
 * `import('…')`, and in an import or export statement, as in `from '…'`.
 * @type {readonly RegExp[]}
 */
const pathPatterns = [/\bimport\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g, /\bfrom\s+(['"])(\.{1,2}\/[^'"]+)\1/g]

/**
 * List the JavaScript files to check: the root's own, and every one in the checked folders.
 * @returns {Promise<string[]>} Their paths, relative to the root.
 */
async function listFiles() {
  /** The root's own files, and every file in the checked folders. */
  const rootFiles = (await fs.readdir(root)).filter(name => name.endsWith('.js'))
  const nested = await Promise.all(folders.map(async folder => (await fs.readdir(path.join(root, folder), { recursive: true })).map(name => path.join(folder, name))))

  return [...rootFiles, ...nested.flat().filter(name => /\.[cm]?js$/.test(name))].sort()
}

/**
 * Tell whether a path names a file.
 * @param {string} filePath - The path.
 * @returns {Promise<boolean>} True when a file is there.
 */
async function isFile(filePath) {
  try {
    return (await fs.stat(filePath)).isFile()
  } catch {
    return false
  }
}

test('finds the files to check', async () => {
  /** The files found. */
  const files = await listFiles()

  assert.ok(files.includes(path.join('src', 'extension.js')))
  assert.ok(files.includes(path.join('test', 'imports.test.js')))
})

test('names an existing file with every relative module path, including those in JSDoc types', async () => {
  /** Each path that names no file, with where it's written. */
  const missing = []

  for (const file of await listFiles()) {
    /** The file's text, split into lines. */
    const lines = (await fs.readFile(path.join(root, file), 'utf8')).split('\n')

    for (const [index, line] of lines.entries()) {
      for (const pattern of pathPatterns) {
        for (const match of line.matchAll(pattern)) {
          if (!await isFile(path.resolve(root, path.dirname(file), match[2]))) missing.push(`${file}:${index + 1}: ${match[2]}`)
        }
      }
    }
  }

  assert.deepEqual(missing, [])
})
