# Statumo

Statumo shows how much context and rate limit you've used in Claude Code, Codex, and Gemini, right in the VS Code status bar.

![Statumo in the status bar: Claude at 6%, 22%, 9%, and 3%, and Codex at 15%, 0%, and 22%, each percent led by a ring](images/statumo-status-bar.png)

By default, each tool's status bar item starts with its name and shows usage in one icon with three concentric rings, the `standard` layout. The inner ring shows context, the middle ring shows the 5-hour limit, and the outer ring shows the weekly limit. When Claude reports a Fable limit, a separate star-marked ring follows the three-ring icon. On a Claude plan without a 5-hour limit, the middle ring shows the weekly limit and the outer ring shows the Fable limit, with no separate ring; without a Fable limit, the middle ring is left out. Each ring fills in 5% steps and has a uniform thickness, with the unused portion dimmed. Hover for exact percentages and reset times.

Set a provider's `statusBarLayout` to `expanded` for a separate ring and percentage for each, as in the screenshot above:

- **Context** (layers in the ring) is how much of the current session's context window is used.
- **5-hour limit** (clock) is how much of the 5-hour rate-limit window is used. Claude's item and hover leave it out when Claude Code reports that your plan has none, as with Ultra.
- **Weekly limit** (calendar) is how much of the weekly rate-limit window is used.
- **Weekly Fable limit** (star) is how much of Claude's separate weekly limit for the Fable model is used. Claude's expanded item gets this fourth ring once Claude Code reports a Fable limit for your account. A low or full Fable limit uses the warning background. The shared limits take priority.

In either layout, `statusBarLabel` chooses the provider's name, the default, its icon, or both, with the icon before the name.

With a text-only label, a working chat shows a spinner after the provider name and a waiting chat shows a left-pointing arrow. An idle chat shows only the name in the label.

With an icon label, the Claude logo shows whether the session the item follows is working: during a turn the logo dims to half strength and VS Code's spinning loading icon turns over it, and otherwise the logo stands alone at full strength. VS Code spins only a few of its own icons, so the logo itself stays upright while the ring turns over it. A session counts as working from when you send a prompt until Claude finishes, stops, or is interrupted. If a working session goes 3 minutes without the Usage mod writing, which it does every minute during a turn, Statumo counts it as idle, so a session that quit mid-turn doesn't spin forever. The spinner needs Usage 0.4.0 or later.

The Codex logo dims in the same way, under the same spinner, while the Codex session the item follows is working, from when Codex logs the start of a turn until it logs the turn's end, and stands still otherwise. Codex writes nothing to its log while the model thinks, so a working session counts as idle only after 10 minutes without a write.

When the Claude Code chat the item follows is waiting for you, a still, left-pointing arrow at full strength crosses the whole Claude logo, dimmed to half strength, in place of the spinner. A chat waits while it shows an approval card, such as **Allow this bash command?**, including one a subagent raised, or a question card from Claude. The hover adds a **Chat Status** row, such as **Waiting for approval** or **Waiting for your answer**, and a screen reader reads it first. Answering, denying, canceling, or closing the prompt brings back the spinner or the idle logo. A dialog you open yourself, such as `/model`, doesn't count. A waiting chat keeps its context showing however long it waits. The arrow needs Usage 0.5.0 and Claude Code 2.1.333 or later; earlier versions show working and idle only.

If the same chat is open in more than one Claude Code process, such as the VS Code panel and `claude --resume` in a terminal, Statumo can't tell which one the wait belongs to, so it shows working or idle instead of the arrow. If Claude Code quits during a wait, the arrow clears within 3 minutes.

Set `statumo.highlightWaitingChats` to also color the whole item while a chat waits. The color is the `statumo.waitingForeground` theme color, which follows the theme's `editorInfo.foreground`; themes, and `workbench.colorCustomizations` in your settings, can override it. It's off by default because `editorInfo.foreground` is hard to see on a blue status bar, such as the one Dark+ and Light+ use, and on the debugging status bar. A low or full limit keeps its warning or error colors, and a waiting chat at a full limit shows the arrow beside its reset time.

The Codex item can show the same arrow when the followed chat waits for an approval or an answer. This uses the optional Codex wrapper on macOS arm64. The item keeps context visible during a confirmed wait and clears the arrow when the prompt clears. [Enable Codex waiting status](#enable-codex-waiting-status)

Hover over an item for the full breakdown, with a progress bar for context and each limit that turns the warning or error color when a limit runs low. The hover can show the session title, token counts, reset times, plan, and reading ages. When a source fails and the reading on display is older than the failed attempt, the hover's footer and the screen reader label say which reading is shown, from when, and why the newer one is missing, such as **Using session-log limits from 11:45 AM. Live refresh timed out.** A limit whose kept reading ran out shows as **Unknown**, with when it was last read, and a limit Statumo worked out instead of read, such as 100% after Claude Code stops a turn at it, says it was inferred. A note on a source that gave data Statumo can't read, which is how a provider's format change usually shows, links to **Statumo: Show Integration Diagnostics**. Click an item to open the tool's panel when available, or right-click the status bar to hide an item.

When Claude Code or Codex reaches its regular 5-hour or weekly limit, its status bar item collapses to the configured provider label and **Resets** followed by the reset time, in the theme's error foreground color. It shows just the time for a reset today and a date and time for later resets, using the configured clock format. If both limits are full, it shows when the last one resets. A limit counts as full once the tool stops a turn at it, even when its last reading was 99% or less. The full item returns at reset or as soon as a new reading shows usage is available again. The hover still shows the full breakdown. Gemini keeps its rings visible when a quota is exhausted.

![The Claude Code hover: context, 5-hour limit, weekly limit, and weekly Fable limit sections, each with a percent and progress bar, above the session title, folder, plan, and reading ages](images/statumo-hover.png)

**Privacy in short.** Statumo uses the sign-ins Claude Code, Codex, and Antigravity already have, and asks for no account of its own. It makes one request of its own: to Anthropic, with your Claude sign-in token, to see which Claude usage resets are available, which `statumo.claude.fetchAvailableUsageResets` turns off. In the background it runs `claude -p /usage`, `codex app-server`, and `agy usage`, and reads the tools' local session files. It asks before installing its Usage mod in Claude Code, which then updates with Statumo. [Privacy](#privacy) has the details.

## What each part follows

- **Context** comes from the most recent reported session whose working folder is in the current VS Code workspace. After 4 hours without activity, context shows an empty ring and the hover says when the last chat was used. `statumo.contextIdleHours` sets how long, and `0` keeps showing the last chat's context. Archiving a Codex chat stops Statumo following it right away.
- **Rate limits** belong to your account, so they come from the most recent reading in any session. For Claude Code, that's whichever is newer: the Usage mod's reading or the usage Claude Code itself last fetched. The Fable limit only comes from the latter.
- After a reported reset time passes, Claude Code and Codex show 0% until the next reading. Gemini shows an empty ring until Antigravity reports that window again. A window the tool hasn't reported yet also shows an empty ring.
- An item turns the warning color when any window has 25% or less left (75% or more used), and the error color at 10% or less left (90% or more used). Both thresholds are settings, set as percent left.

A tool's item appears once Statumo has a reading to show.

## Requirements

Statumo needs VS Code 1.101 or later on the desktop.

### Claude Code

VS Code extensions can't see Claude Code's rate limits or context window directly, so Statumo reads them from **Usage**, a Claude Code mod that ships inside Statumo, in its [`claude-mod/`](claude-mod/README.md) folder. Usage writes them to `~/.claude/statumo/`, or to `statumo/` in your `CLAUDE_CONFIG_DIR`:

- `sessions/` holds one small file per session with its folder, transcript path, and context use. Statumo deletes session files that haven't changed in 30 days.
- `limits.json` holds the account's latest 5-hour and 7-day limits, rewritten after each reply that reports them.

Chat titles come from Claude Code's own transcripts: Statumo reads the end of the transcript of the session it follows, and of the newest session, to see whether Claude Code stopped a turn at the 5-hour or weekly limit. Your plan, and whether you sign in with a subscription or an API key, come from the signed-in account Claude Code records in `~/.claude.json`.

Claude Code also keeps the account usage it last fetched in `~/.claude.json`. That includes the weekly Fable limit, which isn't among the limits Claude Code gives mods, so the Fable limit comes only from there. Claude Code refreshes it only when it fetches usage, such as when you run `/usage`, so on its own it can go a day or more without changing. To keep it current, Statumo has Claude Code fetch the usage again every 15 minutes, once Claude Code has been used since the last fetch, by running `claude -p /usage` in the background while the window has focus. The run uses no tokens, leaves no session behind, and is skipped for an account that signs in with an API key. `statumo.claude.usageCheckInterval` sets how often, and `0` turns it off. The refresh icon at the right of the Claude hover's title, or **Statumo: Fetch Claude Code Usage Now**, fetches it right away, which also catches use on claude.ai or another computer. Statumo shows the cached 5-hour and weekly limits when they're newer than Usage's, and ignores the cache when it belongs to a different account than the signed-in one. Because of this cache, the Claude item can appear before Usage is installed, but context needs Usage. Statumo can't see an `ANTHROPIC_API_KEY` set in Claude Code's own environment, so when one takes the place of your subscription, the hover still shows the subscription.

Usage's `limits.json` and Claude Code's transcripts don't say which account they belong to. So when the account signed in to Claude Code changes, including a sign-out, Statumo stops showing Usage's limits until Usage writes them again, and ignores the transcripts' limit stops from before the change, so a limit the previous account reached doesn't show as reached for the new one. Every window applies the change, including one that opens later. Statumo notices a change made while VS Code is closed at its next start, so the new account's limits show at its next reading.

Usage needs Claude Code 2.1.326 or later; earlier versions load it but don't give it what it needs to report anything. Statumo checks the version of the command line it uses, and when that's older, it doesn't install, update or repair Usage and says which version it needs. When Usage isn't installed, Statumo offers to install it. Choose **Install**, and Statumo runs Claude Code's own command line to register its copy of the mod as the `statumo` marketplace and install Usage at user scope, so every session writes its usage, whether it runs in the VS Code panel or a terminal. Start a new Claude Code session, or restart running ones, once it's installed. Statumo uses the command line that ships with the Claude Code extension, or `claude` on your `PATH`.

Once Usage is installed, it updates with Statumo, without asking. Claude Code runs the mod from the folder the `statumo` marketplace names, and each Statumo version keeps its copy of the mod in its own folder, which VS Code deletes after an update. So Statumo points the marketplace at its own copy, then runs `claude plugin update` so the installed version matches, when the folder the marketplace names is gone or fails to load, holds an older Usage, sits outside any VS Code extensions folder, as after a manual install from a checkout, or is this VS Code's previous Statumo, at the first start after an update. Sessions that start afterward run the new mod, and running ones keep theirs until they restart. It leaves the marketplace alone when it names another VS Code build's Statumo, such as Insiders or Cursor, that holds the same Usage or a newer one, so two builds don't trade it back and forth. Statumo checks at the first start after it updates, at most once a day otherwise, and at once when a window starts or gains focus and finds the folder the marketplace named is gone. What it saves about the check is kept for each machine and Claude config folder, so a remote window and a local one, or two values of `statumo.claude.configDirectoryOverride`, don't mistake each other's folders for changes. It doesn't check while the Claude item is off, or when Statumo runs from a development folder, as when started with F5.

**Don't Ask Again** turns off only the install offer, not the updates. After it, Statumo checks only after it updates, when the marketplace's folder is gone, and once a day while the mod is left installed with its folder gone. **Statumo: Install or Update the Usage Mod for Claude Code** checks any time, installs a missing mod, and updates one the automatic check couldn't. When Claude Code's plugin list comes in a shape Statumo can't read, Statumo logs it, offers nothing and changes nothing.

To remove Usage, run **Statumo: Remove the Usage Mod for Claude Code**. Once you confirm, Statumo runs `claude plugin uninstall usage@statumo` with the scope Usage is installed at and `claude plugin marketplace remove statumo`, then lists Claude Code's plugins and marketplaces again and tells you if either is still there, with the command that removes it. It also turns on **Don't Ask Again** and stops updating or repairing Usage until you install it again with the install command. Both are kept for this machine and Claude config folder, and for this VS Code build and profile, so another build or profile running Statumo, such as Insiders or Cursor, offers the install again; choose **Don't Ask Again** there too. If you install Usage again later, **Don't Ask Again** stays on, so Statumo keeps it updated as above but checks it less often. Once both are gone, Statumo offers to delete what Usage wrote, the `statumo` folder in your Claude config folder, and deletes only that folder, only after you confirm. Uninstalling Statumo leaves Usage and its marketplace behind, so remove them first.

For signed-in Claude subscriptions, the hover's **Usage Resets** section shows the number of available limit resets and which day the next one expires. The hover's refresh icon fetches the count now. **Open Claude Usage** opens the settings page where you can redeem a reset. The section appears when Anthropic's undocumented usage endpoint returns the reset inventory. Turn off `statumo.claude.fetchAvailableUsageResets` to stop the request, which sends your sign-in token to Anthropic, and the section with it.

To install Usage by hand instead, from the root of a Statumo checkout:

```sh
claude plugin marketplace add "$PWD/claude-mod"
claude plugin install usage@statumo --scope user
```

An installed Statumo then points the marketplace at its own copy of the mod at its next check, since the checkout sits outside any VS Code extensions folder.

To remove Usage by hand, as after uninstalling Statumo without removing it first, run:

```sh
claude plugin uninstall usage@statumo --scope user
claude plugin marketplace remove statumo
```

Use the scope `claude plugin list` shows for `usage@statumo` if it isn't `user`. You can then delete `~/.claude/statumo/`, or `statumo/` in your `CLAUDE_CONFIG_DIR`.

### Codex

Codex usage and limits work without setup. Statumo reads the session logs Codex already writes under `~/.codex/sessions/`, along with session titles from `~/.codex/session_index.jsonl` and, from `~/.codex/auth.json`, only whether you sign in with ChatGPT or an API key and which account is signed in.

Codex's session logs don't say which account they belong to. When the account in `auth.json` changes to another one, Statumo ignores the logs' limits and the app server readings from before the change, in every window. A sign-in Codex keeps in the system keyring shows in the app server's answers instead: two answers in a row for another account count as a change, and an answer for another account than the one signed in when it was asked for is set aside. Statumo dates a change by when it notices it, so after a change made while VS Code was closed, the new account's limits show at its next reading.

Codex stops a turn at a usage limit without logging a reading of 100%, so when its latest log ends with a usage-limit error, Statumo shows the fullest window as 100% used.

Statumo also asks the Codex app server for the account's current limits and usage resets, every 5 minutes while a window has focus and when a window gains focus without a reading from the last minute. It runs the `codex app-server` that ships with the Codex extension, or `codex` on your `PATH`, which signs in with your existing Codex sign-in. These live limits replace the logs' limits when they're newer, and neither shows once it's more than 7 days old. When an answer's limits or resets come in a shape Statumo can't read, only that part keeps its last reading. Windows in the same VS Code profile share the latest app server reading for each Codex home. Usage resets aren't in the logs, so the hover's **Usage Resets** section shows only once the app server answers. It shows which reset expires next across from its heading, and how many resets you have, with **Use reset** at the right across from the count. An expired reset drops out of the count, and once the resets were read more than 10 minutes ago, the heading's line says when. Click **Use reset**, or run **Statumo: Use a Codex Usage Reset**, to use the reset that expires soonest. Statumo reads the resets again first, then asks you to confirm, since a used reset can't be given back. When a reset gets no answer, or an error that doesn't say whether it went through, Statumo sends it once more with the same key, which can't use a second reset. If the outcome is still unknown, the next run in any window checks that same reset before it offers another. The app server's account methods aren't a public API, so a Codex update can change or remove them. Turn off `statumo.codex.fetchLimitsFromAppServer` to stop the app server: Statumo then shows the logs' limits, without **Usage Resets**.

#### Enable Codex waiting status

This opt-in setup was verified with local VS Code on macOS arm64, Codex extension **26.1123.101703**, and its bundled `codex-cli` **0.173.0-alpha.4.1**. It uses the Codex extension's development-only executable setting. [VS Code developer settings](https://learn.chatgpt.com/docs/developer-settings#editor-settings-reference)

1. Run **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper** and enter the absolute path to Node 22.15 or later. Statumo writes a launcher named `statumo-codex` in its storage folder, such as `~/Library/Application Support/Code/User/globalStorage/jacobcassidy.statumo/launchers/statumo-codex` in VS Code on macOS, and shows its path, which **Copy Codex Path** copies. The launcher names the installed Statumo and Codex extensions, and Statumo rewrites it when either one updates.
2. In VS Code User Settings, save any previous value of `chatgpt.cliExecutable`, then set it to the launcher's path and reload the window. The path has a space in it, which the setting keeps as it is. If you use a custom Codex home, point `statumo.codex.homeDirectoryOverride` at the same home the Codex extension uses.
3. The Codex extension saves `chatgpt.cliExecutable` for every machine, so Settings Sync carries it to machines where the launcher doesn't exist, and Codex can't start there. Add `chatgpt.cliExecutable` to `settingsSync.ignoredSettings`, which the setup command offers to do.

Each VS Code build and profile keeps its own storage folder, so run the command in each one you use. The launcher keeps Codex running even before Statumo rewrites it after an update. When the Codex CLI it names is missing, or a newer one is installed beside it, it runs the newest Codex CLI in the extensions folder, skipping the versions VS Code is about to delete, such as the newer one after **Install Specific Version** to an older Codex. When Node or the wrapper is missing, it runs the Codex CLI directly, without the waiting status. To remove the wrapper, restore the previous `chatgpt.cliExecutable` value or clear the setting, then reload VS Code. You can delete the launcher after restoring the setting.

If the wrapper quits unexpectedly during a wait, the arrow clears when its status expires, within 15 seconds plus a refresh. Statumo falls back to the rollout when status is unavailable or two live writers report the same thread.

The bundled app server can report a subagent's approval under the subagent's thread ID. In that case, Statumo shows the arrow only while following the subagent's rollout.

### Gemini

Install [Antigravity CLI](https://antigravity.google/docs/cli/tutorial/) 1.5.22 or later and sign in there. Statumo displays the signed-in CLI account's Gemini five-hour and weekly quota when Antigravity reports those windows. It runs `agy usage --output-format json` on focus and every five minutes while focused. The hover's refresh icon and **Statumo: Fetch Gemini Usage Now** run the same read-only command on demand. When a run fails or gets no answer, Statumo keeps the last quota until its windows reset. When Antigravity says no account is signed in, Statumo clears the quota. The default click opens the [Google Antigravity VS Code panel](https://antigravity.google/docs/ide/extensions/vscode/) when installed.

The hover's **Plan** row shows the plan exactly as Antigravity names it, such as `Antigravity Starter Quota`. `agy usage` doesn't report a plan, so the row needs the status-line helper below. Statumo reads the plan from the helper's readings even when `agy usage` supplies the quota. It hides the row when those readings come from more than one account.

#### Enable Gemini terminal context

The optional status-line helper follows the latest Antigravity CLI conversation in the workspace and reads quota for that conversation's account. Editor chat context is outside this integration. The helper uses Antigravity's [custom status line](https://antigravity.google/docs/cli/statusline/) and requires Node 22.15 or later and a POSIX filesystem. It was exercised on macOS arm64.

1. In VS Code User Settings, set `statumo.gemini.statusLineHelperDirectory` to `~/.gemini/antigravity-cli/statumo-v1`. This selects the terminal feed for both context and quota.
2. Run **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper** and enter the absolute path to Node 22.15 or later. Statumo writes a launcher named `statumo-gemini-statusline` in its storage folder, beside the Codex launcher, and shows the command that runs it, which **Copy Gemini Command** copies. Statumo rewrites the launcher when it updates.
3. Save any existing `statusLine` value from `~/.gemini/antigravity-cli/settings.json`. Add or update that entry with the launcher's path in single quotes, since the path has a space in it.

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "'/Users/you/Library/Application Support/Code/User/globalStorage/jacobcassidy.statumo/launchers/statumo-gemini-statusline'",
       "stack_with_default": true
     }
   }
   ```

   If you already use a custom command, keep its other settings and pipe the launcher into the existing command. Set `command` to `'/path/to/statumo-gemini-statusline' --passthrough | (your-existing-command)`. The helper forwards the original input bytes to your formatter.

4. Restart the Antigravity terminal session in the workspace. Run `/usage` there for a fresh account reading. Statumo picks up the feed on its next scan and shows an estimated context token count based on the percentage and window size.

The helper writes one reading for each account, chat and folder. Once a day, Statumo deletes the readings that haven't changed in 30 days from the folder in `statumo.gemini.statusLineHelperDirectory` and from the default `statumo-v1` folder, as long as the folder is readable by you alone.

Antigravity's `statusLine` names the launcher of one VS Code build and profile, whose Statumo keeps it current. When Node or the helper is missing, the launcher prints nothing, or with `--passthrough` passes its input on unchanged, so your status line keeps working.

To keep the quota from `agy usage` and add only the plan, skip step 1. The helper then needs to write to its default `~/.gemini/antigravity-cli/statumo-v1` folder. Statumo reads the plan there each time it runs `agy usage`, using only readings from the last 7 days. After you switch accounts in the CLI, the **Plan** row can show the previous account's plan for up to 7 days, until a terminal session reports the new account.

To remove the integration, restore the previous `statusLine` value or remove the added entry, clear `statumo.gemini.statusLineHelperDirectory`, and restart the terminal session. You can then delete the helper's `statumo-v1` readings directory.

## Settings

Run **Statumo: Open Settings** from the VS Code Command Palette to open the Settings editor filtered to Statumo.

| Setting | Default | Description |
| --- | --- | --- |
| `statumo.statusBarOrder` | `["claude", "codex", "gemini"]` | Left-to-right order of Claude, Codex, and Gemini. Omitted items follow the listed ones in default order. Reload the window to apply changes. |
| `statumo.warningThreshold` | `25` | Percent left in any rate-limit window at or below which an item uses the warning background. |
| `statumo.errorThreshold` | `10` | Percent left in a shared 5-hour or weekly rate-limit window at or below which an item uses the error background. |
| `statumo.showTimeUntilReset` | `true` | Show a countdown beside each limit’s percentage in the hover, such as `4h 30m`. |
| `statumo.highlightWaitingChats` | `false` | Color an item with the `statumo.waitingForeground` theme color while its chat waits for your approval or answer. |
| `statumo.contextIdleHours` | `4` | Hours a chat may go without activity before its context stops showing. `0` always shows the last chat's context. |
| `statumo.timeFormat` | `12h` | The clock the hover shows reset times on: `12h`, such as `2:30 PM`, or `24h`, such as `14:30`. |
| `statumo.<provider>.enabled` | `true` | Show the provider's status bar item. Set independently for `claude`, `codex`, and `gemini`. The Gemini item appears only once Antigravity supplies a reading. |
| `statumo.<provider>.statusBarLabel` | `text` | Show the provider name (`text`), provider icon (`icon`), or icon followed by name (`iconAndText`). Set independently for `claude`, `codex`, and `gemini`. |
| `statumo.<provider>.statusBarLayout` | `standard` | Show a three-ring icon (`standard`) or separate rings and percentages (`expanded`). Claude's standard layout adds a separate Fable ring when available. Set independently for `claude`, `codex`, and `gemini`. |
| `statumo.claude.statusBarClickCommand` | `claude-vscode.focus` | The command a click on the Claude Code item runs. |
| `statumo.claude.configDirectoryOverride` | `""` | The Claude config folder. Empty uses `CLAUDE_CONFIG_DIR`, then `~/.claude`. Naming `~/.claude` uses it even when `CLAUDE_CONFIG_DIR` points elsewhere. Statumo reads this folder and runs Claude Code with it. |
| `statumo.claude.usageCheckInterval` | `15` | How often, in minutes, Statumo has Claude Code fetch your usage again, so the Fable limit stays current. Runs only after Claude Code has been used since the last fetch, at most every 5 minutes. `0` turns it off. User settings only. |
| `statumo.claude.fetchAvailableUsageResets` | `true` | Ask Anthropic how many usage resets your subscription has after each usage fetch, and show them in the hover. `false` sends no request, and the hover leaves out **Usage Resets**. User settings only. |
| `statumo.codex.statusBarClickCommand` | `chatgpt.openSidebar` | The command a click on the Codex item runs. |
| `statumo.codex.homeDirectoryOverride` | `""` | The Codex home folder. Empty uses `CODEX_HOME`, then `~/.codex`. |
| `statumo.codex.fetchLimitsFromAppServer` | `true` | Read Codex's current limits and usage resets from the Codex app server. `false` starts no app server: the item shows the limits in Codex's session logs, and the hover leaves out **Usage Resets**. User settings only. |
| `statumo.gemini.statusBarClickCommand` | `antigravity.panel.focus` | The command a click on the Gemini item runs. |
| `statumo.gemini.executablePathOverride` | `""` | Absolute path to `agy`. Empty tries the default install under `~/.local/bin/`, then the copy an Antigravity editor extension installs under `~/.gemini/bin/`, and then PATH. |
| `statumo.gemini.statusLineHelperDirectory` | `""` | Optional terminal snapshot directory. Empty selects account quota from the standalone CLI command. |
| `statumo.gemini.fetchQuotaAutomatically` | `true` | Fetch Antigravity CLI quota every five minutes while the window has focus. User settings only. |

The four settings that stop a source, `statumo.claude.usageCheckInterval`, `statumo.claude.fetchAvailableUsageResets`, `statumo.codex.fetchLimitsFromAppServer` and `statumo.gemini.fetchQuotaAutomatically`, can be set in your user settings only, so a project's `.vscode/settings.json` can't turn a source back on that you switched off. Each applies to every VS Code profile and every remote window, such as SSH or a dev container, and Settings Sync carries it. VS Code keeps these settings in the default profile's settings: the Settings editor saves them there from any profile, and a value typed into another profile's `settings.json` has no effect, which VS Code marks in the editor.

Statumo works in Restricted Mode windows. There it ignores a workspace's value for the three `statusBarClickCommand` settings and the three `enabled` settings, so an untrusted project can't pick the command a click runs, or turn on an item you switched off, which would start its programs. A trusted workspace can still set them, to hide an item in one project, for example. Claude Code itself is off in Restricted Mode, so there the Claude item's default click shows VS Code's `command 'claude-vscode.focus' not found` error.

## Commands

- **Statumo: Refresh Usage** re-reads local usage right away. Statumo also refreshes every 3 seconds in every window and whenever a window regains focus. Most refreshes check only the Codex logs likely to have changed. Every recent Codex log is checked every 2 minutes, when the window regains focus, and when you run this command.
- **Statumo: Fetch Claude Code Usage Now** has Claude Code fetch your account's usage right away, which updates every limit, including the weekly Fable limit. The refresh icon at the right of the Claude hover's title runs it too.
- **Statumo: Fetch Codex Usage Now** reads Codex's current limits from the Codex app server right away. The refresh icon at the right of the Codex hover's title runs it too.
- **Statumo: Fetch Gemini Usage Now** runs Antigravity's account quota command. With the terminal feed selected, run `/usage` in the terminal that supplies the reading.
- **Statumo: Install or Update the Usage Mod for Claude Code** installs the Usage mod that ships with Statumo, or points its marketplace at Statumo's copy and updates it when it's older or its folder is gone. When Claude Code runs a newer Usage mod, as after you go back to an earlier Statumo, it says so and asks whether to use the one this version ships instead.
- **Statumo: Remove the Usage Mod for Claude Code** uninstalls the Usage mod and removes its `statumo` marketplace from Claude Code after you confirm, checks that both are gone, and turns off the install offer in this VS Code build and profile. It then offers to delete the mod's files.
- **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper** asks for the path to Node, writes the launchers that [Codex waiting status](#enable-codex-waiting-status) and the [Gemini status-line helper](#enable-gemini-terminal-context) run, and shows their paths. Statumo rewrites them when it or the Codex extension updates.
- **Statumo: Show Integration Diagnostics** opens a read-only report, with nothing to save, even when an item has nothing to show. For each provider that's on, it lists each input Statumo reads, whether it's available or switched off, when it was last tried, how long that took, when it last succeeded and last gave a reading, why it failed as a reason code, and when it's tried next while it waits after failures. It also gives the source of each reading on display, what the last Usage mod check found, a step to try for each failure, and the versions of Statumo, VS Code, and each provider's program beside the newest version Statumo was checked with. The **Report an Issue** button on the report's title bar opens VS Code's issue reporter for Statumo with the report as the issue's body, where you read it before sending. When feedback is off in VS Code, the editor has no issue reporter, or it fails to open, Statumo copies the report to the clipboard and says where to paste it.

## Troubleshooting

While a source Statumo runs on its own keeps failing, Statumo tries it less often. The first failure keeps the usual wait, and each further failure in a row doubles it, up to an hour, with up to a tenth more at random so machines don't all try again at once after an outage. A success brings back the usual wait. That covers `claude -p /usage`, Claude's reset request, `agy usage`, and the Codex app server, which also isn't read on focus while it waits. A program that isn't installed keeps the usual wait, so one you install shows at the next interval. When Anthropic answers the reset request with a 429 and says how long to wait, Statumo runs neither `claude -p /usage` nor the reset request on its own until then, for up to an hour. Every window, and a window after a reload, waits too. A fetch you start yourself, from a hover's refresh icon, a **Fetch … Usage Now** command, or **Statumo: Use a Codex Usage Reset**, always runs.

To see which source is failing and why, run **Statumo: Show Integration Diagnostics**. It names the switch below for a source that keeps failing.

When a Claude Code, Codex or Antigravity update breaks one of Statumo's sources before Statumo ships a fix, switch off just that source. The rest of the item keeps showing.

| Source | Switch that stops it | What the item shows without it |
| --- | --- | --- |
| `claude -p /usage`, which refreshes Claude's cached usage | `statumo.claude.usageCheckInterval` set to `0` | The Usage mod's 5-hour and weekly limits, and the Fable limit Claude Code last fetched on its own, such as when you run `/usage` |
| Claude's reset request to `api.anthropic.com` | `statumo.claude.fetchAvailableUsageResets` set to `false` | Everything but **Usage Resets** |
| The Usage mod for Claude Code | **Statumo: Remove the Usage Mod for Claude Code** | The limits Claude Code last fetched, with no context or chat status |
| The Codex app server | `statumo.codex.fetchLimitsFromAppServer` set to `false` | The limits in Codex's session logs, with no **Usage Resets** |
| The Codex waiting wrapper | Restore the previous `chatgpt.cliExecutable`, or clear it, and reload | The session logs' working or idle status, without the waiting arrow |
| `agy usage` in the background | `statumo.gemini.fetchQuotaAutomatically` set to `false` | Gemini's quota only once you run **Statumo: Fetch Gemini Usage Now** or click the hover's refresh icon |
| The Gemini status-line helper | Clear `statumo.gemini.statusLineHelperDirectory` | Gemini's quota from `agy usage`, without terminal context |
| Everything for one provider | `statumo.claude.enabled`, `statumo.codex.enabled` or `statumo.gemini.enabled` set to `false` | No item for that provider |

To go back to an earlier Statumo, open the Extensions view, click the gear beside Statumo, choose **Install Specific Version…**, and pick the version. Do it in every VS Code build that runs Statumo, such as VS Code, Insiders and Cursor. The Usage mod goes back with it: once VS Code deletes the newer version's folder, Statumo points the `statumo` marketplace at the earlier version's copy of the mod, and **Statumo: Install or Update the Usage Mod for Claude Code** does it at once, after asking. A build that still runs the newer Statumo puts its newer mod back at its next check.

A change to how Statumo reads Claude Code, Codex or Antigravity comes out as a pre-release first, and as a release once it has run for a week without a reported problem. To try it early, open the Extensions view, select Statumo, and click **Switch to Pre-Release Version**. VS Code then keeps that build on the newest version, pre-release or release. To leave, click **Switch to Release Version**. Switching back puts the release's Usage mod back too, as going back to an earlier Statumo does, so do it in every VS Code build that switched.

## Privacy

Statumo reads files on your machine, runs Claude Code, Codex, and Antigravity programs, and makes a read-only request to Anthropic for Claude reset availability.

What runs without asking:

- **Reading files.** Statumo reads the Usage mod's files, the end of the followed Claude Code session's transcript for its title and of the newest session's transcript for usage-limit stops, Codex's session logs and session index, and the two sign-in files below.
- **Sign-in files.** `~/.claude.json` and `~/.codex/auth.json` also hold an API key and sign-in tokens. Statumo keeps only the plan, the billing type, whether a key is saved, the Claude account ID, and Codex's `auth_mode` and account ID. The account IDs stay in memory. Statumo reads the Codex account ID from `auth.json`, or from the Codex app server's answer when Codex keeps its sign-in in the system keyring.
- **Sign-in changes.** To notice a sign-in change, Statumo saves fingerprints of the Claude and Codex account IDs, never the IDs themselves, and when it noticed the last change. For Claude, that's in the extension's profile storage, for each machine and Claude config folder. For Codex, it's in a `codex-sign-in-` file for each Codex home in Statumo's storage folder, holding the fingerprint of the account `auth.json` last named and of the current account, and in the shared app server reading, which names its account by the fingerprint.
- **`claude -p /usage`.** Statumo refreshes a known subscription when the window first gets focus to load its usage resets, unless `statumo.claude.fetchAvailableUsageResets` is off. After that, it refreshes every 15 minutes while the window has focus if Claude Code has been used since the last fetch. `statumo.claude.usageCheckInterval` sets how often, and `0` turns automatic refreshes off. It's skipped for an API key.
- **Claude reset inventory.** After a Claude usage refresh, Statumo reads the selected subscription's access token from the macOS Keychain or its `.credentials.json` file and sends it in a header to `api.anthropic.com` to check the available resets. The grants are held in memory for the signed-in profile. The access token is used only for that request. Turn off `statumo.claude.fetchAvailableUsageResets` to keep Statumo from reading the token or sending it to Anthropic.
- **`codex app-server`.** Every 5 minutes while a window has focus, and on opening or focusing a window if there's no reading from the last minute, Statumo asks the Codex app server for your limits and usage resets. Turning off `statumo.codex.fetchLimitsFromAppServer`, or the Codex item with `statumo.codex.enabled`, stops it. Statumo saves the latest limits and reset details locally in the extension's profile storage so other windows can display them, with a fingerprint of the account they belong to.
- **`agy usage`.** Antigravity checks account quota using its existing sign-in. Statumo keeps only Gemini's reported quota and reset times in memory, and the command starts no model turn. When the Gemini status-line helper has saved readings, Statumo also reads the plan from them.
- **Pruning.** Once a day, Statumo deletes the Usage mod's session files, `*.json` in `statumo/sessions/` in the Claude config folder, that haven't changed in 30 days, and the status files in each session's `.status` folder beside them that haven't changed in a day, with any folder left empty. It also deletes the Gemini status-line helper's readings that haven't changed in 30 days, and its temporary files more than a day old, from the folder in `statumo.gemini.statusLineHelperDirectory` and the default `~/.gemini/antigravity-cli/statumo-v1` folder, only when the folder is readable by you alone.
- **Checking and updating the mod.** At the first start after an update, at most once a day otherwise, when the marketplace's folder is gone, and when the Claude item is turned on, Statumo runs `claude --version`, `claude plugin list` and `claude plugin marketplace list`. When the folder the `statumo` marketplace names is gone or fails to load, holds an older Usage, sits outside any VS Code extensions folder, or is this VS Code's previous Statumo after an update, it runs `claude plugin marketplace add` to point the marketplace at its own copy, and `claude plugin update` and `claude plugin list` to update the installed mod to match, since Claude Code runs the mod from that folder. It keeps, in the extension's profile storage, when the last check ran and whether it finished, Statumo's folder and the marketplace's folder then, whether the mod was installed, and whether it failed to load, as a yes or no, never Claude Code's own messages. It also keeps the Claude Code version it found and when, as a usage refresh that reads the reset inventory does, so it can tell a Claude Code too old for the mod.
- **Waits after failures.** While a source keeps failing, Statumo keeps how many times in a row it failed, when it tries next, and when a 429 from Anthropic asks it to hold off until, for each machine. For Claude Code and Antigravity, that's in the extension's profile storage, by Claude config folder. For the Codex app server, it's in a `codex-waits-` file for each Codex home in Statumo's storage folder, and the file is deleted once a read succeeds.
- **Machine ID.** Statumo keeps a random ID in `machine.json` in its storage folder, on the machine the extension host runs on, so what it saves for each machine stays apart between a local window and a remote one.

Statumo runs every program in a private folder that it creates in its own storage, readable only by you, so no project's or other user's Claude Code or Codex settings load into them.

What waits for you:

- Installing the Usage mod, which Statumo offers and does only once you choose **Install**. Once it's installed, Statumo updates it as above.
- Removing the Usage mod, which Statumo does only once you confirm. It runs `claude plugin uninstall`, `claude plugin marketplace remove` and both lists, and keeps in the extension's profile storage that the mod was removed and that the install offer is off. It deletes the `statumo` folder in the Claude config folder only when you choose to and confirm.
- Running **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper**. It writes two launchers, shell scripts readable only by you, in `launchers/` in Statumo's storage folder, and keeps the Node path you enter in the extension's profile storage. They name that Node, the installed Statumo and Codex extensions, and the extensions folder, and Statumo rewrites them, and only them, when it starts after an update. Statumo changes `settingsSync.ignoredSettings` only when you choose **Keep Out of Sync**.
- Setting up the optional Codex wrapper. It forwards the IDE and CLI messages and writes the profile path, thread IDs, activity, waiting reasons, confirmation time, and format version to a private file under `statumo-waiting-v1/` in that Codex home. Each file name identifies its writer using a process ID and a random suffix. Chat text, prompt contents, and answers stay on the forwarded connection. Clean exits remove the writer's files, and a later wrapper start can prune expired files from dead writers.
- Setting up the optional Gemini terminal feed. The helper writes the workspace folder, chat title, model, context, quota, plan, and reading times into a user-only directory. It fingerprints the account email and leaves credentials, prompts, and transcripts out of the snapshots.
- Using a Codex usage reset, which Statumo does only once you confirm. Before it sends the request, Statumo saves the reset's ID, the request's key, the reset's expiry, and when each request went out and from which window, by a random ID, in a file in the Codex home readable only by you. The file is named `statumo-reset-` followed by a fingerprint of the Codex account ID, never the ID itself, and Statumo deletes it once the reset's outcome is known.
- Fetching usage now, from the refresh icon or the **Fetch … Usage Now** commands.
- Showing the diagnostics report. **Statumo: Show Integration Diagnostics** runs `claude --version`, `codex --version` and `agy --version` for each provider that's on, in the private folder, each stopped after 5 seconds, and keeps only the version each prints. The report is built from a fixed list of fields and holds no paths, file contents, chat titles, account or reset IDs, email addresses, or credentials. It stays on your machine until you choose **Report an Issue** and send the issue yourself.

Session titles and folders appear only in the hover tooltip. At its default levels, the Statumo output channel names an input that failed and its reason code, such as `Claude Code input limits failed: invalidResponse.`, and leaves out paths, reset IDs, and the text of file errors and programs' messages. That text appears only at the Debug level, which you choose with **Developer: Set Log Level…**.

## Development

Run the tests with `npm test`, which needs Node 22.15 or later and prints only failures (`npm run test:verbose` lists every test), and lint with `npm run lint`, which checks the documentation and spacing rules in `AGENTS.md` with ESLint and the repository's own rules in `scripts/lint/`. `npx eslint --fix .` fixes most spacing problems. The unit tests load a fake `vscode` module from `test/support/` in place of VS Code's, and run fake Claude Code and Codex programs, so they never touch your accounts or files. `npm run test:extension` runs a smoke test inside VS Code, which it downloads to `.vscode-test/` on the first run: it activates Statumo, runs its refresh command, verifies that canceling a Codex usage reset consumes nothing, and checks the Usage mod. It runs fake Claude Code and Codex programs with empty profiles, so it never touches your accounts or files. It runs on the newest stable VS Code unless `STATUMO_VSCODE_VERSION` names another version, such as `1.101.0`. CI runs all three and packages the extension on every push to `main` and every pull request, on Ubuntu with VS Code 1.101.0, the oldest version Statumo supports, and the newest stable release, and on macOS with the newest. Dependabot proposes updates to the workflow's actions, which are pinned by commit, and to the npm dependencies, once a week. The progress rings and logos in the status bar come from an icon font that `npm run build:icons` builds from the shapes drawn in `scripts/icons/`, adding the color table that dims each working logo and paints each waiting logo and its arrow as two layers. The script also rewrites `contributes.icons` in `package.json` to match. Build a package with `npm run package`, or build and install it into VS Code with `npm run install:local`. Both use the [`@vscode/vsce`](https://github.com/microsoft/vscode-vsce) that `npm install` adds. The package holds only the files listed under `files` in `package.json`.

Agent hooks and git hooks keep a journal of the prompts that coding agents handle in this repository. `npm install` turns the git hooks in `.githooks/` on. Each prompt gets an entry in that day's file under `docs/journal/`, written into the commit it led to, and items in `docs/tasks/TODO.md` move from Next to In Progress and out as agents take and finish them. `node scripts/journal.js doctor` prints what's wrong with the setup, or nothing when all is well.

The Usage mod for Claude Code lives in `claude-mod/`, which is also its `statumo` marketplace: `claude-mod/.claude-plugin/` holds both the mod's `plugin.json` and the `marketplace.json` that lists the folder itself. The folder ships in the extension package, so Statumo can install the mod. Bump the mod's version in `claude-mod/.claude-plugin/plugin.json` whenever it changes, since Statumo updates an installed mod only when the version that ships is newer than the one Claude Code runs, unless the marketplace's folder is gone, fails to load, or sits outside an extensions folder. Statumo runs no check from a development folder, so an Extension Development Host leaves the marketplace alone; the install command still points it at the checkout. The mod's [README](claude-mod/README.md) documents the files Statumo reads and how to validate the mod.

## Trademarks

Claude is a trademark of Anthropic. OpenAI and Codex are trademarks of OpenAI. Gemini and Antigravity are trademarks of Google. Statumo uses these names to label each tool's usage.
