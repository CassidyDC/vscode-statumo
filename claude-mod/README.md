# Usage mod for Claude Code

**Usage** is the Claude Code mod that passes the readings only Claude Code has, each session's context use, whether it's working, and whether it waits for you, and the account's rate limits, to Statumo in small JSON files. See the [Statumo README](../README.md#claude-code) to install it.

The mod writes to `~/.claude/statumo/`, or to `statumo/` in your `CLAUDE_CONFIG_DIR` when you set one. It finds that folder from the session's transcript path, so it never reads the environment.

## `sessions/<session-id>.json`

One file per session, named by the session's id:

```json
{
  "cwd": "/path/to/project",
  "transcriptPath": "/Users/you/.claude/projects/-path-to-project/8f0c….jsonl",
  "context": { "tokens": 48300, "window": 1000000, "percent": 5 },
  "activity": "working",
  "chatAt": 1796338910665
}
```

The mod rewrites it after each turn, when a rate-limit window moves a whole point, and when a session starts, clears, resumes, or compacts, so a new session shows up before its first turn. `activity` is `working` from the start of a main-conversation turn until it ends, however it ends, and `idle` otherwise; subagents' turns don't change it. While a turn runs, the mod also rewrites the file every minute, so Statumo counts a `working` file that hasn't changed in 3 minutes as idle, which covers a session killed mid-turn. `chatAt` is when the chat last changed, in milliseconds since the epoch, from Claude Code's clock: each write above moves it, and a wait never does, so a chat that sits on a prompt doesn't look newly used. A context value Claude hasn't reported yet is `null`, and a write whose live context read fails keeps the last reading. Statumo follows the session with the newest `chatAt` whose `cwd` is in the open workspace, falling back to when the file changed for a file without one, and reads the chat title from the end of its `transcriptPath`. The mod never deletes session files, so Statumo deletes those that haven't changed in 30 days.

## `sessions/<session-id>.status/<process>.json`

One file per Claude Code process that runs the session, named by a random id the process picks when the mod loads:

```json
{ "waiting": "approval", "statusAt": 1796338886893 }
```

`waiting` is `approval` while the session shows a permission prompt or sandbox request, `input` while it asks a question, `other` while it waits on the person for another reason, and `null` otherwise. It comes from Claude Code's `session.state` event, as soon as the state changes, and a dialog the person opened, such as `/model`, isn't a wait. The mod rewrites the file when the wait changes, and every minute in any state, which moves `statusAt`. When the session ends, the mod removes the file, or marks it `"isEnded": true` where Claude Code can't remove files. Statumo shows a wait only while exactly one process has a file confirmed in the last 3 minutes: with two, such as the VS Code panel and a terminal on the same chat, it can't tell whose the wait is. Statumo deletes status files that haven't changed in a day.

The mod hooks the whole `session.*` namespace instead of naming `session.state`, which Claude Code added in 2.1.333: earlier versions refuse a module that names an event they don't know, so naming it would stop the mod reporting anything there. Those versions never raise the state, so they write no waits.

## `limits.json`

The account's latest rate limits, as Claude reported them:

```json
{
  "rateLimits": [
    { "kind": "five_hour", "percentUsed": 16, "resetsAt": "2026-11-22T14:30:00.000Z" },
    { "kind": "seven_day", "percentUsed": 39, "resetsAt": "2026-11-27T09:00:00.000Z" }
  ]
}
```

The mod writes it only after a turn that reported limits, so a session that has no reading yet, such as one just restarted, never replaces a newer reading from another session. Statumo reads the `five_hour` and `seven_day` windows and ignores any other kind, such as a gateway's `spend_limit`.

The limits file holds no timestamp, so Statumo dates it by when it was last modified, as it does a session file from a mod older than 0.5.0. The formats are shared with Statumo's readers in [`src/providers/claude/sessions.js`](../src/providers/claude/sessions.js) and [`src/providers/claude/limits.js`](../src/providers/claude/limits.js). When you change a field, change both.

## Validation

From the repository root, run `claude plugin validate ./claude-mod/.claude-plugin/plugin.json --strict` and `claude plugin validate ./claude-mod/.claude-plugin/marketplace.json --strict`. This folder is both the mod and its `statumo` marketplace, whose one plugin's source is the folder itself.
