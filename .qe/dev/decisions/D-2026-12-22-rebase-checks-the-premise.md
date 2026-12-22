# Rebase checks the premise before it rebuilds, and never moves `source-sha` backwards

**Context**: `D-2026-11-11-sync-premise-holds-back-behind-not-still-open` made sync check,
before any model call, that each lecture's translation starts from the English the source PR
changed: the English at the edition's `source-sha` is compared with the PR's old English. Only
`runSync` called the check. Rebase mode rebuilds an open translation PR on the edition's
current `main` by running its source change again, and stamps each rebuilt lecture's state
file with the PR's own source commit. Nothing compared that commit with the one `main`'s state
file records, so:

- a lecture whose state on `main` is at a later source commit was rebuilt, its later changes
  undone where the PR's diff overlapped them, and its `source-sha` moved backwards (#276's
  rebase path, the order's item 3 in the 2026-12-15 project review);
- a lecture behind a change that never reached the edition was rebuilt and stamped as synced
  past it (#287: "refuse to advance the state past the unapplied interval"; #259 box 7, done
  for sync only).

The rule was set when @mmcky approved building this as PR 3 of the order (2026-12-22): refuse
such a lecture, never move `source-sha` backwards, and refuse as the #467 stop does (a comment on
the PR, its branch left as it was, the run failing).

**Decision**:

- **Rebase runs sync's check** (`checkSyncPremise`, `caller: 'rebase'`) on `main`'s state
  files after it reads them and before any model call. A lecture held back stops the whole
  PR's rebuild with `RebaseReadError`: rebase never commits part of a PR.
- **`behind` with no open carrier, and `ahead`, stop the rebuild.** `still-open` (behind, with
  an open translation PR in the edition that carries the lecture) rebuilds as before: that is
  the stacked PR sync deliberately lets through, and the rebase that follows the earlier PR's
  merge is what lands it.
- **Commit order decides as well as text, in rebase.** Sync compares commits only when the
  English differs. A rebase also compares them when the English matches the PR's old English
  or its new English, and takes a state file at a later commit for `ahead`, because the
  rebuilt state file records the PR's source commit: that is the only way to keep the
  "never backwards" rule. Two cases this catches that text alone does not: a translation that
  `translate forward` already brought to a later commit with this change in it, and a later
  revert to the old English, which the rebuild would undo. When the English matches, an
  `identical` or `diverged` comparison rebuilds as before; when it differs, they count as
  behind, as in sync.
- **A rename is also checked at its new path.** The premise is judged at the old path, where
  the edition holds the lecture. But when `main` already holds the new path, as when a later
  source PR edited the renamed lecture and its sync translated it there first, the rebuild
  would overwrite that copy. So in a rebase the new path's state file, which the run reads
  anyway as the file it writes, is compared too, and one at a later commit stops the PR as
  `ahead`. The comment then says to keep `main`'s copy under the new name and to keep the
  PR's removal of the old path.
- **A read that decides the case stops the lecture when it fails**, with the re-run advice, as
  every deciding read in rebase does (`D-2026-11-15-only-a-404-means-absent`): the source read
  at the recorded commit, the comparison, and the listing of open PRs for a lecture behind.
  Sync keeps its warnings and its default to `behind` there. In a rebase the default could
  rebuild a lecture that is in fact ahead, as `still-open`.
- **A premise the check cannot check rebuilds as before**: no state file, no usable
  `source-sha`, no source file at that commit, or no earlier English. These are sync's limits
  too.
- **The comment gives only the premise advice** (and the re-run advice for a failed read
  beside it). It offers no `\translate-resync`, which rebuilds the same snapshot against the
  same state, and no regeneration of the PR's other lectures. For `ahead`: nothing is owed if
  `main`'s translation has the change (make the branch match `main`, or close the PR);
  otherwise carry the change in by hand on the branch, keeping `main`'s state file, or bring
  `main` up to date with `translate forward`. For `behind`: recover on `main` with
  `translate forward`, or correct a wrong state file with
  `translate status --write-state --carried` at the PR's source parent and re-run the failed
  rebase.

**Consequences**:

- **Sibling sync PRs merged out of source order now stop the older one's rebase.** When PR B
  (source commit S2) is stacked on PR A (S1, earlier) and B merges first, `main` records S2
  for the lecture, but its translation lacks A's change in any section B's change left alone.
  Rebase used to rebuild A as a stacked update, giving the right text under an older
  `source-sha` (S1), which a later sync then read as `behind`
  (`D-2026-11-11`'s second known limit). It now stops with the `ahead` advice: carry A's change
  in by hand on A's branch, keeping `main`'s state file, or run `translate forward` on `main`.
  The manual step comes at the rebase, where the cause is, rather than at the next sync.
- A rebase costs one source read and one comparison per lecture it rebuilds as an update
  with a usable `source-sha`, and one listing of the edition's open PRs if a lecture is
  behind. A failure of any of them now stops the rebase where it used to be harmless.
- Once `main`'s state file is past a PR's source commit, every later rebase of that PR stops
  on the lecture until the PR merges or closes, whatever its branch holds. The rebase
  rebuilds from the source change, not from the branch, the same as the #467 stop.
- The check stays necessary and not sufficient, as in sync: a state file already advanced past
  a change that never landed passes (#287's other half).
- The check runs after the rebase's other stops (failed reads, #389, #467, unreadable state
  files), so a PR that meets one of those and a premise stop meets them one rebase at a time.
  The stop's comment also names the PR's other files that overlap the merged PR: the stop
  leaves them as they were, so their conflict with `main` is the operator's to resolve.

**Not decided here**:

- Rebuilding the out-of-order sibling and keeping `main`'s later `source-sha` instead of
  stopping. That would carry A's change automatically and be correct in the stacked case, but
  it would also re-apply a change `main` may already have (after `translate forward`), and it
  departs from the approved rule. It is open if the stop proves common in the field.
- Sync's own `carried` case at a later commit (a `\translate-resync` of a PR whose lecture
  `translate forward` already brought past it) still moves `source-sha` back. That is #276's
  sync path, and is unchanged.
