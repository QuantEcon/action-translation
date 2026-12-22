# 2026-12-22 — rebase checks the premise before it rebuilds

**Trigger**: PR 3 of the order in log `2026-12-15-project-review` (#276's rebase path, #287's
residual, #259 box 7), approved by Matt 2026-12-22 ("Start PR 3"). Branch
`fix/276-rebase-premise`, on `b7d8deb`.

## What changed

- **`rebaseSinglePR`** (`src/index.ts`) calls `checkSyncPremise` with `caller: 'rebase'`
  after `main`'s state files are read and before any model call. Any error stops the PR with
  `RebaseReadError`, which now carries the held-back lectures (`heldBack`) for the comment.
- **`checkSyncPremise`** (`src/sync-premise.ts`), in rebase only:
  - compares commits even when the English matches, and takes a state file at a later commit
    for `ahead`, so the rebuilt state file never moves `source-sha` backwards;
  - turns a failed source read, comparison or open-PR listing into a stop with the re-run
    advice (`failedReads`), where sync warns and goes on;
  - words its errors and logs for a rebuild (`formatHeldBackError(…, 'rebase')`).
- **`formatRebasePremiseRecovery`** gives the comment's advice per case, and
  `rebaseFailureComment` (`src/recovery-advice.ts`) gives it alone, without resync or
  regeneration advice, plus the re-run advice for a failed read beside it.
- Docs: the rebase step in `docs/user/action-reference.md`, its premise paragraph, and the
  module line in `docs/developer/architecture.md`. Decision
  `D-2026-12-22-rebase-checks-the-premise`.

## Found while building

- The first design judged by text alone, as sync does. It would still have moved
  `source-sha` backwards for a translation that already carries the change at a later commit
  (after `translate forward`), and after a revert to the old English it would undo the revert.
  Rebase now compares in those cases too: one comparison per lecture rebuilt as an update.
- The first comment said a later rebase would stop "until that changes". It never does once
  `main` is past the PR's source commit, because a rebase rebuilds from the source change and
  not from the branch. Both the comment and the docs now say it stops until the PR merges or
  closes, as the #467 stop does.
- Consequence to watch: sibling sync PRs merged out of source order now stop the older PR's
  rebase (the record's first consequence). Rebuilding while keeping `main`'s later
  `source-sha` is the alternative, left open in the record.

## Review

Class E, a fresh Fable subagent at `0e6b13a`: ready with nits. Two should-fix, both fixed:

- **A rename onto a path `main` already holds at a later commit** was rebuilt over that copy
  with the older commit, #276's shape through a rename (source PR A renames `L` to `L2`, a
  later PR edits `L2`, and its sync, translating `L2` as new, merges first). The check judged
  only the old path. In rebase it now compares the new path's state file too, which the run
  already reads, and stops as `ahead` with advice to keep `main`'s copy.
- **The stop's comment did not name the PR's other overlapping files**, which the stop leaves
  as they were, so their conflict became the operator's without a word. It now names them.

Nits taken: the re-run advice beside a premise stop no longer promises a rebuild; the record
says `identical`/`diverged` rebuild only when the English matches, notes the stop order, and
cites the approval by date rather than a private file. Left: a state-file error branch in the
check that rebase cannot reach (its state-read stop comes first), kept as a guard.

## Tests

35 new: 9 bundle tests in `action-rebase.test.ts`, each failing against the bundle before its
change and passing against this branch's; 22 unit tests of the check and its wording in
`sync-premise.test.ts`; 4 of the comment in `recovery-advice.test.ts`. 3,279 across 92
suites, lint and type-check clean.
