# Plan to reduce TODO lookup tokens

## Outcome

When the user says “do the next task,” Codex runs a local script and receives at most one task. The script reads and updates [TODO.md](../../tasks/TODO.md) on disk, so the amount of text returned to Codex stays the same as **Completed** grows. The current full-file read is roughly 3,300 characters, most of it completed work.

## Commands

Add `scripts/todo.js` using Node’s built-in modules. Call it directly with `node` to keep the output free of npm banners. Use `CODEX_SESSION_ID` for ownership and accept `--session <id>` when the session ID is provided explicitly.

| Command | Behavior | Output |
| --- | --- | --- |
| `node scripts/todo.js start` | Return the current session’s existing **In Progress** task, or move the first **Next** item there with the session ID. | `resumed` or `claimed` and the task text, or `empty` by itself. |
| `node scripts/todo.js resume --from-session <id>` | When the user explicitly asks to resume work in a different session, transfer the specified active task to the current session. | `resumed` and the task text. |
| `node scripts/todo.js finish` | After the work is verified and before it is committed, move the current session’s task to **Completed** without the session ID. Codex then includes `TODO.md` in the task commit. | `completed`. |
| `node scripts/todo.js finish --answer <text>` | After answering a question in chat, move the task to **Completed** with the session ID and a short answer. | `completed`. |

Use one JSON line on stdout, such as `{"status":"claimed","task":"Update the documentation"}` or `{"status":"empty"}`. Send progress to stderr if a command needs it. For validation and file errors, including ambiguous session matches, exit nonzero with a brief actionable message on stderr. The script returns the task text once and uses the session ID to identify the entry on completion.

## File updates

1. Locate the repository’s tracked `docs/tasks/TODO.md` relative to the script. Find the four section headings and inspect only the active entries needed for each operation. Treat task text as data, including punctuation, inline code, and continuation lines. Preserve unrelated lines, blank space, and line endings when moving an item.
2. Preserve the Markdown workflow in [AGENTS.md](../../../AGENTS.md). **Next** uses `-`, **In Progress** uses `- [ ]` with the session ID, and **Completed** uses `- [x]`. The user manages **Waiting**. Keep prior completed entries intact. Group **Completed** under a `### Sunday, Dec 6, 2026` heading for each day, using the full weekday name, newest day first, and place each new entry at the top of its day's heading, creating the heading at the top of **Completed** when it is the first entry that day.
3. For committed work, store only the task text and completion time, with no commit ID or link, because the entry is committed with the work it records. For answers, store the session ID and the supplied brief answer, such as `Yes`.
4. Add the completion time in square brackets immediately after the checkbox, followed by a single space and the task text with no dash, as in `- [x] [<timestamp>] Task`. For answers, use `- [x] [<timestamp>] Question (Codex session: <session ID>) — <short answer>`. Use the user's time zone when supplied through `--timezone <IANA zone>`, with the local time zone as the default, for both the time and the day heading. Format the time in bold inside the brackets on a 24-hour clock with seconds, a leading zero on single-digit hours and no date, as `[**06:15:42**]` or `[**18:15:42**]`.
5. Guard the read and write with a lock scoped to this file so two Codex sessions cannot claim the same task. Check the file for edits since the read before replacing it atomically from a temporary file in the same directory. On a conflict, preserve the file and return a short retry message. Keep temporary files local and clean them up on normal exit and errors.

## Integration and verification

- Update `AGENTS.md` to call the script for selection and state changes, and to reserve full-file reads for requests that need the history. The version-controlled change consists of the script, its tests, and the workflow instructions. `TODO.md` stays tracked: include its update in each task commit, and commit it by itself after answering a question.
- Test empty queues, multiple next items, resuming the same session, explicit session transfers, simultaneous claims, the first completion of a new day, and both completion formats. Use temporary copies of the TODO file. Check that a malformed file, invalid session ID, or a concurrent edit leaves the original intact.
- Compare stdout for fixtures with identical active entries and with zero versus thousands of completed entries. Require byte-for-byte identical results for `start` and `finish`, and check that previous completed entries and **Waiting** retain their content. This verifies the token savings without relying on model-specific token estimates.
- Run `npm run lint` and `npm test`, then commit the implementation according to the repository workflow.
