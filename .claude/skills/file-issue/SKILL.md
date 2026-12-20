---
name: file-issue
description: File a GitHub issue for a gap, bug, tech debt, a question to check in game, or a feature idea in this repo, using the repo's issue forms. Use it on your own, without asking, whenever you find something during development or PR review that the current change will not fix, instead of writing it in docs/plan or leaving a TODO. The user can also run it as /file-issue with a description: it then asks follow-up questions, analyses the code and spec, and files the issue.
argument-hint: "[what you found, or a link to a review comment]"
allowed-tools: Bash(node .claude/skills/file-issue/scripts/issues.mjs:*), Bash(gh issue comment:*)
---

# File an issue

Arguments: `$ARGUMENTS`.

Gaps, follow-ups and deferred review findings are tracked as GitHub issues, not in `docs/plan/`. This skill turns one finding into one issue with the standard layout of the forms in `.github/ISSUE_TEMPLATE/`.

Everything goes through one script. Run it with the Bash tool from the checkout root, **always as `node .claude/skills/file-issue/scripts/issues.mjs …`**, with no `cd` or variable before it (the skill's permission covers only that prefix). Below, `issues` stands for that command.

```sh
issues forms                       # JSON: each type's labels and fields (id, label, required, options)
issues search <words...>           # open and closed issues that match, to find duplicates
issues create <type> --title "<title>" [--label <name>]... [--dry-run] <<'EOF'
{ "summary": "...", "area": "editor", "found": "Development", ... }
EOF
issues labels                      # creates missing type and area labels (create does this too)
```

`create` reads the field values as a JSON object on stdin, keyed by field id. It refuses unknown fields and missing required ones, matches dropdowns (`area` takes the key before the colon, such as `editor`), adds the form's type label and the `area: <key>` label, and prints `{ number, url }`. Use `--dry-run` to see the rendered body without filing.

## Mode

- **Manual mode:** the user typed `/file-issue`. They are here and want help writing a good issue: ask follow-up questions (step 3).
- **Agent mode:** you invoked the skill yourself while doing other work, or another skill (such as pr-review) told you to. Never ask questions: the user may be away, and the finding must not block the current task. File the issue with what you know, then go back to your task.

Filing an issue in agent mode needs no confirmation: CLAUDE.md allows it. The user sees the list of filed issues in your final message.

## When to file

File an issue when you find, and **will not fix in the current change**:

- a behaviour that is missing or incomplete compared with the spec, including a "Not yet" item you add to a spec (`gap`);
- a bug, including one that predates your change (`bug`);
- a shortcut, a flaky test, slow code, missing tests, a hand-tuned value that should come from the dump (`tech-debt`);
- a game behaviour or blueprint format that needs checking in Factorio, or a game export we lack (`verify-in-game`);
- a new capability the user asked about, or that clearly fits, but that no spec covers yet (`feature`);
- a valid review finding that is out of scope for the PR under review.

Do not file:

- what you are fixing in this change, or will fix before the PR is merged;
- a question that blocks the current work: ask the user instead (in shutdown mode of pr-review, defer it as that skill says);
- a finding you judged wrong or not worth doing: say so where you found it;
- style nits.

One issue per finding. Split a finding that would need several unrelated PRs; group small related items (for example several missing inspector settings of one entity) when one PR would fix them all.

## Steps

1. **Type.** Pick the type from the list above. Run `issues forms` the first time in a session to see each type's fields.
2. **Duplicates.** Run `issues search` with two or three short queries (the key term, the code identifier, the entity name).
   - An open issue covers it: do not file. If you have something new (a reproduction, another affected place, a link), add it with `gh issue comment <n> --body-file -`, starting with `More from <PR link or "development of <branch>">:`. Use that issue's number from here on.
   - A closed issue covers it and the problem is back: file a new issue and write `Earlier: #<n>` in `where`.
3. **Manual mode only: ask.** Read what the user gave you, then the code and spec it touches (step 4) so you ask about what you cannot find out yourself. Ask up to four questions in one AskUserQuestion call, only about what is missing or unclear, such as:
   - the type, when it could be a bug or a gap;
   - steps to reproduce and the expected result, for a bug;
   - what "done" means, when the scope is open (for example which settings or entities it covers);
   - whether it is a design decision they want to make now (record the answer in the issue).
   Do not ask about anything you can read in the code, the spec or git history. Then file the issue without asking for a final OK.
4. **Research.** Read the spec section for the area (CLAUDE.md lists them) and the code involved, so the issue is concrete:
   - point at code as `src/path/file.ts` with a function or symbol name (line numbers drift; add them only next to a permalink);
   - link spec sections as `docs/spec/05-editing.md § Inspector`;
   - for a bug, find a reproduction. If you can, name the failing case or write the test that would fail.
5. **Write.**
   - **Title:** under 70 characters, specific, no type prefix (labels carry the type). Say what is wrong or missing: "Inspector cannot edit storage chest filters", not "Inspector improvements".
   - **summary:** one or two plain sentences. Each field answers its own heading; leave optional fields out when you have nothing useful for them.
   - **done:** a short checklist (`- [ ] …`) that someone else can verify: tests, spec updates, a corpus string.
   - **found:** `Development`, `PR review`, `Testing`, `Using the app` or `Playing the game`. **source:** the PR, review comment or commit URL where it came up, when there is one.
   - Write like the specs: short, plain sentences.
6. **File.** Run `issues create <type> --title "…"` with the JSON on stdin in a quoted heredoc (`<<'EOF'`). Escape newlines in JSON strings as `\n`. If it fails on a field, fix the JSON and run it again.
7. **Link back.**
   - **Review finding:** reply in the thread or review body (through pr-review's script when you are in that skill) with `Not changed here: tracked in #<n>.`
   - **Spec "Not yet" item:** add ` (#<n>)` to the item in the same change.
   - **Open PR for the current work:** list the issue under a `Follow-ups` heading in the PR description.
   - Never add the issue to `docs/plan/`.
8. **Report.** In your final message to the user, list each issue filed or commented on: `#<n> <title> (<type>, <area>)`, and in manual mode the link.

## Safety

The repository is public. Never put in an issue: secrets or tokens, the user's local paths (`C:\Users\…`) or user name, content of Factorio files (sprites, the data dump, locale text), Claude credentials, or a blueprint string the user has not said can be shared.
