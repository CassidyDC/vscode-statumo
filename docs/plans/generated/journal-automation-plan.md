# Plan to journal every agent prompt automatically

## Outcome

Every prompt an agent handles in a repository that uses this tool leaves a journal entry that names the provider and model that handled it. This covers items taken from **Next** in the repository's TODO.md and prompts typed directly. Agent hooks and git hooks do all of it with scripts, so the agent spends no tokens on bookkeeping and has no workflow rules to remember.

Completed work moves to one journal file per day. TODO.md keeps only open work, so it stays small.

**Status**: built on Dec 6, 2026 inside the repository of Statumo, a VS Code extension, where it runs today. It is not yet a package of its own, and [Moving it into its own package](#moving-it-into-its-own-package) lists that work. Claude Code and Antigravity were checked with a live prompt each. Codex is still to be checked, once its project hooks are approved. On Dec 8, 2026, its hooks had still not run in Statumo.

## Moving it into its own package

The tool has nothing to do with Statumo's extension, so it moves to its own workspace, and Statumo becomes the first repository to use it. The sections after this one describe the tool as it is built in Statumo. The paths in them, such as `scripts/journal.js`, are Statumo's.

### Decided on Dec 8, 2026

- **Install**: the tool becomes an npm package with a command.
  - A repository adds it to `devDependencies`, so each repository pins its own version. A repository needs a `package.json` to use it.
  - The repository's `prepare` script runs the package's setup step, as Statumo's runs `node scripts/journal.js setup` today.
  - The agent hooks, the git hooks and the AGENTS.md line about taking the next TODO call the installed command. So do the two messages that name a command to run: the rejected commit's `log` line, and the health check's "Run `npm run prepare`".
- **Existing git hooks**: setup adds its steps to hooks that are already there.
  - Today the setup step points `core.hooksPath` at `.githooks`, and so does the prompt hook when it finds the git hooks off. In a repository that uses Husky or has hooks of its own, that turns them off.
  - If the repository already has git hooks, setup adds the journal's steps to the `pre-commit` and `post-commit` there, creates whichever of the two is missing, and leaves everything else alone. Hooks count as already there when `core.hooksPath` names another folder, or when the git folder's `hooks` holds anything but `.sample` files.
  - If the repository has none, setup uses `.githooks` as it does now.
  - Running setup again adds nothing twice.
  - The health check passes when the `pre-commit` and `post-commit` that git runs call the journal's steps, wherever those files are.
  - Husky is the case to test first. In Husky 9, `core.hooksPath` names `.husky/_`, a folder of generated files, and the hooks people edit are one folder up in `.husky/`.
- **Paths**: `docs/tasks/TODO.md`, `docs/journal/` and `.githooks/` are the defaults, and a small settings file in the repository can change them.
  - They are constants in `scripts/journal/workflow.js` today.
  - The `.gitattributes` and `.ignore` lines name the journal folder, so they follow the setting.

### What else changes

- **Borrowed helpers**: the package gets its own copies of the five helpers the tool imports from Statumo's source. [Shared behavior](#shared-behavior) names them.
- **State folder**: it is named `statumo-journal` today, in `scripts/journal/workflow.js`. It takes the tool's name.
- **Checks on a repository's own files**: in Statumo these are tests, listed under [Verification](#verification). A repository that installs the package has no copy of those tests. The health check makes the same checks, but it also reads the state folder, so in a fresh clone it reports that no provider's hooks have run. It needs a mode that reads only committed files.
- **Tests**: Statumo's `npm test` loads a fake `vscode` module for every test file. The journal's code and tests never use it, so the package's test command leaves it out.

### Statumo's switch

Statumo's journal files and TODO.md stay as they are.

1. Rename each worktree's state folder to its new name, so waiting entries and session records carry over.
2. Add the package to `devDependencies`.
3. Point the `prepare` script, the three hook files, the two git hooks and the AGENTS.md line at the installed command.
4. Delete the code that moved: `scripts/journal.js`, `scripts/todo.js`, `scripts/journal/`, the six journal and TODO test files, `test/support/journal-repo.js` and `test/scripts/fixtures/journal/`.
5. Update the README paragraph that describes the journal and points at this plan.
6. Review the changed project hooks in each tool that asks, send each tool one prompt, and run the health check. It should print nothing.

### Still to decide

- **Name**: for the package, its command and the state folder. Until then, this plan says "the tool".
- **Settings file**: its name and format.
- **A repository's own files**: the three hook files, the git hooks, the `.gitattributes` and `.ignore` lines and the two AGENTS.md lines. Either the setup step writes them, merging into files that already exist, or the package's README lists them to copy by hand.
- **Lint rules**: the code follows Statumo's JSDoc and spacing rules, which Statumo's ESLint setup and the two rules of its own in `scripts/lint/` enforce. Either that setup comes along, or the package uses other rules.

## Confirmed on Dec 6, 2026

- **Claude Code**
  - Shell commands get `CLAUDECODE` and `CLAUDE_CODE_SESSION_ID`.
  - The transcript is `~/.claude/projects/<slug>/<session>.jsonl`, and each assistant line has `message.model`.
  - The model can change during a session, so it is read when the entry is written.
  - Hook calls carry `session_id`, `transcript_path`, `prompt` and, on Stop, `last_assistant_message`. They carry no model. A live `claude -p` run confirmed this.
  - Claude Code picks up hook changes while it runs, but only in folders that had a settings file when the session started. A session that began before `.claude/settings.json` existed needs `/hooks` opened once, or a restart.
- **Codex 0.174**
  - Shell commands get `CODEX_SESSION_ID` and `CODEX_THREAD_ID`.
  - The Statumo repository is trusted in Codex, and Codex's documentation says trusted projects load `.codex/hooks.json`. Its hooks use the same `UserPromptSubmit` and `Stop` shape as Claude's.
  - A hook with no timeout can run for 600 seconds.
  - Its documentation says hook calls carry `session_id`, `prompt` and `model`, and `last_assistant_message` on Stop.
  - New or changed project hooks are skipped until the user reviews them under `/hooks`.
- **Antigravity (`agy` 1.5.25)**
  - Its built-in documentation describes workspace hooks in `.agents/hooks.json`. `PreInvocation` runs before each model call and can inject a message. `Stop` reports a `terminationReason`, which includes `USER_CANCELED`.
  - Every hook call is handed `conversationId`, `modelName`, `lastUserInput`, `transcriptPath` and `cwd`. The documentation's example has `modelName` set to `auto`.
  - Hook calls carry no final reply. The transcript's last `PLANNER_RESPONSE` row has it, along with the model that answered.
  - Its shell commands see `ANTIGRAVITY_CONVERSATION_ID`.
  - Live `agy -p` runs confirmed all of this, and that the workspace hooks load.
- **Gemini CLI** isn't installed, so it isn't supported.
- **Git** sends what its hooks print to standard error.
- **Still open**: a live Codex run, to confirm its hook calls match its documentation.

## Formats

- **TODO.md**: `## Next`, `## Waiting` and `## In Progress`.
  - Only top-level `-` lines are items. Notes under the title or a heading are left alone.
  - In-progress entries are `- [ ] Task (<Provider> session: <id>)`.
  - The user manages **Waiting**, and the scripts never change it.
- **Journal**: `docs/journal/YYYY-MM-DD.md`, with a `# Sunday, Dec 6, 2026` heading and entries newest first:
  - `- [**06:46:31**] Task or prompt text (Claude Opus 5.5)`
  - A prompt with no commit also gets a short answer: `- [**06:46:31**] Question — Short answer (Codex GPT-6.2 Sol)`
  - The time is on a 24-hour clock with seconds and a leading zero.
- **Entry text**:
  - For a Next item, the item's own text.
  - Otherwise, the prompt's first line, with whitespace collapsed, pasted blocks removed, and shortened to about 160 characters with `…`.
  - Markup is stripped or escaped (backticks, `<`, `*`, a leading `#` or `-`, bare URLs), so an entry can't break the list or the Markdown linter.
  - Strings that look like keys or tokens are replaced with `[redacted]`, because entries are committed.
- **Short answer**: the first sentence of the final reply, cleaned the same way and shortened to about 100 characters.
- **Model names**: derived by rule, so a new model needs no code change.
  - `claude-opus-5-5` becomes "Opus 5.5", `claude-fable-5-2` becomes "Fable 5.2", and `gpt-6.2-sol` becomes "GPT-6.2 Sol".
  - A placeholder such as `auto` counts as unknown.
  - If no model can be found, the entry shows the provider alone.

## How it works

Everything is in `scripts/journal.js`. The agent hooks and git hooks call its subcommands; the agent doesn't. Its working files live in a state folder inside the worktree's git folder, found with `git rev-parse --git-path`. Nothing in the state folder is committed.

1. **Prompt hook** (`UserPromptSubmit` for Claude and Codex, `PreInvocation` for Antigravity): `journal.js prompt --provider <name>`.
   - It saves a pending record (session, prompt, time, model if given, transcript path) in the state folder.
   - It takes the prompt, model and final reply from the hook call wherever they're present, and reads the end of a session's transcript only for what's missing: Claude's model, and Antigravity's final reply and the model behind `auto`.
   - A record still pending from an earlier prompt means that prompt was interrupted. It is dropped.
   - Antigravity calls the hook before every model call, so a new record starts only at the first call after a Stop.
   - It notes when each provider's hooks last ran, turns the git hooks on (`core.hooksPath`) if they're off, and removes records older than a week.
   - It prints nothing, with one exception: the TODO triggers in step 2.
2. **TODO triggers** (inside the prompt hook). The phrases are `Next todo`, `All next todos` and `Resume todo`, as listed at the top of TODO.md. Case is ignored. A trigger fires when the prompt is the phrase alone, or the phrase followed by punctuation and further instructions.
   - **Next todo**:
     - If this session's In Progress item was interrupted, hand it back.
     - If this session's In Progress item ended normally without a commit, close it with its short answer.
     - Then move the first Next item to In Progress and hand back its text.
   - **All next todos**: do the same, and add one instruction: after each commit, the commit output names the next item; do it and commit it separately until the output says Next is empty.
   - **Resume todo**: hand back this session's In Progress item. If it has none, transfer the oldest In Progress item left by another session.
   - **Empty list**: hand back "Next is empty".
   - The text is returned in each tool's own format for adding context, so the agent never reads TODO.md.
3. **Git `pre-commit`** (`.githooks/pre-commit` running `journal.js commit`):
   - It lets the commit through on any error, including a missing `node`. The only block is the deliberate one at the end of this step.
   - It prints nothing on success.
   - It writes any entries waiting in the state folder into their days' journal files and stages them. This happens for the user's own commits too.
   - An agent commit is recognized by its session variable: `CLAUDE_CODE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID`, or `ANTIGRAVITY_CONVERSATION_ID`. Setting `TODO_JOURNAL_HUMAN=1` turns this off.
   - It finds the pending record for that session. If none matches, as with a subagent, it uses the newest unlogged record for that provider in this worktree.
   - It writes the entry and stages `docs/journal/`. If the session has an In Progress item, it closes the item, uses the item's text for the entry, and stages TODO.md.
   - Each record is logged once. A direct prompt that makes several commits gets one entry, in its first commit. A commit that closes a Next item always writes that item's entry.
   - It is safe to run again. If a commit fails after this step ran, the retry adds no second entry.
   - If an agent commit has no record at all, it is rejected with one line to run: `node scripts/journal.js log --task "<text>" --model "<model>"`. If that provider's hooks have never run in this repository, the message says so and asks the agent to tell the user.
   - A record made with `log` covers one commit. The next commit asks for another, so a session without hooks can't go unlogged.
4. **Git `post-commit`** (`journal.js committed`):
   - It marks the record as logged.
   - After `git commit <path>`, it adds the journal and TODO.md again so git's staging area matches the commit.
   - In an "All next todos" run, it moves the next item to In Progress and prints it, or prints "Next is empty". This is the only thing the git hooks print on success.
   - It is the step that marks a record as logged, so a commit that fails after the pre-commit step is retried cleanly.
5. **Stop hook** (all three tools): `journal.js stop`.
   - If the prompt is still unlogged for any reason (no commit, `--no-verify`, a skipped git hook), it saves the entry in the state folder. The next commit writes it into the journal.
   - It adds the short answer when the prompt made no commit.
   - It closes a question item.
   - For any other In Progress item that made no commit, it notes that the prompt ended normally and keeps the short answer.
   - It skips turns the user canceled.
6. **By hand**, for any agent whose prompt hook didn't run:
   - `node scripts/todo.js start` returns this session's In Progress item, or claims the first Next item.
   - `node scripts/todo.js resume --from-session <id>` transfers another session's item to this one.
   - `node scripts/todo.js answer "<short answer>"` closes an item that needs no commit and returns the next one.
   - Each prints one JSON line, such as `{"status":"claimed","task":"Update the documentation"}`, `{"status":"resumed","task":"…"}` or `{"status":"empty"}`.
7. **Health check**: `node scripts/journal.js doctor` prints nothing when all is well, and one line per problem:
   - the git hooks are off
   - a hook file is missing or invalid
   - a provider's hooks have never run here
   - an In Progress item belongs to a session with no recent activity
   - a journal file is out of order or malformed
   - entries have been waiting in the state folder for more than a day
8. **Setup**: `node scripts/journal.js setup` points `core.hooksPath` at `.githooks` if the repository has `.githooks/pre-commit`.
   - The `prepare` script runs it on every `npm install`.
   - It prints nothing, does nothing outside a git repository, and never fails an install.

### When a Next item is finished

- An item ending in `?` is a question. It closes when the prompt ends, with the short answer.
- Any other item closes at its session's first commit. Its entry stands in for the prompt's own entry.
- An item that ends without a commit stays In Progress, because the agent may be waiting for the user. It closes when a later prompt in that session commits, or when that session asks for the next todo.
- In an "All next todos" run, an item that needs no commit is closed with `node scripts/todo.js answer "<short answer>"`. This is the one step an agent does by hand.

### Shared behavior

- **Borrowed code**: five helpers come from Statumo's `src/files/files.js`, which uses only Node's built-in modules. `writeJsonAtomically` writes the state file and `readLines` reads transcripts. `parseJson`, `statFile` and `listNames` parse JSON, check that a file exists and list a folder.
- **One writer**: only the pre-commit step writes journal files, so the journal changes only inside commits.
- **Safe writes**: each write takes a lock, checks that the file hasn't changed since it was read, and replaces it from a temporary file in the same folder. On a conflict the file is left alone and a short retry message is returned. Temporary files are removed on success and on errors.
- **TODO.md edits**: task text is treated as data, including punctuation, inline code and continuation lines. Every unrelated line, blank line and line ending is preserved.
- **Errors**: on a malformed file, an invalid session ID or an ambiguous session match, `todo.js` exits nonzero with a short message on stderr and leaves the file as it was. Hook failures go to stderr and never block a prompt.
- **Constant output**: what the hooks and `todo.js` return is the same size however many journal entries exist.
- **Ordering**: a day's entries are sorted by time again on each write.
- **Time zone**: times and day headings use the local time zone. Tests set `TZ`.
- **Capture switch**: with `JOURNAL_CAPTURE=<folder>` set, the hooks also save what they were handed. `node scripts/journal.js env` prints the names of the session variables it sees, and saves them too. The live check uses this to produce test fixtures.

## Setup files

- `.githooks/pre-commit` and `.githooks/post-commit`.
- `package.json`: a `prepare` script that runs the setup step.
- `.claude/settings.json`: `UserPromptSubmit` and `Stop` hooks.
- `.codex/hooks.json`: the same two hooks. Hooks in `~/.codex/hooks.json` are left untouched.
- `.agents/hooks.json`: `PreInvocation` and `Stop` hooks for Antigravity.
- Every hook has a timeout of 5 seconds.
- `.gitattributes`: `docs/journal/*.md merge=union`, so two branches adding entries to the same day merge without conflicts.
- `.ignore`: `docs/journal/`, so entries stay out of agents' search results as the journal grows.

## One-time steps for the user

- Approve the project hooks in each tool. Codex asks for a review of new or changed project hooks under `/hooks`.
- Start a new session in each tool, because hooks load when a session starts.
- Run `node scripts/journal.js doctor` after one prompt in each tool. It should print nothing.

## Docs

A repository that uses the tool has two lines in its AGENTS.md:

- Hooks keep `docs/journal/` and `docs/tasks/TODO.md` up to date. Don't read, edit or investigate them unless asked.
- To take the next TODO when no task was handed over, run `node scripts/todo.js start`.

## Files

As they sit in Statumo:

- The tool, which moves to the package:
  - `scripts/journal.js` and `scripts/todo.js`, the two commands
  - `scripts/journal/`: the modules behind them, for text, entries, the TODO file, state, providers and the workflow
  - `test/scripts/journal.test.js`, `journal-commit.test.js`, `journal-prompts.test.js`, `journal-triggers.test.js`, `journal-safety.test.js` and `todo.test.js`. The tests that run git are split across files so they run side by side.
  - `test/support/journal-repo.js`: throwaway repositories for those tests
  - `test/scripts/fixtures/journal/`: hook calls and shortened transcripts
- The repository's own files, which stay:
  - `.githooks/pre-commit` and `.githooks/post-commit`
  - `.claude/settings.json`, `.codex/hooks.json` and `.agents/hooks.json`
  - `.gitattributes` and `.ignore`
  - `docs/tasks/TODO.md` and `docs/journal/`
  - the `prepare` script in `package.json`, the two lines in `AGENTS.md` and a paragraph in `README.md`
- All `.js` files follow Statumo's JSDoc and spacing rules.

## Verification

Everything runs from the command line, with no windows opened.

- **Unit tests**:
  - times, headings and entries, newest-first insertion and sorting
  - the first entry of a new day creating the file and heading
  - prompt shortening, pasted-block removal, markup cleaning and redaction
  - model names, including a new model ID and `auto`
  - the three trigger phrases, with extra instructions, and near-misses that must not fire
  - reading hook calls for all three tools, with and without the optional fields
  - TODO parsing with an empty list, several Next items, continuation lines and notes under headings
  - claiming, resuming this session's item, transferring from another session, and the question rule
  - an item that ended without a commit being closed by the next "Next todo", and an interrupted item being handed back
  - an "All next todos" run across several items, including one closed with `answer`
  - two sessions claiming at once getting different items
  - a malformed file, an invalid session ID and a concurrent edit each leaving the file intact
  - identical output from `start` and the prompt hook with zero and with thousands of journal entries
  - `doctor` reporting each problem it knows, and printing nothing for a healthy setup
- **Checks on the repository's own files**, run by `npm test`:
  - TODO.md parses.
  - Every journal file has a heading that matches its file name, and entries that match the format and are in order.
  - The three hook files are valid, call the script, and set a timeout.
- **Integration tests** in a temporary git repository using the real hooks. Each test sets its environment explicitly, because `npm test` itself runs inside an agent.
  - An agent commit after a prompt record puts the entry and the TODO change in that commit, for Claude, Codex and Antigravity.
  - `git commit`, `git commit -a`, `git commit <path>` and `--amend` all leave a clean staging area.
  - A second commit in the same prompt adds no second entry.
  - A commit that fails after the pre-commit step, then succeeds on retry, has one entry.
  - A prompt with no commit leaves the working tree clean, and the next commit includes its entry.
  - A commit made with `--no-verify` is caught by the Stop hook.
  - The git hooks print nothing on success, except the next item in an "All next todos" run.
  - A human commit is never blocked, including when the script fails or `node` is missing.
  - An agent commit with no record is rejected with the fallback command, and `TODO_JOURNAL_HUMAN=1` bypasses that.
  - Two branches adding entries to the same day merge without conflicts.
- `npm run lint` and `npm test`.
- **Live check**, in a throwaway copy of the Statumo repository with `JOURNAL_CAPTURE` set:
  - **Claude Code** (`claude -p`): both hooks ran, the entry got its short answer and its model from the transcript, and a later commit wrote it into the journal. The captured calls are the Claude fixtures.
  - **Antigravity** (`agy -p`): both hooks ran, its command saw `ANTIGRAVITY_CONVERSATION_ID`, and the entry got its model and its short answer. The captured calls are the Antigravity fixtures.
  - **Codex**: not run, because its project hooks need the user's review first. Its fixtures follow its documentation. After approving the hooks, send it one prompt and run `node scripts/journal.js doctor`.
  - **Fallback**: the commit that added the tool to Statumo came from a session with no prompt record. It was rejected, then went through after the printed `log` command.

## Known trade-offs

- An entry for a prompt with no commit appears in the journal at the next commit. Until then it waits in the state folder, which isn't shared or backed up.
- TODO.md shows as modified between the moment an item is claimed and the commit that closes it.
- "All next todos" runs every item in one conversation, so later items carry the earlier items' context. For a long list, "Next todo" in a fresh session per item uses fewer tokens.
- In an "All next todos" run, each commit closes the item in progress. A second commit for the same item closes the next one early.
- An agent whose hooks don't run has to run the `log` command before each commit.
- The first line of every prompt is committed. If the repository is public, those lines are public too.
- VS Code's search skips `docs/journal/` because of `.ignore`, unless the folder is included explicitly.
