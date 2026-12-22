# Rebase mode names its source repository, and refuses metadata that names another

**Context**: Rebase mode rebuilds an open translation PR from its `translation-sync-metadata`
block, and the block's `sourceRepo` decides whose English the rebuild reads. Since v0.34.1
rebase acts only on PRs whose head branch is in the edition and that target its default branch,
and `validateSyncMetadata` checks the block's form before anything is read. That leaves the
case #495 describes: a PR opened, by someone with write access, from a translation branch
still in the edition is treated as a sync PR, and nothing ties its block's `sourceRepo` to the
edition. #495 weighed three options: delete translation branches once their PR merges or
closes (option 1, edition settings, not this repository's work), a `source-repo` input for
rebase (option 2), or checking the PR's author (option 3, brittle, not recommended). @mmcky
approved building option 2 after #496 (2026-12-22).

**Decision**:

- **Rebase reads `source-repo`**, the input review mode already requires, and passes it to
  `validateSyncMetadata`. A block whose `sourceRepo` is a well-formed `owner/repo` other than
  it is a validation problem like any other: the PR gets the invalid-metadata comment, is not
  rebuilt, and fails the run, before anything is fetched, translated or committed from it. A
  malformed `sourceRepo` is reported once, as malformed.
- **Compared case-insensitively**, as GitHub resolves names and as `isOwnTranslationPull`
  compares the edition.
- **Optional, with a warning when absent.** Every edition's rebase workflow lacks the line
  today, and `@v0` moves under them: a required input would fail every edition's next rebase
  until its workflow changed. Without it the run warns once, naming the line to add, and
  rebuilds as before. A value that is not `owner/repo` fails the run, as review's does.
- **The template and `translate setup` name it.** `examples/rebase-translations.yml` carries
  `source-repo` with the same example value as the review template; setup substitutes it
  (`generateRebaseWorkflowYaml`), where it used to copy the rebase template verbatim; the
  harness renders and checks it for both target workflows.

**Consequences**:

- Editions are unguarded until their rebase workflow names the source. Adding the line is
  edition work (the translation organiser's, on @mmcky's go), and each run's warning says
  what to add.
- A source repository renamed or transferred after a PR opened makes that PR's block name the
  old repository. Where the workflow names the new one, the PR is refused, though GitHub would
  redirect the read; regenerate it, or correct the block by hand.
- An invalid block is reported on every merge's rebase run, as before for any invalid block,
  until the PR is fixed or closed.

**Not decided**:

- Making `source-repo` required in rebase mode, once every edition names it.
- `translate setup` writes the rebase workflow without `docs-folder`, so it takes the
  `lectures/` default whatever folder setup was given; found while building this, left for
  its own change.
