---
status: draft
---

# Autopilot: from an agreed spec to merged code, on its own

A person agrees a spec. Autopilot plans it, builds it, proves it, reviews it, pushes it, merges it, watches the default
branch, repairs what it broke, and goes on to the next item until the spec is done. Nobody has to be at the computer.
It never waits for an answer: every item ends **merged** or **parked with the reason**, and every run ends with a report.

Until now the app has had one rule: nothing pushes or merges without a person's click (Factory's pr stage, Board pick-up,
automations, the Ship bar). Autopilot is the one exception, so it is off by default, opt-in per project on this computer,
and every limit below is code in the runner, never a line in a prompt.

The hard part is not writing the code, it is knowing that it's right with nobody reading it. So most of this spec is
about proof: checks the builder never sees, tests it can't weaken, reviewers it can't persuade, and one record per
merge that says why it was allowed.

## Goal

- **One gate.** On a project where Autopilot is on, a person sets a spec to **Agreed** with **Agree and run**. That is the
  only yes. Agreed specs queue up, and the next one starts when the last one is done.
- **It keeps going.** A failed check, a bad review, an agent at its usage limit, a flaky CI job, a base that moved, a
  closed window and a restarted computer are all things the run handles, not things it stops for.
- **It proves each merge.** The exact commit that is merged passed the project's checks, hidden checks written from the
  spec, independent reviews against rubrics, the app's guards and the repository's CI.
- **It cleans up after itself.** If a merge breaks the default branch, Autopilot reverts it and tries that item once more.
- **It stops for few reasons**, all listed below (Hard stops), and a person can pause or stop it at any moment, also from
  the phone.
- It is for people who want it and know the risk: never on by default, and never turned on by anything in a repository.

Not in this spec: releases and deployments, deciding what to build, several projects sharing one queue. A project that
deploys on every push to its default branch does deploy when Autopilot merges, and the switch says so (Decision 2).

## Model

**What it joins together.** Most stages exist and need a person between them today; Autopilot is what connects them.

| Step | Already in the app | Missing |
|---|---|---|
| Spec → ordered items | Specs Split (`splitSpecPrompt`, `parseSplit`, `Blocked by` order, `Spec:` lines) | creating them without the click on Split |
| One item at a time, fresh base | Board pick-up (`holdsSlot`, `pickupBase`, `started.base`) | — |
| Build → verify → retry | Factory (`onFail: { retry, max }`, `maxDiff`, a commit after each stage) | recovery past the retries |
| Usage limit → next agent | Failover (`src/shared/failover.ts`, factory's continue automatically) | — |
| Judging | Evals (verdict file), review cockpit helpers | rubrics, a panel, the app's own pass rule |
| Spotting risky changes and weakened tests | Review flags (`FlagId` in `src/shared/review.ts`: `tests`, `suppressed`, `auth`, `money`, `migration`, `deps`, `ci`, `secret`) | shown only: nothing enforces them, and subtler weakening isn't seen |
| PR, CI, merge of the reviewed commit | Ship bar (`summarizeChecks`, `mergeBlock`, `mergePr` with `--match-head-commit`) | doing it without a click |
| Lessons for the next item | `lessons: true` stage, project memory | — |
| Telling a person | Phone channel | alerts for parked, reverted, done |

**The flow of one item.**

```
fresh base → plan → build → verify: the project's checks
          → hidden checks on the head commit
          → review panel on the head commit (security, code, logic)
          → guards → push → PR → CI on that commit
          → guards again → merge --match-head-commit → default-branch CI
          → green: evidence and lessons kept, next item
          → red: revert, then one more try
any "no" → the recovery ladder → park, and go on with the items that don't depend on it
```

Any new commit (a fix, an update to a moved base) sends the item back to verify. Checks, reviews and guards always belong
to one commit, and that commit is the only one that can be merged.

**New pieces.**

1. **Hidden checks.** Before anything is built, an agent that will not build writes executable checks from the spec's
   acceptance criteria.
   - They live in userData (`autopilot/<run>/checks/`), never in the repository, a worktree, a prompt or project memory.
   - Each one names the criterion it proves and whether it is *new behaviour* (must fail on the base commit) or *must not
     break* (must pass on it). A check that does otherwise proves nothing and is written again, once. Each runs twice, and
     one that gives two answers is dropped.
   - They run after the builder's process has exited, in a separate worktree of the head commit, removed afterwards.
   - The builder hears which criterion failed and what was expected and seen, never the check's code or name.
   - A criterion no check could be written for is marked **unproven**, in the PR and the report.
2. **Review panel** (`kind: review` in a recipe, useful in any recipe with a human merge). Reviewers run side by side in
   print mode, read-only, each with a rubric and one verdict file. All must pass.
3. **Rubrics**: `.sldev/rubrics/<name>.md`, with three built-ins (`security`, `code`, `logic`) a project can copy and edit.
   A reviewer writes JSON:

   ```json
   { "rubric": "security", "commit": "<sha it reviewed>", "verdict": "pass",
     "criteria": [{ "id": "input-validation", "score": 4, "note": "…" }],
     "findings": [{ "severity": "blocker|major|minor", "file": "src/x.ts", "line": 12, "why": "…", "fix": "…" }] }
   ```

   The app decides, not the reviewer's word: **fail** on any blocker or major finding, a criterion under its threshold, a
   `commit` that isn't the head, or a file that doesn't parse. Findings whose file and line aren't in the diff are shown
   but don't count.
4. **Guards** (`src/shared/autopilot.ts`, pure), on the head commit before the push and again before the merge:
   - **size**: changed lines and files under `maxDiff` / `maxFiles`;
   - **paths**: `.github/workflows/**`, `.sldev/**`, dependency manifests and lockfiles, migrations, `*.env*` and keys are
     blocked unless the spec's front matter lists them under `allow:`;
   - **tests**: what Review already flags (deleted test files, fewer test cases, `.skip` / `.only`), plus what it doesn't
     yet: expected-failure marks (`it.fails`, `it.todo`, `xfail`, `@Disabled`), assertions removed from a test that stays,
     lowered coverage thresholds, and changed test configuration;
   - **checks**: the project's check commands are read from the base commit, so a branch can't redefine "test";
   - **secrets**: `maskSecrets`' patterns, plus `gitleaks` when it is installed;
   - **git shape**: not the default branch, on the recorded base, no foreign merge commits, nothing force-pushed.
5. **Risk level**, from fixed rules over the review flags and size, never an agent's opinion. *High*: auth, money,
   migration, CI, dependencies, or a public signature changed. *Low*: only docs, or tests added. *Medium*: the rest.
   High risk gets a second logic reviewer on another agent, and is what the level "Merge low and medium" leaves to a person.
6. **Ship stage** (`kind: ship`, replaces `pr`): push, open the PR, wait for the Actions runs on that commit, merge with
   `--match-head-commit`, watch the default branch, revert if needed. Without the project's switch it refuses to run.
7. **Evidence** (`.sldev/runs/autopilot/<run>/<item>.json`, git-ignored, and a table in the PR body): the commit, the base,
   each check with its exit code, hidden checks per criterion, each reviewer with agent and scores, guards, risk level, CI
   runs, agents and models used, attempts, assumptions made, tokens and time.
8. **The run** (`autopilot.json` in userData, a log of every action beside the evidence) and its tab in Mission Control: the
   queue of specs, the items with their state, the current stage, Pause, Stop, and the evidence of each merged item.

**The recovery ladder.** Each rung is tried once an earlier one is used up, inside the item's budget:

1. **Fix it**: the same agent, with the output or findings (build ×3, review ×2, hidden checks ×2).
2. **Start over**: a clean worktree from a fresh base and another agent, told what was tried and why it failed.
3. **Make it smaller**: the item is split into at most three, within its own spec section. Never a second time.
4. **Park it** with the reason and the evidence. Items that depend on it wait; the others go on.

**When the spec doesn't say.** An agent with a question asks a read-only helper that knows only the spec and the code. If
the spec answers it, the answer cites the section. If not, the simplest option that is easy to undo is taken and recorded
as an **assumption** in the PR and the report. If no option is easy to undo (data is lost, a public format changes), the
item is parked.

**When the last item is merged.** All hidden checks run once more on the default branch, and the logic reviewer reads the
whole spec against it. Gaps become at most three more items, once. Then the report: what was merged, parked, reverted,
assumed and left unproven, and what it cost. The spec is offered as Done; only a person's click sets it.

**Hard stops.** These end the run at once and alert the phone:

- the default branch is red and the revert didn't fix it, or can't be merged;
- a commit on one of Autopilot's branches, or a merge of one of its PRs, that Autopilot didn't make (other people's pushes and
  merges are normal: the item is updated to the new base and proven again);
- two items parked in a row, or the run's budget used up;
- GitHub or the CI unreachable for an hour, or something the runner can't classify.

## Decisions

1. **The gate is Agree and run on a spec.** It is a person's click in the window, never an agent's, a tool's or a phone's.
   It approves the split items too. The hidden checks' criteria are listed next to the spec before it, to read or not.
2. **The switch lives on this computer, never in the repository.** A per-project setting in userData, off by default,
   turned on by typing the repository's `owner/name`. It names the workflows that run on a push to the default branch,
   because merging starts them. A recipe, a spec, `.sldev/` or an agent can't turn it on.
3. **Three levels**, set with the switch. *Open pull requests*: everything but the merge. *Merge low and medium risk*:
   high-risk PRs wait for a person while independent items go on. *Merge everything that passes*: truly autonomous. The
   switch recommends moving up after ten merged items without a revert, and doesn't enforce it.
4. **One item at a time per project, always.** The next starts once the last is merged and the default branch's CI passed,
   from a fresh fetch: parallel cards on stale bases conflicted four times on this app's own board. A high-risk PR waiting
   for a person doesn't hold the slot; the item is updated to the new base, and proven again, before it can be merged.
5. **Agents never push or merge.** Those are the runner's calls through `src/main/github.ts`. Missions run with `git push`
   turned off through env config, as the CLI's children do. That prevents an accident; it is not a sandbox, since a local
   agent has the user's `gh` login. So the runner compares GitHub with its own log before each step.
6. **Hidden means kept away, not locked away.** An agent on this computer could go looking in userData. A project that runs
   in a container can't reach it, and that is the setup the guide recommends for the top level. An agent whose terminal
   names the checks folder fails the item.
7. **A hidden check can be wrong, and the builder can't be the one to say so.** When the same check fails twice, a judge
   that is neither the builder nor the check's author reads the spec, the check and the diff. It can drop the check only by
   naming the spec section it contradicts. Dropped checks are in the evidence.
8. **Limits are code.** Retries, budgets, guards, risk and the CI requirement are checked by the runner. A prompt may
   describe them; nothing depends on an agent respecting them.
9. **Independent reviewers.** They see the spec section, the diff and the rubric, not the builder's report. At the top level
   at least one must be a different agent from the builder, or the run doesn't start.
10. **No CI, no merge.** Without Actions runs on its pull requests a project can only use the first level.
11. **Reverting is automatic, once per item.** When the default branch's CI fails on a merge and passed before it, the runner
    opens the revert PR, waits for its CI and merges it. The item goes to "Start over" with the failure. A second revert of
    the same item parks it. An item with a migration is never reverted automatically: that is a hard stop.
12. **Autopilot survives a closed window and a restart.** While a run is active, closing the window keeps the app in the
    tray and the computer awake. Every action is logged before it is done, with the commit it is for. After a restart the
    runner compares its log with git and GitHub: when they agree it continues from the last finished step, and when they
    don't it pauses and says what differs. This replaces "a restart pauses" for Autopilot only; Factory runs still pause.
13. **Budgets.** Per item: time (default 4 h), tokens from local logs, attempts. Per run: tokens, items, days. An item over
    its budget is parked; a run over its budget ends with its report. Nothing continues on credit.
14. **Everything is on the record**: the log, the evidence, the board card, the PR body, and the phone if it is set up.
15. **The phone can pause and stop, nothing more.** Both only make a run do less. Starting and resuming stay at the desk.
16. **Merge method** follows the repository's settings (squash when several are allowed). Branch protection is respected and
    never bypassed: a required human review means the project can only use the first level.

## Phases

Each phase is useful on its own with a human merge until A5, so the proof is tried for weeks before it is trusted.

### A1: Rubrics and the review panel

- The three rubrics, the rubric and verdict parsers and the pass rule (`src/shared/rubrics.ts`); `kind: review` with
  `reviewers: [{ rubric, agent }]`; `onFail` hands the findings to a stage.
- **Done when**: the Software team recipe can use a review panel, still with a human merge.

### A2: Guards, weakened tests and risk level

- `guardHead(…)` → passes or reasons; the new weakened-test rules in `src/shared/review.ts`, so Review shows them at once;
  the risk level, shown in Review and on the PR list; the spec's `allow:` list.
- **Done when**: each guard has tests for pass and fail, and Review shows the risk level with its reasons.

### A3: Hidden checks

- The checks' author, storage, the base-commit test, running them on a head commit, what the builder is told, the judge.
- **Done when**: a Factory stage can run them, and in an e2e a fake builder that hard-codes the visible test's answer passes
  the project's tests and fails here, with no trace of the check in its prompts, worktree or memory.

### A4: Evidence

- The evidence file and the PR table, for every Factory run that opens a PR.
- **Done when**: each line of the table can be traced to a file or a CI run of the same commit.

### A5: Ship stage and the switch

- Settings → Project → Autopilot: the switch, the level, the budgets. `kind: ship` with the revert.
- AGENTS.md: "pushing only on a click, except Autopilot on a project whose owner turned it on". `/privacy` checked (no new
  host: still the user's `gh`).
- **Done when**: e2e with a fake `gh` goes PR → green → merged and red default branch → reverted, and refuses on red CI, a
  commit after review, a blocked path, required human review and a project with the switch off.

### A6: The run

- Agree and run, the queue, the serial loop, the recovery ladder, questions and assumptions, hard stops, the last check
  against the spec, the report, the Mission Control tab, phone alerts with Pause and Stop.
- **Done when**: e2e runs a four-item spec with fake agents: one merges at once, one after "Start over", one is parked while
  an independent one still merges, and the report says all of it.

### A7: Unattended

- The tray and keeping the computer awake; the log written before each action; continuing after a restart.
- **Done when**: e2e kills the app before and after each of push, PR, merge and revert, and every restart ends in the same
  state as a run that was never killed: nothing done twice, nothing skipped.

### A8: Recipe, guide and proof

- The built-in recipe (shown only where the switch is on), `/docs/autopilot` saying plainly what it doesn't guard against,
  the changelog.
- **Done when**: Autopilot has built one real spec of this app in a sandbox repository at the top level, and the report has
  been read against the code by a person.

## Testing

- Pure logic (rubrics, guards, risk, ladder, item and run state machines, restart comparison) in vitest, like `factory.ts`.
- e2e only with fakes: a `claude` that builds, writes verdicts (pass, fail, wrong commit, garbage), weakens tests and tries
  `git push`; a `gh` that answers red, green, pending, unreachable or "the head moved". Never a real push, PR or merge.
- **Measure before trusting.** Evals with planted faults (SQL injection, an off-by-one, a missed criterion, a weakened test,
  a hard-coded answer) give each reviewer, rubric and check author a catch rate and a false-alarm rate. The switch shows the
  project's own numbers next to the top level.
- Dogfood on a sandbox repository before this one.

## Risks

- **Everything agrees and it is still wrong.** Builder, reviewers and hidden checks all read the same spec, and an unclear
  spec misleads them together. Refine must run before Agree and run, and assumptions are listed first in the report. Early
  sign: many assumptions, or panels that nearly always pass on the first round.
- **Prompt injection from code, issues or dependencies.** Reviewers can't change anything, and guards, risk and CI don't read
  prompts. The worst case is a wrong pass that hidden checks, guards and CI must still let through.
- **An agent pushes or merges anyway**, with the user's own `gh` login. The comparison with GitHub catches it afterwards and
  stops the run; only a container project prevents it.
- **CI that proves little.** Autopilot is as safe as the repository's tests. Hidden checks help with new behaviour, not with
  old behaviour nobody tested.
- **Merging deploys.** On many projects a merge is live in minutes, and a revert doesn't undo what users saw or data written.
- **Cost.** Extra authors, reviewers and retries use tokens, and a usage limit can end a night's work early. Budgets, spend
  per item, and low-risk items with fewer reviewers if the measurements allow it.
- **A tired person agrees a bad spec.** The one gate has to be worth something: Agree and run shows the items, what `allow:`
  opens, the level and the budget on one screen.

## Open questions

1. Where should the runner live? The window owns Factory today, so A7 keeps it alive in the tray. Moving it to a background
   service like the CLI's daemon also survives a crash of the window, but it is a much bigger change.
2. Should hidden checks join the project's tests once the spec is done? It keeps their value, but agents then see them.
   (Proposed: yes, as one last PR, since the next spec gets its own.)
3. Is ten merges without a revert a recommendation, or a condition for the top level?
4. Should dependency updates ever be allowed without the spec listing them, for security fixes? (Proposed: no.)
5. Is one spec at a time per project enough, or should specs that touch different folders run side by side later?
6. Does Autopilot open v2? The CLI has no factory, so it would stay an app feature.
