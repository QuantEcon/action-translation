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

## Tests

28 new: 8 bundle tests in `action-rebase.test.ts`, all 8 failing against `main`'s bundle and
passing against this branch's; 17 unit tests of the check and its wording in
`sync-premise.test.ts`; 3 of the comment in `recovery-advice.test.ts`. 3,272 across 92
suites, lint and type-check clean.
