# Second review follow-ups

## Context

The first review's 13 steps and the context idle cut-off are on the `review-follow-ups` branch. A second review of the workspace found no serious correctness bugs. It did find three small bugs, gaps in unit test coverage for the code that talks to VS Code, some cleanup, and two feature ideas.

This plan lists that work in the recommended order. Phase 1 can ship as one commit, and then the branch is merged. Each later item is its own commit, on a new branch.

A third pass checked this plan against the code and corrected steps 4, 5, 6, 8 and 9. It also added step 4a, merging the branch. Steps 3a (the usage resets layout) and 3b (the **Refresh** link) were added at the user's request.

Every commit follows `AGENTS.md`:

- `npm run lint` and `npm test` pass (`npx eslint --fix .` fixes most spacing problems);
- every `.js` file follows the JSDoc and spacing rules;
- the subject is a plain, sentence-case imperative, with no attribution lines;
- `CHANGELOG.md` and `README.md` are updated when users would notice the change.

**Changelog policy.** Hiding until reset, the idle cut-off and the Codex live status haven't been released yet. A fix to one of them edits that feature's existing `Added` bullet under `Unreleased`, not a new `Fixed` entry.

---

## Phase 1: Quick fixes (one commit)

### 1. Keep **Show again** in a hidden item's hover

**Problem.** If a hidden item's 5-hour reading disappears, the hover's 5-hour section returns `statusSection(label, null, 'Not reported yet', null)` early, with no link ([src/view/tooltip/sections.js:68](../../../src/view/tooltip/sections.js#L68)). The item stays hidden until its stored reset time, and the only way back is **Statumo: Show Hidden Usage**.

**Fix.**

- Give `statusSection` in [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) the same optional `link` parameter `tooltipSection` already has, joined to the note with a dimmed ` · `.
- In `limitSection`, pass `collapseLink(limit, collapse, now)` to the not-reported section. `collapseLink` already returns **Show again** whenever `collapse.collapsedUntil` is set, and returns nothing for a missing reading otherwise, because `canCollapse(null)` is false.

**Test.** In [test/view/tooltip.test.js](../../../test/view/tooltip.test.js), a hidden item with `fiveHour: null` has the **Show again** link with the `expandItem` arguments.

### 2. Read an idle chat aloud as "no recent chat"

**Problem.** Once the idle cut-off hides a chat's context, the screen reader label still says "no context yet" ([src/view/item-view.js:101](../../../src/view/item-view.js#L101)), as if no chat had ever reported.

**Fix.** In `buildItemView`, say `no recent chat` when `isContextStale(usage.session, now, settings.contextIdleHours)` is true, and keep `no context yet` otherwise. `isContextStale` is in [src/usage/levels.js](../../../src/usage/levels.js).

**Test.** Extend the idle cut-off test in [test/view/item-view.test.js](../../../test/view/item-view.test.js) to check the label after the cut-off.

### 3. Rejoin the changelog's `Added` list

**Problem.** A blank line in the middle of `Unreleased` → `Added` ([CHANGELOG.md:15](../../../CHANGELOG.md#L15)) splits the list in two when rendered.

**Fix.** Delete the blank line.

### 3a. Tighten the **Usage Resets** section

**Problem.** In the Codex hover, `resetSection` ([src/view/tooltip/sections.js:90](../../../src/view/tooltip/sections.js#L90)) puts **Use reset** across from the **Usage Resets** label, and the `Next: …` line on its own row under the count. The next reset's title from Codex, such as `Full reset (Weekly + 5 hr)`, makes that line long.

**Fix.**

- Move the `Next: …` detail across from the label, as the section's dimmed note (`dimNote(detail)`), where **Use reset** is now.
- Put **Use reset** right of the `x available` count, on the same line, after a dimmed ` · `. Add it inside the count's `<h2>`, or give `countAmount` in [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) an optional `link` parameter, so it sits on the count's baseline. Keep it at normal text size, not the count's `<small><small>` word.
- Drop a trailing parenthesized part from the title in the hover only, so `Full reset (Weekly + 5 hr)` shows as `Full reset`. Strip `/\s*\([^)]*\)$/`, and keep the full title when nothing is left. The confirmation dialog in [src/codex-resets.js](../../../src/codex-resets.js) keeps the full title, since it names exactly what's used.
- With no resets left, the count shows with no link, as now. With no details (`credits: null`), the label has no note.

**Test.** Update the resets test in [test/view/tooltip.test.js](../../../test/view/tooltip.test.js):

- the note cell holds `Next: Full reset, expires Dec 2`, with no `(Weekly + 5 hr)`;
- the **Use reset** link follows the `2 available` count, and is no longer in the `align="right"` cell;
- a title that's only parentheses, or has none, shows unchanged.

**README.** Check that the hover paragraph still describes the section correctly.

### 3b. Label the title's refresh link **Refresh**

**Problem.** The link at the right of each hover's title is a bare `refresh` codicon ([src/view/tooltip/index.js:42](../../../src/view/tooltip/index.js#L42)), which reads less clearly than the hover's other links, which are all text.

**Fix.**

- In `buildTooltip`, build the link with `commandLink(refreshCommand, 'Refresh')` in place of `commandIconLink(…)`. Keep the `Fetch ${name} usage now` hover title: give `commandLink` in [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) an optional `title` parameter, escaped like `commandIconLink`'s.
- `commandIconLink` then has no callers, so delete it and drop it from the export list (step 4's export trim).
- Update the JSDoc in [src/view/tooltip/index.js](../../../src/view/tooltip/index.js) that says "refresh icon".

**Test.** Update the title test in [test/view/tooltip.test.js:250](../../../test/view/tooltip.test.js#L250) to expect `<a href="command:statumo.fetchClaudeUsage" title="Fetch Claude Code usage now">Refresh</a>` in the right-aligned cell, and no `codicon-refresh`.

**README.** Lines 46, 85, 86 and 107 say "refresh icon": change them to the **Refresh** link.

### 4. Trim unused exports

Export only what other modules use:

| File | Remove from `export` | Notes |
| --- | --- | --- |
| [scripts/icons/shapes.js](../../../scripts/icons/shapes.js) | `rect` | Nothing uses it, inside the file or out, so delete the function too. |
| [scripts/terminal-progress.js](../../../scripts/terminal-progress.js) | `withTerminalProgress` | Delete it, or use it in `build-icons.js` and keep it. |
| [src/providers/codex/live.js](../../../src/providers/codex/live.js) | `toLiveLimits`, `toResetCredits` | Used only inside the file. |
| [src/usage/levels.js](../../../src/usage/levels.js) | `percentLeft` | Used only inside the file. |
| [src/view/format.js](../../../src/view/format.js) | `formatDuration` | Used only inside the file. |
| [src/view/tooltip/sections.js](../../../src/view/tooltip/sections.js) | `planLabel` | Used only inside the file. |
| [src/files/paths.js](../../../src/files/paths.js) | `expandHome` | Used only inside the file. |

Before removing each export, check it with `git grep -w <name> -- src scripts test test-host claude-mod`. `deactivate` in `src/extension.js` stays, because VS Code calls it.

**Commit message:** `Keep Show again in a hidden item's hover, read an idle chat aloud correctly, tighten the usage resets section, label the refresh link, and trim unused exports`

**Changelog.** Edit the `Added` bullets for hiding until reset and for the idle cut-off if they need it. The usage resets section is unreleased too, so edit its `Added` bullet ([CHANGELOG.md:16](../../../CHANGELOG.md#L16)) rather than adding a `Changed` entry. Likewise, edit the refresh icon's `Added` bullet ([CHANGELOG.md:19](../../../CHANGELOG.md#L19)) to say a **Refresh** link.

### 4a. Merge the branch

`review-follow-ups` holds 16 commits from the first review, plus this plan and phase 1. None are pushed.

1. With the user's go-ahead, push the branch and open a pull request against `main`.
2. Watch the first CI run (step 7), and fix what it shows on the branch.
3. Merge once CI passes.
4. Start phases 2–4 on new branches from `main`.

---

## Phase 2: Unit tests for the VS Code-facing code

### 5. Fake `vscode` for unit tests

These modules import `vscode`, so only the extension host smoke test reaches them today:

- [src/codex-resets.js](../../../src/codex-resets.js)
- [src/mod/prompt.js](../../../src/mod/prompt.js)
- [src/view/status-item.js](../../../src/view/status-item.js)
- [src/settings.js](../../../src/settings.js)
- [src/claude-cli.js](../../../src/claude-cli.js)
- [src/claude-usage.js](../../../src/claude-usage.js)

**Approach.**

- Add `test/support/fake-vscode.js` with only what these modules use:
  - `window`: `createStatusBarItem`, `showWarningMessage`, `showInformationMessage`, `showErrorMessage` and `withProgress`;
  - `workspace.getConfiguration`;
  - `extensions.getExtension`;
  - `ThemeColor`, `MarkdownString`, `StatusBarAlignment` and `ProgressLocation`.
- Each fake records its calls, and each dialog answers from a queue the test sets. Export a `reset()` that clears both between tests.
- Map the `vscode` import to the fake with a resolve hook. `node:test`'s `mock.module` doesn't work here: `vscode` isn't installed outside VS Code, so it fails with `ERR_MODULE_NOT_FOUND` even with `--experimental-test-module-mocks`. A hook registered with `registerHooks` from `node:module` does work (tested on Node 26 with `src/settings.js`):
  - Add `test/support/vscode-hooks.js`, which calls `registerHooks` with a `resolve` hook that answers `vscode` with the fake's URL and passes every other specifier on.
  - Change the `test` script to `node --import ./test/support/vscode-hooks.js --test "test/**/*.test.js"`.
  - `registerHooks` needs Node 22.15 or later. Pin `node-version: 22.15` or later in [.github/workflows/ci.yml](../../../.github/workflows/ci.yml).
- Existing tests that never import `vscode` don't change.

**Tests to add.**

- **`codex-resets.js`:**
  - Cancelling the confirmation sends no consume request.
  - A failed read shows "Couldn't read Codex usage resets" and never asks to confirm.
  - A count-only read is retried up to `detailReadAttempts` times.
  - The consume request uses the same Codex home as the read.
- **`status-item.js`:**
  - Rendering the same view twice assigns nothing the second time.
  - `isAnimating()` is true only while the item is shown and working.
  - A hidden item shows only its logo.
- **`settings.js`:**
  - A negative `contextIdleHours` becomes 0.
  - A `codex.homeDirectory` starting with `~` expands to the home folder.
  - The Claude profile follows the table in `src/providers/claude/profile.js`.
- **`mod/prompt.js`:**
  - **Don't Ask Again** stores the flag.
  - Another window's offer within a day skips this one.
  - A stale marketplace is pointed at the new copy without asking.

**Commit message:** `Add unit tests for the reset command, status item, settings, and mod prompt`

### 6. Cover the hover commands in the smoke test

In [test-host/suite.js](../../../test-host/suite.js), add three checks:

- Run `statumo.collapseItem` with `'codex'` and a reset time an hour away, and check that the global state records it.
- Run `statumo.expandItem` with `'codex'`, and check that the state is cleared.
- Run `statumo.showCollapsedItems` after hiding both tools, and check that both are cleared.

Stub `showInformationMessage` to answer `undefined`, as the test does for `showWarningMessage`.

To read the state, have `activate` in [src/extension.js](../../../src/extension.js) return a small test API, `{ collapsedUntil }`, only when `context.extensionMode === vscode.ExtensionMode.Test`. In any other mode it returns `undefined`, so other extensions see nothing. The suite reads the API from `extension.exports`.

Don't use a test-only command: every id in `commandIds` must be contributed in `package.json`, which [test/commands.test.js](../../../test/commands.test.js) checks. Don't read VS Code's `state.vscdb` database either, since its format isn't public.

**Commit message:** `Check hiding and showing usage in the extension host smoke test`

### 7. Confirm CI on GitHub

Push the branch and watch the first run of [.github/workflows/ci.yml](../../../.github/workflows/ci.yml). The smoke test passes on macOS. On Linux it relies on VS Code loading the fake `openai.chatgpt` and `anthropic.claude-code` extensions from the temporary extensions folder, and on the fake Codex program being in `bin/linux-x86_64/`. Fix whatever the first run shows. Get the user's go-ahead before pushing.

---

## Phase 3: Structure and packaging

### 8. Group the VS Code glue in one folder (optional)

Moving `src/settings.js` costs more than it gains. About ten JSDoc type references point at it, such as `import('../settings.js').Settings`. Lint checks only their syntax, not whether the path exists, so a missed one would break silently. Leave `settings.js`, `src/extension.js` (which `package.json`'s `main` points at) and `src/commands.js` where they are.

If the top level still feels crowded, move only these into `src/host/`:

- `src/claude-cli.js`
- `src/claude-usage.js`
- `src/codex-resets.js`
- `src/collapsed-items.js`

Update their imports, the tests' import paths, and every JSDoc `import('…')` path that names them. Before committing, run `git grep -n "import('" -- src test` and check each remaining path resolves. Keep `src/mod/` as it is. Behavior doesn't change, so there's no changelog entry.

**Commit message:** `Move the VS Code glue for each tool into src/host/`

### 9. Add `repository` and `bugs` to `package.json`

- Add `repository` (`{ "type": "git", "url": "https://github.com/CassidyDC/vscode-statumo.git" }`), `bugs` and `homepage`.
- Remove `--allow-missing-repository` from the `package` and `install:local` scripts.
- Decide whether to keep `--no-rewrite-relative-links`. It leaves the README's screenshots as relative paths:
  - VS Code's extension page for an installed extension shows them, since they're read from the package;
  - the Marketplace's web page can't resolve them, so they show as broken images.

  With `repository` set, dropping the flag makes `vsce` rewrite them to GitHub URLs, as long as the images are on `main`. Recommended: drop the flag before the first Marketplace release.
- Run `npm run package`, then check the README's images in VS Code's extension page and in the packaged `extension/README.md`.

**Commit message:** `Name the repository in the extension manifest`

### 10. Avoid duplicate CI runs

Limit the workflow's `push` trigger to `main` (`push: { branches: [main] }`), and keep `pull_request` as it is.

**Commit message:** `Run CI on pushes to main and on pull requests`

---

## Phase 4: Features (ask before starting)

### 11. Hide until the weekly reset

A weekly limit at 100% blocks for days. Offer **Hide until reset** in the weekly section too, storing the later of the two reset times:

- [src/usage/collapse.js](../../../src/usage/collapse.js): `canCollapse` and `isStillCollapsed` take the window that's full.
- [src/collapsed-items.js](../../../src/collapsed-items.js): store `{ resetsAt, window }`.
- [src/view/tooltip/sections.js](../../../src/view/tooltip/sections.js): `limitSection` passes the link for `sevenDay` as well as `fiveHour`.
- README: update the hover paragraph. Changelog: edit the hiding until reset bullet.

Decide with the user whether the weekly Fable limit counts. It blocks only one model, so it probably shouldn't.

### 12. Check that hiding reaches other open windows

Hiding until reset is stored in VS Code's global state, which every window shares. Open two windows, hide an item in one, and check whether the other updates within one refresh (3 seconds) without being refocused. If it doesn't, read the state through a file in the extension's global storage folder instead, or watch for the change. Write down the outcome in the README's hover paragraph.

### 13. Keep one Codex app server running

Today Statumo starts a new `codex app-server` for every read: every 5 minutes, on focus after a minute, and up to 3 times per reset ([src/providers/codex/app-server.js](../../../src/providers/codex/app-server.js)). The protocol has an `account/rateLimits/updated` notification, so one long-lived server could push changes as they happen. Before deciding:

- measure how long one start takes, and how much CPU it uses;
- check that `account/rateLimits/updated` arrives on its own, with no request;
- decide when to stop the server: when the window loses focus, or after a few idle minutes.

The app server's account methods aren't a public API, so a Codex update can change them. Do this only if spawning a server per read turns out to be a real cost.

---

## Verification

- After each commit: `npm run lint` and `npm test`.
- After phase 2: `npm run test:extension` passes locally, and nothing under the real `~/.claude` or `~/.codex` changes.
- After phase 3: `npm run package` builds a VSIX that contains `extension/src/extension.js`, the icon `.woff` and `extension/claude-mod/`, and `npm run install:local` still activates.
- Manual check with `npm run install:local`:
  - Hide an item, then remove its 5-hour reading (for example, by turning on a fresh Codex home): the hover still offers **Show again**.
  - With a screen reader, an idle chat's item is read with "no recent chat".
  - The Codex hover's **Usage Resets** section shows `Next: Full reset, expires …` across from its label, and **Use reset** right of the count.
  - Each hover's title has a **Refresh** link in place of the icon, and it still fetches that tool's usage.
