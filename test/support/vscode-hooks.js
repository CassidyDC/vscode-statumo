/**
 * Module hooks for unit tests.
 * @file Load the fake VS Code API wherever a module imports `vscode`, which only exists inside VS Code.
 */

import { registerHooks } from 'node:module'

/**
 * The fake VS Code API's URL.
 * @type {string}
 */
const fakeVscodeUrl = new URL('./fake-vscode.js', import.meta.url).href

registerHooks({
  /**
   * Resolve `vscode` to the fake, and every other specifier as usual.
   * @param {string} specifier - What the module imports.
   * @param {object} context - Where it's imported from.
   * @param {(specifier: string, context: object) => object} nextResolve - Resolves it as usual.
   * @returns {object} The resolved module.
   */
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vscode') return { url: fakeVscodeUrl, shortCircuit: true }

    return nextResolve(specifier, context)
  },
})
