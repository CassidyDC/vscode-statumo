# Plan to journal every agent prompt automatically

## Outcome

Every prompt an agent handles in this repository leaves a journal entry that names the provider and model that handled it. This covers items taken from **Next** in [TODO.md](../../tasks/TODO.md) and prompts typed directly. Agent hooks and git hooks do all of it with scripts, so the agent spends no tokens on bookkeeping and has no workflow rules to remember.

Completed work moves to one journal file per day. TODO.md keeps only open work, so it stays small.

This plan replaces the earlier TODO script plan and the Completed rules in [AGENTS.md](../../../AGENTS.md).

## Confirmed on Dec 6, 2026

- **Claude Code**
  - Shell commands get `CLAUDECODE` and `CLAUDE_CODE_SESSION_ID`.
  - The transcript is `~/.claude/projects/<slug>/<session>.jsonl`, and each assistant line has `message.model`.
  - The model can change during a session, so it is read when the entry is written.
  - Hooks are loaded when a session starts. Hooks added during a session don't run in it.
- **Codex 0.174**
  - Shell commands get `CODEX_SESSION_ID` and `CODEX_THREAD_ID`.
  - This project is trusted, and Codex's documentation says trusted projects load `.codex/hooks.json`. Its hooks use the same `UserPromptSubmit` and `Stop` shape as Claude's.
  - The session log has the model in `thread_settings_applied` and the final reply in `task_complete.last_agent_message`.
- **Antigravity (`agy` 1.5.25)**
  - Its built-in documentation describes workspace hooks in `.agents/hooks.json`. `PreInvocation` runs before each model call and can inject a message. `Stop` reports a `terminationReason`, which includes `USER_CANCELED`.
  - Every hook call is handed `conversationId`, `modelName`, `lastUserInput`, `transcriptPath` and `cwd`.
  - The binary contains `ANTIGRAVITY_CONVERSATION_ID`. It doesn't contain `ANTIGRAVITY_AGENT`.
- **Gemini CLI** isn't installed, so it isn't supported.
- **Packaging**: the `.vsix` only includes the paths listed under `files` in `package.json`, so the new folders stay out of it.
- **Not yet confirmed**: which fields the Claude and Codex hook calls carry beyond the prompt, such as the model and the final reply. Step 1 below settles it.

## Formats

- **TODO.md**: `## Next`, `## Waiting` and `## In Progress` only. In-progress entries are `- [ ] Task (<Provider> session: <id>)`. The user manages **Waiting**, and the scripts never change it.
- **Journal**: `docs/journal/YYYY-MM-DD.md`, with a `# Sunday, Dec 6, 2026` heading and entries newest first:
  - `- [**06:46:31**] Task or prompt text (Claude Opus 5.5)`
  - A prompt with no commit also gets a short answer: `- [**06:46:31**] Question — Short answer (Codex GPT-6.2 Sol)`
  - The time is on a 24-hour clock with seconds and a leading zero.
- **Entry text**:
  - For a Next item, the item's own text.
  - Otherwise, the prompt's first line, with whitespace collapsed, pasted blocks removed, and shortened to about 160 characters with `…`.
  - Markup is stripped or escaped (backticks, `<`, `*`, a leading `#` or `-`, bare URLs), so an entry can't break the list or the Markdown linter.
- **Short answer**: the first sentence of the final reply, cleaned the same way and shortened to about 100 characters.
- **Model names**: a tested function turns the model ID into a display name. `claude-opus-5-5` becomes "Opus 5.5", `gpt-6.2-sol` becomes "GPT-6.2 Sol", and an unknown ID is shown as it is. If no model can be found, the entry shows the provider alone.

## How it works

Everything is in `scripts/journal.js`. The agent hooks and git hooks call its subcommands; the agent doesn't.

1. **Capture real hook calls first.**
   - Add a temporary hook to each tool's project hook file that saves what it is handed. Send one prompt in each tool, then remove the temporary hooks.
   - The saved calls become test fixtures and decide which fields the script reads.
   - The script takes the prompt, model and final reply from the hook call wherever they're present. It reads a session log only for what's missing. So far that is Claude's model, read from the last few kilobytes of its transcript.
2. **Prompt hook** (`UserPromptSubmit` for Claude and Codex, `PreInvocation` for Antigravity): `journal.js prompt --provider <name>`.
   - It saves a pending record (session, prompt, time, model if given, transcript path) under the worktree's git folder, found with `git rev-parse --git-path`. The record is never committed.
   - A record still pending from an earlier prompt means that prompt was interrupted. It is dropped.
   - Antigravity calls the hook before every model call, so a new record starts only at the first call after a Stop.
   - It turns the git hooks on (`core.hooksPath`) if they're off, and removes records older than a week.
   - It prints nothing, with one exception: the TODO triggers in step 3.
3. **TODO triggers** (inside the prompt hook). They fire only when the whole prompt is one of a few tested phrases, such as "next todo", "all next todos" or "resume todo".
   - "Next todo": hand back this session's In Progress item if it has one. Otherwise move the first Next item to In Progress and hand back its text.
   - "All next todos": do the same for the first item, and add one instruction: after committing it, run `node scripts/todo.js start` for the next item, and repeat until it returns `empty`. Each item gets its own commit and its own journal entry.
   - "Resume todo": transfer the oldest In Progress item left by another session to this one.
   - Empty list: hand back "Next is empty".
   - The text is returned in each tool's own format for adding context, so the agent never reads TODO.md.
4. **Git `pre-commit`** (`.githooks/pre-commit` running `journal.js commit`):
   - It lets the commit through on any error, including a missing `node`. The only block is the deliberate one at the end of this step.
   - Unstaged journal changes are always staged, so entries from prompts without commits go out with the next commit, including the user's own.
   - An agent commit is recognized by its session variable: `CLAUDE_CODE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID`, or `ANTIGRAVITY_CONVERSATION_ID`. Setting `TODO_JOURNAL_HUMAN=1` turns this off.
   - It finds the pending record for that session. If none matches, as with a subagent, it uses the newest unlogged record for that provider in this worktree.
   - It writes the entry, closes the session's In Progress item unless it's a question, and stages `docs/journal/` and TODO.md so they land in the same commit.
   - Each record is logged once. A direct prompt that makes several commits gets one entry, in its first commit. A commit that closes a Next item always writes that item's entry, so an "all next todos" run gets one entry per item.
   - If an agent commit has no record at all, it is rejected with one line to run: `node scripts/journal.js log --task "<text>" --model "<model>"`.
5. **Git `post-commit`**: after `git commit <path>`, it adds the journal and TODO.md again so git's staging area matches the commit.
6. **Stop hook** (all three tools): `journal.js stop`.
   - It logs the prompt if it is still unlogged for any reason: no commit, `--no-verify`, or a skipped git hook.
   - It adds the short answer when the prompt made no commit.
   - It closes a question item.
   - It skips turns the user canceled.
   - It leaves the entry uncommitted, and the next commit picks it up.
7. **By hand**, for any agent whose prompt hook didn't run:
   - `node scripts/todo.js start` returns this session's In Progress item, or claims the first Next item.
   - `node scripts/todo.js resume --from-session <id>` transfers another session's item to this one.
   - Each prints one JSON line, such as `{"status":"claimed","task":"Update the documentation"}`, `{"status":"resumed","task":"…"}` or `{"status":"empty"}`.

### When a Next item is finished

- An item ending in `?` is a question. It closes when the prompt ends, with the short answer.
- Any other item closes at its session's first commit. Until then it stays In Progress across prompts, so an agent that pauses to ask something doesn't close it.
- In an "all next todos" run, a question item has no commit and the prompt hasn't ended. The agent closes it with `node scripts/todo.js answer "<short answer>"`, which writes its entry and returns the next item. This is the one step an agent does by hand.

### Shared behavior

- **Reused code**: file writes use `writeJsonAtomically` and the read helpers in [files.js](../../../src/files/files.js) and [tail-scan.js](../../../src/files/tail-scan.js). If a Codex session log is needed, `createLogIndex` in [logs.js](../../../src/providers/codex/logs.js) finds it.
- **Safe writes**: each write takes a lock, checks that the file hasn't changed since it was read, and replaces it from a temporary file in the same folder. On a conflict the file is left alone and a short retry message is returned. Temporary files are removed on success and on errors.
- **TODO.md edits**: task text is treated as data, including punctuation, inline code and continuation lines. Every unrelated line, blank line and line ending is preserved.
- **Errors**: on a malformed file, an invalid session ID or an ambiguous session match, `todo.js` exits nonzero with a short message on stderr and leaves the file as it was. Hook failures go to stderr and never block a prompt.
- **Constant output**: what the hooks and `todo.js` return is the same size however many journal entries exist.
- **Ordering**: a day's entries are sorted by time again on each write.
- **Time zone**: times and day headings use the local time zone. Tests set `TZ`.

## Setup files

- `.githooks/pre-commit` and `.githooks/post-commit`.
- A `prepare` npm script that sets `core.hooksPath` to `.githooks` and does nothing outside a git repository. It sorts among the single-word scripts in `package.json`.
- `.claude/settings.json`: `UserPromptSubmit` and `Stop` hooks.
- `.codex/hooks.json`: the same two hooks. Hooks in `~/.codex/hooks.json` are left untouched.
- `.agents/hooks.json`: `PreInvocation` and `Stop` hooks for Antigravity.
- `.gitattributes`: `docs/journal/*.md merge=union`, so two branches adding entries to the same day merge without conflicts.

## Migration

- Move the 8 Completed entries into `docs/journal/2026-12-06.md` with their times, and remove `## Completed` from TODO.md.
- Add the provider and model to each entry where it can be confirmed:
  - The newest entry, "Update the timestamp format…", was Claude Opus 5.5.
  - The seven earlier entries were Codex. Confirm the model from that day's Codex session logs.
- Add an entry for each commit after `527d193` that predates the hooks, using its subject and time:
  - `1974528` through `ecb508f` were Claude Opus 5.5.
  - The commit that added this plan was Claude Fable 5.2.
  - Attribute later ones only where a session log confirms the model.
- Remove "Implement the journal automation plan" from Next and add it to the journal as this work's entry.

## Docs

Replace the TODO workflow section in AGENTS.md with three lines:

- Hooks keep `docs/journal/` and `docs/tasks/TODO.md` up to date. Don't read, edit or investigate them unless asked.
- To take the next TODO when no task was handed over, run `node scripts/todo.js start`.
- If a commit is rejected for a missing journal entry, run the printed command.

## Files

- New:
  - `scripts/journal.js`
  - `scripts/todo.js`, sharing the TODO parser with `journal.js` through a small module under `scripts/`
  - `test/scripts/journal.test.js` and `test/scripts/todo.test.js`
  - `test/files/journal/`: the captured hook calls and shortened session logs
  - `.githooks/pre-commit` and `.githooks/post-commit`
  - `.claude/settings.json`, `.codex/hooks.json` and `.agents/hooks.json`
  - `.gitattributes`
  - `docs/journal/2026-12-06.md`
- Changed: `docs/tasks/TODO.md`, `AGENTS.md` and `package.json`
- All `.js` files follow the repository's JSDoc and spacing rules.

## Verification

Everything runs from the command line, with no windows opened.

- **Unit tests**:
  - times, headings and entries, newest-first insertion and sorting
  - the first entry of a new day creating the file and heading
  - prompt shortening, pasted-block removal and markup cleaning
  - model-name mapping
  - the TODO trigger phrases, including near-misses that must not fire
  - reading the captured hook calls for all three tools
  - TODO parsing with an empty list, several Next items and continuation lines
  - claiming, resuming in the same session, transferring from another session, and the question rule
  - an "all next todos" run across several items, including a question item closed with `answer`
  - two sessions claiming at once getting different items
  - a malformed file, an invalid session ID and a concurrent edit each leaving the file intact
  - identical output from `start` and the prompt hook with zero and with thousands of journal entries
- **Integration tests** in a temporary git repository using the real hooks. Each test sets its environment explicitly, because `npm test` itself runs inside an agent.
  - An agent commit after a prompt record puts the entry and the TODO change in that commit, for Claude, Codex and Antigravity.
  - `git commit`, `git commit -a`, `git commit <path>` and `--amend` all leave a clean staging area.
  - A second commit in the same prompt adds no second entry.
  - A prompt with no commit leaves an entry that the next commit picks up.
  - A commit made with `--no-verify` is caught by the Stop hook.
  - A human commit is never blocked, including when the script fails or `node` is missing.
  - An agent commit with no record is rejected with the fallback command, and `TODO_JOURNAL_HUMAN=1` bypasses that.
  - Two branches adding entries to the same day merge without conflicts.
- `npm run lint` and `npm test`.
- **Live checks**:
  - A session that started before the hooks existed has no prompt record, so its commit goes through the fallback command. That checks the fallback.
  - One throwaway one-line prompt per tool from the command line (`claude -p`, `codex exec`, `agy -p`) checks the automatic path and each tool's hook loading. These use a small amount of each account's quota. Remove the test entries afterward.
  - If a tool can't be driven from the command line, ask the user to send one prompt in it.

## Known trade-offs

- A prompt with no commit leaves its entry uncommitted until the next commit picks it up, so the journal file shows as modified in between. The alternative, a journal-only commit for each such prompt, would add many commits to the history.
- The first line of every prompt is committed. If the repository is public, those lines are public too.
