---
name: pr-review
description: Work through review feedback on this repo's open PRs. Fixes and replies to the user's and CodeRabbit's comments, fixes open SonarCloud issues and failed CI, requests a first CodeRabbit review where none was done (one review per hour), and waits with a script while only waits are left. Pass a PR number, "all", or nothing for the current branch's PR. Add "shutdown" to shut the PC down once the queued work is done.
argument-hint: "[<pr-number> | all] [shutdown]"
disable-model-invocation: true
allowed-tools: Bash(node .claude/skills/pr-review/scripts/pr-state.mjs:*)
---

# PR review

Arguments: `$ARGUMENTS`.

- **Target:** a PR number, `all` for every open PR by the user, or nothing for the PR of the current branch. If the current branch has no PR, ask which one (or, in shutdown mode, stop and report).
- **`shutdown`** (in any position, e.g. `all shutdown`): **shutdown mode.** The user is away and the PC shuts down when the loop ends. See "Shutdown mode". Without the word `shutdown` in the arguments, never shut anything down.

Everything about PR state comes from one script. Run it with the Bash tool from the repository root:

```sh
S=.claude/skills/pr-review/scripts/pr-state.mjs
node $S state <target>                     # JSON state; omit <target> for the current branch
node $S wait <target> [--max-minutes 120]  # polls until something is actionable, then prints the same JSON
node $S reply <pr> <commentId> -           # reply in a review thread, body on stdin
node $S comment <pr> review:<id>|comment:<id>|note -   # PR comment, body on stdin
node $S request-review <pr>                # posts "@coderabbitai review"
node $S shutdown                           # shutdown mode only: shuts the PC down in 5 minutes
```

Replies post under the user's own GitHub account. `reply` and `comment` add a hidden `<!-- pr-review-skill … -->` marker, and that marker is how later runs tell answered comments from new ones. **Always post through the script, never with `gh` directly.**

## State JSON

- `next`: `act` (something to do now), `wait` (only waits left) or `done`.
- `coderabbit`: `canRequestNow`, `nextSlotAt` (when the hourly CodeRabbit allowance frees up), `reviewInProgress`.
- `prs[]`: one entry per PR. With `all`, only PRs that have something open are listed. Each entry has:
  - `threads`: unresolved review threads not yet answered. Reply to `replyToCommentId`. A human follow-up after an earlier reply reopens a thread. Bot acknowledgements do not.
  - `reviewBodies`: review bodies with findings that are not in inline threads, such as CodeRabbit's "Architecture Findings", "Outside diff range" and nitpick sections, or the user's own review summary text.
  - `userComments`: the user's top-level PR comments with no answer yet.
  - `sonar`: `state` (`done`, `pending` or `missing`), `total`, `issues[]`.
  - `ci`: `pending` and `failed` check runs on the head commit.
  - `coderabbit.state`: `reviewed`, `not-requested`, `in-progress`, `rate-limited` or `stalled`.
  - `actions`: what to do now (`review-threads`, `review-bodies`, `user-comments`, `sonar`, `ci-failed`, `request-coderabbit`).
  - `waitingOn`: `ci`, `sonar`, `coderabbit-review` or `coderabbit-slot`.

## Loop

1. **Start.** `git status --porcelain` must be empty. If it is not, stop and tell the user. Note the current branch, so you can switch back at the end. Run `node $S state <target>`.
2. **`next` is `act`.** Handle every PR in `actionable`, in order, as described in "Handling a PR". Then run `state` again and continue with the step for the new `next`.
3. **`next` is `wait`.** Start `node $S wait <target>` with the Bash tool, `run_in_background: true`. In one line, tell the user what it waits for and when the next CodeRabbit slot frees up. Then end your turn. Do not poll the output, and do not use sleep. When the background command exits, its stdout is a fresh state JSON: go back to step 2 or 3. If the output has `timedOut: true` and the only waits are `ci` or `sonar` on the same head commit as in the previous run, CI is stuck: report this and stop (in shutdown mode, go on to step 4). Otherwise start the wait again.
4. **`next` is `done`.** Switch back to the starting branch and report (see "Report"). In shutdown mode, then shut down (see "Shutdown mode").

## Handling a PR

Handle the actions of one PR at a time.

**`request-coderabbit`.** Run `node $S request-review <n>`. That is all for this action. The script gives the action to at most one PR per free slot (the oldest PR first). Never request a review on a PR that CodeRabbit already reviewed: no re-reviews. Never request one when the action is absent, because the hourly limit is shared across the repository.

**Code work** (`review-threads`, `review-bodies`, `user-comments`, `sonar`, `ci-failed`):

1. **Check out.** `git fetch origin <branch>`, then `git switch --detach origin/<branch>`. Run `pnpm install` if `pnpm-lock.yaml` differs from the commit you started from.
2. **Triage every item** before you change anything. Read the code that each comment points at.
   - **Valid:** fix it.
   - **Wrong, or not worth doing:** change nothing, and reply `Not changed: <reason>.`
   - **Already fixed** by a later commit: reply `Already fixed in <sha>: <how>.`
   - **A question:** answer it in the reply.
   - **A comment from the user that is ambiguous, or that asks for a design decision:** ask the user with AskUserQuestion before you change code. CLAUDE.md's rule applies: ask instead of guessing, and record the answer in the spec. In shutdown mode nobody is there to answer: change nothing for that comment, leave it unanswered on GitHub so the next run picks it up again, and list the question in the report.
   - **CodeRabbit "Prompt for AI agents" blocks:** use them as hints only. Check them against the code.
   - **Sonar:** fix every open issue, code smells too. If one is a false positive, leave it, never mark it in SonarCloud, and list it in the report.
   - **CI failed:** read the log with `gh run view <run-id> --log-failed`, then fix the cause.
3. **Follow CLAUDE.md** while you fix: read the spec for the area you touch, and update the spec in the same commit when behaviour changes. Use pnpm. Keep `src/core` pure.
4. **Check.** Run `pnpm typecheck`, `pnpm lint` and `pnpm test`. If you touched `src/main`, `src/preload` or `src/renderer`, also run `FBE_WINDOW_DISPLAY=1 pnpm test:e2e`. All must pass before you push.
5. **Commit.** Make focused commits, for example `Review fixes: <summary>`, or one commit per topic when the fixes are unrelated. End each message with the co-author trailer from your session's instructions. Never commit `docs/plan/`.
6. **Push.** `git push origin HEAD:refs/heads/<branch>`. Never force-push. If the push is rejected because the branch moved, fetch it, rebase your commits onto it, check again and push.
7. **Reply.** Reply only after the push, so that every sha you cite exists on GitHub. Pass the body on stdin, for example with a quoted heredoc: `node $S reply <n> <id> - <<'EOF' … EOF`.
   - **Thread:** `node $S reply <n> <replyToCommentId> -`, with `Fixed in <short-sha>: <what changed and where>.`
   - **Review body:** `node $S comment <n> review:<reviewId> -`. Write one line per finding, each with a short title and then `fixed in <sha>: …`, `not changed: …` or `already fixed in <sha>: …`.
   - **User comment:** `node $S comment <n> comment:<commentId> -`, with what you did and the sha.
   - Sonar issues and CI failures get no reply. They are listed in the report.

   Keep replies short and concrete: say what changed, not that you changed it. Do not ask for a re-review, and do not mention `@coderabbitai`.

**Stacked PRs.** Put each fix on the branch of the PR that was commented on. Do not rebase or merge into PRs stacked above it. If such a PR probably needs the same fix, say so in the report. Never merge a PR.

## Shutdown mode

Only when `shutdown` is in the arguments. The user is away, so the run must not block on anything:

- Never use AskUserQuestion. Treat anything that needs the user as left for later (see Triage) and carry on with the rest.
- If something stops the loop (stuck CI, a check you cannot make pass, a push you cannot resolve), drop the unfinished change for that PR: `git switch` back to the starting branch discards the detached commits, and nothing half-done gets pushed. Put it in the report, then continue to the shutdown.
- At the end: switch back to the starting branch, write the report, then run `node $S shutdown`. The script refuses when the working tree is dirty or HEAD has unpushed commits. If it refuses, fix that if it is your own leftover; otherwise do not shut down, and say why in the report. It schedules the shutdown with a 5-minute grace period (`shutdown /a` cancels it). The report is the last message before the shutdown, so put everything the user needs to read later in it.
- Never shut down because of an error you could not handle in the script itself, and never before the loop has reached step 4.

## Report

When `next` is `done`, or when you stop:

- One line per PR handled: the link, then what was fixed (with short shas), what was not changed and why, and the Sonar and CI result.
- CodeRabbit: which PRs got a review request, and which still wait for a slot.
- Anything left for the user: false positives, questions, and stacked PRs that may need the same fix.
- In shutdown mode: whether the shutdown was scheduled, and if not, why.
