# Pre-publish plan

## Context

Before Statumo is published publicly, we checked how other users get their Claude and Codex subscription readings, and what they have to allow.

**How users get readings.** Nobody links an account. Statumo reuses the Claude Code and Codex sign-ins already on the user's machine. Its one network request of its own asks Anthropic which Claude usage resets are available:

| | What the user needs | Where readings come from |
| --- | --- | --- |
| **Codex** | Codex signed in. No setup. | Session logs and `session_index.jsonl` under `~/.codex/`, which need no Codex program. Live limits and usage resets come from `codex app-server`, which uses the existing sign-in and needs the program the Codex extension (`openai.chatgpt`) ships, or `codex` on `PATH` ([src/providers/codex/app-server.js](../../../src/providers/codex/app-server.js)). Without either, the item still shows the logs' limits. |
| **Claude Code** | Claude Code 2.1.326 or later, signed in. They accept the **Install** prompt for the Usage mod. | 5-hour and weekly limits, and context, come from the mod's files in `~/.claude/statumo/`. The weekly Fable limit comes from Claude Code's usage cache in `~/.claude.json`, which Statumo refreshes with `claude -p /usage`. |

Without the mod, a Claude user still sees the cached 5-hour and weekly limits once Claude Code has fetched usage, but no context.

**Permissions.** VS Code has no permission prompt for extensions. An installed extension runs with the user's full account privileges. So "permissions" means what Statumo asks before doing, and what it documents:

- **Asked first:** installing the Usage mod, removing it (step 5), replacing a newer mod with this version's from the install command (step 19 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md)), and using a Codex usage reset.
- **Started by the user, with no confirmation:** **Fetch … Usage Now** and the hover's refresh icon.
- **Done without asking, and documented in the README's Privacy section:**
  - reading Claude's sign-in token from the Keychain or `.credentials.json`, and sending it to Anthropic to ask for Claude's usage resets;
  - fetching Claude's usage once at the first focus, for the account's first reset read, even before Claude Code is used;
  - reading `~/.claude.json` and `~/.codex/auth.json`, keeping only the plan, the billing type, whether an API key is saved, Codex's `auth_mode`, and a fingerprint of Codex's account ID, from `auth.json` or the app server's answer (step 5 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md)), and of Claude's once its step 8 ships;
  - reading the end of Claude Code transcripts: the followed session's, for its title, and the newest session's, for usage-limit stops;
  - running `claude -p /usage` every 15 minutes, once Claude Code has been used since the last fetch and while the window has focus (`statumo.claude.usageCheckInterval`, `0` turns it off);
  - running `codex app-server` every 5 minutes while a window has focus;
  - running `agy usage` every 5 minutes while a window has focus, when `statumo.gemini.fetchQuotaAutomatically` is on;
  - running `claude --version` at each Claude usage fetch, to name the client version in the reset request, and once more in the search on the PATH when the Claude Code extension isn't installed;
  - running `claude --version`, `claude plugin list` and `claude plugin marketplace list` at most once a day, after an update, when the mod's folder is gone, and when the Claude item is turned on, to check the mod (step 18 of the anti-fragility plan);
  - saving the app server's latest limits and reset details in the extension's profile storage, so other windows can show them;
  - deleting the mod's own session files after 30 days;
  - pointing the `statumo` marketplace at this build's copy of the mod, after an update, when the folder it names is gone or fails to load, holds an older mod, or sits outside any extensions folder, as after a manual install from a checkout, and updating the installed mod to match, since Claude Code runs the mod from that folder (step 18 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md));
  - rewriting the opt-in Codex and Gemini launchers after an update (step 6 of the anti-fragility plan);
  - keeping a Codex reset's ID, key and expiry, when each request was sent, and which window sent it, in the Codex home until its outcome is known (step 5 of the anti-fragility plan).

This plan lists the work to finish before publishing. Steps 1, 2 and 5 matter most. Each step is its own commit, and every commit follows `AGENTS.md`:

- `npm run lint` and `npm test` pass (`npx eslint --fix .` fixes most spacing problems);
- every `.js` file follows the JSDoc and spacing rules;
- the subject is a plain, sentence-case imperative, with no attribution lines;
- `CHANGELOG.md` and `README.md` are updated when users would notice the change.

Steps that open VS Code windows, such as `npm run test:extension` or a remote window, run in the `statumo-test` Tart VM, never on the host.

Each step has a status line. Update it as the work moves, and record what a check finds under its step.

---

## Phase 1: Before publishing

### 1. Support untrusted workspaces

**Status:** Done. The Restricted Mode window check passed on 2026-12-11, with the known limit its outcome records.

**Problem.** `package.json` doesn't declare `capabilities.untrustedWorkspaces`, so VS Code turns Statumo off in every Restricted Mode window.

**Finding.** Statumo reads only files in the home folder, never workspace files, except to match session folders to the workspace's paths. `claude -p /usage` and `agy usage` run in the shared temp folder, `os.tmpdir()` ([src/providers/claude/cli.js:165](../../../src/providers/claude/cli.js#L165), [src/providers/gemini/cli.js:104](../../../src/providers/gemini/cli.js#L104)), so no project's settings or hooks load. Every other program Statumo runs sets no working folder, so it runs wherever VS Code started the extension host:

- `claude --version`, both in the search on the PATH and in `readClaudeVersion` ([src/providers/claude/cli.js:117](../../../src/providers/claude/cli.js#L117), [src/providers/claude/cli.js:179](../../../src/providers/claude/cli.js#L179));
- the Keychain read with `security` ([src/providers/claude/resets.js:66](../../../src/providers/claude/resets.js#L66));
- the `claude plugin` commands, through `runClaudeJson` ([src/mod/prompt.js](../../../src/mod/prompt.js));
- `codex app-server` ([src/providers/codex/app-server.js:182](../../../src/providers/codex/app-server.js#L182)).

**Fix.** Run every program the extension host starts, these, `claude -p /usage`, `agy usage` and any added later, in a private folder: one that Statumo creates in its global storage with mode `0700`. Then no project's `.claude/` or `.codex/` settings can load, whatever folder the extension host starts in. Not `os.tmpdir()`: on Linux, including the remote machines of step 2, that's a shared `/tmp`, where another user could plant `/tmp/.claude/settings.json`. Then declare `"capabilities": { "untrustedWorkspaces": { "supported": "limited", "description": "…", "restrictedConfigurations": ["statumo.claude.statusBarClickCommand", "statumo.codex.statusBarClickCommand", "statumo.gemini.statusBarClickCommand", "statumo.claude.enabled", "statumo.codex.enabled", "statumo.gemini.enabled"] }, "virtualWorkspaces": false }`. Virtual workspaces have no local sessions to follow.

- In a Restricted Mode window, VS Code then ignores a workspace's value for these six settings. An untrusted project can't pick the command a click on an item runs, or turn on a provider the user switched off, which would start its programs. Everything else stays on, since nothing runs in or loads from a workspace folder.
- A trusted workspace can still set them, so a project can hide an item.
- The `description` says that in Restricted Mode a click runs only the command set in user settings, and the providers follow user settings only.
- The path settings are `machine`-scoped, so a workspace can't set them, and step 19 of the anti-fragility plan makes the source switches `application`-scoped. The rest change only what's drawn.

Step 13 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md) puts every launch in one shared helper, which sets the working folder. Whichever step is done first adds the helper. When it's this step, it adds the whole helper as step 13 describes it, the group stop and `deactivate`'s registry included.

**Test.** Pass the platform and the `security` path into the Keychain read, which was fixed to `/usr/bin/security` and ran only on `darwin`, so its test runs on CI's Ubuntu ([resets.js:50](../../../src/providers/claude/resets.js#L50)). Steps 3 and 13 of the anti-fragility plan need the same, and whichever step is done first adds it. Add a minimal fake `agy` and a fake `security` to `test/support/fake-programs.js`, which step 3 of the anti-fragility plan extends, and have every fake program log its working folder beside its arguments. Unit tests that each program, `claude -p /usage`, `agy usage` and the Keychain read included, runs in the private folder, which is created with mode `0700`, and a test that reads `package.json` and finds the three click commands and the three `enabled` settings restricted.

**Decision (the user's, 2026-12-10).** Declare `"limited"` and restrict the click commands and the three `enabled` settings. `true` would let an untrusted project set the command a click runs, or turn a provider back on.

**Changelog.** `Changed`: Statumo now works in Restricted Mode, where a workspace can't set the command a click runs or turn a provider on.

**Outcome.** The helper is `src/programs.js`, and the folder is `run` in the extension's global storage, which each run creates when missing and sets to `0700`. Every program runs there through the helper: `claude --version` in the search on the PATH and in `readClaudeVersion`, `claude -p /usage`, the `claude plugin` commands, `security`, `codex app-server` and `agy usage`. With no folder named, the helper runs nothing. `test/programs.test.js` runs each through the fakes, which now log their working folder, and the smoke test checks the same inside VS Code. The README's Settings and Privacy sections say what Restricted Mode ignores and where programs run.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148. The user settings had `security.workspace.trust.enabled: true`, `security.workspace.trust.startupPrompt: "never"` and `statumo.codex.enabled: false`, and the workspace's `.vscode/settings.json` had `statumo.codex.enabled: true` and `statumo.claude.statusBarClickCommand: "workbench.action.openGlobalKeybindings"`. In the Restricted Mode window, the Claude item showed and there was no Codex item, a click on the Claude item ran the user's default command, not the workspace's, the fake Codex got no requests, and `globalStorage/jacobcassidy.statumo/run` was created with mode `drwx------`. In the trusted control window, the Codex item appeared and the click opened Keyboard Shortcuts.

A known limit: Claude Code declares `untrustedWorkspaces: false`, so it's off in Restricted Mode, and the default click there gives VS Code's error `command 'claude-vscode.focus' not found`. Statumo leaves it as it is, and the README's Restricted Mode paragraph says so.

### 2. Check remote windows

**Status:** Not started. The check of shared state needs step 18 of the anti-fragility plan done first, and that step's per-machine key rests on what this check finds.

**Problem.** No `extensionKind` is declared, so in a Remote SSH, WSL or Dev Container window Statumo runs on the remote side and reads that machine's `~/.claude` and `~/.codex`. That's where Claude Code and Codex run in those windows too, so it should work, but it hasn't been tried.

**Check, in the VM.** Open a Remote SSH window from the `statumo-test` VM to a second Tart VM running Linux, made for this check, where the user signs in to Claude Code and Codex. Linux is the usual remote, and the one with a shared `/tmp`. Never use the host as the remote: Statumo would run there, read the host's real `~/.claude` and `~/.codex`, and could install the Usage mod into the host's Claude Code. Check that:

- both items show that machine's usage;
- the Usage mod installs on the remote machine, and the `statumo` marketplace names the remote machine's extension folder;
- `claude -p /usage` and `codex app-server` run on the remote machine;
- in a Dev Container on that VM that mounts its `~/.claude`, record what the two Statumos do to the one `statumo` marketplace, since each names a folder the other side doesn't have. If they trade it back and forth, say in the README that such containers aren't supported.
- with a local window and the remote window open together, record whether they share `globalState`. Check that neither runs the mod check again at each focus (step 18 of the anti-fragility plan). Once its step 8 ships, check too that neither counts the other's Claude account as a change.

**Fix.** If it works, say so in the README's Requirements. If not, either declare `"extensionKind": ["workspace"]` and fix what failed, or say in the README that remote windows aren't supported.

### 3. Find `claude` and `codex` on Windows

**Status:** Done. Nothing has run on a real Windows machine yet: the lookup and the quoting are checked only with faked files and a model of how `cmd.exe` reads a line.

**Problem.** When neither tool's extension is installed, Statumo falls back to `claude` or `codex` on `PATH`, with no shell ([src/providers/claude/cli.js:117](../../../src/providers/claude/cli.js#L117), [src/providers/codex/app-server.js](../../../src/providers/codex/app-server.js)). Node already finds `claude.exe` and `codex.exe` on `PATH`, so the native installers work. npm installs the tools as `claude.cmd` and `codex.cmd` shims instead, which Node can't run without a shell. Running them through `cmd.exe` would risk mis-quoting the JSON that `fetchClaudeUsage` passes to `--settings`.

**Fix.** On `win32`, when no `.exe` is found, look for the `.cmd` shim on `PATH` and run the target the shim names directly, with the shim's own arguments: an `.exe` as it is, and a Node script with the `node.exe` the shim would use, the one beside the shim or else `node` on `PATH`. Never use `process.execPath`, which is VS Code itself and would start the editor. Use a shell only as a fallback, with quoting that the tests cover. Never pass user input to a shell.

**Test.** Unit tests for the lookup with a faked `process.platform`, `PATH` and shim files. The lookup takes its path functions from the platform, `path.win32` for `win32`, so the tests run on Ubuntu. Also test quoting the `--settings` JSON in the fallback.

**Changelog.** `Fixed`: Statumo finds Claude Code and Codex installed with npm on Windows.

**Outcome.** The lookup is `resolveProgram` in [src/windows-programs.js](../../../src/windows-programs.js), which `startProgram` in [src/programs.js](../../../src/programs.js) calls before each start on Windows, so every bare `claude` and `codex` run goes through it, `findCodexProgram` and the launchers unchanged. On `win32` only, for a name with no folder or extension, it takes an `.exe` from any folder on `PATH` first, skipping relative ones, then the `.cmd` shim. It reads the last line of the shim that passes on `%*`, which covers npm's current `cmd-shim` (`"%_prog%"`), its `.exe` form, and the older npm and pnpm form with a `node` in each branch, and a script's Node options before the script. A shim that sets `_prog` to anything but Node, or holds another `%` variable or a pipe or redirect, falls back to `cmd.exe /d /s /c` with `windowsVerbatimArguments`, each argument quoted as `cross-spawn` quotes one and its `cmd.exe` characters escaped twice, since the shim reads `%*` again. The fallback refuses `%` and line breaks, leaving the start to fail as not found. [test/windows-programs.test.js](../../../test/windows-programs.test.js) fakes the platform, `PATH` and shim files, and passes the quoted line through a model of `cmd.exe`'s two reads and the C runtime's argument split, checking the `--settings` JSON and other awkward arguments arrive intact. With a single escape, the test fails. Windows still has no process groups, so a stop ends only the program Statumo started: `node.exe` for a Node script, or `cmd.exe` in the fallback.

### 4. Quiet failure when the Codex app server changes

**Status:** Done. Step 4 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md) ran this check and fixed what it found, and the VM look at the hover passed on 2026-12-11, as that step records.

**Problem.** The app server's account methods aren't a public API, so a Codex update can change or remove them. The README says so, but the extension's behavior then hasn't been checked.

**Check.** Point Statumo at a fake app server, like the unit tests' fake programs, that answers `account/rateLimits/read` in the four ways step 4 of the anti-fragility plan lists: an unknown-method error, a renamed `usedPercent`, no `rateLimits`, and no answer by the deadline. Check what that step expects: the Codex item still shows the logs' limits; **Usage Resets** still shows the answer's resets when only the limits changed shape, and hides when no read has succeeded; the output channel has at most one line for each distinct failure; and there are no error pop-ups.

**Fix.** Whatever the check turns up.

**Outcome.** The check ran with the fake Codex program in [codex-resets.test.js](../../../test/host/codex-resets.test.js), which keeps it as tests. In all four cases the Codex item shows the logs' limits, no pop-up opens, and the output channel gets one line. **Usage Resets** shows the answer's resets for the renamed `usedPercent` and the missing `rateLimits`, and hides for the unknown method and the timeout when no read has worked. Before the fix, the two shape changes silently replaced a good kept status's limits with none. Now only the part that can't be read keeps its last value, with its own read time, and the anti-fragility plan's step 4 records the rest, including the unknown-method message that ran several kilobytes into one log line and is now cut short.

### 5. Remove the Usage mod

**Status:** Done. Nothing is left; the step has no VM check.

**Problem.** Installing the mod adds a user-scope plugin (`usage@statumo`) and a `statumo` marketplace to Claude Code. Uninstalling Statumo leaves both behind, pointing at a folder that's gone.

**Fix.**

- Add a **Statumo: Remove the Usage Mod for Claude Code** command that runs `claude plugin uninstall usage@statumo` with the installed mod's `--scope`, and removes the `statumo` marketplace, after the user confirms. Run both commands in the private folder, like the others in step 1.
- Confirm by listing the plugins and marketplaces again that both are gone, and say so when either is left. `claude plugin` commands can exit with 0 when they fail.
- Save that the mod was removed, so step 18 of the anti-fragility plan makes no repair until the user installs it again.
- After removing, set **Don't Ask Again**, so step 18 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md) doesn't offer to install the mod again the next day. Like step 18's other state, it's kept for this machine and Claude config folder, so removing the mod for one doesn't silence the offer for the others. The install command still works.
  - **Don't Ask Again** is kept for each VS Code build and profile. The confirmation and the README say that another build or profile running Statumo will offer the install again, and to choose **Don't Ask Again** there too.
- Add the matching commands to the README, under the manual install steps, for anyone who has already uninstalled Statumo.
- Optionally, offer to keep `~/.claude/statumo/` or delete it.

**Test.** Unit test the command's arguments with the fake Claude Code program that keeps its state in a file, which step 18 of the anti-fragility plan also needs. Whichever step is done first adds it. Cover the installed scope, and check that the command sets **Don't Ask Again** and saves the removal. A fake that leaves the plugin installed after the uninstall gets a message that it's still there.

**Changelog.** `Added`: the remove command.

**Outcome.** The command is **Statumo: Remove the Usage Mod for Claude Code** (`statumo.removeClaudeMod`), the `remove` that `createModCheck` in [prompt.js](../../../src/mod/prompt.js) now returns beside `check` and `install`. It lists the plugins and marketplaces with `inspectRemoval`, which reads whether the `statumo` marketplace is added whatever its source with the new `readMarketplaceAdded` in [plan.js](../../../src/mod/plan.js), since `readMarketplaceList` gives no folder for a marketplace that isn't a folder. It asks in a modal dialog that names the other builds and profiles, then saves `removed` and `dontAsk` through `openModState` before running `claude plugin uninstall usage@statumo --scope <installed scope>` and `claude plugin marketplace remove statumo`, so a removal stopped partway still makes no repair and no offer. It runs only the commands for what's there, logs a command that fails, and lets the lists taken afterward decide: what's left gets a warning that names the command that removes it, and lists it can't read get a warning that it couldn't confirm. Each half, the first lists and the removal, has its own 5-minute deadline, so the confirmation's wait doesn't count. When neither is there, it says there's nothing to remove and offers **Don't Offer It Again**, which sets `dontAsk`. It doesn't save a finished check: the check reads `removed`, and its next run saves what it finds. The fake Claude Code gained `keeps`, commands that answer `ok` and change nothing, for the uninstall that leaves the plugin behind. Decisions the plan left open:

- The optional deletion is done. After both are gone, the success message offers **Delete Its Files…** only when `statumo` in the configured Claude config folder is a real folder, not a link, and the config folder's path is absolute. A second modal confirmation names the folder, and only that folder is deleted.
- The command doesn't refuse a Claude Code older than the mod's minimum, since removal needs nothing the mod needs, and the lists afterward confirm the outcome either way.

### 6. Summarize the privacy section near the top of the README

**Status:** Done. Nothing is left.

**Problem.** The Marketplace page shows the README. The Privacy section is complete but near the end, so most users won't see what Statumo runs and reads.

**Fix.** Add a short paragraph under the opening screenshots, before **What each part follows**: Statumo uses your existing Claude Code and Codex sign-ins, makes one request of its own, to Anthropic for Claude's available usage resets, with your Claude sign-in token, runs `claude -p /usage`, `codex app-server` and `agy usage` in the background, and asks before installing its Claude Code mod, which then updates with Statumo. Link to **Privacy** for the details.

**Outcome.** The README has a **Privacy in short** paragraph under the hover screenshot, before **What each part follows**. It also names `statumo.claude.fetchAvailableUsageResets`, the switch anti-fragility step 19 added, which stops the request to Anthropic, and that Statumo reads the tools' local session files.

### 7. Check the providers' terms

**Status:** Not started.

**Problem.** Statumo calls `claude -p /usage` on a timer and uses Codex's undocumented account methods, both on consumer subscriptions. Both are read-only and use no tokens, except for using a Codex reset, which the user confirms.

**Check.** Read Anthropic's and OpenAI's current consumer terms and usage policies for limits on automated use of their command-line tools, and their brand guidelines on naming. Keep the README's Trademarks section and the "not affiliated" wording.

**Outcome.** Record what the check finds here.

### 8. Prepare the 0.1.0 release

**Status:** Workflow files done. The accounts, the trusted publishers, the `release` environment, the tag and the release itself wait for the user. The repository is public. The user is creating the publisher.

**Accounts (the user's).**

- Create the `jacobcassidy` publisher on the VS Code Marketplace. Azure DevOps retired global access tokens on December 1, 2026, so `vsce` can't publish with one ([publishing-extension.md](https://github.com/microsoft/vscode-docs/blob/main/api/working-with-extensions/publishing-extension.md)). Publish with Trusted Publishing from GitHub Actions instead (the user's choice, 2026-12-10).
- On the publisher's page, create a Trusted Publishing policy for `CassidyDC/vscode-statumo`, the workflow file `publish.yml` and the `release` environment. A policy activates at its first successful token exchange. The repository is public, so no deadline applies.
  - Nothing confirms that a Trusted Publishing token can create a new extension. If the first run fails there, upload the workflow's `statumo.vsix` by hand at marketplace.visualstudio.com/manage, then run the workflow again, which `--skip-duplicate` makes safe.
- In the repository's settings, create a `release` environment that only `v*` tags can use. The Publish job runs in it, and both stores' trusted publishers name it, so a branch that edits `publish.yml` to drop the Guard still gets no credential.
- For Open VSX (step 9), sign in at open-vsx.org, sign its publisher agreement if it still asks for one, and create an access token. Use the token to create the `jacobcassidy` namespace with `npx ovsx create-namespace jacobcassidy`, and claim the namespace's ownership, so no one else can publish into it. Creating it makes the user a contributor, not its owner, and Open VSX reviews the claim by hand, so it takes a while.
  - ovsx has had Trusted Publishing since 1.2.0, and 1.5.0 is current (the user's choice, 2026-12-10). A trusted publisher belongs to one existing extension, one for each (`V1_72__Trusted_Publisher.sql` in `eclipse/openvsx`), and only a namespace owner can register it (`TrustedPublishingService.java`).
  - So publish the first version there by hand: download the release workflow's package and run `npx ovsx publish statumo.vsix -p <token>`. Once the ownership claim is granted, register a trusted publisher for the repository, `publish.yml` and the `release` environment, and delete the token. Until then, keep the token and publish each release to Open VSX by hand the same way.

**Release.**

- Keep `package.json` at version `0.1.0`.
- In `CHANGELOG.md`, turn `## [Unreleased]` into `## [0.1.0] - YYYY-MM-DD` with the publish date, keep an empty `## [Unreleased]` above it, and link both headings to the GitHub compare and release URLs.
- Tag the release commit `v0.1.0`, push the tag, then start the release workflow on it with `gh workflow run publish.yml --ref v0.1.0`. Pushing a tag alone never publishes (the user's choice, 2026-12-10).
- Add `.github/workflows/publish.yml`, started by hand (`workflow_dispatch`) with a boolean `prerelease` input for step 20 of the anti-fragility plan. Name each action by its commit SHA, as step 21 of the anti-fragility plan says.
  - GitHub runs a hand-started workflow only once its file is on the default branch, `main`. Merge `publish.yml` and the callable `ci.yml` to `main` before the first release, a pre-release from `dev` included. A run on a tag then uses the files as they are at that tag.
  - It has four jobs, each waiting for the one before:
    - **Guard.** It stops unless the run is on a tag named `v` and `package.json`'s version. A job that calls another workflow can't run steps of its own, so the guard is its own job.
    - **Check.** It calls `ci.yml`, made callable with `workflow_call`, so a release gets the same checks as `main`: lint, unit tests, the smoke test and the package's contents. `ci.yml` runs today only on pushes to `main` and on pull requests, so a pre-release tagged on `dev` would otherwise skip the smoke test.
    - **Package.** With no `id-token` permission, it runs `npx vsce package --githubBranch <tag> --out statumo.vsix`, with `--pre-release` when the input is checked. It runs `ci.yml`'s content checks (`unzip -l`) on this file, since `ci.yml` checks a package built for local installs. It checks that the packaged README, stored as `extension/readme.md`, has no relative links left, ignoring links that start with `#` or `mailto:`, which vsce leaves alone. Then it uploads the file.
    - **Publish.** In the `release` environment, with only `contents: read` and `id-token: write`, it checks out the tag, runs `npm ci --ignore-scripts`, so no install script runs beside the credential, and downloads the package. It runs `npx --no vsce publish --packagePath statumo.vsix --oidc --skip-duplicate`, with `--pre-release` when the input is checked, which makes vsce confirm the package was built as one. Once step 9 is done, it then runs `npx --no ovsx publish statumo.vsix --trusted-publishing --skip-duplicate`. ovsx takes the channel from the package and ignores `--pre-release` for one.
  - Both stores get the same file, and only the Publish job can ask for a publishing credential.
  - The Package and Publish jobs set up Node 22 with `actions/setup-node`. ovsx has needed Node 22 or later since 1.2.0.
  - Name `ci.yml`'s actions by commit SHA when it's made callable, since every release runs it, without waiting for step 21 of the anti-fragility plan.
  - `--no` keeps `npx` from downloading the old `vsce` package, which has no `--oidc`, when the dependencies are missing. `--skip-duplicate` lets a rerun finish a publish that stopped between the two stores.
  - Add `ovsx` to `devDependencies`, so the lockfile pins it, as it does `@vscode/vsce`.
  - Publishing without `--no-rewrite-relative-links` lets vsce point the README's relative images and links at the public repository. `npm run package` keeps the option for local installs ([package.json](../../../package.json)). With it, the screenshots and the `claude-mod/README.md` link would break on the Marketplace page.
  - `--githubBranch` points them at the release's tag. vsce uses the default branch otherwise, so a later rename on `main`, or a pre-release published before `dev` reaches `main`, would break the published page.

**Releases after 0.1.0.** These follow step 20 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md).

- Before each release, check that the weekly `codex-schema.yml` workflow is still on with `gh workflow view codex-schema.yml`, and turn it back on with `gh workflow enable codex-schema.yml`. GitHub turns off a scheduled workflow in a public repository after 60 days without activity.
- Publish a change to how Statumo reads a provider as a pre-release first:
  1. Give it the next number, such as 0.1.1, in `package.json` and as its `CHANGELOG.md` heading, whose entry starts with a line that says **Pre-release.**
  2. Tag it `v0.1.1`, push the tag, and run `gh workflow run publish.yml --ref v0.1.1 -f prerelease=true`. The same workflow publishes the package to Open VSX once step 9 is done, and the package marks it as a pre-release there.
  3. Once it has run for a week without a report, release the same code under the next number, 0.1.2, without `prerelease`. Its changelog entry lists no changes and says it's the same as 0.1.1. Pre-release users get the highest version, so they move to it too.
- Number every version in one sequence. The Marketplace accepts no suffix such as `-beta`, and each number can be published once, under either channel.
- When the release needs a fix while a pre-release is out, publish the fix under the next number, then the pre-release's code with the fix under the number after that, so pre-release users keep the pre-release's changes.
- A change to a file's format takes two versions, as step 17 of the anti-fragility plan says. The version that teaches the readers reaches the release channel before any pre-release switches a writer.
- Other releases skip the pre-release, and follow the 0.1.0 steps above with their own number.

**Outcome.** `.github/workflows/publish.yml` has the four jobs above, with no permissions at the top and each job's own. `ci.yml` also runs on `workflow_call`, and keeps its push and pull request triggers. Both name each action by the commit of its current major tag, which is also its latest release, with the release in a comment: `actions/checkout` v7.0.1 (`3d3c42e5aac5ba805825da76410c181273ba90b1`), `actions/setup-node` v7.2.0 (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`), `actions/upload-artifact` v7.0.2 (`cf430e030ddbb5b0abf93d22962f4752f3646cd9`) and `actions/download-artifact` v8.0.2 (`9000827ccba6bdab643e8b6fd33ac0654aef8333`). None of the tags is annotated. The Package and Publish jobs turn off setup-node's npm cache. `ovsx` ^1.5.0 is in `devDependencies`. The Open VSX publish step is in the Publish job but runs only when the repository variable `OPEN_VSX_TRUSTED_PUBLISHING` is `true`, which is unset, so it's off: set it once step 9 is done and Open VSX trusts the workflow, and publish there by hand until then. Both files parse, and `actionlint` passes. `npx --no vsce package --githubBranch v0.1.0` built a package that passes the Package job's content and link checks, run with the job's own commands. A package built with `--no-rewrite-relative-links` fails the link check, naming the two screenshots and the `claude-mod/README.md` links.

---

## Phase 2: Optional

### 9. Publish to Open VSX

**Status:** Not started.

Cursor, Windsurf and VSCodium install extensions from Open VSX, not the VS Code Marketplace. To reach those users, publish there too, from step 8's release workflow, with the same package and Trusted Publishing.

**Check, in the VM.** Install the packaged VSIX in Cursor. Check that `vscode.extensions.getExtension('anthropic.claude-code')` and `'openai.chatgpt'` find the tools' extensions there, so Statumo finds their bundled programs, and that the items show. Record the VS Code version Cursor reports.

---

## Verification

- After each commit: `npm run lint` and `npm test`.
- After phase 1, in the VM: `npm run test:extension` passes, and `npm run install:local` installs a build that works in a Restricted Mode window and in a remote window. In the Restricted Mode window, a workspace's click command and `enabled` value are ignored.
- Before tagging: `npx vsce package --githubBranch v0.1.0` builds a package whose README links and images point at the tag and show the privacy summary, and whose `package.json` declares the workspace capabilities. The release workflow's Package job checks the links again before anything is published. The images load only once the tag is pushed, so look at the Marketplace page after publishing.
- Before publishing, in the VM: record the VS Code version that Cursor, Windsurf and VSCodium report, which step 21 of the anti-fragility plan needs before it raises the minimum. On 2026-12-11 their update servers gave Cursor 1.147.0, Windsurf 1.141.2 and VSCodium 1.143, so step 21 raised it; confirm in the VM that the installed apps report the same.
- Before publishing: steps 5, 6, 12, 17 and 18 of the [anti-fragility plan](../archive/2026-12-14-anti-fragility.md) are done, with the change of scope in its step 19 and the new minimum VS Code in its step 21. A Codex reset can't be undone, a launcher left pointing at a deleted folder stops Codex from starting, the mod mustn't slow Claude Code down, every published build has to check a file's format, the mod has to keep running after Statumo's first update, a setting's scope is harder to change once people use it, and VS Code 1.100 would run Statumo on a Node the tests don't use.
