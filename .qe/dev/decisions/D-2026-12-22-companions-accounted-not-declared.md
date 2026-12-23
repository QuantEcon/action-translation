# A sync's record accounts for each file's companions; its metadata declares only delivered files

**Context**: #259's first box asks that a sync's declared set equal its delivered set, in both
directions: an unexplained empty fails the run, everything declared is accounted for, and
"everything delivered must be declared". The 2026-08-11 scenario-27 run delivered a
bibliography entry and a state file that `translation-sync-metadata.files` did not name.
The other direction failed too. Until this change the metadata declared every markdown,
renamed and `_toc.yml` file the run sent to the orchestrator, whether or not it was delivered.
A lecture the edition had that failed to translate was still declared, so rebase mode and a
later sync's premise check (`findCarryingPulls`) read the PR as carrying it, and the PR body
did not list it (#256's defects 1 and 5). Partial PRs ship annotated, and an undelivered
file's state file stays unadvanced (D-2026-08-10-partial-sync-pr-ships-annotated).

`files[].type` is a closed list (markdown, renamed, removed, toc) that rebase and the premise
check both read. Rebase rebuilds each declared file and recomputes its state file and
bibliography entries from the source. `findCarryingPulls` counts any entry that is not
`removed` or `toc` as carrying a lecture.

**Decision**: A sync computes one record (`src/sync-delivery.ts` → `computeDelivery`). Each
file the run sets out to sync ends in exactly one state:
- **delivered**, with every path the PR writes or deletes for it. The file's own path, its
  state file, the merged bibliography for a lecture whose citations needed backfilling, and
  for a rename its old path and old state file deleted. These **companions** are accounted for
  in the record and are not declared in `files`;
- **failed**, with the reason, from the stage that held it back or from its translation error;
- **explained**, with the reason no change was needed, such as a removal of a lecture the
  edition no longer has.

The record is checked in both directions. A file that ends in none of the three states, and a
written or deleted path that no delivered file accounts for, are errors that fail the run, and
the unaccounted path is kept out of the commit. The metadata's `files` lists the delivered
files and nothing else. Failed files go in a new optional `failed` list, whose `isNew` marks a
file the edition did not have. Explained files are in neither. The PR body's Added, Updated
and Deleted come from the delivered files. **Files Failed** lists every failed file with its
reason and names the failure issue by its title, and **Files With No Change Required** lists
the explained files.

**Why companions are not declared**: a declared companion would need a new `files[].type` or
would be read as a lecture. Rebase would rebuild a state file or a bibliography as a document,
and `findCarryingPulls` would count it as carrying a lecture. Rebase recomputes companions from
the lecture it rebuilds, so declaring them adds nothing it can use. The record still proves the
companion was delivered, so box 1's concern is met by accounting for companions instead of
declaring them.

**Why explained files are not declared**: there is nothing for rebase to rebuild, and nothing
carried for the premise check to read. The PR body lists them.

**Why the failure issue is named by its title**: the issue opens after the PR is created, and
can carry a "PR creation failed" error, so the PR cannot link to its number without moving a
side effect. Its title, `Translation sync failed for PR #N (<language>)`, is fixed by the
source PR and the language. No side effect moved. In test mode the section says the run opens
no issue.

**A failed new lecture under rebase**: it used to be declared so that a rebase would retry it.
It is now in `failed` only, so rebase does not retry it, and its recovery is the failure
issue's. Rebase rebuilds a declared `_toc.yml` by mirroring the source's ToC, which lists the
lecture, so a rebase keeps each `isNew` path that `main` still lacks out of the rebuilt ToC, as
sync did (#156). A failed read of that path stops the rebase. Nothing puts the entry back once
the lecture is delivered: rebase rebuilds only open PRs that overlap a merged one, `translate
init -f` keeps a `_toc.yml` the edition has, and a later sync mirrors the ToC only when its
source PR changes it. So the body says to add the entry back by hand, and the failure issue
names it. A new lecture a check held back before translation, such as one whose state file
could not be read, goes the same way as one whose fetch or translation failed, so the ToC, the
body and the metadata agree that it is new. One the scope check refused is not new: that
check saw it in the edition.

**A failed rename beside a ToC change** ships the source's ToC, which lists the new name the
edition lacks and not the old name it has, so the target build fails. `main` did the same. The
PR body now warns under the failed files, per ToC, naming each entry to change back before
merging, and the failure issue repeats it. Repairing the entry in the PR itself is left to
#259's third box, with the rest of the ToC rule.

**A rename is new to the edition only when both its names are absent.** Translation reads the
old path, so `isNewFile` means "no old copy". For the ToC, the body, the metadata and the
failure issue, a rename with no old copy is new only if the edition answers 404 for the new
path too; one the edition has under the new name (a resync after the rename was delivered)
keeps its entry and is recovered at the new name. The new path is read for every rename, since
an edition can hold both names, and the entry is right then too. When that read fails, the run
cannot tell, so the entry stays and no warning asks for a change: an instruction that could break a correct
ToC is worse than none. Translation is unchanged.

**The metadata's `reason` is the clause alone.** The first line of a translation error is in
the body and the failure issue. Carrying it in the metadata too cost about 615 characters a
file, so about 105 failures passed GitHub's 65,536-character body limit and the PR could not
be opened. The body leaves the errors out too when they would take it past that limit.

**Not decided**:
- **Rebase does not compute the record.** It rebuilds exactly `files`, stops on any error, and
  never rewrites the body.
- **The `_toc.yml` structured merge** (#259's third box) stays open. Until it lands, a mirrored
  ToC can still list a lecture the edition lacks: when no file in the run failed, and when a
  rename failed, whose entry the body warns about and does not repair.
- **Review mode reading the run's error set** (#157 gap 2).
