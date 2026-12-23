# 2026-12-22 — Declared equals delivered (#259 boxes 1, 2 and 4)

**Ask.** PR 4 of the project-review order, approved by @mmcky ("Start PR 4"). A sync computes
one delivered, failed or explained set, and its metadata and PR body both come from it, with
failed existing lectures listed in the body. #256's defects 1 and 5 are part of it. No ruling
or editor was needed. The billed harness run before ready is a separate go.

**What was wrong** (traced at `9ec6a5c`):
- The metadata declared every markdown, renamed and `_toc.yml` file sent to the orchestrator.
  A lecture the edition had that failed to translate was declared, so `findCarryingPulls` and
  rebase read the PR as carrying it. The body's Updated list came from the written files, so
  the lecture was not there, and nothing else in the body named it. Only the failure issue did.
- Files dropped before translation, by placement, scope, the content fetch or the premise
  check, left the run without any record beyond their own error lines. A removed `_toc.yml`
  the edition lacked was skipped in silence.
- A failed lecture's state file was already safe. It is written only after the parity check,
  and on a failure nothing is written. A test now pins that.

**Built** (`fix/259-declared-equals-delivered`):
- `src/sync-delivery.ts` (new): `computeDelivery`, a pure function. Each file ends delivered
  with its writes and deletes, failed with a reason, or explained. It also reports which paths
  are accounted for, and errors for any file in no state or any path not accounted for. The
  orchestrator now keys each file's error by path (`fileErrors`).
- `index.ts` (`runSync`): each stage that holds a file back records why. The commit is
  filtered to accounted paths. The metadata is `declaredFiles(record)`, and `files-synced`
  counts it. Record errors join `result.errors`, so they fail the run and reach the failure
  issue.
- `pr-creator.ts`: **Files Failed** (every undelivered file, its reason and the first line of
  its error; the ToC sentence for new files; the failure issue's title) and **Files With No
  Change Required**. Optional `failed` in the metadata, with `isNew` for new files. The
  metadata JSON escapes `<` and `>`, so an error text holding `-->` cannot end the comment.
- Rebase (`rebaseSinglePR`): validates `failed`, and when it rebuilds a ToC it keeps the
  `isNew` paths that `main` still lacks out of it. The old code declared a failed new lecture
  so that a rebase would retry it. Without that, a rebuilt ToC would list a lecture the edition
  lacks.
- Decision `D-2026-12-22-companions-accounted-not-declared`. Docs: metadata contract, action
  reference, FAQ, architecture module map.

**Tests**: 3,331 → 3,372 across 93 suites (one new). They are 22 unit tests of the record, one
orchestrator state-stamp test and seven PR-body tests. In the bundle, six tests run `runSync`
with an existing lecture failing beside a rename, a ToC change and a removal the edition lacks,
one checks that a lecture held back as behind is listed, and four run rebase on a partial PR. Mutations were run against the old behaviour and each was
killed: the old metadata filter, an empty Files Failed, state written before the parity check
or in the catch, with and without the path withheld, and no unaccounted error, no unexplained
error or every path accounted. Rebase passing no failed new files was killed too. Dropping
`result.errors.push(...delivery.errors)` alone survives, because the bundle cannot make the
orchestrator write an unaccounted path without a second mutation.

**Left open**: #259's boxes 3, 5, 6 and 7, and review mode reading the error set (#157 gap 2).
Rebase does not compute the record. A failed state-file generation leaves a delivered lecture's
state unadvanced and still counts it as delivered, since the state companion is optional.
Run-level errors (citations, gap reads) are not listed in the body. D2's explained case
"target missing, seeding required" (#222) is not built.

## Review follow-up (#502)

The PR's independent review found four should-fix items and a nit. Each was run before it was
changed.

- **Nothing put a failed new lecture's ToC entry back.** The rebase retry had done it, and it
  is gone; `translate init -f` keeps a `_toc.yml` the edition has, and rebase rebuilds only open
  PRs that overlap a merged one. The body no longer says the entry returns with the file: it
  says to add it back by hand once the lecture is in the edition. The failure issue's Recovery
  gains a ToC section naming each such entry, and the FAQ says so.
- **A failed rename beside a ToC change shipped a ToC naming a lecture the edition lacks**, as
  `main` did: the source's ToC lists the new name and not the old one. Confirmed in the bundle
  on the old code. The body now warns under the failed files, per ToC, naming each entry to
  change back (`renamedTocEntries` in `sync-delivery.ts`), and the failure issue repeats it.
  Repairing the ToC in the PR stays with #259's third box; the record and the FAQ say so.
- **A new lecture a check held back was not treated as new.** Confirmed in the bundle: with its
  state file answering 500, the PR's ToC listed it. Every new lecture held back after the scope
  check now goes to the orchestrator's ToC filter beside the fetch failures, so the ToC, the body
  and the metadata agree. One the scope check refused is left out: that check saw it in the
  edition, and dropping its entry would orphan a lecture the edition has.
- **The guards that keep a passing run green had no test.** New bundle scenarios: a passing run
  with a file outside the set, a lecture taken out of the ToC and the removal of a `_toc.yml` the
  edition lacks; a new lecture failing beside a ToC change; a new lecture held back in test mode;
  a failed rename beside a ToC change with a lecture the fetch could not read. Two scoped
  scenarios now check Files Failed, and a rebase test covers a failed entry that is not new.
- **The nit:** the metadata's `failed[].reason` is the clause alone. The error was in both the
  body and the metadata, about 615 characters a failed file, so about 105 failures passed
  GitHub's 65,536-character body limit. A unit test of 150 failures pins the body under it.

**Mutations**: 29 run: the reviewer's 11 survivors as 12 (the two lecture-set lines of
`listedElsewhere` dropped one at a time), the other direction of the test-mode title, the
earlier nine, and seven against the new code. 26 are killed. Three survive: the write
filter alone, the delete filter alone, and dropping `result.errors.push(...delivery.errors)`.
Each matters only when the orchestrator writes a path no delivered file accounts for, which no
reachable input does (a failed file's state, translation and rename deletions are all written
after its parity check), and each is killed when combined with a mutation that makes the
orchestrator write one. The first pass of the driver read a mutation with one failing test as
surviving (it stripped the indent from the first sorted line); the rerun reads jest's summary.

**Tests**: 3,372 → 3,394 across 93 suites.

**Known limit**: a failed rename whose content fetch failed has an unknown `isNew`, and is
treated as a lecture the edition has, so the ToC warning names the old name to change back to
even if the edition lacks it.

## Re-review (#502, at `4fb55b2`)

Should-fix first, no must-fix. Each fix has a test that fails at `4fb55b2`.

- **A lecture the edition has could count as new.** A rename's `isNewFile` is "no old copy",
  and only the old path was read, so a rename the edition already had under its new name (a
  resync after the rename was delivered) lost its ToC entry when it failed or was held back.
  The body, the metadata and the failure issue called it new, and the issue offered `translate
  init -f`, which overwrites. A rename whose old-path read failed while the edition had the new
  name got a warning to change a correct entry back. Now a rename with no old copy, or whose
  fetch failed, reads the new path, and it is new only on a 404 there
  (`FileToSync.newPathInEdition`, `isNewToEdition`). When the edition has the new path, or the
  read fails, the entry stays and no warning is given. Translation still reads `targetContent`.
- **The failure issue listed entries that were not removed.** It paired each failed new file
  with each filtered ToC above it. The orchestrator now records the entries it drops
  (`droppedTocEntries`), and the issue lists those. The PR body names only the ToCs, not
  pairs, so it was left as it is.
- **The ToC's `root`** was left out of `renamedTocEntries`, so a failed rename of the root got
  no warning. It counts now.
- **Guards**: new bundle runs of six failed renames (one new, five the edition may have under
  the new name), new lectures beside two ToCs (one listed in neither), a failed new lecture with
  no PR opened, and an existing lecture held back beside a ToC change.

**Breaks**: 44 run (the 29 from the follow-up, with N3a retargeted to the dropped entries, and 15
against this round's code and the reviewer's list). 40 are killed. Four survive: the write filter
alone, the delete filter alone, dropping `result.errors.push(...delivery.errors)`, and giving
`renamedTocEntries` the source files in place of the commit's.
- The first three need a record error, and none is reachable. A file ending in no state needs a
  stage that drops a file without a reason, or a sent file the orchestrator neither processes nor
  fails (no processor returns early). An unaccounted path needs the orchestrator to write a
  file's paths before its parity check.
- The fourth: a committed ToC differs from the source's only in translated captions, which list
  no files, and in entries dropped for new failed files, which the warning skips. A sent ToC is
  always committed: `processTocFile` throws only on empty content, which lists nothing.

**Tests**: 3,394 → 3,402 across 93 suites.

## Second re-review (#502, at `6d11188`, 2026-12-23)

On Matt's yes, over the range `4fb55b2..6d11188`. Should-fix first: one should-fix, no must-fix.

- **A rename the edition has under both names.** The run read the new path only when the old one
  was missing, and took it as absent otherwise. With both in the edition, a failed rename got
  the warning to change a correct ToC entry back, and a recovery step that moved the old copy
  over the new one. The new path is now read for every rename, one more read each. When that
  read fails, the recovery step still moves the old copy, if there is one.
- **Tests**: the bundle run of failed renames gains the edition having both names, and the old
  name with the new one's read failing; a unit test covers `droppedTocEntries` for a ToC at the
  repository root. Two tests that pin requests gain the read. Five breaks run, all caught.
- **Docs**: the FAQ's sentence on renames moved to the end of its paragraph.

**Known limits, left as they were:**
- A dropped entry takes its nested `sections:` with it, lectures the edition has among them, and
  the failure issue names only the dropped entry.
- The filter never drops the ToC's `root`, so a new lecture that is the root and fails stays listed.
- A rename whose source fetch failed, with neither name in the edition, still gets the warning.

**Tests**: 3,402 → 3,403 across 93 suites.

## Fable review and Copilot's (#502, at `edae222`, 2026-12-23)

The PR changes `docs/`, so its merge publishes the docs site and it gets a class E review.
Fable: ready with nits, three should-fix that don't block. Copilot's automatic review left two
threads.

- **The ToC edit does not survive a rebase.** The body, the failure issue and the FAQ told an
  editor to change a failed rename's entry back by hand, and a rebase of the PR takes the
  source's ToC again. All three now say to do it just before merging, and why.
- **A rename whose source fetch failed, with neither name in the edition**, was not marked new
  and got the warning. It is new now, and its entry is left out, so the last of the known
  limits above is gone. One more read, of the old path, on that path only.
- **The changelog said rebase no longer retries a failed _new_ lecture.** It retries no failed
  lecture, new or not.
- **A body past GitHub's 65,536 characters** lost the whole PR, delivered translations
  included: 150 failed renames with long errors were enough. The body now leaves the errors out
  when it would be too long; the failure issue and the run log have them. That fits about 230
  failed renames, or 335 other failed lectures; beyond that the list alone is too long.
- **Declined: failing a lecture whose translation comes back unchanged** (Copilot). A typo fixed
  in the English rightly changes nothing in the translation, and the state file must still move
  on. Saying so in the body would be right, and #259's first box asks for it; not done here.

**Breaks**: Fable ran 21, and five survived. Two were known. The bibliography attributed to
every lecture is now caught. The other two change nothing a run can reach: `files-synced` taken
from `processedFiles`, and a processed removal with a SHA and no deletion. Four breaks of this
round's code, all caught.

**Tests**: 3,403 → 3,405 across 93 suites.

## `main` merged in, with #508's rebuilt ToC (2026-12-23)

Conflicts only in STATE.md and the bundle. The two changes meet in one place, a rebuilt PR that
failed a new lecture while `main` gained another: #508 merges the source's ToC with `main`'s, then
the failed lecture's entry comes out, so the ToC keeps the gained one and not the failed one. That
has a test now. The delivery check runs in sync mode only, so a rebuilt ToC equal to `main`'s never
reaches it.

- **A limit.** The failed entry is still in the source's ToC when the two are merged. If it sits where
  `main` gained a lecture, the merge goes by entries alone, and a title or a move in the PR's own
  ToC change is left out, with a line in the run log. Not seen in the field.

**Tests**: 3,534 across 95 suites.
