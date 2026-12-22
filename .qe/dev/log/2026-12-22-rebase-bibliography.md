# 2026-12-22 — rebase keeps the bibliography, and picks up a conflict on it alone (#368)

Branch `fix/368-rebase-bibliography`, from `main` at `9ec6a5c`. Two defects, one commit each, so
that they can go out as a patch. Decision record
`D-2026-12-22-bibliography-overlap-merges-main`.

## What was wrong

- **A rebuild dropped the entries of the lectures a PR adds.** Such a lecture is carried from the
  branch (#441), and the citation backfill read only translated files. The rebuilt commit sits on
  `main`'s tree, so the entries went and the run reported success. When
  QuantEcon/lecture-python.zh-cn#308 merged (08:19 UTC), its #340, #337, #320 and #315 lost 30, 10, 8
  and 8 entries.
- **A PR in conflict on the bibliography alone was skipped** as "No file overlap" (#368): #310,
  #311 and #318 in the same run. #311 was merged by hand that evening.

## What changed

- `planCitationBackfill` also takes the carried lectures, and the branch's bibliography, whose
  text for an entry wins over the source's.
- `rebase-merge.ts` reads the files of a sync PR with no declared overlap and, when it shares a
  `.bib` with the merged PR, merges `main` into the branch. `mergeBibliographies` does the `.bib`.
- `buildCommit` takes optional parents and ready-made tree entries.

## Checked on real data

Offline, with the compiled modules on clones of the edition and the source:

- Every open sync PR's carried lectures were planned against `main`, the branch and the source at
  the PR's source commit: none would be refused. The four stripped PRs get back exactly the
  entries their branches held before the rebase (30, 10, 8, 8; none missing, none extra).
- The merge run on #310 and #318: every file of the PR as on its branch, 607 and 617 entries,
  none missing or repeated, 15 GitHub requests each, no model call.
- The merge run on #311 as it stood before its hand merge gives the same tree as the hand merge
  but for the `.bib`, where the hand merge lost the closing brace of `MalmendierNagel2016`. The
  PR's `prospects_bounded_rationality.md` cites that entry, so #311 needs the brace put back.

## On a patch over v0.34.1

`src/` merges onto the tag without a text conflict and does not compile: `isResyncPull` came with
#493, after the tag. With that one condition written out in `index.ts`, it builds and the rebase,
bibliography and commit tests pass there. The bundle, its map and `action-reference.md` conflict.

## Tests

30 new: 17 bundle tests in `action-rebase.test.ts` and 13 in `bibliography.test.ts`. 3,361 across
92 suites. The tests of new behaviour fail on the bundle before each commit, and each of 29
mutations of the new guards fails a test.

## Left

- Hand edits to an updated lecture are still lost when a declared overlap rebuilds the PR.
- With `bibliography: off` a rebuild still drops entries the PR's branch had.
- A merged rename is compared by its new path only, as before.
