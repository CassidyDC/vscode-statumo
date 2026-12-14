# Waiting for Jacob

Everything here needs your accounts, your sign-in or your release. The code in the [anti-fragility plan](../plans/archive/2026-12-14-anti-fragility.md) and the [pre-publish plan](../plans/generated/pre-publish-plan.md) is done and committed on `dev`, which isn't pushed. Last updated 2026-12-14, when the anti-fragility plan was archived.

Do the tasks in this order. Tasks 1 to 3 can happen in any order, but all three come before task 4. Tasks 5 to 7 can start at any time, since accounts and reviews take a while.

1. [Free space on the VM's disk](#1-free-space-on-the-vms-disk)
2. [Sign in for the VM checks](#2-sign-in-for-the-vm-checks)
3. [Check the providers' terms](#3-check-the-providers-terms)
4. [Push `dev` and merge it to `main`](#4-push-dev-and-merge-it-to-main)
5. [Create the Marketplace publisher and its Trusted Publishing policy](#5-create-the-marketplace-publisher-and-its-trusted-publishing-policy)
6. [Create the `release` environment on GitHub](#6-create-the-release-environment-on-github)
7. [Set up Open VSX](#7-set-up-open-vsx)
8. [Release 0.1.0](#8-release-010)
9. [Let Open VSX trust the workflow](#9-let-open-vsx-trust-the-workflow)
10. [Before each later release](#10-before-each-later-release)

The last section, [Not waiting on you](#not-waiting-on-you), lists the VM checks Claude can run without you once a VM slot is free.

---

## 1. Free space on the VM's disk

`statumo-test` has a 50 GB disk with 46 GB used, and macOS in the VM warns that it's almost full. The sign-in checks install more, so grow the disk first.

1. Stop the VM: `tart stop statumo-test`.
2. Grow the disk: `tart set statumo-test --disk-size 100`. Tart only grows a disk, never shrinks it.
3. Start the VM: `tart run statumo-test`.
4. In the VM's Terminal, run `diskutil list` and find the APFS container on `disk0`, usually `disk0s2`.
5. Run `yes | diskutil repairDisk disk0`, then `diskutil apfs resizeContainer disk0s2 0`, with the identifier you found in step 4. The `0` means "use all the free space".
6. Check with `df -h /` that the size went up.

If the resize step fails, see [Tart's disk resizing FAQ](https://tart.run/faq/#disk-resizing).

macOS lets only two VMs run at once. If `tart run` refuses, another project's VM is holding a slot. Stop it yourself if you can spare it: Claude doesn't touch other projects' VMs.

---

## 2. Sign in for the VM checks

These checks need a real account signed in inside the `statumo-test` VM, never on your Mac. A test account works just as well, if you have one.

Claude doesn't use your accounts, and doesn't let Statumo query the Codex app server with them, unless you say so. So once you've signed in, tell Claude in plain words that it may use the accounts signed in to the VM for these checks. Or run the checks yourself from the steps below.

### Get the VM ready for a real sign-in

The VM is set up for checks that use fake programs, so undo that while you sign in:

1. **Claude Code uses a fake API.** `~/.claude/settings.json` in the VM points Claude Code at a local fake API through `env` and `apiKeyHelper`. Move that file aside, for example to `~/.claude/settings.fake.json`, and put it back after the checks.
2. **Some hosts are blocked.** `/etc/hosts` blocks the Marketplace hosts and VS Code's download hosts, so the fake Codex extension isn't replaced. Leave them blocked for tasks 2a to 2d. If a sign-in page won't load, check `/etc/hosts`. Task 2e needs them unblocked.
3. **Two places hold Codex.** The default VS Code profile has a fake Codex extension. The real Codex extension is in a separate profile, opened with `code --extensions-dir ~/codex-extdir --user-data-dir ~/codex-ud`. Sign in to Codex there.
4. **VoiceOver can turn on at boot.** If you hear it, quit it with `osascript -e 'tell application "VoiceOver" to quit'`.

### 2a. Gemini keeps its quota with the network off (anti-fragility step 3)

1. In the VM's Terminal, run `~/.gemini/bin/agy` with no arguments and sign in.
2. Then Claude, or you:
   1. Turn off the VM's network.
   2. Run `~/.gemini/bin/agy usage --output-format json` twice, and record each run's output and exit code.
   3. In VS Code, with `statumo.gemini.executablePathOverride` set to `~/.gemini/bin/agy`, run **Statumo: Fetch Gemini Usage Now**.
   4. Check that the Gemini item keeps its last quota and that the hover says the refresh failed. It should not say you're signed out.
3. Record the result under step 3's **Outcome, the VM check** in the anti-fragility plan.

### 2b. The Usage mod stays off Claude Code's critical path (anti-fragility step 12)

1. Sign in to Claude Code in the VM, both in the terminal (`claude`) and in the Claude Code panel in VS Code.
2. Then Claude runs both of step 12's checks. They use test mods that Claude writes, and they need Claude Code 2.1.326 as well as a current version (`~/cc326` and the newest `~/ccNNN` in the VM):
   - how late a turn and a session start when a `turn.start` or `session.start` handler waits 5 seconds;
   - whether `session.end` arrives before Claude Code exits after a `claude -p` run and after quitting an interactive session, whether a write started 1 second later lands, and what `next.budget.remainingMs` is at `session.end`.
3. Claude records the results under step 12 in the anti-fragility plan.

### 2c. The launchers with a real Codex chat and Antigravity (anti-fragility step 6)

1. Sign in to Codex in the real Codex profile (see "Get the VM ready" above), and to `agy` as in 2a.
2. Then:
   1. Run **Statumo: Set Up the Codex Wrapper and Gemini Status-Line Helper**.
   2. Paste the Codex path into `chatgpt.cliExecutable` and the Gemini command into Antigravity's `statusLine`, as the README's setup sections say.
   3. Start a Codex chat and check that it runs. Start an `agy` chat and check that its status line shows.
3. Claude runs the rest of step 6's check with the fake Codex extension (see [Not waiting on you](#not-waiting-on-you)). Repeat step 2.3 after each of its changes: a Statumo update, a newer Codex folder, an older Codex installed with **Install Specific Version**, and Statumo uninstalled.

### 2d. Interactive Usage mod sessions (anti-fragility step 18)

1. Use the same Claude Code sign-in as 2b.
2. Then Claude:
   1. Starts an interactive Claude Code session on 2.1.326, repoints the `statumo` marketplace while it runs, and deletes the folder it named before.
   2. Records whether the running session keeps its mod, switches to the new folder's mod, or loses it.
   3. Records whether 2.1.326 runs the installed copy when the folder is gone or holds another version.
3. Claude records the results under step 18 in the anti-fragility plan.

### 2e. Remote windows (pre-publish step 2, and the remote part of anti-fragility step 8)

This needs a second VM running Linux, so both slots must be free. Never use your Mac as the remote: Statumo would read your real `~/.claude` and `~/.codex` and could install the Usage mod into your Claude Code.

1. On your Mac, make the Linux VM: `tart clone ghcr.io/cirruslabs/ubuntu:24.04 statumo-remote`. Then run `tart run statumo-remote` and get its address with `tart ip statumo-remote`. The image's user and password are both `admin`.
2. In `statumo-test`, unblock VS Code's download hosts and the Marketplace hosts in `/etc/hosts`, so VS Code can install its server on the remote and you can install extensions there. Back up the file first, and restore it afterward.
3. In `statumo-test`'s VS Code, install the **Remote - SSH** extension and connect to `admin@<address>`.
4. In the remote window, install Statumo from the VSIX, then the Claude Code and Codex extensions on the remote side. Sign in to each from its panel.
5. Then Claude checks the list under step 2 in the pre-publish plan:
   - both items show the remote machine's usage;
   - the Usage mod installs on the remote machine, and the `statumo` marketplace names the remote's extension folder;
   - `claude -p /usage` and `codex app-server` run on the remote machine;
   - a Dev Container on that VM that mounts its `~/.claude`: what the two Statumos do to the one `statumo` marketplace;
   - with a local window and the remote window open together, whether they share `globalState`, that neither runs the mod check again at each focus, and that neither counts the other's Claude account as a change.
6. Claude records the results under step 2, and under step 8's status in the anti-fragility plan. If remote windows work, the README's Requirements says so. If they don't, Claude either declares `"extensionKind": ["workspace"]` and fixes what failed, or the README says remote windows aren't supported. That choice comes back to you.

When you're done, put `~/.claude/settings.json` and `/etc/hosts` back in `statumo-test`. Delete `statumo-remote` with `tart delete statumo-remote` if you don't need it again.

---

## 3. Check the providers' terms

Pre-publish step 7. Statumo runs `claude -p /usage` on a timer, uses Codex's undocumented app server methods, and runs `agy usage` on a timer, all on consumer subscriptions. All are read-only and use no tokens, except a Codex usage reset, which the user confirms.

1. Read each provider's current terms for limits on automated or scripted use of its command-line tools, on undocumented interfaces, and on naming:
   - **Anthropic:** the [Consumer Terms](https://www.anthropic.com/legal/consumer-terms), the [Usage Policy](https://www.anthropic.com/legal/aup), and Claude Code's legal and compliance page in its docs.
   - **OpenAI:** the [Terms of Use](https://openai.com/policies/terms-of-use/), the [Usage Policies](https://openai.com/policies/usage-policies/), and the [brand guidelines](https://openai.com/brand/).
   - **Google:** the Antigravity terms, since `agy usage` runs on a timer too. The plan names only Anthropic and OpenAI, but this costs little.
2. Check that the README's **Trademarks** section and its "not affiliated" wording match what the brand guidelines allow.
3. Write what you find under step 7's **Outcome** in the pre-publish plan, or tell Claude and it will. If anything needs a change, such as a longer default refresh or a renamed item, Claude can make it before the release.

---

## 4. Push `dev` and merge it to `main`

GitHub runs a hand-started or scheduled workflow only once its file is on the default branch, `main`. So `publish.yml`, the callable `ci.yml` and the weekly `codex-schema.yml` must be on `main` before any release, a pre-release from `dev` included. CI on VS Code 1.101.0 and on macOS has never run, and runs for the first time here.

1. Push the branch: `git push origin dev`.
2. Open a pull request from `dev` to `main`: `gh pr create --base main --head dev`.
3. Wait for the three CI jobs: Ubuntu on 1.101.0, Ubuntu on stable, and macOS on stable. If one fails, hand the pull request to Claude.
4. Merge the pull request.
5. Check that GitHub sees the workflows: `gh workflow list` should show **CI**, **Publish** and **Codex schema**.
6. Start the schema check once by hand, so you know it works: `gh workflow run codex-schema.yml`, then `gh run list --workflow codex-schema.yml`.

Dependabot starts opening weekly pull requests for GitHub Actions and npm once `.github/dependabot.yml` is on `main`.

---

## 5. Create the Marketplace publisher and its Trusted Publishing policy

Azure DevOps retired global personal access tokens on December 1, 2026, so the workflow publishes with Trusted Publishing (OIDC) instead of a token.

1. Go to [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) and sign in with your Microsoft account.
2. Click **Create publisher**.
   - **ID:** `jacobcassidy`. It must match `publisher` in `package.json`, and it can't be changed later.
   - **Name:** the name shown in the Marketplace, such as `Jacob Cassidy`.
   - Click **Create**.
3. Open the new publisher and select **Trusted Publishing**.
4. Expand **Create** and fill in:
   - **Policy name:** `Release workflow`
   - **Repository owner:** `CassidyDC`
   - **Repository:** `vscode-statumo`
   - **Workflow:** `publish.yml`
   - **Environment:** `release`
5. Select **Create**. The policy activates at its first successful publish. The repository is public, so the 48-hour limit for private repositories doesn't apply.

Microsoft's docs don't say whether Trusted Publishing can create an extension that isn't on the Marketplace yet. If the first publish fails for that reason, task 8 says what to do.

Later, once the publisher has had an extension listed for 6 months, you can verify `jacobcassidy.com` under the publisher's **Details** tab, in **Verified domain**, with a DNS TXT record.

---

## 6. Create the `release` environment on GitHub

The Publish job runs in this environment, and both stores' trusted publishers name it. So a branch that edits `publish.yml` to drop the Guard job still gets no publishing credential.

1. Open the repository's **Settings**, then **Environments**, and click **New environment**.
2. Name it `release` and click **Configure environment**.
3. Under **Deployment branches and tags**, choose **Selected branches and tags**.
4. Click **Add deployment branch or tag rule**, set **Ref type** to **Tag**, enter the pattern `v*`, and add the rule.
5. Optional: under **Required reviewers**, add yourself, so each publish waits for your approval.
6. Click **Save protection rules**.

The environment needs no secrets. The Marketplace's credential comes from OIDC.

---

## 7. Set up Open VSX

Cursor, Windsurf and VSCodium install extensions from Open VSX. Open VSX can trust a workflow only for an extension that already exists, and only the namespace's owner can set that up. So the first version is published by hand with a token (task 8), and the workflow takes over after the ownership claim is granted (task 9).

1. **Make an Eclipse account.** Register at [accounts.eclipse.org/user/register](https://accounts.eclipse.org/user/register). In **GitHub Username**, enter the GitHub account you'll use to sign in to Open VSX.
2. **Sign in to Open VSX.** At [open-vsx.org](https://open-vsx.org), click the account icon at the top right and authorize with GitHub.
3. **Sign the publisher agreement.**
   1. Go to [open-vsx.org/user-settings/profile](https://open-vsx.org/user-settings/profile) and click **Log in with Eclipse**.
   2. Click **Show Publisher Agreement**, read to the end, and click **Agree**.
   3. This is a different agreement from the Eclipse Contributor Agreement.
4. **Make an access token.**
   1. At [open-vsx.org/user-settings/tokens](https://open-vsx.org/user-settings/tokens), click **Generate New Token**.
   2. Enter a description such as `statumo manual publish`, and click **Generate Token**.
   3. Copy the token somewhere safe, such as your password manager. It's shown only once.
5. **Create the namespace.** In the repository, run `npx ovsx create-namespace jacobcassidy -p <token>`. This makes you a contributor to the namespace, not its owner.
6. **Claim ownership.** While signed in to Open VSX, file a public issue at [github.com/EclipseFdn/open-vsx.org/issues/new/choose](https://github.com/EclipseFdn/open-vsx.org/issues/new/choose) asking for ownership of the `jacobcassidy` namespace, with the issue form for a namespace claim if one is offered. Open VSX's docs don't say what a claim must hold, so say that you own the `jacobcassidy` publisher and link the repository. The Open VSX team reviews claims by hand, so this takes a while.

---

## 8. Release 0.1.0

Do this once tasks 2 to 6 are done. Task 7's ownership claim doesn't need to be granted yet.

1. **Date the changelog.** On `dev`:
   1. In `CHANGELOG.md`, change `## [Unreleased]` to `## [0.1.0] - YYYY-MM-DD`, with the day you publish.
   2. Add an empty `## [Unreleased]` above it.
   3. Add these links at the end of the file:

      ```md
      [unreleased]: https://github.com/CassidyDC/vscode-statumo/compare/v0.1.0...HEAD
      [0.1.0]: https://github.com/CassidyDC/vscode-statumo/releases/tag/v0.1.0
      ```

   4. Leave `package.json` at `0.1.0`.
   5. Commit, push, and merge to `main` as in task 4. Claude can do this step for you.
2. **Tag the release.** On `main`:

   ```sh
   git switch main
   git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

   Pushing a tag publishes nothing on its own.
3. **Start the workflow on the tag:** `gh workflow run publish.yml --ref v0.1.0`. Leave **prerelease** off.
4. **Watch it:** `gh run watch`. It runs Guard, then Check (the full CI matrix), then Package, then Publish. If you added a required reviewer in task 6, approve the run when Publish waits.
5. **If Publish fails because the extension doesn't exist yet:**
   1. Download the package: `gh run download <run-id> --name statumo-vsix`.
   2. Upload `statumo.vsix` by hand at [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage): open the publisher, then **New extension**, then **Visual Studio Code**.
   3. Run the workflow again (`gh run rerun <run-id> --failed`). `--skip-duplicate` makes the rerun safe, and it activates the Trusted Publishing policy for later releases.
6. **Publish to Open VSX by hand.** With the same package:

   ```sh
   gh run download <run-id> --name statumo-vsix
   npx ovsx publish statumo.vsix -p <token>
   ```

   The workflow's Open VSX step stays off until task 9.
7. **Check the published pages.** Open the Marketplace page and the Open VSX page. Check that the screenshots load, that the `claude-mod/README.md` link works, and that the privacy summary shows. The images point at the `v0.1.0` tag, so they load only once the tag is pushed.
8. **Make a GitHub release** from the tag, if you want one. Save the 0.1.0 section of `CHANGELOG.md` to a file, then run `gh release create v0.1.0 --title v0.1.0 --notes-file <file>`. The tag carries no message, so `--notes-from-tag` would leave the notes empty.

---

## 9. Let Open VSX trust the workflow

Do this once the ownership claim from task 7 is granted.

1. At [open-vsx.org/user-settings/trusted-publishers](https://open-vsx.org/user-settings/trusted-publishers), choose the `jacobcassidy` namespace and the GitHub Actions provider, then fill in:
   - **Organization or User name:** `CassidyDC`
   - **Repository name:** `vscode-statumo`
   - **Workflow filename:** `publish.yml`
   - **Environment name:** `release`
2. Confirm. Each extension gets one trusted publisher, and a registration can't be edited, only deleted and made again.
3. Turn on the workflow's Open VSX step: `gh variable set OPEN_VSX_TRUSTED_PUBLISHING --body true`.
4. Delete the access token at [open-vsx.org/user-settings/tokens](https://open-vsx.org/user-settings/tokens).

Until this is done, publish each release to Open VSX by hand as in task 8, step 6.

---

## 10. Before each later release

- **Check that the schema workflow is still on.** GitHub turns off a scheduled workflow in a public repository after 60 days without activity. Run `gh workflow view codex-schema.yml`. If it's disabled, run `gh workflow enable codex-schema.yml`.
- **Ship risky changes to pre-release first** (anti-fragility step 20). For a release that changes how Statumo reads a provider:
  1. Give it the next number, such as 0.1.1, with a changelog entry that starts **Pre-release.**
  2. Tag it and run `gh workflow run publish.yml --ref v0.1.1 -f prerelease=true`.
  3. After a week with no reports, release the same code as the next number, 0.1.2, without `prerelease`. Its changelog entry says it's the same as 0.1.1.
  4. Numbers are one sequence, with no suffixes such as `-beta`, and each number can be published once.
  5. If a fix ships while a pre-release is out, publish the fix under the next number, then the pre-release's code with the fix under the number after that.
  6. The README's Troubleshooting section tells users how to switch to the pre-release and back, and step 8 of the pre-publish plan lists these steps under **Releases after 0.1.0**.

---

## Not waiting on you

Claude can run these in `statumo-test` without your sign-in, once a VM slot is free and task 1 is done:

- **Launchers (anti-fragility step 6), with the fake Codex extension:**
  - update Statumo, add a newer Codex folder, install an older Codex, and check that the launchers follow each change;
  - record whether uninstalling Statumo deletes its global storage folder, and when VS Code deletes an old version's folder.
- **Usage mod on Claude Code 2.1.326 (anti-fragility step 18), with a made-up API key:**
  - what `claude plugin list --json` reports;
  - whether `marketplace add` repoints the marketplace and `plugin update` moves the version down;
  - whether two VS Code profiles can hold different Statumo versions.
- **Fork versions (anti-fragility step 21 and the pre-publish Verification):** install Cursor, Windsurf and VSCodium, and confirm they report VS Code 1.147, 1.141 and 1.143, as their update feeds said.
- **Cursor (pre-publish step 9):** install the VSIX in Cursor, and check that it finds the Claude Code and Codex extensions and shows the items.
