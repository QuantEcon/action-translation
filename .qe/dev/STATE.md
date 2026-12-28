verified: 2026-12-27 (Next's first part, and which release the entries of In flight are in; Health & context's test count as of 2026-12-24; the rest of Next from 2026-12-15 on as of 2026-12-23; the rest of Next as of 2026-11-26; the other sections as of 2026-09-23)

# STATE

Where things stand, ~1 page. Read this first; trust it less as the `verified:` date ages.
Roadmap detail lives in the project trackers (reading order in
[`../NEXT-STEPS.md`](../NEXT-STEPS.md)), not here (PLAN.md predates them).

## In flight

- **A reply that leaves a section's subsections out (#511, #90, merged 2026-12-24 as
  `0ac61a4`, in v0.36.0).**
  The sync lost new, replaced and rewritten subsections then, and could lose the section's own
  text. It now uses nothing of such a reply: unchanged text keeps its translation and the rest is
  translated one by one. Log [`2026-12-23-subsections-left-out`](log/2026-12-23-subsections-left-out.md).
- **What the review gate counts (#507, merged 2026-12-23 as `dedc21c`, in
  v0.36.0).** A `syntaxErrors`
  reply that is not an array fails closed, and the gate counts every finding, with the 20 limit
  kept for what is published (record
  `D-2026-12-22-the-review-gate-counts-every-finding`). Both move some shadow verdicts from
  `auto-merge` to `editor` while the shadow window is open. They were first built in #504 and
  were taken out of it. Nothing sent to the model changes. Log
  `2026-12-22-review-gate-counts-every-finding`.
- **CLI safety, PR 6 of the order (#505, merged 2026-12-23 as `2b49614`, in
  v0.36.0).** `status`,
  `backward` and `forward` read the language from the edition's config and have no default; a
  bulk `backward` run keeps every earlier one, and `--resume` continues only a run of the same
  source and language; a run that did nothing exits 1; `-f` stays in the docs folder; `translate
  setup` writes `docs-folder` into the rebase workflow (record
  `D-2026-12-22-cli-never-guesses-the-edition`, log `2026-12-22-cli-safety`). #175 stays open
  for its other findings.
- **PR 5 of #257, small deterministic changes (#504, merged 2026-12-23 as `facc5e2`, in
  v0.36.0).**
  The nine items of #257's PR 5, one commit each, and the points of its review. Two more, on what
  the review gate counts, were built here and reverted: they are not items of #257 and needed
  @mmcky's ruling, so they became #507. What the gate counts is
  unchanged by #504. Nothing sent to the model changes for a current model and language: 5,012
  captured requests are byte for byte the same as at `9ec6a5c`. Two whole-document admissions
  change before the call (zh-cn's limit falls to 126,528 characters, and a resync counts its
  source alone). Log `2026-12-22-small-deterministic-fixes`.
- **Declared equals delivered (#502, merged 2026-12-23 as `b63d777`, in v0.36.0).** PR 4 of the project-review order: #259's boxes 1, 2 and 4, with #256's defects 1 and 5. A sync computes one record, each file delivered (with its companions), failed or explained, in `src/sync-delivery.ts`; the metadata `files`, the commit and the PR body come from it, every undelivered file is listed under **Files Failed**, and an unexplained file or an unaccounted path fails the run. Metadata gains an optional `failed` list, whose `isNew` paths rebase keeps out of a rebuilt ToC. Its review follow-up (#502): a failed new lecture's ToC entry is left for the editor to add back, named in the body and the failure issue; a failed rename beside a ToC change gets a warning, not a repair (#259's third box); a new lecture a check held back is treated as new, and a rename only when the edition answers 404 for both its names. Record `D-2026-12-22-companions-accounted-not-declared`; log `2026-12-22-declared-equals-delivered`. Four scenarios ran live on the zh-cn test lane on 2026-12-23 (its log).
- **A rebuilt PR's `_toc.yml` (#508, #259's ToC box, in part; merged 2026-12-23 as `f2bf941`, in
  v0.36.0).** A rebuild
  took the source's ToC at the PR's own commit, so a PR rebuilt after a later one had merged dropped
  that one's lectures. It now merges in what `main` gained since the PR opened (record
  `D-2026-12-23-a-rebuilt-toc-is-merged-with-main`). Sync mode still writes the source's ToC.
  Editions still merge sync PRs oldest first: out of order, the older one's rebase can stop (#276,
  #287). Log `2026-12-23-rebuilt-toc`.
- **A rebase's commit is retried when GitHub does not see its new tree yet** (#510, merged
  2026-12-23 as `b6c82f8`, in v0.36.0). It stopped one PR of the second v0.35.0 rebase on lecture-python.zh-cn. Log
  `2026-12-23-commit-retry`.
- **Rebase and the bibliography, #368 (#503, merged 2026-12-23 as `9c1c830`, in v0.35.0).** Two
  defects. A rebuild dropped the `.bib` entries of the lectures a PR adds
  (QuantEcon/lecture-python.zh-cn#340, #337, #320 and #315 lost theirs on 2026-12-22); it now carries
  them, and restores them on the next rebuild. A PR in conflict on the bibliography alone was
  skipped; rebase now merges `main` into its branch, with no model call and no rebuild, so hand
  edits are kept (record `D-2026-12-22-bibliography-overlap-merges-main`). Ten zh-cn sync
  PRs declared lectures their diff did not hold, 26 in all on 2026-12-22; the merge's comment names
  them, and v0.35.0's first rebase there brought some back. A `_toc.yml` both sides changed is
  merged too, in its own commit. Log `2026-12-22-rebase-bibliography`.
- **zh-cn parentheses and role spacing (#499, merged 2026-12-22 as `9ec6a5c`, in v0.35.0).** zh-cn gets a full-width-parentheses rule that keeps ASCII for notation, and its spacing rule now asks for a space on both sides of an inline role. Matt's ruling, at project-translation's request, as insurance alongside its edition sweep (record `D-2026-12-22-zh-cn-parentheses-and-role-spacing`). The zh-cn request changed with it, so v0.35.0 had the full gate and §4b's rate check, and passed both.
- **#344 `sync-scope: existing` — #376 (2026-10-19), released in v0.30.0 (2026-10-22)**; #344
  is closed. A partial edition syncs only the lectures that have a state file on its default
  branch; the check lives in `src/sync-scope.ts` so D2 (#259) can reuse it, and the input is a
  thin switch around it (record `D-2026-10-19-sync-scope-existing-reads-state-files`). Folded
  in on 2026-10-19: #380 (`status --write-state` refuses English changes not yet carried, until
  `--carried`) and #387's scoped half (a scoped run that passes without a PR closes the stale
  failure issue; the `all` half is built in #472). The harness scope smoke passed on all
  three lanes on 2026-10-22, at `b747bf8` (results in log `2026-10-19-sync-scope-harness-handover`,
  #377). Ruled on
  2026-10-19, in the records: a state file counts by existence (the CLI's reader gets fixed
  instead, #381, #379); retirement condition 3 is a required CI state check, built on #370
  with #385; lecture-at-a-time tooling goes into the CLI first
  (`D-2026-10-19-lecture-at-a-time-tooling-is-cli-first`). ml's `main` still has no state file
  beside its five translated lectures, so their backfill must precede ml's sync workflow
  (lecture-python-programming.ml#55 carries `python_by_example` forward, then ml#56 writes the
  state files). On 2026-10-20 a trace of what sync does with a lecture the source removes filed
  #396–#401 and added one line to #376's action reference: under `existing`, a rename whose old
  path has no state file is skipped, so the old file stays where it was.

  Logs `2026-10-19-sync-scope-existing`, `2026-10-20-lecture-removal-gaps`.
- **zh-cn sync failures, triaged 2026-11-04.** **#418**: the section output cap cut off the two
  longest `## Exercises` in the estate; **PR #419** (merged 2026-11-05 as `2ab18cd`, not yet
  released; #418 closed with it) gives a section its document's cap.
  **#420**: update mode diffs from English the translation never carried, so a lecture whose
  previous sync PR is open, or whose last sync failed, fails every later sync; no PR yet. 32 of
  the 35 lagging zh-cn lectures sit in zh-cn#308/#310/#311/#312, unreviewed. #423 merged
  2026-11-05 (`2ce27b3`), but the editions run `@v0`, so until a release carries it each merge
  runs the old rebase: merge them one at a time (or pause `rebase-translations.yml`). Logs
  `2026-11-04-whole-document-and-rebase`, `2026-11-05-redraw-draw8-merges`.
- **Hardening project #349** (created 2026-10-06 from the 2026-10-05 codebase review). It has two
  work items:
  - **#348 is fixed on `main`, not yet released.** `translate forward` passed display labels
    where language codes are expected, so its resyncs sent no glossary terms and no language
    rules. It now passes the codes and logs what each request carried, and a glossary with no
    term for the requested code warns on every path. Forward runs are open again from a `main`
    build; the CLI runs from a checkout, so they need no release.
  - **#280** (adopted): rebase moves a PR branch in one step and queues its runs. **PR #423**
    (merged 2026-11-05 as `2ce27b3`, not yet released) builds one Git Data API commit on the
    `main` SHA pinned when a PR's rebase begins, moves the branch once, reads the PR back, and
    adds `queue: max` to the rebase template. #280 closes only after the release, then the
    edition patches, then a harness back-to-back merge test, in that order (PR body; log
    `2026-11-04-whole-document-and-rebase`).

  The review's evidence for other open issues went as comments on #90, #154, #169, #170, #259,
  #261, #281 and #325; the per-finding disposition is in `log/2026-10-06-review-followup.md`.
- **Claude 5.5 upgrade (#342, #334) — engine support in #394 (2026-10-19), measurement tooling
  in #395, both released in v0.30.0 (2026-10-22); #342 is closed.** The engine runs `claude-sonnet-5-5` (`between_tools`, effort `high`) and
  `claude-opus-5-5` (adaptive, effort `medium`) through a per-model request policy in `models.ts`,
  and a refusal now fails the file (R12). The default stays `claude-sonnet-5`. #395 adds what
  the measurement needs: `translate init --report-json`, one price table (`model-pricing.ts`) and
  a classified `rate-check.sh` that draws the tested engine's own default model; its one-off
  experiment was dropped before merge. The flip waits on a `model-eval` report against the
  standing golden set in QuantEcon/benchmark-action-translation (decision
  `D-2026-10-20-model-upgrades-measured-against-goldens`). The billed runs need an API key, so
  they are @mmcky's (handover `log/2026-10-20-claude-5-5-eval-handover`). #342's live check
  passed on 2026-10-22, before merge: one zh-cn draft of `game-theory.md` each from
  `claude-sonnet-5`, `claude-sonnet-5-5` and `claude-opus-5-5`, all delivered with the source's
  structure. Decisions `D-2026-10-19-per-model-request-policy` and
  `D-2026-10-19-opus-5-5-for-bulk-seed`; logs `2026-10-19-claude-5-5-engine` and
  `2026-10-20-claude-5-5-eval`.
- **Claude 5.6 models (#498, merged 2026-12-22 as `540b5ee`, in v0.35.0).** Sonnet 5.6 and Opus 5.6
  were released on 2026-12-21. The engine recognizes and prices both: `claude-sonnet-5-6` runs
  adaptive at effort `low`, since it rejects `disabled` and `between_tools`, and
  `claude-opus-5-6` takes Opus 5.5's policy (decision `D-2026-12-22-sonnet-5-6-adaptive-low`).
  It also corrects Sonnet 5.5's cache-read price. The default stays `claude-sonnet-5`. `model-eval`
  is built, in QuantEcon/benchmark-action-translation (its #1, merged 2026-12-22; the repository was
  named test-action-translation until 2026-12-23). Next is @mmcky's billed run of `claude-sonnet-5`
  against `claude-sonnet-5-6`.
  Sonnet 5.6 replaces 5.5 as #416's candidate. Log `2026-12-22-claude-5-6-models`.
- **fr typography fixes #324 and #325** (filed 2026-09-23 from the French editor's second
  round) — both open, with no branch: the two branch names recorded here before do not exist
  on origin (checked 2026-11-04; `fix/french-typography` is the July typography work). **#324**
  sets the `fr` elision apostrophe before inline markup to U+2019; **#325** stops U+00A0
  being inserted inside raw `<style>` blocks. #422's head restore (merged 2026-11-05) keeps a
  pre-title `<style>` block byte for byte on the whole-document paths, but not on UPDATE.
  The fr edition already carries both defects, so each fix comes with a one-off edition repair.
  Also held for measurement from the same round: the *Ramasse-miettes* and *Renvoyer* pins.
- **#326 and #203 — the whole-document paths: repaired in code on `main` 2026-11-05, not yet
  released.** #421 (`fe9700e`) unwraps a whole-document response wrapped in a code fence before
  the guard (#363, closed), on init, forward and sync's new files. #422 (`bd24fca`) writes the
  source's head, refuses a second or broken front matter (#326 and #288, closed), and refuses an
  output that ends inside a fence its source closes. The French redraw at #421's head delivered
  18 of 24 `python_essentials`/`python_oop` drafts (v0.29.4: 3 of 23). The capture of its
  refusals found a front matter opened with a bare fence in place of `---`: #421's unwrap reads
  it as a wrapper never closed, and only #422's head restore writes it correctly (log
  `2026-11-05-redraw-draw8-merges`). **#203 stays open for the residual.** At v0.29.4 `init`
  refused `game-theory.md` (scenario 17) on ~4% of zh-cn draws, each with #203's "transposed"
  shape, consistent with the wrap; the next release's 4b check prints `fence unwrapped` and
  `head restored` per cell and should show those unwrapped. The W5 box on #263 holds the
  fallbacks (the anti-wrap prompt line, a bounded retry).
- **#327 — narrowing `fr.additionalRules[2]`, measured 2026-09-23**: at 12 draws per arm per
  lecture the narrowed rule keeps 152/152 instructions imperative (current rule: 0/99),
  « On pose » 12/12, overshoot 0 in 36/36 draws — but the "Your first task" criterion fails:
  only 4/12 avoid « Votre (première) tâche » (« Votre première tâche consiste à… » in 6/12).
  One phrase to add, then re-measure `python_by_example` and run the blind pairwise judge; the
  result goes on #327.
- **ml calibration: round 5 (`pandas`) is merged and its repairs shipped in v0.29.5
  (2026-10-19); round 6 (`intro`, lecture-python-programming.ml#58) is reviewed (approved
  2026-11-01, two suggestions, not yet applied; dispositions in log
  `2026-11-04-whole-document-and-rebase`); the editor's
  ml#57 answers (2026-10-20) are encoded in code (#403, merged 2026-10-20 as `888cdb7`); of
  the held rule edits, rule 8 passed its arm and merged as #404 (`88c132c`, shipped in v0.29.6),
  and rule 12 was withdrawn.**
  - **Round 4.** The editor's 73 suggestions on `numpy` (lecture-python-programming.ml#23:
    touch rate 67% → 51%, lines accepted 22 → 70) are applied and merged as `7e373de`.
    Their questions are on ml#25; ml#14 (exercise blocks restored) merged 2026-10-06 as `bd929ff`.
    Dispositions: QuantEcon/project-translation `reports/2026-09-28-ml-numpy-review-disposition.md`.
  - **Engine outcome: code, not prompt.**
    - **#331** (`d9b243c`) adds the comma-splice lint and a fourth `ml_repair` repair, and
      rebuilds `ml_metrics`' prose scanner.
    - Its regeneration test (**#333**, arm `2026-09-28-round4-splice-repair-eval`) ran on 18
      fresh drafts. The split is preferred 68 : 8 by a reference-free Opus 5.5 judge
      (20 : 0 on `functions`, a lecture it was not built from) and 60 : 21 against the
      editor's text; all 81 splits pass a two-reader screen. The splice rate falls 17.3 → 10.7
      per 100 lines on `numpy`, still above the editor's 2.8, so the repair covers only part of
      the class.
  - **Prompt.** Of four trims measured before release (arm `2026-09-28-round4-prompt-trims`,
    192 drafts), only the rule-19 exception ships: **#335** (`7d58e01`, in v0.29.4).
    - It takes "have already seen / met" to `കണ്ടുകഴിഞ്ഞു`: `numpy` 0/19 → 23/23,
      `python_essentials` 4/12 → 10/12.
    - Watch item: it also turns the simple past at `numpy` 864 into the completive.
    - The three deletions (rule 12's "and em-dashes", rule 18(a)'s "always after
      `എന്നത്`", the glossary ban on `പ്രവർത്തിക്കുന്നു`) raised bare endings before code
      cells from 42% to 75% (p = 0.017) and were rejected. A deletion is not inert.
  - **Round 5** (`pandas`, lecture-python-programming.ml#26) was generated at `@v0`
    (v0.29.3): the cleanest of three drafts, with 11 scripted repairs disclosed. The arm is
    `2026-09-28-round5-pandas-v0.29.3`. No regeneration is needed for #335, which touches
    no sentence in `pandas`.
  - **Round 5** (2026-10-19). The editor's 85 suggestions on `pandas` are applied and merged as
    `5378fd3`; questions on ml#57. The convergence series reversed under one method (touch
    rate 67% → 51% → 68%, median similarity 0.82 → 0.90 → 0.86), yet every encoded class
    held and all 11 disclosed repairs were kept: the regression is over-translation of
    everyday words (24 flags to English, 3 the other way), splitting past the pronoun subset
    (7 of 8 lint sites) and word order. Dispositions: QuantEcon/project-translation
    `reports/2026-10-19-ml-pandas-review-disposition.md`.
  - **Engine outcome, again code:** the round-5 repairs PR (branch `ml/round5-pandas-repairs`)
    widens the splice repair to any finite-verb comma followed by a continuing clause (guards
    from the editor's five pages), restores the discourse formulas source-gated (*In fact* failed
    3/3 draws despite rule 8), commas multi-word `-ഉം` pairs, adds the round's over-translations
    to the lint, and ships glossary v0.8.0 (pins *efficient*, *convenient*, *satisfy*,
    *compare*, *success*; *work* unpinned). Fixed point on the merged `numpy`, `matplotlib`
    and `pandas`; 31 fixture tests.
  - **ml#57's answers (2026-10-20), encoded in code.** Q1: short label bullets stay English as
    a general rule — `is_label_list` and a sixth `ml_repair` repair, source-gated (decision
    record `D-2026-10-21-ml-short-label-bullets-stay-english`). Q2: always a comma on
    case-marked `-ഉം` pairs — the `-ഉം` repair widened. Fixed point on the reviewed pages
    except `numpy` 840/902 (edition fix lecture-python-programming.ml#59) and `functions`
    279–280 (round 2 predates the ruling; left as approved); 40 fixture tests.
  - **Open, in order:**
    1. ~~Merge the ml#57 PR~~ (#403, merged 2026-10-20).
    2. Prompt edits held for a re-drawing release, measured 2026-10-21 (arm
       `2026-10-21-held-rule-edits`; verdict in `log/2026-10-21-ml-held-rule-edits-handover.md`):
       - **Rule 8 passed** and merged as #404 (`88c132c`): *now* by sense mid-sentence (ml#25 Q3;
         3 round-5 flags) and its list (*In essence*, *In practice*).
       - **Rule 12's label-bullet edit (ml#57 Q1) failed** and is withdrawn. On its own it
         raised parity refusals on `functions` (1/49 → 7/31) and the bare-endings mode. It
         waits on the editor's answer about lists that complete their lead-in's sentence (a
         question drafted for the round-6 questions issue), and is then re-worded and
         re-measured with `functions` at ≥ 24 draws per arm.
       - The rule-2 arm is still to run. The round-4 lexical repairs (*see* → `നോക്കുക`,
         adverbial *element-wise*, standalone `മുൻ`) and the bracketed-paragraph stop are
         still open and had no site in `pandas`.
    3. ~~Merge #301's lowercase-opener lint before round 7 is seeded~~ (#426, merged 2026-11-04
       as `9526671`). `lowercase_initial` at `main` now flags a lowercase opener with a
       Malayalam suffix outside list items (round 6's `economics-ലും`), a class every earlier
       lint-based draft choice was blind to, and the terminal-punctuation lint skips pipe-table
       rows; 42 fixture tests.
    4. Round 7 at v0.29.6, the release that carries rule 8, after the round-6 review. Round 6
       (`intro`, ml#58, seeded at v0.29.5) is not re-seeded (Matt, 2026-10-21): `intro.md` has
       no rule-8 site.

    Logs: `2026-09-28-ml-round4`, `2026-10-19-ml-round5`, `2026-10-21-ml57-answers`. Opus 5.5
    is scoped separately as **#334**.
- **Tracker #257 is parked** (2026-10-04, @mmcky: relevant, not urgent). It resumes when a
  release is assigned to W1, and its next planning session re-cuts it to W1 alone; the notes for
  that re-cut are in the 2026-10-06 comment on #259. The text below is as of 2026-09-23.
- **Tracker #257's plan, now parked** (2026-08-10 backlog review; supersedes #94/#198):
  all 67 open issues triaged and verified against v0.25.0, phases W0–W6 filed as
  sub-issues #258–#264. The dominant failure shape it names: **the failure path produces
  a success-shaped artifact** (#90-class). Doctrine: decisions and external clocks first;
  detection before repair; foundations before dependents. Its `## Where we stand` section is
  stamped 2026-09-01 and has drifted (latest release v0.27.0, W1 → v0.28.0) — re-stamp it.
- **W1 (#259) is the next P0** — declared-vs-delivered assertion + TOC structured merge,
  last targeted at **v0.30.0**, which shipped without it (retargeted on #259 as v0.28.0 and
  v0.29.0 shipped Malayalam rounds instead; the issue title still says v0.27.0). 0 of 7 boxes done. Fully unblocked; the one
  gate is #169 first or alongside. Scope grew 2026-08-19: a stale-resync detection box and the
  both-directions rule on the assertion (`files[]` under-declares: bib + state delivered
  undeclared). Two 2026-08-20 proposals on #259 are not yet in the box text: re-specify the
  stale-resync box as source snapshot vs source `main` (the #276 ruling), and bring all
  localisation detection (`_toc.yml` part captions + figure captions, one
  `checkLocalisationParity`) into W1.
- **#169 is the W1 gate, one slice per PR — only slice 1 so far.** Slice 1 landed 2026-08-19
  (#278, `228a317`) and nothing has moved since (no #169 PR; `src/github-content.ts` does not
  exist at `16e50f6`). Slice 2 (`src/github-content.ts`) is next, then the `metadata.mode`
  dispatch (F19) and the tri-state metadata parser (F139/F140). **The pattern each
  remaining slice follows**, established by slice 1: pass runtime-derived values in as
  arguments rather than importing them — `import.meta.url` lives alone in
  `src/runtime-paths.ts` (F123) on the Action side, which is what makes `src/action/*`
  loadable under Jest's CJS registry. **Verify against the built bundle rather than
  asserting**: identical `core.setOutput` set before/after, `action.yml` entry
  untouched, `import.meta.url` resolving through the same esbuild banner (so
  `../glossary` still lands on the repo-root glossary). **And grep for comments that
  explain whatever moved** — slice 1 left two files asserting that `index.ts` holds
  `import.meta.url` after it no longer did; nothing but a grep catches that.
- **#276 (sixth instance of the class, resync path)** — `\translate-resync` regenerates from
  the source PR's merge-time snapshot; fired in the field 2026-08-18. Fully measured 2026-08-19
  (ledger in #276); fallout repaired and byte-verified the same day (fa#158, fr#38 merged;
  recorded-vs-actual mismatch set zero). **The blanket moratorium was lifted 2026-08-20**
  (ruling on #276) and replaced by a precondition: `\translate-resync` only when no file of the
  PR has advanced on source `main` since it merged, i.e. for every path
  `git rev-list --count <mergeSha>..origin/main -- <path>` is zero. It is no longer the
  documented recovery — use `translate forward`, or `init -f` for an
  absent lecture, and never regenerate a natively-reviewed one — but the failure-issue template
  in `createFailureIssue` still prescribes it unconditionally (#281). The fix is re-specified as
  source snapshot vs source `main` (English against English), and `mode: rebase` reads the same
  frozen snapshot.
  The bug stays open; W1's stale-resync box carries the guard.
- **Japanese (`ja`) — #69 merged 2026-10-22 (`301ea73`) and released in v0.30.0**, carrying
  the #337 rulings: `ja.json` v1.2, nine `ja` rules, decision records
  `D-2026-09-01-ja-terminology-policy` and `D-2026-10-22-ja-house-style`; #338 is closed. The
  programming terms (#339) and the Japanese release (#340) follow, and no Japanese lecture is
  drafted before #339. A `ja` harness lane would put the Japanese Action path into every gate;
  it needs a `test-translation-sync.ja` target repo, and is worth adding with #340. The
  Wikipedia cross-check idea is #300.

## Recently landed

- **2026-11-05 — five PRs merged, not yet released**: #419 `2ab18cd` (a section gets its
  document's output cap, #418), #421 `fe9700e` (the whole-document fence unwrap, #363), #422
  `bd24fca` (the source's head; the front-matter and fence rules; #326, #288), #423 `2ce27b3`
  (rebase moves a PR branch in one step and queues its runs, #280), #424 `1c0b20b` (a PR merged
  from a fork needs `\translate-resync`, #415). Log `2026-11-05-redraw-draw8-merges`.
- **2026-10-22 — v0.30.0 released** (release PR #410 `c9a40bc`; payload #394 `999bffa`, #69
  `301ea73`, #376 `9b0730f`, #395 `482b4d9`, #408 `126efe8`): Claude Sonnet 5.5 and Opus 5.5
  selectable, a refusal fails the file, SDK 0.131.0; Japanese; `sync-scope: existing`;
  `init --report-json` and a classified rate check; #362 and #407. §4a 84/84 at the tag, §4b
  0/12 on every lane, `@v0` smoke passed. Log `2026-10-22-v0300-release`.
- **ml rule 8 takes *now* by sense (#404, `88c132c`, 2026-10-21)** — *now* meaning "next, let's
  move on" → `ഇനി` mid-sentence too, `ഇപ്പോൾ` only for "at this moment"; *In essence* and
  *In practice* kept English. Measured before merge (arm `2026-10-21-held-rule-edits`, 193 drafts):
  targets moved, terminal punctuation and refusals held at 48 v 48 on `functions`. The rule-12
  label-bullet edit measured with it was withdrawn. Shipped in v0.29.6. Log
  `2026-10-21-ml-held-rule-edits-handover`.
- **ml round-5 repairs and glossary v0.8.0 (#372, `6624fe9`, 2026-10-19)** — the widened splice
  repair, the source-gated discourse-formula restore, multi-word `-ഉം` commas, the over-translation
  lint, and glossary pins for *efficient*, *convenient*, *satisfy*, *compare*, *success* (`work`
  unpinned). Experiment tooling plus the glossary; no `src/` change. Shipped in v0.29.5. Log
  `2026-10-19-ml-round5`.
- **Dependency security update (#360, `823a8fa`, 2026-10-09)** — `js-yaml` 4.3.2 and `undici`
  6.29.0, in range, which clears both high-severity production advisories (#359). Shipped in
  v0.29.5.
- **Release step 4b failure procedure (#357, `0178ec7`, 2026-10-09)** — when a rate-check cell
  fails, draw a same-day control at the previous tag before holding the floating tag; decision
  `D-2026-10-09-rate-check-failure-control`. The CLI's refused draws report `Tokens: 0`; that
  is #356.
- **2026-10-09 — v0.29.4 released** (release PR #354 `fcee846`; payload #291 `a872b53`, #289
  `e084e19`, #335 `7d58e01`): translated `_toc.yml` part captions survive a sync (#254), a
  failed new lecture's TOC entry is removed from the sync PR (#156), and the `ml` rule-19
  completive. §4a 84/84: 28/28 delivery + 28/28 `engineVersion: 0.29.4` verdicts per lane,
  scenario 17 delivered on all three lanes; the flat harness TOCs exercise the new target
  fetch, not the caption carry-forward. 4b went over threshold on zh-cn (2/12), and was judged
  pre-existing (see the #203 bullet). `v0` = `v0.29` = `fcee846`; `@v0` smoke `engineRef: v0`
  on all three lanes. Tally on #354; log `2026-10-09-v0294-release`.
- **#289 and #291 merged 2026-10-09** (kp992's contributor PRs, upgraded in place in the
  2026-09-01 sweep; shipped in v0.29.4). **#291** (`a872b53`, the #254 interim) carries the
  target's part captions forward in `src/toc-captions.ts`, matching parts by shared lectures and
  substituting only the caption lines. Its body's negated closing phrase closed #254 on merge,
  as predicted; the structured TOC merge that is #254's end state stays in W1 (#259). **#289**
  (`e084e19`; #156 closed on merge) splices a failed new lecture's entry out of the sync PR's
  `_toc.yml` and lists it in the PR body. It merged second, so its branch took `main` first, with
  a test of the two together: caption merge, then entry filter, hands back the target TOC byte
  for byte.
- **ml rule-19 exception (#335, `7d58e01`, 2026-09-28, released in v0.29.4)** — "have
  already seen / met" takes the completive `കണ്ടുകഴിഞ്ഞു`. It was measured in a four-arm,
  192-draft arm with three proposed deletions, which regressed terminal punctuation and were
  not shipped.
- **ml arms: #331 regeneration test, round-5 seed (#333, `866f91a`, 2026-09-28)** — the
  splice repair wins blind pairwise judgements on fresh drafts; `pandas` is sent as ml#26.
- **ml splice lint + repair, prose scanner rebuilt (#331, `d9b243c`, 2026-09-28)** —
  `comma_splice_resumptive` / `comma_splice_watch` / `comma_splice_rate` in `ml_metrics.py`
  and a fourth deterministic repair in `ml_repair.py` (finite verb + comma + resumptive pronoun
  → full stop). The scanner now reads `(` paragraphs and prose-directive bodies, follows
  CommonMark fences, and checks punctuation at paragraph ends and capitalisation at starts; the
  future-hortative watch is retired. 16 stdlib tests (`test_ml_lints.py`) from the editor's
  own lines. Experiment tooling only; promotion into the engine is #260.
- **`.dev/` → `.qe/dev/` (#314)** — the notes convention moves inside `.qe/`, the repository's
  QuantEcon folder, per the QEP-7 draft (QuantEcon/qeps#40): `.qe/README.md` states the folder's
  contract, `.qe/project.yml` points the `qe` workplan skills at tracker #257 (at both trackers
  since #350), and nothing under `.qe/` is git-ignored — working files live outside the tree
  (decision records `D-2026-09-21-notes-move-to-qe-dev`, `D-2026-09-21-no-scratch-in-tree`).
  Raw `log/` and `decisions/` entries keep their historical `.dev/` mentions.
- **2026-09-23 — v0.29.3 released** (release PR #329 `16e50f6`; payload #328 `a4fe00a`, on top
  of #322 `079b3c7` and #323 `ede10e6`): `fr` glossary v1.2 from the French editor's second
  round (Namespace → Espace de nommage, Heads → Face, the standard-normal context; the edition
  was aligned first in lecture-python-programming.fr#81), the harness post-reset check (#322,
  for #321) and the release rate check, step 4b (#323, for #320). §4a 84/84: 28/28 delivery +
  28/28 `engineVersion: 0.29.3` verdicts per lane, scenario 17 delivered on all three lanes;
  the first 4b rate check (`game-theory.md`) refused 0/12 on zh-cn, fa and ml.
  `v0` = `v0.29` = `16e50f6`; `@v0` smoke `engineRef: v0` on all three lanes. Tally on #329.
- **2026-09-21 — v0.29.2 released** (release PR #318 `5f74d74`; payload #317 `62504c1`, on #315
  `cd41558`): the scope sentence on the `ml` exercise rule that v0.29.1's failed gate called for
  (scenario 17 refused 5/12 at v0.29.0, 11/12 at v0.29.1, 0/24 with the sentence), carrying the
  editor's round-3 answers. §4a 84/84, `@v0` smoke clean — tally on #318. v0.29.1 (#316
  `7fe78a5`) stays tagged, never released: gate 83/84, CHANGELOG `[YANKED]`, log
  `2026-09-21-v0291-gate-scenario17`.
- **2026-09-18 — v0.29.0 released** (release PR #312 `a6fda54`; payload #311 `847ca9f`): ml
  native-review round 3 encoded (rules 23 → 27, glossary v0.6.0; lecture-python-programming.ml#13
  merged `a24e925`), the `style_examples` glossary mechanism shipped without data (every example
  set judged 50 : 50 held out by the blind pairwise judge), decision record
  `D-2026-09-18-ml-further-reading-lists-stay-english`. §4a 84/84, tally on #312. Log
  `2026-09-18-ml-round3`.
- **2026-09-14 — v0.28.1 released** (fix #308 `aae38d1`; release PR #309 `3de9024`): sync fires
  only for PRs merged into the default branch — `branches: [main]` in every published template
  (the sweep test enforces it) plus a `mergedIntoDefaultBranch` backstop — after
  lecture-python-programming#629 merged into `jb2` fired all three deployed syncs. The three
  stray PRs (lecture-python-programming.fr#79, .fa#166, .zh-cn#105) closed unmerged; the filter
  merged into the deployed workflows (lecture-python-programming#630, lecture-python-intro#846,
  lecture-python.myst#1056). §4a 84/84, tally on #309. Log `2026-09-14-jb2-sync-fallout`.
- **2026-09-03 — v0.28.0 released** (#303 `07e7c64`; release #304 `9284fbc`): the Malayalam
  editor's ml#12 answers encoded and the verbatim exercise-family policy enforced in code
  (`verbatim-directives.ts` on all three write paths + the `verbatimDirectives` review
  diff-check; `D-2026-09-03-ml-all-exercise-content-stays-english` supersedes the 09-01
  record), glossary v0.5.0, rules 24 → 23, harness scenario 28. §4a 84/84, 28/28 per lane;
  tally on #304.
- **Older releases** (detail in CHANGELOG, git history and `log/`): v0.27.0 = ml round 2
  (#297) + prompt caching on every translator call (#293) + `tool-review-injection/` (#285),
  gate record on #298; v0.26.0 = ml round 1 (#272, regeneration-verified #273) + verdict
  provenance (#247) + harness scenario 27; v0.25.0 = trust-gated resync + templates (#192),
  bibliography backfill (#117), deletion partitioning (#210), one-version E2E harness (#202);
  v0.24.0 = tech-debt Wave 1 (#158–#168, 51 findings); v0.23.0 = glossary resolution fixed
  both halves + diff-check provenance split; v0.22.0 = verdict v2 + `auto-merge-mode: shadow`;
  v0.21.0 and earlier per CHANGELOG.

## Blocked

- Nothing hard-blocked. Language PRs wait on native-speaker review (external cadence).

## Next

**Resume here (2026-12-27, v0.36.0's release PR open):**

*Next*: **v0.36.0** carries everything since v0.35.0: #502, #504, #505, #507, #508, #510 and
#511. Until it is released the editions run `@v0` at v0.35.0. §4b, the rate check, is not run
for it, on @mmcky's word (2026-12-27): the requests that `init`, sync and review build are byte
for byte those of v0.35.0 (260 compared), and the parity check on a whole-document reply is
unchanged. What did change is outside what §4b draws: the size check before the call (#504), the
calls after a reply that leaves subsections out (#511), and the timeline in `backward`'s prompt
(#505). After the PR merges, each on @mmcky's go: tag; §4a at the tag with `check-state-keys.mjs
--expect-full`; a merge test at the tag on the zh-cn test lane, since the gate never runs rebase
mode, with three PRs merged back to back and one left open that overlaps only the second, which
is also the test #280 waits on; `v0`; the `@v0` smoke; `gh release create`. Editions merge sync
PRs oldest first: out of order, the older one's rebase can stop (#276, #287), or, until `v0`
moves, drop the newer one's lecture from `_toc.yml` (#259). #501 waits on the native reader. The
seven editions' rebase workflows have PRs open for `source-repo` and `queue: max`.

**Before it (2026-12-24, v0.35.0 released):**

*Released, 2026-12-23*: **v0.35.0 is released** (#506, `a167e1b`), and `v0` points at it. It carries
#493, #496, #497, #498, #499 and #503. §4b read 0 of 36, run at `9c1c830` before the tag; §4a
read 84 of 84, 83 PASS and #375's WARN, and `state keys kept: 42 across 84 PRs — PASS`; a rebase test
at the tag and the `@v0` smoke passed. The first rebase on an edition, after
QuantEcon/lecture-python.zh-cn#311 merged, ran with no error. Log `2026-12-23-v0350-release`.

**Before it (2026-12-22, v0.34.1 released and the order's first PR merged):**

*Released, 2026-12-21*: **v0.34.1 is released** (`f8f01df`), a security release for advisory
GHSA-hvmg-wf73-37fx, now published: rebase acts only on the edition's own translation PRs, and
validates their metadata before using it. `v0` points at it. §4a read 84 of 84, 83 PASS and
#375's WARN, and `state keys kept: 42 across 84 PRs — PASS`; §4b was not run (no key on the
laptop, and nothing that reaches the request changed since v0.34.0); the `@v0` smoke passed.
Log `2026-12-21-v0341-release`.

*Merged, 2026-12-22*: **the first PR of the order**, #493 (`2fb170f`), #492 rebased onto
v0.34.1. Rebase stops when it cannot read a file the PR carries, where it rebuilt the PR without
it; reads a renamed lecture's earlier English at its old path (#478, closed); and leaves an
overlapping `translate forward` PR's branch alone, with a comment (#169 F19, Matt's ruling of
2026-12-16). Its harness test passed on the zh-cn lane. Logs `2026-12-16-rebase-reads` (the
change) and `2026-12-21-v0341-release` (the rebase, the test and the merge).

*Plan, 2026-12-21*: #257 is re-cut in place to the review's order (Matt's choice over closing it
for #259). PRs 1 and 2 are done; **PR 3, rebase's premise check (#276's rebase path), leads**.
Left from the release: a follow-up issue on what the fix leaves open, and a runner for §4b.

*Merged, 2026-12-22*: **PR 3 is #496** (`48e7dd2`, in v0.35.0): rebase runs sync's premise
check on `main`'s state files before any model call and stops a PR's rebuild for a lecture
behind a change no open PR carries (#287) or whose state on `main` is at a later commit
(#276), so `source-sha` never moves backwards; out-of-order sibling merges now stop the older
PR's rebase (`D-2026-12-22-rebase-checks-the-premise`). Its zh-cn live test stopped a rename
onto a newer copy and rebuilt its sibling. #276 and #287 stay open. Log
`2026-12-22-rebase-premise`.

*Merged, 2026-12-22*: **#495's option 2 is #497** (`aa76afc`, in v0.35.0): rebase
mode reads `source-repo` and refuses a PR whose metadata names another source repository;
optional, with a warning, until the editions' workflows name it, which is edition work
(`D-2026-12-22-rebase-names-its-source-repo`). Log `2026-12-22-rebase-source-repo`.

**Before it (2026-12-15, full review at `b8149ee`):**

*Review, 2026-12-15*: the whole project and all 104 open issues were reviewed read-only; the
design findings, the defects no issue holds, the triage and a proposed order of twelve PRs are
in log `2026-12-15-project-review`. Nothing is built and no issue was touched: the closable
list (12, plus 2 to move) and the rulings the plan needs wait on Matt.

**Before it (2026-11-26, v0.34.0 released):**

*Released, 2026-11-26*: **v0.34.0 is released** (#489, `d1d07b9`), and `v0` points at it. It
carries the overnight stack (#471–#476), the #477 change (#487), #468, and the #290 harness check
(#488). §4a read 84 of 84, every verdict PASS (no #375 WARN), and
`state keys kept: 42 across 84 PRs — PASS`, so #290 closed; §4b read 0 of 36; the `@v0` smoke
passed on all three lanes. lecture-python-programming.fr's typography heal (#324) landed first,
as lecture-python-programming.fr#118. Still open: #325 (fr's `<style>` repair, an edition PR
by `mini:project-translation` now that `v0` has moved) and #324 (closes with it). Log
`2026-11-26-v0340-release`.

*Merged, 2026-11-26*: **the overnight stack, #471 to #476, is squash-merged on `main`**, in
order, by the PR organiser on Matt's yes, each pinned to a head whose tree equals the one
reviewed (log `2026-11-26-overnight-stack-merge`): #471
`8d2926a`, #472 `ebfc475`, #473 `cd1adb5`, #474 `c740b97`, #475 `eaf9062`, #476 `36d1a77`.
v0.34.0 is released (above); the editions run it at `@v0`. Closed: #465, #390, #383, #382 (#471); #466, #92, #387 (#472); #384, #356,
#364, #430 (#473); #284, #283 (#475); #467 (#476). #474 closes nothing yet: #324 and #325 each
wait on a fr-edition repair. Still open from the stack: #290 (its harness exercise), #223 (its
"unlocated" remedy), #391 and #428 (their other halves), #399 and #409 (in part), #261 (box 5
built). Filed during it: #477 (the finding cap can drop the gating finding), #478 (rebasing a
renamed lecture fails with a missing-title error), #482 (#283's per-file pairing) and #483 (a
way out of the #467 stop). Matt's rulings on 2026-11-26: a rebase keeps the default branch's
state keys, since "Everything should transit a PR" and a sign-off arrives by its own follow-up
PR (`D-2026-11-25-state-files-keep-keys-the-engine-does-not-own`); a JSON reply that is not an
object is a parse failure (`D-2026-11-25-an-unparseable-diff-evaluation-degrades-the-review`);
and the narrowed #467 stop, "Accept narrowing, merge", the confirmation
`D-2026-11-25-rebase-stops-when-main-got-the-lecture-first` asked for at merge. The other
records: `D-2026-11-25-a-passing-sync-closes-the-failure-issue-under-all`,
`D-2026-11-25-refused-output-is-kept-under-translate-refused` and
`D-2026-11-25-a-finding-moves-only-on-strong-quote-evidence`. Logs `2026-11-25-overnight-stack`
(the build, its validation of 42 issues and its reviews) and `2026-11-26-overnight-stack-merge`
(the review rounds and the merge).

*Before a release carrying the stack reaches `@v0`*: heal lecture-python-programming.fr with
the patched `scripts/typography/apply.mjs` in one edition PR (#324), and repair fr's
`getting_started.md` `<style>` block only after that release (#325, `mini:project-translation`'s,
on this session's word that `@v0` has moved); #290's harness exercise is part of release step
4a since #488; and the release notes say how to detect a degraded review (the fixed phrase in
`recommendationReasons`).

*Next (Matt's rulings of 2026-11-26, log `2026-11-26-rulings-and-follow-ups`)*: #477 is fixed in
#487 and the docs deploy in #485 (green again since `742101b`). v0.34.0 shipped on those rulings (above). Next: the action family's standard (below) and #470. #463's look-back and other edition
work belong to `mini:project-translation`.

**Before it (2026-11-16, after the `--require-state` rollout):**

*Released, 2026-11-16*: **v0.33.0 is released** (#461, `d68f54d`), and `v0` points at it. Its
payload is #460, `translate doctor --require-state` (closed #370), CLI only. §4a read 84 of 84,
and zh-cn's one WARN was #375's; §4b read 0 of 36; the `@v0` smoke passed on all three lanes.
Log `2026-11-16-v0330-release`.

*Rolled out, 2026-11-16*: **`state-files` is a required check on `main` in the five editions
that sync** (`D-2026-11-16-require-state-rollout`; log `2026-11-16-require-state-rollout`).
Each edition runs a `State files` workflow pinned to `v0.33.0`, and its ruleset requires it,
with no bypass. So **`sync-scope`'s retirement condition 3 is met**
(`D-2026-10-19-sync-scope-existing-reads-state-files`), and conditions 1 and 2 (#259, #142) stay
open. #463 looks back at the friction around 2026-11-23. A later release reaches the editions'
check only when their pins move, and an edition that starts to sync (ml) joins the rollout first.
Next: the action family's standard (SECURITY.md, Dependabot,
CODEOWNERS, topics, a `uses: ./` CI job, `deploy-docs.yml` on Node 24), to plan with Matt.

*Released, 2026-11-16*: v0.32.0 (#458, `d73f874`), #449's build: #455 (sync updates a file with
no title whole), #456 (the CLI on the lecture set; closed #385) and #457 (sync on the lecture
set; closed #449). Every production sync now takes the source's lecture set. The same day
lecture-python-programming.fa#181 translated fa's English `gpu.md`. Log
`2026-11-16-v0320-release`.

*Released, 2026-11-16*: v0.31.0 (#452, `ef79ba5`), payload #439–#451, the first release
through the changelog script and the first to move only `v0`
(`D-2026-11-16-one-floating-major-tag`). Log `2026-11-16-v0310-release`.

*Overnight stack, 2026-11-16*: the overnight plan of 2026-11-15 (WP1–WP4, on 20 rulings Matt
accepted) shipped in v0.31.0 (above). #440 (#396, #386), #441 (#389,
#351), #442 (#398), #443 (#90 defect 6; #90 stays open), #444 (#378, #401), #445 (#134), #446
(#400), #447 (a non-streamed response cut off mid-read is retried) and #448 (dev-only dependency
updates); WP1 was #439. #442 and #445 change what sync and `init` do to an edition's files. Records:
`D-2026-11-15-only-a-404-means-absent`, `D-2026-11-15-rebase-decides-from-three-reads`,
`D-2026-11-15-a-lecture-moved-out-of-docs-is-deleted`,
`D-2026-11-15-a-failed-cli-state-write-is-a-failure` and
`D-2026-11-15-init-keeps-the-editions-files`. Filed: #449, whether sync and the CLI take their
lectures from the ToC's documents and the `.md` files they include (ruled 2026-11-16; above). Of the issues the
2026-10-22 paragraph calls untriaged, these are still open: #382–#384, #387, #388, #390, #391,
#397 and #399 (#385 closed with #456). Changelog entries now go in `changelog.d/` fragments, a prototype Matt chose on
2026-11-16 (from QuantEcon/infrastructure#123; `D-2026-11-16-changelog-fragments`), and
`[Unreleased]` stays empty until a release collects them. #280's close sequence and the four
zh-cn PRs stay Matt's. Log `2026-11-16-overnight-stack`.

*Release, 2026-11-15*: **v0.30.2 is released** (#438, `fdab41f`), and `v0.30` and `v0` point at
it. Payload: #436 (#420's premise check, #281's recovery text, the retry for a dropped stream),
plus in-range bumps that clear six production advisories, four of them high (`undici` 6.29.1,
bundled; `zod` 4.6.7, CLI only). #420 and #281 closed; #420's third proposal is #437, CLI first.
§4a read 84 of 84 on the first run, with one WARN, #375's. §4b read 0 of 36. The `@v0` smoke
passed on all three lanes. The stream retry was not exercised in the field, since no
connection dropped. #349 was auto-closed by #434's body and is reopened. Log
`2026-11-15-v0302-release`. Next: #280's close sequence and the four zh-cn PRs, both Matt's;
then step 3 of the work order, from the paragraph below, which an overnight PR stack takes up
(2b #396 with #386, 2a #389 with #351, 2c #398, 2d #90 defect 6), and step 4's #378, #401, #134 and
#400. The work is now run from a local session on qe-mini1.

*Handover, 2026-11-12*: start from log `2026-11-12-handover`. The v0.30.2 payload is merged
(#436, `805dc11`) and unreleased; no PR is open. Next, in order: decide whether #420 and #281
close; release v0.30.2; #280's close sequence and the four zh-cn PRs; then step 3 of the work
order (#389 with #351, #396 with #386, #398, #90 defect 6). The paragraph below predates the
merge where it says "in one PR from branch".

*Release, 2026-11-11*: **v0.30.1 is released** (#434, `248cf4e`); `v0.30` and `v0` point at
it. Payload: #412, #419, #421, #422, #423, #424, #426 and #433 (`50438c0`: #307's rename
check, #379 and #381). §4a read 84 of 84 over three runs: the first full run was 82 sync PRs
and 81 reviews, scenario 09 failed on zh-cn and ml on a stream dropped mid-read (`terminated`,
which the engine does not retry), ml's scenario 07 review never posted, and scoped reruns of
09 and 07 passed on every lane; the one WARN is #375's. §4b read 0 of 12 on each lane. The
default model stays `claude-sonnet-5`. Everything under In flight and Recently landed that
says "not yet released" for #348, #418, #363, #326, #288, #280, #415 or #301 is released by
this. Owed now: close #118; #280's sequence (a narrow harness run for `queue: max`, the
edition workflow patches, the back-to-back merge test), which closes #349; merge
lecture-python.zh-cn#308/#310/#311/#312; `rate-check.sh` reads its key from the environment
only (#435). **v0.30.2**, in one PR from branch `claude/youthful-wright-rkvr54`: #420's premise
check, ruled 2026-11-11 to hold back a lecture that is behind or ahead and to let one whose
earlier sync PR is still open sync as before, with a diagnosis
(`D-2026-11-11-sync-premise-holds-back-behind-not-still-open`); #281's recovery text; and a
retry for a stream cut mid-read. #420's third proposal (update a behind lecture from the
English at its state commit) stays open. 2,342 tests across 83 suites on that branch. Log
`2026-11-11-v0301-release`.

*Issue validation, 2026-11-11*: all 128 open issues were checked against `80d4ae6`; the
verdicts that change the plan, the closable list, the tracker text owed and a proposed work
order are in log `2026-11-11-issue-validation`. First in that order is a v0.30.1 release, then
#420 with #281. Two fixes are on branch `claude/youthful-wright-rkvr54`, not yet merged: #307
(a rename's old path must be a lecture) and #379 with #381 (`--skip-existing` never overwrites
a lecture; state files load with `CORE_SCHEMA` and say why they are rejected).

*#344, 2026-10-22*: #376 merged and shipped in v0.30.0, after the harness scope smoke passed
on all three lanes (results in #377's log). #346's table row for #344 still describes the first version (`_toc.yml`
left alone); the ToC is now mirrored. The fourteen issues filed from #376's reviews (#378–#391)
and the six from the 2026-10-20 removal trace (#396–#401) are untriaged; #378, #379, #381 and
#384, with the older #134 and #175, are the CLI bug fixes of the CLI-first record's phase 1.

*ml, 2026-09-28 (end)*: see the ml bullet under In flight — round 5 is with the editor, and
next is the second `ml_repair` PR; #335 shipped in v0.29.4.

*Release, 2026-10-22*: **v0.30.0 is released** (#410, `c9a40bc`); `v0.30` and `v0` point at it,
`v0.29` stays at v0.29.6, and the `@v0` smoke passed on all three lanes. §4a passed at the tag
(84/84 sync runs; 28 verdicts per lane at `engineVersion: 0.30.0`; the one WARN is #375, zh-cn
scenario 22, pre-existing); §4b read zh-cn, fa and ml 0/12 each, on the classified instrument for
the first time. The default model stays `claude-sonnet-5`: switching it follows the golden-set
evaluation (#402's handover). Which release carries the switch is open: v0.30.1 was proposed, and a
minor would keep `@v0.30` on Sonnet 5. #346's French
items (#347, #327, #324, #325, #363) were not in it, since none had merged. lecture-python.zh-cn
was then fully recovered, its two lectures (#362, #407) by `\translate-resync` on
lecture-python.myst#1055, and published as `publish-2026oct22` (log
`2026-10-22-forward-language-codes`). Next: Malayalam's state-file backfill and `sync-scope`
wiring. Log `2026-10-22-v0300-release`. This page's `verified:` stamp predates it, so a full re-verify is owed.

*Review, 2026-10-06*: every forward resync from PR #31 (2026-03-19) until the #348 fix went
out without the edition's glossary and language rules; the text forward wrote in that time is
#154's to measure. #325 has a proposed widening (2026-10-06 comment): table
delimiter rows, which already break a table in the fr edition's pandas lecture.

0. **The fr engine queue, in this order**: #324, then #325 (no branch yet; each comes with its
   fr edition repair). #326 and #203's fence unwrap merged 2026-11-05 (#421, #422).
   In parallel, **#327**: add the "Your first task" phrase, re-measure `python_by_example`, run
   the blind pairwise judge, and post the result on #327 before the narrowed rule ships.
1. **Triage the post-review arrivals** into W1–W6 at #257's re-cut: #257 (stamped 2026-09-01)
   still lists #282 #283 #284 #286 #287 #288 #290 #295 #296 #300 as untriaged, and #301, #307
   (`high-priority`), #324–#327, #351 and #356 have arrived since (#282, #287, #290 look
   W1-shaped; #307 goes with slice 2, and #351 beside it). **#280 is #349's work item: do not
   place it** — an issue has one parent, so a W-phase would detach it.
2. **#169 slice 2: `src/github-content.ts`** (not started — no such file at `16e50f6`) —
   `tryFetchFileContent` plus **one** `buildFilesToSync` over a narrow `ContentClient`
   interface, replacing the two independently-maintained builders (`rebaseSinglePR` at
   `index.ts:279` and `fetchAllFileContents` at `:935`, as of `16e50f6`). This is the slice
   that makes F44's divergence and F36's error coercion disappear by construction rather than
   by patch — and unlike slice 1 it **can change behaviour on the rename path**. Both builders
   read the target from the old path; they differ in where the source's old content comes
   from (sync: `previousFilename` at `sha^`; rebase: the new path at `sha^`, which does not
   exist before a rename, so a rebased rename diffs against empty) and on a failed source
   fetch (sync records an error; rebase `continue`s silently, past the throw-before-reset).
   Unifying them picks a winner, so decide explicitly, say so in the PR, and pin it with a
   test. Fold in **#307**: the old path is never containment-checked against `docs-folder`,
   so a rename into the folder can delete a target file outside it.
3. Then the rest of #169 — `metadata.mode` dispatch (F19), tri-state metadata parser
   (F139/F140) — then W1 (#259) proper.

- **D1** at W2 (#260) kickoff — start the editions-side conversation early.
- **Watch**: no blanket resync moratorium (lifted 2026-08-20) — until W1's stale-resync guard
  ships, `\translate-resync` is safe only under #276's precondition (no file of the PR advanced
  on source `main` since it merged). #281's failure-issue template still prescribes it
  unconditionally, so check the precondition before following a failure issue's advice. The
  v0.25.0 watches have fired: the first organic sync batch and fr review both ran at 0.25.0
  (lecture-python-programming.fr#29, 2026-08-05), and the register rule they exercised is now
  measured in #327.
- **W4 (#262) prompt work** waits for the shadow window to close — on evidence, not the
  ~2026-09-01 marker (ruled 2026-08-10): QuantEcon/project-translation#23 is still open
  (week-7 check-in 2026-09-20), and its exit criterion, QuantEcon/project-translation#28
  (reported 2026-08-20), names the severity-category sharpening to make. Any model change
  gates on #82's frozen eval set first.

## Health & context

- At `0ac61a4` (#511): **3,735 tests across 96 suites**. At `dedc21c` (#507): 3,708 across 96. At `2b49614` (#505): 3,697 across 96. At `facc5e2` (#504): 3,644 across 95. At `b63d777` (#502): 3,534 across 95. At `b6c82f8` (#510): 3,459 across 94. At `f2bf941` (#508): 3,458 across 94. At v0.35.0 (`a167e1b`), as at `9c1c830` (#503): 3,419 across 94. At `9ec6a5c` (#499): 3,331 across 92. At `540b5ee` (#498): 3,330 across 92. At `aa76afc` (#497): 3,303 across 92. At `48e7dd2` (#496): 3,279 across 92. At `2fb170f` (#493): 3,244 across 92. At v0.34.1 (`f8f01df`): 3,232 across 92; with #290's harness check: 3,196; 3,178 with #477's fix (#487). At
  `36d1a77`, the overnight stack
  merged: 3,173, counted 2026-11-26 in the main clone (one skips when the suite runs as root). Since #465 a
  clone holding the harness's gitignored test clones counts the same as a clean one. Before the
  stack, at `939ceaf`: **2,762 tests across 88 suites** (zero skips, type-checked) with
  `doctor --require-state` (#370, #449's P4), 2,705 before it at `d73f874` (counted 2026-11-16
  in a clean worktree); lint at
  `--max-warnings 0` including root `*.mjs`, CI checks formatting and
  `.qe/dev/` path:line references. Note `npm test` fails 11 cli-smoke tests on a stale `dist/`
  — run `npm run build` first; that guard is deliberate, not a break.
- Highest-priority known bug class: the success-shaped failure (#90 defects 3–5, #276's two
  resync mechanisms, and the arrivals #280, #282, #287; freshest field instance 2026-08-19 —
  lecture-python-intro#839 merged and no sync run was created, #282). Latent members found
  since, not yet seen in the field: #307 (a rename can delete outside `docs-folder`) and
  #326 (a front-matter drop passes parity and is written). W1 is its detection layer.
- Prod dep advisories: **1 on `main`** (`npm audit --omit=dev`, 2026-12-15): `ws` 8.21.1, high,
  through `ink`, CLI only and not in the bundle, with an in-range fix. It was 0 on 2026-11-15, and v0.30.2 ships
  the in-range bumps that cleared the last six. Dev: #448 took `npm audit` from 18 advisories to
  14. Six high ones, on `minimatch` 9 and the `@typescript-eslint` packages above it, wait for
  #177's move to ESLint 9; eight low ones have only major-version fixes. Dependabot stays with #177.
  ESM-only `@actions/*` 3.x/9.x majors tracked as #177 F35.

## Map

[PLAN.md](PLAN.md) roadmap (pre-#257; tracker wins where they differ) ·
[FUTURE.md](FUTURE.md) feature ideas · [ARCHITECTURE.md](ARCHITECTURE.md) design
questions · [decisions/](decisions/) settled calls · [log/](log/) session notes ·
[README.md](README.md) the convention.
