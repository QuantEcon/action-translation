# A PR that shares only the bibliography with a merged one gets `main` merged in, not a rebuild

**Context**: Two sync PRs that each add citations both append to the edition's `.bib` file, so
the second conflicts once the first merges. Rebase mode compared the files the PRs' metadata
declares, which never include the bibliography, and skipped the second as "No file overlap"
(#368). When QuantEcon/lecture-python.zh-cn#308 merged on 2026-12-22, #310, #311 and #318 were
skipped that way, each in conflict on `lectures/_static/quant-econ.bib` and on nothing else.

The obvious repair is to count the bibliography as an overlap and rebuild the PR as any other.
But a rebuild runs the PR's source change through the section pipeline on `main`'s copy of each
lecture, so it does not keep everything a person did on the branch. Run on the built bundle, for
a lecture the PR updates:

| Edit made by hand on the branch | After a rebuild |
|---|---|
| In a section the source change touches | Kept (the rebase cache) |
| In any other section, the intro or the heading map | Lost: taken from `main` |
| The heading of a section the source change touches | Lost, and the section costs a model call |

A lecture the PR adds is carried whole, so edits to it are kept. #311 had such an edit, a
corrected heading in the classifier-systems lecture, pushed the evening this was built.

**Decision**:

- **For a bibliography-only overlap, rebase merges `main` into the branch** (`rebase-merge.ts`):
  a file one side changed is taken from that side, a `.bib` both changed is merged by entry, and
  no lecture is rebuilt or translated. No model is called and no edit on the branch is lost.
- **The PR's files are read from GitHub, not declared in its metadata.** Metadata names what a
  rebuild reconstructs from the source; the bibliography is a companion of the lectures. Reading
  the list also works for the PRs already open. A read that fails is a failure, never "no
  overlap".
- **Only a `.bib` file starts the merge.** Any other undeclared file two PRs share is named in a
  warning and the PR is treated as before.
- **A person settles a real conflict.** When both sides changed another file, or the same entry
  each in its own way, or one of them deleted the bibliography, the branch is left as it was, the
  PR gets a comment and the run fails.
- **A bibliography that cannot be compared is not merged.** An entry with no closing brace, in
  `main`, the branch or the commit where they parted, stops the merge and is named with its side.
  The merged text is parsed again, and a key that does not hold the text the merge meant for it is
  a conflict. #311 carried such an entry for a time after its merge by hand.
- **The branch is moved without force**, by a merge commit whose parents are the branch and
  `main`, so a commit pushed meanwhile stops the move instead of being overwritten.
- **A PR that is no longer open is left alone**, with no comment and no failure. A run takes
  minutes, and a PR merged meanwhile may have lost its branch. Its state and its head branch are
  read first, again just before the branch moves, and once more when anything fails. An open PR
  whose head branch was renamed is a failure, so that it is not passed over.
- **The PR's comment names the lectures it declares and its diff does not change.** Before #259 a
  sync that refused a lecture still declared it, and on 2026-12-22 ten open zh-cn sync PRs were
  short of 26 lectures that way, #318 of three and #310 of two. Merging `main` in clears the
  conflict, which was the only sign of it on the PR. Nothing false is written, since `main`'s
  lecture and state file stay, but if the PR then merges before the ones it builds on, no rebuild
  follows to deliver them. The comment says what the metadata and the file list show, not why,
  except where `main` settles it, and points at the failure issue for the source PR. It is on the
  comment for a merge left to a person too, because a merge by hand clears the conflict as well.
  A lecture whose state file the PR changes was synced and is not named.
- **`bibliography: off` does not turn the merge off.** That input governs copying entries from the
  source, and this copies none: it settles a conflict between two branches of the edition.
- **A declared overlap is still a rebuild**, which now carries the bibliography entries of the
  lectures the PR adds, in the branch's own text where it has them. A `translate forward` PR
  keeps its present treatment.

**Consequences**:

- A change that widens what counts as an overlap must not send a PR that was left alone to a
  rebuild, for the edits it would lose.
- A merge pushes to the branch, so the edition's review workflow runs on the PR once, as it does
  after a rebuild.
- The merge is by file. When `main` and the PR changed different parts of one other file, git
  would merge it and this does not: the run fails and asks for a merge by hand.

**Not decided here**:

- Keeping hand edits through a rebuild for a declared overlap, such as two PRs that both change
  `_toc.yml`. It loses them today, as it did before this change.
- **Merging a `_toc.yml` both sides changed.** Seven of the nine zh-cn PRs in conflict on
  2026-12-22 (#312, #316, #324, #329, #330, #333, #334) need it, and `git merge-file` merges the
  file cleanly for each. It was not added, because those PRs were not skipped: #308's run tried to
  rebuild each and refused it on structural parity, for lectures the PR declares and its diff does
  not hold (the sync had refused them too, `main` being behind the English the change starts
  from). A merge would clear that conflict too.
