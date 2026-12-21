# 2026-12-16 — rebase reads fail loudly; a rename's old English; resync PRs are not rebuilt

**Trigger**: Matt's "yes, start on the rebase reads PR with #478", the first PR of the order in
log `2026-12-15-project-review`. Branch `claude/cool-mayer-ord1ce`, on `b8149ee`; rebased
2026-12-21 onto v0.34.1 (`f8f01df`) as `fix/478-rebase-reads-fail-loudly`, which replaces #492.

## What changed

All in `rebaseSinglePR` and `runRebase` (`src/index.ts`), with the text in
`src/recovery-advice.ts`.

- **A file the PR carries is read or the rebase stops.** The reads of the ToC and of a
  lecture's English at the PR's source commit sat in a bare `catch` that logged `skipping` and
  went on, so the PR was rebuilt without the file, its branch moved, and the comment said it
  was rebased. They now go through one `readSourceAtCommit`: a failed read is recorded for
  the re-run advice and stops that PR's rebase before the branch moves; a 404 stops it too,
  with a message that the metadata names a file the commit lacks.
- **#478.** The earlier English is read at `previousPath` when the metadata has one. The plan
  read that #476 added for the same path is gone, since it is now the same read.
- **The earlier English is needed only for an update**, so a failed read of it stops the
  rebase only there (`oldEnglish`), with the re-run advice. A lecture the PR adds, carries or
  drops is unaffected. A 404 for it is left as it was: a file with no `# title` is updated
  whole and never needs it.
- **A `translate forward` PR that overlaps is not rebuilt** (#169 F19): `isResyncPull` (the
  metadata's `mode`, or a `resync/` branch when the body has no mode), a comment from
  `resyncNotRebuiltComment`, the run failed, nothing read.

## Ruling

@mmcky, 2026-12-16, asked in this session with three options: rebase **stops with a comment**
on an overlapping resync PR, the branch untouched and the run counted as an error. Not taken:
leaving F19 out of this PR, and trying a plain merge of `main` first.

## Tests

`action-rebase.test.ts`, in the built bundle: 34 cases (26 before). The new and changed ones
fail against the source at `b8149ee` and pass here, checked by stashing the three source files
and rebuilding, except the fragment case, which pins behaviour that must not change.

## Review

One independent review by a fresh subagent, on `5192c65`. Its one must-fix, reproduced in both
bundles: a stop added for "the edition has the lecture and the source parent does not" also
caught a file with no `# title`, which rebased before. The stop is removed and the case
pinned. Taken from its nits: the "not found" wording (an unreadable commit also answers 404),
the docs sentence, a test for a rename whose old-path read fails, and the no-mode resync test
now asserts nothing was read. Left: an untyped non-lecture entry in a sync PR's metadata would
now fail the rebase where it was skipped; no shipped writer produces one.
Two fixtures changed for the better: the rename case had the earlier English at the new path,
which is the defect, and the carried-only case relied on the ToC skip. Suite: 3,206 pass, one
skips as root, 91 suites.

## Left open

- #169 stays open: slice 2 (`src/github-content.ts`) is not started, and sync's two reads of
  `sha^` still sit in a bare `catch`.
- A titled lecture the edition has and the source parent lacks still fails in the update with
  a missing-title error, as on `main`. A clearer message belongs where the title test lives,
  in the orchestrator.
- The harness has no rebased-rename scenario (#216 asks for the delete-plus-add shape).
