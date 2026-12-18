# GitHub issues as the work tracker: plan

> **Status (2026-12-18):** G1 merged (#59); G2 merged (#60); G3 in progress on branch `tracker-g3`; G4 not started. Spec → issues → pick-up → PR: specs in `.sldev/specs/` (G2) are split into ordered issues that the board works off. Jira and other trackers are out of scope for now; the design keeps the
> tracker behind one small interface so one could be added later. First real use: the Docker phases (D1–D3 in
> `docs/remote-workspaces.md`), specced as issues and worked off by pick-up.

**The goal:** the work for a repository lives in its GitHub issues. People spec each item there, decide its order, and
mark it ready with a label; the app picks ready items up while it's open, works on them with the project's recipe or
mission kind, opens the PR on a click, and keeps the issue's status in step. Agents doing the work can suggest new
issues when they find something that needs a change, but only a person makes an issue ready. It works on any repository
`gh` can reach, not only this one.

## What exists today

| Piece | Where | What it does | What it lacks for this |
|---|---|---|---|
| Automation "issue labelled X" | `src/shared/automations.ts`, `state/automations.ts` | Polls `gh issue list --label X` every 5 min, starts one run/mission per new issue, one at a time; the run's PR says `Closes #n` | No order between issues, starts the next one before the last PR merged, no fresh remote base (`base` is only set for CI triggers), nothing written back, ordered by however `gh` lists them |
| Board pick-up | `src/shared/board.ts`, `state/board.ts`, `dock/BoardPanel.tsx` | Agent ready → In progress → Review → Done; `blockedBy`; `waitForDone` holds the slot until the PR merged; `pickupBase` fetches and branches from the remote default branch; merged PR → Done; issue imported on a card is closed by its PR | Issues come in only through **Import GitHub issues…**, once, by hand; a later change on GitHub (a label, an edit) never reaches the card |
| Learning | `.sldev/memory.md`, `sldev_remember`, Retros, `sldev_board_add` | Lessons go to memory.md and are read by the next missions; agents file cards into Proposed, never Agent ready | Nothing reaches GitHub; a suggestion an agent makes stays on one person's board |

The automation path is the one that caused trouble before (parallel starts on stale bases conflicted four times, see the
board invariants in `AGENTS.md`). So the plan **doesn't extend the issue automation**: issues become a source for the
board, and the board's pick-up, with all its rules, does the work. The "issue labelled" automation stays as it is for
simple one-off reactions.

## The model

A project's board can be **linked to its GitHub issues** (Board settings → "Track in GitHub issues", off by default,
per project, like `sync`). When it's on:

- **Labels are the columns that GitHub needs to see.** Defaults below, renamable in the board settings.

  | Label | Board column | Who sets it |
  |---|---|---|
  | `agent:proposed` | Proposed | an agent (suggested issue), or a person |
  | `agent:ready` | Agent ready | **only a person, never the app** (decision 1) |
  | `agent:working` | In progress | the app, when pick-up starts the card |
  | `agent:review` | Review | the app, when the run's PR is open (comment with the PR link) |
  | `agent:blocked` | Backlog | the app, when a card can't start (comment with the reason) |
  | (closed) | Done | GitHub, when the PR that closes it merges |

  Open issues without any `agent:` label aren't on the board. An issue a person closes by hand leaves the board.

- **Order comes from the issue body.** A line `Blocked by: #12, #14` (also `Depends on:`) becomes the card's
  `blockedBy`, with the existing rule: not picked up until those are closed by a merged PR. Priority from a
  `priority:high|low` label (already read by `issueCard`). Among ready cards, pick-up keeps its order (priority, then
  the board's order), so the sequence decisions are the `Blocked by` lines plus priority. GitHub's native issue
  dependencies could replace the body line later (open question 2).

- **GitHub is read, the board follows.** Each poll (5 min, and on window focus at most every 30 s, the same rhythm as
  the PR checks) lists open issues with an `agent:` label and merges them into the board: title, body, labels and
  `blockedBy` come from the issue; runs, missions, spend and state stay local, as with `.sldev/board.json`. A person
  dragging a card on the board changes its label on GitHub (only between the person-owned columns: Proposed, Agent
  ready, Backlog).

- **The app writes only status.** Label changes for working/review/blocked and one comment each for "PR opened" and
  "couldn't start: reason". It never edits the issue's title or body, never closes it (the PR's merge does), never
  pushes, never merges.

## Specs: where an item starts (spec-driven development)

Issues are the work queue; a feature's thinking needs a longer home first. The Docker plan in
`docs/remote-workspaces.md` is exactly that: a spec, written and argued over before any issue existed. Make that a
first-class surface instead of a doc we write by hand.

**Today's notes** are Markdown files in `<userData>/notes` (`src/main/notes.ts`), edited in `dock/NotePanel.tsx`
(CodeMirror, preview, split) with Send to → Terminal / Mission… / Factory run. Good editor, wrong place for specs: agents,
git and teammates can't see userData.

**Specs** are the same editor on files in the repository: `.sldev/specs/<slug>.md` (committed, reviewable, the source of
truth like the rest of `.sldev/`). A **Specs** tab (its own sidebar view next to Notes, or a section of it) lists them with
their state and their issues:

- **Front matter** keeps what the app needs: `status: draft | review | agreed | building | done`, `issues: [12, 14, …]`
  (filled by Split into issues), optionally `owner`. The body is free Markdown with suggested headings (Goal, Model,
  Decisions, Phases, Testing, Risks, Open questions: the shape of the WSL/Docker doc).
- **Draft with agent:** a short brief or a pasted note → a read-only spec-writing mission (a new kind, `spec`) that
  reads the code and writes the spec. **Refine:** the agent answers the Open questions it can, flags the ones only a
  person can, and checks the spec against the code. Both are helpers in the review-cockpit sense: print mode, told to
  write one file under `.sldev/runs/`, change nothing else; the result shows as a diff against the spec to accept part by
  part, so the agent never overwrites what the person is typing.
- **Split into issues** (agreed specs only): an agent proposes the issues: title, body with acceptance criteria, the
  `Blocked by` order, a `Spec: .sldev/specs/<slug>.md#<heading>` line. The person sees the list, edits or drops items,
  and creates them on GitHub as `agent:proposed` (G1's tracker `create`). Making them ready stays a separate, human step.
  This is the `sldev-stories` skill aimed at GitHub instead of the board.
- **Agents read the spec while building:** each picked-up issue's brief points at its spec section (path and heading,
  never pasted, like project context), and `.sldev/specs` is indexed by `context.ts` so `sldev_recall` finds it.
- **The spec stays alive:** a run that had to deviate says so in its report; the closing "Lessons and suggestions" step
  can propose a spec edit (as a diff to accept) alongside memory lines and suggested issues. When all its issues are
  closed the spec offers `status: done`.

Notes stay as they are (personal scratch, global or per project); a note gets "Make it a spec" (moves it into
`.sldev/specs/`).

### G2 as built

- **Where:** a **Specs** section at the top of the Notes view (only with a project open), not a view of its own; a spec
  opens in the note editor with its own toolbar (status, Draft, Refine, Split, the agent). Files and front matter as
  above, plus `cards: [...]` when a split went to a board that isn't linked.
- **Draft / Refine** run as print-mode helpers (`explains: spec:<file>`), write the whole spec to
  `.sldev/runs/spec-<slug>-<id>/spec.md`; the editor lists the sections that differ (changed, new, removed) to take in or
  skip one by one, applied to what the editor holds at that moment. Refine takes an optional ask in its code, no field yet.
- **Split** (agreed specs only) writes `items.json`; the person edits titles and details, unticks items, then clicks
  Create. On a linked board: `gh issue create` with only the proposed label, `Blocked by:` and `Spec:` lines, then the
  tracker poll brings them into Proposed. Otherwise: cards in Proposed with `blockedBy`. The spec gets the numbers and
  `status: building`. `after` is resolved against the list as proposed, so renaming or dropping an item keeps the order.
- **Briefs:** pick-up adds one line pointing at the `Spec:` section (absolute path and line, read when the card starts).
- **Spec kind:** a built-in `spec` mission kind (writes one file in `.sldev/specs`), for doing it by hand from New mission.
- **Not in G2** (moved to G3, with the closing step): offering `status: done` when all a spec's issues are closed, and
  runs proposing spec edits.

## Suggested issues: the self-improvement loop

Today an agent's lessons go to `.sldev/memory.md` (how to work here) and its card ideas to Proposed. This adds the third
kind: **something in the repository should change** (a flaky test, a missing guard, a doc that's wrong, a follow-up the
current item shouldn't grow into).

- **A tool, `sldev_suggest_issue(title, body, blockedBy?)`.** On a project linked to GitHub it creates the issue with
  `agent:proposed` and a footer naming the mission/run that suggested it; on any other project it falls back to a
  Proposed card (`sldev_board_add`). Agents without the sldev tools write a JSON file under `.sldev/runs/`, as the story
  missions do. A cap per mission (say 3) and a duplicate check against open issue titles keep it from spamming.
- **A closing step for recipes and mission kinds: "Lessons and suggestions".** After the work: what should the next agent
  know (→ `sldev_remember`), and what should change but isn't this item's job (→ `sldev_suggest_issue`). Optional per
  recipe (a stage of its own, read-only), on by default in the built-in build recipe.
- **The invariant:** agents can only ever create `agent:proposed`. Only a person moves an issue to `agent:ready`, so the
  loop can't feed itself. Same rule as the board's Proposed column today.

## Phases

| # | Phase | Size | Done when | Status |
|---|---|---|---|---|
| G1 | **Issues as the board's source.** The tracker interface (`list`, `setStatus`, `comment`, `create`) with a `gh` implementation; label ↔ column mapping and its settings; `Blocked by` parsing in `src/shared/board.ts`; the poll/merge into the board; status labels and comments written on start, PR, can't-start; drags between person columns change labels. Pick-up itself unchanged. | M | An issue labelled `agent:ready` on a test repo is picked up, its label goes working → review with the PR link, its PR's merge moves it to Done; an issue `Blocked by` an open one waits | merged (#59): `src/shared/tracker.ts`, e2e `tracker`; `create` left for G2/G3, its first user |
| G2 | **Specs.** `.sldev/specs/` files and front matter (parsing in `src/shared/specs.ts`), the Specs view on the note editor, the `spec` mission kind, Draft/Refine as one-file helpers with accept-by-part, Split into issues → `agent:proposed`, spec sections linked from issue briefs, the context index reading `.sldev/specs`, "Make it a spec" on notes. | M | A spec drafted by a fake agent, refined, agreed and split into 3 ordered issues on the fake `gh`, each brief pointing at its section | merged (#60): `src/shared/specs.ts`, e2e `specs`; see "G2 as built" |
| G3 | **Suggested issues.** `sldev_suggest_issue` (MCP, plus the JSON-file fallback), cap and duplicate check, the "Lessons and suggestions" stage/closing lines (memory, issues, spec edits), the board showing an agent's suggestion with where it came from. | S | A fake-agent mission suggests an issue; it lands as `agent:proposed`, never ready; a second identical suggestion is refused | in progress (`tracker-g3`) |
| G4 | **Docker through it.** Move the Docker part of `docs/remote-workspaces.md` into `.sldev/specs/docker-workspaces.md`, refine it with the agent, split D1–D3 into issues, and run them with pick-up. Record what needed a human and why. | — | D1 merged through pick-up; notes on autonomy written below | |

G1–G3 are built the usual way (one PR each). The status writes are new outbound requests from the app (through the
user's `gh`, to GitHub), so G1 updates `/privacy` (`website/src/content/legal.tsx`, `legal.updatedAt`).

## Testing

No real GitHub writes from tests, as always. A fake `gh` in `scripts/e2e/fakebin/` keeps issues in a JSON file
(`issue list/view/create/edit --add-label/--remove-label/comment`), so an e2e scenario `tracker.cjs` can run: label an
issue ready → card picked up by a fake agent → labels and comments in the fake's file → PR merged in the fake → Done.
Unit tests: label ↔ column mapping, `Blocked by` parsing, the merge of issues into cards (edits, closes, a label a person
removed), the suggestion cap and duplicate check. Before G3, one try on a throwaway real repository.

## Autonomy: what still needs a person

By design today: making an issue ready, opening each PR (the run's pr stage waits for a click), and merging it. With
"Wait until Done" on, the loop moves one item per merge, so a person spends one review per item and nothing else. That's
the setup for G3. Letting the app open PRs or merge on its own would change the "never pushes" invariant; decide that
after G3, from what it showed, not now.

## Decisions (2026-12-18)

1. **The approval gate is always the person, never the app.** Only a person makes an issue `agent:ready`: on GitHub, or
   by their own drag into Agent ready on the board (the app writes that label only as the direct result of that drag).
   No code path, tool, agent, automation or poll ever sets it on its own, and a suggested issue never skips it.
2. **Every other label in the cycle is the app's.** `agent:proposed` (when an agent suggests or a split creates),
   `agent:working`, `agent:review` and `agent:blocked` are set and removed by the app as the work moves; people don't
   need to touch them. So status write-back is on whenever a project is linked, no second switch.
3. **Labels:** `agent:proposed`, `agent:ready`, `agent:working`, `agent:review`, `agent:blocked` (renamable in the board
   settings).
4. **Order:** the `Blocked by:` line in the issue body in G1; GitHub's native dependencies maybe later.
5. **Split into issues works without GitHub too:** on a project that isn't linked, the same split makes cards in Proposed.
6. **Specs live in `.sldev/specs/`**, next to the rest of sldev's files and in the context index.
7. **The tracker and spec logic stay pure in `src/shared/`** (`tracker.ts`, `specs.ts`) so the CLI can use them later;
   G1–G3 are app-only.
