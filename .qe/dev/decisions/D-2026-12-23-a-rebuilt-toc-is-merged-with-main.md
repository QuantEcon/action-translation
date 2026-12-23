# A rebuilt PR's `_toc.yml` is merged with what `main` gained since the PR opened

**Context**: A rebase rebuilds a PR that shares a declared file with the merged one, and took its
`_toc.yml` from the source at the PR's own commit, with the edition's part captions carried over.
That file is right when PRs merge in source order, since each later source ToC holds the earlier
lines. When a PR from a later source commit merges first, the rebuilt file lacks that PR's
lectures and takes them out of the book. The v0.35.0 rebase test on the zh-cn lane showed it on
2026-12-23 (QuantEcon/test-translation-sync.zh-cn#1346 and #1347 dropped the lecture #1348 had
just added), and @mmcky asked for the fix that day. It is part of #259's `_toc.yml` box.

**Decision**:

- **The rebuild merges three files**: the edition's `_toc.yml` when the PR opened (the metadata's
  `targetBaseSha`), `main`'s now, and the source's at the PR's commit with `main`'s captions. The
  result must list, once each, what both sides list and what either added (`rebuildToc` in
  `toc-merge.ts`).
- **The PR's side is the source's file, not its branch's.** The branch may already lack entries,
  from an earlier version's rebuild, and it lacks a lecture the sync refused and this rebuild
  delivers. Source and baseline do not change after the PR opens, so a rebuild repairs such a
  branch. The cost is that a hand edit to `_toc.yml` on the branch is lost, as before.
- **A lecture the PR deletes or renames goes, even if `main` gained it.** When the PR that adds a
  lecture merges first and this one then deletes it, the entry is not in the baseline, so it looks
  like any other that `main` gained. The metadata's `removed` files and renamed files' old paths
  settle it, unless the source's file still lists the entry. (From the PR's review, which built a
  ToC listing a lecture the same commit deleted.)
- **By line first, then the source's file, then by entry.** Neighbouring additions are the common
  case, and `git merge-file` calls them a conflict. If the source's file already lists all the
  merge should, it is used as it is, which is what PRs merged in order got before. Otherwise
  `main`'s file is edited: the entries the PR removes come out, and those it adds go beside the
  nearest entry of their own list that `main` has too. Only entries are merged that way: a title
  or a move in the PR's change is left out, and the log says so.
- **A person settles the rest.** An entry with no neighbour on `main`, a result that fails the
  check, or a layout the reader does not know stops the rebase before any model call, with the
  branch as it was. The comment asks for a merge by hand, says that a later rebase takes the file
  from the source again, and offers no resync, which would write the source's ToC. A failed read of the baseline stops it with the re-run advice.
- **With no baseline to merge from** (metadata from before `targetBaseSha`, or an edition with no
  `_toc.yml` then), the source's file is taken as before, with a warning.

**Consequence**: an entry that an earlier version's rebase took off `main` itself, by merging a
rebuilt PR out of order, now reads as `main`'s deletion to the PRs opened before that, where the
source's file used to bring it back. The next sync that carries `_toc.yml` restores it.

**Evidence**: replayed on the eleven open QuantEcon/lecture-python.zh-cn sync PRs that change
`_toc.yml`, with the files as they were on 2026-12-23. In source order each result is byte for
byte what the old rebuild wrote. In 150 random merge orders no entry was lost, no PR was stopped,
and the final ToC was the same each time. The old rebuild lost entries when the order changed.

**Not decided here**:

- Sync mode, which still writes the source's ToC: a partial edition's lists lectures it does not
  have, and a `\translate-resync` of an older source PR can drop a later lecture. The rest of
  #259's box is that change, and `insertEntry` is a start on it.
- Keeping hand edits to `_toc.yml` through a rebuild.
