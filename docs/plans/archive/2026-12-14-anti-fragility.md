# Make Statumo resilient to provider changes and its own failures

## Implementation and verification

All 21 steps are done on `dev`, from `13b736f` (step 13, the first done) to `da2ab0f` (step 8, the last), with the VM findings recorded in `3bd8fbc`. Step 20 is a release process: the README says how to switch to the pre-release and back, and step 8 of the [pre-publish plan](../generated/pre-publish-plan.md) lists its steps for every release after 0.1.0. Each step's **Status** and **Outcome** below say what it found and what's left. Lint and the unit tests passed after every step. The VM checks that use fake programs passed on 2026-12-11.

What's left needs the user's accounts or a free VM, and is listed with step-by-step instructions in [Waiting for Jacob](../../tasks/waiting-for-jacob.md):

- Checks that need a signed-in account in the VM: step 3's `agy usage` with the network off, both of step 12's checks, step 6's real Codex chat and Antigravity status line, step 18's interactive sessions, and step 8's remote window, which shares the pre-publish plan's step 2 check.
- Checks that wait for room on the VM's disk: step 6's launchers across updates, with whether an uninstall keeps the global storage folder, step 18 on Claude Code 2.1.326, and step 21's three editors' versions confirmed from **About**.
- Step 11's scheduled workflow and step 21's CI matrix run once `dev` reaches `main` on GitHub.

The line references below point at the code as it was when each step was done.

## Original plan

## Context

Statumo reads files and runs programs that belong to Claude Code, Codex, and Antigravity. None of them promises a stable format, so any update can change or remove an input. The goal is that when one input fails, Statumo loses only what that input supplied, shows the rest with its true age, and says why something is missing.

Statumo's own parts can fail too. The mod and the helpers run inside the providers' tools, two versions of Statumo can read the same files, and a setting can hold a value of the wrong type. Phases 4 to 6 hold those failures to the same goal, and add ways to recover before a fix ships.

**What already holds.** Keep these, and don't rebuild them:

- The Codex and Claude fetches run off the refresh loop, and a failed one keeps the last reading ([live.js:672-675](../../../src/providers/codex/live.js#L672-L675), [usage-fetch.js:85-91](../../../src/providers/claude/usage-fetch.js#L85-L91)).
- Every program and request has a deadline: 30 seconds for `codex app-server`, 60 for `claude -p /usage`, 120 for the `claude plugin` commands, 20 for `agy usage`, 10 for the Claude reset request, and 5 for the Keychain read and `claude --version`, apart from the search for `claude` on the PATH, which step 13 limits.
- A JSON file caught mid-write keeps its last good reading ([cached-json.js](../../../src/files/cached-json.js)).
- Age is worked out when an item is drawn, so a limit past its reset, a working chat gone quiet, a wait gone unconfirmed, and context idle past the cut-off all expire without a new read ([levels.js](../../../src/usage/levels.js), [activity.js](../../../src/usage/activity.js)).
- A fetch that finishes after the profile changed is dropped ([live.js:533-534](../../../src/providers/codex/live.js#L533-L534), [gemini-usage.js:143](../../../src/host/gemini-usage.js#L143)).
- The helpers that run inside a provider's tool don't make it fail, apart from a launcher left naming a deleted folder (step 6). They swallow their own errors, though the Usage mod can still hold Claude Code up (step 12). The Codex wrapper relays every byte unchanged ([codex-waiting.test.js:129](../../../test/providers/codex-waiting.test.js#L129)). The status-line helper and the Usage mod swallow their own errors ([statusline.js:46-48](../../../src/providers/gemini/statusline.js#L46-L48), [register.js](../../../claude-mod/hooks/register.js)).

**What fails today.** Each row is a failure the extension produces as it is wired now:

| Input that fails | Shown today | Change | Step |
| --- | --- | --- | --- |
| Any read that throws, for any provider | The last drawing, as it stood at the last success | The last usage, redrawn against the current clock while the profile and folders are unchanged | 1 |
| One file that can't be read or has an unexpected shape, such as a title index, a transcript, or a sign-in file | Fails the provider's whole read | Only that input falls back to its last good value | 2 |
| A provider renames a field Statumo reads | A blank reading, as for an account with nothing to report, and no failure recorded | The input counts as failed where Statumo can tell the two apart, and keeps its last value | 2, 3, 4 |
| Codex reports a second limit bucket, such as `premium` | Its windows would show as Codex's 5-hour or weekly limit | Only the `codex` bucket is read | 2, 4 |
| `agy usage` gives no answer | Quota cleared and the Gemini item hidden | Quota kept until its windows reset | 3 |
| `agy usage` answers with an error | Quota cleared | Cleared only when the error says the account is signed out | 3 |
| Claude's reset request gets no answer, or a 429 or 5xx | **Usage Resets** hidden until the next fetch | The last grants kept for the same account | 3 |
| Gemini terminal feed, account ambiguous | Workspace context without quota | None | |
| Codex app server | The logs' limits, and the last live reading with no age limit | The reading is dated, expired resets are dropped, and it's ignored after 7 days | 4 |
| A Codex reset that gets no answer, or an error that doesn't settle whether it was used | **Couldn't reset**, and a retry can spend a second reset | Sent again with the same key, which can't spend a second reset | 5 |
| An extension update, with an opt-in launcher set up | The launcher names a folder that's gone, and Codex can't start its CLI | Statumo rewrites the launcher, which runs Codex directly when the wrapper is missing | 6 |
| Codex waiting wrapper | The rollout's working or idle status, once a wait goes 15 seconds unconfirmed | None | |
| `claude -p /usage` | The last cache, or the mod's limits when they're newer | None, apart from the note in step 9 | |
| Claude Code too old for the Usage mod | Cached limits and no context, with a warning only at install | The hover and the report say why | 7, 9 |
| Claude Code newer than the Usage mod was checked with, and the mod reports nothing | Cached limits and no context, with no reason | The report shows the installed version beside the newest one checked | 7, 10 |
| A sign-in change | The previous account's readings, from any source that carries no account | Readings from before the change are ignored where Statumo can see the change | 8 |
| The status-line helper's plan, beside `agy usage` quota | The newest plan from a reading of any age, when every reading names one account | Only a plan read in the last 7 days | 8 |
| A slow file write in the Usage mod | Claude Code waits for it before a turn or session goes on, if it waits for a mod's handlers, which step 12 checks | Claude Code goes on at once, and the writes follow in order. Only a session's end waits for them, within the time Claude Code gives it | 12 |
| A program that ignores the stop at its deadline, or leaves programs it started | They keep running | Statumo stops the program's whole process group, and forces it after a grace period | 13 |
| A setting of the wrong type in `settings.json` | Statumo doesn't start | The setting counts as unset, or as off when it switches something off | 14 |
| A source that keeps failing | Tried again at its usual interval, forever | Each failure after the first doubles the wait, up to an hour, except for a program that isn't found | 15 |
| Gemini's status-line readings | Kept forever, and all read every 3 seconds in every window | Deleted after 30 days, and read again only when changed | 16 |
| A file written by another version of Statumo or the mod | Read as if it had the reader's format | Each file names its format, and a reader skips one that's too new or too old for it | 17 |
| `claude plugin list` output Statumo can't read | An offer to install the mod every day, even when it's installed | No offer | 18 |
| A Statumo update that ships a newer mod | Until the user accepts the update offer, the marketplace names the old folder. Once VS Code deletes it, new Claude Code sessions run no mod | The mod updates with Statumo, and a marketplace folder that's gone is noticed at the next start | 18 |

**Behavior to keep.** These already work. Where one has no test, add a regression test in the step that touches its code:

- A reading keeps the time it was observed. A failed attempt at noon leaves an 11:45 reading dated 11:45.
- Codex shows the newer of the logs' limits and the live limits ([codex-live.test.js:448](../../../test/providers/codex-live.test.js#L448)), and the logs alone when there's no live reading. The second has no test; step 4 adds one.
- A Codex reset is used only after a fresh read, in the Codex home that read came from, even when the setting changes meanwhile ([codex-resets.test.js:200](../../../test/host/codex-resets.test.js#L200)).
- Claude takes its 5-hour and weekly limits together from the newer of the mod and the cache, the Fable limit only from the cache, and ignores a cache that belongs to another account ([claude/index.js:27-43](../../../src/providers/claude/index.js#L27-L43), [account.js:168](../../../src/providers/claude/account.js#L168)).
- A limit stop counts until a later reading or its reset.
- After a reset time passes, Claude Code and Codex show 0% until the next reading, and Gemini shows an empty ring.
- Gemini's terminal feed follows the workspace's chat and takes quota only from that chat's account.

Each step is its own commit, and every commit follows `AGENTS.md`:

- `npm run lint` and `npm test` pass;
- every `.js` file follows the JSDoc and spacing rules;
- `CHANGELOG.md` and `README.md` are updated when users would notice the change.

Steps that open VS Code windows run in the `statumo-test` Tart VM, never on the host.

Each step has a status line. Update it as the work moves, and record what a check finds under its step.

**Reason codes.** A failure is kept as one of these codes, never as raw text:

- `timeout`: no answer by the deadline;
- `notFound`: a program that couldn't be started;
- `unreachable`: a request that couldn't connect, or that the service couldn't serve, as when the machine is offline or the service is down;
- `refused`: the provider answered with an error;
- `invalidResponse`: an answer or a file whose shape can't be read;
- `unreadable`: a file or folder that can't be opened;
- `unsupportedVersion`: a provider version Statumo can't work with;
- `newerFormat`: a file written by a newer Statumo or Usage mod, in a format this build can't read;
- `olderFormat`: a file written by an older Usage mod, in a format this build no longer reads;
- `unexpected`: a read that rejected for a reason no step planned for.

Steps 1 to 5, 7, 14, 17 and 18 keep the code where the failure is caught. Step 7 gives the hover and the diagnostics report one place to read them.

**Changed shapes.** The parsers skip what they don't recognize, so a renamed field doesn't throw. The reading goes blank, as it does for an account with nothing to report, and no failure is recorded ([scan.js:100](../../../src/providers/codex/scan.js#L100), [readings.js:44](../../../src/providers/gemini/readings.js#L44)). A provider change is likeliest to arrive this way. Every reader follows one rule:

- When the record a reader looks for is there but holds none of the keys the reader knows, the input counts as failed, with `invalidResponse`, and keeps its last value.
- A record that is absent, null, or empty is still an empty reading. Some accounts report nothing.

Steps 2, 3, 4 and 18 name the cases for their inputs. Three inputs can't be told apart this way, so step 7 reports when each last gave a reading:

- `limits.json`, where a list of kinds Statumo doesn't know is what a gateway account writes. A kind Statumo knows that has no percentage can be told apart, and step 2 covers it ([limits.js:39](../../../src/providers/claude/limits.js#L39));
- Gemini's quota, where missing buckets are what an account without Gemini quota gets ([readings.js:57](../../../src/providers/gemini/readings.js#L57));
- Claude's reset request, where an answer without an eligible reset program is what an account outside the program gets ([resets.js:118](../../../src/providers/claude/resets.js#L118)).

**Before publishing 0.1.0.** Steps 4, 5, 6, 12, 17 and 18 come first. Step 4 is already in the [pre-publish plan](../generated/pre-publish-plan.md). A Codex reset can't be undone, and a launcher left pointing at a deleted folder stops Codex from starting. Step 12 keeps the mod from slowing Claude Code down. Step 17 has to ship first, so every published build checks a file's format. Step 18 keeps the mod running after Statumo's first update. Step 19's change of scope for the two existing switches comes first too, since a scope is harder to change later, and so does step 21's new minimum VS Code. The other steps can follow the release.

---

## Phase 1: Contain failures

### 1. Redraw the last usage when a read fails

**Status:** Done. The VM check passed on 2026-12-11, and step 9's check showed a kept limit past its reset as **Unknown**.

**Problem.** When a tool's read rejects, the refresh loop logs the failure and skips the redraw ([refresh.js:192-219](../../../src/refresh.js#L192-L219)). The item keeps the text and hover built at the last success. A waiting arrow outlives its expiry, and a collapsed item keeps showing **Resets 2:30 PM** after 2:30. After a profile change, the item can keep the previous profile's drawing.

**Fix.**

- Each tool gives a scope key built from what its read depends on: the workspace folders, plus the Claude profile, the Codex home, or Gemini's feed folder and CLI path.
- The loop keeps each tool's last usage with its key. When a read fails and the key still matches, it redraws that usage with the current settings and clock. The view's existing rules then expire Claude's waits, working chats, and idle context.
- Mark a kept limit as expired once its reset time passes. When it has no reset time, mark it one window length after it was observed. Keep its observed time with it, as `observedAt`, the field step 7 also uses, so step 9 can show when it was last read. Until step 9, the view shows an expired limit as not reported.
  - Claude Code and Codex show 0% after a reset, in the item and in the hover ([segments.js:68](../../../src/view/segments.js#L68), [sections.js:90-93](../../../src/view/tooltip/sections.js#L90-L93)). That assumes a reader that would have seen new usage, so it applies only to what a successful read returns. During an outage, 0% would read as a fresh window.
  - A read that succeeds with an input's last good value doesn't count either. Otherwise the Fable limit from a usage cache that can't be read would show 0% for as long as the outage lasts.
  - Give each limit reading an `isKept` flag, which says the reading was kept after its source failed. It describes the reading, not an attempt, so it fits step 7's rule for `ToolUsage`. Step 1 sets it on the usage it redraws after a rejection, and steps 2, 3 and 4 set it on the values they keep, with the time each was observed. The view shows a kept limit past its reset as not reported, not as 0%, in the item and the hover. Gemini already shows an empty ring there.
  - The flag, its view rule and the expiry rule are shared code. Whichever of steps 1 to 4 is done first adds them, as with the reason codes. Otherwise step 4, which comes before 0.1.0, could set a flag nothing reads, and a kept live limit past its reset would show 0%.
  - The window-length rule also applies only to kept usage. Claude's idle 5-hour window reports usage with no reset time ([account.js:185-186](../../../src/providers/claude/account.js#L185-L186)) and must keep showing after a successful read.
- Some expiry rules are applied when the usage is read, so the view can't apply them to a kept usage. Each tool that has one gives an `age` function, which the loop runs on the kept usage before each redraw:
  - Codex drops a wrapper status that is more than 15 seconds old ([waiting.js:99](../../../src/providers/codex/waiting.js#L99)), along with `isActivityLive`. Without that, a kept session marked live never goes idle ([activity.js:69](../../../src/usage/activity.js#L69)). The wrapper's activity replaced the rollout's own ([codex/index.js:199](../../../src/providers/codex/index.js#L199)), so keep the rollout's activity beside it and put it back. Otherwise a kept session could show working for up to 10 minutes.
  - Claude works out its reset summary again from the kept grants, so an expired grant leaves the count and the next expiry ([claude-usage.js:132](../../../src/host/claude-usage.js#L132)). The grants live in the controller, so its `age` asks the controller for the summary through a function that never starts a fetch. The controller hands out a summary only for a matching account and config file ([claude-usage.js:124-132](../../../src/host/claude-usage.js#L124-L132)), so the kept usage carries both. `createTools` takes the summary function as a new option. For the test, `createClaudeUsage` takes a way to seed its grants, which step 1 adds. Step 3 adds the `fetch` seam, and the platform and `security` seams unless the pre-publish plan's step 1 or step 13 added them.
  - Codex leaves out expired resets, once step 4 adds that rule.
- When the key differs, or nothing is kept, the loop hides the item.
- A read that resolves `null` still hides the item at once, and clears the kept usage, so a later rejection can't bring back what came before it. `null` says there's nothing to show; a rejection says the read failed.
- Keep a rejected read as `unexpected` for the tool, with the time of the attempt and of the last read that succeeded. Step 7 reports it.

**Test.** In `test/refresh.test.js`, with a controlled clock, a tool whose read succeeds, rejects across a reset time and a wait's expiry, then recovers. Stub the tool's `read` to reject and keep its real `age` functions: after step 2, a real reader rejects only on an error nobody planned for, so a test built on a real failure would stop failing once step 2 lands. Verification lists this as an allowed injection. Check that:

- each failed pass redraws with the new time;
- a kept limit past its reset shows as not reported, not as 0%, in the item and the hover, after a rejected read;
- a kept Codex session marked live goes idle, and a kept Claude reset grant past its expiry leaves the count without a fetch;
- a read that resolves `null`, then a rejection, draws nothing;
- a kept Codex session falls back to the rollout's own activity once the wrapper's status is dropped;
- a scope change hides the item, and a failure on the first pass draws nothing;
- the failure is kept as `unexpected`, and cleared by the next read that succeeds;
- the other tools keep refreshing.

**Changelog.** `Fixed`: an item no longer keeps an expired waiting arrow or reset time while its usage can't be read.

**Outcome.** Step 1 was the first of steps 1 to 4 and the first to record a reason code, so it added the shared pieces the later steps use: `isKept` and `observedAt` on `LimitReading`, with `keepLimit` and `keepUsage` to set them ([model.js](../../../src/usage/model.js)); the expiry rule and the view rule, `isLimitExpired` and `shownLimit`, which the item, the hover, the warning level and the collapse all go through ([levels.js](../../../src/usage/levels.js)); and the reason codes with the changed-shapes rule, `recordShape` ([reasons.js](../../../src/usage/reasons.js)). The loop's `readFailure` gives the kept `unexpected` failure for step 7. A kept usage that throws while it's drawn hides the item; step 14 still separates drawing failures from read failures in the log.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148. The Usage mod's `limits.json` had the 5-hour limit at 40%, resetting in 75 seconds. Once Statumo had read it, `{not json` was written over it, and the check waited past the reset. The Claude item went from `40%` to the 5-hour icon with no percent, and the hover's 5-hour section said **Not reported yet**. The weekly 60% stayed, with no mark, which step 9 adds. As a control, a good file whose reset had passed showed `0%`. The file that couldn't be read put no line in `Statumo.log`, which step 10 records.

### 2. Keep one bad file from failing a provider's read

**Status:** Done. Nothing is left: step 7 collects the reason codes the readers now keep through each reader's `failures()`.

**Problem.** The readers don't isolate their inputs.

- Listing a folder and stat-ing a file rethrow every error except a missing file ([files.js:79-114](../../../src/files/files.js#L79-L114)), and reading a file that a stat just found throws when the file is gone or unreadable ([files.js:24](../../../src/files/files.js#L24)).
- A converter or a fold that throws on a shape it didn't expect isn't caught either ([cached-json.js:138](../../../src/files/cached-json.js#L138), [tail-scan.js:73](../../../src/files/tail-scan.js#L73)).
- A shape the parser doesn't recognize usually doesn't throw at all. The parser skips it, and the reading goes blank with no failure recorded.

So a `session_index.jsonl` or a transcript that goes wrong rejects the whole read, limits included ([codex/index.js:186](../../../src/providers/codex/index.js#L186), [claude/index.js:257](../../../src/providers/claude/index.js#L257)). Each is needed only for a title, and the transcript for limit stops.

**Fix.**

- Give `createCachedJson` and `createTailScanner` the rule the JSON reader already has for a file caught mid-write. On a read error, or when the converter or fold throws, return the file's last good value from this session, or its empty value when there is none. Keep `unreadable` or `invalidResponse` beside it.
- Never cache a failed read against the file's modified time and size. Today a failure is stored under them ([cached-json.js:180-185](../../../src/files/cached-json.js#L180-L185)), so a fixed permission, or an I/O error that passed, stays until the file is rewritten, and Codex rewrites `auth.json` rarely. Read the file again at the next pass.
- After a fold throws, fold the same lines again one at a time, and skip only the lines that throw. Then record how far the file was read, so those lines aren't read again on every pass.
  - `fold` returns a new state and leaves the one it was given alone ([tail-scan.js:46](../../../src/files/tail-scan.js#L46)), so a line that throws changes nothing.
  - Appended lines already arrive in batches of any size, so folding them one at a time should give the same state. Add a test that says so for each fold.
  - Skipping the whole batch would freeze an active chat's title, context, and activity as soon as one kind of event started to throw.
- A folder that can't be listed gives its last listing. That covers Claude's sessions folder and status folders ([sessions.js:238](../../../src/providers/claude/sessions.js#L238), [sessions.js:285](../../../src/providers/claude/sessions.js#L285)) and Codex's day folders.
- A missing file still clears its value at once, since that says the file was removed.
- In the Codex reader, a session log that can't be read keeps its last reading. Skip a log only when it has no earlier reading. Skipping the log of the workspace's chat would switch the item to an older chat for that pass ([codex/index.js:152-174](../../../src/providers/codex/index.js#L152-L174)).
- Apply the changed-shapes rule to the two files where a changed record can be told from an empty one:
  - **Codex's session logs.** A `token_count` event whose `rate_limits` is an object with neither a `primary` nor a `secondary` key, or with a window that has no `used_percent` ([scan.js:93-105](../../../src/providers/codex/scan.js#L93-L105)). Skip such an event's limits whole, so the scan keeps its earlier ones ([scan.js:271-276](../../../src/providers/codex/scan.js#L271-L276)). Today a window without `used_percent` is dropped, and the event's other window still replaces both, which leaves the dropped one blank. Both keys present and null is an empty reading, as the survey below found in real logs.
  - **Claude's usage cache.** A dated cache whose `utilization` is an object with none of `five_hour`, `seven_day`, and `limits` ([account.js:171-182](../../../src/providers/claude/account.js#L171-L182)). Keep the last cache reading for the same account inside the account reader, keyed by `accountUuid`, and return the file's other fields fresh, with a reason code for the cache part only. `createCachedJson` keeps the last good value of the whole file ([cached-json.js:183](../../../src/files/cached-json.js#L183)), so a converter that rejected the cache would also keep a stale account, plan and access, and break the reset inventory's account check and step 8. A window that's an object without `utilization` counts the same way ([account.js:117](../../../src/providers/claude/account.js#L117)).
  - **The mod's `limits.json`.** An entry of a kind Statumo knows, such as `five_hour`, with no `percentUsed` ([limits.js:41-42](../../../src/providers/claude/limits.js#L41-L42)). Today it gives no limit, the read returns null, and nothing is recorded. A list of kinds Statumo doesn't know is still an empty reading.
- Read only the `codex` bucket from the logs. Each `rate_limits` record names its bucket in `limit_id`, which Statumo never reads, so the scan takes the newest event that has windows, whatever its bucket ([scan.js:260-276](../../../src/providers/codex/scan.js#L260-L276)). Take an event's limits only when `limit_id` is `codex` or missing. An event for another bucket still gives context and activity.
  - The scan also marks the fullest `codex` window 100% on any `usage_limit_exceeded` error ([scan.js:211](../../../src/providers/codex/scan.js#L211), [scan.js:285](../../../src/providers/codex/scan.js#L285)). Codex raises the same error for a per-model limit, and then says to switch to another model (`UsageLimitReachedError` in `codex-rs/protocol/src/error.rs`), so Codex still works. Infer the stop only when the newest `token_count` before the error is for the `codex` bucket or names none. Survey the local logs, by key names only as the survey below does, for whether the error event names the limit, and use that name when it does.
    - Keep the newest `token_count`'s bucket in the scan's state. Codex writes the error just after its `token_count`, and a poll, or the fold one line at a time, can put the two in different batches.
    - Codex logs the same `usage_limit_exceeded` code for an exceeded quota and for usage the plan doesn't include (`QuotaExceeded` and `UsageNotIncluded` in `error.rs`), and neither updates the limits first. The survey also looks for these. When the error event tells them apart, infer no stop for them. When it doesn't, keep today's inference.

This covers Claude's session files, status files, `limits.json`, `.claude.json`, and transcripts, and Codex's day folders, session logs, `session_index.jsonl`, and `auth.json`. After this step a read rejects only on an error nobody planned for, which step 1 handles.

**Finding.** A survey of the newest 60 local Codex logs and the local usage cache, by key name and type only:

- 2,306 `token_count` events belong to the `codex` bucket. Each has both windows, and every window has `used_percent` and `window_minutes`.
- 4 events belong to a second bucket, `premium`. Each has `primary` and `secondary` present and null.
- The usage cache's `utilization` has all three of `five_hour`, `seven_day`, and `limits`.

So the two changed-shape cases give no false positive on real files, and a second bucket already appears in the logs, so far without windows.

**Finding, usage-limit errors.** A second survey, of all 55 local Codex logs, by key name and type only, found 2,003 `token_count` events for the `codex` bucket, 3 for another, and 3 `usage_limit_exceeded` events:

- Each error sits on a `task_complete` line whose `error` holds only `codex_error_info`, a string, and `message`, text Statumo doesn't read, beside the turn's ids and timings. No key names the limit, or tells `QuotaExceeded` from `UsageNotIncluded`.
- Each error came one line after a `token_count` for the other bucket, with both windows null, and before the next `codex` one. Today's scan would have marked the `codex` limit full each time.
- Every `rate_limits` record also holds `limit_name`, `rate_limit_reached_type`, `spend_control_reached`, and `individual_limit`, all null, and `credits`, an object.

So the scan takes the error's bucket from the `token_count` before it, and keeps today's inference for `QuotaExceeded` and `UsageNotIncluded`, as the fix says to when the event can't tell them apart.

**Test.** Fail one input at a time, once with a permission error and once with a shape that makes its converter or fold throw. Check that:

- the rest of the usage still comes back, and the failed input keeps its last value;
- removing the file clears it;
- the Codex item stays on the same chat;
- one line that throws doesn't cost the readings in the lines around it;
- a file whose read failed is read again at the next pass, after its permissions are fixed without a change to its modified time;
- a usage-limit error after an event for another bucket doesn't mark the `codex` limit full, also when the error arrives in a later batch than the event;
- an event for another bucket, or with one window missing `used_percent`, leaves both windows as they were;
- a limit kept from a file that can't be read is marked `isKept`, and shows as not reported after its reset, not as 0%;
- each changed shape reports `invalidResponse` and keeps the last value, while a null or absent record still reads as empty.

**Changelog.** `Fixed`: a session title or sign-in file that can't be read, or has an unexpected shape, no longer hides a provider's limits. `Fixed`: Codex no longer shows another bucket's limits, or a per-model limit, as its own.

**Outcome.** `createCachedJson` and `createTailScanner` keep a failed file's last value and give its reason through `reason(filePath)`. The scanner also gained `fail`, `has`, and `forget`. A broken or rejected file stays recorded against its stats until it changes, while a read error isn't recorded, so the next pass reads the file again. Each reader gives its last reason, and the Claude and Codex readers collect them by input in `failures()`, where step 7's `sources()` can read them: `sessions`, `statuses`, `limits`, `account`, `usageCache`, and `transcripts` for Claude, and `logs`, `titles`, and `auth` for Codex. A Codex folder that can't be listed keeps the logs already known under it, so the index doesn't hold every folder's listing in memory. No real converter or fold throws on any JSON shape, apart from the shared Codex status file's converter on a `credits` that isn't a list. So the test of a fold that throws gives the scanner a fold of its own, and the provider tests fail their inputs through permissions and changed shapes.

### 3. Keep a fetched reading through a failed fetch

**Status:** Done. The VM check ran on 2026-12-11 and recorded the signed-out answer, which now gives `signedOut`; only the signed-in run with the network off still waits for the user's sign-in.

**Problem.** Two fetches store nothing when they fail, which erases a reading that was still good:

- **Gemini's quota.** `fetchGeminiLimits` returns `null` alike for a timeout, a missing program, an error answer, and an account with no Gemini quota ([gemini/cli.js:103-110](../../../src/providers/gemini/cli.js#L103-L110)), and the controller stores that `null` ([gemini-usage.js:138-148](../../../src/host/gemini-usage.js#L138-L148)). One failed `agy usage` run hides the item until the next fetch succeeds. In terminal mode, a folder read that fails clears the snapshots the same way ([snapshots.js:337-342](../../../src/providers/gemini/snapshots.js#L337-L342)).
- **Claude's reset grants.** `fetchClaudeResetGrants` returns `null` alike for a network failure, an error status, and an account with no reset program ([resets.js:219-241](../../../src/providers/claude/resets.js#L219-L241)), and the stored inventory takes that `null` ([claude-usage.js:218-238](../../../src/host/claude-usage.js#L218-L238)). One failed request hides **Usage Resets** until the next fetch.

**Fix.**

- Have both fetches return one of four outcomes, still with no raw output or error text:
  - `answered`, with the reading, or none when the account reports nothing. The environment overrides that skip Claude's request ([resets.js:184-185](../../../src/providers/claude/resets.js#L184-L185)) stay `answered` with none.
  - `signedOut`, when the answer says this account can't be read: a 401 or 403 from Claude's request, no stored credentials to send, or an `agy` answer that says the account is signed out. Today a Keychain item that isn't found, a read that's denied, and one that times out all fall through to `.credentials.json`, which macOS doesn't have, and all yield no token ([resets.js:61-80](../../../src/providers/claude/resets.js#L61-L80)). Tell them apart by how `security` ends:
    - an item that isn't found, with no `.credentials.json` either, is `signedOut`. Check in the VM which exit code `security` gives for it;
    - a read that's denied is `failed` with `unreadable`;
    - a read past its 5-second deadline is `failed` with `timeout`.
  - `failed`, for everything else, with its reason code:
    - `timeout`;
    - `notFound` for a program that didn't start;
    - `unreachable` for a request that couldn't connect, or that came back with a 429 or a 5xx;
    - `refused` for any other error answer;
    - `invalidResponse` for output that isn't JSON, or for a success answer whose shape can't be read, such as an `agy` answer with status `SUCCESS` and no list of groups ([readings.js:68](../../../src/providers/gemini/readings.js#L68)). It also covers a Claude Code version banner Statumo doesn't recognize ([resets.js:202](../../../src/providers/claude/resets.js#L202)). That run started and answered, so it isn't `notFound`, which step 15 never waits longer for.
  - `skipped`, for Claude's token that has expired ([resets.js:92](../../../src/providers/claude/resets.js#L92)). It sends nothing, records no failure, and keeps step 15's normal wait. It isn't `signedOut`, since Claude Code renews it the next time it runs.
- `answered` and `signedOut` replace what's stored, as today. `failed` and `skipped` keep it, with its original read time:
  - Gemini's quota, for the same CLI path;
  - Claude's grants, for the same account and config file.
  - Either kept reading is marked `isKept`, with its observed time (step 1).
- Whatever the reset request's outcome, record that this account's first reset read was made. `skipped` counts too when it follows a `claude -p /usage` that succeeded in the same fetch: that run would have renewed the token if it could, so trying again at every interval wouldn't help. Until it's recorded, a usage fetch is due at every interval, whether or not Claude Code was used ([usage-fetch.js:40](../../../src/providers/claude/usage-fetch.js#L40), [claude-usage.js:299-304](../../../src/host/claude-usage.js#L299-L304)). Today every outcome records it. If `failed` didn't, a request that Anthropic refuses every time would have Statumo run `claude -p /usage` at every interval for good. While step 19's switch is off, no first read is due.
- Kept readings still expire by themselves. Gemini's expired windows clear when drawn ([gemini/index.js:48](../../../src/providers/gemini/index.js#L48)), and a kept window with no reset time clears one window length after it was read. Claude's grants expire when they're summarized ([resets.js:139-152](../../../src/providers/claude/resets.js#L139-L152)).
- In Gemini's terminal mode, tell a missing or non-private folder, which has no snapshots, from a read that failed, which keeps the last snapshots.
- When a manual Gemini fetch gets no answer while a kept quota is showing, say the refresh failed and the quota shown is older. Today's message says the quota is unavailable ([extension.js:490](../../../src/extension.js#L490)). `fetchNow()` returns only whether it ran ([gemini-usage.js:243](../../../src/host/gemini-usage.js#L243)), so have it return the outcome.

**Check, in the VM.** Run `agy usage --output-format json` twice, and record here what each run prints and its exit code. The launcher rejects on any exit code but 0 with a `ProgramError` of kind `exited` that carries the output ([programs.js:324-337](../../../src/programs.js#L324-L337), [gemini/cli.js:104](../../../src/providers/gemini/cli.js#L104)), so the signed-out answer may arrive there:

- signed out, which should land in `signedOut` and clear the quota;
- signed in with the network off, which should land in `failed` and keep it. This run needs an account signed in inside the VM, which the user provides.

If the two can't be told apart, treat both as `failed`. A signed-out account's quota then stays until its windows reset, and the README's Gemini section should say so.

**Outcome.** The check couldn't run: `statumo-test` wouldn't start while two other projects' VMs ran, the most macOS allows. So the step ships the fallback above. `fetchGeminiLimits` gives `failed` for every run that exits with an error, with `refused`, and the README's Gemini section says a signed-out account's quota stays until its windows reset. Once the check records the signed-out answer, match it in `fetchGeminiLimits`'s `exited` case and return `signedOut`. The controller already clears the quota on `signedOut`, which a test with a stubbed fetch covers. The check also waits to confirm that `security` exits with 44 for an item it can't find, the low byte of `errSecItemNotFound`, which the code and the fake `security` assume; any other exit code counts as a denied read.

**Test.**

- Add a fake `agy` to `test/support/fake-programs.js` that answers, hangs past the deadline, answers with an error, answers as the check found a signed-out account does, then recovers. Each run starts a new process, so it takes its answers in turn from a file. The fake Codex reads its answers the same way, including one that never comes, and whichever of steps 3, 4 and 5 is done first adds that. Pass the deadline in, unless step 13 already made it a parameter, so the test doesn't wait 20 seconds. Extend the minimal fake `agy` if the pre-publish plan's step 1 added one. Check that the quota is kept with its original time after `failed`, is cleared after `signedOut`, and shows empty rings for windows that expire during the outage.
- In `test/host/claude-usage.test.js`, with `fetch` replaced by a stub and the platform passed in, so the Keychain tests also run on CI's Ubuntu ([resets.js:61](../../../src/providers/claude/resets.js#L61), [resets.js:210](../../../src/providers/claude/resets.js#L210)): a reset request that fails, or comes back with a 429 or a 500, keeps the grants. One that comes back with a 401 clears them. With a fake `security`, whose path the test passes in, a missing item clears them, a denied or timed-out read keeps them, and an expired token keeps them and records nothing. After a reset request that fails, no fetch starts at the next interval until Claude Code is used again.

**Changelog.** `Fixed`: Gemini's quota stays visible when one `agy usage` run fails. `Fixed`: Claude's **Usage Resets** stays visible when one reset request fails.

**Outcome, the fix.** Both fetches return a `FetchOutcome` ([reasons.js](../../../src/usage/reasons.js)), with `programReason` turning a launcher failure into its reason code. Each controller keeps the code it last got, as `failure`, where step 7 can collect it. A Gemini answer whose status isn't `SUCCESS` is `refused`, and output that isn't JSON, or a success without a list of groups, is `invalidResponse`. Claude's token read gives `signedOut` for a credentials record with no `claudeAiOauth`, and `invalidResponse` for one it can't parse. The kept Claude summary carries `isKept` and `observedAt` for step 9. The fake `agy` takes its answers in turn from a file through `takeAnswerCode`, which the fake Codex can reuse in steps 4 and 5, and the fake `security` can deny a read or hang. The controller's test of the signed-out Gemini answer stubs the fetch, since no `agy` answer gives `signedOut` until the check records one.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148:

- `security find-generic-password -s <missing> -w` exits with 44 and prints `security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.` as an error, as the code and the fake `security` assume.
- An Antigravity extension had installed `agy` 1.5.25 at `~/.gemini/bin/agy`, which is neither on the PATH nor at `~/.local/bin/agy`, so Statumo's default lookup didn't find it. `executable()` in [gemini/cli.js](../../../src/providers/gemini/cli.js) now tries `~/.gemini/bin/agy` after `~/.local/bin/agy` and before `agy` on the PATH, and the README and the `statumo.gemini.executablePathOverride` description say so.
- Signed out, `agy usage --output-format json` and plain `agy usage` both exit with 1, print nothing, and print `Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.` as an error, the same on two runs. With `cliPath` set, **Statumo: Fetch Gemini Usage Now** said `Gemini quota is unavailable. Sign in to Antigravity CLI 1.5.22 or later and check its executable path.`
- The signed-in run with the network off waits for the user's sign-in.

So the follow-up above is done: `fetchGeminiLimits`'s `exited` case returns `signedOut` when the error output holds `Please sign in to view account usage`, matched without regard to case, and any other error exit stays `failed` with `refused`. The fake `agy`'s signed-out answer uses the real text, and a test through the real quota command checks that it clears the quota. The README's Gemini section says a signed-out account's quota is cleared.

### 4. Check and bound the Codex app server fallback

**Status:** Done. The pre-publish plan's step 4 is done with it, and Verification's look in the VM at what users see, with the fake Codex, passed on 2026-12-11.

**Problem.** The app server's account methods aren't a public API, so a Codex update can change or remove them. A failure is already contained. The poller reads off the refresh loop, a failed read is logged once and keeps the last status ([live.js:617-627](../../../src/providers/codex/live.js#L617-L627)), each request stops its process at the deadline ([app-server.js:260](../../../src/providers/codex/app-server.js#L260)), and the logs' limits show whenever they're newer or alone ([codex/index.js:221-236](../../../src/providers/codex/index.js#L221-L236)). Two things are missing:

- No test runs the real client against a server that answers wrongly.
- The kept status has no age limit, in memory or in the shared file. **Usage Resets** can show a count, a next expiry, and **Use reset** from a reading of any age, with no date ([codex/index.js:240](../../../src/providers/codex/index.js#L240)).

**Check.** With the fake Codex program, answer `account/rateLimits/read` four ways: with an unknown-method error, with `usedPercent` renamed inside a window, with `rateLimits` left out, and with nothing until the deadline. Each time, check that:

- the Codex item still shows the logs' limits;
- there are no error pop-ups, and at most one line in the output channel for each distinct failure;
- the hover hides **Usage Resets** when no read has succeeded for this Codex home.

Record what the renamed field and the missing `rateLimits` did to a good kept status. Today an answer that can't be read replaces it with nothing ([live.js:533-581](../../../src/providers/codex/live.js#L533-L581)).

**Outcome.** The check ran with the fake Codex program, through the real client, controller and reader, and is kept as tests in [codex-resets.test.js](../../../test/host/codex-resets.test.js). Before the fix, the renamed `usedPercent` and the missing `rateLimits` each replaced a good kept status's limits with none, silently: no line in the output channel and no failure recorded, while the answer's resets still replaced the kept ones. The unknown-method error and the request with no answer kept the last status, as expected. After the fix, in all four cases with no earlier read that worked, the Codex item shows the logs' limits, no pop-up opens, and the output channel gets one line however often the read repeats. **Usage Resets** shows the answer's resets for the renamed field and the missing `rateLimits`, and hides for the unknown method and the timeout. With a good status first, the two shape changes keep its limits, marked `isKept` with their first read time, and show the answer's resets. One more thing turned up: Codex's unknown-method message, serde's `Invalid request: unknown variant …, expected one of …`, lists every method the server knows and ran whole into the log line. The log now keeps it on one line, cut to 300 characters. No VM run was needed for the check itself; what the hover looks like in VS Code waits for the later batch of VM checks.

**Fix.**

- Judge the answer's two parts apart, since one answer carries both ([live.js:206-207](../../../src/providers/codex/live.js#L206-L207)). A part counts as failed, with `invalidResponse`, when it lacks a field the protocol schema requires, and keeps its last value:
  - the limits, for an answer with neither `rateLimitsByLimitId.codex` nor `rateLimits`, or a window without `usedPercent`;
  - the resets, for a summary without `availableCount`.
  - A part that reads well still replaces its kept value. Failing the whole answer would take **Usage Resets** and the reset command down whenever the limits changed shape, and step 5 could never check a remembered reset.
  - Give each part its own read time, in memory and in the shared file, and mark a kept part `isKept` (step 1). Today one `readAt` dates the whole answer ([live.js:214](../../../src/providers/codex/live.js#L214)). A kept part would take each new answer's time, beat newer log limits ([codex/index.js:221](../../../src/providers/codex/index.js#L221)), never reach the 7-day cut-off below, and reach other windows with a fresh date. The 7-day cut-off and the 10-minute note apply to each part by its own time.
  - Merge by part wherever two statuses meet: in the shared file's write ([shared-codex-status.js:134](../../../src/host/shared-codex-status.js#L134)) and when a window picks between the shared status and its own ([codex-resets.js:258](../../../src/host/codex-resets.js#L258)). Each part keeps the newer of the two by its own time. Today the newer answer wins whole, so a window's kept, older limits could replace another window's newer ones because its resets are newer. A shared status with one `readAt`, from an older Statumo, gives both parts that time. The merge lives in `accept` and `latest`, never in `readLiveStatus`, whose raw answer the reset command uses ([codex-resets.js:280-309](../../../src/host/codex-resets.js#L280-L309)), so the command never acts on a kept credit list.
- Read the limits from `rateLimitsByLimitId.codex` first, and fall back to `rateLimits`, which the schema calls the "backward-compatible single-bucket view". A Codex that drops `rateLimits` then still gives limits, and the map already names the bucket.
- Some accounts have no ChatGPT limits at all: an API-key sign-in, which Codex refuses with `-32600` ("chatgpt authentication required"), and a provider with its own usage URL, which answers with a `usageUnavailable` error or limits with no windows. Count those as `answered` with no limits, as step 3 does for an account that reports nothing: no failure in steps 7 and 10, and the normal wait in step 15.
  - Never judge by the code alone. Codex also answers `-32600` for no sign-in at all, and for a method it doesn't know (step 5's finding), which is what a removed `account/rateLimits/read` would give. Count it as no limits only when `auth.json`'s `auth_mode` is `apikey` ([codex/account.js:48](../../../src/providers/codex/account.js#L48)), or the error's `data.reason` is `usageUnavailable` ([usage.rs](https://github.com/openai/codex/blob/main/codex-rs/app-server/src/request_processors/account_processor/usage.rs)). Any other `-32600` is `refused`, a failure.
  - Today the client keeps only the error's message ([app-server.js:255](../../../src/providers/codex/app-server.js#L255)). Keep its code and `data` too. Step 5 needs the code as well, and whichever step is done first adds both.
- Add the Codex account tracker that step 8 describes, with what steps 4 and 5 need: `auth.json`'s `auth_mode` and `tokens.account_id`, the fingerprint function, the reason code kept beside the file's last good value, and its wiring into `createTools` and `createCodexResets`. Step 8 adds the change file and its comparisons. If step 5 comes first, it adds this.
- The schema lets a window come without `windowDurationMins`. Keep skipping such a window, as today. It isn't a failed read.
- The schema lets `rateLimitResetCredits` be null, and lets `rateLimits` come with no windows. Each is an empty reading, and still replaces the kept status.
- Take `rateLimits` only when its `limitId` is `codex` or missing. The app server fills it from the bucket named `codex`, or from the first bucket when there is none, so another bucket's windows can arrive under it. Any other `limitId` is an empty reading.
- Ignore a kept status older than 7 days, the cut-off the logs' limits already use, including one read from the shared file.
- Leave out a reset whose expiry has passed, and lower the count to match.
- Show when the resets were read once that reading is more than 10 minutes old, which is two polls.
- Whatever else the check turns up.

**Watch.**

- The protocol schema describes `rateLimits` as a backward-compatible view beside `rateLimitsByLimitId`. Statumo reads only `rateLimits`, so its removal is the change to expect. Step 11's scheduled check reports it, and the rule above fails only the limits, so the resets still show.
- The answer also carries `ordinaryUsageAllowed`. Its description warns clients not to infer recovery from percentages or reset times, which Statumo's 0% after a reset does. Leave that rule as it is, and revisit it if a 0% turns out to be wrong.

**Test.** Keep the check's four server cases as tests, and add one for each rule above, including an answer without `rateLimits` whose resets still show and can be used. An answer with only `rateLimitsByLimitId.codex` gives limits, and an API-key refusal is no failure and keeps the normal wait. The fake's unknown-method answer uses `-32600` with Codex's real message, and is reported as `refused`. After a week of answers whose limits fail, the kept limits keep their first read time and are dropped at 7 days, and the logs' limits show. Two windows that write the shared file keep each part from whichever read it last. Add the missing test that the logs' limits show alone when there's no live reading. The fake Codex always answers ([fake-programs.js:31-54](../../../test/support/fake-programs.js#L31-L54)), so give it a way to log a request and leave it unanswered. Pass the deadline in so the test doesn't wait 30 seconds.

**Changelog.** `Fixed`: Codex's **Usage Resets** no longer shows expired resets, and says when an older reading was taken.

**Outcome, the fix.** The client throws an `AppServerError` ([app-server.js](../../../src/providers/codex/app-server.js)) that keeps the error's JSON-RPC `code` and `data`, with a reason code: `notFound` when the program can't start, `timeout` at the deadline, which `requestAppServer` and `createCodexResets` take as a parameter, and `refused` for an error answer or a server that stops before it answers. `readLiveStatus` gives each part its own read time, `limitsReadAt` and `resetsReadAt`, and a part that can't be read comes back with none, which `accept` takes as a failure: it keeps the last value, marked `isKept`, and logs one line until a different failure or a good answer. The poller keeps each part's reason code in `failures()` for step 7. `mergeLiveStatus` merges by part in the shared file's write and in `latest`, and a shared status from an older Statumo gives both parts its one `readAt`. `currentResets` drops expired resets and anything read more than 7 days ago, in the reader and in `age` for kept usage, and puts the read time on the copy the hover shows. The account tracker is `createCodexAccount` in [codex/account.js](../../../src/providers/codex/account.js): `activate` creates it and gives it to `createTools` and `createCodexResets`, it reads `auth_mode` and `tokens.account_id`, keeps the account ID in memory only, and gives `fingerprintAccount`'s fingerprint and the sign-in file's reason code. It takes no storage folder yet, since only step 8's change file needs one. An API-key refusal or `usageUnavailable` is an answer with no limits or resets, judged by `auth_mode` or `data.reason` and never by the code alone. The README's Privacy section now says Statumo keeps Codex's account ID in memory. The fake Codex takes its answers in turn from a file through `takeAnswerCode`, where `{ hangs: true }` logs the request and never answers.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148 and the fake Codex answering the four ways the check lists. In all four, the Codex item showed the logs' limits, automatic reads raised no pop-up, and the output channel got one line however often the read repeated. **Usage Resets** hid for the unknown method and the timeout, and showed for the renamed field and the missing `rateLimits`. **Statumo: Fetch Codex Usage Now** showed `Couldn't read Codex usage. See the Statumo output for details.` The unknown method's line cut serde's method list at about 300 characters with `…`, and the timeout's said `Couldn't read Codex's live usage: The Codex app server didn't answer account/rateLimits/read in time`. The renamed field's and the missing `rateLimits`' line said Statumo keeps the last ones it read, which was wrong with nothing read before. The line now says it keeps the last limits or usage resets it read only for a part with a kept value, and otherwise that it shows none from the app server ([live.js:572-580](../../../src/providers/codex/live.js#L572-L580)).

### 5. Make a Codex reset with an unknown outcome safe to retry

**Status:** Done. Nothing is left: Verification's look in the VM at what users see, with the fake Codex, and the smoke test's cancel of the reset command passed on 2026-12-11.

**Problem.** The app server is a local program that forwards a reset to OpenAI. It gives up after 10 seconds and answers with an error, and by then OpenAI may have applied the reset. Statumo shows **Couldn't reset Codex usage**, followed by the server's raw message, and reads the resets again ([codex-resets.js:318-339](../../../src/host/codex-resets.js#L318-L339)). Running the command again offers the reset that now expires soonest, often under the same title, and sends it with a new idempotency key ([live.js:326](../../../src/providers/codex/live.js#L326)). That can spend a second reset by mistake, and a used reset can't be given back.

The same follows when the app server stops, or hangs past Statumo's own 30-second deadline, which is rarer. The client can't tell either case from a refusal that reached nobody. Since step 4 it keeps a refusal's code and `data`, and names a timeout, but not whether the request had gone out ([app-server.js:255](../../../src/providers/codex/app-server.js#L255)).

A window that's reloaded or closed while the request is out loses the key as well, since the key exists only inside that one call. The next run then sends a new one.

**Finding.** The protocol schema covers this case:

- The idempotency key identifies one logical reset attempt, and the same value is to be reused when retrying that attempt.
- The `alreadyRedeemed` outcome means the same key already completed a reset.
- The list of resets can be capped, so a reset missing from it proves nothing.

The app server's public source shows which errors are conclusive (`codex-rs/app-server/src/request_processors/account_processor/rate_limit_resets.rs` in the `openai/codex` repository):

- It answers with code `-32600`, **Invalid request**, only from checks made before it forwards anything: an empty key or reset ID, no sign-in, or a sign-in that isn't ChatGPT's. The build that ships with the Codex extension answers a made-up method the same way, checked with an empty Codex home.
- It gives OpenAI 10 seconds, then answers with an internal error. A request to OpenAI that fails gets the same kind of error.
- An error's text can run to several kilobytes. The one for an unknown method lists every method the server knows.

**Fix.**

- Have the app server client report which of three ways a request failed, and pass on a refusal's error code:
  - not sent, when the program didn't start or the handshake failed. The request goes out only after the handshake is answered ([app-server.js:240-250](../../../src/providers/codex/app-server.js#L240-L250)).
  - unanswered, when the request went out and no answer came back;
  - refused, when the server answered with an error.
- Before the first request goes out, remember the reset's ID, key and expiry, and the time of each request for it, in a file of its own in the Codex home, beside the wrapper's `statumo-waiting-v1` folder ([waiting-files.js:50](../../../src/providers/codex/waiting-files.js#L50)), readable only by the user. Every window, restart, VS Code build and profile then finds it, and a window that's reloaded or closed while the request is out leaves the key behind. If it can't be saved, don't send the request, and say the reset wasn't used.
  - Profile storage, where the shared status lives, is separate for each VS Code build and profile. A retry in Cursor, Insiders or another profile would find nothing there, and offer the next reset with a new key.
  - Name the file for the signed-in account, by the fingerprint of its account ID: the sign-in file's `tokens.account_id`, which step 8 keeps a fingerprint of too. Step 4 added the fingerprint, `fingerprintAccount`, and the account tracker that reads the ID. A reset remembered for another account then doesn't apply, and stays remembered until that account signs in again.
  - Codex can keep its sign-in in the system keyring, and then writes no `auth.json`. When the sign-in file is missing, take the account ID from the fresh read's answer, its `accountId`, which the app server passes on when the backend supplies one. When neither has one, send nothing, and say that Statumo can't tell which Codex account is signed in, so it can't use a reset safely.
  - When the sign-in file and the fresh read both give an account ID and they differ, send nothing. In Codex's `auto` storage mode the keyring wins, and a leftover `auth.json` can name another account.
  - A sign-in file that has no account ID uses the fresh read's `accountId` when it's a ChatGPT sign-in (`auth_mode` of `chatgpt`). Codex itself falls back to the ID token's account there, so the live answer usually names one. When it doesn't, send nothing, as when neither gives an account. Otherwise, as with an API key, it uses the file named for no account.
  - When the sign-in file exists but can't be read or parsed, send nothing. The account is unknown, and its remembered reset could be missed. After step 2 the reader returns the file's last good value, so judge by the reason code it keeps beside the value, not by the value. When step 2 isn't done yet, step 5 adds that reason code to `createCachedJson`, as Verification says for the codes.
  - When step 8 finds the sign-in file and the live answers naming different accounts, say so: the reset command can't run until Codex's sign-in is consistent, as after `codex logout` and signing in again.
  - The file's name never changes between versions, so step 17 can find a file in a newer format.
  - Create the file only when none exists. Write it under a temporary name, then link it into place, which fails when a file is already there, so no window ever reads a half-written file. After the confirmation, read it again. If another window has remembered a reset since the fresh read, send nothing, and say that another window is using a reset.
  - Rewrite the file, as when a request's time is added, only while it still holds the same key. Write it under a temporary name and rename it into place. If the rewrite fails, still send the request, since the same key keeps a resend safe.
- Send a remembered reset only when its ID and key are non-empty strings. Without a reset ID the request still goes through, and the backend picks the next reset (the schema's `creditId`).
- A remembered file that can't be read or parsed, or holds an empty ID or key, counts as a remembered reset whose outcome is unknown. Send nothing for it, offer no other reset, and offer to forget it, with the message that a reset may have been used. Otherwise such a file would block the command for good. Delete it only while its contents are the same as when it was read.
- Two failures are conclusive on an attempt's first request, because nothing reached OpenAI: a request that was not sent, and a refusal with code `-32600`. They say the reset wasn't used. Nothing is sent again, and the reset is forgotten.
  - On any later request for the same reset, the resend or a later run's check, they prove only that this request reached nobody. An earlier one may have gone through. The reset stays remembered, and the message says its outcome is still unknown.
- Every other failure leaves the outcome unknown: a refusal with any other code, or an unanswered request. Send the request again once, with the same reset ID and the same key. `reset` means it went through now. `alreadyRedeemed` means the first attempt had gone through. Report both as a reset that worked.
  - On the resend, or on a later run's check, `nothingToReset` and `noCredit` don't prove the reset is unused. The backend may check the windows or the credits before the key, and an earlier attempt that went through leaves exactly that state. Say the reset may have been used, and forget it.
- An answer whose `outcome` is none of the four the schema names (`reset`, `nothingToReset`, `noCredit` and `alreadyRedeemed`) is `invalidResponse`. It settles nothing, and the reset stays remembered. Today any other value is shown as the outcome ([live.js:330](../../../src/providers/codex/live.js#L330)).
- Reword the `alreadyRedeemed` message ([codex-resets.js:57](../../../src/host/codex-resets.js#L57)), which says the reset was already used.
- Word every failure message by its reason code, and keep the server's raw text for the debug log. Today the pop-up shows that text in full ([codex-resets.js:91-98](../../../src/host/codex-resets.js#L91-L98)).
- If the second request also leaves the outcome unknown, say so. The reset stays remembered.
- The next time the command runs, do the usual fresh read. If it fails, stop as today, and keep the remembered reset.
  - Otherwise look at the remembered reset before the checks that end the command when no reset is listed, when the count is 0, or when details are missing ([codex-resets.js:407-418](../../../src/host/codex-resets.js#L407-L418)). A count of 0 is what follows when the remembered reset was the last one and went through.
  - Run one reset at a time in each window. While one is out, running the command again says a reset is already running. The progress notice isn't modal, and nothing stops a second run today ([codex-resets.js:664-677](../../../src/host/codex-resets.js#L664-L677)).
  - When another window sent the remembered reset less than a minute ago, that window may still be waiting for its answer. Say that another window is using a reset, and send nothing. The file names the window that sent each request, by a random ID each window makes, so a retry in the same window isn't held up. A time ahead of the clock, as after a clock change, counts as old.
  - Otherwise offer the remembered reset with its key, not the reset that expires soonest. When the fresh read no longer lists that reset, the dialog says an earlier attempt got no answer and asks whether to check it.
- One of the four outcomes settles a remembered reset. Forget it then, but delete the file only while it still holds the same key. Another window may have replaced it with a newer reset since.
  - If the file can't be deleted, say the Codex home can't be written, as when the file can't be saved. Each run then checks the same reset again and offers no other.
- When its expiry has passed, the next run still checks it once with its key, since `alreadyRedeemed` says it was used. One of the four outcomes forgets it, and so does an unanswered request. An answer with any other outcome keeps it, as for any remembered reset. The message then says the earlier reset may have been used, before any other reset is offered. A request that was not sent, or a refusal with `-32600`, isn't an answer, and the reset stays remembered, as on any later request.
- When a check gets no outcome again, the dialog also offers to forget the reset, and says it may have been used. A reset with no expiry, or one that OpenAI keeps failing on, would otherwise block the command for good.
- When the fresh read lists the remembered reset with a `status` of `redeemed`, it went through: report it as a reset that worked, and forget it. `redeeming` means it's still in progress: say so, send nothing, and keep it. The schema names both ([live.js:136](../../../src/providers/codex/live.js#L136) reads only `available` today).
- The file names its format from the start, by step 17's rule. Nothing orders step 5 after step 17, so step 5 adds the format check for its own file.
- When the remembered reset is in a format newer than this build reads (step 17), the command doesn't run. It says a newer Statumo is waiting on a reset's outcome, and to reload the window or update Statumo. Offering another reset there could use a second one.
- A new attempt still gets a new key.

**Test.** In `test/host/codex-resets.test.js`, with the fake Codex. Each request starts a new fake process with one fixed answer per method ([fake-programs.js:31-54](../../../test/support/fake-programs.js#L31-L54)), so give it a file of answers that each request takes the next one from. Check that:

- after a refusal with a code other than `-32600`, or an unanswered request, the second request carries the same ID and key, and `alreadyRedeemed` shows the message for a reset that worked;
- a first request that is never sent, or is refused with code `-32600`, says the reset wasn't used, nothing is sent again, and nothing stays remembered;
- the same failures on the resend, or on a later run's check, leave the reset remembered;
- an answer with an outcome outside the four leaves the reset remembered;
- the ID and key are saved before the first request goes out, so a run that's abandoned while the request is out leaves them, and the next run offers the same reset with the same key;
- when they can't be saved, no request goes out;
- a remembered file that is empty, can't be parsed, or holds an empty ID or key sends nothing, offers no other reset, and can be forgotten;
- a window that confirms after another window has remembered a reset sends nothing, and a reset sent by another window less than a minute ago gets the message that another window is using it;
- running the command again in a window whose reset is still out sends nothing, and says a reset is already running;
- an account ID in `auth.json` that differs from the fresh read's sends nothing;
- a rewrite leaves the file alone when it holds another key, and every version reads the same file name;
- forgetting a reset leaves the file alone when it holds another key;
- on a resend or a later check, `nothingToReset` and `noCredit` give the message that the reset may have been used;
- a sign-in file that can't be parsed sends nothing;
- a remembered reset in a newer format stops the command, and no request goes out;
- no message holds the server's raw text;
- two requests with no clear outcome show the unknown message, and the next run offers the same reset with the same key;
- with a fresh read that lists no resets, or a count of 0, the remembered reset is still checked, and a fresh read that fails sends nothing and keeps it;
- after its expiry, one check goes out with its key, and then the reset is forgotten with the message that it may have been used;
- choosing to forget a reset lets the next run offer another;
- a remembered reset listed as `redeemed` is reported as a reset that worked and forgotten, and one listed as `redeeming` is kept and sends nothing;
- with no account ID from either place, nothing is sent and the message says so;
- a ChatGPT sign-in file with no account ID uses the fresh read's `accountId`, and a sign-in file kept from an earlier read after it stopped parsing sends nothing;
- with no `auth.json`, the reset is remembered under the `accountId` from the fresh read, and with no `accountId` either, nothing is sent;
- an API-key sign-in file with no account ID uses the file named for no account, and a ChatGPT one with no account ID in the file or the live answer sends nothing;
- a resend rewrites the file with its time, and a rewrite that fails still sends the request;
- a retry in the same window within a minute isn't held up, and a sent time ahead of the clock counts as old;
- a damaged file that another window has rewritten since it was read isn't deleted;
- a file that can't be deleted after an outcome gives the message that the Codex home can't be written;
- the file is created readable only by the user;
- a reset remembered for another account doesn't apply, and stays remembered;
- no other reset is submitted while one is remembered.

Use only the fake program. Never test this step with a real reset, in the VM or anywhere else.

**Changelog.** `Fixed`: a Codex reset that gets no answer, or an unclear error, is sent again safely, and can no longer lead to a second reset being used by mistake. Say in the README's Privacy section that Statumo reads the Codex account ID from `auth.json` or the app server's answer, and that the Codex home can hold a reset's ID, key and sent time until its outcome is known, in a file named by a fingerprint of that account ID.

**Outcome.** The client's `AppServerError` now says how far a request got, in `delivery`: `notSent` when the program didn't start, including a launch that fails before it spawns, or the handshake failed or ran out of time; `unanswered` when the request went out and no answer came by the deadline or before the server stopped; and `refused` for an error answer ([app-server.js](../../../src/providers/codex/app-server.js)). `invalidRequestCode` moved there, beside it. `readLiveStatus` gives the answer's `accountId` and every listed reset's status in `creditStatuses`, for the command only: `accept` keeps neither, so neither reaches the shared file. `consumeReset` takes the key and returns one of the four outcomes or null. The remembered reset lives in [remembered-reset.js](../../../src/providers/codex/remembered-reset.js): the file is `statumo-reset-<fingerprint>.json` in the Codex home, or `statumo-reset-no-account.json`, mode `0600`, and holds `version` 1, the reset's ID, key and expiry, and each request's time, window ID and kind (`first`, `resend` or `check`). `resetFileFormats` names the version written and the range read, which the module's functions take as a parameter, with step 17's rule beside it. A file without a version is damaged, since this format always named one. The file is created under a temporary name and linked into place, rewritten by rename only while it holds the same key, forgotten only while it holds the same key, and a damaged one is deleted only while its text is unchanged. `resolveResetAccount` applies the account rules, and the account tracker now says whether `auth.json` is there, in `hasFile`. The command in [codex-resets.js](../../../src/host/codex-resets.js) runs one reset at a time in each window, resolves the account after the fresh read and before anything else, checks the remembered reset before the checks for no reset, a count of 0, or missing details, and words every message by reason code, with the server's own text only at the debug level. Four choices where the plan left room: every request for a remembered reset, an expired one included, goes out only after a **Check an earlier Codex usage reset?** dialog, which offers **Forget Reset** once a check has got no outcome; an answer with an outcome outside the four isn't sent again, since the server got the request and it settles nothing; an expired reset's check refused with a code other than `-32600` is forgotten like an unanswered one, since neither settles more than the other; and a command that can't tell the account says so even when no reset is available, since the account names the file that could hold one. The fake Codex now takes lists of answers by method, and a handshake answer from an `initialize` list, which gives a request that's never sent without the program falling back to a `codex` on the PATH. The tests in [codex-resets.test.js](../../../test/host/codex-resets.test.js) cover every case the step lists. Under a full parallel run, the fake could take longer than step 4's 1.5-second test deadline to start, so its hanging-read test now waits 2.5 seconds, and this step's hanging requests 2. No real reset was sent, and no VM check ran.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148 and the fake Codex only:

- No answer, then `alreadyRedeemed`: the ID and key were saved to `statumo-reset-<fingerprint>.json` before the first request, both requests carried the same `creditId` and `idempotencyKey`, the message began **Your earlier request to use the Codex usage reset went through**, and the file was then deleted.
- Refused twice with `-32000`: the second request reused the key, and the message said Statumo doesn't know whether the reset was used. Running the command again showed **Check an earlier Codex usage reset?**, whose **Check** sent the same key and still got no outcome. The next run's dialog offered **Forget Reset**, which said Statumo forgot the earlier reset, and only then was a new reset offered. The server's raw text never reached a message.
- An expiry years away showed without its year, `It expires Mar 17 at 5:46 PM` for 2030. `formatReset` and `formatDay` now take `showYear`, which names the year of a date in another year than now's, and the reset command's confirmation and the hover's **Usage Resets** expiries use it ([format.js](../../../src/view/format.js)).
- `npm run test:extension` passed its 6 tests against VS Code 1.150.0, the smoke test's cancel of the reset command included.

### 6. Keep the opt-in launchers working after an update

**Status:** Done. The check in the VM waits for a later batch of VM checks, since another agent was using the VM, and its real Codex chat and Antigravity status line then wait for the user's sign-in, so whether VS Code keeps the global storage folder after an uninstall, and when it deletes an old version's folder, are still unrecorded.

**Problem.** Two opt-in setups run Statumo's code inside a provider's own tool, from a path the user typed in once:

- **The Codex waiting wrapper.** `chatgpt.cliExecutable` points at a launcher that names the versioned folders of both the Statumo and the Codex extension (the README's [Codex setup](../../../README.md#enable-codex-waiting-status) before this step).
- **The Gemini status-line helper.** Antigravity's `statusLine` command names a file in Statumo's versioned folder (the README's [Gemini setup](../../../README.md#enable-gemini-terminal-context) before this step).

VS Code installs each version of an extension in its own folder and deletes the old one (step 18). After Statumo or the Codex extension updates, the launcher names a folder that's gone, and the README leaves fixing it to the user (in both setup sections, before this step).

- With a Codex path that's gone, the wrapper prints an error and exits with code 0, so the Codex extension gets no CLI and no sign of failure.
- With a wrapper path that's gone, Node fails before the wrapper runs.

Either way Codex stops working in VS Code until the user edits the launcher. This is the one case where an update breaks the provider's own tool, not just Statumo's display. Statumo already solves the same problem for the Claude marketplace, which it points at the new folder after an update ([prompt.js:434-447](../../../src/mod/prompt.js#L434-L447)).

**Fix.**

- Statumo writes both launchers itself, in a folder whose path doesn't change between versions. A command creates them and shows their paths, and asks once for the Node path, as the README does today.
  - Use the extension's global storage folder, unless the check below finds that VS Code deletes it when Statumo is uninstalled. Then use a folder that outlives the extension, since nothing would be left to repair the launcher.
  - Global storage is separate for each VS Code build and profile, and on macOS its path has a space. The README's commands quote the path, and say that Antigravity's `statusLine` names one build's launcher.
- The README's setup steps point `chatgpt.cliExecutable` and Antigravity's `statusLine` command at those files, so the user never types a versioned path.
  - The Codex extension declares `chatgpt.cliExecutable` with `application` scope, so Settings Sync carries it to other machines, where the launcher doesn't exist and Codex can't start its CLI. The README says to add it to `settingsSync.ignoredSettings`, and the setup command offers to do so.
- On activation, Statumo rewrites a launcher when either extension's folder has changed.
  - It rewrites only a launcher the command created.
  - It writes the new file under a temporary name and renames it, so a launcher is never run half-written.
  - It leaves the launchers alone when it runs from a development folder: when `context.extensionMode` is `Development`, as when started with F5. The smoke test runs in `Test` mode, so it still runs the mod check that [suite.js:93](../../../test-host/suite.js#L93) expects.
- Each launcher names real paths: the extensions folder Statumo is installed in, not `~/.vscode/extensions`, and the Codex CLI that `findCodexProgram` picks ([app-server.js:139-162](../../../src/providers/codex/app-server.js#L139-L162)).
- The Codex extension can start before Statumo activates, so a launcher can't count on having been rewritten. Each one falls back by itself:
  - The Codex launcher runs the Codex CLI directly, with the same arguments, when the wrapper or Node is missing. It runs the newest Codex CLI under the extensions folder when the one it names is missing or older, skipping folders listed in the extensions folder's `.obsolete` file, where VS Code lists versions it will delete. Otherwise, after **Install Specific Version** to an older Codex, it would run the newer CLI the user rolled back from. Without Node, the launcher does this in `sh`: it lists the folders, drops each whose name appears in `.obsolete`, a JSON object keyed by folder name, by matching the quoted key with `grep -F "\"$name\""`, so `x-1.2.3` doesn't also match `x-1.2.30`, and orders the rest with `sort -V`. Test it with no Node on the `PATH`, and with two versions where one name starts with the other. Give `writeFakeExtension` a version, since it always names the folder `-0.0.1` today ([fake-programs.js:207](../../../test/support/fake-programs.js#L207)). VS Code deletes an old version's folder later, so after a Codex update the CLI the launcher names can still exist and be the old one.
  - The Gemini launcher does what the helper would have printed when the helper or Node is missing. With `--passthrough` it copies its input to its output ([statusline.js:35](../../../src/providers/gemini/statusline.js#L35)). Without it, it prints nothing, since the helper prints nothing then. Either way it exits quietly.
- When the wrapper can't start Codex, it exits with a failure code, not 0.
- The launchers are POSIX shell scripts. Both setups are documented for macOS only.

**Check, in the VM.** Set up both launchers, then:

- update Statumo to a newer build;
- add a Codex extension folder under a newer version name beside the old one, then remove the old one;
- install an older Codex with **Install Specific Version**, and record whether `.obsolete` then lists the newer folder and a Codex chat runs the older CLI;
- uninstall Statumo and restart VS Code.

After each, check that a Codex chat still starts and that Antigravity's status line still shows. After the first two, check that the waiting arrow and Gemini context return once Statumo has activated. After the uninstall, record here whether the global storage folder is still there. After the update, record when VS Code deletes the old version's folder: at once, when the window reloads, or at the next start of VS Code. Step 18's repair counts on it being deleted later.

**Test.** Run each generated launcher against a fake Codex or a fake helper, with the wrapper missing, with Node missing, with the named Codex CLI missing, and with a newer Codex CLI beside it. Check that:

- the fake Codex gets the original arguments each time;
- the newer Codex CLI runs when both are present;
- the wrapper exits with a failure code when Codex can't start;
- the Gemini launcher, with the helper missing, copies its input with `--passthrough` and prints nothing without it;
- activation rewrites a launcher the command created, and leaves any other file alone.

These tests skip Windows.

**Changelog.** `Added`: a command that sets up the opt-in Codex wrapper and Gemini status-line helper. `Fixed`: both keep working after Statumo or the Codex extension updates. Update the README's two setup sections, add the command to its Commands section, and add the launcher files to its Privacy section.

**Outcome.** **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper** (`statumo.setUpLaunchers`) is in [launchers.js](../../../src/host/launchers.js). It asks for the Node path in one input box, prefilled with the last one given or a `node` on the PATH, runs it with `--version` through the program launcher and refuses one older than 22.15, and saves it in global state as `statumo.launchers.nodePath`. It writes `statumo-codex` and `statumo-gemini-statusline`, mode `0700`, in `launchers/` in the global storage folder, under a temporary name renamed into place. It skips the Codex launcher, and says so, when the Codex extension or the CLI that `findCodexProgram` picks in it is missing, and refuses on Windows. With a Codex launcher written, it offers **Keep Out of Sync**, which adds `chatgpt.cliExecutable` to the global `settingsSync.ignoredSettings`, and then shows both paths with **Copy Codex Path** and **Copy Gemini Command** buttons, the Gemini command single-quoted. It doesn't set `chatgpt.cliExecutable` or Antigravity's `statusLine` itself: the README's steps do. Each launcher's second line is a marker, `# statumo-launcher: codex 1` or `gemini 1`. On activation, outside `Development` mode, `repairLaunchers` rebuilds each launcher whose second line is its own marker, in any format, and rewrites it only when the text differs, so a file without the marker, or a launcher whose extension is no longer installed, is left alone. `activate` calls it through an exported `startupTasks` object, which the test wraps to wait for it. The Codex launcher does the fallback search in `sh` every time, not only without Node: it lists the `openai.chatgpt-` folders in the extensions folder that hold the CLI at the same path inside them, drops each whose quoted name `grep -F` finds in `.obsolete`, orders the rest with `sort -V` and takes the last, using the folder it names only when none is left, and exits with 127 when no CLI is there. A `case` inside `$( )` needs its patterns opened with `(`, or the shell reads the pattern's `)` as the end of the substitution. The wrapper now exits with 127 when Codex can't start, where Node's `close` code of -2 became 0. The tests are in [launchers.test.js](../../../test/host/launchers.test.js), which run each launcher against fake Codex CLIs in `sh` with a PATH of only `sh`, `ls`, `grep`, `sort` and `cat`, and two versions named `1.2.3` and `1.2.30`, and in [extension.test.js](../../../test/extension.test.js), which runs the command and activates again from a development folder and from a new Statumo folder after a Codex update. `writeFakeExtension` takes a version, and the fake VS Code gained `window.showInputBox`, `getConfiguration().update`, `ConfigurationTarget`, `env.clipboard` and a context's `extensionMode`. The check in the VM didn't run.

---

## Phase 2: Explain what's shown

### 7. Record where each reading came from

**Status:** Done. Nothing is left, though nothing shows `sources()` until steps 9 and 10. Step 16 added the time each read took, and step 15 when the next attempt is due.

**Problem.** `ToolUsage` dates its readings with two fields beside the limits, `limitsUpdatedAt` and `fableUpdatedAt`, which this step removed. It has no place to say which source a reading came from, or that a reading was inferred. Claude's limit stop and Codex's usage-limit error each write an inferred 100% over a reported reading ([claude/index.js:107-108](../../../src/providers/claude/index.js#L107-L108), [scan.js:285-288](../../../src/providers/codex/scan.js#L285-L288)). Each fetcher keeps its last failure and attempt time to itself, so the view can't tell a current reading from one a failing source would have replaced.

**Fix.**

- Put two more fields on each `LimitReading`, beside the `observedAt` and `isKept` that step 1 adds:
  - `source`: `mod`, `cache`, or `transcript` for Claude; `log` or `appServer` for Codex; `cli` or `terminal` for Gemini;
  - `isInferred`: true for Claude's limit stop and Codex's usage-limit error.
- Put `source` and `observedAt` on each `ContextReading`, with `isTokenCountEstimated` for Gemini. Its percentage is reported, and only its token count is worked out ([readings.js:99](../../../src/providers/gemini/readings.js#L99)).
- Work out the hover's **Limits Read** and **Fable Read** rows from the readings, and remove the two `ToolUsage` fields. **Limits Read** shows the newer of the 5-hour and weekly readings' times, as before this step, when the reader moved its one read time to the latest limit stop.
- Give each tool a `sources()` function beside `read`, filled in by the fetchers and the readers from steps 1 to 5. For each input it returns the last attempt's time, the last success's time, the time it last gave a reading, and the reason code of the last failure. Later steps add three fields: how long the last read took (step 16), when the next attempt is due while the source waits after failures (step 15), and whether a setting has switched the source off (step 19).
  - A read can succeed and give nothing. When the last success is recent and the last reading is old, a provider may have renamed something the changed-shapes rule can't catch.
  - The list includes the tool's read as a whole, which carries `unexpected` after a rejection in step 1.
- Report the Usage mod's inputs as `unsupportedVersion` while Claude Code is older than the mod's minimum ([mod/plan.js:324-348](../../../src/mod/plan.js#L324-L348)). Such a version loads the mod, but the mod reports nothing. Statumo already reads the version when it checks the mod, and on a usage fetch for a subscription account that has a token and no environment override ([resets.js:196](../../../src/providers/claude/resets.js#L196), [prompt.js:227](../../../src/mod/prompt.js#L227)). It keeps neither result. Save the version and when it was read in `globalState`, under step 8's machine key, since after step 18 the check runs at most once a day in one window. Judge "the mod has written a file since" against that saved time.
  - That version belongs to the command line Statumo uses, which isn't always the one running the chat ([README.md:60](../../../README.md#L60)). Word the reason as the version Statumo found.
  - Don't report it when the mod has written a file since the version was read. The mod is working then, whatever the version says.
- Keep, beside each provider's minimum version, the newest version Statumo was checked with: Claude Code for the Usage mod, the Codex CLI, and `agy`. Update it in the commit that checks a newer version.
  - The mod swallows every error. A newer Claude Code that changes what it hands the mod leaves cached limits and no context, and nothing fails.
  - Statumo has no sure sign of that. Its own usage fetch rewrites `.claude.json`, and it finds transcripts only through the mod's files ([claude/index.js:253](../../../src/providers/claude/index.js#L253)). The checked version gives the report in step 10 something to show.
- Keep attempts out of `ToolUsage`. The usage says what was observed, and `sources()` says what was tried.

**Test.** For each provider, tests say which source won for older, newer, tied, and out-of-order readings, mark each inferred reading, and show that a failed attempt never changes `observedAt`. Also check that:

- a Claude Code version below the minimum reports `unsupportedVersion`, unless the mod has written a file since;
- an input that is read and gives nothing keeps its earlier last-reading time;
- a rejected read is listed as `unexpected`.

**Changelog.** None. Users see nothing new until step 9.

**Outcome.** Each `LimitReading` carries its `source` and `observedAt`, set by `sourceLimit` and `sourceLimits` in [model.js](../../../src/usage/model.js), and `isInferred` for Claude's limit stop and Codex's usage-limit error ([scan.js](../../../src/providers/codex/scan.js)). A reading kept after a failure keeps its own `observedAt`. Each `ContextReading` carries its `source` and `observedAt`, and Gemini's `isTokenCountEstimated`. `limitsUpdatedAt` and `fableUpdatedAt` are gone: the hover's **Limits Read** is `limitsObservedAt`, the newer of the 5-hour and weekly readings' times, and **Fable Read** is the Fable reading's own time. A tie between the mod and the cache goes to the mod, as before, and one between the logs and the app server to the logs.

- **`sources()`.** `createSourceTracker` in [sources.js](../../../src/usage/sources.js) keeps each input's `attemptedAt`, `succeededAt`, `readingAt` and `reason`, and lists the inputs not tried yet with nulls. A read that succeeds and gives nothing leaves `readingAt` alone. Each tool's `sources(settings)` lists its reader's inputs, then its controllers', and the loop's `sources(toolId)` puts the tool's read as a whole first, as `read`, which carries `unexpected` after a rejection.
  - Claude: `sessions`, `statuses`, `limits`, `account`, `usageCache` and `transcripts` from the reader, then `usageFetch` and `usageResets` from `createClaudeUsage`, off while `statumo.claude.usageCheckInterval` is 0 or `statumo.claude.fetchAvailableUsageResets` is off. A reset answer without an eligible reset program gives no reading.
  - Codex: `logs`, `titles` and `auth`, then `appServerLimits` and `appServerResets` from the poller, off while `statumo.codex.fetchLimitsFromAppServer` is, `sharedStatus`, which carries step 17's `newerFormat`, and the wrapper's `waiting`.
  - Gemini: the active source only, `cli`, off while `statumo.gemini.fetchQuotaAutomatically` is, or `terminal`.
  - A controller that failed to set up lists one input named for it, with `unexpected`, in place of its own.
- **The Claude Code version.** `createClaudeVersionStore` in [claude-version.js](../../../src/host/claude-version.js) keeps the version and when it was read in `globalState`, under `statumo.claudeVersion` and step 18's machine key for the Claude config folder. The mod check saves it after each look at Claude Code, and a usage fetch saves it once the reset read has read it, through `fetchClaudeResetGrants`'s `onVersion`. `isModUnsupported` in [plan.js](../../../src/mod/plan.js) marks the Claude reader's `sessions`, `statuses` and `limits` as `unsupportedVersion`, with the version, while that version is older than 2.1.326 and the mod hasn't written a session or limits file since it was read.
- **Checked versions.** `newestCheckedClaudeVersion` is 2.1.333, which step 18 ran the mod with, beside `minimumClaudeVersion` in plan.js. `newestCheckedCodexVersion` is 0.176.0-alpha.10, from step 11, in [app-server.js](../../../src/providers/codex/app-server.js), since Statumo needs no minimum Codex version. `newestCheckedAgyVersion` is 1.5.25, from step 3, beside the new `minimumAgyVersion` constant in [gemini/cli.js](../../../src/providers/gemini/cli.js), which the fetch command's message now uses.
- **README.** The Privacy section says Statumo also keeps the Claude Code version it found, and when.

The tests are in [sources.test.js](../../../test/usage/sources.test.js), [claude.test.js](../../../test/providers/claude.test.js), [codex.test.js](../../../test/providers/codex.test.js), [codex-live.test.js](../../../test/providers/codex-live.test.js), [gemini.test.js](../../../test/providers/gemini.test.js), [claude-usage.test.js](../../../test/host/claude-usage.test.js), [prompt.test.js](../../../test/mod/prompt.test.js) and [refresh.test.js](../../../test/refresh.test.js). Gemini has one source at a time, so its tests check which terminal reading wins by time, not a tie between sources. No check runs in the VM.

### 8. Keep one account's readings from showing under another

**Status:** Done. Whether a local and a remote window keep from counting each other's Claude account as a change waits for the pre-publish plan's step 2 VM check, which needs a second VM and the user's sign-in; the unit tests cover two machines sharing `globalState`.

**Problem.** After a sign-in change, a source that carries no account keeps showing the previous account's readings until something newer arrives:

| Source | Identity it carries |
| --- | --- |
| Claude's usage cache | The account ID. A cache for another account is already ignored. |
| The Usage mod's `limits.json` and session files | None. The limits are dated by the file's modified time ([limits.js:76](../../../src/providers/claude/limits.js#L76)). |
| Codex's sign-in file | The account ID, in `tokens.account_id`. Statumo opens the file on every pass and keeps `auth_mode`, and since step 4 the account ID, in memory only ([codex/account.js:46-60](../../../src/providers/codex/account.js#L46-L60)). |
| Codex's live status | An `accountId`, when the backend supplies one, which Codex compares with the sign-in file's. Since step 5, Statumo reads it only for the reset command and keeps it nowhere ([live.js:192-218](../../../src/providers/codex/live.js#L192-L218)), and the shared file is named for the Codex home alone. |
| Codex's logs | None. |
| Gemini's terminal feed | A fingerprint of the account's email. |
| `agy usage` | None. |
| The status-line helper's plan, shown with `agy usage` quota | The helper's account fingerprint, which `agy usage` gives nothing to match. The plan is used when every reading in the helper's folder names one account, however old the reading ([gemini-usage.js:81-92](../../../src/host/gemini-usage.js#L81-L92), [gemini/index.js:117](../../../src/providers/gemini/index.js#L117)). After a switch in the CLI that no terminal session has reported yet, the old account's plan shows beside the new account's quota. |

**Finding.** Codex's sign-in file gives the account without a request. A local `auth.json` holds `tokens.account_id`, checked by key name only. The app server's public source compares the backend's account ID with that value before it trusts account-bound content. An API-key sign-in has no tokens, so it has no account to compare.

**Decision (the user's).** Ask before implementing:

- **Codex.** Step 5 already reads the sign-in file's account ID, and names a file in the Codex home by its fingerprint. Keeping the fingerprint with the kept status and in profile storage adds to what Statumo stores there, so the README's Privacy section changes. The alternative is to leave Codex's readings as they are and document the limit.
- **Claude.** Act on a change Statumo sees while it runs, which is recommended, or have the mod write the account ID into its files, which needs a new mod version.

**Decided.** On 2026-12-11 the user chose the recommended path for both: Codex keeps the fingerprint, as the Fix describes, and the README's Privacy section says so; Claude acts on a change Statumo sees while it runs, with no new mod version.

**Fix, as recommended.**

- **Claude.** When the reader sees the account ID change, including to signed out, ignore `limits.json` until the mod rewrites it, and ignore the transcript's limit stops from before the change ([claude/index.js:86-108](../../../src/providers/claude/index.js#L86-L108)). Otherwise a stop that account A hit shows the new account at 100% until its first reply. Keep a fingerprint of the last account ID, never the ID, and the change's time in `globalState`, so a window that reloads or opens after the change applies it too. Keep them for each machine and each Claude config folder. Identify the machine by a random ID that Statumo saves in a file in its global storage folder (`context.globalStorageUri`), which sits on the machine the extension host runs on. `vscode.env.remoteName` only names the kind of remote, so two SSH hosts would share it. Then switching `statumo.claude.configDirectoryOverride`, or a remote window beside a local one, isn't a change. With no earlier value, as at the first start after this step ships, record the account and no change. Judge that by the time of the reading the reader returns ([limits.js:76](../../../src/providers/claude/limits.js#L76)), not by the file's modified time. After step 2, a rewrite that can't be read returns the last good value, from before the change.
  - Read or create the machine ID synchronously in `activate`, before the loop and the controllers start ([extension.js:543-545](../../../src/extension.js#L543-L545)), since the first passes need it. Pass `context.globalState` and the key to what keeps state: the Claude reader through `createTools`, `createClaudeUsage`, `createGeminiUsage`, `createCodexResets` and the mod check. Today only the mod check receives `context`.
- **Codex.**
  - Keep a fingerprint of the sign-in file's `tokens.account_id`, never the ID itself, with the kept status and in the shared file. When there's no `auth.json`, as with a keyring sign-in, take the account from the live answer's `accountId`, as step 5 does.
  - When the sign-in file's fingerprint changes from its own previous value to another account, record the time. Ignore live readings and log limits from before it. Compare the file with the file, never with an account taken from the live answers, or a leftover file and the keyring would trade places at every pass.
  - A sign-in file that disappears, or that has no account ID, is no change. Codex deletes it whenever it saves the sign-in to the keyring, as at an ordinary token refresh in its `auto` mode, and on sign-out. A sign-out shows in the live answers, which then fail.
  - Record the time the change is noticed, not the sign-in file's modified time. A saved sign-in file that's moved back into place keeps its old modified time, which would let the other account's recent readings through. The cost is small: after a change made while VS Code was closed, the new account's limits show at its next reading.
  - Keep two fingerprints and that time in a file of their own for the Codex home, beside the shared file, so other windows and a restart apply them too: the sign-in file's last fingerprint, which the file is compared with, and the current account, from the file or the live answers, which live answers are dropped against. Keeping only the current account would make the next window compare a leftover file with it and record a change. The file names its format from the start, and a writer never replaces one in a newer format (step 17). They can't go in the shared file. Every window rewrites it whole ([shared-codex-status.js:117-135](../../../src/host/shared-codex-status.js#L117-L135)), so a window still running an older Statumo would drop them at its next write.
  - A shared status with no fingerprint came from such a window. Judge it by its read time alone.
  - On a change, don't delete the shared file, which another window may have just written.
  - One Codex account tracker holds all of this. Step 4 added it as `createCodexAccount`, which `extension.js` creates and gives to `createTools` for the reader and to `createCodexResets`. It reads `auth.json`'s `auth_mode` and `tokens.account_id` (`toAccount`, [account.js:46-60](../../../src/providers/codex/account.js#L46-L60)), and gives the account's fingerprint and the sign-in file's reason code. Step 8 gives it the storage folder, and has it keep the two fingerprints and the change file.
  - Drop a live answer whose `accountId` is present and has a different fingerprint from the account recorded before the read began, whether that account came from the sign-in file or the live answers. The sign-in changed while the read was in flight.
  - When two answers in a row name the same other account, take that as a sign-in change instead. In Codex's `auto` mode the keyring wins, and a leftover `auth.json` can name another account. Without this, every live answer would be dropped with no message.
  - With no account ID from either place, behave as today.
- **Gemini.** The CLI's quota relies on `signedOut` from step 3. Take the helper's plan for `agy usage` quota only from a reading observed in the last 7 days, the length of Gemini's weekly window. Count only those readings when deciding whether every reading names one account, so an old account's reading no longer hides the **Plan** row once it's 7 days old. Step 16 deletes readings older than 30 days, which retires an old account's readings without the user's help. Replace the README's advice to delete them by hand ([README.md:129](../../../README.md#L129)) with a note that after a switch in the CLI, the plan can show the previous account's for up to 7 days, until a terminal session reports the new one.
- Say in the README that after a Claude sign-in change made while VS Code is closed, the new account's limits show at its next reading.

**Test.** For Claude and Codex, a sign-in change clears what was kept for the previous account. A second window that starts after a Codex change ignores the older log limits. A shared status rewritten without a fingerprint, as an older Statumo writes it, leaves the change's time in place. A sign-in file with no account ID changes nothing, and a live answer for another account is dropped. A sign-in file that disappears records no change. With no `auth.json`, the live answer's account is used. Two answers in a row for the same other account count as a sign-in change. A `limits.json` rewritten after a Claude change but unreadable stays ignored. A window that opens after a Claude change still ignores the old `limits.json` and the old account's limit stop. Switching `statumo.claude.configDirectoryOverride`, and the first start with nothing stored, record no change. Two remote windows of the same kind, on two machines, keep their own state. A second window that opens after a leftover `auth.json` settled on the live account records no change. A leftover `auth.json` for account A beside live answers for B settles on B and records one change, not one at every pass. For Gemini, a plan read 8 days ago isn't shown beside `agy usage` quota, and one read yesterday is, even when another account's reading from 8 days ago is still in the folder.

**Changelog.** `Fixed`: after a sign-in change, Statumo no longer shows the previous account's limits where it can tell the accounts apart. Add to the README's Privacy section the fingerprints of the Claude and Codex accounts, and the file in global storage that holds the machine ID.

**Outcome.** Implemented on 2026-12-11.

- **Claude.** `createSignInWatch` in [claude/sign-in.js](../../../src/providers/claude/sign-in.js) compares each read's account with the one saved for the config folder, and keeps a SHA-256 fingerprint of the account ID and the time the change was noticed. `createClaudeSignInStore` in [claude-sign-in.js](../../../src/host/claude-sign-in.js) keeps them in `globalState` under `statumo.claudeSignIn` and the machine key for the config folder. `activate` creates the store and passes it through `createTools` to `createClaudeReader`, which uses a memory store without one. A config file without an account is a sign-out, and so a change; a missing config file, or one that can't be read, says nothing, so the first read of a new config folder records no change. After a change, the reader drops `limits.json` while its reading's time, the file's modified time, is no later than the change, and the transcripts' limit stops from before it ([claude/index.js](../../../src/providers/claude/index.js), `accountLimits` and `markLimitHits`). `lastActiveAt` still counts the dropped file, since it dates use, not the account.
- **Codex.** `createCodexAccount` in [codex/account.js](../../../src/providers/codex/account.js) takes a `signInStore` and keeps, for each Codex home, the sign-in file's last fingerprint, the current account's, and the change's time, in memory when there's no store. `createCodexSignInFile` in [codex-sign-in.js](../../../src/host/codex-sign-in.js) keeps them in a `codex-sign-in-` file named like the shared status, in format 1, and never replaces one in a newer format; this window then applies the change from memory. `read(home, now)` compares the sign-in file with its own last account (`noticeSignInFile`), `identity(home)` gives the current account and the change's time, and `admit` judges a live answer against the account current before its read began, recording a change at the second answer in a row for the same other account, dated by that read's start. The poller's new `receive` asks the target's `identify` and `admit`, which `createCodexResets` wires to the tracker, sets aside a dropped answer with one log line and no failure, and drops kept parts of another account's status in `accept`. The live status and the shared file carry `account`, a fingerprint; `mergeLiveStatus` doesn't mix two accounts' statuses, the shared write keeps only its known fields, and `latest` filters both readings with `forSignIn` in [live.js](../../../src/providers/codex/live.js) before merging. The reader drops log limits logged before the change. The reset command's own account check, `resolveResetAccount`, is unchanged.
- **Gemini.** `soleAccountPlan` takes the current time and counts only readings observed in the last 7 days, and `readPlan` passes the controller's clock.
- **Diagnostics.** The account input, `account` for Claude and `auth` for Codex, carries `signInChangedAt`, and the report says when the signed-in account changed, by its time alone, never a fingerprint or an ID.
- **README.** The Claude and Codex sections describe the change rule and the next reading after a change made while VS Code was closed, the Gemini section replaces the advice to delete readings by hand, and the Privacy section lists the fingerprints, where each is kept, and the fingerprint in the shared app server reading. The machine ID bullet was already there from step 18.

Tests: [claude.test.js](../../../test/providers/claude.test.js) covers a change, a later window, an unreadable rewrite, the mod's rewrite, a sign-out, the first start, a switch of config folder, and two machines sharing `globalState`. [codex.test.js](../../../test/providers/codex.test.js) covers the sign-in file's change dated when noticed, a file with no account ID or none at all, a second window, a file in a newer format, the live account without `auth.json`, a dropped answer, two answers in a row, a leftover `auth.json` that settles with one change and a later window that records none, and the logs' limits in a later window. [codex-live.test.js](../../../test/providers/codex-live.test.js) covers the poller's dropped answer and that nothing is kept for the new account, and `forSignIn` and `mergeLiveStatus`. [codex-resets.test.js](../../../test/host/codex-resets.test.js) covers the shared file's fingerprint and an older Statumo's rewrite without one. [gemini.test.js](../../../test/providers/gemini.test.js) covers the plan from 8 days ago and yesterday, and [diagnostics.test.js](../../../test/view/diagnostics.test.js) the report's line.

### 9. Explain a degraded reading in the hover and the screen reader label

**Status:** Done. Nothing is left; step 10 added the link to its report on an `invalidResponse` note.

**Problem.** When a source fails, the item looks as it does when the source is healthy. The only trace is one line in the output channel. The hover and the label also give two different states the same words: a window that was never reported and a window whose kept reading ran out both read as not reported yet ([sections.js:86](../../../src/view/tooltip/sections.js#L86), [item-view.js:90](../../../src/view/item-view.js#L90)).

**Fix.**

- Show a note only when it changes what the user can trust: the last attempt at a source failed, and the reading on display was observed before that attempt. For example, when the live read times out and the logs' limits are older, the hover's footer says “Using session-log limits from 11:45. Live refresh timed out.” When the logs' reading is newer than the failed attempt, there's no note.
  - The draw path gets only the usage today: `render` ([status-item.js:156](../../../src/view/status-item.js#L156)), its saved `lastRender`, `buildItemView` and `buildTooltip`. Have them take the tool's `sources()` too, and the loop pass them in, so the note and the `unsupportedVersion` hover have something to read.
- Give the reading's own time in the note, never the attempt's.
- Say the same in the screen reader label.
- Give each of a window's five states its own wording in the hover and the label:
  - reported, including a reported 0%;
  - inferred, such as 100% taken from a stopped turn;
  - not reported yet;
  - unknown, because a kept reading ran out in steps 1 to 4, with when it was last read. Step 1 keeps the expired reading and its observed time for this. Gemini's windows keep their empty ring, as today ([gemini/index.js:48](../../../src/providers/gemini/index.js#L48));
  - not part of the plan, as with `noFiveHour`, which already leaves the window out.
- Mark Gemini's token count as an estimate.
- When step 7 reports the Usage mod's inputs as `unsupportedVersion`, the Claude hover says context is missing because the Claude Code that Statumo found is older than the mod needs, and names that version. The note above doesn't cover this, since no mod reading is on display.

**Test.** In `test/view/tooltip.test.js` and `test/view/item-view.test.js`, the hover names the version for `unsupportedVersion`, each state has distinct text and a distinct label, and the note appears only under the rule above, with the reading's original time.

**Changelog.** `Added`: the hover and the screen reader label say when a reading is older because its source failed.

**Outcome.** The notes are in [notes.js](../../../src/view/notes.js). `failureNotes` pairs each reading on display that carries its `observedAt`, the shown windows, the context unless it's idle past the cut-off, and the resets by Claude's kept `observedAt` or Codex's `readAt`, with each input whose last attempt failed after it. `inputReadings` says which readings each input supplies or could replace: `limits`, `usageCache`, `usageFetch` and `transcripts` for Claude's limits, `sessions` for its context, `usageResets` for its resets; `logs`, `appServerLimits`, `appServerResets` and `sharedStatus` for Codex; `cli` or `terminal` for Gemini; and the loop's `read` for all of them. An input a setting switched off (`isOff`) gives no note, and neither does `unsupportedVersion`, which has its own. Readings from one source and time share a note, such as **Using session-log limits and context from 9:45 AM. The session logs couldn't be opened.** The time is the reading's own, on the `statumo.timeFormat` clock, with the date once it isn't today. `versionNote` gives **No context: the Claude Code Statumo found, 2.1.300, is older than the 2.1.326 the Usage mod needs.** `sourceNotes` puts that note first.

- **The draw path.** The loop's `draw` passes `toolSources`, the same list `loop.sources` gives, to `render`, which keeps it in `lastRender` and passes it to `buildItemView` and `buildTooltip`. The hover puts the notes after the footer's table as dimmed italic lines, and the label reads them after the usage.
- **The five states.** Reported: the percent, or 0% with **Last reset** after a reset, as before. Inferred: the hover adds **Inferred: Claude Code stopped a turn at this limit.**, or **Inferred: Codex reported a usage-limit error.** for a Codex reading, and the label reads `(inferred)` after the percent, or after `reached` in a collapsed item. Not reported yet: as before. Unknown: a kept reading that ran out shows **Unknown** with **Last read** and its time in the hover, and `unknown, last read` and the time in the label. The item keeps the empty ring for it, as for a window not reported yet. Not part of the plan: left out, as before.
- **Gemini's token count** reads **About 48.3k / 1m tokens** while `isTokenCountEstimated` is set.
- **README.** The hover paragraph describes the notes, **Unknown**, and inferred limits.

The tests are in [tooltip.test.js](../../../test/view/tooltip.test.js), [item-view.test.js](../../../test/view/item-view.test.js) and [refresh.test.js](../../../test/refresh.test.js), whose kept-limit tests now expect **Unknown** and the note for the rejected read.

**Outcome, the VM check.** Run on 2026-12-11 in `statumo-test`, with VS Code 1.148 and a build of the working tree, on Claude fixtures in a config folder of their own, with `statumo.claude.usageCheckInterval` at 0. The labels were read from the accessibility tree.

- **Unknown, with a note.** The Usage mod's `limits.json` had the 5-hour limit at 40%, resetting in 90 seconds, and the weekly at 60%. Once Statumo had read it, `{not json` was written over it, and the check waited past the reset. The hover's 5-hour section said **Unknown**, with **Last read 11:23 PM** across from its heading, the weekly section kept 60%, and the footer ended with **Using Usage mod limits from 11:23 PM. The Usage mod's limits file gave data Statumo can't read.** The label was `Claude Code idle, context 24% used, 5-hour limit unknown, last read 11:23 PM, weekly limit 60% used. Using Usage mod limits from 11:23 PM. The Usage mod's limits file gave data Statumo can't read.` With a good file, the label had no note.
- **A newer format.** A good file, then one with `version: 2`, kept the good file's 30% and 60%, with **Using Usage mod limits from 11:26 PM. The Usage mod's limits file is from a newer Statumo or Usage mod.**
- **Inferred, and not reported yet.** A `limits.json` with only the weekly limit at 97%, and a transcript whose newest row stopped a turn at the weekly limit, collapsed the item to **Resets Dec 13, 11:26 PM**. The hover's 5-hour section said **Not reported yet**, and the weekly section showed 100% with **Inferred: Claude Code stopped a turn at this limit.** The collapsed label first read `weekly limit reached`, with no mark, so it now reads `Claude Code weekly limit reached (inferred), resets Dec 13 at 11:27 PM`, which a rebuilt package showed.

The `unsupportedVersion` note and Gemini's estimate weren't set up in the VM, since the first needs a saved Claude Code version below 2.1.326 and the second the status-line helper's readings; the unit tests cover both. The VM's settings and fixtures were restored afterward, and the build stays installed.

### 10. Add an integration diagnostics report

**Status:** Done. The VM check passed on 2026-12-11 on VS Code 1.101.2 and 1.148, though 1.148's issue reporter leaves the target for the user to choose.

**Problem.** Someone whose item is missing or out of date has only the output channel to go on. That channel holds what shouldn't be pasted into an issue: file paths in read errors ([refresh.js:197](../../../src/refresh.js#L197)), the last line Claude Code printed as an error ([claude/cli.js:67-68](../../../src/providers/claude/cli.js#L67-L68)), and the reset's ID ([codex-resets.js:326](../../../src/host/codex-resets.js#L326)).

**Fix.**

- Add **Statumo: Show Integration Diagnostics**. It opens a read-only virtual document, so there's nothing to save, and it works when an item has nothing to show.
- For each enabled provider, list from `sources()`:
  - each input and whether it's available;
  - the source chosen for each reading;
  - the last attempt, the last success, the last time the input gave a reading, and the reason code;
  - once steps 15, 16, 18 and 19 are done, each adds its own field: how long the last read took, when the next attempt is due while a source waits after failures, the Usage mod's state, and a source switched off, shown as off, not as failing. The report shows a field only once its step is done;
  - for the Usage mod, whether the folder the `statumo` marketplace names exists, and whether step 18's last check found the mod failing to load. The report runs no `claude plugin` command;
  - a recovery step where there is one, such as updating Claude Code or setting the CLI path.
- Add Statumo's version, the VS Code version, the platform, and each program's version beside the newest version Statumo was checked with. Say so when the installed one is newer. The command runs each program's `--version` in the pre-publish plan's private folder, through step 13's helper, with a 5-second deadline. The user starts it, so list it under what waits for the user in the README's Privacy section.
- Build the report from an allowlist of fields. It never includes raw responses, transcripts, chat titles, paths, account or reset IDs, email addresses, or credentials.
- Hold the log to the same rule at its default level. Log a reason code and the input's name there, and stop logging the reset's ID. Log raw file errors and program messages only at the debug level, which the user turns on.
- Give the report a **Report an Issue** button. It opens VS Code's issue reporter for Statumo (`workbench.action.openIssueReporter`) with the report as the issue's body, so a user's failure arrives with what step 11 needs to make a fixture. The user sees the text before sending it.
  - The command does nothing useful when `telemetry.feedback.enabled` is off, where it only says feedback is disabled, and isn't registered at all in a build without a `reportIssueUrl`, as in some Open VSX builds ([issue.contribution.ts](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/issue/common/issue.contribution.ts)). Read `telemetry.feedback.enabled` before running the command, since with it off the command resolves normally after its message. When it's off, when the command isn't registered, and whenever it fails, copy the report to the clipboard and say where to paste it.
- The loop exposes each tool's last usage for the report. Today only each item holds it, privately. Step 1's loop keeps it for its redraw, so expose that.
- When step 9's note is for `invalidResponse`, the hover links to this command. A changed shape is the failure most worth hearing about.

**Note, from step 1's VM check.** A Usage mod `limits.json` that isn't JSON put no line in `Statumo.log` (2026-12-11, commit f1a4545), so today nothing tells the user why the 5-hour limit shows as not reported. The report's reason code for the input covers it, and the log line at the default level this step adds should too.

**Check, in the VM.** On VS Code 1.101, the oldest supported version (step 21), and a current version, check that the issue reporter opens for Statumo with the report filled in. If 1.101 ignores the body, copy the report to the clipboard there and say so. Use a report of full length, since VS Code may move a long body to the clipboard and ask the user to paste it. Record what the user sees.

**Test.** Put a recognizable string in every input: a path, an email address, an ID, a token, and a chat title. Check that neither the report nor the log at its default level contains any of them, and that the report lists a provider that has no usage.

**Changelog.** `Added`: the command. Add it to the README's Commands and Privacy sections.

**Outcome.** [view/diagnostics.js](../../../src/view/diagnostics.js) builds the report from an allowlist. A version must look like `1.2.3` or `1.2.3-tag`, a reason must be one of `reasonCodes`, and other words lose everything but letters, digits, spaces, dots and dashes. [host/diagnostics.js](../../../src/host/diagnostics.js) gathers what goes in and registers the two commands.

- **The report.** **Statumo: Show Integration Diagnostics** opens `Statumo Diagnostics.md`, a read-only document under the `statumo-diagnostics` scheme, with a progress notification while the programs' versions are read. It has:
  - an environment table: Statumo, VS Code, the platform, the remote, and the last pass with how long it took;
  - a programs table: each program's version beside the newest one checked, noting when the installed one is newer, or older than the minimum;
  - for each provider: whether the item has usage to show; each reading with its source, time and marks (kept, ran out, inferred, estimated); each input with whether it's available, its last attempt, how long it took, its last success, its last reading, its reason and its next attempt; the Usage mod's state for Claude; and **What to try**.

  An input a setting switched off shows as **Off**, and a disabled provider as `Off: statumo.<id>.enabled is false.` A failing input that has a switch names it: **If it keeps failing, set … to stop it until Statumo ships a fix.** Times are in UTC.
- **Programs.** `programLocators` finds Claude Code, Codex and `agy` the way the providers do. `--version` runs in the private folder through `runProgram` with a 5-second deadline, and only the parsed version or a reason code is kept.
- **The Usage mod.** The saved mod state gives the Claude Code version found, when the last check finished, whether the mod is installed, whether it failed to load (yes or no), whether the folder the marketplace names exists, any unfinished check, and any removal. No `claude plugin` command runs.
- **Report an Issue.** The button sits in the editor title bar while the report is open and is hidden from the Command Palette. With `telemetry.feedback.enabled` on and `workbench.action.openIssueReporter` registered, it opens the reporter with `{extensionId, issueBody}`. Otherwise, or if that fails, it copies the report and says to paste it into a new issue, with an **Open New Issue** button.
- **The log.** The loop logs each input's failure at the default level, once per new reason, such as `Claude Code input limits failed: invalidResponse.` It logs again only after the input recovers, which covers step 1's unreadable `limits.json`. Raw file errors, program output, paths and Claude Code's text about the mod moved to the debug level, and no line holds the reset's ID.
- **The loop** gives `lastUsage(toolId)`, and an `invalidResponse` note in the hover ends with a **Show diagnostics** link (`SourceNote.linksReport` in [notes.js](../../../src/view/notes.js)).
- **README.** Commands, Troubleshooting and Privacy describe the report, the `--version` runs, and the debug log level.

Tests:

- [diagnostics.test.js](../../../test/view/diagnostics.test.js) covers the builder.
- [extension.test.js](../../../test/extension.test.js) puts a recognizable path, email address, ID, token and chat title into Claude and Codex fixtures, a fake Claude Code extension, a fake `codex` and a failing `agy`. It checks that neither the report nor the log at its default level holds any of them, and that Codex, with no usage, is listed. The same file covers the reporter and its fallbacks.
- [refresh.test.js](../../../test/refresh.test.js) covers the failure lines and `lastUsage`.
- [tooltip.test.js](../../../test/view/tooltip.test.js) covers the link.

**Outcome, the VM check.** Run on 2026-12-11 in `statumo-test` with a build of the working tree, with Claude Code 2.1.336 and `agy` 1.5.28 installed. The report was full length, with all three providers.

- **VS Code 1.148.** The report opened beside the Claude chat and showed Claude Code 2.1.336 as newer than the 2.1.333 Statumo was checked with. The title bar's **Report an Issue** button opened the issue reporter with the whole report in **Description** and **Bug** chosen. **Target** was blank, though Statumo passed its ID. 1.148's reporter sets the target from `extensionId`, then `updateIssueSourceButtons` clears it, apparently because its list of extensions hasn't loaded yet. Choosing **A VS Code extension** listed Statumo, so the user picks it.
- **VS Code 1.101.2**, in a profile of its own. The reporter opened with **For** set to **A VS Code extension**, **Extension** set to **Statumo**, and the report in **Steps to Reproduce**. **Report an Issue** wasn't in the Command Palette.

Neither version moved the body to the clipboard when the reporter opened. Submitting, where VS Code may do that for a long body, wasn't tried, since it would go to GitHub. The VM's settings weren't changed, and the 1.101 copy and its profile were deleted.

---

## Phase 3: Notice upstream changes

### 11. Catch upstream changes with compatibility tests

**Status:** Done. The scheduled workflow starts running once this reaches `main`, and whether it's still on is checked by hand before each release.

**Problem.** The tests build each provider's input inline, from shapes written when the code was. Nothing notices when a provider changes one, and no check runs against a current provider build.

**Fix.**

- **Fixtures.** When an upstream change breaks a reading, save the smallest input that shows it under `test/providers/fixtures/<provider>/`, named for the provider's version and the case, with the expected reading beside it. Replay it through the reader the extension uses, and check what the item shows. Cover added fields, missing fields, and a truncated write where each behaves differently, and check that the next valid input restores the reading.
- **Guard.** Fixtures need working folders and IDs, so they use named placeholders: working folders under `/workspace/`, a home folder of `/home/user`, email addresses at `example.com`, and IDs from a short list kept beside the guard. Add a test that fails when a file under `test/providers/fixtures/` holds any other absolute path, email address, or ID. An ID is a UUID, or a string of 20 or more letters, digits, `-` and `_` under a key whose name ends in `id`, in any case, such as `userID`. The test also fails on any value but a placeholder under a key whose name contains `token`, `key` or `secret`, such as Codex's `id_token`, `access_token`, `refresh_token` and `OPENAI_API_KEY`, and on any string shaped like a JWT.
- **Scheduled check.** Add a workflow that runs weekly, and can be started by hand after a Codex release. It reads the app server's schema files from the public `openai/codex` repository, under `codex-rs/app-server-protocol/schema/json/`, at the latest release tag and at `main`. That needs no install and no sign-in, and `main` warns before a release ships.
  - Check that every property and enum value in the sample answers the tests use is defined in the schema at the sample's own path, walking the schema from the method's answer type. A name that appears elsewhere in the schema doesn't count, since a field renamed in one type can keep its old name in another: `rateLimitsAnswer` in [fake-programs.js](../../../test/support/fake-programs.js), and the thread messages in [codex-waiting.test.js](../../../test/providers/codex-waiting.test.js). Extend the samples to carry every field the readers use.
  - Check what Statumo sends too: the two account methods and their parameter names, the thread methods, and the four reset outcomes. Keep those names in one list that the client and the check both read.
  - Don't validate the samples against the schema. It requires few fields and allows extra ones, so a renamed field would still validate.
  - The readers' tests use the same samples, so the check can't drift from the code without a test failing.
  - Write both refs and any missing names to the job summary, and fail the run. Fail with a different message when the files couldn't be fetched, since that isn't an upstream change.
  - Before relying on it, confirm that the repository's files match what `codex app-server generate-json-schema` writes on the extension's build. Record the result under the finding below.
  - GitHub turns off a scheduled workflow in a public repository after 60 days without activity. Say so in the workflow's header comment, and check that it's still on before each release.
  - A scheduled workflow runs only from the default branch, so the check starts once this reaches `main`.
  - Name each action by its commit SHA, as step 21 says.
- **What the check doesn't cover.** It reads Codex's app server protocol only. Claude Code and Antigravity publish nothing comparable that needs no sign-in. Their changes are caught by the changed-shapes rule, by the last-reading times from step 7, and by fixtures.
- **Wider checks.** Add them only when a failure calls for one. The wrapper on macOS arm64, and anything that opens a VS Code window, runs in the `statumo-test` VM. Step 21 runs the smoke test on VS Code 1.101, the minimum, and on a current version in CI.

**Finding.** On codex-cli 0.174.0-alpha.17, the build that ships with the Codex extension, the generated schema names every account method, thread method, field, status flag, and outcome that [live.js](../../../src/providers/codex/live.js) and [waiting-protocol.js](../../../src/providers/codex/waiting-protocol.js) read. It generates the same schema with an empty Codex home, so it needs no sign-in. The extension's build can differ from the repository's, so a failure in the scheduled check is a warning to test with the extension's build, not proof that it broke.

The public repository carries the same kind of schema files, such as `codex-rs/app-server-protocol/schema/json/v2/GetAccountRateLimitsResponse.json`. Installing the CLI from npm (`@openai/codex`) is the fallback. Its macOS arm64 binary of 0.174.0 holds the name `generate-json-schema`, but the command hasn't been run from that build.

**Outcome, the comparison.** Run on 2026-12-11. The Codex extension, 26.1204.51411, now ships codex-cli 0.176.0-alpha.10. Its `codex app-server generate-json-schema --out <folder>`, run with `CODEX_HOME` set to a new empty folder, wrote 333 files. Each is byte for byte the file at the same path under `codex-rs/app-server-protocol/schema/json/` at the tag `rust-v0.176.0-alpha.10`, compared by Git blob hash, with none missing or extra on either side. The command runs without `--experimental`, which is what the repository's files hold. So the scheduled check reads what the extension's build would generate for the same version. The latest release, `rust-v0.176.0`, differs from that tag in 30 of the same 333 files, and the check found every name present in the release, in `main`, and in the generated bundle. `newestCheckedCodexVersion` is now 0.176.0-alpha.10.

**Outcome.** The names Statumo sends and reads are in one list, [protocol.js](../../../src/providers/codex/protocol.js): the handshake, the two account methods with functions that build their parameters, the thread requests and notifications, and the four reset outcomes. The client and the waiting protocol read their names from it. The samples moved to [codex-samples.js](../../../test/support/codex-samples.js), which `rateLimitsAnswer` and the waiting tests' messages now come from, extended to the `codex` bucket in both views, both windows with their reset times, a reset with its expiry beside a used one, and every thread request, reply and notification the waiting protocol reads. [codex-schema.js](../../../scripts/codex-schema.js) (`npm run check:codex-schema`) downloads the bundled `codex_app_server_protocol.schemas.json` at the latest release's tag and at `main`'s commit, and walks each sample from its method's type in [check.js](../../../scripts/codex-schema/check.js). A reply's type is the request's parameters type with `Response` in place of `Params`. `--file <path>` checks a generated bundle instead, which the job summary suggests when a name is missing. The workflow is [codex-schema.yml](../../../.github/workflows/codex-schema.yml), on Mondays and by hand, and it needs no `npm ci`. The reader dropped its fallback to a `code` field in a reset's answer, since no schema has one, so such an answer now settles nothing, like any other outcome the schema doesn't name. The first fixtures are three Codex session logs in the shape 0.176.0 writes, replayed by [codex-fixtures.test.js](../../../test/providers/codex-fixtures.test.js): an added field shows the reading, a missing `used_percent` keeps the earlier limits as kept and reports `invalidResponse`, and a line cut off mid-write is waited on with nothing failing. The guard and its placeholders are in [fixture-guard.js](../../../test/support/fixture-guard.js). It checks strings only under a key for a token, key or secret, since Codex's `total_tokens` and `last_token_usage` hold counts and objects.

**Test.** The guard test, and unit tests for the schema check against a small sample schema with a name present and a name missing.

**Changelog.** None.

---

## Phase 4: Contain Statumo's own failures

### 12. Keep the Usage mod off Claude Code's critical path

**Status:** Done. Both checks in the VM wait for the user to sign in to Claude Code there, so what 2.1.326 offers (`after`, `waitUntil`, `next.budget`, `sessionId`) and what the session calls return during a `/clear`'s end are still unrecorded.

**Problem.** Each of the mod's handlers finishes its own work before it passes the event on ([register.js:441-498](../../../claude-mod/hooks/register.js#L441-L498)). That work reads the session's details and its context use, then writes files. The handlers swallow errors, but not slowness. A slow disk, a full one, or a slow `$.session.usage()` holds up the start of every turn and session, and every measure event.

The mod API types that ship with Claude Code 2.1.337 say how long. An agent's first request waits for the `turn.start` hooks for 3 seconds at most, nothing waits on `session.state`, and time spent in a `$` call doesn't count against a hook's own 10-second budget. So a slow write can hold up a session's start and measure events with no limit, and each turn's start by up to 3 seconds.

**Check, in the VM.** Both checks need an account signed in inside the VM, which the user provides.

- Load a test mod whose `turn.start` handler waits 5 seconds before passing the event on, and record how late the turn starts. The types say 3 seconds at most. Do the same for `session.start`.
- Load a test mod that logs each event's name and time to a file, and starts a write 1 second after `session.end` is passed on. Run `claude -p` once, then quit an interactive session. For each, record whether `session.end` arrives before Claude Code exits, and whether the late write lands. Also record `next.budget.remainingMs` at `session.end`, on 2.1.326 and on a current version.

**Finding.** The mod API types that ship with Claude Code 2.1.337 (`types/claude-code.d.ts` in the bundled plugin-authoring skill) say that `session.end` has one short wall-clock bound for every hook, 1.5 seconds by default, read through `next.budget.remainingMs`. At the bound Claude Code aborts a `$` call in flight. They also say `session.end` fires when a `-p` run is done, and that the event carries the ending session's ID as `sessionId`.

**Fix.**

- Put each handler's work in one queue for the mod, added to when the event arrives, and pass the event on at once without waiting for it.
  - Copy what the work reads from the event before passing the event on, since Claude Code may change or reuse it after: a measure event's `context` and `rateLimits`, a state event's `status` and `waitingFor`, a turn event's `agentId`, and a classic start's `source`.
  - Today the waiting is also what keeps the events in order. Without one queue, a slow turn start could finish after its turn's end and leave the session marked working.
  - The runtime already supports work after a handler returns: the heartbeat calls `$` long after ([register.js:283](../../../claude-mod/hooks/register.js#L283)).
  - Start the reads of the session's ID, place and context when the event arrives too, and hand their results to the queued work: `$.session.id()`, `$.session.info()`, `$.session.root()` and `$.session.usage()` ([register.js:211-219](../../../claude-mod/hooks/register.js#L211-L219)). At `session.end`, take the ID from the event's `sessionId`. Write that session's last files with the folder and transcript path last written for it, kept on its entry, not with a fresh `$.session.info()` or `$.session.root()`, which may already describe the next session after `/clear`. Remove its status file by that ID. Record in the VM check what those calls return during a `session.end` whose reason is `clear`. Work that runs late would otherwise read whichever session is current by then. After `/clear`, a held-up `session.end` would end the new session and leave the old one's heartbeat running. The old session's last write would be dropped as well, since a write is skipped when the place it reads names another session ([register.js:155-157](../../../claude-mod/hooks/register.js#L155-L157)).
- `session.end` is the one event that waits. Claude Code can exit as soon as the event is passed on, and work still in the queue would be lost with it. The session's last files would then say it's working or waiting, and Statumo would show that for up to 3 minutes ([activity.js:12-19](../../../src/usage/activity.js#L12-L19)).
  - At `session.end`, wait for the queue to finish before passing the event on, for at most half of `next.budget.remainingMs` and never more than 500 milliseconds. Every hook and Claude Code's own end step share that time, so a slow disk mustn't take all of it from the others. A `remainingMs` that isn't finite counts as no budget. A runtime without `next.budget` waits up to 500 milliseconds, with the timer built as the 10-second one below is built. A runtime without timers waits with no limit, as it does today. Passing the event on at once there would lose the last writes at most exits.
  - Run the end of the session in queue order, after the work queued before it: the heartbeat's cancel, the bump of `entry.generation`, and the final writes. `endSession` bumps the generation ([register.js:403](../../../claude-mod/hooks/register.js#L403)), and `enqueue` drops every write queued under an earlier one ([register.js:136-141](../../../claude-mod/hooks/register.js#L136-L141)). Nothing is queued then today, since every handler waits for its writes. Once events pass on at once, a bump on arrival would drop the last measure's `limits.json` write and the turn's idle write, as at the end of a `-p` run.
  - Where `$.session.waitUntil` exists, also hand it the queue at `turn.complete` and at each measure event. A `claude -p` run then waits at its exit, up to 30 seconds, until the queue settles, and raises `session.end` after. It delays no interactive quit, so the wait above stays for those. Check for it with `typeof`, since 2.1.326 may lack it, and record in the VM check whether it has it.
  - Queued work other than the end checks, when it runs, whether its session has ended, and then does nothing. A heartbeat checks `isEnded`, then awaits its context read before it queues its write ([register.js:231-235](../../../claude-mod/hooks/register.js#L231-L235)), so it can rewrite the status file after the end removed it.
  - The types say a `-p` run raises `session.end` when it's done. If the check finds otherwise, wait the same way at the last event such a run raises.
- Give 10 seconds to each call into the runtime that isn't a file write or removal: `$.session.usage()`, `$.session.info()`, `$.session.id()`, `$.session.root()`, and `$.clock.now()` ([register.js:104-128](../../../claude-mod/hooks/register.js#L104-L128)). A call that runs out is skipped, as a failed one is today. A context read that runs out goes on with the last context, and a clock read with the system clock. An ID or place read that runs out skips the write, as a failed one does today ([register.js:320-330](../../../claude-mod/hooks/register.js#L320-L330)), since a last value could belong to the session before a `/clear`. At `session.end`, when the event has no `sessionId`, as may be so on 2.1.326, use the ID read when the event arrived.
  - Build the timer from `$.clock.after`, which 2.1.337's types offer, or from `$.clock.every` canceled at its first tick where `after` is missing. The heartbeat already relies on `every`. Record in the VM check whether 2.1.326 has `after`.
  - A runtime without timers gives no limit, as it gives no heartbeat today ([register.js:283-285](../../../claude-mod/hooks/register.js#L283-L285)). A call that hangs there holds up only the mod's queue.
- Never give up on a file write or removal. A write that finished after a newer one would replace it, since each write takes the session's state as it stands then ([register.js:153-165](../../../claude-mod/hooks/register.js#L153-L165)). Writes and removals stay one at a time, in order. One that hangs holds up only the mod's queue, never Claude Code.
- Bump the mod's version in `plugin.json`, so Statumo's check and `claude plugin list` can tell the new mod from the old. Sessions that start after Statumo updates run it (step 18).

**Test.** In `test/claude-mod/register.test.js`, give the fake runtime a file write that doesn't finish until the test lets it. Check that:

- every handler but `session.end`'s passes its event on before the write finishes;
- `session.end` is passed on once the queued writes finish, or when one doesn't, after half the budget, at most 500 milliseconds, and after 500 milliseconds with no budget or an infinite one;
- an ID read that runs out skips its write, and a context read that runs out writes the last context;
- a measure held up behind a slow write, then `session.end`, still writes `limits.json`;
- with `$.session.waitUntil` in the fake runtime, `turn.complete` and measure events hand it the queue, and without it nothing fails;
- a heartbeat whose context read finishes after the session ended writes no status file;
- a `session.end` after `/clear` writes the ended session's file with its own folder and transcript path;
- a `session.end` held up behind a `/clear` ends the session its `sessionId` names, and a context read starts when its event arrives;
- without a timer in the fake runtime, `session.end` is passed on only once the writes finish;
- after a held-up write, a `session.end` followed by a new session's start ends the first session, removes its status file, and leaves the new session's files as its own events wrote them;
- a turn's start and end, both held up, still leave the session idle once the writes finish;
- with a timer in the fake runtime, a context read that never finishes is skipped after 10 seconds, and its write still goes out in order with the last context;
- a clock read that never finishes gives a write dated by the system clock;
- a state event changed after it was passed on still writes the wait it arrived with;
- a held-up write or removal is never overtaken by a later one.

**Changelog.** `Fixed`: the Usage mod no longer holds up Claude Code while it writes its files.

**Outcome.** The mod keeps one queue, `work` in [register.js](../../../claude-mod/hooks/register.js), and every handler but `session.end`'s adds its work there and passes the event on at once. Each handler copies what it needs from the event first, and starts its reads of the session's ID, place and, where it writes the context, its live context as the event arrives (`readOnArrival`); the queued work waits for them. The state snapshot that seeds a session new to the process now comes from the same place read, dropped when a `session.state` event arrived during it. `session.end` queues the session's end behind the earlier work, takes the ID from `sessionId` or else from the ID read on arrival, writes to the place kept on the session's entry (`where`), and waits for the queue for half of `next.budget.remainingMs`, at most 500 milliseconds, or 500 where the budget is missing or not finite. Every read from the runtime other than a write or removal gives up after 10 seconds, on a timer from `$.clock.after`, or `$.clock.every` canceled at its first tick. A runtime without either has no limit and an end that waits for the queue. `turn.complete` and `session.measure` hand the queue to `$.session.waitUntil` where it exists. A heartbeat queues its write at once, and the write does nothing when its session has ended or started again by the time it runs. The per-session queues are gone: the one queue keeps every write and removal in order, so `enqueue` no longer drops anything, and the generation now only stops a heartbeat from before the end. The mod stays at 0.6.0, since step 17's bump to it hasn't been released, and the two steps ship together. `claude-mod/README.md` describes the timing. The line references in this step's Problem and Fix describe the mod as it stood before this step, at commit a6b5e28. The tests are in [register.test.js](../../../test/claude-mod/register.test.js): its fake runtime now records `after` timers so a test can fire them, can hold writes and removals, and can switch to another session, as a `/clear` does. Twelve of the new tests fail against the mod before this step; the one for a runtime without timers passes there too, as it should. No check ran in the VM, since both need a signed-in account.

### 13. Stop a program and everything it started

**Status:** Done. Nothing is left, though the stubborn-program tests skip Windows, where only the program itself is stopped.

**Problem.** Each program Statumo runs is stopped with one `SIGTERM` at its deadline: `claude` ([cli.js:48](../../../src/providers/claude/cli.js#L48)), `codex app-server` ([app-server.js:210](../../../src/providers/codex/app-server.js#L210)), `agy` ([gemini/cli.js:104](../../../src/providers/gemini/cli.js#L104)), and the Keychain read ([resets.js:66](../../../src/providers/claude/resets.js#L66)). A program that ignores the signal keeps running, and so does any program it started. With the Codex poll every 5 minutes, a program that always hangs that way leaves one more process behind each time. When the extension stops, programs still running are left alone, except Gemini's, which an abort signal stops.

**Fix.**

- On macOS and Linux, start each program in its own process group, with `spawn` and `detached: true`. At its deadline, send `SIGTERM` to the group. 2 seconds later, send `SIGKILL` to the group, whether or not the program itself has exited, and ignore the error when the group is already gone. A program can exit at once and leave behind one it started that ignores `SIGTERM`.
  - `execFile`'s `timeout` and `signal` options stop only the program itself, so use Statumo's own timers in their place. Keep the output limits that `execFile`'s `maxBuffer` gives today.
  - Keep Gemini's cancel when the settings change ([gemini/cli.js:104](../../../src/providers/gemini/cli.js#L104)). An abort stops the group the same way a deadline does.
- Put the launch in one shared helper: the working folder, the deadline, an `AbortSignal`, the group stop, the output limit, and which way a run failed. `runClaudeJson` passes a signal through ([cli.js:135-147](../../../src/providers/claude/cli.js#L135-L147)), so step 18's deadline stops the `claude plugin` runs, not only the wait for them. Before the pre-publish plan's step 1, four places start programs in three ways ([cli.js:46-53](../../../src/providers/claude/cli.js#L46-L53), [gemini/cli.js:104](../../../src/providers/gemini/cli.js#L104), [resets.js:66](../../../src/providers/claude/resets.js#L66), [app-server.js:182](../../../src/providers/codex/app-server.js#L182)).
  - A run that exits with a code other than 0 returns the code or signal, and the captured output and error output, apart from a timeout, an abort and `notFound`. Step 3 tells `security`'s outcomes apart by the code, and finds `agy`'s signed-out answer in such a run's output. The helper's `ProgramError` carries both, and `runFile` builds its message from them ([cli.js:50](../../../src/providers/claude/cli.js#L50)).
  - Steps 3 and 5 need the failure kind, and the pre-publish plan's step 1 needs the working folder. Whichever of these steps is done first adds the helper, and the others use it.
  - The app server keeps its own message handling, and uses the helper for the launch and the stop.
- On Windows, keep today's stop. Say so in a comment.
- Every stop, not only a deadline, stops the whole group: the app server after each answer ([app-server.js:210](../../../src/providers/codex/app-server.js#L210)), and every program still running when the extension stops.
- When the extension stops, `deactivate` returns a promise that lasts until each group still running has exited or been sent `SIGKILL`. Before the pre-publish plan's step 1 it was empty, so the 2-second follow-up would never run. It now returns the registry's wait ([extension.js:557-559](../../../src/extension.js#L557-L559)). Keep the running groups in a registry in the helper's module, which `deactivate` reads. VS Code waits up to 5 seconds for it.
- Keep the deadlines as they are, except the search for `claude` on the PATH. It runs `claude --version` with the 120-second default ([cli.js:117](../../../src/providers/claude/cli.js#L117)). Give it the 5 seconds the other `--version` runs have.

**Test.** Add to `test/support/fake-programs.js` a program that starts a child, ignores `SIGTERM`, and writes both process IDs to a file. Add a second one that exits on `SIGTERM` while its child ignores it. Run each through each launch site with a short deadline, which each site takes as a parameter. Today the Keychain read, `agy`, `readClaudeVersion` and the PATH search have theirs fixed ([resets.js:61-66](../../../src/providers/claude/resets.js#L61-L66), [cli.js:104](../../../src/providers/gemini/cli.js#L104), [cli.js:179](../../../src/providers/claude/cli.js#L179), [cli.js:117](../../../src/providers/claude/cli.js#L117)). Check and check that neither process is running afterward. Do the same when the extension stops while each one runs. These tests skip Windows.

**Changelog.** `Fixed`: a program that doesn't stop at its deadline is forced to, with any programs it started.

### 14. Keep one failure from stopping the extension

**Status:** Done. Nothing is left: the VM check passed on 2026-12-11.

**Problem.**

- A setting of the wrong type stops Statumo from starting. A number in `statumo.codex.homeDirectoryOverride`, for example, makes `readSettings` throw, since `resolveFolder` calls `trim` on it ([settings.js:180](../../../src/settings.js#L180), [paths.js:35](../../../src/files/paths.js#L35)). `activate` reads the settings before it registers anything ([extension.js:394](../../../src/extension.js#L394)), so no item and no command appears.
- The refresh loop reads the settings and the folders outside the per-tool `try` ([refresh.js:246-247](../../../src/refresh.js#L246-L247)). When either throws, the pass rejects, and nothing catches it.
- `activate` sets up every provider in one block ([extension.js:295-410](../../../src/extension.js#L295-L410)). One that throws stops the rest.
- A throw while drawing an item is logged as **Couldn't read … usage** ([refresh.js:144-163](../../../src/refresh.js#L144-L163)), which points at the wrong cause.

**Check, in the VM.** Put a number in `statumo.codex.homeDirectoryOverride` and a string in `statumo.warningThreshold` in `settings.json`, then reload the window. Record whether VS Code passes the values on as they are, and what Statumo shows.

**Fix.**

- `readSettings` never throws. Each setting of the wrong type counts as unset, and its default applies. Log each such setting once. `readSettings` has no logger and several modules import it, so it returns the bad keys beside the settings, and the loop logs them.
  - A setting that switches something off is the exception: the three `enabled` settings, `statumo.gemini.fetchQuotaAutomatically`, `statumo.claude.usageCheckInterval`, and the two that step 19 adds. A value of the wrong type there counts as off. Each default is on, and someone who wrote `"false"` or `"0"` meant off.
  - `statumo.claude.usageCheckInterval` keeps today's reading of text: text that reads as a number gives that number, so `"15"` stays 15 ([settings.js:137-141](../../../src/settings.js#L137-L141)). Anything else counts as off. That includes `true`, which today reads as 1 and fetches every 5 minutes.
  - `statumo.gemini.fetchQuotaAutomatically` already counts anything but `true` as off ([gemini-usage.js:214](../../../src/host/gemini-usage.js#L214)). Applying the default to either setting would start fetches the user had stopped.
- Send every direct settings read through `readSettings`, including the mod check's `claude.enabled` ([prompt.js:516](../../../src/mod/prompt.js#L516)), where the text `"false"` counts as on today. Otherwise the check would run `claude` while the item is off.
- Read the settings and folders inside the loop's `try`. A pass that can't read them is skipped and logged once, and the next pass tries again.
- Set up each provider's controllers on their own. One that throws is replaced by one that reports nothing, its failure is logged and kept as `unexpected` for step 7, and the other providers and every command still start.
- Catch a throw from drawing apart from one from reading, and log it as a drawing failure.

**Test.**

- In `test/settings.test.js`, a value of each wrong type for each setting gives the default, or off for a setting that switches something off. `"15"` in `statumo.claude.usageCheckInterval` gives 15, and `true` gives off.
- In `test/refresh.test.js`, a settings read made to throw once is logged once, and the next pass draws. `readSettings` no longer throws after this step, so the loop's guard covers a later mistake. Its test and the setup test below are two of the three places that inject a failure the extension can't produce, with step 1's stubbed read. Both guard against a later mistake.
- A controller that throws at setup leaves the other items and all commands working.
- No unit test loads `extension.js` today. `activate` takes its controller factories from an object the test can replace. Extend `test/support/fake-vscode.js` with `commands`, `env`, `window.createOutputChannel`, `window.onDidChangeWindowState`, `workspace.onDidChangeConfiguration`, `workspace.onDidChangeWorkspaceFolders` and `workspaceFolders`, and its context with `globalStorageUri` and `extension`. Steps 6, 10 and 13 need the same, plus what each uses itself: step 6 `window.showInputBox` and `getConfiguration().update`, and step 10 `workspace.registerTextDocumentContentProvider`, `workspace.openTextDocument`, `window.showTextDocument` and `env.clipboard`. Whichever is done first adds the shared part.
- A render that throws is logged as a drawing failure.

**Changelog.** `Fixed`: a setting with a value of the wrong type no longer stops Statumo from starting. `Changed`: `true` in `statumo.claude.usageCheckInterval` turns fetching off, and the text `"false"` in `statumo.claude.enabled` turns off the Usage mod check as well as the item.

**Outcome.** `readSettings` lists each ignored value in `invalidSettings`, with `isOff` for a setting that switches something off, and the loop logs each once, and again if it's fixed and broken again ([settings.js](../../../src/settings.js), [refresh.js](../../../src/refresh.js)). A value that isn't one of a setting's choices, such as `"36h"` in `statumo.timeFormat`, is listed too, since it already counted as unset. The defaults Statumo applies, the click commands' included, are checked against the manifest's by a test that writes a value of each wrong type into every declared setting. `activate` takes its controller factories from the exported `controllerFactories`, and one that throws is replaced by a stand-in that reports nothing, logged as an error and kept as `unexpected` in `activate`'s `setupFailures` for step 7. `test/support/fake-vscode.js` now has the shared part of the `activate` harness: `commands`, `env`, `window.createOutputChannel`, the three events with a `fire` helper, `workspaceFolders`, and the context's `globalStorageUri` and `extension`; `test/extension.test.js` uses it. A pass that couldn't read its settings finished before the loop stored it, which left the loop thinking a pass was still running, so the loop now clears a pass only after storing it. The VM check didn't run: `statumo-test` couldn't start, since macOS runs at most two VMs and two `avendary-*` VMs were running. The unit test covers what users see, with the same two values; the VM check still has to show whether VS Code passes the values on as they are.

**Outcome, the VM check.** Run on 2026-12-11 at commit f1a4545 in `statumo-test`, with VS Code 1.148. With `"statumo.codex.homeDirectoryOverride": 42` and `"statumo.warningThreshold": "30"` in the user settings, VS Code passed both values on unchanged. Statumo started normally, with both items and no pop-ups, and logged two warnings: `Statumo can't use the value of statumo.codex.homeDirectoryOverride, so it uses the setting's default.` and the same for `statumo.warningThreshold`.

### 15. Wait longer while a source keeps failing

**Status:** Done. Nothing is left; step 10's report shows when the next attempt is due.

**Problem.** A source that fails is tried again at its usual interval, however many times it has failed:

- `claude -p /usage` and the reset request to Anthropic, at `statumo.claude.usageCheckInterval`, 15 by default and never under 5, whenever Claude was used after the last cached reading ([usage-fetch.js:38-44](../../../src/providers/claude/usage-fetch.js#L38-L44), [usage-fetch.js:112](../../../src/providers/claude/usage-fetch.js#L112)). A failed fetch leaves the cache as it was, so each interval tries again;
- `agy usage`, every 5 minutes ([gemini-usage.js:17](../../../src/host/gemini-usage.js#L17));
- the Codex app server, every 5 minutes ([live.js:690](../../../src/providers/codex/live.js#L690)), and again on focus when the last reading is more than a minute old ([codex-resets.js:27](../../../src/host/codex-resets.js#L27)).

A 429 from Anthropic counts as a failure in step 3, but nothing waits longer because of it.

**Fix.**

- The first failure keeps the source's normal wait, so one bad attempt changes nothing. Each further failure in a row doubles the wait, up to 1 hour, and adds up to 10% at random. Only the focused window fetches, so the random part keeps many users' machines from retrying together after an outage, not one user's windows. A success returns the wait to normal.
- Focus reads follow the same wait.
- Keep each source's failure count and next attempt in `globalState`, under step 8's machine key, so a newly focused window doesn't retry at once. For Codex, keep them in a file of their own beside the shared status for the Codex home instead, since older windows rewrite the shared file whole, and a window reads the status again on focus whenever it's over a minute old ([codex-resets.js:271](../../../src/host/codex-resets.js#L271)). That file names its format from the start, and a writer never replaces one in a newer format (step 17).
- Step 3's `skipped` isn't a failure, so it keeps the normal wait.
- A manual fetch always runs, and its outcome counts like any other. So does the fresh read the Codex reset command makes first ([codex-resets.js:294](../../../src/host/codex-resets.js#L294)), which the user started too.
- The automatic Claude fetch is two sources: `claude -p /usage`, then the reset request ([claude-usage.js:184-218](../../../src/host/claude-usage.js#L184-L218)). A `claude -p` failure doubles the wait of the whole fetch. A reset request failure doubles only that request's wait, and while it waits the fetch runs `claude -p` alone.
- When Anthropic answers the reset request with a 429 and a `Retry-After` header, wait at least that long before the next automatic fetch of Claude's usage. That holds off `claude -p /usage` as well as the reset request, since both ask the same endpoint ([resets.js:174](../../../src/providers/claude/resets.js#L174)). The cache and the grants stay as they are meanwhile.
  - Keep the time in `globalState`, so every window and a reload wait too. Keep it for each machine and Claude config folder, as step 8 keeps the Claude account. Each window has its own fetcher ([claude-usage.js:159-160](../../../src/host/claude-usage.js#L159-L160)), and one that hasn't read resets yet would fetch at once.
  - Accept the header's date form as well as seconds, and wait at most 1 hour.
- Step 10's report shows when each source's next attempt is due while it waits.
- A source that answers `signedOut` in step 3 isn't failing, so it keeps its normal wait.
- A program that isn't found keeps its normal wait too. Trying a missing program again costs nothing, and a longer wait would keep a newly installed `claude`, `codex` or `agy` from showing for up to an hour. Today it shows at the next interval.

**Test.** With a controlled clock and the random part set to none, a source with a 5-minute interval that fails three times is tried again after 5, 10 and 20 minutes, and a success brings back 5. A source whose program isn't found is tried again every 5 minutes. A manual fetch, and the reset command's fresh read, run while the source waits. A 429 with `Retry-After: 3600` holds off the next `claude -p /usage` run and the next reset request for an hour, in a second window and after a reload too, and a manual fetch still runs. A date form is read, and a wait longer than an hour is cut to an hour.

**Changelog.** `Changed`: Statumo waits longer between attempts while a source keeps failing.

**Outcome.** `nextBackoff` and `waitAfterFailures` in [backoff.js](../../../src/usage/backoff.js) work out each wait. The first failure is counted but holds nothing off, so the source's own interval applies and a newly focused window, or a Codex focus read, tries as before. Each further one in a row doubles the wait, up to an hour, and then adds up to 10% at random, so a wait at the cap can reach 66 minutes. A success, `signedOut`, `skipped` and `notFound` give no wait. A normal wait over an hour, such as a `statumo.claude.usageCheckInterval` of 120, is never cut. `parseRetryAfter` reads seconds or a date, cut to an hour.

- **Claude.** `createWaitStore` in [waits.js](../../../src/host/waits.js) keeps each source's failure count and next attempt, and the hold from a `Retry-After`, in `globalState` under `statumo.waits` and step 8's machine key for the Claude config folder, so a second window and a reload wait too. `createClaudeUsage` keeps `usageFetch` and `usageResets` there. No automatic fetch starts while `usageFetch` waits or the hold lasts, and no first reset read is due while `usageResets` waits. While it waits, an automatic fetch runs `claude -p /usage` alone and keeps the grants. `fetchClaudeResetGrants` gives `retryAfterMs` with a 429, and the fetcher tells the fetch whether the user asked for it, so a manual fetch runs both whatever the waits.
- **Gemini.** `createGeminiUsage` keeps `cli`'s wait in the same store, keyed by the machine and `~/.gemini`, since `agy` names no config folder. The terminal feed reads local files, not a program, so it keeps its 3-second reads.
- **Codex.** The poller's automatic reads, from its timer and from `readIfOld` on focus ([codex-resets.js:271](../../../src/host/codex-resets.js#L271)), don't run while the Codex home waits. The fetch command, the reset command's fresh read and its read after a reset always run, and `accept` and `fail` count every outcome. An answer counts as a failure only when neither of its parts can be read. `createCodexWaits` in [codex-waits.js](../../../src/host/codex-waits.js) keeps the wait in a `codex-waits-` file named by the machine key for the Codex home, beside the shared status, in format 1 from the start. It deletes the file after a success, and never replaces or deletes one in a newer format. The count goes on from what any window saved.
- **`sources()`.** `usageFetch`, `usageResets`, `cli`, `appServerLimits` and `appServerResets` carry `nextAttemptAt` while they wait, for step 10's report.
- **README.** Troubleshooting says how the waits work and what always runs, and Privacy what Statumo keeps for them.

The tests are in [backoff.test.js](../../../test/usage/backoff.test.js), [waits.test.js](../../../test/host/waits.test.js), [claude-usage.test.js](../../../test/host/claude-usage.test.js), [gemini.test.js](../../../test/providers/gemini.test.js), [codex-live.test.js](../../../test/providers/codex-live.test.js) and [codex-resets.test.js](../../../test/host/codex-resets.test.js), each on a fake clock with no random part. The tries after 5, 10 and 20 minutes, the normal wait after a success or a missing program, and a manual read during a wait run against both the Gemini controller and the Codex poller, and the Gemini test checks a second window too. The Claude tests run the `Retry-After` hold across a second window and a reload, and a reset request that waits on its own. No check runs in the VM.

### 16. Bound the work each pass does

**Status:** Done. Nothing is left; step 10's report shows the timings.

**Problem.**

- Gemini's status-line helper writes one file for each account, chat and working folder ([snapshots.js:159-160](../../../src/providers/gemini/snapshots.js#L159-L160)), and nothing deletes them. In terminal mode, every window reads every file every 3 seconds, focused or not, and opens each one again even when it hasn't changed ([snapshots.js:336-368](../../../src/providers/gemini/snapshots.js#L336-L368), [gemini-usage.js:226](../../../src/host/gemini-usage.js#L226)).
- The reads run on the extension host, which every extension shares, and no one knows how long a pass takes. Files read whole grow with use: `.claude.json` is 287 KB on the developer's machine and grows with project history.

**Fix.**

- Delete Gemini readings that haven't changed in 30 days, in the daily prune that already deletes Claude's session files ([extension.js:420-448](../../../src/extension.js#L420-L448)). Prune the configured folder and the helper's default folder, with the reader's safeguards:
  - only a folder that `isPrivateDirectory` accepts, as `readSnapshots` requires ([snapshots.js:338](../../../src/providers/gemini/snapshots.js#L338)), so a `statusLineDirectory` set to a shared folder loses nothing;
  - only files named as the helper names them, and the helper's leftover temporary files (`.<uuid>.tmp`, [snapshots.js:185-191](../../../src/providers/gemini/snapshots.js#L185-L191)) more than a day old, which a helper stopped between its write and its rename leaves behind;
  - never through a link, checked with `lstat`.
- Read a Gemini reading again only when it has changed. Keep `readSnapshot`'s checks, which `createCachedJson` doesn't make: it refuses to follow a link, requires a file the user owns that others can't read, and caps the size ([snapshots.js:96-105](../../../src/providers/gemini/snapshots.js#L96-L105)). Check the file's status-change time (`ctime`), size and inode with `lstat` first, and skip the open when all three match the last read. Use `ctime`, not the modified time, since a change of owner or permissions moves `ctime` and leaves the modified time alone.
  - Keep the parsed file, not the checked reading. `validateSnapshot` compares the reading's times with the clock ([snapshots.js:201-211](../../../src/providers/gemini/snapshots.js#L201-L211)), so run it on every pass, as today.
- Time each pass and each tool's read. Give step 7's `sources()` how long each input's last read took, for step 10's report.
- Time the JSON parse of each file read whole, such as `.claude.json`, on its own. Waiting on the disk doesn't hold up other extensions, but parsing does, since it runs on the extension host's thread. Log once when a parse takes more than 50 milliseconds, naming the input.
- Don't limit file sizes until the timings show a need.
- `createCachedJson` takes a logger and a clock for the parse timing. `readSnapshots` becomes a reader created once for each folder, since it now keeps what it last read. Export `isPrivateDirectory` for the prune, which tests it.

**Test.** The prune deletes an old reading and an old temporary file, and leaves a recent one, a file with another name, a link, and everything in a folder others can read. An unchanged reading isn't opened again, and one dated just ahead of the clock is refused on one pass and accepted on a later one without being opened again. A reading replaced by a link, or one whose permissions change to let others read it, is read again and refused. A slow parse is logged once, with the clock passed in, so the test doesn't depend on timing.

**Changelog.** `Fixed`: Statumo deletes Gemini status-line readings that haven't changed in 30 days. Say so in the README's Gemini and Privacy sections.

**Outcome.** `pruneSnapshots` in [snapshots.js](../../../src/providers/gemini/snapshots.js) deletes readings unchanged for 30 days, by modified time, and staged `.<uuid>.tmp` files over a day old, in each private folder, skipping links and other names. The daily prune in [extension.js](../../../src/extension.js) runs it on `statumo.gemini.statusLineHelperDirectory` and the helper's default folder, in its own `try`, through `startupTasks.pruneGeminiReadings`, which the extension tests replace so nothing in the real home folder is deleted. `readSnapshots` is now `createSnapshotReader(directory)`, one for each folder: the controller makes one for the terminal feed's folder at each `configure`, and one for the plan's folder. It keeps each file's parsed contents by `ctime`, size and inode from `lstat`, opens only a file whose three changed, keeps the last pass's readings for a file in a newer format itself in place of the `kept` option, and runs `validateSnapshot` on every pass. A file that held nothing usable isn't kept, so it's opened again at each pass, as before.

- **Timing.** Each `SourceState` has `durationMs`, which `record` takes, and `timeRead` and `readClock` (`performance.now`) in [sources.js](../../../src/usage/sources.js) measure it. Every input records it: each Claude reader input, with `account` and `usageCache` sharing one read; Codex's `logs`, without the titles' time, `titles` and `auth`; `appServerLimits` and `appServerResets`, from the poller and the reset command's fresh read; `sharedStatus`, `waiting`, `usageFetch`, `usageResets`, `cli` and `terminal`. The loop times each tool's read as `read`, and each pass, which `loop.lastPass()` gives for step 10.
- **Parse timing.** `createCachedJson` takes `{ name, log, clock }` and logs, at the info level, the first parse over 50 milliseconds once for each reader, naming the input, such as `Claude Code's .claude.json`, never its path. `createTools` passes the log to the Claude reader's account, limits, session and status readers, and `activate` to the Codex account tracker. The fetcher's own `.claude.json` reader and the shared Codex status reader take no log, since their callers' test loggers only warn, and they read at most every few minutes.

Tests: [gemini-snapshots.test.js](../../../test/providers/gemini-snapshots.test.js) covers the prune, a reading dated ahead of the clock that is refused, then accepted without being opened again, and a reading made readable by others or replaced by a link. [cached-json.test.js](../../../test/files/cached-json.test.js) covers the slow parse with a clock passed in, [refresh.test.js](../../../test/refresh.test.js) the read and pass timings, and [sources.test.js](../../../test/usage/sources.test.js) `timeRead`. No check runs in the VM.

---

## Phase 5: Tolerate mixed versions

### 17. Name the format of every file Statumo writes

**Status:** Done. Nothing is left, though the `newerFormat` and `olderFormat` codes the readers now keep reach the hover and the report only with steps 7, 9 and 10. Step 12 changed the mod within the same unreleased 0.6.0.

**Problem.** Two versions of Statumo's parts often run at once:

- After an update, windows that haven't reloaded keep running the old extension.
- Claude Code sessions that are already running keep the old mod until they restart.
- The Codex wrapper and the Gemini status-line helper run through step 6's launchers. Until Statumo activates and rewrites a launcher, it can run a different Statumo than the windows do.
- VS Code, VS Code Insiders and Cursor each run their own Statumo, and all of them read the one mod's files in a Claude profile. The mod comes from the newest of them, since step 18's repair leaves a newer mod in another build's folder alone, unless it fails to load.

Two kinds of file name their format, and their readers accept only that one: the Codex waiting files ([waiting-files.js:103](../../../src/providers/codex/waiting-files.js#L103)) and Gemini's readings ([snapshots.js:115-118](../../../src/providers/gemini/snapshots.js#L115-L118)). The rest name none: the mod's session, status and limits files, and the shared Codex status ([shared-codex-status.js:36-64](../../../src/host/shared-codex-status.js#L36-L64)). A reader can't tell a file in another format from one in its own.

**Fix.**

- Add a `version` to each file that has none, starting at 1. A file without one is in the format from before versions, read as 0.
- Make each reader's accepted range and each writer's version parameters that tests can set. At 0.1.0 only two formats exist, so the tests for a file two formats back, and for a reader in the first version of a change, need made-up numbers.
- Change a format's version only when a reader of the previous format would misread the file, such as a field renamed or given a new meaning. Adding a field leaves the version alone, since readers ignore fields they don't know. Otherwise an older Statumo would skip every file from a newer mod, and the Claude item would go blank whenever another VS Code build updated the mod.
- Every reader accepts the newest format it knows, which can be one ahead of what its build writes, and the one before that. It skips a file in a format newer than it accepts, keeps its last value, and records `newerFormat` for step 7. Step 10's report then says to update Statumo in this VS Code build, or to put this build's mod back with the install command (step 19).
- A reader also skips a file in a format older than it accepts, and keeps its last value. For the mod's files it records `olderFormat`. The mod updates with Statumo (step 18), so such a file mostly comes from a Claude Code session that started two mod versions ago and still runs. It also comes from a mod that step 18's check couldn't update, as when the Claude item was off. Step 9's note and step 10's report then say to restart the Claude Code sessions that started before Statumo updated, or to run the install command.
- Record a format code only from files that are current. The mod's session and status files count only for sessions that are live by the rules in [activity.js](../../../src/usage/activity.js). Session files of ended sessions stay for 30 days, and status files for a day ([sessions.js:321](../../../src/providers/claude/sessions.js#L321)), and after going back a version they would show `newerFormat`, with the wrong advice, for a month. Gemini's readings are judged by the newest one in the folder.
  - A file in a newer format can't be read, so judge whether its session is live by the file's modified time, against the same cut-offs.
- Only the formats that had no version accept a file without one: the mod's files and the shared Codex status. The Codex waiting files and Gemini's readings have always named theirs, so their readers keep refusing a file without one.
- When a format changes, readers accept the previous one for at least one published version, pre-releases included, and writers write only the current one. This applies to the Codex waiting files and Gemini's readings too, which accept only their own format today. Keep Gemini's `statumo-v1` folder name, since the helper's path names it.
- A format change ships in two versions. The first reaches the release channel and teaches every reader the new format, while every writer keeps the old one. Only a later version switches the writers.
  - A build one version behind then still reads every file: a release build that shares a Claude profile with a pre-release, a window that hasn't reloaded, or a build rolled back by one version.
  - Without this, a pre-release that changed a mod file's format would blank the Claude item in every release build that shares the profile, and they'd have no version to update to.
- A writer never replaces a file in a newer format when the file holds something a later write wouldn't bring back. Two files do, and windows running different versions share both: the reset that step 5 remembers, and the account change that step 8 records.
  - Before a window writes one, it reads the file's version, and leaves a file in a newer format alone.
  - For the remembered reset, the reset command stops there, as step 5 says. It never offers another reset while it can't read the one that's remembered.
  - For the account change, the window keeps what it would have written in memory, for that window only.
  - Step 5 comes before 0.1.0, so every published build follows this rule for its file.
  - The other files need no check. Each write of one is a whole, fresh reading, so replacing a newer format drops nothing that the next write doesn't bring back. That includes the shared Codex status. An older window that skips a newer file finds no last status, and writes its own reading over it ([shared-codex-status.js:117-135](../../../src/host/shared-codex-status.js#L117-L135)), which a newer window can read. Gemini's readings are the exception: the helper carries the plan and unchanged times forward from the previous file ([snapshots.js:165-178](../../../src/providers/gemini/snapshots.js#L165-L178)). An older helper that skips a newer file drops the plan until Antigravity reports it again, which is accepted.
- Files that later steps add name their format from the start: the reset that step 5 remembers, the account change that step 8 records, and the failure count that step 15 keeps for Codex. Fields that later steps add to an existing file, such as step 8's account fingerprint in the shared Codex status, leave its version alone.
- Write the rule in `claude-mod/README.md` and beside each format's version constant.
- Bump the mod's version in `plugin.json`.

**Test.** For each file, a reader accepts a file in its current format and in the one before, and a reader built in the first version of a change accepts the new format while its writer keeps the old. It skips one in a newer format and reports `newerFormat`, and reads one in its own format with an added field. The readers of the mod's files and the shared Codex status accept a file without a version, and the readers of the Codex waiting files and Gemini's readings refuse one. A reader of the mod's files skips one from two formats back and reports `olderFormat`. A session file in a newer format from an ended session is skipped with no code. A window leaves a remembered reset in a newer format as it is, and it writes its own reading over a shared Codex status in a newer format. The mod's test also checks that files from the previous mod still read.

**Changelog.** `Changed`: Statumo's files name their format, so two versions of Statumo can run at once. Update the formats in `claude-mod/README.md`.

**Outcome.** The shared check is `judgeFormat` in [formats.js](../../../src/files/formats.js), which reads a file without `version` as 0 and says whether a file is `current`, `newer`, `older` or `invalid` against a `FileFormats` range of `write`, `oldest` and `newest`. The rule is written there, in short beside each format's constant, and in full in `claude-mod/README.md`. Step 5's `resetFileFormats` now uses the same type and check, with the same results: a file without a version, or in an older format, is damaged. The cached JSON reader takes a range and keeps the last good reading of a skipped file with `newerFormat` or `olderFormat`. The formats:

- The mod's session, status and limits files: `modFileFormats` in [sessions.js](../../../src/providers/claude/sessions.js), `{ write: 1, oldest: 0, newest: 1 }`. The mod writes `version` from `fileFormat` in [register.js](../../../claude-mod/hooks/register.js), bumped to 0.6.0 here. A test sets the version the mod writes through `register`'s third argument, since Claude Code passes the mod's options second. A session file skipped for its format records its code only when the file changed within 3 minutes, or one of its status files did, and a status file only when it changed within 3 minutes. The readers take the time as an optional argument.
- The shared Codex status: `sharedStatusFormats` in [shared-codex-status.js](../../../src/host/shared-codex-status.js), `{ write: 1, oldest: 0, newest: 1 }`. Its new `reason(home)` gives `newerFormat` for step 7, and counts an older format as none. A write treats a file in another format as no last status and writes its own reading over it.
- The Codex waiting files: `waitingFormats` in [waiting-files.js](../../../src/providers/codex/waiting-files.js), `{ write: 1, oldest: 1, newest: 1 }`. `readWaitingSnapshots` now returns `{ snapshots, reason }`, with `newerFormat` only when a newer file changed within the 15 seconds a writer can go unconfirmed, and the waiting reader gives it through `reason()`.
- Gemini's readings: `snapshotFormats` in [snapshots.js](../../../src/providers/gemini/snapshots.js), `{ write: 1, oldest: 1, newest: 1 }`. `readSnapshots` now returns `{ readings, byFile, reason }`, with `newerFormat` when the newest file in the folder is newer. The terminal feed passes the last `byFile` back, so a file now in a newer format keeps its last reading, and keeps the code in the controller's `failure`. The plan read beside `agy usage` ignores the code.

The tests are in [formats.test.js](../../../test/files/formats.test.js), [claude.test.js](../../../test/providers/claude.test.js), [register.test.js](../../../test/claude-mod/register.test.js), [shared-codex-status.test.js](../../../test/host/shared-codex-status.test.js), [codex-waiting.test.js](../../../test/providers/codex-waiting.test.js) and [gemini.test.js](../../../test/providers/gemini.test.js). Step 5's tests already cover a window leaving a remembered reset in a newer format alone. No check runs in the VM.

### 18. Keep the Usage mod running and its installer accurate

**Status:** Done. The check in the VM waits for a later batch of VM checks, since another agent was using the VM and it needs Claude Code 2.1.326 installed there, and its interactive sessions then wait for the user's sign-in.

**Finding.** Claude Code runs the mod from the folder the `statumo` marketplace names, not from the copy it installed. Checked with Claude Code 2.1.333, in a separate config folder with a made-up API key and no network, using copies of the mod that each wrote which copy ran:

- With the folder there, a new `claude -p` session ran the folder's code. It did so even when the folder held 0.6.0 and the installed version was still 0.5.0, with no `claude plugin update` run.
- With the folder gone, no copy ran. Claude Code logged `Marketplace statumo failed to load: cache-miss`, and `claude plugin list --json` gave the entry an `errors` list of text, `["Marketplace statumo failed to load: cache-miss"]`, and an `errorDetails` list, `[{"type": "marketplace-load-failed", "marketplace": "statumo"}]`.
- `claude plugin marketplace add` with another folder repoints the marketplace, and says installed plugins "now update from the new source". `claude plugin update` then moves the installed version to the folder's, down as well as up. With the folder gone, it fails with `not_found` and still exits with code 0.
- `claude plugin list --json` gives the folder as `readFromFolder` and its version as `folderVersion`, beside the installed `version`.

So repointing the marketplace is what updates the mod. The update offer only brings the installed version number in line.

**Check, in the VM.**

- Repeat the check with Claude Code 2.1.326, the oldest the mod supports, for `claude -p` and for an interactive session. Record here whether either runs the installed copy when the folder is gone or holds another version.
- On 2.1.326, record whether `claude plugin list --json` reports `folderVersion`, `readFromFolder`, `errors` and `errorDetails`, and what an `errorDetails` entry looks like. Record whether `marketplace add` repoints there, and whether `plugin update` moves the version down.
- With an interactive session running, repoint the marketplace, then delete the folder it named before. Record whether the running session keeps its mod, switches to the new folder's, or loses it.
- Record whether two profiles of one VS Code build can each hold a different Statumo version.

**Problem.**

- **The mod stops after a Statumo update.** Statumo repoints the marketplace only when the mod needs no install or update (`offerClaudeMod` before this step), and does nothing for 24 hours after an offer. After an update that ships a newer mod, the marketplace keeps naming the old folder. Once VS Code deletes it, new sessions run no mod until the user accepts the offer. After **Don't Ask Again**, the offer never comes back.
- **The update offer asks about a change that has already happened.** A repoint updates the mod whatever the user answers. Statumo also reads only the installed `version` (`findInstalledMod` before this step), so after a repoint with no `plugin update` it would see an update waiting at every check.
- **Removing Statumo from one VS Code build stops the mod in all of them.** With Statumo in two builds, the marketplace names one build's folder. When Statumo is uninstalled there, the folder goes, and the other build doesn't notice until its next check.
- **Two builds repoint it back and forth.** With Statumo in two VS Code builds, each sees the other's folder as stale (`isMarketplaceStale` before this step) and repoints the marketplace on every start.
- **Output Statumo can't read looks like no mod.** Output that isn't JSON already fails and is logged ([cli.js:144](../../../src/providers/claude/cli.js#L144)). But when `claude plugin list` gives JSON that isn't a list, or a list of entries in another shape, the mod counts as not installed. Statumo then offers to install it every day, even when it's installed. The marketplace list has the same gap.

**Fix.**

- **The mod updates with Statumo.** Ask only before the first install, and remove the update offer. When the bundled mod is newer than the one Claude Code runs, the check repoints the marketplace and runs `claude plugin update usage@statumo` without asking. It logs the update and shows nothing, since sessions that start afterward run the new mod. Running ones keep theirs until they restart, unless the VM check finds otherwise.
  - Run `plugin update` with the installed mod's `--scope`, as today.
  - Confirm the update by listing the plugins again: it worked when `version` equals `folderVersion`. `plugin update` exits with 0 when it fails with `not_found`. Log a failure once. The install command then reports it.
  - While Claude Code is older than the mod's minimum, change nothing and warn once, as today.
  - Say so in the README's Claude Code, Privacy and Development sections, and in the pre-publish plan's permissions list. The Development section still says Statumo offers an update only when the bundled mod is newer (before this step).
  - The install command still installs a missing mod, and updates one the check couldn't. It judges the mod up to date by the version the check compares, not by `version` alone as before this step.
- **What the check reads.** From `claude plugin list --json`, read `folderVersion` and `errorDetails` beside `version`. The `errors` text goes to the log only.
  - Compare the bundled mod with `folderVersion`, the version Claude Code runs.
  - When the list has no `folderVersion`, as from a Claude Code that doesn't report it, compare with `version`, run `plugin update` after every repoint, and confirm the update by `version` alone.
  - An entry in `errorDetails` of type `marketplace-load-failed` for the `statumo` marketplace means no mod runs. Repoint the marketplace, even when it names another build's folder with a newer mod, since that folder doesn't load. Any other error, such as a newer mod an older Claude Code refuses, changes nothing and is logged once. Record in the VM check what each kind looks like.
  - Save, for step 10's report, whether the list taken after the repair still reports a load error, as a yes or no. Never save Claude Code's text, which can hold paths.
  - When `folderVersion` and `version` differ after the repair, run `plugin update` so they match.
- **One check, less often.** One check serves the repair, the update and the install offer. Run it at the first start after Statumo's folder changes, as it does after an update, and otherwise at most once a day. Keep these from the last check that finished in `globalState`, all saved when it finishes: Statumo's own folder, the folder the marketplace names after the repair and whether it existed then, whether the mod failed to load, and the time.
  - Keep them, the last attempt, the start time, the removal flag and **Don't Ask Again** for each machine and each Claude config folder, by step 8's machine key. Step 8 describes the key. Step 18 or the pre-publish plan's step 5, whichever is done first, adds it, since both come before 0.1.0. Steps 8 and 15 use it later. `globalState` is believed to stay on the user's own machine for a remote window too. Without the key, a local window and a remote one would each find the other's folder gone and run the check at every focus, and a switch of `statumo.claude.configDirectoryOverride` would follow the old folder's marketplace. Pre-publish step 2's VM check records whether it's shared.
  - Today a user whose mod is up to date runs `claude` three times at every start of every window, since the offer's time is kept only when there's something to offer.
  - A check counts as finished once the repair is done, before an install offer is shown. An offer can wait hours for an answer. A check still unfinished then would expire after 10 minutes, and run again in another window with a second offer.
  - Keep the check's start time too, saved before it runs, so windows that start together rarely each run it. One window's saved time takes a moment to reach the others, so two can still run the check at once, as they can today.
  - A check that ends without finishing, whatever the reason, saves the time and Statumo's folder as its last attempt: `claude` not found, Claude Code too old, a list that's `invalidResponse`, or the 5-minute deadline. The next check, from any trigger, waits a day after it, or until Statumo's folder or `statumo.claude.configDirectoryOverride` differs from the attempt's. Otherwise a changed list shape, or a user without Claude Code, would run the check at every start and every focus, even after **Don't Ask Again**.
  - The one-time repoint after a folder change still compares with the last finished check's folder, so it waits for a check that can run.
  - Give the whole check one 5-minute deadline. Each `claude plugin` command may take 120 seconds ([cli.js:14](../../../src/providers/claude/cli.js#L14)), and the check runs up to six of them. The deadline aborts the commands still running, through step 13's signal. A start with no finish stops counting after 10 minutes, twice that deadline. A window closed or reloaded during the check can't clear its start. Without this limit the next start would skip the check for a day, or until the next update for a user who chose **Don't Ask Again**.
  - The check stays off while the Claude item is off, repair included, as today ([prompt.js:516](../../../src/mod/prompt.js#L516)). When the item is turned on, run the check then, as at a start, not at the next start.
  - The install command still checks every time it runs.
- **A folder that's gone.** At every start, and when a window gains focus at most every 10 minutes, check that the marketplace's folder that the last finished check saved still exists. VS Code windows can stay open for days. That takes one file-system call and no `claude` run. When a folder that existed at the last finished check is gone now, run the check at once, whatever the time of the last one, also for a user who chose **Don't Ask Again**.
  - A folder already gone at that check waits for the daily check, and so does any folder after a check that didn't finish. That happens when Claude Code is too old, the mod isn't installed, or the repoint failed. Otherwise every start and focus would run `claude` again, every 10 minutes.
- **The repair.** When the mod is installed, repoint the marketplace before anything else, then run `plugin update`. Repoint it when the folder it names:
  - is gone;
  - sits beside Statumo's current folder in the same extensions folder, which makes it this build's other version. VS Code deletes that folder later, often after the first start that follows the update, so it can't be left alone while it still exists. Repoint for this reason only at the first check after Statumo's own folder changed. Two profiles of one build share the extensions folder, and if each can hold its own Statumo version, they would otherwise trade the mod every day.
    - A window whose own folder is older than the saved one, while the saved folder still exists, hasn't reloaded since an update. It runs no check and saves nothing. Otherwise it would move the mod back to its older version until it reloads, and a newer window would move it forward again.
    - After going back a version, the repair runs once VS Code deletes the newer folder, through the rule for a folder that's gone. Until then the install command puts the older mod back at once (step 19);
  - sits outside any VS Code extensions folder, such as a repository that an Extension Development Host pointed it at. Today's code repoints it back too (`isMarketplaceStale` before this step);
  - holds an older mod than the bundled one.
- After the pre-publish plan's Remove command, the check makes no repair until the user installs the mod again. Remove saves that the mod was removed. Otherwise a removal that left the plugin behind would have its marketplace added back.
  - The flag is kept for each VS Code build and profile. Clear it when the install command runs, or when a check finds the mod installed and loading, as after a manual reinstall.
  - The README's manual install steps say that the installed Statumo then points the marketplace at its own copy of the mod.
- Leave the marketplace alone when it names another VS Code build's folder that exists and holds the same mod or a newer one. Two builds then stop repointing it back and forth.
  - A VS Code build's folder is one named `jacobcassidy.statumo-<version>`, with or without a platform suffix, that holds `claude-mod`, wherever it sits, except in Statumo's own extensions folder, where it's this build's other version. That covers VS Code, Insiders, Cursor, Windsurf, VSCodium, remote servers and `--extensions-dir`. Any other folder is outside one.
- When Statumo runs from a development folder, as step 6 defines it, it runs no check and changes nothing, as step 6 leaves the launchers alone. The install command still works there.
- **Don't Ask Again** stops only the install offer, not the repair or the update. For a user who chose it, run the check only after a folder change or when the folder is gone, never daily, since many of them have no mod. The exceptions are when the last finished check left the mod installed and its folder gone, as after a failed repoint, and when the last check didn't finish and the last finished one left the mod installed. Keep the daily check for them then, or the mod would stay off until Statumo's next update. Pre-publish step 5's Remove sets **Don't Ask Again**, so this includes everyone who removed the mod and installed it again. Say so in the README's Claude Code section.
- Apply the changed-shapes rule to both lists. JSON that isn't a list, or a list whose entries hold none of the keys Statumo reads, is `invalidResponse`. Then Statumo makes no offer and doesn't repoint, and logs it once.

**Test.** In `test/mod/plan.test.js` and `test/mod/prompt.test.js`:

- with a newer bundled mod, the check repoints the marketplace and runs `plugin update` without an offer, also with **Don't Ask Again**;
- a marketplace that names this build's other folder is repointed at the first check after Statumo's folder changed, even while that folder exists and holds the same mod, and not at later checks;
- a marketplace that names a folder outside any extensions folder is repointed, and Statumo running from a development folder runs no check;
- a marketplace that names another build's existing folder, with the same mod or a newer one, is left alone;
- an entry whose `folderVersion` differs from `version` gets `plugin update` with the installed scope, and one with a `marketplace-load-failed` entry in `errorDetails` is repointed;
- an update whose new list still shows `version` unlike `folderVersion` is logged as failed;
- with Claude Code older than the mod's minimum, the check changes nothing;
- with the mod up to date, a second start on the same day runs no `claude` command, and a start the next day runs the check once;
- with the marketplace's saved folder gone, a start runs the check at once, on the same day and with **Don't Ask Again**, while Statumo's own folder is unchanged;
- with **Don't Ask Again**, otherwise only a start after a folder change runs the check;
- a gone folder is also noticed when a window gains focus, at most every 10 minutes;
- a marketplace whose folder is gone is repointed, and so is one with a `marketplace-load-failed` entry whose folder is another build's newer one;
- with **Don't Ask Again**, a mod left installed with its folder gone after a failed repoint is checked again the next day, and so is an installed mod after a check that didn't finish;
- saved state for one Claude config folder or machine doesn't count as a change for another;
- a folder named like Statumo's extension folder counts as another build's wherever it sits, except beside Statumo's own folder, and any other folder as outside;
- a folder that was already gone at the last finished check doesn't run the check again at the next start or focus;
- the saved load error is a yes or no, taken after the repair;
- with no `folderVersion` in the list, the check runs `plugin update` after every repoint and confirms it by `version`;
- the whole check stops at its 5-minute deadline;
- with `claude` not found, the next search waits a day or a folder change;
- a failed update and an unreadable list are each logged once;
- the install command judges the mod up to date by the version the check compares;
- a window that starts after another has saved the check's start runs no check, and a check that doesn't finish runs again at the next start;
- a start saved by a window that then closed stops counting after 10 minutes, and both folders are saved only by a check that finishes;
- a check that shows the install offer counts as finished before the offer is answered;
- with the Claude item off, no `claude` command runs, and turning it on runs the check;
- a check that ends with `claude` not found, or Claude Code too old, saves nothing to the finished check's state, and the next check waits a day;
- after Remove, the check makes no repair, and a later check that finds the mod installed and loading clears the flag;
- a window whose own folder is older than the saved one, while that folder exists, runs no check;
- a check that ends with an `invalidResponse` list, or at its deadline, waits a day before the next one from any trigger;
- only a `marketplace-load-failed` entry leads to a repoint;
- unreadable output for either list makes no offer and no change.

Give the fake Claude Code a state file, so `plugin update`, `marketplace add`, `marketplace remove` and `plugin uninstall` change what the next `plugin list` and `marketplace list` print. Whichever of this step and the pre-publish plan's step 5 is done first adds it ([fake-programs.js:92-156](../../../test/support/fake-programs.js#L92-L156)). The pre-publish plan's Remove tests use it too.

**Changelog.** `Changed`: the Usage mod updates with Statumo, without asking. `Fixed`: the mod keeps running after Statumo updates, and Statumo no longer offers to install it when it can't read Claude Code's plugin list.

**Outcome.** The machine key is in [machine.js](../../../src/host/machine.js): `readMachineId` reads or creates `machine.json` in global storage, `{ "version": 1, "id": "<random UUID>" }`, mode `0600`, synchronously in `activate` before the controllers start, and `machineKey(machineId, folder)` gives a 16-character SHA-256 fingerprint of the ID and the resolved folder. A file it can't read, or one in a newer format, which it leaves alone, gives an ID for that session only, with one warning. The check is `createModCheck` in [prompt.js](../../../src/mod/prompt.js), with the pure rules in [plan.js](../../../src/mod/plan.js): `readPluginList` and `readMarketplaceList` for the shapes, `placeModFolder` for own, sibling, other build and outside, `planRepair`, `isCheckDue` and `isWindowBehind`. It keeps `statumo.claudeMod.finished`, `.attempt`, `.startedAt`, `.removed` and `.dontAsk`, each followed by a dot and the machine key for the Claude config folder (`modStateKeys`, `openModState`), and the pre-publish plan's step 5 sets `removed` and `dontAsk` through them. The old unkeyed `statumo.claudeMod.dontAsk` and `offeredAt` are no longer read. `activate` runs the check through `startupTasks.checkClaudeMod` at the start, on focus, and when `statumo.claude.enabled` or `statumo.claude.configDirectoryOverride` changes. The fake Claude Code in [fake-programs.js](../../../test/support/fake-programs.js) keeps its plugins and marketplaces in a state file, lists `readFromFolder` and `folderVersion` for a folder that exists and the 2.1.333 `errors` and `errorDetails` for one that's gone, and can hang or fail any command, a failure answering `not_found` with exit code 0. Decisions the plan left open:

- A list taken while the marketplace fails to load has no `folderVersion`, as 2.1.333 prints it, so the check reads it as a Claude Code that doesn't report one and runs `plugin update` after the repoint. Rechecked on 2.1.333, an update with nothing to change answers `outcome: "ok"` with `updateOutcome: "up_to_date"`, so the extra run costs one command.
- An installed mod whose marketplace isn't added counts as a folder that's gone, and is repointed, unless the mod was removed.
- After Remove, the mod counts as installed and loading again when it's listed with no `errorDetails` and the marketplace names a folder that exists, so a Claude Code that doesn't report errors can't clear the flag with a missing marketplace.
- With Claude Code too old, the warning pops up only when the check would install or repair something, once for each window. The install command always warns.
- The install command saves what it found as a finished check, and says the mod was updated whenever it repointed the marketplace or updated the mod.
- A change of `statumo.claude.configDirectoryOverride` runs the check as turning the item on does, since the new folder has its own state.
- Rechecked on 2.1.333 in a scratch config folder: with the folder gone, `plugin update usage@statumo --scope user --json` printed `"outcome":"failed"` and `"failureCode":"not_found"` but exited with 1, not 0, with or without `--json`. The check treats both as a failure, and the confirming list decides either way.

---

## Phase 6: Recover and release

### 19. Let users switch off one source or go back a version

**Status:** Done. Nothing is left; step 10's report names each switch as the recovery step for a source that keeps failing.

**Problem.** When a provider change breaks a source before Statumo ships a fix, the user can't stop just that source. The Codex app server and the reset request to Anthropic stop only when the whole provider is off, or for Claude, when every usage fetch is. Two sources already have switches: `statumo.claude.usageCheckInterval` set to 0, and `statumo.gemini.fetchQuotaAutomatically`.

Going back a version doesn't always undo the mod. Claude Code runs the mod from the folder the marketplace names (step 18). Going back in one VS Code build puts that build's older mod back once VS Code deletes the newer folder, through step 18's repair. But when another build still runs the newer Statumo, the marketplace names that build's folder, and the repair leaves a newer mod in another build's folder alone. The install command doesn't help: it says the mod is up to date when the installed one is newer (`installNow` before this step).

**Fix.**

- Add `statumo.codex.fetchLimitsFromAppServer`, on by default. Off, Statumo never starts the app server: Codex shows the logs' limits, the hover hides **Usage Resets**, and the reset and fetch commands say the setting is off.
- Both settings count a value of the wrong type as off, as step 14 says for the switches.
- Add `statumo.claude.fetchAvailableUsageResets`, on by default. While it's off, no first reset read is due, so `claude -p /usage` runs only on its own schedule (step 3). Off, Statumo sends no reset request, and the hover hides **Usage Resets**. The setting also lets a user keep Statumo from sending their sign-in token to Anthropic. The request sends it in a header to `api.anthropic.com` ([resets.js:210-211](../../../src/providers/claude/resets.js#L210-L211)), and the README's Privacy line for this setting says so.
- Give both settings `"scope": "application"`, so they can be set in user settings only. The provider switches, such as `statumo.claude.enabled`, stay settable in a trusted workspace, so a project can hide an item. The pre-publish plan's step 1 keeps an untrusted workspace from setting them. A setting without a scope can be set in a project's `.vscode/settings.json`, which would turn a source back on that the user switched off.
  - Don't use `machine`, the path settings' scope. It keeps a workspace out too, but VS Code doesn't sync a `machine` setting, and a remote window doesn't inherit it from the local user settings. A user who switched off the reset request would still send their token from every SSH or container window, where Statumo runs on the remote side.
  - An `application` setting syncs, and applies to every profile and every remote window. VS Code keeps it in the default profile's settings. The Settings editor saves it there from any profile, and a value typed into another profile's `settings.json` has no effect, which VS Code marks in the editor. Say so in the README.
- Give the two existing switches the same scope: `statumo.gemini.fetchQuotaAutomatically` and `statumo.claude.usageCheckInterval`. Do this part before publishing, since a scope is harder to change once people have set the setting in a workspace.
- Let the install command put this build's mod back.
  - When the mod Claude Code runs is newer than the bundled one, the command says so and asks whether to use this build's version. Then it repoints the marketplace and runs `plugin update`, which moves the installed version down too (step 18's finding).
  - The message also says that another build with the newer Statumo puts its mod back at its next check, unless Statumo goes back there too.
  - The check at startup still never repoints away from a newer mod in another build's folder, unless it fails to load, so two VS Code builds don't trade versions.
- Add a Troubleshooting section to the README: each source, the switch that stops it, and what the item shows without it. It also says how to install an earlier version with **Install Specific Version…** in every VS Code build that runs Statumo, and that the mod goes back with it.
- Step 10's report names the switch as the recovery step for a source that keeps failing.

**Check, in the VM.** In a second VS Code profile, turn a switch off in the Settings editor, then by hand in that profile's `settings.json`. Record which of the two takes effect, and what VS Code shows for the other.

**Test.** With each switch off, no request is made, the rest of the usage shows, and the commands give their message. A test reads `package.json` and checks that the switches have the `application` scope: the two existing ones when their scope changes before 0.1.0, and all four with the rest of this step. With the mod Claude Code runs newer than the bundled one, the install command asks first, then repoints the marketplace and runs `plugin update`. The check at startup leaves a newer mod in another build's folder alone, and repoints away from this build's newer folder after going back a version, once that folder is gone.

**Changelog.** The scope change before 0.1.0 has its own entry, `Changed`: `statumo.gemini.fetchQuotaAutomatically` and `statumo.claude.usageCheckInterval` can be set in user settings only, with the README sentence. The rest of the step: `Added`: both settings. `Changed`: the install command can replace a newer Usage mod with the one this version ships. Add the settings to the README's Settings section and Privacy section, and say there that the four switches are set in user settings only and apply to every profile and remote window.

**Outcome.** `readSettings` gives `claudeReadUsageResets` and `codexReadAppServer`, each read as a switch, so a value of the wrong type counts as off ([settings.js](../../../src/settings.js)). `statumo.gemini.fetchQuotaAutomatically` already counted anything but `true` as off, and still does.

- **Codex.** `getTarget` in [codex-resets.js](../../../src/host/codex-resets.js) gives no target while `statumo.codex.fetchLimitsFromAppServer` is off, as while the item is off, so the poller, the focus read and the reset command start no app server, and `latest` gives no live status. The item shows the logs' limits, and the hover has no **Usage Resets**. The reset command says Statumo reads resets from the app server and doesn't start it while the setting is off. The fetch command, which the hover's refresh icon runs, redraws the items from the logs and says the setting is off.
- **Claude.** In [claude-usage.js](../../../src/host/claude-usage.js), a fetch sends no reset request while `statumo.claude.fetchAvailableUsageResets` is off, `readResets` asks for no first reset read and forgets the grants it holds, so turning the setting back on reads them first, and `summarizeResets` gives none. The fetch command still runs `claude -p /usage`.
- **Scope.** The four switches have `"scope": "application"`, and their descriptions and the README's Settings section say they're set in user settings only and apply to every profile and remote window. A test checks that exactly these four have the scope.
- **The install command.** `isRunningNewer` in [plan.js](../../../src/mod/plan.js) tells a newer mod Claude Code runs from a folder that exists and loads. When it does, and the repair would keep that folder or repoint only because it's this build's other version, the command asks first, in a modal warning that names both versions and says another build with the newer Statumo puts its mod back at its next check. **Use This Version** runs `planRepair` with `useBundled`, which repoints for the new reason `requested`, then runs `plugin update`, which moves the installed version down. Declining keeps the newer folder and only brings the installed version in line with it, as a later check would. A folder that's gone, fails to load, or sits outside any extensions folder is repaired as before, without asking. The check at startup never passes `useBundled`.
- **README.** A Troubleshooting section lists each source, the switch that stops it, and what the item shows without it, and how to go back with **Install Specific Version…** in every build, with the mod following.
- **Steps 7 and 10.** Step 7's `sources()` can read whether each source is switched off from `readSettings`. Step 10's report doesn't exist yet, so naming the switch as the recovery step for a source that keeps failing is left for it.

**Outcome, the VM check.** Run on 2026-12-11 in `statumo-test`, with VS Code 1.148 and a build of the working tree installed in a new second profile. In that profile the Settings editor labeled `statumo.codex.fetchLimitsFromAppServer` **(Applies to all profiles)**, and unchecking it saved `false` to the default profile's `settings.json`, not the second profile's, which has none. That value took effect in the second profile's window: **Statumo: Fetch Codex Usage Now** gave the setting-off message. With the default profile's settings restored and `false` typed by hand into the second profile's `settings.json`, the value had no effect: the fetch command tried the app server and gave **Couldn't read Codex usage**. VS Code marked the key in that file with an information hint, `This setting has an application scope and can only be set in the settings file from the Default profile.`, and a **Fix** quick fix. A `false` in the workspace's `.vscode/settings.json` had no effect either. The VM's settings and profile list were restored afterward.

### 20. Ship compatibility changes to a pre-release first

**Status:** Done. The README says how to switch to the pre-release and back, and the pre-publish plan's step 8 lists the release steps; the process itself starts with the first release after 0.1.0.

**Problem.** Every user gets each release at once. A change to how Statumo reads a provider is tested against the provider versions on the developer's machine, and users run many others.

**Fix.**

- Publish changes to how Statumo reads a provider as a pre-release first, by running the pre-publish plan's release workflow on the tag with its `prerelease` input checked, which packages and publishes with `--pre-release`, and the next release once a pre-release has run for a week without a report.
- Number every version in one sequence, with no separate numbering for pre-releases. The Marketplace accepts no suffix such as `-beta`, and each number can be published once, under either channel. Publish a pre-release such as 0.1.1 with `--pre-release`, then release the same code as the next patch, 0.1.2, without it. Pre-release users get whichever version is highest, so they move to the release too.
- When the release needs a fix while a pre-release is out, publish the fix under the next number, then publish the pre-release's code again, with the fix, under the number after that. Otherwise pre-release users would move to the fix and lose the pre-release's changes, since they get the highest version.
- Give every published version its heading in `CHANGELOG.md`, in the format `AGENTS.md` sets. A pre-release's entry starts with a line that says **Pre-release.** The release that promotes it lists no changes, and says it is the same as that version.
- Once the pre-publish plan's step 9 publishes to Open VSX, the same workflow publishes each pre-release's package there too. The package marks it as a pre-release, and `ovsx publish` ignores `--pre-release` for a ready-made package.
- A change to a file's format takes two versions, as step 17 says. The version that teaches the readers reaches the release channel before any pre-release switches a writer.
- Say in the README how to switch to the pre-release, and that switching back puts the release's mod back too, in each VS Code build that switches (steps 18 and 19).
- Add the steps to the pre-publish plan's release step, for releases after 0.1.0.

**Test.** None.

**Changelog.** None. The README says how to switch.

### 21. Run CI where users run Statumo

**Status:** Done. The CI matrix and Dependabot run once this reaches GitHub, and the VM check of the three editors waits for a free VM slot, since their versions were read from their vendors' update servers instead.

**Problem.**

- CI runs on Ubuntu alone ([ci.yml](../../../.github/workflows/ci.yml)). The Keychain read, the launchers and the Codex wrapper are for macOS, and only the VM checks them.
- The smoke test runs on the newest VS Code alone, since `runTests` gets no version ([run.js:72](../../../test-host/run.js#L72)). Statumo supports 1.100 and later.
- VS Code 1.100 runs extensions on Node 20.19.0, and 1.101 on Node 22.15.1, by each release's `cgmanifest.json` in `microsoft/vscode`. `engines.node` says `>=22.15`, and the tests and CI run Node 22, so nothing tests Statumo on the Node that 1.100 gives it. A search of `src` and `claude-mod` found no call that needs Node 22, but nothing keeps one out.
- The workflow's actions are named by tag, which a tag's owner can move. Nothing updates them or the dev dependencies.

**Fix.**

- Before publishing: raise `engines.vscode` to `^1.101.0`, so every supported VS Code runs Statumo on Node 22, as the tests do. Update the README's requirement ([README.md:49](../../../README.md#L49)).
  - First record the VS Code version that Cursor, Windsurf and VSCodium report, since they install from Open VSX. The pre-publish plan's Verification runs this check before publishing. One that reports less than 1.101 couldn't install Statumo.
  - If one that matters does, keep 1.100 instead, set `engines.node` to `>=20.19`, and run the unit tests on Node 20 in CI as well. The tests then need changes too: Node 20's `node --test` takes no glob ([package.json](../../../package.json)), and three test files use `Promise.withResolvers`, which Node 20 lacks. Then put back 1.100 where steps 10, 11 and 21 name 1.101.
- Now: run the smoke test on Ubuntu on VS Code 1.101.0 and on `stable`, with a `STATUMO_VSCODE_VERSION` variable that `run.js` passes to `runTests`.
- Run the unit tests and the smoke test on `macos-latest` as well. The macOS job needs no `xvfb-run`.
- Name each action by its commit SHA, with the tag in a comment, in every workflow, step 11's scheduled check included.
- The pre-publish plan's step 8 makes `ci.yml` callable with `workflow_call` and pins its actions. This step's changes to `ci.yml` keep it callable.
- Add `.github/dependabot.yml` for `github-actions` and `npm`, weekly, with the npm updates in one group.

**Test.** CI passes on both VS Code versions, and on both systems once the macOS jobs run.

**Changelog.** `Changed`: Statumo needs VS Code 1.101 or later.

**Outcome.** On 2026-12-11 every one of the three editors reports a VS Code version well above 1.101, so `engines.vscode` is `^1.101.0`, in `package-lock.json` too, and the README says 1.101. Cursor 3.33.38, the stable build its download API serves, has `vscodeVersion` 1.147.0 in the `product.json` of its remote server package for the same commit. Windsurf 3.17.16, now packaged as Devin, gives `productVersion` 1.141.2 in its stable update feed for macOS arm64. VSCodium's latest release is 1.143.17232, which carries VS Code's version. These came from the vendors' update servers, with nothing installed or run, because the `statumo-test` VM couldn't start: two other projects' VMs were running, the most macOS allows. The VM check that installs them and reads **About** still belongs to the pre-publish plan's Verification. `run.js` passes `STATUMO_VSCODE_VERSION`, or `stable` when it's unset, to `runTests` and prints the version. `ci.yml`'s `check` job is a matrix of Ubuntu on 1.101.0, Ubuntu on `stable`, and `macos-latest` on `stable`, with `fail-fast` off; each runs lint, the unit tests, the smoke test (under `xvfb-run` on Linux only) and the package check. It keeps `workflow_call` and the SHA pins from the pre-publish plan's step 8. No scheduled workflow exists yet, so step 11 pins its own when it adds one. `.github/dependabot.yml` updates `github-actions` and `npm` weekly, with all npm updates in one group. `actionlint` passes. With 1.100 dropped, no supported VS Code runs Node 20, so the unit tests needed no change.

---

## Left out

- **Catching a rejection from `getCodexLive` in the adapter.** `getCodexLive` reads a cached file and an in-memory value ([codex-resets.js:243-259](../../../src/host/codex-resets.js#L243-L259)), so it doesn't reject when the app server fails. Step 1 covers a rejection from any source.
- **Stopping a reset when the Codex home changes after the confirmation.** The reset is used in the home it was read from, and the dialog names that reset. A test covers this, and it stays.
- **Working out from the list of resets whether one was used.** The list can be capped. Step 5 asks the server with the same key.
- **Further checks on the Usage mod installer.** It already checks the Claude Code version, the profile, and the opt-out. Step 18 covers the marketplace and output it can't read.

## Verification

- After each commit: `npm run lint` and `npm test`.
- Each fix first reproduces its failure in a test, through the real wiring: a fake program, the real reader, or the refresh loop. Don't inject a failure the extension can't produce, apart from step 14's loop guard and provider setup, and step 1's stubbed read.
- In the VM, check what users see for steps 1, 3, 4, 5, 6, 9, 10, 14 and 19. For steps 1 and 9, that's a kept limit past its reset showing as not reported, then, after step 9, as unknown, and each state of step 9 with its hover text. Use the fake Codex program for steps 4 and 5. Step 18's check of Claude Code runs there too, with a made-up API key and no account.
- Some checks need an account signed in inside the VM, which the user provides: the second `agy usage` run in step 3, both checks in step 12, and in step 6 a real Codex chat and Antigravity's status line. Step 6's launchers are otherwise checked with the fake Codex extension.
- Steps 1 to 6 can be done in any order. Whichever step that records a reason code is done first, step 17 included, adds the codes and the changed-shapes rule as shared code for the rest, and the first of steps 1 to 4 adds `isKept`, `observedAt` and the expiry rule. Step 3's Gemini test uses its VM check's signed-out run, which needs no account.
- Step 7 comes before steps 9 and 10. Step 8's Gemini part needs step 3. Step 11 can be done at any time.
- Steps 15, 16 and 19 fill fields of step 7's `sources()`. One done before step 7 keeps its data where step 7 can collect it.
- Steps 3, 5 and 13, and the pre-publish plan's step 1, share step 13's program helper. The first one done adds all of it, the group stop and `deactivate`'s registry included. The pre-publish plan's step 1 and steps 3 and 13 share the platform and `security`-path seams of the Keychain read, and the first one done adds them.
- Steps 4, 5 and 8 share the Codex account tracker and its fingerprint. Steps 4 and 5 come before 0.1.0, so the first of them adds it. Step 4 added it.
- Steps 7, 8, 15 and 18 and the pre-publish plan's step 5 share the machine key and its `globalState` wiring. Step 18 or the pre-publish plan's step 5, whichever is done first, adds it. Steps 7, 8 and 15 come after both, and each wires the key into the controllers it uses: step 7 into `createClaudeUsage`, step 15 into `createClaudeUsage`, `createGeminiUsage` and `createCodexResets`, and step 8 into the Claude reader through `createTools`.
- Steps 3, 4 and 5 share the fake Codex's file of answers. Step 18 and the pre-publish plan's step 5 share the stateful fake Claude Code. Steps 6, 10, 13 and 14 share the `activate` test harness. The first one done adds each.
- Step 14 goes with step 1 or after it, since both change the loop. Step 15's handling of `signedOut` and of the kept grants needs step 3. Steps 12 and 17 both bump the mod's version, once if they ship together. Step 20 follows 0.1.0. Step 19 follows step 18, since its way back relies on step 18's rules. Steps 13, 16, 18 and 21 can be done at any time.
