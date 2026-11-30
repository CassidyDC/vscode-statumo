# Second review follow-ups

## Context

The first review's 13 steps and the context idle cut-off are on the `review-follow-ups` branch. A second review of the workspace found no serious correctness bugs. It did find three small bugs, gaps in unit test coverage for the code that talks to VS Code, some cleanup, and two feature ideas.

This plan lists that work in the recommended order. Phase 1 lands as five commits on `review-follow-ups`, and then the branch is merged. Each later item is its own commit, on a new branch.

The plan was checked against the code over several passes. Steps 3–5 were added at the user's request.

Every commit follows `AGENTS.md`:

- `npm run lint` and `npm test` pass (`npx eslint --fix .` fixes most spacing problems);
- every `.js` file follows the JSDoc and spacing rules;
- the subject is a plain, sentence-case imperative, with no attribution lines;
- `CHANGELOG.md` and `README.md` are updated when users would notice the change.

**Changelog policy.** Hiding until reset, the idle cut-off, the Codex live status, the Codex usage resets and the hover's refresh link haven't been released yet. A change to one of them edits that feature's existing `Added` bullet under `Unreleased`, not a new `Changed` or `Fixed` entry. Find bullets by their text, since step 2 shifts the line numbers.

---

## Phase 1: Fixes, hover layout and hiding (five commits, then merge)

### Commit 1: fixes

#### 1. Read an idle chat aloud as "no recent chat"

**Problem.** Once the idle cut-off hides a chat's context, the screen reader label still says "no context yet" ([src/view/item-view.js:101](../../../src/view/item-view.js#L101)), as if no chat had ever reported.

**Fix.** In `buildItemView`, say `no recent chat` when `isContextStale(usage.session, now, settings.contextIdleHours)` is true, and keep `no context yet` otherwise. `isContextStale` is in [src/usage/levels.js](../../../src/usage/levels.js).

**Test.** Extend the idle cut-off test in [test/view/item-view.test.js](../../../test/view/item-view.test.js) to check the label after the cut-off.

#### 2. Rejoin the changelog's `Added` list

**Problem.** A blank line in the middle of `Unreleased` → `Added` ([CHANGELOG.md:15](../../../CHANGELOG.md#L15)) splits the list in two when rendered.

**Fix.** Delete the blank line.

**Commit message:** `Read an idle chat aloud as no recent chat, and rejoin the changelog's added list`

**Changelog.** Edit the idle cut-off bullet if it needs it.

### Commit 2: hover layout

#### 3. Tighten the **Usage Resets** section

**Problem.** In the Codex hover, `resetSection` ([src/view/tooltip/sections.js:90](../../../src/view/tooltip/sections.js#L90)) puts **Use reset** across from the **Usage Resets** label, and the `Next: …` line on its own row under the count. The next reset's title from Codex, such as `Full reset (Weekly + 5 hr)`, makes that line long.

**Fix.**

- Move the `Next: …` detail across from the label, where **Use reset** is now. Build the section with `tooltipSection(label, detail, countAmount(…), null)` in place of `actionSection`: `tooltipSection` already dims and escapes the note across from the label. (`dimNote` isn't exported from `html.js`, so `sections.js` can't call it.) `actionSection` then has no callers; step 6 removes it.
- Put **Use reset** right of the `x available` count, on the same line, after a dimmed ` · `. Give `countAmount` in [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) an optional `link` parameter that adds them inside the count's `<h2>`, so they share its baseline.
- Make the link the same size as the hover's other links, such as **Hide until reset**. Inside the `<h2>` it would take the heading's size, so wrap it in `<small>` tags (the sanitizer allows them), and check the size in a real hover with `npm run install:local`. Add or remove a `<small>` until it matches.
- Drop a trailing parenthesized part from the title in the hover only, so `Full reset (Weekly + 5 hr)` shows as `Full reset`. Strip `/\s*\([^)]*\)$/`, and keep the full title when nothing is left. The confirmation dialog in [src/codex-resets.js](../../../src/codex-resets.js) keeps the full title, since it names exactly what's used.
- With no resets left, the count shows with no link, as now. With no details (`credits: null`), the label has no note.

**Test.** Update the resets test in [test/view/tooltip.test.js](../../../test/view/tooltip.test.js):

- the note cell holds `Next: Full reset, expires Dec 2`, with no `(Weekly + 5 hr)`;
- the **Use reset** link follows the `2 available` count inside its `<h2>`, and is no longer in the `align="right"` cell;
- a title that's only parentheses, or has none, shows unchanged.

**README.** Check that the hover paragraph still describes the section correctly.

#### 4. Label the title's refresh link **Refresh**

**Problem.** The link at the right of each hover's title is a bare `refresh` codicon ([src/view/tooltip/index.js:42](../../../src/view/tooltip/index.js#L42)), which reads less clearly than the hover's other links, which are all text.

**Fix.**

- In `buildTooltip`, build the link with `commandLink(refreshCommand, 'Refresh')` in place of `commandIconLink(…)`. Keep the `Fetch ${name} usage now` hover title: give `commandLink` in [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) an optional `title` parameter, escaped like `commandIconLink`'s.
- `commandIconLink` then has no callers. Step 6 removes it.
- Update the JSDoc in [src/view/tooltip/index.js](../../../src/view/tooltip/index.js) that says "refresh icon".

**Test.** In [test/view/tooltip.test.js](../../../test/view/tooltip.test.js), rename the test "puts a refresh icon at the right of the title when the tool has a refresh command" to "puts a Refresh link at the right of the title when the tool has a refresh command", and have it expect `<a href="command:statumo.fetchClaudeUsage" title="Fetch Claude Code usage now">Refresh</a>` in the right-aligned cell, and no `codicon-refresh`.

**README.** Lines 46, 85, 86 and 107 say "refresh icon": change them to the **Refresh** link.

**Commit message:** `Show the next usage reset beside its heading, and label the hover's refresh link`

**Changelog.** Edit the usage resets bullet (it starts "Show Codex usage resets") and the refresh icon bullet (it starts "Add a refresh icon") to match.

### Commit 3: hiding

#### 5. Move **Hide until reset** to the title, for either limit

**Problem.**

- **Hide until reset** sits in the 5-hour section and only looks at the 5-hour limit ([src/view/tooltip/sections.js:41-51](../../../src/view/tooltip/sections.js#L41-L51)). A full weekly limit blocks for days but can't be hidden.
- If a hidden item's 5-hour reading disappears, the 5-hour section returns `statusSection(label, null, 'Not reported yet', null)` early, with no link ([src/view/tooltip/sections.js:68](../../../src/view/tooltip/sections.js#L68)). The item stays hidden until its stored reset time, and the only way back is **Statumo: Show Hidden Usage**.

**Behavior.**

- The title's right cell shows the hide link, then the **Refresh** link from step 4, separated by a dimmed ` · `: `Hide until reset · Refresh`. While the item is hidden it shows `Show again · Refresh`. With no refresh command, only the hide link shows. With neither, the title has no right cell, as now.
- There is one **Hide until reset** link. It shows when the 5-hour or weekly limit is fully used, current and has a reset time. It hides the item until the later reset of the full limits: the weekly reset when both are full, otherwise the reset of whichever one is full.
- The weekly Fable limit doesn't count: it blocks only one model, so Claude Code is still usable.
- The item comes back at the stored reset time, or sooner once the stored limit's current reading drops below 100%, such as after a Codex usage reset. While the weekly limit stays full, the 5-hour limit resetting doesn't bring it back.
- **Show again** in the title shows whenever the item is hidden, whatever the readings say, which fixes the missing-reading case.
- The confirmation message and the hidden item's screen reader label name the limit and the day: "Codex usage is hidden until its weekly limit resets Dec 4 at 3:00 PM", or "… its 5-hour limit resets today at 3:00 PM". Format the time with `formatReset(until, now, { timeFormat })`, which names the day as `today`, `tomorrow` or a short date.

**Fix.**

- [src/usage/collapse.js](../../../src/usage/collapse.js):
  - Keep `canCollapse(reading, now)` for one reading.
  - Add `collapseTarget(limits, now)`, which returns `{ window, resetsAt }` for the full `fiveHour` or `sevenDay` reading with the later `resetsAt`, or null when neither is full.
  - `isStillCollapsed(entry, limits, now)` reads `limits[entry.window ?? 'fiveHour']`, so an entry stored before this change still works.
- [src/collapsed-items.js](../../../src/collapsed-items.js):
  - `collapse(toolId, resetsAt, window)` stores `{ resetsAt, window }`, and rejects a `window` other than `fiveHour` or `sevenDay`.
  - Rename `collapsedUntil` to `collapsedState`. It passes `usage?.limits ?? {}` to `isStillCollapsed`, and returns `{ until: Date, window }`, or null when the item isn't hidden.
- Pass that state, not just the date, to everything that draws the item. Rename the `collapsedUntil` option to `collapsed` in:
  - [src/refresh.js](../../../src/refresh.js): `startRefreshLoop`'s option and the `item.render` call;
  - [src/view/status-item.js](../../../src/view/status-item.js): `render`;
  - [src/view/item-view.js](../../../src/view/item-view.js): `buildItemView`. Its hidden label ([line 88](../../../src/view/item-view.js#L88)) uses `windowNames[collapsed.window]` and `formatReset`, as above;
  - [src/view/tooltip/index.js](../../../src/view/tooltip/index.js): the `CollapseState` typedef becomes `{ toolId, collapsed }`.
- [src/extension.js](../../../src/extension.js):
  - `collapseItem(toolId, resetsAt, window)` passes the window on, and its message names the limit and day, as above.
  - The refresh loop's options ([line 96](../../../src/extension.js#L96)) pass `collapsedState: collapsed.collapsedState` in place of `collapsedUntil: collapsed.collapsedUntil`, with the option renamed in `startRefreshLoop` to match.
  - Update the comments at lines 74 and 100–102 that say "5-hour".
- [src/view/tooltip/sections.js](../../../src/view/tooltip/sections.js): `collapseLink(limits, collapse, now)` uses `collapseTarget`, and its `collapseItem` arguments become `[toolId, resetsAt, window]`. Remove the link from `limitSection` and its `collapse` parameter, and export `collapseLink`.
- [src/view/tooltip/html.js](../../../src/view/tooltip/html.js): `limitSection`'s 5-hour section was the only caller that passed `tooltipSection` a link, so remove its `link` parameter and the ` · ` joining of the note and link.
- [src/view/tooltip/index.js](../../../src/view/tooltip/index.js): `buildTooltip` joins `collapseLink(usage.limits, collapse, now)` and the refresh link with `dim(' · ')`, dropping the missing ones, and passes the result to `tooltipTitle`. Update the JSDoc.
- Before committing, run `git grep -n "5-hour\|collapsedUntil" -- src test README.md` and check every remaining hit is still true. `package.json`'s "5-hour" text is only the ring icons' descriptions, so it doesn't need checking.

**Tests.**

- [test/usage/collapse.test.js](../../../test/usage/collapse.test.js):
  - `collapseTarget` picks the 5-hour reset when only it is full, and the weekly reset when only it is full or when both are. It ignores a full Fable limit, and returns null for stale or missing readings.
  - `isStillCollapsed` keeps a weekly entry hidden after the 5-hour reset, expands it when the weekly reading drops below 100%, and treats an entry with no `window` as `fiveHour`.
  - The store rejects an unknown window, and `collapsedState` returns the window it stored.
- [test/view/tooltip.test.js](../../../test/view/tooltip.test.js): the title cell holds `Hide until reset · Refresh` with the right `collapseItem` arguments, and holds `Show again · Refresh` when hidden, even with `fiveHour: null`. The 5-hour section no longer has a link. Rename the existing test "offers to hide a fully used item until its 5-hour reset, and to show a hidden one again" to "offers to hide a fully used item until its limit resets, and to show a hidden one again", and update it.
- [test/view/item-view.test.js](../../../test/view/item-view.test.js): a hidden item's label names the weekly limit and its day.
- [test/refresh.test.js](../../../test/refresh.test.js): rename the `collapsedUntil` option and its expected draws.

**README.** Rewrite the hover paragraph ([README.md:20](../../../README.md#L20)): the link is at the right of the title, and either limit being full offers it, hiding until the later reset. Say the weekly Fable limit doesn't count. Also change **Statumo: Show Hidden Usage** ([README.md:88](../../../README.md#L88)) from "hidden until its 5-hour reset" to "hidden until its limit resets".

**Commit message:** `Hide usage from the hover's title until either full limit resets`

**Changelog.** Edit the hiding until reset bullet (it starts "Add **Hide until reset**") the same way.

### Commit 4: cleanup

#### 6. Trim unused exports

Export only what other modules use:

| File | Remove from `export` | Notes |
| --- | --- | --- |
| [scripts/icons/shapes.js](../../../scripts/icons/shapes.js) | `rect` | Nothing uses it, inside the file or out, so delete the function too. |
| [scripts/terminal-progress.js](../../../scripts/terminal-progress.js) | `withTerminalProgress` | Delete it, or use it in `build-icons.js` and keep it. |
| [src/providers/codex/live.js](../../../src/providers/codex/live.js) | `toLiveLimits`, `toResetCredits` | Used only inside the file. |
| [src/usage/levels.js](../../../src/usage/levels.js) | `percentLeft` | Used only inside the file. |
| [src/view/format.js](../../../src/view/format.js) | `formatDuration` | Used only inside the file. |
| [src/view/tooltip/html.js](../../../src/view/tooltip/html.js) | `actionSection`, `commandIconLink` | Unused since steps 3 and 4, so delete the functions too. |
| [src/view/tooltip/sections.js](../../../src/view/tooltip/sections.js) | `planLabel` | Used only inside the file. |
| [src/files/paths.js](../../../src/files/paths.js) | `expandHome` | Used only inside the file. |

Before removing each export, check it with `git grep -w <name> -- src scripts test test-host claude-mod`. `deactivate` in `src/extension.js` stays, because VS Code calls it. `canCollapse` stays exported, because its tests use it.

**Commit message:** `Trim unused exports`

### 7. Run CI on pushes to main and on pull requests

[.github/workflows/ci.yml](../../../.github/workflows/ci.yml) runs on every push and on every pull request, so each commit on a pull request's branch runs twice. Do this before step 8's first push.

Limit the `push` trigger to `main` (`push: { branches: [main] }`), and keep `pull_request` as it is.

**Commit message:** `Run CI on pushes to main and on pull requests`

### 8. Merge the branch

`review-follow-ups` holds 16 commits from the first review, plus this plan and steps 1–7. None are pushed.

1. Run the manual checks under **Verification** with `npm run install:local`, and fix anything they show.
2. With the user's go-ahead, push the branch and open a pull request against `main`. CI runs once, for the pull request.
3. Watch the first CI run. The smoke test passes on macOS. On Linux it relies on:
   - VS Code loading the fake `openai.chatgpt` and `anthropic.claude-code` extensions from the temporary extensions folder;
   - the fake Codex program being in `bin/linux-x86_64/`.

   Fix whatever the run shows, on the branch.
4. Merge once CI passes.
5. Start phases 2–4 on new branches from `main`.

---

## Phase 2: Unit tests for the VS Code-facing code

### 9. Fake `vscode` for unit tests

These modules import `vscode`, so only the extension host smoke test reaches them today:

- [src/codex-resets.js](../../../src/codex-resets.js)
- [src/mod/prompt.js](../../../src/mod/prompt.js)
- [src/view/status-item.js](../../../src/view/status-item.js)
- [src/settings.js](../../../src/settings.js)
- [src/claude-cli.js](../../../src/claude-cli.js)
- [src/claude-usage.js](../../../src/claude-usage.js)

**Approach.**

- Add `test/support/fake-vscode.js` with only what these modules use:
  - `window`: `createStatusBarItem`, `showWarningMessage`, `showInformationMessage`, `showErrorMessage`, `withProgress`, and `state.focused`, which [src/claude-usage.js](../../../src/claude-usage.js) reads and tests can set;
  - `workspace.getConfiguration`;
  - `extensions.getExtension`;
  - `ThemeColor`, `MarkdownString`, `StatusBarAlignment` and `ProgressLocation`.
- The fake status bar item's properties (`text`, `tooltip`, `color`, `backgroundColor`, `accessibilityInformation` and any others `status-item.js` sets) are setters that log each assignment, so a test can see when nothing was assigned.
- Each fake records its calls, and each dialog answers from a queue the test sets. Export a `reset()` that clears both between tests.
- Add a `fakeContext({ extensionPath })` helper for [src/mod/prompt.js](../../../src/mod/prompt.js), which takes VS Code's extension context. It has the `extensionPath` the module reads, and a `globalState` with `get` and `update` that keeps values in a `Map`, so tests can check what was stored.
- Never run the real `codex` or `claude` programs:
  - `codex-resets.js` finds `codex` in the Codex extension's `bin/<platform>/` folder and starts `codex app-server`. `mod/prompt.js` and `claude-cli.js` find `claude` in the Claude Code extension's `resources/native-binary/` folder, or on `PATH`, and run `claude plugin …`.
  - [test-host/run.js](../../../test-host/run.js) already writes fake programs and fake extension folders (`writeFakeClaude`, `writeFakeCodex`, `writeFakeExtension`, and the fake Codex's `rateLimitsAnswer`). Move those helpers into `test/support/fake-programs.js`, and have `test-host/run.js` import them from there.
  - Each unit test writes its fakes to a temporary folder, and the fake `vscode.extensions.getExtension` returns that folder as the extension's `extensionPath`. Tests that need `claude` to be missing set `PATH` to an empty temporary folder, and restore it afterwards.
- Map the `vscode` import to the fake with a resolve hook. `node:test`'s `mock.module` doesn't work here: `vscode` isn't installed outside VS Code, so it fails with `ERR_MODULE_NOT_FOUND` even with `--experimental-test-module-mocks`. A hook registered with `registerHooks` from `node:module` does work (tested on Node 26 with `src/settings.js`):
  - Add `test/support/vscode-hooks.js`, which calls `registerHooks` with a `resolve` hook that answers `vscode` with the fake's URL and passes every other specifier on.
  - Change the `test` script to `node --import ./test/support/vscode-hooks.js --test "test/**/*.test.js"`.
  - `node --test` runs each test file in its own child process, and the hook has so far been tried on one file only, on Node 26. Before committing, run the full suite on the oldest Node that CI could use: `npx -y node@22.15 --import ./test/support/vscode-hooks.js --test "test/**/*.test.js"`. If the child processes don't get the hook, set it with `NODE_OPTIONS=--import=./test/support/vscode-hooks.js` in the `test` script instead.
  - `registerHooks` needs Node 22.15 or later. CI's `node-version: 22` ([.github/workflows/ci.yml](../../../.github/workflows/ci.yml)) already installs the latest 22.x release, so leave it. Don't write `22.15`, which would lock CI to an older release. Add `"node": ">=22.15"` to `engines` in `package.json`, so running the tests on an older Node gives a clear warning.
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
  - A hidden item (`collapsed` set) shows only its logo.
- **`claude-cli.js`:**
  - `locateClaudeCli` returns the Claude Code extension's bundled command line when it's there.
  - With no extension and no `claude` on `PATH`, it returns null.
- **`claude-usage.js`:**
  - `fetchIfDue` does nothing while the window isn't focused (`state.focused` false).
  - A failed `fetchNow` shows "Couldn’t have Claude Code fetch its usage".
- **`settings.js`:**
  - A negative `contextIdleHours` becomes 0.
  - A `codex.homeDirectory` starting with `~` expands to the home folder.
  - The Claude profile follows the table in `src/providers/claude/profile.js`.
- **`mod/prompt.js`:**
  - **Don't Ask Again** stores the flag.
  - Another window's offer within a day skips this one.
  - A stale marketplace is pointed at the new copy without asking.

**Commit message:** `Add unit tests for the reset command, status item, settings, Claude Code fetches, and mod prompt`

### 10. Cover the hover commands in the smoke test

In [test-host/suite.js](../../../test-host/suite.js), add four checks, in this order, after the existing **Use reset** check ([test-host/suite.js:57](../../../test-host/suite.js#L57)). That check reads Codex's live status first, so its 5-hour reading is there for the third check.

1. Run `statumo.collapseItem` with `'codex'`, a reset time an hour away and `'sevenDay'`, and check that the global state records both the time and the window.
2. Run `statumo.expandItem` with `'codex'`, and check that the state is cleared.
3. Run `statumo.collapseItem` with `'codex'`, a reset time an hour away and `'fiveHour'`, run `statumo.refresh`, and check that the state is cleared.
4. Hide both tools until their weekly reset, run `statumo.showCollapsedItems`, and check that both are cleared.

Stub `showInformationMessage` to answer `undefined`, as the test does for `showWarningMessage`.

The fake Codex reports a 5-hour reading at 40% ([test-host/run.js:26](../../../test-host/run.js#L26)) and no weekly reading. So a hide that waits on `fiveHour` is undone by the next refresh, which the third check confirms, while one that waits on `sevenDay` stays. Keep the first and fourth checks on `sevenDay` for that reason. `collapseItem` already refreshes the items before its message ([src/extension.js:111](../../../src/extension.js#L111)), so the third check's hide is cleared before its own `statumo.refresh`. Keep that refresh anyway, so the check doesn't depend on how `collapseItem` works inside.

To read the state, have `activate` in [src/extension.js](../../../src/extension.js) return a small test API, `{ collapsedState }`, only when `context.extensionMode === vscode.ExtensionMode.Test`. In any other mode it returns `undefined`, so other extensions see nothing. The suite reads the API from `extension.exports`, and calls `collapsedState('codex', null, new Date())` with no usage, so it reads only what was stored.

Don't use a test-only command: every id in `commandIds` must be contributed in `package.json`, which [test/commands.test.js](../../../test/commands.test.js) checks. Don't read VS Code's `state.vscdb` database either, since its format isn't public.

**Commit message:** `Check hiding and showing usage in the extension host smoke test`

---

## Phase 3: Structure and packaging

### 11. Group the VS Code glue in one folder (optional)

Moving `src/settings.js` costs more than it gains. Twelve JSDoc type references point at it, such as `import('../settings.js').Settings`. Lint checks only their syntax, not whether the path exists, so a missed one would break silently. Leave `settings.js`, `src/extension.js` (which `package.json`'s `main` points at) and `src/commands.js` where they are.

If the top level still feels crowded, move only these into `src/host/`:

- `src/claude-cli.js`
- `src/claude-usage.js`
- `src/codex-resets.js`
- `src/collapsed-items.js`

Update their imports, the tests' import paths, and every JSDoc `import('…')` path that names them. Before committing, run `git grep -n "import('" -- src test` and check each remaining path resolves. Keep `src/mod/` as it is. Behavior doesn't change, so there's no changelog entry.

**Commit message:** `Move the VS Code glue for each tool into src/host/`

### 12. Add `repository` and `bugs` to `package.json`

- Add these fields:
  - `repository`: `{ "type": "git", "url": "https://github.com/CassidyDC/vscode-statumo.git" }`;
  - `bugs`: `{ "url": "https://github.com/CassidyDC/vscode-statumo/issues" }`;
  - `homepage`: `"https://github.com/CassidyDC/vscode-statumo#readme"`.
- Remove `--allow-missing-repository` from the `package` and `install:local` scripts.
- Decide whether to keep `--no-rewrite-relative-links`. It leaves the README's screenshots as relative paths:
  - VS Code's extension page for an installed extension shows them, since they're read from the package;
  - the Marketplace's web page can't resolve them, so they show as broken images.

  With `repository` set, dropping the flag makes `vsce` rewrite them to GitHub URLs, as long as the images are on `main`. Recommended: drop the flag before the first Marketplace release.
- Run `npm run package`, then check the README's images in VS Code's extension page and in the packaged `extension/README.md`.

**Commit message:** `Name the repository in the extension manifest`

---

## Phase 4: Features (ask before starting)

### 13. Check that hiding reaches other open windows

Hiding until reset is stored in VS Code's global state, which every window shares. A window in the background doesn't refresh on its 3-second timer unless one of its logos is animating, but it refreshes as soon as it gets focus.

Open two windows, hide an item in one, then switch to the other. Check that the item is hidden as soon as that window has focus, and that **Show again** there brings it back in the first window once it's focused again. If a focused window still shows the old state, read the state through a file in the extension's global storage folder instead, or watch for the change. Write down the outcome in the README's hover paragraph.

**Outcome (2026-12-01).** Hiding reaches other windows, and no change is needed. A one-off experiment ran two windows of the downloaded VS Code 1.148 with one user data folder, each running Statumo with its test API:

- Window A hid Codex until its weekly reset while it didn't have focus. Window B's global state had the hide 190–215 ms later.
- **Show again** in window B cleared it, and window A's global state had the change about 220 ms later, still without focus.

VS Code's main process sends each change to an extension's global state to every window's extension host (`MainThreadStorage` forwards it with `$acceptValue`), so the stored state is current everywhere almost at once. The item redraws at the window's next refresh: within 3 seconds while it has focus, or as soon as it gets focus. The README's hover paragraph now says so.

The same forwarding replaces an extension's unsaved writes with the saved value, which could drop a hide made while another write was saving. Statumo now saves each hide or show before the next.

### 14. Keep one Codex app server running

Today Statumo starts a new `codex app-server` for every read: every 5 minutes, on focus after a minute, and up to 4 times per reset: up to 3 reads before the confirmation, and 1 after ([src/providers/codex/app-server.js](../../../src/providers/codex/app-server.js)). The protocol has an `account/rateLimits/updated` notification, so one long-lived server could push changes as they happen. Before deciding:

- measure how long one start takes, and how much CPU it uses;
- check that `account/rateLimits/updated` arrives on its own, with no request;
- decide when to stop the server: when the window loses focus, or after a few idle minutes.

The app server's account methods aren't a public API, so a Codex update can change them. Do this only if spawning a server per read turns out to be a real cost.

**Outcome (2026-12-01): keep one server per read.** Measured on an Apple silicon Mac with the Codex extension's `codex-cli 0.171.0-alpha.13.2`:

| Measure | One read, as Statumo does it (5 runs) | One server kept running |
| --- | --- | --- |
| Time to answer `initialize` | 89–255 ms | Once |
| Time to answer `account/rateLimits/read` | 831–1,135 ms, mostly the request to OpenAI | The same request each time |
| CPU per read | 0.10–0.12 s | — |
| Memory | 86–88 MB, for about a second | 55–64 MB, all the time |
| CPU while idle | — | 0% over 3 minutes |

- Every 5 minutes, a read costs about 0.04% of one core on average, and a kept server would save only the start: under a quarter of a second, and part of the CPU.
- `account/rateLimits/updated` didn't arrive in 3 idle minutes. The only notifications were `remoteControl/status/changed` and `account/updated`, right after `initialize`. Its type calls it a "sparse rolling rate-limit update" to merge into the last read, so it most likely comes only from turns this server runs. Statumo's server runs no turns, so it wouldn't learn of use in Codex's own sessions without reading again anyway. This wasn't checked against a running Codex turn, which would spend usage.
- So there's no server to stop. If this is revisited, `codex app-server daemon` and `proxy` now manage a shared local app server, which would avoid Statumo running its own.

---

## Verification

- After each commit: `npm run lint` and `npm test`.
- After phase 2: `npm run test:extension` passes locally, and nothing under the real `~/.claude` or `~/.codex` changes.
- After phase 3: `npm run package` builds a VSIX that contains `extension/src/extension.js`, the icon `.woff` and `extension/claude-mod/`, and `npm run install:local` still activates.
- Manual check with `npm run install:local`, after phase 1 and before step 8's push:
  - With a full limit, the title shows `Hide until reset · Refresh`. Hide the item, then remove its 5-hour reading (for example, by turning on a fresh Codex home): the title still offers **Show again**.
  - With the weekly limit full, hiding lasts until the weekly reset, past the next 5-hour reset, and the message names the weekly limit and its day.
  - A full weekly Fable limit alone doesn't offer **Hide until reset**.
  - With a screen reader, an idle chat's item is read with "no recent chat", and a hidden item's label names its limit and day.
  - The Codex hover's **Usage Resets** section shows `Next: Full reset, expires …` across from its label, and **Use reset** right of the count, the same size as the hover's other links.
  - Each hover's title has a **Refresh** link in place of the icon, and it still fetches that tool's usage.
