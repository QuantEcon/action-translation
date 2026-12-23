# 2026-12-22 — CLI safety, PR 6 of the order (#175)

The sixth PR of the order in #257: a CLI command must not lose a report, record a wrong state,
act on the wrong language, or exit 0 when it did nothing. Eight findings, most of them #175's
and the 2026-12-15 review's, each checked against the code first. Decision record
`D-2026-12-22-cli-never-guesses-the-edition`. No model was called.

## What changed

- **Language.** `resolveTargetLanguage` (new `src/cli/shared-flags.ts`): the `-l` flag, else
  the edition's config, else an error. `status`, `backward` and `forward` lose their `zh-cn`
  default. The warning goes to stderr, so `--json` output stays JSON.
- **Bulk `backward` folders.** `createBulkOutputDir` makes `backward-<UTC date>-<language>`,
  then `-2`, `-3`, and no longer deletes anything.
- **`--resume`.** The checkpoint records the source and the language and is written before the
  first batch; `findResumableRun` takes the run started last that matches both. One that names
  neither is refused, with the two ways on.
- **Commit times** (`git-metadata.ts`) are sorted and counted by instant. No other command in
  `src/cli/` compares them as text.
- **Exit codes.** `status --check-sync` exits 1 when every file failed, `status -f` when
  neither repository's docs folder has the file, `headingmap -f` when either lacks it. Bulk `backward`,
  `forward` and `init` already exit 1 when any file failed, and bulk `status` throws.
- **Uncommitted English.** `init`, `forward` and `status --write-state` name a lecture whose
  source file has uncommitted changes, and go on.
- **`-f` and links.** `docsFilePath`, beside the resolver, is the one check for all five
  commands that take `-f`. It compares real paths on both sides, since `/tmp` is a link on
  macOS, and checks the part of a path that exists when the file does not. `init` checks both
  repositories before the model call, where it checked the target after it.
- **Rebase workflow.** `examples/rebase-translations.yml` has a `docs-folder` line, `translate
  setup` fills it in, and the harness substitutes it where it used to insert one with `awk`.
  This is the finding log `2026-12-22-rebase-source-repo` left. Since v0.34.1 the effect is a
  refusal and not a silent no-op: the metadata check calls every file outside `lectures/` a
  problem, so each PR gets a comment and the run fails.

## Found while building, and left

- `-f ""` counts as no `-f`, so `backward`, `forward`, `status` and `headingmap` start a bulk
  run. `init` refuses it.
- `status --check-sync` shows `ERROR` without the reason, and a run that failed for some files
  exits 0, where the other bulk commands exit 1.
- A single-file `backward -f` writes `reports/<lecture>.md`, over an earlier report for the
  same lecture and over another language's.
- A resumed run writes over its `_log.txt`.
- `translate setup` prints a next step, `translate init …`, without `-d` when the docs folder
  is not `lectures`.
- Bulk `status` and `headingmap` still follow a target-side link that leads out of the docs
  folder, when the source lists that lecture; `headingmap` writes through it.

## Tests

52 new: 25 for the language, the run folders and `--resume`, 9 for commit times, exit codes and
the uncommitted warning, 18 for the docs folder and the rebase workflow. The five commands'
refusals of `../outside.md` and of a link run in one table, which also checks that the file
outside is unchanged and that `init` calls no model. Each guard was broken or put back to the
old code in turn, 41 in all, and a test failed each time; one mutation (the language code not
cleaned in the folder name) passed at first, and its test was tightened. The harness's
rendering of the target workflows was run by itself, against the template: only the ref, the
source, the docs folder and the token differ. 3,383 across 93 suites, lint and type-check clean.
The bundle does not change: only CLI modules did.

## Review

One independent review (class D, Opus, at `2ae9704`): ready with nits, nothing to fix first. It
ran 41 mutations of its own, all caught, and tried concurrent runs, a killed run and its resume,
and unusual paths and configs. Fixed after it, each with a test:

- **The timeline's dates are in UTC.** The order was right, but each line showed its author's
  local day, so the model could still read the English as newer than a later translation.
- **`status` and `headingmap` set the exit code and let the process end.** `process.exit()` cut
  `--json` output off at 64 KB on a macOS pipe. `status --write-state` had this before.
- **Three messages:** `doctor`'s command to create a config has the `-l` it now needs; a missing
  `-f` file is in neither repository's docs folder, not in neither repository; and a refused
  resume of a run named with `--output` says to point it elsewhere for a new run.

Left: a refused `--resume` or `-f` prints its message twice, the second time with a stack, as
most errors from these commands do; and a bulk `backward` with nothing to analyse still makes
a folder, now a new one each time.

3,384 tests across 93 suites after the fixes.

A second review (Fable, at `1c019c1`; the harness script and the workflow template put the PR in
class E): ready with nits. Two of them are fixed with the merge below, both text: the README says
where the three commands take the language from, and `backward --help` says which run `--resume`
continues.

## Merged with `main` (2026-12-23, at `facc5e2`)

Only `STATE.md` conflicted. `setup.ts` merged by itself: its workflow values go in through #504's
function replacer, so a `$` in `docs-folder` is text. The bundle is `main`'s, byte for byte.
3,697 tests across 96 suites.
