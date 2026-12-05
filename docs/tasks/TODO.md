# TODOS

## Next

- Implement the [TODO script plan](docs/plans/generated/todo-script-plan.md), but reverse the order of the Completed items, so that newer items are listed first and older items after.
- If the text only or icon and text is used for the provider, use a lowercase "resets" text when the limit is reached and make the space between the provider name and resets text a normal text space. Keep the capitalized "Resets" text and current spacing when the provider label is icon-only.

## Waiting

- Before publishing, check how other users will have Statumo connected to there Claude and Codex subscription readings and what permissions the extension would need from them. (See docs/plans/generated/pre-publish-plan.md)

## In Progress

## Completed

- [x] Update the timestamp format to include the year and be bold, such as: **Sun, Dec 6, 2026 at 6:16 AM**. Remove the dash between the commit and the timestamp, so only a single space remains between them. **Sun, Dec 6, 2026 at 6:46 AM**
- [x] Add a note to AGENTS.md to run `npm run install:local` when it's needed so I don't need to manually do it. Also add a note to include the date and time a task was completed to the completed items after the commit link. Use the format Day, Month Date, Year at xx:xx AM/PM. Use three letter format for day and month, for example: Sun, Dec 6 at 6:15 AM **Sun, Dec 6, 2026 at 6:16 AM**
- [x] If a todo is just a question that needs an answer from the agent, instead of including the commit, include the chat session instead a summarized answer, the shorter the better. For example, if the Answer can be Yes or No, use that. **Sun, Dec 6, 2026 at 6:12 AM**
- [x] Add a note to AGENTS.md to use the docs/tasks/TODO.md file when I prompt it to do the next todo. When it starts the task, it should move the todo from "Next" to "In Progress" with the codex session id that is running it so it can be resumed if closed prematurely. After completing the task, it should move the todo item to "Completed" with the session id removed and the commit id added instead. Link the commit id if possible, either to the vscode source or github if vscode doesn't work. Next items will have a dash, -,  to start each item. In progress will have a dash followed by an empty space in square brackets, - [ ]. Completed will have a dash followed square brackets with an x inside, - [x]. Waiting is for me to manage. I will add those to Next when ready. Update the 4 completed items in the TODO.md file now to follow this structure. **Sun, Dec 6, 2026 at 6:09 AM**
- [x] How should the 3 ring progress icon work with Claude that has a 4th progress level for Fable limits? **Sun, Dec 6, 2026 at 6:05 AM**
- [x] Rename the ChatGPT label to Codex wherever it is used in Statumo when referring to the Codex instead of ChatGPT. The hover menu title should be Codex Usage instead of ChatGPT Usage for example. Make sure the components stay in alphabetical order by default, such as Claude, Codex, and Gemini. **Sun, Dec 6, 2026 at 5:58 AM**
- [x] When using a text-only providor name, have the chat status icon (active, waiting) show after the name when anything other than idle. idle should not show any icon. **Sun, Dec 6, 2026 at 5:54 AM**
- [x] Update the 3 ring design so that the rings are always the same thickness regardless if it the used or unused part. The differentiator is that the unused part is dimmed and the used part is not. **Sun, Dec 6, 2026 at 5:48 AM**
