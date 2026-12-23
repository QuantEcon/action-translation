### Fixed

- **A rebase tries again when GitHub does not see the files it has just accepted.** The files of a PR that a rebase rebuilds, or merges `main` into, go to GitHub as a tree, then as a commit made from it. GitHub can answer the second call with "Tree SHA does not exist" moments after it returned that tree. The rebase stopped there, with the branch as it was, and the PR stayed behind until a later merge or a paid re-run. The commit is now tried again after 2 s and then 8 s, as for a server error, before the rebase stops.
