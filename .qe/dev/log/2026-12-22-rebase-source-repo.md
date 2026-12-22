# 2026-12-22 — rebase names its source repository (#495's option 2)

@mmcky approved #495's option 2 once #496 merged ("After #496 merges", 2026-12-22); #496
merged as `48e7dd2` and this was built on it. Decision record
`D-2026-12-22-rebase-names-its-source-repo`.

## What changed

- `getRebaseInputs` reads `source-repo` (optional; a value that is not `owner/repo` fails the
  run) into `RebaseInputs.sourceRepo`, `''` when absent.
- `validateSyncMetadata(metadata, docsFolder, sourceRepo)` reports a well-formed `sourceRepo`
  other than the workflow's, compared case-insensitively. `isRepoFullName`, now exported from
  `pr-creator.ts`, is the one form check for both.
- `runRebase` warns once when the workflow names no `source-repo`, naming the line to add,
  and checks the source of every PR it could rebuild; a `translate forward` PR, never rebuilt,
  is not checked. A refusal for another source also names the workflow's value and how to
  correct the workflow.
- `examples/rebase-translations.yml` sets `source-repo` to the review template's example
  value; `translate setup` renders it (`generateRebaseWorkflowYaml`, sharing
  `substituteWorkflowInputs` with the review renderer) instead of copying the template
  verbatim; the harness substitutes it in the rebase workflow and checks it in both.
- `action.yml`, the action reference (rebase step 1 and its inputs table), the metadata
  contract's refusal list, `examples/README.md`, the CLI reference and the fresh-setup
  tutorial say so.

The bundle diff is mostly module order: `inputs.ts` now imports `pr-creator.ts`, which moves
modules in `dist-action/index.js`. Two builds give the same bytes, and no runtime import cycle forms
(`pr-creator.ts` reaches `inputs.ts` only through type-only imports, erased at compile time).

## Found while building

- `translate setup` writes the rebase workflow with no `docs-folder`, so an edition set up
  with lectures outside `lectures/` gets a rebase that filters on a folder it lacks and
  rebuilds nothing. Left for its own change, in the record's *Not decided*.

## Tests

24 new: 5 bundle tests in `action-rebase.test.ts` (another source refused before any read, the
comment naming the workflow's value; the same source in another case rebuilt with no warning;
no input rebuilt with the warning; a `translate forward` PR naming a fork left to its own stop;
a malformed input failing the run), 7 in `rebase-trust.test.ts` (the rule, `namesAnotherSource`
and the comment's advice), 7 of the input in `inputs.test.ts`, 4 in `setup.test.ts` (the
renderer, and a setup run with another source), and 1 drift test of the harness rendering.
Each guard was removed in turn (the rule, the warning, setup's substitution, the harness's
sed, the forward exemption, the advice) and a new test failed each time. 3,303 across 92
suites, lint and type-check clean.

## Review

Class E, a fresh Fable subagent at `74de090`: ready with nits, no must-fix, each of the PR's
claims confirmed with its own mutations. Its two should-fix items were taken: the refusal's
advice only said to regenerate the PR, which does not help when the workflow's value is the
wrong one; and a `translate forward` PR's block names its CLI clone's `origin`, so a forward
wave from a fork's clone would have failed every merge's run and lost its stale refresh, for a
PR rebase never rebuilds. Of its nits, the harness comment, the import-cycle wording and the
record's comparison with review were corrected, and `findCarryingPulls` went to the record's
*Not decided*.
