# 2026-12-15 — full project review, all 104 open issues triaged, a proposed PR order

**Trigger**: Matt asked for a complete review of the project with advice on design and
implementation, a check that every open issue is still relevant and up to date, a triage, and
a plan to open fixes for the most important ones. Checked at `b8149ee` (`main`, two commits
past v0.34.0). Nothing was changed outside this log and STATE.md: no issue was closed, edited
or commented on, no PR was opened, and no billed run was made.

## Method

Seven read-only passes, each by a fresh reviewer: three over the code (the sync and rebase
pipeline; the model-facing modules; the CLI and the infrastructure) and four over the issues
(sync and rebase, 27; review, 25; CLI, debt and trackers, 31; localisation and language, 21),
each reading the issue with its comments and then the code it names. The findings this plan
leans on were then read again in the source by the session that wrote this log. Issues in
other repositories could not be read, so anything that rests on one (the shadow window, an
editor's answer, an edition PR) rests on STATE.md.

## Health at `b8149ee`

- Build, lint and format clean. **3,196 tests across 91 suites** (3,195 pass, one skips as
  root), as STATE.md says.
- **One production advisory, new since 2026-11-15**: `ws` 8.21.1 (high), through `ink`. It is
  CLI-only (`translate review`) and absent from `dist-action/`. An in-range fix exists.
- `@anthropic-ai/sdk` is 0.131.0; 1.21.0 is published.
- No PR is open. 104 issues are open.

## Design: what the review found

1. **The entry point keeps growing.** `src/index.ts` was 1,314 lines at the July audit, 1,579
   in August and is 2,410 now; `runSync` and `rebaseSinglePR` are each about 600 lines.
   #169's slice 2 (one GitHub read layer, `src/github-content.ts`) has not started, and the
   two defects it would remove by construction are still live in rebase (below). Re-cut #169
   around the read layer and fix the two defects first, without waiting for the slice.
2. **"What this PR delivers" has four owners**: the PR metadata's `files`, the premise check's
   carrying test, rebase's declared files and the state stamp. They disagree on a failed
   lecture, which is how a change can be recorded as carried when it was not. One computed
   delivered/failed/explained record is #259's first box and the root fix.
3. **PR-body metadata is read as trusted input.** It needs one validating parser (paths
   inside the docs folder, a type enum, the source repository and model checked against the
   workflow's inputs). This also settles #169's F139 and F140.
4. **Review has no notion of coverage.** It reads only `.md` files in the docs folder, so
   every other file in a PR is neither reviewed nor a reason. A coverage record (each file is
   reviewed, deterministically excused, or a gating reason) closes that and #157.
5. **Deterministic guards are still prompt prose in three places**: preserving an edition's
   font and `# i18n` adaptations (#182), `text.usetex` in CJK targets (#181) and the
   target-local-read guard, which exists but is wired only into `forward` (#253).
6. **Fence handling is copied nine times** (four when #170 was filed), and `parseSections` is
   still blind to fences.
7. **The CLI defaults the target language to `zh-cn`** on `backward`, `status` and `forward`,
   and `status --write-state` writes that default into the edition's config (#175's F11).
8. **The verdict JSON is parsed by regex.** The installed SDK supports structured outputs,
   which would replace the three-strategy parser and most of the parse-retry code. The
   reviewer's two calls resend source and target uncached.
9. **Infrastructure**: workflow actions are pinned to mutable tags; no Dependabot,
   SECURITY.md or CODEOWNERS (the action-family package ruled on 2026-11-26, not yet built);
   the release-gate scripts under `tool-test-action-on-github/` are neither linted nor
   shellchecked; nothing in CI runs the action through `uses: ./`.
10. **Notes**: STATE.md is 566 lines against its own "~1 page", and its In flight section
    leads with work that has shipped. `REVIEW-FABLE5-2026-07-15.md` sits at the root.

## New defects, not in any open issue

Confirmed by reading the code path unless marked.

- **Rebase drops a lecture on one failed read.** In `rebaseSinglePR` the read of a lecture's
  English, and of the ToC, sits in a bare `catch` that logs and continues. The rebuilt commit
  then lacks that file and the run reports the PR rebased. Known to #169 and #259's comments
  since 2026-10-06; never fixed.
- **Rebase has no premise check.** `checkSyncPremise` is called from `runSync` only, so
  #276's second mechanism is open, and a rebase can move a state file's `source-sha` backwards.
- **A failed lecture is declared in the PR metadata**, so a later source PR that changes it
  reads the earlier PR as still carrying it and stamps state past the change (#287's class).
- **Review reads only `.md` files.** A sync PR with a clean lecture and a damaged `_toc.yml`
  can read `auto-merge` (shadow mode today, so nothing merges on it yet).
- **Review skips a file the source PR deleted even when the translation PR modified it.**
- **A non-string `summary` in the model's reply throws while the comment is rendered**, after
  both calls are paid for.
- **Review mode takes the target language from the repository name**; a repository whose
  name does not end in the code runs without the language's checks.
- **The whole-document size check under-estimates zh-cn output** (0.325 tokens per source
  character against a measured 0.49 to 0.63), so a very long lecture is admitted and then
  cut off at the cap.
- **`claude-fable-5-2` is unknown to `models.ts` and `model-pricing.ts`.**
- **A mistyped language on `\translate-resync` resyncs every language**, with a warning.
- **`translate backward` in bulk deletes the previous same-day run's reports**, and the
  folder name does not carry the language.
- **The backward timeline sorts commit times as strings**, ignoring the UTC offset, so a
  sync commit can sort before the source commit it follows.
- **`status --check-sync` and `headingmap` exit 0 when every file errored.**
- **The CLI records `source-sha` from HEAD while reading the working tree**, so a dirty
  tree yields a state file that claims a sync point never translated.
- **`forward -f` and `status -f --write-state` do not check that the path stays inside the
  docs folder**, where `init` does.
- **Two trust-boundary findings** on a public edition repository are held back from this
  public folder; they go to a private security advisory.

## Triage of the 104 open issues

**Closable now (12), on Matt's go**: #56 and #136 (superseded), #227, #204 and #82 (carried
by `D-2026-10-20-model-upgrades-measured-against-goldens` and #416), #334 (done; the
measurement is #416's), #203 (0 refusals at every rate check since v0.30.1), #256 (every
open defect is a #259 box), #307 (fixed by #433; one stale line in AGENTS.md), #391 (the
optional half moves to #175), #346 and #340 (both releases shipped; #347, #327 and #339
stand alone). **Move to another repository (2)**: #154, #239.

**P0, the success-shaped failure and verdicts that can pass a bad PR (12)**: #276 (rebase
path), #259, #169 (the rebase residue), #157, #103 (the diff-risk gate), #182, #224, #187,
and the no-run class #234, #282, #367, #415.

**P1 (25)**: #478, #253, #368, #388, #397, #295, #287, #255, #222, #90 (defects 4, 5, 7),
#175 (F11), #427, #482, #249, #417, #141, #181, #178, #347, #327, #339, #349 with #280
(no code left; the close sequence), #260, #261.

**P2 (30)**: #483, #437, #375, #216, #481, #480, #479, #251, #235, #223, #218, #155, #135,
#435, #431, #416, #399, #263, #172, #171, #170, #142, #106, #432, #414, #365, #341, #205,
#262, #176.

**P3 (23)**: #369, #343, #271, #61, #286, #238, #133, #55, #470, #428, #409, #371, #177,
#174, #173, #366, #300, #240, #229, #217, #143, #264, #257.

**Bodies out of date** (the issue stands, the text does not): #261 (box 5 shipped in #475),
#262 (title date; #283 shipped), #223 and #235 (rewrite to the residual), #287, #397, #276,
#259 (re-cut: boxes 4 and 5 done, 7 done for sync), #90, #349, #257, #263, #264, #176, #177,
#399, #409, #428, #142, #106, #178, #260, #55. #143's premise is wrong: there is no glossary
matcher, only the `context` text in the prompt.

## The PR order proposed

Each is one PR with its changelog fragment and one independent review. The first six need no
ruling, no editor and no billed run.

1. **Rebase reads fail loudly.** Record a failed English or ToC read as an error instead of
   skipping; read a renamed lecture's old English at its old path (#478); keep `resync/*` PRs
   out of the section pipeline (#169 F19). Bundle tests for each.
2. **Rebase and review trust boundaries.** The private advisory's fix, with the validating
   metadata parser.
3. **Rebase checks the premise.** Refuse a lecture whose state on `main` is ahead of the
   PR's source commit; never move `source-sha` backwards (#276's rebase path, #287's
   residual, #259 box 7).
4. **Declared equals delivered.** One computed delivered/failed/explained set; metadata
   declares only what was delivered; failed existing lectures are listed in the PR body
   (#259 boxes 1, 2, 4; #256 closes into it).
5. **Small deterministic fixes, one PR**: #90 defects 5 and 7; #170's verbatim opener;
   #171's two call sites; a mistyped resync language is refused; the size estimate uses the
   measured rate; `claude-fable-5-2` in the model and price tables; own-property language
   lookup; a non-string `summary`.
6. **CLI safety**: one language resolver (flag, then config, then an error) for `backward`,
   `status` and `forward` (#175 F11); `backward` never deletes a run; commit times compared
   as instants; a non-zero exit when every file errored; one containment helper; a warning on
   a dirty source file.
7. **The action-family package and #470**: the `ws` fix, SHA-pinned actions, Dependabot,
   SECURITY.md, CODEOWNERS, a `uses: ./` smoke with no API spend, lint and shellcheck over
   the gate scripts.
8. **Localisation that survives a sync**: the `usetex` strip (#181), then one recogniser for
   an edition's adaptation lines, re-applied before write (#182) and excused in review (#224).
9. **The target-local-read guard in sync and the bundle, and URL-form reads** (#253).
10. **Review coverage**: every non-`.md`, added or removed file is a gating reason (#103);
    ToC and `{doc}` reachability as a blocker finding (#157); pairing per file (#482).
11. **The missed-sync detector**: a scheduled check that every merged source PR touching the
    docs folder has a sync PR or a failure issue, plus the workflow's failure step (#234,
    #282, #367, #415).
12. **fr glossary v1.3** (#347, data only), then #368, #388 with #216, #222, #295, #255,
    #427's first checks, and #169 slice 2.

## Rulings this plan needs

- Whether PRs 8 and 10 may change what review reads and gates on while the shadow window is
  open (#283's change was allowed).
- #157's three design points (blocker finding or fifth boolean; partial editions).
- #222: D2 is ruled but changes what `sync-scope: all` does.
- The closable list and the two moves above.
- #257: close it and register #259 as the project, or re-cut it in place.
- #349: its three remaining steps are Matt's (the `queue: max` harness run, the edition
  workflow patches, the back-to-back merge test).

## Not done

- No GitHub write of any kind. The closable list, the body rewrites and the tracker edits are
  proposals.
- No fix was written. The ranking of findings marked "plausible" by their reviewer (the
  reviewer-prompt injection exposure, the multi-commit rebase-merge diff window) was not
  reproduced.
- STATE.md was not trimmed; only its stamp, its resume paragraph and the advisory line moved.
