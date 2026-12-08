# Make Statumo resilient to provider changes

## Context

Statumo reads files and runs programs that belong to Claude Code, Codex, and Antigravity. None of them promises a stable format, so any update can change or remove an input. The goal is that when one input fails, Statumo loses only what that input supplied, shows the rest with its true age, and says why something is missing.

**What already holds.** Keep these, and don't rebuild them:

- The Codex and Claude fetches run off the refresh loop, and a failed one keeps the last reading ([live.js:229-232](../../../src/providers/codex/live.js#L229-L232), [usage-fetch.js:83-89](../../../src/providers/claude/usage-fetch.js#L83-L89)).
- Every program and request has a deadline: 30 seconds for `codex app-server`, 60 for `claude -p /usage`, 20 for `agy usage`, and 10 for the Claude reset request.
- A JSON file caught mid-write keeps its last good reading ([cached-json.js](../../../src/files/cached-json.js)).
- Age is worked out when an item is drawn, so a limit past its reset, a working chat gone quiet, a wait gone unconfirmed, and context idle past the cut-off all expire without a new read ([levels.js](../../../src/usage/levels.js), [activity.js](../../../src/usage/activity.js)).
- A fetch that finishes after the profile changed is dropped ([live.js:178-179](../../../src/providers/codex/live.js#L178-L179), [gemini-usage.js:46](../../../src/host/gemini-usage.js#L46)).
- The helpers that run inside a provider's tool don't break it. The Codex wrapper relays every byte unchanged ([codex-waiting.test.js:96](../../../test/providers/codex-waiting.test.js#L96)). The status-line helper and the Usage mod swallow their own errors ([statusline.js:46-48](../../../src/providers/gemini/statusline.js#L46-L48), [register.js](../../../claude-mod/hooks/register.js)).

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
| Claude Code too old for the Usage mod | Cached limits and no context, with a warning only at install | The hover and the report say why | 7 |
| Claude Code newer than the Usage mod was checked with, and the mod reports nothing | Cached limits and no context, with no reason | The report shows the installed version beside the newest one checked | 7, 10 |
| A sign-in change | The previous account's readings, from any source that carries no account | Readings from before the change are ignored where Statumo can see the change | 8 |

**Behavior to keep.** These already work. Where one has no test, add a regression test in the step that touches its code:

- A reading keeps the time it was observed. A failed attempt at noon leaves an 11:45 reading dated 11:45.
- Codex shows the newer of the logs' limits and the live limits, and the logs alone when there's no live reading ([codex-live.test.js:310](../../../test/providers/codex-live.test.js#L310)).
- A Codex reset is used only after a fresh read, in the Codex home that read came from, even when the setting changes meanwhile ([codex-resets.test.js:160](../../../test/host/codex-resets.test.js#L160)).
- Claude takes its 5-hour and weekly limits together from the newer of the mod and the cache, the Fable limit only from the cache, and ignores a cache that belongs to another account ([claude/index.js:31-50](../../../src/providers/claude/index.js#L31-L50), [account.js:137](../../../src/providers/claude/account.js#L137)).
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
- `unexpected`: a read that rejected for a reason no step planned for.

Steps 1 to 5 keep the code where the failure is caught. Step 7 gives the hover and the diagnostics report one place to read them.

**Changed shapes.** The parsers skip what they don't recognize, so a renamed field doesn't throw. The reading goes blank, as it does for an account with nothing to report, and no failure is recorded ([scan.js:52](../../../src/providers/codex/scan.js#L52), [readings.js:44](../../../src/providers/gemini/readings.js#L44)). A provider change is likeliest to arrive this way. Every reader follows one rule:

- When the record a reader looks for is there but holds none of the keys the reader knows, the input counts as failed, with `invalidResponse`, and keeps its last value.
- A record that is absent, null, or empty is still an empty reading. Some accounts report nothing.

Steps 2, 3 and 4 name the cases for their inputs. Three inputs can't be told apart this way, so step 7 reports when each last gave a reading:

- `limits.json`, where a list of kinds Statumo doesn't know is what a gateway account writes ([limits.js:36](../../../src/providers/claude/limits.js#L36));
- Gemini's quota, where missing buckets are what an account without Gemini quota gets ([readings.js:57](../../../src/providers/gemini/readings.js#L57));
- Claude's reset request, where an answer without an eligible reset program is what an account outside the program gets ([resets.js:76](../../../src/providers/claude/resets.js#L76)).

**Before publishing 0.1.0.** Steps 4, 5 and 6 come first. Step 4 is already in the [pre-publish plan](pre-publish-plan.md). A Codex reset can't be undone, and a launcher left pointing at a deleted folder stops Codex from starting. The other steps can follow the release.

---

## Phase 1: Contain failures

### 1. Redraw the last usage when a read fails

**Status:** Not started.

**Problem.** When a tool's read rejects, the refresh loop logs the failure and skips the redraw ([refresh.js:70-75](../../../src/refresh.js#L70-L75)). The item keeps the text and hover built at the last success. A waiting arrow outlives its expiry, and a collapsed item keeps showing **Resets 2:30 PM** after 2:30. After a profile change, the item can keep the previous profile's drawing.

**Fix.**

- Each tool gives a scope key built from what its read depends on: the workspace folders, plus the Claude profile, the Codex home, or Gemini's feed folder and CLI path.
- The loop keeps each tool's last usage with its key. When a read fails and the key still matches, it redraws that usage with the current settings and clock. The view's existing rules then expire Claude's waits, working chats, and idle context.
- Drop a kept limit once its reset time passes. When it has no reset time, drop it one window length after it was observed.
  - Claude Code and Codex show 0% after a reset ([segments.js:66](../../../src/view/segments.js#L66)). That assumes a reader that would have seen new usage, so it applies only to what a successful read returns. During an outage, 0% would read as a fresh window.
  - A dropped limit shows as not reported until step 9 gives it its own wording. Gemini already shows an empty ring there.
  - The window-length rule also applies only to kept usage. Claude's idle 5-hour window reports usage with no reset time ([account.js:152-153](../../../src/providers/claude/account.js#L152-L153)) and must keep showing after a successful read.
- One expiry rule is applied by a reader when it reads, so the view can't apply it to a kept usage. The Codex tool gives an `age` function, which the loop runs on the kept usage before each redraw. It drops a wrapper status that is more than 15 seconds old ([waiting.js:85](../../../src/providers/codex/waiting.js#L85)), along with `isActivityLive`. Without that, a kept session marked live never goes idle ([activity.js:69](../../../src/usage/activity.js#L69)).
- When the key differs, or nothing is kept, the loop hides the item.
- A read that resolves `null` still hides the item at once. `null` says there's nothing to show; a rejection says the read failed.
- Keep a rejected read as `unexpected` for the tool, with the time of the attempt and of the last read that succeeded. Step 7 reports it.

**Test.** In `test/refresh.test.js`, with a controlled clock, a tool whose read succeeds, rejects across a reset time and a wait's expiry, then recovers. Check that:

- each failed pass redraws with the new time;
- a kept limit past its reset shows as not reported, not as 0%;
- a kept Codex session marked live goes idle;
- a scope change hides the item, and a failure on the first pass draws nothing;
- the failure is kept as `unexpected`, and cleared by the next read that succeeds;
- the other tools keep refreshing.

**Changelog.** `Fixed`: an item no longer keeps an expired waiting arrow or reset time while its usage can't be read.

### 2. Keep one bad file from failing a provider's read

**Status:** Not started.

**Problem.** The readers don't isolate their inputs.

- Listing a folder and stat-ing a file rethrow every error except a missing file ([files.js:79-100](../../../src/files/files.js#L79-L100)), and reading a file that a stat just found throws when the file is gone or unreadable ([files.js:24](../../../src/files/files.js#L24)).
- A converter or a fold that throws on a shape it didn't expect isn't caught either ([cached-json.js:65](../../../src/files/cached-json.js#L65), [tail-scan.js:62](../../../src/files/tail-scan.js#L62)).
- A shape the parser doesn't recognize usually doesn't throw at all. The parser skips it, and the reading goes blank with no failure recorded.

So a `session_index.jsonl` or a transcript that goes wrong rejects the whole read, limits included ([codex/index.js:115](../../../src/providers/codex/index.js#L115), [claude/index.js:184](../../../src/providers/claude/index.js#L184)). Each is needed only for a title, and the transcript for limit stops.

**Fix.**

- Give `createCachedJson` and `createTailScanner` the rule the JSON reader already has for a file caught mid-write. On a read error, or when the converter or fold throws, return the file's last good value from this session, or its empty value when there is none. Keep `unreadable` or `invalidResponse` beside it.
- After a fold throws, fold the same lines again one at a time, and skip only the lines that throw. Then record how far the file was read, so those lines aren't read again on every pass.
  - `fold` returns a new state and leaves the one it was given alone ([tail-scan.js:36](../../../src/files/tail-scan.js#L36)), so a line that throws changes nothing.
  - Appended lines already arrive in batches of any size, so folding them one at a time should give the same state. Add a test that says so for each fold.
  - Skipping the whole batch would freeze an active chat's title, context, and activity as soon as one kind of event started to throw.
- A folder that can't be listed gives its last listing. That covers Claude's sessions folder and status folders ([sessions.js:91](../../../src/providers/claude/sessions.js#L91), [sessions.js:154](../../../src/providers/claude/sessions.js#L154)) and Codex's day folders.
- A missing file still clears its value at once, since that says the file was removed.
- In the Codex reader, a session log that can't be read keeps its last reading. Skip a log only when it has no earlier reading. Skipping the log of the workspace's chat would switch the item to an older chat for that pass ([codex/index.js:94-106](../../../src/providers/codex/index.js#L94-L106)).
- Apply the changed-shapes rule to the two files where a changed record can be told from an empty one:
  - **Codex's session logs.** A `token_count` event whose `rate_limits` is an object with neither `primary` nor `secondary`, or with a window that has no `used_percent` ([scan.js:45-57](../../../src/providers/codex/scan.js#L45-L57)). The scan already keeps its earlier limits ([scan.js:184-189](../../../src/providers/codex/scan.js#L184-L189)), so only the code is new.
  - **Claude's usage cache.** A dated cache whose `utilization` is an object with none of `five_hour`, `seven_day`, and `limits` ([account.js:140-149](../../../src/providers/claude/account.js#L140-L149)). Keep the last cache reading for the same account.
- Read only the `codex` bucket from the logs. Each `rate_limits` record names its bucket in `limit_id`, which Statumo never reads, so the scan takes the newest event that has windows, whatever its bucket ([scan.js:182-189](../../../src/providers/codex/scan.js#L182-L189)). Take an event's limits only when `limit_id` is `codex` or missing. An event for another bucket still gives context and activity.

This covers Claude's session files, status files, `limits.json`, `.claude.json`, and transcripts, and Codex's day folders, session logs, `session_index.jsonl`, and `auth.json`. After this step a read rejects only on an error nobody planned for, which step 1 handles.

**Finding.** A survey of the newest 60 local Codex logs and the local usage cache, by key name and type only:

- 2,306 `token_count` events belong to the `codex` bucket. Each has both windows, and every window has `used_percent` and `window_minutes`.
- 4 events belong to a second bucket, `premium`. Each has `primary` and `secondary` present and null.
- The usage cache's `utilization` has all three of `five_hour`, `seven_day`, and `limits`.

So the two changed-shape cases give no false positive on real files, and a second bucket already appears in the logs, so far without windows.

**Test.** Fail one input at a time, once with a permission error and once with a shape that makes its converter or fold throw. Check that:

- the rest of the usage still comes back, and the failed input keeps its last value;
- removing the file clears it;
- the Codex item stays on the same chat;
- one line that throws doesn't cost the readings in the lines around it;
- an event for another bucket leaves the limits as they were;
- each changed shape reports `invalidResponse` and keeps the last value, while a null or absent record still reads as empty.

**Changelog.** `Fixed`: a session title or sign-in file that can't be read, or has an unexpected shape, no longer hides a provider's limits.

### 3. Keep a fetched reading through a failed fetch

**Status:** Not started.

**Problem.** Two fetches store nothing when they fail, which erases a reading that was still good:

- **Gemini's quota.** `fetchGeminiLimits` returns `null` alike for a timeout, a missing program, an error answer, and an account with no Gemini quota ([gemini/cli.js:54-56](../../../src/providers/gemini/cli.js#L54-L56)), and the controller stores that `null` ([gemini-usage.js:59-66](../../../src/host/gemini-usage.js#L59-L66)). One failed `agy usage` run hides the item until the next fetch succeeds. In terminal mode, a folder read that fails clears the snapshots the same way ([snapshots.js:224-226](../../../src/providers/gemini/snapshots.js#L224-L226)).
- **Claude's reset grants.** `fetchClaudeResetGrants` returns `null` alike for a network failure, an error status, and an account with no reset program ([resets.js:139-142](../../../src/providers/claude/resets.js#L139-L142)), and the stored inventory takes that `null` ([claude-usage.js:50-55](../../../src/host/claude-usage.js#L50-L55)). One failed request hides **Usage Resets** until the next fetch.

**Fix.**

- Have both fetches return one of three outcomes, still with no raw output or error text:
  - `answered`, with the reading, or none when the account reports nothing. The environment overrides that skip Claude's request ([resets.js:119-120](../../../src/providers/claude/resets.js#L119-L120)) stay `answered` with none.
  - `signedOut`, when the answer says this account can't be read: a 401 or 403 from Claude's request, no stored credentials to send, or an `agy` answer that says the account is signed out. A Keychain read that times out or is denied also yields no token today ([resets.js:37-41](../../../src/providers/claude/resets.js#L37-L41)). That is `failed` with `unreadable`, not `signedOut`.
  - `failed`, for everything else, with its reason code:
    - `timeout`;
    - `notFound` for a program that didn't start, which includes a Claude Code version that couldn't be read ([resets.js:131](../../../src/providers/claude/resets.js#L131));
    - `unreachable` for a request that couldn't connect, or that came back with a 429 or a 5xx;
    - `refused` for any other error answer;
    - `invalidResponse` for output that isn't JSON, or for a success answer whose shape can't be read, such as an `agy` answer with status `SUCCESS` and no list of groups ([readings.js:68](../../../src/providers/gemini/readings.js#L68)).
- `answered` and `signedOut` replace what's stored, as today. `failed` keeps it, with its original read time:
  - Gemini's quota, for the same CLI path;
  - Claude's grants, for the same account and config file.
- Kept readings still expire by themselves. Gemini's expired windows clear when drawn ([gemini/index.js:42](../../../src/providers/gemini/index.js#L42)), and a kept window with no reset time clears one window length after it was read. Claude's grants expire when they're summarized ([resets.js:97-110](../../../src/providers/claude/resets.js#L97-L110)).
- In Gemini's terminal mode, tell a missing or non-private folder, which has no snapshots, from a read that failed, which keeps the last snapshots.
- When a manual Gemini fetch gets no answer while a kept quota is showing, say the refresh failed and the quota shown is older. Today's message says the quota is unavailable ([extension.js:183](../../../src/extension.js#L183)).

**Check, in the VM.** Run `agy usage --output-format json` twice, and record here what each run prints:

- signed out, which should land in `signedOut` and clear the quota;
- signed in with the network off, which should land in `failed` and keep it. This run needs an account signed in inside the VM, which the user provides.

If the two can't be told apart, treat both as `failed`. A signed-out account's quota then stays until its windows reset, and the README's Gemini section should say so.

**Test.**

- Add a fake `agy` to `test/support/fake-programs.js` that answers, hangs past the deadline, answers with an error, answers as the check found a signed-out account does, then recovers. Pass the deadline in so the test doesn't wait 20 seconds. Check that the quota is kept with its original time after `failed`, is cleared after `signedOut`, and shows empty rings for windows that expire during the outage.
- In `test/host/claude-usage.test.js`, a reset request that fails, or comes back with a 429 or a 500, keeps the grants. One that comes back with a 401 clears them, and a Keychain read that fails keeps them.

**Changelog.** `Fixed`: Gemini's quota stays visible when one `agy usage` run fails. `Fixed`: Claude's **Usage Resets** stays visible when one reset request fails.

### 4. Check and bound the Codex app server fallback

**Status:** Not started. This is also step 4 of the [pre-publish plan](pre-publish-plan.md). Do it once, here, and mark that step done with it.

**Problem.** The app server's account methods aren't a public API, so a Codex update can change or remove them. A failure is already contained. The poller reads off the refresh loop, a failed read is logged once and keeps the last status ([live.js:199-204](../../../src/providers/codex/live.js#L199-L204)), each request stops its process at the deadline ([app-server.js:155](../../../src/providers/codex/app-server.js#L155)), and the logs' limits show whenever they're newer or alone ([codex/index.js:135-140](../../../src/providers/codex/index.js#L135-L140)). Two things are missing:

- No test runs the real client against a server that answers wrongly.
- The kept status has no age limit, in memory or in the shared file. **Usage Resets** can show a count, a next expiry, and **Use reset** from a reading of any age, with no date ([codex/index.js:144](../../../src/providers/codex/index.js#L144)).

**Check.** With the fake Codex program, answer `account/rateLimits/read` four ways: with an unknown-method error, with `usedPercent` renamed inside a window, with `rateLimits` left out, and with nothing until the deadline. Each time, check that:

- the Codex item still shows the logs' limits;
- there are no error pop-ups, and at most one line in the output channel for each distinct failure;
- the hover hides **Usage Resets** when no read has succeeded for this Codex home.

Record what the renamed field and the missing `rateLimits` did to a good kept status. Today an answer that can't be read replaces it with nothing ([live.js:178-192](../../../src/providers/codex/live.js#L178-L192)).

**Fix.**

- Count a read as failed, with `invalidResponse`, when the answer lacks a field the protocol schema requires: an answer without `rateLimits`, a window without `usedPercent`, or a resets summary without `availableCount`.
- The schema lets a window come without `windowDurationMins`. Keep skipping such a window, as today. It isn't a failed read.
- The schema lets `rateLimitResetCredits` be null, and lets `rateLimits` come with no windows. Each is an empty reading, and still replaces the kept status.
- Take `rateLimits` only when its `limitId` is `codex` or missing. The app server fills it from the bucket named `codex`, or from the first bucket when there is none, so another bucket's windows can arrive under it. Any other `limitId` is an empty reading.
- Ignore a kept status older than 7 days, the cut-off the logs' limits already use, including one read from the shared file.
- Leave out a reset whose expiry has passed, and lower the count to match.
- Show when the resets were read once that reading is more than 10 minutes old, which is two polls.
- Whatever else the check turns up.

**Watch.**

- The protocol schema describes `rateLimits` as a backward-compatible view beside `rateLimitsByLimitId`. Statumo reads only `rateLimits`, so its removal is the change to expect. Step 11's scheduled check reports it, and the rule above turns it into a failed read.
- The answer also carries `ordinaryUsageAllowed`. Its description warns clients not to infer recovery from percentages or reset times, which Statumo's 0% after a reset does. Leave that rule as it is, and revisit it if a 0% turns out to be wrong.

**Test.** Keep the check's four server cases as tests, and add one for each rule above. The fake Codex always answers ([fake-programs.js:36-52](../../../test/support/fake-programs.js#L36-L52)), so give it a way to log a request and leave it unanswered. Pass the deadline in so the test doesn't wait 30 seconds.

**Changelog.** `Fixed`: Codex's **Usage Resets** no longer shows expired resets, and says when an older reading was taken.

### 5. Make a Codex reset with an unknown outcome safe to retry

**Status:** Not started.

**Problem.** The app server is a local program that forwards a reset to OpenAI. It gives up after 10 seconds and answers with an error, and by then OpenAI may have applied the reset. Statumo shows **Couldn't reset Codex usage**, followed by the server's raw message, and reads the resets again ([codex-resets.js:223-227](../../../src/host/codex-resets.js#L223-L227)). Running the command again offers the reset that now expires soonest, often under the same title, and sends it with a new idempotency key ([live.js:124](../../../src/providers/codex/live.js#L124)). That can spend a second reset by mistake, and a used reset can't be given back.

The same follows when the app server stops, or hangs past Statumo's own 30-second deadline, which is rarer. The client can't tell either case from a refusal that reached nobody, because it keeps only the error's message ([app-server.js:150](../../../src/providers/codex/app-server.js#L150)).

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
  - not sent, when the program didn't start or the handshake failed. The request goes out only after the handshake is answered ([app-server.js:136-143](../../../src/providers/codex/app-server.js#L136-L143)).
  - unanswered, when the request went out and no answer came back;
  - refused, when the server answered with an error.
- Two failures are conclusive, because nothing reached OpenAI: a request that was not sent, and a refusal with code `-32600`. They say the reset wasn't used, and nothing is sent again or remembered.
- Every other failure leaves the outcome unknown: a refusal with any other code, or an unanswered request. Send the request again once, with the same reset ID and the same key. `reset` means it went through now. `alreadyRedeemed` means the first attempt had gone through. Report both as a reset that worked.
- Reword the `alreadyRedeemed` message ([live.js:48](../../../src/providers/codex/live.js#L48)), which says the reset was already used.
- Word every failure message by its reason code, and keep the server's raw text for the debug log. Today the pop-up shows that text in full ([codex-resets.js:224](../../../src/host/codex-resets.js#L224)).
- If the second request also leaves the outcome unknown, say so. Remember the reset's ID and key for this Codex home, in the profile storage the shared status uses, so other windows and a restart see it too.
- The next time the command runs, do the usual fresh read, then offer the remembered reset with its key, not the reset that expires soonest. When the fresh read no longer lists that reset, the dialog says an earlier attempt got no answer and asks whether to check it.
- Any outcome the server gives settles a remembered reset. Forget it then, or once its expiry passes.
- A new attempt still gets a new key.

**Test.** In `test/host/codex-resets.test.js`, with the fake Codex:

- after a refusal with a code other than `-32600`, or an unanswered request, the second request carries the same ID and key, and `alreadyRedeemed` shows the message for a reset that worked;
- a request that is never sent, or is refused with code `-32600`, says the reset wasn't used, and nothing is sent again or remembered;
- no message holds the server's raw text;
- two requests with no clear outcome show the unknown message, and the next run offers the same reset with the same key;
- no other reset is submitted while one is remembered.

Use only the fake program. Never test this step with a real reset, in the VM or anywhere else.

**Changelog.** `Fixed`: a Codex reset that gets no answer, or an unclear error, is sent again safely, and can no longer lead to a second reset being used by mistake. Say in the README's Privacy section that profile storage can hold a reset's ID and key until its outcome is known.

### 6. Keep the opt-in launchers working after an update

**Status:** Not started.

**Problem.** Two opt-in setups run Statumo's code inside a provider's own tool, from a path the user typed in once:

- **The Codex waiting wrapper.** `chatgpt.cliExecutable` points at a launcher that names the versioned folders of both the Statumo and the Codex extension ([README.md:88-89](../../../README.md#L88-L89)).
- **The Gemini status-line helper.** Antigravity's `statusLine` command names a file in Statumo's versioned folder ([README.md:115](../../../README.md#L115)).

VS Code installs each version of an extension in its own folder and deletes the old one ([mod/plan.js:81-83](../../../src/mod/plan.js#L81-L83)). After Statumo or the Codex extension updates, the launcher names a folder that's gone, and the README leaves fixing it to the user ([README.md:94](../../../README.md#L94), [README.md:125](../../../README.md#L125)).

- With a Codex path that's gone, the wrapper prints an error and exits with code 0, so the Codex extension gets no CLI and no sign of failure.
- With a wrapper path that's gone, Node fails before the wrapper runs.

Either way Codex stops working in VS Code until the user edits the launcher. This is the one case where an update breaks the provider's own tool, not just Statumo's display. Statumo already solves the same problem for the Claude marketplace, which it points at the new folder after an update ([prompt.js:128-137](../../../src/mod/prompt.js#L128-L137)).

**Fix.**

- Statumo writes both launchers itself, in a folder whose path doesn't change between versions. A command creates them and shows their paths, and asks once for the Node path, as the README does today.
  - Use the extension's global storage folder, unless the check below finds that VS Code deletes it when Statumo is uninstalled. Then use a folder that outlives the extension, since nothing would be left to repair the launcher.
  - Global storage is separate for each VS Code build and profile, and on macOS its path has a space. The README's commands quote the path, and say that Antigravity's `statusLine` names one build's launcher.
- The README's setup steps point `chatgpt.cliExecutable` and Antigravity's `statusLine` command at those files, so the user never types a versioned path.
- On activation, Statumo rewrites a launcher when either extension's folder has changed.
  - It rewrites only a launcher the command created.
  - It writes the new file under a temporary name and renames it, so a launcher is never run half-written.
  - It leaves the launchers alone when it runs from a development folder.
- Each launcher names real paths: the extensions folder Statumo is installed in, not `~/.vscode/extensions`, and the Codex CLI that `findCodexProgram` picks ([app-server.js:46-69](../../../src/providers/codex/app-server.js#L46-L69)).
- The Codex extension can start before Statumo activates, so a launcher can't count on having been rewritten. Each one falls back by itself:
  - The Codex launcher runs the Codex CLI directly, with the same arguments, when the wrapper or Node is missing. When the Codex CLI it names is missing, it runs the newest one under the extensions folder.
  - The Gemini launcher does what the helper would have printed when the helper or Node is missing. With `--passthrough` it copies its input to its output ([statusline.js:35](../../../src/providers/gemini/statusline.js#L35)). Without it, it prints nothing, since the helper prints nothing then. Either way it exits quietly.
- When the wrapper can't start Codex, it exits with a failure code, not 0.
- The launchers are POSIX shell scripts. Both setups are documented for macOS only.

**Check, in the VM.** Set up both launchers, then:

- update Statumo to a newer build;
- replace the Codex extension's folder with one under a newer version name;
- uninstall Statumo and restart VS Code.

After each, check that a Codex chat still starts and that Antigravity's status line still shows. After the first two, check that the waiting arrow and Gemini context return once Statumo has activated. After the uninstall, record here whether the global storage folder is still there.

**Test.** Run each generated launcher against a fake Codex or a fake helper, with the wrapper missing, with Node missing, and with the named Codex CLI missing. Check that:

- the fake Codex gets the original arguments each time;
- the wrapper exits with a failure code when Codex can't start;
- the Gemini launcher, with the helper missing, copies its input with `--passthrough` and prints nothing without it;
- activation rewrites a launcher the command created, and leaves any other file alone.

These tests skip Windows.

**Changelog.** `Added`: a command that sets up the opt-in Codex wrapper and Gemini status-line helper. `Fixed`: both keep working after Statumo or the Codex extension updates. Update the README's two setup sections, add the command to its Commands section, and add the launcher files to its Privacy section.

---

## Phase 2: Explain what's shown

### 7. Record where each reading came from

**Status:** Not started.

**Problem.** `ToolUsage` dates its readings with two fields beside the limits, `limitsUpdatedAt` and `fableUpdatedAt` ([model.js:56-57](../../../src/usage/model.js#L56-L57)). It has no place to say which source a reading came from, or that a reading was inferred. Claude's limit stop and Codex's usage-limit error each write an inferred 100% over a reported reading ([claude/index.js:107-108](../../../src/providers/claude/index.js#L107-L108), [scan.js:192-195](../../../src/providers/codex/scan.js#L192-L195)). Each fetcher keeps its last failure and attempt time to itself, so the view can't tell a current reading from one a failing source would have replaced.

**Fix.**

- Put three fields on each `LimitReading`:
  - `source`: `mod`, `cache`, or `transcript` for Claude; `log` or `appServer` for Codex; `cli` or `terminal` for Gemini;
  - `observedAt`: when that source observed it;
  - `isInferred`: true for Claude's limit stop and Codex's usage-limit error.
- Put `source` and `observedAt` on each `ContextReading`, with `isTokenCountEstimated` for Gemini. Its percentage is reported, and only its token count is worked out ([readings.js:99](../../../src/providers/gemini/readings.js#L99)).
- Work out the hover's **Limits Read** and **Fable Read** rows from the readings, and remove the two `ToolUsage` fields. **Limits Read** shows the newer of the 5-hour and weekly readings' times, as today ([claude/index.js:108](../../../src/providers/claude/index.js#L108)).
- Give each tool a `sources()` function beside `read`. For each input it returns four things: the last attempt's time, the last success's time, the time it last gave a reading, and the reason code of the last failure. The fetchers, and the readers from steps 1 to 5, fill it in.
  - A read can succeed and give nothing. When the last success is recent and the last reading is old, a provider may have renamed something the changed-shapes rule can't catch.
  - The list includes the tool's read as a whole, which carries `unexpected` after a rejection in step 1.
- Report the Usage mod's inputs as `unsupportedVersion` while Claude Code is older than the mod's minimum ([mod/plan.js:97-107](../../../src/mod/plan.js#L97-L107)). Such a version loads the mod, but the mod reports nothing. Statumo already reads the version on each usage fetch and when it checks the mod ([resets.js:129](../../../src/providers/claude/resets.js#L129), [prompt.js:81](../../../src/mod/prompt.js#L81)), and keeps neither result.
  - That version belongs to the command line Statumo uses, which isn't always the one running the chat ([README.md:60](../../../README.md#L60)). Word the reason as the version Statumo found.
  - Don't report it when the mod has written a file since the version was read. The mod is working then, whatever the version says.
- Keep, beside each provider's minimum version, the newest version Statumo was checked with: Claude Code for the Usage mod, the Codex CLI, and `agy`. Update it in the commit that checks a newer version.
  - The mod swallows every error. A newer Claude Code that changes what it hands the mod leaves cached limits and no context, and nothing fails.
  - Statumo has no sure sign of that. Its own usage fetch rewrites `.claude.json`, and it finds transcripts only through the mod's files ([claude/index.js:181](../../../src/providers/claude/index.js#L181)). The checked version gives the report in step 10 something to show.
- Keep attempts out of `ToolUsage`. The usage says what was observed, and `sources()` says what was tried.

**Test.** For each provider, tests say which source won for older, newer, tied, and out-of-order readings, mark each inferred reading, and show that a failed attempt never changes `observedAt`. Also check that:

- a Claude Code version below the minimum reports `unsupportedVersion`, unless the mod has written a file since;
- an input that is read and gives nothing keeps its earlier last-reading time;
- a rejected read is listed as `unexpected`.

**Changelog.** None. Users see nothing new until step 9.

### 8. Keep one account's readings from showing under another

**Status:** Not started.

**Problem.** After a sign-in change, a source that carries no account keeps showing the previous account's readings until something newer arrives:

| Source | Identity it carries |
| --- | --- |
| Claude's usage cache | The account ID. A cache for another account is already ignored. |
| The Usage mod's `limits.json` and session files | None. The limits are dated by the file's modified time ([limits.js:60](../../../src/providers/claude/limits.js#L60)). |
| Codex's sign-in file | The account ID, in `tokens.account_id`. Statumo opens the file on every pass and keeps only `auth_mode` ([codex/account.js:41](../../../src/providers/codex/account.js#L41)). |
| Codex's live status | An `accountId`, when the backend supplies one, which Codex compares with the sign-in file's. Statumo doesn't read it ([live.js:105-114](../../../src/providers/codex/live.js#L105-L114)), and the shared file is named for the Codex home alone. |
| Codex's logs | None. |
| Gemini's terminal feed | A fingerprint of the account's email. |
| `agy usage` | None. |

**Finding.** Codex's sign-in file gives the account without a request. A local `auth.json` holds `tokens.account_id`, checked by key name only. The app server's public source compares the backend's account ID with that value before it trusts account-bound content. An API-key sign-in has no tokens, so it has no account to compare.

**Decision (the user's).** Ask before implementing:

- **Codex.** Keeping a fingerprint of the sign-in file's account ID adds to what Statumo keeps from that file and to what the shared file stores, so the README's Privacy section changes. The alternative is to leave Codex as it is and document the limit.
- **Claude.** Act on a change Statumo sees while it runs, which is recommended, or have the mod write the account ID into its files, which needs a new mod version.

**Fix, as recommended.**

- **Claude.** When the reader sees the account ID change between reads, including to signed out, ignore `limits.json` until the mod rewrites it.
- **Codex.**
  - Keep a fingerprint of the sign-in file's `tokens.account_id`, never the ID itself, with the kept status and in the shared file.
  - When the fingerprint changes, including to none, record the time. Ignore live readings and log limits from before it.
  - Keep that time in the shared file, so other windows and a restart apply it too. Don't delete the shared file, which another window may have just written.
  - Drop a live answer whose `accountId` is present and has a different fingerprint. The sign-in changed while the read was in flight.
  - With no account ID in the sign-in file, behave as today.
- **Gemini.** The CLI's quota relies on `signedOut` from step 3.
- Say in the README that a Claude sign-in change made while VS Code is closed can show the previous account's limits until the next reading.

**Test.** For Claude and Codex, a sign-in change clears what was kept for the previous account. A second window that starts after a Codex change ignores the older log limits. A sign-in file with no account ID changes nothing, and a live answer for another account is dropped.

**Changelog.** `Fixed`: after a sign-in change, Statumo no longer shows the previous account's limits where it can tell the accounts apart.

### 9. Explain a degraded reading in the hover and the screen reader label

**Status:** Not started.

**Problem.** When a source fails, the item looks as it does when the source is healthy. The only trace is one line in the output channel. The hover and the label also give two different states the same words: a window that was never reported and a window whose kept reading ran out both read as not reported yet ([sections.js:52](../../../src/view/tooltip/sections.js#L52), [item-view.js:148](../../../src/view/item-view.js#L148)).

**Fix.**

- Show a note only when it changes what the user can trust: the last attempt at a source failed, and the reading on display was observed before that attempt. For example, when the live read times out and the logs' limits are older, the hover's footer says “Using session-log limits from 11:45. Live refresh timed out.” When the logs' reading is newer than the failed attempt, there's no note.
- Give the reading's own time in the note, never the attempt's.
- Say the same in the screen reader label.
- Give each of a window's five states its own wording in the hover and the label:
  - reported, including a reported 0%;
  - inferred, such as 100% taken from a stopped turn;
  - not reported yet;
  - unknown, because a kept reading ran out in step 1 or 3, with when it was last read;
  - not part of the plan, as with `noFiveHour`, which already leaves the window out.
- Mark Gemini's token count as an estimate.

**Test.** In `test/view/tooltip.test.js` and `test/view/item-view.test.js`, each state has distinct text and a distinct label, and the note appears only under the rule above, with the reading's original time.

**Changelog.** `Added`: the hover and the screen reader label say when a reading is older because its source failed.

### 10. Add an integration diagnostics report

**Status:** Not started.

**Problem.** Someone whose item is missing or out of date has only the output channel to go on. That channel holds what shouldn't be pasted into an issue: file paths in read errors ([refresh.js:73](../../../src/refresh.js#L73)), the last line Claude Code printed as an error ([claude/cli.js:66-67](../../../src/providers/claude/cli.js#L66-L67)), and the reset's ID ([codex-resets.js:219](../../../src/host/codex-resets.js#L219)).

**Fix.**

- Add **Statumo: Show Integration Diagnostics**. It opens a read-only virtual document, so there's nothing to save, and it works when an item has nothing to show.
- For each enabled provider, list from `sources()`:
  - each input and whether it's available;
  - the source chosen for each reading;
  - the last attempt, the last success, the last time the input gave a reading, and the reason code;
  - a recovery step where there is one, such as updating Claude Code or setting the CLI path.
- Add Statumo's version, the VS Code version, the platform, and each program's version beside the newest version Statumo was checked with. Say so when the installed one is newer. The command runs each program's `--version` in the temp folder with a 5-second deadline. The user starts it, so list it under what waits for the user in the README's Privacy section.
- Build the report from an allowlist of fields. It never includes raw responses, transcripts, chat titles, paths, account or reset IDs, email addresses, or credentials.
- Hold the log to the same rule at its default level. Log a reason code and the input's name there, and stop logging the reset's ID. Log raw file errors and program messages only at the debug level, which the user turns on.

**Test.** Put a recognizable string in every input: a path, an email address, an ID, a token, and a chat title. Check that neither the report nor the log at its default level contains any of them, and that the report lists a provider that has no usage.

**Changelog.** `Added`: the command. Add it to the README's Commands and Privacy sections.

---

## Phase 3: Notice upstream changes

### 11. Catch upstream changes with compatibility tests

**Status:** Not started.

**Problem.** The tests build each provider's input inline, from shapes written when the code was. Nothing notices when a provider changes one, and no check runs against a current provider build.

**Fix.**

- **Fixtures.** When an upstream change breaks a reading, save the smallest input that shows it under `test/providers/fixtures/<provider>/`, named for the provider's version and the case, with the expected reading beside it. Replay it through the reader the extension uses, and check what the item shows. Cover added fields, missing fields, and a truncated write where each behaves differently, and check that the next valid input restores the reading.
- **Guard.** Fixtures need working folders and IDs, so they use named placeholders: working folders under `/workspace/`, a home folder of `/home/user`, email addresses at `example.com`, and IDs from a short list kept beside the guard. Add a test that fails when a file under `test/providers/fixtures/` holds any other absolute path, email address, or ID.
- **Scheduled check.** Add a workflow that runs weekly, and can be started by hand after a Codex release. It reads the app server's schema files from the public `openai/codex` repository, under `codex-rs/app-server-protocol/schema/json/`, at the latest release tag and at `main`. That needs no install and no sign-in, and `main` warns before a release ships.
  - Check that every property and enum value in the sample answers the tests use is defined in the schema: `rateLimitsAnswer` in [fake-programs.js](../../../test/support/fake-programs.js), and the thread messages in [codex-waiting.test.js](../../../test/providers/codex-waiting.test.js). Extend the samples to carry every field the readers use.
  - Check what Statumo sends too: the two account methods and their parameter names, the thread methods, and the four reset outcomes. Keep those names in one list that the client and the check both read.
  - Don't validate the samples against the schema. It requires few fields and allows extra ones, so a renamed field would still validate.
  - The readers' tests use the same samples, so the check can't drift from the code without a test failing.
  - Write both refs and any missing names to the job summary, and fail the run. Fail with a different message when the files couldn't be fetched, since that isn't an upstream change.
  - Before relying on it, confirm that the repository's files match what `codex app-server generate-json-schema` writes on the extension's build. Record the result under the finding below.
  - GitHub turns off a scheduled workflow in a public repository after 60 days without activity. Say so in the workflow's header comment, and check that it's still on before each release.
  - A scheduled workflow runs only from the default branch, so the check starts once this reaches `main`.
- **What the check doesn't cover.** It reads Codex's app server protocol only. Claude Code and Antigravity publish nothing comparable that needs no sign-in. Their changes are caught by the changed-shapes rule, by the last-reading times from step 7, and by fixtures.
- **Wider checks.** Add them only when a failure calls for one. The wrapper on macOS arm64, and anything that opens a VS Code window, runs in the `statumo-test` VM. When changing extension-host behavior, check VS Code 1.100, the minimum, and a current version.

**Finding.** On codex-cli 0.174.0-alpha.17, the build that ships with the Codex extension, the generated schema names every account method, thread method, field, status flag, and outcome that [live.js](../../../src/providers/codex/live.js) and [waiting-protocol.js](../../../src/providers/codex/waiting-protocol.js) read. It generates the same schema with an empty Codex home, so it needs no sign-in. The extension's build can differ from the repository's, so a failure in the scheduled check is a warning to test with the extension's build, not proof that it broke.

The public repository carries the same kind of schema files, such as `codex-rs/app-server-protocol/schema/json/v2/GetAccountRateLimitsResponse.json`. They haven't been compared with the generated ones. Installing the CLI from npm (`@openai/codex`) is the fallback. Its macOS arm64 binary of 0.174.0 holds the name `generate-json-schema`, but the command hasn't been run from that build.

**Test.** The guard test, and unit tests for the schema check against a small sample schema with a name present and a name missing.

**Changelog.** None.

---

## Left out

- **Catching a rejection from `getCodexLive` in the adapter.** `getCodexLive` reads a cached file and an in-memory value ([codex-resets.js:112-122](../../../src/host/codex-resets.js#L112-L122)), so it doesn't reject when the app server fails. Step 1 covers a rejection from any source.
- **Stopping a reset when the Codex home changes after the confirmation.** The reset is used in the home it was read from, and the dialog names that reset. A test covers this, and it stays.
- **Working out from the list of resets whether one was used.** The list can be capped. Step 5 asks the server with the same key.
- **Further checks on the Usage mod installer.** It already checks the Claude Code version, the profile, and the opt-out.

## Verification

- After each commit: `npm run lint` and `npm test`.
- Each fix first reproduces its failure in a test, through the real wiring: a fake program, the real reader, or the refresh loop. Don't inject a failure the extension can't produce.
- In the VM, check what users see for steps 1, 3, 4, 5, 6, 9 and 10. Use the fake Codex program for steps 4 and 5.
- One check needs an account signed in inside the VM, which the user provides: the second `agy usage` run in step 3.
- Steps 1 to 6 can be done in any order. The first one done adds the reason codes and the changed-shapes rule as shared code for the rest. Step 3's Gemini test waits for its VM check.
- Step 7 comes before steps 9 and 10. Step 8's Gemini part needs step 3. Step 11 can be done at any time.
