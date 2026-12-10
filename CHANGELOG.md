# Changelog

All notable changes to Statumo are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper**, which asks for the path to Node once and writes the launchers that `chatgpt.cliExecutable` and Antigravity's `statusLine` command run, in Statumo's storage folder, whose path stays the same across updates. It offers to keep `chatgpt.cliExecutable` out of Settings Sync, which would carry it to machines without the launcher.
- Leave the 5-hour limit out of Claude's status bar item, hover, and screen reader label when Claude Code reports that the plan has none, as with Ultra, instead of showing it as not reported yet. Claude's compact icon then shows context inside, the weekly limit in the middle, and the Fable limit outside, in place of the separate Fable ring.
- Show a separate star-marked Fable progress ring next to Claude's compact three-ring icon when a Fable limit is available.
- Add **Statumo: Open Settings** to the Command Palette to open the Settings editor filtered to Statumo.
- Add `statumo.statusBarOrder` to reorder the status bar items. The default left-to-right order is Claude, Codex, and Gemini.
- Add a compact status bar layout per provider with three concentric rings for context, the 5-hour limit, and the weekly limit. Both layouts let you show the provider icon, its name, or both.
- Show Gemini's plan in the hover's **Plan** row exactly as Antigravity names it, such as Antigravity Starter Quota. It comes from the optional status-line helper's readings, also when `agy usage` supplies the quota, and is hidden when those readings come from more than one account. The helper keeps a known plan when Antigravity leaves it out of a reading, as it does while a session starts.
- Show Gemini’s Antigravity quota in a third status bar item, with the five-hour and weekly limits, reset times, and a refresh command. An optional Antigravity CLI status-line helper adds context for the latest terminal chat in the workspace.
- Show the number of available Claude usage resets and their soonest expiry in the Claude hover, with a link to Claude's Usage settings.
- Stop showing a chat's context once it has gone 4 hours without activity, since neither tool marks a chat as closed: the item shows an empty context ring, a screen reader reads it as no recent chat, and the hover says when the last chat was used. The `statumo.contextIdleHours` setting sets how long, and `0` turns it off.
- Show whether the Claude Code session the item follows is working or idle with the Claude logo that starts the item: during a turn the full-size logo dims to half strength under VS Code's spinning loading icon, which keeps its full color, and the logo stands alone otherwise. The spin is VS Code's own, so the item's hover stays open while a session works. The Usage mod 0.4.0 records each session's activity and rewrites a working session's file every minute, and Statumo counts a working session as idle once it goes 3 minutes without a write.
- Cross the Claude logo, dimmed to half strength, with a still, left-pointing arrow at full strength while the Claude Code chat the item follows waits for your approval or answer, including on a subagent's approval. The hover's **Chat Status** row and the screen reader label say what it waits for, and its context stays visible however long it waits. It needs Claude Code 2.1.333 or later and the Usage mod 0.5.0, which writes each Claude Code process's wait to its own status file and confirms it every minute, so Statumo shows no arrow when two processes report the same chat and clears it 3 minutes after a process quits.
- Add opt-in Codex waiting status on macOS arm64 using a wrapper around the VS Code extension's bundled CLI. The status bar shows the waiting arrow for approvals and questions, and the hover and screen reader label say what the chat is waiting for. Setup was verified with Codex extension 26.1123.101703.
- Add the `statumo.highlightWaitingChats` setting, off by default, which colors a waiting chat's item with the new `statumo.waitingForeground` theme color.
- Dim the Codex logo to half strength under VS Code's spinning loading icon while the Codex session the item follows is working, from the start of a turn in its log until the turn's end, counting a session as idle after 10 minutes without a log write.
- Show Codex usage resets in the Codex hover: which one expires next across from the section's heading, and how many are left with a **Use reset** link across from the count, and a **Statumo: Use a Codex Usage Reset** command that uses the one expiring soonest after you confirm. Statumo reads the resets again from the Codex app server before it asks, so the confirmation never names a reset from an earlier or failed read, or from another Codex home folder.
- Read Codex's current limits from the Codex app server every few minutes, using the program the Codex extension ships for this platform, and show them when they're newer than the session logs' limits, or before Codex has written any session log.
- Keep Claude's weekly Fable limit current by having Claude Code fetch the account's usage again every 15 minutes once it's been used since the last fetch, running `/usage` in the background without using tokens or leaving a session behind. The `statumo.claude.usageRefreshMinutes` setting sets how often, and `0` turns it off.
- Add a refresh icon at the right of each hover's title that fetches the tool's usage right away, and the **Statumo: Fetch Claude Code Usage Now** and **Statumo: Fetch Codex Usage Now** commands that do the same.
- Link the extension's page to its GitHub repository, issues, and README.
- Show each provider’s icon and usage title in its hover.

### Changed

- Name the format of every file Statumo, its helpers, and the Usage mod write, so two versions of Statumo can run at once, as when a window hasn't reloaded after an update or VS Code and Cursor share one Claude profile. A file in a format this version can't read is skipped, keeping its last reading, instead of being read as if it were in its own format, and files from earlier versions still read. A format changes only when an older reader would misread the file, and every reader learns a new format a version before any writer uses it. The Usage mod 0.6.0 names its files' format; its README describes the rule.
- Read `true` in `statumo.claude.usageRefreshMinutes`, or any other value that isn't a number or text that reads as one, as off, where `true` fetched every 5 minutes. Read the text `"false"` in `statumo.claude.enabled`, or any other value that isn't `true` or `false`, as off for the Usage mod offer as well as the item.
- Work in Restricted Mode windows, where a workspace can't set the command a click on an item runs or turn on an item you switched off. Statumo now runs every program in a private folder in its own storage, so no project's Claude Code or Codex settings load into them.
- Name Claude's Max 20x plan Ultra in the hover, its new name.
- Use the warning background when Claude's weekly Fable limit is low or full, with shared limits taking priority. A dimmed, italic note in the hover says when Fable reaches its limit and whether the other models are still available.
- Use Codex as the provider name throughout Statumo, including the **Codex Usage** hover title.
- Show the working spinner or waiting arrow after a text-only provider name. Idle chats show just the provider name in the label.
- Give the compact status bar rings a uniform thickness, with unused portions dimmed and used portions at full opacity.
- Show reset countdowns next to each limit's percentage by default, updating together each minute and using only nonzero weeks, days, hours, and minutes.
- Show VS Code's loading spinner in place of the refresh icon in the Claude and Codex hovers while usage is being fetched.
- Rename the hover's **Last Activity** row to **Chat Activity**, since it shows when the followed chat was last active rather than any activity in the folder.
- Show **Chat Activity** as the last row in the hover footer.
- Automatically compact a status bar item at its 5-hour or weekly limit to the provider icon and **Resets** followed by the reset time, in the theme's error foreground color. The label follows the clock setting and adds the date for later resets.
- Show a dimmed Statumo label on the right of each usage hover title, beside a smaller refresh icon when available.
- Describe in the README's privacy section every program Statumo runs, when each runs without asking, which settings turn each off, and what Statumo keeps from the sign-in files it opens.
- Check only the Codex logs likely to have changed on most refreshes: new logs, logs changed in the last hour, and this workspace's logs. Every recent log is checked every 2 minutes, when the window gets focus, and on **Statumo: Refresh Usage**.
- Leave out Codex limits from session logs that haven't changed in more than a week, since every window they report has reset, and stop scanning those logs for them.
- Start the Claude Code item with the Claude logo in place of the name Claude, and the Codex item with the Codex logo in place of the name Codex.
- Mark the hover's **Usage Resets** section with a gift icon instead of a restart icon, which looked like a button.
- Label the hover time of a limit whose reset has passed with `Last reset` instead of `Reset`, as in `Last reset today at 9:00 AM`.
- Replace the extension icon's three gauges with a single gauge whose arc runs from green through amber to red, drawn on a transparent background, and keep its source as `images/logo.svg`.

### Fixed

- Keep the opt-in Codex wrapper and Gemini status-line helper working after Statumo or the Codex extension updates, where a launcher left naming a deleted folder stopped Codex from starting in VS Code. Statumo rewrites the launchers it wrote when it starts. Until then, the Codex launcher runs the newest Codex CLI that VS Code isn't about to delete, directly when Node or the wrapper is missing, and the Gemini launcher passes its input on unchanged with `--passthrough` and otherwise prints nothing. The wrapper now exits with a failure code when it can't start Codex, where it exited with 0.
- Keep the Usage mod from holding up Claude Code while it writes its files. The mod 0.6.0 passes each event on at once and writes in the background, one file at a time in the order the events arrived, so a slow or full disk, or a slow answer from Claude Code, no longer delays the start of a turn or a session. It gives up on an answer from Claude Code after 10 seconds, keeping the last context. When a session ends, it waits at most 500 milliseconds for its last writes, and where Claude Code supports it, a `claude -p` run waits for them at its exit. A session ended by `/clear` is marked idle in its own file, even when the next session has started by the time the write runs.
- Send a Codex usage reset that gets no answer, or an error that doesn't say whether it went through, again with the same key, which can't use a second reset, instead of showing **Couldn't reset** and offering the next reset with a new key. Statumo saves the reset's ID and key in the Codex home before the first request, so the next run in any window, VS Code build or profile checks the same reset first and offers no other until its outcome is known, and a reset another window is using isn't sent twice. Messages say whether the reset was used, wasn't used, or may have been used, without the app server's raw error text, which goes to the debug log.
- Stop showing Codex usage resets that have expired in the hover's **Usage Resets** section, lowering the count to match, and say when the resets were read once that's more than 10 minutes ago. When the Codex app server answers with limits or resets in a shape Statumo can't read, only that part keeps its last reading, with the time it was read, so the resets still show and can be used when only the limits change. Live limits and resets read more than 7 days ago no longer show, an API-key sign-in's refusal no longer counts as a failure, and Statumo reads the `codex` bucket of the app server's answer first.
- Keep Gemini's quota visible when one `agy usage` run fails, gets no answer, or answers with an error, instead of hiding the item until the next run succeeds. The quota keeps the time it was read, a window whose reset passes meanwhile shows an empty ring, and **Statumo: Fetch Gemini Usage Now** says the refresh failed and the quota shown is from an earlier reading. The terminal feed likewise keeps its last readings when its folder can't be read.
- Keep Claude's **Usage Resets** visible when one reset request fails, gets no answer, or comes back with a 429 or a server error, or when the Keychain read is denied or times out. Statumo clears them when Anthropic says the sign-in isn't valid, or no sign-in is stored.
- Keep showing a provider's limits when one of its files, such as a session title index, a transcript, or a sign-in file, can't be read or has a shape Statumo doesn't recognize. Only that file's part keeps its last value, and Statumo reads the file again at the next refresh, so a fixed permission takes effect without waiting for the file to change. A limit kept this way shows as not reported once its reset passes, not as 0%.
- Show only Codex's own limits in the Codex item. Codex's session logs also hold a second limit bucket, such as a per-model one, and its readings no longer replace Codex's 5-hour and weekly limits. A usage-limit error that follows a reading for another bucket, which Codex raises when one model reaches its limit and the others still work, no longer shows Codex's limit as full.
- Start Statumo when a setting has a value of the wrong type, such as a number in `statumo.codex.homeDirectory`, instead of showing no items and no commands. Statumo uses the setting's default, or treats a setting that turns something off as off, and says so once in the Statumo output. A part of Statumo that fails as it starts no longer stops the other items or the commands from starting, and a failure to draw an item is logged as one instead of as a failure to read its usage.
- Keep an item current while its usage can't be read: Statumo redraws the last usage against the current time, so a waiting arrow, a working spinner, and a reset time no longer outlast their expiry. A limit whose reset passes meanwhile shows as not reported, not as 0%, since Statumo couldn't see any new usage. The item hides when the workspace folders or the tool's profile change.
- Stop every program still running when Statumo stops. On macOS and Linux, a program that doesn't stop at its deadline is forced to, with any programs it started.
- Center the refresh icon and loading spinner vertically on the **Statumo** label in each hover's title.
- Stretch usage progress bars across the full hover width when longer text widens the hover.
- Keep Claude's 5-hour limit at 100% until the reset time in its limit message when the usage reading has an expired or missing reset time.
- Require Claude Code 2.1.326 or later for the Usage mod, in place of 2.1.304: earlier versions give the mod no `$.session.info()`, so it reported nothing. Statumo now reads the Claude Code version before offering or running an install or update, and names the version it needs instead of installing on an older one.
- Fetch Claude usage resets when the window first gets focus, even with a fresh usage cache.
- Keep status bar usage up to date in inactive windows. Windows in the same VS Code profile share Codex live usage for the same Codex home.

- Keep following a resumed Codex session whose log is filed under a day more than 30 days ago, instead of dropping it.
- Find the workspace of a Codex session whose log Statumo first read before Codex wrote its first line, instead of never matching it to the workspace.
- Read a Codex log again when it's rewritten at the same size, instead of keeping its earlier readings.
- Read and run Claude Code with the same profile. When `statumo.claude.configDirectory` names `~/.claude` while VS Code inherits a `CLAUDE_CONFIG_DIR` that points elsewhere, Statumo now runs Claude Code without that variable, instead of fetching usage and installing the Usage mod in the other profile. An inherited `CLAUDE_CONFIG_DIR` that names `~/.claude` now reads the account from the folder's own `.claude.json`, where Claude Code keeps it then.
- Show the Codex limits logged most recently, by the time each reading was logged, instead of the first reading in the most recently modified log, which could be older.
- Show Codex's fullest limit at 100% once Codex stops a turn at a usage limit, instead of the last reading it logged, such as 98%.
- Show Claude's 5-hour or weekly limit at 100%, and compact the item, once Claude Code stops a turn at that limit, instead of the last reading, such as 99%. Statumo finds the stop at the end of the followed session's transcript or the newest session's, and keeps the limit full until a later turn reports limits or the limit resets.

## [0.1.0] - 2026-11-23

### Added

- Show Claude Code and Codex context use and 5-hour and weekly limit use in the status bar, one item per tool that starts with the tool's name, kept side by side.
- Lead each percent with a circular progress ring that fills in 5% steps, marked inside by layers for context, a clock for the 5-hour limit, or a calendar for the weekly limit.
- Show Claude's weekly Fable limit, marked by a star, in the Claude Code item and hover once Claude Code reports one.
- Follow the latest session in the current workspace for context, and the account's latest reading for rate limits.
- Read the account usage Claude Code caches in `~/.claude.json` for the Fable limit, and show its 5-hour and weekly limits when they're newer than the Usage mod's. A cache that belongs to another account is ignored.
- Show a limit whose reset time has passed with no newer reading at 0%, with when it reset in the hover. A limit that hasn't been reported yet shows just an empty ring.
- Add a hover tooltip with a section and progress bar for context and each limit, session titles, token counts, when each limit resets, plan, and reading age. The limits' read time only shows when it differs from the last activity. The 5-hour limit shows just its reset time, as in `Resets at 2:30 PM`, and a weekly reset due today or tomorrow names that day, as in `Resets tomorrow at 9:00 AM`. Claude Code titles come from the end of the session's own transcript.
- Lead each hover section's title with its ring's symbol.
- Use the warning and error backgrounds on a tool when any window runs low, with configurable thresholds.
- Add settings for the clock the hover shows reset times on, 12-hour or 24-hour, and for adding how long until each reset.
- Run each item's configured click command, which opens the Claude Code or Codex panel by default.
- Ship the Usage mod for Claude Code inside the extension, and offer to install or update it through Claude Code's command line with one click, or with **Statumo: Install or Update the Usage Mod for Claude Code**. The mod writes each session's folder, transcript path, and context use, and the account's latest rate limits, to `~/.claude/statumo/` for Statumo to read. When Statumo updates, it points the `statumo` marketplace at the new version's copy of the mod.
