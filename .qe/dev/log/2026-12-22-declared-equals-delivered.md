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
