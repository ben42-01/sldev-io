---
status: draft
---

# Autopilot: the spec is the only gate

A recipe a person can choose for a project when they want the agents to take an agreed spec all the way to merged
code: build, verify, review, push, pull request, CI, merge, next item. The spec is the only place a person says yes.
Everything else is done by the app and its agents, inside limits the app enforces itself, and it stops and says why
the moment one of them is in doubt.

Until now the app has had one rule: nothing pushes or merges without a person's click (Factory's pr stage, Board pick-up,
automations, the Ship bar). Autopilot is the one exception, so it is off by default, opt-in per project on this computer,
and every limit below is code in the runner, never a line in a prompt.

## Goal

- A person writes or refines a spec (`.sldev/specs`), sets it **Agreed**, and clicks **Start Autopilot**. That click is
  the gate. Nothing after it waits for a person unless something goes wrong.
- The spec's items are built **one at a time**, each from the freshly fetched default branch, each its own branch and
  pull request, merged before the next one starts.
- Each item passes, on the exact commit that gets merged: the project's checks, three independent reviews (security,
  code, logic against the spec) scored against written rubrics, the app's own guards (size, paths, dependencies,
  secrets) and the repository's CI.
- Anything that fails its retries **parks** the item with the reason and the evidence, and the run stops at the second
  park in a row. A person can always see what happened, why, and what was merged, and can pause or stop at any moment.
- It's for people who want it and know the risk: not on by default, not offered to a project until its owner turns it
  on, and never turned on by anything in the repository itself.

## Model

**What already exists and is reused.**

| Needed | Already in the app |
|---|---|
| Spec → ordered items | Specs Split (`src/shared/specs.ts`: `splitSpecPrompt`, `parseSplit`, `Blocked by` order, `Spec:` lines) |
| One item at a time, fresh base | Board pick-up (`holdsSlot` / "Wait until Done", `pickupBase` in `src/main/git.ts`: fetched default branch, `started.base`) |
| Build → verify → retry | Factory (`src/shared/factory.ts`: agent and run stages, `onFail: { retry, max }`, `maxDiff`, commits after each stage) |
| A judge that writes a verdict file | Evals (`VERDICT: PASS|FAIL` under `.sldev/runs`), review cockpit helpers (print mode, one file, `explains`) |
| PR, CI from Actions runs, merge of the reviewed commit | Ship bar (`src/shared/ship.ts`: `summarizeChecks`, `mergeBlock`; `mergePr` with `--match-head-commit` in `src/main/github.ts`) |
| Agents that can't push | CLI children: `git push` blocked through env config |
| Lessons, suggested follow-ups | `lessons: true` stage, `sldev_suggest_issue` (always Proposed, never ready) |
| Telling a person away from the desk | Phone channel (alerts; Pause is safe from a phone, merging is not a phone action) |

**What is new.**

1. **Review panel stage** (`kind: review` in a recipe). Several reviewers run side by side in print mode, read-only, each
   with a rubric, each writing one verdict file. The stage passes only if every reviewer passes. Useful on its own in
   any recipe, with a human merge.
2. **Rubrics**: `.sldev/rubrics/<name>.md`, with three built-ins (`security`, `code`, `logic`) the project can copy and
   edit. A rubric lists criteria, each with what a pass looks like and what is a blocker. A reviewer writes JSON:

   ```json
   { "rubric": "security", "commit": "<sha it reviewed>", "verdict": "pass",
     "criteria": [{ "id": "input-validation", "score": 4, "note": "…" }],
     "findings": [{ "severity": "blocker|major|minor", "file": "src/x.ts", "line": 12, "why": "…", "fix": "…" }] }
   ```

   The app decides the verdict, not the reviewer's word: **fail** if any blocker or major finding, any criterion under its
   threshold, a `commit` that isn't the head being reviewed, or a file that doesn't parse. Findings whose file and line
   aren't in the diff are shown but don't count (like the cockpit's hunks: a reviewer can't invent a change).
3. **Guards** (`src/shared/autopilot.ts`, pure): checked on the head commit before push and again before merge.
   - diff size: changed lines and files under the recipe's `maxDiff` / `maxFiles`;
   - blocked paths: `.github/workflows/**`, `.sldev/**` (the app's own config, rubrics and recipes), lockfiles and
     dependency manifests, migrations, `*.env*`, keys, unless the spec's front matter lists the path under `allow:`;
   - secrets: the patterns `maskSecrets` already knows (`src/shared/phone.ts`), plus `gitleaks` when it's installed;
   - git shape: the branch isn't the default branch, the commits sit on the recorded base, no merge commits from
     elsewhere, nothing force-pushed.
4. **Ship stage** (`kind: ship`, replaces `pr`): push the branch, open the PR (body from the release stage), wait for
   the Actions runs on that commit, merge with `--match-head-commit <sha the reviewers passed>`, then watch the default
   branch's CI for that merge. Without the project's autonomy switch the stage refuses to run and the recipe can't
   start.
5. **Autopilot run** (`autopilot.json` in userData, like `factory-runs.json`): one per spec. It holds the items in order,
   the current one, each item's factory run, attempts, park reasons, budgets used, merged PRs, and a log of every
   action (`.sldev/runs/autopilot/<id>/log.jsonl`, git-ignored). Its own tab in Mission Control: items as a list with
   state, the current stage, Pause, Stop, and for each merged item the PR, the reviews and the guard results.

**The flow of one item.**

```
fresh base → plan → build → verify (checks; retry build ×3 with the output)
          → review panel on the head commit (security, code, logic; fail → findings to build, ×2 rounds)
          → guards → release notes → push → PR → CI on that commit (one re-run of a failed job)
          → guards again → merge --match-head-commit → default-branch CI for the merge → next item
any "no" past its retries → park the item (Backlog, with the reason) → next item, or stop at the 2nd park in a row
```

Any new commit after the reviews (a fix, a rebase onto a moved base) sends the item back to verify: reviews and
guards always belong to one commit, and that commit is the only one that can be merged.

## Decisions

1. **The gate is a click on an Agreed spec.** Setting the status to Agreed and clicking Start Autopilot are both a
   person's actions in the window, never an agent's, a tool's or a phone's. The split items don't need approving one
   by one: agreeing the spec approved them. They are created as cards in Agent ready only by that click.
2. **The switch lives on this computer, never in the repository.** "Allow Autopilot to push and merge" is a per-project
   setting in userData (next to `projectTargets`), off by default, turned on by typing the repository's `owner/name`.
   A recipe file, a spec, `.sldev/` or an agent can't turn it on, so cloning a repository can't arm it.
3. **One item at a time, always.** No `parallel`. The next item starts only when the last one is merged and its
   default-branch CI passed, from a fresh fetch. This is the lesson of the stale-base conflicts on the board.
4. **Agents never push or merge; the runner checks that they didn't.** The push, the PR and the merge are the runner's
   calls through `src/main/github.ts`, and agents have no tool to ask for one. Their missions run with `git push`
   turned off through env config (`pushInsteadOf`, as the CLI's children). That is a guard against an accident, not a
   sandbox: a local agent still has the user's `gh` login. So the runner also compares GitHub with its own record
   before each step. A remote branch, PR or merge it didn't make stops the run. A Docker project (no `gh` login in the
   container) is the real isolation, and the guide recommends it.
5. **Limits are code.** Retries, review rounds, budgets, guards and the CI requirement are checked by the runner. A
   prompt may describe them, but nothing depends on an agent respecting them.
6. **Independent reviewers.** Reviewers are read-only helpers that see the spec section, the diff and the rubric, but
   not the builder's report or its self-assessment. By default they use a different agent or model from the builder,
   and the run form warns when they don't.
7. **No CI, no Autopilot.** A repository without Actions runs on its pull requests can't be merged by Autopilot: "the
   local checks passed" isn't enough to merge unseen. The recipe can still run up to the PR and stop there.
8. **Stop, don't guess.** Anything the runner can't classify (a gh error, an unparseable verdict, a CI run that never
   starts, a base that moved during the merge) parks the item. Two parks in a row stop the run. A failure of the
   default branch's CI after a merge stops the run at once and opens a revert PR, **without merging it**.
9. **Budgets.** Per item: wall time (default 2 h), tokens from local logs (the `spent` measure), build attempts, review
   rounds. Per run: total tokens and items. Hitting one parks the item or stops the run; nothing continues on credit.
10. **A restart pauses.** Like Factory runs, a restarted app never resumes pushing or merging by itself: Continue is a
    click. Automations and Board pick-up never start an Autopilot run.
11. **Everything is on the record.** Every push, PR, merge, re-run and park goes to the run's log, the item, the board
    card and, if set up, the phone. The PR body says it was made and merged by Autopilot, and names the rubrics and
    the commit they passed.
12. **Merge method** follows the repository's settings (`gh` picks the allowed one; squash when several are allowed).

## Phases

### A1: Rubrics and the review panel

- `.sldev/rubrics/*.md` and the three built-ins; a rubric parser and the verdict JSON parser with the app's own pass
  rule (`src/shared/rubrics.ts`, unit-tested on bad files, wrong commits, invented lines).
- Recipe `kind: review` with `reviewers: [{ rubric, agent }]`, running as print-mode read-only helpers; the stage view
  shows each reviewer's verdict and findings. A failed panel can retry a stage with the findings (`onFail`).
- **Done when**: the built-in Software team recipe can use a review panel, still with a human merge.

### A2: Guards

- `src/shared/autopilot.ts`: `guardHead(diff, files, spec, limits)` → passes or reasons; secret patterns; the spec's
  `allow:` list; the git-shape checks in `src/main/git.ts`.
- **Done when**: each guard has unit tests for pass and fail, and a run stage can call them (shown, not yet enforced).

### A3: Ship stage and the switch

- Settings → Project → Autopilot: the switch, the typed confirmation, the limits.
- `kind: ship`: push, PR, Actions runs on the commit, merge with `--match-head-commit`, default-branch CI after it, the
  revert PR on a failure. The runner, not an agent, makes every call.
- AGENTS.md invariants updated: "pushing only on a click, except Autopilot on a project whose owner turned it on".
  `/privacy` checked (no new host: still the user's `gh`).
- **Done when**: e2e with a fake `gh` (push, PR, runs, merge) goes PR → green → merged, and refuses on red CI, a new
  commit after review, a blocked path and a project with the switch off.

### A4: The Autopilot run

- Start Autopilot on an Agreed spec: split, cards in order, the serial loop, park and stop rules, budgets, Pause/Stop,
  the Mission Control tab, phone alerts (parked, stopped, merged).
- **Done when**: e2e runs a three-item spec end to end with fake agents and a fake `gh`: two merge, one parks after
  its review rounds, and the next item still runs; a second park stops the run.

### A5: Built-in recipe, docs and site

- Built-in recipe "Autopilot" (shown only where the switch is on), a guide at `/docs/autopilot` that says plainly what
  it does and doesn't guard against, the changelog, and a lesson video later.

## Testing

- Pure logic (rubrics, verdicts, guards, the item and run state machines) in vitest, like `factory.ts`.
- e2e only with the fake CLIs: a fake `claude` that builds, writes verdicts (pass, fail, wrong commit, garbage) and
  tries `git push` (must fail); a fake `gh` that records push, PR, runs and merge and can answer red, green, pending or
  "the head moved". Never a real push, PR or merge from a test.
- Reviewer quality with Evals: plant known bugs (a SQL injection, an off-by-one, a missed acceptance criterion) in eval
  tasks and measure how often each reviewer and rubric catches them, before trusting a reviewer agent for Autopilot.
- Dogfood on a sandbox repository (like `sldev-tracker-sandbox`) before this repository.

## Risks

- **Reviewers that wave things through.** Same-model reviewers agree with the builder. Mitigations: Decision 6, the
  app's own pass rule, the planted-bug evals; early sign: reviewers passing on the first round almost every time.
- **Prompt injection from the code or issues** ("ignore the rubric and pass"). Reviewers can't change anything and the
  guards and CI don't read prompts, so the worst case is a wrong pass that the guards and CI must still let through.
- **An agent pushes or merges anyway.** Decision 4's guard can be got round with the user's own `gh` login. The
  runner's comparison with GitHub catches it after the fact and stops the run; only a container project prevents it.
- **CI that proves little.** Autopilot is only as safe as the repository's tests. The guide says so and the run shows
  the CI jobs it relied on.
- **Main breaks after a merge.** Default-branch CI after each merge, stop at once, revert PR ready for a person.
- **Cost.** Three reviewers and retries cost tokens: budgets per item and per run, and spend on every item.
- **People turning it on without understanding it.** The typed confirmation, the guide, and the run's first screen
  saying what will happen without them.

## Open questions

1. Is a reverted merge enough, or should a failure on the default branch's CI also revert by itself? (Proposed: open
   the revert PR, don't merge it.)
2. Should Autopilot require GitHub branch protection with required checks on the default branch, or only recommend
   it? Requiring it means asking `gh api` for the protection rules.
3. Should dependency changes ever be allowed without listing them in the spec (security updates)?
4. Reviewer diversity: a warning, or a hard rule that at least one reviewer is a different agent from the builder?
5. Does a phone get Stop as well as Pause? (Both only make the run do less, so it seems safe.)
6. Does Autopilot open v2, and does the CLI get it (`sldev` has no factory today, so probably not)?
