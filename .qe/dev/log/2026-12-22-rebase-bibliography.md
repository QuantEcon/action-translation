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
  none missing or repeated, 17 GitHub requests each, no model call.
- The merge run on #311 as it stood before its hand merge gives the same tree as the hand merge
  but for the `.bib`, where the hand merge lost the closing brace of `MalmendierNagel2016`. It was
  put back in `75724ede`, and #311 no longer conflicts.

## On a patch over v0.34.1

`src/` merges onto the tag without a text conflict and does not compile: `isResyncPull` came with
#493, after the tag. With that one condition written out in `index.ts`, it builds and the rebase,
bibliography and commit tests pass there. The bundle, its map,
`action-reference.md` and `STATE.md` conflict.

## The review of #503

An independent review found no error that had to be fixed before merging and several that should
be. Fixed in `4744485`:

- An entry with no closing brace was merged quietly: the result could hold it beside a whole copy,
  or keep an entry `main` had removed. It stops the merge now, and the merged text is parsed again.
- A PR merged or closed while the run was going got a failure and a comment, or had its branch
  moved. It is left alone now.
- Writing the missing tests showed one more: a bibliography that one side deleted and the other
  changed was taken for no conflict, and the PR was skipped.

The review also asked for a merge of `_toc.yml`, for seven more PRs in conflict. It was not built;
the decision record says why, under "Not decided here".

- 26 lectures in ten open zh-cn sync PRs are declared and not in the PR's diff. For three a rebuild
  has the right base today: `main` is at the English the change starts from for #310's two, and
  #312's `phillips_drifts_volatilities_2` is new. For the other 23 it is not.
- For eight of the 23, no open PR brings `main` to that English. Six wait on an earlier PR that
  declares the lecture without delivering it either, and two (`phillips_misspecified` and
  `phillips_self_confirming` in #329) also start from QuantEcon/lecture-python.myst#1113, which
  no open sync PR that declares them carries. So merging in order is not enough by itself.

## Naming what a PR does not deliver

Asked for after the review. The comment, and a warning in the log, name the lectures the PR
declares and its diff does not change (`undeliveredLectures`). Run on the 19 open zh-cn sync PRs
it names the 26 above and no other. The state files' contents are not in hand, only which files
the PR and `main` have, so what they settle is narrow: a lecture whose state file the PR changes
was synced, and one `main` lacks is not one it already has right.

On this branch with #502 merged in, nothing is named for a PR that declares only what it delivers.

## Tests

At the review's fixes: 46 new since `9ec6a5c`, 16 of them from the review, 3,377 across 92 suites.
Of the 16, ten fail on the code of `631c4d4`; the other six cover behaviour that was right and had
no test (file modes, a tree that would not change, a note in a state file, and others). Each of 29
mutations of the first round's guards failed a test, and so does each of 22 on the code as it is
now, which include the breaks the review found no test for. The fake GitHub API now lists
directories in a tree, as GitHub does: without that, dropping the filter on them went unseen.

With the undelivered lectures named: 15 more, 3,392 across 93 suites, and each of 21 mutations of
that code fails a test.

## Left

- Hand edits to an updated lecture are still lost when a declared overlap rebuilds the PR.
- With `bibliography: off` a rebuild still drops entries the PR's branch had.
- A merged rename is compared by its new path only, as before.
