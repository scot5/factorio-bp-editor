---
name: pr-review
description: Work through review feedback on this repo's open PRs. Fixes and replies to the user's and CodeRabbit's comments, fixes open SonarCloud issues and failed CI, requests a first CodeRabbit review where none was done (one review per hour), and waits with a script while only waits are left. Pass a PR number, "all", or nothing for the current branch's PR. Add "shutdown" to shut the PC down once the queued work is done.
argument-hint: "[<pr-number> | all] [shutdown]"
disable-model-invocation: true
allowed-tools: Bash(node .claude/skills/pr-review/scripts/pr-state.mjs:*), Bash(node .claude/skills/file-issue/scripts/issues.mjs:*)
---

# PR review

Arguments: `$ARGUMENTS`.

- **Target:** a PR number, `all` for every open PR by the user, or nothing for the PR of the current branch. If the current branch has no PR, ask which one (or, in shutdown mode, stop and report).
- **`shutdown`** (in any position, e.g. `all shutdown`): **shutdown mode.** The user is away and the PC shuts down when the loop ends. See "Shutdown mode". Without the word `shutdown` in the arguments, never shut anything down.

Everything about PR state comes from one script, `.claude/skills/pr-review/scripts/pr-state.mjs`. Run it with the Bash tool from this checkout's root. **Always write the command as `node .claude/skills/pr-review/scripts/pr-state.mjs …`**, with no variable, no `cd` and nothing chained before it: the skill's permission covers only that exact prefix. Below, `pr-state` stands for that command.

```sh
pr-state state <target> [--skip <refs>]   # JSON state; omit <target> for the current branch's PR
pr-state wait <target> [--skip <refs>]    # polls until something is actionable, then prints the same JSON
pr-state worktree <n> [--discard]         # checks out PR #n's head in its own worktree, prints the path
pr-state reply <n> <commentId> - --seen <lastCommentId>   # reply in a review thread, body on stdin
pr-state comment <n> review:<id>|comment:<id>|note -   # PR comment, body on stdin
pr-state resolve <threadId>               # resolves a thread whose last comment is a bot acknowledgement
pr-state request-review <n>               # re-checks the slot, then posts "@coderabbitai review"
pr-state prune                            # removes clean review worktrees of PRs that are no longer open
pr-state shutdown                         # shutdown mode only: shuts the PC down in 5 minutes
```

Replies post under the user's own GitHub account. `reply` and `comment` add a hidden `<!-- pr-review-skill … -->` marker, and that marker is how later runs tell answered comments from new ones. **Always post through the script, never with `gh` directly.**

Run one pr-review at a time. The script re-checks the CodeRabbit slot just before it posts a request, but two runs at the same moment could still both take it.

## State JSON

- `target`: the resolved target (a PR number, or `all`). Pass it to every later `state` and `wait` call.
- `next`: `act` (something to do now), `wait` (only waits left) or `done`.
- `coderabbit`: `canRequestNow`, `nextSlotAt` (when the hourly CodeRabbit allowance frees up), `reviewInProgress`.
- `prs[]`: one entry per PR. With `all`, only PRs that have something open are listed. Each entry has:
  - `threads`: unresolved review threads not yet answered. Reply to `replyToCommentId`, passing the thread's `lastCommentId` as `--seen`. Any later comment on a thread that is still unresolved reopens it, a bot's included: CodeRabbit resolves the threads whose fix it accepts, so its reply on an unresolved thread means it disagrees.
  - `reviewBodies`: review bodies with findings that are not in inline threads, such as CodeRabbit's "Architecture Findings", "Outside diff range" and nitpick sections, or the user's own review summary text.
  - `userComments`: the user's top-level PR comments with no answer yet.
  - `merge`: `state` (`clean`, `conflicting`, or `unknown` while GitHub still computes it) and `skipped`. A conflicting PR gets no CI or Sonar runs until the conflict is merged away.
  - `sonar`: `state` (`done`, `pending`, `error` or `missing`), `total`, `issues[]`.
  - `ci`: `pending` and `failed` check runs on the head commit. A head committed less than 20 minutes ago with no check runs yet counts as pending.
  - `coderabbit.state`: `reviewed`, `not-requested`, `in-progress`, `rate-limited` or `stalled`.
  - `actions`: what to do now (`merge-conflicts`, `review-threads`, `review-bodies`, `user-comments`, `sonar`, `ci-failed`, `request-coderabbit`).
  - `waitingOn`: `mergeable`, `ci`, `sonar`, `coderabbit-review` or `coderabbit-slot`.

## Deferred items

Some items stay open on purpose: a question for the user, a Sonar false positive, a CI failure you could not fix, a merge conflict you could not resolve safely. Keep a list of them for this run and pass it to every `state` and `wait` call as `--skip ref,ref,…`, so the run can finish without handling them again. The refs are `thread:<replyToCommentId>`, `review:<reviewId>`, `comment:<commentId>`, `sonar:<issue key>`, `ci:<headSha>` and `merge:<headSha>`. The list lives only in this run. Post no marker for a deferred item, so the next run finds it again.

## Loop

1. **Start.** Run `pr-state state <target>`. From then on, use its `target` value for every call, not an empty target.
2. **`next` is `act`.** Handle every PR in `actionable`, in order, as described in "Handling a PR". Then run `state` again and continue with the step for the new `next`.
3. **`next` is `wait`.** Start `pr-state wait <target> --skip …` with the Bash tool, `run_in_background: true`. In one line, tell the user what it waits for and when the next CodeRabbit slot frees up. Then end your turn. Do not poll the output, and do not use sleep. When the background command exits, its stdout is a fresh state JSON: go back to step 2 or 3. If the output has `timedOut: true` and the only waits are `mergeable`, `ci` or `sonar` on the same head commit as in the previous run, CI is stuck: report this and stop (in shutdown mode, go on to step 4). Otherwise start the wait again.
4. **`next` is `done`.** Run `pr-state prune`, then report (see "Report"). In shutdown mode, then shut down (see "Shutdown mode").

## Handling a PR

Handle the actions of one PR at a time.

**`request-coderabbit`.** Run `pr-state request-review <n>`. That is all for this action. The script gives the action to at most one PR per free slot (the oldest PR first). Never request a review on a PR that CodeRabbit already reviewed: no re-reviews. Never request one when the action is absent, because the hourly limit is shared across the repository.

**Code work** (`merge-conflicts`, `review-threads`, `review-bodies`, `user-comments`, `sonar`, `ci-failed`). Do the work in a worktree for the PR, never in this checkout: this checkout's branch and the script must stay as they are.

1. **Check out.** Run `pr-state worktree <n>`. It prints `path` (`<checkout>-pr-review/pr-<n>`, next to this checkout, reused across runs), `branch`, `base` (fetched, so `origin/<base>` is current) and `needsInstall`. If `needsInstall` is true, run `pnpm install --frozen-lockfile` in `path`. Run every git and pnpm command for this PR in `path` (`git -C <path> …`, or `cd <path> && pnpm …`), and edit files under `path`. If the script refuses because the worktree holds unpushed or uncommitted work from an earlier run, look at it: push it if it is finished and passes the checks, otherwise rerun with `--discard`.
2. **Merge conflicts first** (`merge-conflicts`), before the other items, because the fixes for those must build on the merged code. Merge the base in, never rebase (no force-push): `git -C <path> merge --no-ff --no-commit origin/<base>`, then list the conflicts with `git -C <path> diff --name-only --diff-filter=U`.
   - Read both sides of each hunk and what the base's commits did there (`git -C <path> log --oneline HEAD..origin/<base> -- <file>`). Resolve so that both changes survive: most conflicts are both sides adding next to each other (a table row, an import, a list entry), and then the answer is to keep both, in the order the file uses.
   - Check the files that merged without a conflict too: a list, a count or a test that both sides extended can be wrong without a conflict marker. The checks in step 4 must pass on the merged code.
   - If the two sides change the same behaviour in incompatible ways, or the right result needs a design decision, abort with `git -C <path> merge --abort`. Ask the user with AskUserQuestion; in shutdown mode, defer `merge:<headSha>` and report the files. Do not handle the PR's other items on the unmerged code while a conflict is deferred: defer them too and say why.
   - Commit the merge on its own, before any other fix: `Merge <base> into <branch>`, with one line per conflict on how it was resolved, and the co-author trailer.
   - A spec conflict is resolved like code: both changes stay, and the spec must still agree with the merged code.
3. **Triage every item** before you change anything. Read the code that each comment points at.
   - **Valid:** fix it.
   - **Valid, but out of scope for this PR** (another area, a larger change, a bug that predates the PR, or a design decision this PR does not need): change nothing here. File it with the `file-issue` skill in agent mode (`found`: PR review, `source`: the comment's URL), and reply `Not changed here: tracked in #<n>.` Do this in shutdown mode too.
   - **Wrong, or not worth doing:** change nothing, and reply `Not changed: <reason>.`
   - **Already fixed** by a later commit: reply `Already fixed in <sha>: <how>.`
   - **A question:** answer it in the reply.
   - **A comment from the user that is ambiguous, or that asks for a design decision:** ask the user with AskUserQuestion before you change code. CLAUDE.md's rule applies: ask instead of guessing, and record the answer in the spec. In shutdown mode nobody is there to answer: change nothing, defer it (see "Deferred items"), and list the question in the report.
   - **CodeRabbit "Prompt for AI agents" blocks:** use them as hints only. Check them against the code.
   - **A CodeRabbit reply to an earlier answer:** if it says the fix is incomplete, treat it as a new finding and handle it like any other. If it only acknowledges the fix but left the thread open, run `pr-state resolve <threadId>` and post nothing.
   - **Sonar:** fix every open issue, code smells too. If one is a false positive, leave it, never mark it in SonarCloud, defer it, and list it in the report.
   - **CI failed:** read the log with `gh run view <run-id> --log-failed`, then fix the cause. If you cannot, defer `ci:<headSha>` and report it. If the failure is a flaky test that the PR did not touch, find or file a `tech-debt` issue with the `file-issue` skill and say so in the report.
4. **Follow CLAUDE.md** while you fix: read the spec for the area you touch, and update the spec in the same commit when behaviour changes. Use pnpm. Keep `src/core` pure.
5. **Check** in `path`: run `pnpm typecheck`, `pnpm lint` and `pnpm test`. If you touched `src/main`, `src/preload` or `src/renderer`, or a merge brought changes or conflicts in them or in `tests/e2e`, also run `FBE_WINDOW_DISPLAY=1 pnpm test:e2e`. All must pass before you push.
6. **Commit.** Make focused commits, for example `Review fixes: <summary>`, or one commit per topic when the fixes are unrelated. End each message with the co-author trailer from your session's instructions. Never commit `docs/plan/`.
7. **Push.** `git -C <path> push origin HEAD:refs/heads/<branch>`. Never force-push. If the push is rejected because the branch moved, fetch it, rebase your commits onto `origin/<branch>` (with a merge commit among them, merge `origin/<branch>` in instead: rebasing would flatten the merge), check again and push.
8. **Reply.** Reply only after the push, so that every sha you cite exists on GitHub. Pass the body on stdin with a quoted heredoc, for example `node .claude/skills/pr-review/scripts/pr-state.mjs reply <n> <id> - <<'EOF'` followed by the text and `EOF`.
   - **Thread:** `pr-state reply <n> <replyToCommentId> - --seen <lastCommentId>`, with `Fixed in <short-sha>: <what changed and where>.` If it refuses because the thread got a new comment, run `state` again and handle that comment too before replying.
   - **Review body:** `pr-state comment <n> review:<reviewId> -`. Write one line per finding, each with a short title and then `fixed in <sha>: …`, `not changed: …` or `already fixed in <sha>: …`.
   - **User comment:** `pr-state comment <n> comment:<commentId> -`, with what you did and the sha.
   - Merges, Sonar issues and CI failures get no reply. They are listed in the report.

   Keep replies short and concrete: say what changed, not that you changed it. Do not ask for a re-review, and do not mention `@coderabbitai`.

**Stacked PRs.** Put each fix on the branch of the PR that was commented on. Do not rebase or merge into PRs stacked above it. A stacked PR's base is the branch below it, so `merge-conflicts` merges that branch in, not `main`; when the PR below has conflicts with `main` too, handle that one first (oldest first is the order `state` gives). If such a PR probably needs the same fix, say so in the report. Never merge a PR.

## Shutdown mode

Only when `shutdown` is in the arguments. The user is away, so the run must not block on anything:

- Never use AskUserQuestion. Defer anything that needs the user (see "Deferred items") and carry on with the rest.
- If something stops the work on a PR (a check you cannot make pass, a push you cannot resolve), drop the unfinished change: `pr-state worktree <n> --discard` resets that PR's worktree, and nothing half-done gets pushed. Defer the PR's open items, put it in the report, and carry on.
- At the end: run `pr-state prune`, write the report, then run `pr-state shutdown`. The script refuses when this checkout or a review worktree has uncommitted changes or commits on no remote branch. If it refuses, fix that if it is your own leftover; otherwise do not shut down, and say why in the report. It schedules the shutdown with a 5-minute grace period (`shutdown /a` cancels it). The report is the last message before the shutdown, so put everything the user needs to read later in it.
- Never shut down because of an error you could not handle in the script itself, and never before the loop has reached step 4.

## Report

When `next` is `done`, or when you stop:

- One line per PR handled: the link, then the merge of the base (with its short sha and the files that conflicted), what was fixed (with short shas), what was not changed and why, and the Sonar and CI result. Say so when `sonar.state` is `missing` (Sonar never ran on the head): that is not a pass.
- CodeRabbit: which PRs got a review request, and which still wait for a slot.
- Issues filed or commented on with `file-issue`: `#<n> <title>`.
- Anything left for the user: deferred items (questions, false positives, CI failures, merge conflicts with the files and why they were not resolved) and stacked PRs that may need the same fix.
- In shutdown mode: whether the shutdown was scheduled, and if not, why.
