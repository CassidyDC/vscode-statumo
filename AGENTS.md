# Repository instructions

## Changelog Rules

- Format `CHANGELOG.md` according to [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). Keep an `Unreleased` section at the top, followed by releases in newest-first order with `## [version] - YYYY-MM-DD` headings. Group notable changes under the applicable `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, and `Security` headings, omit empty groups, and link version headings when release URLs are available.

## Repository guidance

- Finish each task or feature by committing its completed changes.
- Run `npm run lint` and `npm test` before committing; `npx eslint --fix .` fixes most spacing problems.
- Match the existing commit message style and formatting; use a plain, sentence-case imperative subject without adding prefixes or changing the format.
- When relevant, document completed tasks or features in `CHANGELOG.md` and/or `README.md`.
- When a verified change needs to be available in the user's local VS Code installation, run `npm run install:local` to package and install the extension from the command line.
- Do not add attribution to anything written to Git or GitHub: commit messages, tags, pull request titles and descriptions, issues, comments or release notes. That includes `Co-Authored-By` lines and any "Generated with Claude", "Generated with Claude Code" or similar text, links or emoji.
- Order `package.json` scripts in two groups: single-word commands first, then all other commands (such as colon-separated names). Sort each group alphabetically by script name.
- Keep the current task visible in interactive terminal output whenever a project script can run for more than one second without producing output. Use `createTerminalProgress` for JavaScript commands, update its message as the work changes, and stop it before final output and on every error or cancellation path. For redirected output, print plain stage messages without animation or terminal control sequences. Apply equivalent visible progress to shell commands and child processes during quiet work.
- Never use computer use on the user's own machine. That includes taking screenshots, clicking or typing in apps, and opening app windows such as VS Code for manual checks or experiments, including `npm run test:extension`, which opens a VS Code window. Do it in a [Tart](https://tart.run) VM instead, such as one cloned with `tart clone ghcr.io/cirruslabs/macos-tahoe-base:latest statumo-test`, started with `tart run statumo-test`, and reached with `ssh admin@$(tart ip statumo-test)`. Don't use VMs that belong to other projects. Plans and builds that include such a step say it runs in the VM. Command-line work that opens no windows, such as `npm run lint` and `npm test`, still runs locally.

## TODO workflow

- When the user asks to do the next TODO, open [docs/tasks/TODO.md](docs/tasks/TODO.md). Resume the current Codex session's item in `In Progress` if it has one. Otherwise, take the first item under `Next`, where entries use `- Task`.
- Before starting, move the item to `In Progress` as `- [ ] Task (Codex session: <session ID>)`. Record the active, resumable Codex session ID, available as `CODEX_SESSION_ID` when set. If work is interrupted, keep the item and session ID in `In Progress` so the session can be resumed. If the user asks to resume it in a different Codex session, update the entry with that session's ID before continuing.
- For a TODO that only asks a question, answer it in chat and move the item to `Completed` as `- [x] [<timestamp>] Question (Codex session: <session ID>) — <short answer>`. Keep the answer as brief as possible. Use `Yes` or `No` when it fully answers the question. Commit the `TODO.md` update by itself.
- For a TODO that requires a commit, verify the work, move the item to `Completed` as `- [x] [<timestamp>] Task` without the session ID, and include that `TODO.md` change in the task's commit. Don't add commit IDs or links; find a task's commit with Git blame on its line or `git log -G '\[x\] \[.*\] <task text>' -- docs/tasks/TODO.md`.
- Group `Completed` entries under a `### Sunday, Dec 6, 2026` heading for each day with completed items, using the full weekday name, a three-letter month name and the full year. Keep days and the entries within each day newest first: add a new entry at the top of today's heading, creating that heading at the top of `Completed` if it doesn't exist yet.
- Add the completion time in the user's time zone to each `Completed` entry, and use the same time zone to pick its day heading. Put it in square brackets immediately after the checkbox, followed by a single space and the task or question text, with no dash. Make the time bold inside the brackets and give only the time on a 24-hour clock with seconds and a leading zero on single-digit hours, as in `- [x] [**06:15:42**] Task` or `[**18:15:42**]`.
- The user manages `Waiting` and moves those entries to `Next` when ready. `TODO.md` is tracked; commit its changes along with the work they record.

## JavaScript documentation

- Apply these requirements to every authored `.js` file, including scripts, configuration, tests, and grammar samples.
- Begin each file with a JSDoc header containing a descriptive title and an `@file` description on the immediately following line. Preserve a required shebang before the header.

  ```js
  /**
   * Theme build pipeline.
   * @file Assemble theme inputs, resolve colors, and generate theme artifacts.
   */
  ```

- Add JSDoc immediately before named declarations: functions, classes, constructors, methods, getters/setters, class fields, named function expressions and arrow-function bindings, and callable object properties. Include nested helpers and assigned callable members.
- Document every callable parameter with `@param`, including optional/defaulted parameters, rest parameters, and the properties used by destructured options. Describe return values and thrown errors when they clarify the contract; use accurate types where useful without guessing complex shapes.
- Give standalone `const`, `let`, and `var` declarations brief JSDoc descriptions, including local and destructured bindings. A short purpose statement is sufficient for variables; one block may cover a grouped declaration. Do not insert JSDoc inside loop headers or parameter lists, or duplicate declaration docs on import/export forwarding statements or anonymous inline callbacks.
- Preserve useful existing JSDoc, type annotations, and syntax-probe examples. Keep formatter/linter directives adjacent to the code they govern, placing declaration JSDoc before those directives when necessary.

## Code Spacing Rules

- Put a blank line before each JSDoc block, except at the start of a file.
- Separate a control-flow statement from the preceding statement at the same level with a blank line. This includes `if`, loops, `switch`, `try`, `return`, `throw`, `break`, and `continue`. Do not pad the start of a block or detach `else`, `catch`, `finally`, or `do...while` continuations.
- Put a blank line after a completed block, control-flow statement, or multiline expression statement when another statement follows at the same level. Keep function-call arguments and chained expressions together.
- Put a blank line after a standalone `let`, `const`, or `var` when the next statement is not another variable declaration. Keep consecutive variable declarations together; do not pad before closing syntax or inside loop headers.
- Put a blank line after every export declaration, including `export const`, before any following code or comment.
- Separate a `const` declaration spanning more than three source lines from neighboring statements with blank lines, including adjacent variable declarations.

Exceptions to these spacing rules:

- Keep a `const` and the single-line statement that immediately precedes its block’s closing syntax together, even when the `const` spans multiple lines. Retain any required blank line before the `const`.
- If every statement directly inside a code block fits on one source line, omit blank lines between them. Apply this separately to nested blocks. Keep comments attached to their code and preserve spacing before JSDoc blocks.

