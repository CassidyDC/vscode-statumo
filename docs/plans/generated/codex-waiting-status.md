# Show when Codex needs a response

Claude Code's item already crosses its logo with a still, left-pointing arrow while the chat it follows waits for an approval or an answer ([the waiting plan](../archive/2026-12-04-waiting-chat-status.md)). Codex should do the same. Its waiting glyph, `statumo-codex-waiting`, is already in the icon font, and the view already draws whatever wait a session reading carries. What's missing is a reliable source for an open Codex prompt.

This plan waits on that source. Step 0 checks for one each time the Codex extension changes, and the rest runs only once a check passes.

## Why it's blocked

**Step 0 recheck (2026-12-05, macOS arm64).** The latest builds were stable 26.1123.101703 and pre-release 26.51123.101703. Both bundle `codex-cli` 0.173.0-alpha.4.1 and ship the same `out/extension.js`. The extension still launches `app-server --analytics-default-enabled` over its own pipes, and the bundled CLI's `app-server --help` still defaults to `stdio://`. The extension's activation function returns no API for other extensions to query thread status. [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=OpenAI.chatgpt)

The current rollout policy still excludes the prompt request events, and the hooks still lack a matching event for resolving a prompt. The transport check stopped at static inspection, so the runtime evidence below is from the original VM check. Section 1 remains blocked on a source that can attribute and clear a wait for the followed thread. [Rollout policy](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/policy.rs), [Codex hooks](https://learn.chatgpt.com/docs/hooks#permissionrequest)

The waiting plan's step 0 (2026-12-03, project Tart VM) found no source Statumo can read:

- **The extension's app server is private.** The Codex extension 26.1123.101703 (bundled `codex-cli` 0.173.0-alpha.4.1, macOS arm64) starts `codex app-server --analytics-default-enabled`. Its default transport is `stdio://`, so the server answers only the extension over its own pipes. It opens no listening socket, and `codex app-server proxy` finds no control socket at `~/.codex/app-server-control/app-server-control.sock`.
- **A separate server sees nothing.** A standalone `codex app-server`, like the one Statumo starts for limits and resets ([app-server.js](../../../src/providers/codex/app-server.js)), keeps its own threads in memory. Its `thread/loaded/list` came back empty while the extension's server was running.
- **The logs leave prompts out.** Upstream's [rollout persistence policy](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/policy.rs) doesn't persist `ExecApprovalRequest`, `ApplyPatchApprovalRequest`, `RequestPermissions`, or `RequestUserInput`, so the rollout log can't show that a prompt is still open. A tool call in the log isn't evidence of one.
- **Hooks can't clear a wait.** The [`PermissionRequest` hook](https://learn.chatgpt.com/docs/hooks#permissionrequest) fires before a prompt shows and has no matching event when the prompt is answered or dismissed.

## 0. Check for a source

Repeat this check when a new Codex extension ships, or when Codex's app server, logs, or hooks change in a way that might help. Run every step that starts Codex or VS Code in the project Tart VM; reading the extension's files and the CLI's `--help` output can run on the host.

1. **Static check.** In the new extension's `out/extension.js`, look for how it starts `app-server`: a `--listen` argument, `unix://`, `daemon`, or `proxy`. Run the bundled `codex app-server --help` and note the default for `--listen`. Record the extension version, its bundled Codex version, and the platform.
2. **Reachable server.** If the extension listens on a socket or uses the shared daemon, confirm in the VM, with a test profile, that:
   - `codex app-server proxy` (or a direct socket connection) reaches the extension's own server, and its reported `codexHome` matches the selected profile;
   - the followed rollout's exact thread shows and clears `waitingOnApproval` and `waitingOnUserInput` through `thread/loaded/list` and `thread/read`, after approving, denying, canceling, and closing ([thread status](https://learn.chatgpt.com/docs/app-server#track-thread-status-changes), [status flags](https://github.com/openai/codex/blob/1f54496c48ffb9678095cc91d40556faa57c99fb/codex-rs/app-server-protocol/schema/typescript/v2/ThreadActiveFlag.ts));
   - a server running elsewhere, such as a daemon the extension doesn't use, doesn't count.
3. **Other sources.** Note any of these, each of which would need its own design:
   - the rollout log starts persisting prompt requests and their resolutions;
   - a hook gains an event for a prompt being answered or dismissed, to pair with `PermissionRequest`;
   - the extension exports an API, through `vscode.extensions.getExtension('openai.chatgpt').exports`, that reports thread status.
4. **Decide.** Go on to section 1 only if step 2 passes. If only a source from step 3 turns up, rewrite section 1 around it first. Otherwise, update **Why it's blocked** with the new versions and stop.

## 1. Read Codex waiting status from the extension's app server

This is the waiting plan's section 3, carried over unchanged in intent.

1. **Client.** Add a small read-only client under [`src/providers/codex/`](../../../src/providers/codex/). Connect to the extension's server through its control socket or `codex app-server proxy`, scoped to the selected Codex home. Leave [account-limit and reset requests](../../../src/host/codex-resets.js) on their existing path.
2. **Polling.** Keep status reads off the shared [refresh loop](../../../src/refresh.js), which awaits every tool in one pass, so a slow socket can't hold up Claude Code or Codex usage updates.
   - Poll the followed thread with `thread/read` in the background, one request at a time, at about the refresh loop's three-second cadence. Read it at once on connection, after a reconnect, and when the followed thread changes. Render from the latest valid result.
   - Reuse the connection, and bound each request and the reconnect attempts. Discard replies from superseded connections or targets.
   - Discard the live reading on a timeout or disconnect. An unchanged prompt stays visible for as long as reads keep succeeding, even for hours.
   - Stop the observer when Codex is turned off in Statumo's settings, and when Statumo is disposed.
   - If `thread/status/changed` notifications are used, keep periodic reads to reconcile them.
3. **Combining flags.** Show approval when approval is pending, input when only input is pending, and keep waiting until both flags clear. A confirmed active thread with neither flag is working, and a confirmed idle thread is idle. On archive, unload, disconnect, timeout, profile change, or an unsupported status, discard the live reading and fall back to the [rollout activity scanner](../../../src/providers/codex/scan.js). Store only the status and identity needed to match the reading. Keep the reader to metadata and status: it never starts or resumes turns or answers prompts.

## 2. Fit the reading into the existing model

The Claude Code work left most of the view ready ([activity.js](../../../src/usage/activity.js), [item-view.js](../../../src/view/item-view.js)).

- **Session reading.** Match the live reading to the followed session by its thread ID and profile in [the Codex reader](../../../src/providers/codex/index.js), keeping its workspace and newest-session selection. Pass a wait as one entry in the session reading's `statuses`, dated by when the observer last read it, so the existing rules apply: a wait from exactly one live source shows, and `waitingLabel` names it.
- **Freshness.** A wait from the app server stays as long as reads keep succeeding, so date its status at each successful read rather than letting the Claude Code mod's three-minute heartbeat limit decide. Codex's ten-minute working limit measures log writes, so it applies only to activity read from the rollout log. A fresh `active` reading from the app server shows the spinner even when the rollout hasn't changed in ten minutes. Add a way for a reading to mark its working state as confirmed live, and check `resolveActivity` and `isContextStale` against it.
- **View.** Nothing else should change: the Codex item already has its waiting icon id, the hover's **Chat Status** row, the screen reader label, the accent setting, and the compact view's arrow.

## 3. Verify and document

- **Tests**, against a fake server: flag combinations, initial reads, a fresh `active` reading showing the spinner over a rollout older than ten minutes, a long wait clearing when the turn resumes before the log changes, reconnects, timeouts and disconnects discarding the reading, superseded replies, thread and profile isolation, a slow server not delaying the refresh loop, the observer stopping when Codex is turned off or Statumo is disposed, and fallback to the scanner.
- Run `npm run lint` and `npm test` locally, and `npm run test:extension` and the manual checks in the project Tart VM: the arrow at 16 px on the Codex logo, and answering, denying, canceling, or closing a prompt clearing it.
- Replace the README's note that Codex doesn't show waits with the shipped behavior and its verified extension version, and add an entry to **Unreleased** in the changelog.
