# Make Statumo resilient to provider changes

Start with a Codex app-server failure. Today the Codex adapter awaits `getCodexLive` before it calls the log reader. If that dependency rejects, Statumo skips usable logs for the pass. The refresh loop catches the error and leaves the previous drawing on screen. Repeated failures can therefore leave a waiting arrow or reset time on screen after it expires. This path gives us a small change we can verify from the provider input through the status bar.

## 1. Keep Codex usable during a live-read failure

- In `test/providers/codex.test.js` and `test/refresh.test.js`, exercise the registered tool with a workspace rollout and an injected live reader. Have the reader succeed, reject across a reset boundary, and recover with a newer reading. Advance a controlled clock between passes.
- Handle an expected live-read failure at the adapter boundary in `src/providers/index.js`. Continue reading the rollout. Keep the existing timestamp comparison when both sources succeed. Give a stalled external read a deadline at the I/O boundary and release any child process and pending request on expiry. Reuse the existing timeout wherever the transport already enforces one.
- Verify that the rollout's context and eligible limits still render, the expired warning clears, the other providers continue refreshing, and live limits return on the next successful read. Exercise first startup with only logs as well as recovery after an earlier success.

## 2. Record what each source actually observed

Extend the existing `ToolUsage` model in `src/usage/model.js`. Start with the Codex limits selected in step 1. Carry the selected source, its original observation time, and whether the value was reported or inferred. Track the most recent fetch attempt and its outcome separately. A failed poll at noon must leave an 11:45 reading dated 11:45. Derive age at render time.

Use the smallest unit for which the evidence differs. Claude's shared limits come from one observation, its Fable limit has a separate timestamp, and a transcript stop can establish that one window filled. Gemini's context token count can be estimated even when its account quota is directly reported. Keep account/profile scope on account data and workspace/thread scope on session data. Record unavailable capabilities independently, including a reason such as unsupported version, timeout, or invalid response.

Accept this step when tests can explain which source won for older, newer, tied, and out-of-order readings. Include a profile switch during a pending read. Discard results for the previous scope, including previously drawn values. Use the identity evidence each source actually supplies and invalidate retained account data on an observed sign-in change.

## 3. Apply explicit fallback and expiry rules

| Input that fails | What the user should still see | When to discard the fallback |
| --- | --- | --- |
| Codex app server or waiting wrapper | Workspace context and eligible log limits. Rollout working/idle status resumes when a confirmed wait expires. | Expire limits at reset and waits at their existing heartbeat deadline. Require a fresh server response to use a reset. |
| Claude Usage mod, account cache, or transcript | The newer eligible cache or mod reading for shared windows. Context, Fable, and limit-stop evidence each depend on their own source. | Reject mismatched accounts. Apply the session idle rule and the existing stop/reset rules independently. |
| Gemini CLI or optional terminal feed | In CLI mode, retain valid quota through a transient failure. In terminal mode, retain workspace context even if account quota is ambiguous. | Clear each expired quota window until Antigravity reports it again. Respect the selected feed and its account boundary. |

Retain the last usable observation in memory only when its scope still matches. On a failed pass, render it against the current clock so alerts, collapse, and session activity age normally. For a limit without a reset time, bound retention by its window length from the original observation. Show an unknown reading once that bound passes. Preserve the documented post-reset display for each provider. Distinguish a failed read from affirmative removal, such as an archived chat, and clear removed data immediately.

Apply these rules one provider at a time. For each one, test missing input, mixed success, repeated failure past expiry, identity change, and recovery through the same reader used by the extension.

## 4. Explain degraded readings and protect actions

Use the existing hover and screen-reader label to explain uncertainty where it affects a decision. For example, after a live fetch fails, show “Using session-log limits from 11:45. Live refresh timed out.” Keep the original timestamp visible. Verify that estimated usage, an unknown window, and a reported zero are distinguishable.

Add a local **Show Integration Diagnostics** command that also works when an item has no data to display. For each enabled provider, list its available capabilities, selected sources, last success, last attempt, and a short reason for failure. Suggest a specific recovery step where one exists. Use an allowlist of report fields that excludes raw responses, transcripts, paths, identifiers, and credentials. Test the generated report with recognizable private strings in the input.

Preserve the fresh inventory read and confirmation in `src/host/codex-resets.js`. Recheck the active target after confirmation and abort if it changed. If a reset request times out after submission, refresh inventory before offering another attempt. Test with a fake command that counts submissions. Apply the same capability checks to the Claude mod installer and background fetches, including their version, profile, and opt-out rules.

## 5. Turn each upstream regression into a compatibility test

1. Add a small fixture alongside the affected provider tests. Capture the failing message shape, provider version when known, relevant event order, and expected normalized result. Replace identifiers, directory names, and user content before committing. Use the existing fake programs for command failures and timeouts.
2. Replay the fixture through the reader and assert the visible outcome. Include additive fields, missing fields, and truncated writes where they exercise distinct behavior. Verify that a subsequent valid input restores the capability automatically.
3. Keep deterministic fixture replay in the existing pull-request suite. Add a scheduled compatibility check for one version-sensitive interface first, such as the Codex app-server handshake against a known-good CLI and the newest available CLI. Record the versions and failing capability. Treat an unavailable download as an infrastructure failure. Exercise account-only responses through fixtures in CI.
4. Expand coverage when a specific failure warrants it. Run macOS arm64 wrapper and VS Code window checks in a dedicated Statumo Tart VM. Check the minimum supported VS Code version and a current version when changing extension-host behavior.

## First delivery and verification

Ship step 1 with the Codex source and timestamp needed to explain its fallback. Then extend that tested path to Claude and Gemini, add the diagnostics command, and schedule the compatibility check. Each provider change should reproduce a concrete failure before the fix and recover through a normal refresh afterward. For each implementation commit, run `npm run lint` and `npm test`. Verify user-visible states in the Statumo VM and document changed behavior in the README and changelog.
