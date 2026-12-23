# 2026-12-23 — a rebuilt PR keeps the ToC entries `main` gained

The rebase test at `v0.35.0`, on the zh-cn test lane, rebuilt QuantEcon/test-translation-sync.zh-cn#1346
and #1347 after #1348 had merged, and both dropped the lecture #1348 had just added to `_toc.yml`.
v0.34.1 does the same, and #259 already covered it. @mmcky, that day: "Can we solve that bug now?"
Built on `a167e1b` (v0.35.0), for the next release. Decision record
`D-2026-12-23-a-rebuilt-toc-is-merged-with-main`.

## What changed

- `rebuildToc` in `toc-merge.ts` merges the edition's `_toc.yml` when the PR opened, `main`'s now
  and the source's at the PR's commit: by line (`mergeTocs`, from #503), then the source's file if
  it lists all it should, then `main`'s file edited entry by entry. Each result is checked as a ToC.
- `rebaseSinglePR` (`index.ts`) reads the baseline's file, once for this and the rebase cache, and
  stops before any model call when that read fails or the two cannot be merged.
- `TOC_FILE_LINE_RE` is exported from `sync-orchestrator.ts`; the wanted-entries check of
  `mergeTocs` is shared, with its messages unchanged.

## Checked

- **On real files:** the eleven open QuantEcon/lecture-python.zh-cn sync PRs that change `_toc.yml`,
  replayed with their files as of 2026-12-23. In source order each result is what the old rebuild
  wrote, byte for byte. In 150 random orders no entry was lost, no PR was stopped and the final ToC
  did not vary. Six of the eleven merge by line in source order; in the other five
  `main` and the PR changed the same lines.
- **On the lane's case:** a deletion and a rename beside a lecture `main` gained, in unit tests and,
  for the deletion, through the built bundle.
- 39 more tests: 3,458 across 94 suites. Each of 33 breaks of the new code fails a test.

## Review

One Fable review at `ff78e4b` (class E): should-fix first. Two findings, both put right:

- A lecture that `main` gained and this PR deletes or renames kept its entry while the commit deleted
  its file. That is source order, where the old rebuild was right, so it was a regression. None of
  the eleven zh-cn PRs deletes or renames a lecture, so the replay could not show it.
- The comment on a ToC that cannot be merged gave the general advice, a resync among it, which writes
  the source's ToC. It has advice of its own now.

Of its nits, the log now says when only the entries were merged, and the message for a changed `root`
names the right reason.

One Opus re-review at `b1fc511`: ready with nits, all four taken. A merge that leaves a part or a
`sections:` list empty, which does not build, is now for a person, in `mergeTocs` too. A lecture this
PR deletes is taken out of `main`'s file before the line merge, so `main`'s other changes are kept.
The advice for a failed read beside a clash no longer offers a re-run, and the log line has a test.

## Live test

On the zh-cn test lane at `2a1f7b6`, on Matt's go: scenarios 17 (adds a lecture), 18 (deletes one)
and 20 (renames one), then 17's PR merged. It is the case v0.35.0 failed that morning. Both siblings
clashed with `main` line by line and were merged by their entries: each kept `game-theory`, the
lecture that had just merged, beside its own change. No model call in the rebase; about US$0.24 in
all.

## Left

- Sync mode still writes the source's ToC (the rest of #259's box): a `\translate-resync` of an older
  source PR can drop a later lecture, and a partial edition's ToC lists lectures it does not have.
- A hand edit to `_toc.yml` on the branch of a rebuilt PR is lost, as before.
