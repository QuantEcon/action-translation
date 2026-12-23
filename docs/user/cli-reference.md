---
title: CLI Reference
---

# CLI Reference

The `translate` CLI tool provides local analysis and recovery capabilities for translation repositories. It complements the GitHub Action by handling tasks that require interactive use or don't fit a CI/CD pipeline.

## Installation

```bash
git clone https://github.com/QuantEcon/action-translation.git
cd action-translation
npm install
npm run build:cli
```

The CLI is available as `npx translate` from within the repository.

## Environment variables

| Variable | Required for | Description |
|----------|-------------|-------------|
| `ANTHROPIC_API_KEY` | `backward`, `forward`, `init`, `status --check-sync` | Anthropic API key for Claude. Not needed with `--test` or `--dry-run`. |

## Which files the commands see

`init`, and `status`, `forward`, `backward`, `headingmap` and `doctor` without `-f`, work on each repository's **lecture set**: the documents its docs folder's `_toc.yml` lists, then the `.md` files those documents include with MyST's `{include}` directive, followed through further includes ([#449](https://github.com/QuantEcon/action-translation/issues/449)). An included file such as `_admonition/gpu.md` is a lecture like any other, named by its path relative to the docs folder, and its state file is `.translate/state/_admonition/gpu.md.yml`. A `.md` file that the ToC does not list and no lecture includes, such as a `README.md` or a draft, is left out, and so is a ToC entry backed by a notebook rather than a `.md` file.

- **The source side is the source's set, and the target side is the edition's own.** The edition's `_toc.yml` is a mirror of the source's, so it can list lectures a partial edition has not translated. Such an entry has no file behind it, so it is not a lecture of the edition: `status` shows a lecture the source has and the edition lacks as `SOURCE_ONLY`.
- **No `_toc.yml`, no bulk run.** When either repository's docs folder has no `_toc.yml`, or does not exist, a bulk run stops with exit 1 and names the repository and the folder; `doctor` fails its `Lecture set` check instead. `-f <file>` names one file and skips this discovery, so it works on any folder. `init -f` still reads the ToC, since it translates only a file in the set.
- **`-f` stays in the docs folder.** It takes a path relative to the docs folder. An absolute path, one that leaves the folder with `..`, and a symbolic link that leads out of it, in either repository, stop the run with exit 1 before the file is read or written.
- **`--exclude` matches the path relative to the docs folder**, so `--exclude _admonition/gpu.md` leaves out the admonition and not a top-level `gpu.md`. A `*` at either end of a pattern matches any text there: `*.yml` (a suffix), `troubleshoot*` and `_admonition/*` (a prefix), `*draft*` (anywhere).

## Target language

`status`, `backward` and `forward` work in one language, which decides the glossary, the prompts and the names in their output. They take it from `-l`, else from `target-language` in the target repository's `.translate/config.yml`, so an edition that has the file needs no `-l`. There is no default language ([#175](https://github.com/QuantEcon/action-translation/issues/175)): with neither, the command stops with exit 1 before it reads a lecture. When `-l` and the config differ, the command warns and runs in the language `-l` names. The CLI does not check the code: see [Supported languages](language-config.md).

`init` and `setup` create an edition, so they need `--target-language`.

## Commands

### `status` — Sync diagnostic

Fast structural check with no LLM calls. Compares source and target repositories and reports per-file sync status, for the lectures in either repository's lecture set (see [Which files the commands see](#which-files-the-commands-see)).

```bash
npx translate status -s <source-path> -t <target-path> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-s, --source <path>` | *(required)* | Path to source (English) repository |
| `-t, --target <path>` | *(required)* | Path to target (translated) repository |
| `-f, --file <name>` | *(all files)* | Check a single file (relative to docs folder) |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder within repos |
| `-l, --language <code>` | *(config)* | Target language code (see [Target language](#target-language)) |
| `--source-language <code>` | `en` | Source language code (used with `--write-state`) |
| `--exclude <pattern>` | *(none)* | Exclude files by docs-relative path; `*` at either end matches any text (repeatable) |
| `--json` | `false` | Output as JSON |
| `--write-state` | `false` | Bootstrap `.translate/` metadata from current state |
| `--carried` | `false` | With `--write-state`: confirm the translation carries the English changes since each lecture's recorded sync point |
| `--force` | `false` | Skip every `--write-state` safety check (see [Bootstrapping existing projects](#bootstrapping-existing-projects)) |
| `--check-sync` | `false` | LLM-based content sync check (requires `ANTHROPIC_API_KEY`) |
| `--test` | `false` | Use mock triage responses for `--check-sync` (no LLM calls) |

**Status categories:**

| Status | Meaning |
|--------|---------|
| `ALIGNED` | Structure matches, heading-map present, no newer source commits |
| `SOURCE_AHEAD` | Source has more sections than target |
| `TARGET_AHEAD` | Target has more sections than source |
| `OUTDATED` | Source has newer commits than target; with a state file, the English file's content differs from its content at the recorded `source-sha` |
| `MISSING_HEADINGMAP` | No heading-map in target frontmatter |
| `SOURCE_ONLY` | File exists in source but not target |
| `TARGET_ONLY` | File exists in target but not source |
| `UNLISTED` | The edition has the file and its state file, but neither lecture set holds it: a lecture taken out of the ToC and kept, which sync no longer updates |

An `UNLISTED` lecture is listed so that it cannot go stale unnoticed ([#449](https://github.com/QuantEcon/action-translation/issues/449), ruling 4). It is only reported: `--write-state` leaves its state file as it is, `--check-sync` does not triage it, and `forward` does not resync it. Put it back in the ToC, or remove it with its state file; `-f` still works on it. A `.md` file outside the lecture sets with no state file, such as a `README.md`, is not listed. With `--json`, `summary.unlisted` counts them.

**Exit codes.** `status` reports, so it exits 0 whatever states it finds. It exits 1, after printing the table, when the `-f` file is in neither repository's docs folder, when `--check-sync` failed for every file it checked, or when `--write-state` wrote no state file or failed to write one. When `--check-sync` fails for some files only, they show as `ERROR` and the run exits 0.

**Example:**

```bash
npx translate status \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn
```

Output:
```
 Status Summary: lecture-python-intro ↔ lecture-intro.zh-cn
┌──────────────────────────────────┬──────────────────┐
│ File                             │ Status           │
├──────────────────────────────────┼──────────────────┤
│ cobweb.md                        │ ✅ ALIGNED       │
│ solow.md                         │ ✅ ALIGNED       │
│ cagan_adaptive.md                │ ⚠️  OUTDATED     │
│   ↳ SOURCE has 3 newer commits   │                  │
│ pv.md                            │ ⚠️  SOURCE_AHEAD │
│   ↳ SOURCE: 8 sections, TARGET: 7│                  │
└──────────────────────────────────┴──────────────────┘
```

---

### `backward` — Discover backport suggestions

Two-stage analysis that finds improvements in translations worth backporting to the English source.

**Stage 1 (triage):** Lightweight LLM call per file — "Are there substantive changes beyond translation?" Most files are filtered out here (~80%).

**Stage 2 (evaluation):** Detailed LLM analysis of flagged files — per-section comparison producing categorised suggestions with confidence scores.

```bash
npx translate backward -s <source-path> -t <target-path> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-s, --source <path>` | *(required)* | Path to source repository |
| `-t, --target <path>` | *(required)* | Path to target repository |
| `-f, --file <name>` | *(all files)* | Analyze a single file |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder within repos |
| `-l, --language <code>` | *(config)* | Target language code (see [Target language](#target-language)) |
| `-o, --output <path>` | `./reports` | Output directory for reports |
| `-m, --model <model>` | `claude-sonnet-5` | Claude model |
| `--json` | `false` | Include JSON reports |
| `--test` | `false` | Use deterministic mock responses (no LLM) |
| `--min-confidence <n>` | `0.6` | Minimum confidence threshold for reporting |
| `--exclude <pattern>` | *(none)* | Exclude files by docs-relative path; `*` at either end matches any text |
| `--resume` | `false` | Continue the last bulk run of the same source and language (see [Resuming](#resuming-a-bulk-run)) |
| `--source-language <code>` | *(config, then `en`)* | Source language code |
| `-j, --parallel <n>` | `5` | Concurrent analyses in bulk mode (clamped to 1–10) |

Bulk mode issues up to 5 concurrent Anthropic calls by default — `--parallel` is the
concurrency (and cost-burst) control, clamped to `[1, 10]`. `--source-language` deliberately
has no CLI default here: it resolves flag → `.translate/config.yml` `source-language` → `en`.

**Single-file example:**

```bash
npx translate backward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn \
  -f cobweb.md \
  -o ./reports
```

**Bulk example (all files):**

```bash
npx translate backward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn
```

Bulk mode analyses the lectures that both repositories' lecture sets hold (see [Which files the commands see](#which-files-the-commands-see)), since a file on one side only has nothing to compare: a lecture the edition has not translated yet, an edition-only page, or a translation whose English was removed. The run lists each such file as skipped, with its side, on the console and in `_summary.md` (`oneSidedFiles` in `_summary.json`), and does not count it as an error. A run stops with exit 1, before writing anything, when either docs folder has no `_toc.yml` or does not exist, or when one repository has no lectures (no ToC entry with a `.md` file behind it) while the other has some, since `-s`, `-t` or `-d` is usually wrong. `-f` names one file, and fails when either repository lacks it.

**Output structure (bulk mode):**

Each run gets a folder of its own, `<output>/<source>/backward-<UTC date>-<language>`, and a second run in that language on the same day gets `-2` at the end, then `-3`. No run deletes or writes into an earlier one's folder, except with `--resume`. `review` reads any of them, and the folders older versions made, whose names have no language.

```
reports/lecture-python-intro/backward-2026-03-06-zh-cn/
├── _summary.md           # Aggregate summary
├── _summary.json         # (with --json)
├── .resync/              # Machine-readable data
│   ├── _progress.json    # Checkpoint manifest
│   ├── _log.txt          # Detailed processing log
│   ├── cobweb.json       # Per-file JSON sidecar
│   ├── solow.json
│   └── _admonition/
│       └── gpu.json      # A lecture in a subfolder keeps its path
├── _admonition/
│   └── gpu.md
├── cobweb.md             # Per-file Markdown report
└── solow.md
```

#### Resuming a bulk run

`--resume` continues the run of the same source and language that was started last, among the folders under `-o`: it skips the files the run completed and retries those that failed. Name a run's own folder with `-o` to continue that one instead. A run of another source or language is never continued.

Neither is a run made by a version before [#175](https://github.com/QuantEcon/action-translation/issues/175), whose checkpoint does not say which language it was in. When there is no run to continue, the command stops with exit 1, lists the runs it found, and says why each was refused. Run it without `--resume` to start again in a new folder. If you know that an older run is of this source and language, add both to its `.resync/_progress.json`, as `"source": "lecture-python-intro"` (the name of the source repository's folder) and `"language": "zh-cn"`, and `--resume` takes it.

**Suggestion categories:**

| Category | Description |
|----------|-------------|
| `BUG_FIX` | Translation corrected an error in the source |
| `CLARIFICATION` | Translation added helpful context or explanation |
| `EXAMPLE` | Translation improved or added an example |
| `CODE_IMPROVEMENT` | Translation fixed or improved code |
| `I18N_ONLY` | Changes are translation/localisation only (filtered out) |
| `NO_CHANGE` | No meaningful difference (filtered out) |

---

### `review` — Interactive suggestion review

Walks through backward analysis suggestions interactively, letting you accept, skip, or reject each one. Accepted suggestions become GitHub Issues in the source repository.

```bash
npx translate review <report-dir> [options]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<report-dir>` | Path to the backward report directory (must contain `.resync/` subfolder) |

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `--repo <owner/repo>` | *(none)* | Source repository for Issue creation |
| `--dry-run` | `false` | Preview Issues without creating them |
| `--min-confidence <n>` | `0.6` | Minimum confidence threshold |

**Example:**

```bash
# Dry run — preview what Issues would look like
npx translate review reports/lecture-python-intro/backward-2026-03-06-zh-cn --dry-run

# Create Issues in the source repo
npx translate review reports/lecture-python-intro/backward-2026-03-06-zh-cn \
  --repo QuantEcon/lecture-python-intro
```

**Interactive controls:**

| Key | Action |
|-----|--------|
| `A` | Accept suggestion — queue for Issue creation |
| `S` | Skip suggestion — move to next |
| `R` | Reject suggestion — mark as false positive |
| `D` | Toggle detail view (show/hide full reasoning) |

Issues are created with labels: `translate`, `translate:{category}` (e.g., `translate:bug-fix`), `translate:{language}` (e.g., `translate:zh-cn`).

Requires the `gh` CLI to be installed and authenticated for Issue creation.

---

### `forward` — Resync translations

Updates target translations to match current source content. Used for drift recovery when translations have fallen behind due to failed syncs, manual edits, or initial onboarding.

The forward pipeline:
1. **Triage** each file with a lightweight LLM call to distinguish real content changes from i18n-only differences
2. **Whole-file RESYNC** — sends the complete source and existing translation to Claude, which produces an updated translation preserving existing style and localisation
3. **Write** the updated file locally, or create a PR

```bash
npx translate forward -s <source-path> -t <target-path> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-s, --source <path>` | *(required)* | Path to source repository |
| `-t, --target <path>` | *(required)* | Path to target repository |
| `-f, --file <name>` | *(all outdated files)* | Resync a single file |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder within repos |
| `-l, --language <code>` | *(config)* | Target language code (see [Target language](#target-language)) |
| `-m, --model <model>` | `claude-sonnet-5` | Claude model |
| `--test` | `false` | Use deterministic mock responses (no LLM) |
| `--github <owner/repo>` | *(none)* | Create one PR per file in the target repo |
| `--glossary <path>` | *(auto)* | Path to glossary JSON file (default: built-in glossary for the language) |
| `--exclude <pattern>` | *(none)* | Exclude files by docs-relative path; `*` at either end matches any text |
| `--source-language <code>` | *(config, then `en`)* | Source language code |
| `-j, --parallel <n>` | `5` | Concurrent resyncs in bulk mode (clamped to 1–10; forced to 1 with `--github`) |

Bulk mode issues up to 5 concurrent Anthropic calls by default (`--parallel`, clamped to
`[1, 10]`); with `--github` it runs sequentially, because parallel git operations in one
worktree would race. `--source-language` resolves flag → `.translate/config.yml` → `en`.

**Single-file example:**

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn \
  -f cobweb.md
```

After running, review the changes with `git diff` in the target repo. Use `git restore .` to undo if needed.

**Bulk example (all outdated files):**

```bash
# Run the resync
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn
```

A bulk run takes its files from `status`, so from both lecture sets (see [Which files the commands see](#which-files-the-commands-see)).

On a partial edition, name each translated lecture with `-f`, or leave the English copies out with `--exclude`. A bulk run resyncs each copy the source has moved on from and writes a state file for it, and under `sync-scope: existing` that state file puts the copy in sync's scope (see [Partial editions](action-reference.md#partial-editions)). That includes an English copy of a file the lectures include, such as `_admonition/gpu.md`: exclude it by that path.

**GitHub PR mode:**

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-intro.zh-cn \
  --github QuantEcon/lecture-intro.zh-cn
```

Creates one PR per file in the target repo with branch `resync/{filename}` and labels `action-translation`, `action-translation-sync`, `resync`. The `action-translation` label is the one the review workflow template gates on, so these PRs trigger AI review automatically.

**Forward triage verdicts:**

| Verdict | Action | Description |
|---------|--------|-------------|
| `CONTENT_CHANGES` | Proceeds to RESYNC | Real structural or content differences found |
| `TARGET_HAS_ADDITIONS` | Proceeds with warning | Target contains additions not in source (potential data loss on resync) |
| `I18N_ONLY` | Skipped | Only internationalisation differences (punctuation, terminology style) |
| `IDENTICAL` | Skipped | Files are byte-identical |

---

### `init` — Bulk-translate a new project

One-time bulk translation of an entire lecture series from a local source repository. Takes its lectures from the source's lecture set (see [Which files the commands see](#which-files-the-commands-see)): the documents `_toc.yml` lists, in order, then the `.md` files they include, such as `_admonition/gpu.md`, which it translates like any lecture, with its state file. It translates each lecture sequentially with `translateFullDocument()`, generates heading-maps, and produces a translation report.

This is intended for onboarding a new project — use `forward` for incremental updates after the initial translation.

```bash
npx translate init -s <source-path> -t <target-path> --target-language <code> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-s, --source <path>` | *(required)* | Path to source (English) repository |
| `-t, --target <path>` | *(required)* | Path to target directory (will be created) |
| `--target-language <code>` | *(required)* | Target language code (e.g., `zh-cn`, `fa`) |
| `--source-language <code>` | `en` | Source language code |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder within repos |
| `-m, --model <model>` | `claude-sonnet-5` | Claude model |
| `-f, --file <file>` | *(all lectures)* | Translate a single lecture file (e.g., `cobweb.md`) |
| `--batch-delay <ms>` | `1000` | Delay between lectures in ms (rate limiting) |
| `--resume-from <file>` | *(none)* | Resume a bulk run from a specific lecture file, named as for `-f`; cannot be combined with `-f` |
| `--skip-existing` | `false` | Skip lectures the edition already has; never overwrites a translation |
| `-j, --parallel <n>` | `1` | Number of parallel translations |
| `--glossary <path>` | *(auto)* | Path to glossary JSON file (default: built-in glossary for the language) |
| `--localize <rules>` | `code-comments,figure-labels,i18n-font-config` | Localization rules for code cells (use `none` to disable) |
| `--report-json <path>` | *(none)* | Also write a machine-readable run report (JSON) to `<path>`: each lecture's outcome and failure class (`parity`, `model-refusal` with its category, `truncated`, `infra`, ...), the run's API usage with thinking tokens, its cost at list price, the model that served it, how many responses came back wrapped in a code fence and were unwrapped (`fenceUnwraps`, #363), and which lectures were written with the source's front matter and pre-title in place of the model's (`headRestored` on each lecture, `headRestores` in all, #326). Not written on `--dry-run` |
| `--dry-run` | `false` | Preview lectures without translating |

### Localization rules

The `--localize` flag controls what gets localized *inside* code cells (which are normally preserved as-is). Each rule can be individually enabled or disabled via a comma-separated list.

| Rule | Description |
|------|-------------|
| `code-comments` | Translate Python comments (`# ...`) to the target language |
| `figure-labels` | Translate plot strings — `plt.title()`, `ax.set_xlabel()`, `label=` kwargs, etc. |
| `i18n-font-config` | Inject font configuration for CJK scripts into the first matplotlib code cell |

All rules are **ON by default**. To disable all localization: `--localize none`. To use a subset: `--localize code-comments,figure-labels`.

#### Font configuration (`i18n-font-config`)

When `i18n-font-config` is active and the target language requires special fonts (currently `zh-cn`), the LLM is instructed to inject font setup code into the first code cell that imports matplotlib. The injected code references a font file at a **hard-coded path**: `_fonts/<fontfile>`.

**`zh-cn` (Simplified Chinese):**

The translated code cells will contain:

```python
import matplotlib as mpl  # i18n
FONTPATH = "_fonts/SourceHanSerifSC-SemiBold.otf"  # i18n
mpl.font_manager.fontManager.addfont(FONTPATH)  # i18n
plt.rcParams['font.family'] = ['Source Han Serif SC']  # i18n
```

You must manually place the font file at `<docs-folder>/_fonts/SourceHanSerifSC-SemiBold.otf` in your target repository. The `init` command creates the `_fonts/` directory and prints download instructions.

Download: [Source Han Serif SC](https://github.com/adobe-fonts/source-han-serif/releases) — use the `SourceHanSerifSC-SemiBold.otf` file from the release assets.

**Other languages:** `fa` (Farsi) does not require special font configuration. Languages without a font config entry silently skip this rule.

**7-phase pipeline:**

1. **Load glossary** — `--glossary` if given, else a repo-local `glossary/<lang>.json`, else the built-in glossary shipped with the package (see [Glossary](glossary.md#using-a-custom-glossary))
2. **Read the lecture set** — the documents the source's `_toc.yml` lists, then the files they include. A ToC entry with no `.md` file behind it, or one backed by a notebook, is named on the console and not translated. A docs folder with no `_toc.yml` stops the run before any translation
3. **Setup target folder** — creates the target directory structure, and writes `.translate/config.yml` if the target has none
4. **Copy non-markdown files** — images, config, data files, CSS (preserves directory structure); a file the target already has is kept, never overwritten
5. **Translate lectures** — sequentially with retry + progress bar
6. **Generate heading-maps** — position-based section matching, injected into frontmatter
7. **Write report** — `TRANSLATION-REPORT.md` with stats, config, and failure details (not with `-f`)

**Dry run example (preview without API calls):**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  --dry-run
```

Output:
```
🔍 DRY RUN — No changes will be made

Source:   /Users/you/repos/lecture-python-intro
Target:   /Users/you/repos/lecture-python-intro.zh-cn
Language: en → zh-cn
Model:    claude-sonnet-5
✓ Loaded built-in glossary for zh-cn — 357 terms (/path/to/action-translation/glossary/zh-cn.json)

Found 51 lectures in _toc.yml

Would translate the following lectures:
  1. intro.md ✓
  2. getting_started.md ✓
  3. cobweb.md ✓
  ...

Would copy 24 non-markdown file(s), and keep 0 the edition already has
Would write .translate/config.yml

Run without --dry-run to translate.
```

On a source whose lectures include other files, the count names them (`Found 52 lectures: 51 in _toc.yml, and 1 file they include`), and the list ends with them. A ToC entry with nothing to translate is named above the list, once, rather than marked in it: `⚠ Not translated: 1 _toc.yml entry with no .md file behind it: index`.

**Full translation example:**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn
```

**One lecture, for an edition whose lectures are reviewed before they are published:**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  -f cobweb.md \
  --dry-run
```

`-f` names a lecture in the source's lecture set: a document `_toc.yml` lists, or a file one of them includes, such as `-f _admonition/gpu.md`. It takes the lecture at that path in the docs folder; else the one with that file name, in any folder (`-f gpu.md`); else the one whose path contains the name. A name that matches more than one lecture at the first of those steps that matches any is refused, naming them, so name it by its path (`-f a/topic.md`). A file outside the set is refused, by name, before any translation. Preview with `--dry-run` first: it prints the `Translating single file:` line with the lecture it matched, and stops before translating or writing anything. Then run the same command without `--dry-run`. Each lecture then joins the edition in its own PR, with its state file (see [Tutorial: Fresh Setup](tutorials/fresh-setup.md#one-reviewed-lecture-at-a-time)).

**Into an existing edition**, with or without `-f`, `init` leaves the edition's own files alone:

- It copies only the non-Markdown files in the source docs folder that the target does not have, and prints how many it copied and how many it kept. A file the target has, such as a localised `_toc.yml` or `_config.yml`, is never overwritten, so a change the source has made to one since is not carried: update the edition's copy by hand.
- It writes `.translate/config.yml` only when the target has none. A config whose `source-language`, `target-language` and `docs-folder` match the flags is left byte for byte. One that differs stops the run before any translation, dry run included, naming each key with both values: pass the edition's own flags, or correct the config.
- With `-f` it writes no `TRANSLATION-REPORT.md`. A failed lecture's error is printed on stderr in full, and `--report-json` still records the run.

**Resume from a specific lecture (after a failure or interruption):**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  --resume-from cobweb.md
```

`--resume-from` names the lecture as `-f` does, by the same steps: `--resume-from cobweb` also works, and so does `--resume-from gpu.md` for `_admonition/gpu.md`. A name that matches no lecture, or more than one, stops the run before any translation or write, naming the lectures it matched, instead of starting again from the first lecture. So does an empty name, as a script passing an unset variable (`--resume-from "$NEXT"`) gives it. The run translates that lecture and every one after it in ToC order, and `--dry-run` lists those. It applies to a bulk run: with `-f` too, `init` stops before any translation or write and says the two cannot be combined.

**Re-run after partial failure (skip already-translated files):**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  --skip-existing
```

This skips every lecture the edition already has. Unlike `--resume-from` (which is linear), `--skip-existing` handles scattered failures across the TOC. It never overwrites a translation: a lecture that is in the edition is skipped whatever its state file says, with a warning when the state file is missing or cannot be read. A state file with no lecture beside it does not count, so that lecture is translated, also with a warning. `--dry-run --skip-existing` lists the same lectures the real run would skip.

**Parallel translation (4 concurrent workers):**

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  -j 4
```

**Output:**

A run without `-f` writes `TRANSLATION-REPORT.md` to the target directory with:
- Total lectures, success/failure/skipped counts
- The run's API usage, total time
- Configuration details
- List of any failures with error messages

The API usage, in the report and in the console summary, counts every response the run received, those of the lectures that failed included (an attempt that failed before its response came back, such as a dropped connection that was retried, has no usage to count): `<calls> call(s), <input> input + <output> output tokens, cache: <read> read + <written> written`, the line the Action logs as `API usage:`. `forward` prints the same line for its calls, triage included: once per file with `-f`, and for the whole run in a bulk run's summary.

---

## Typical workflow

A complete translation maintenance workflow using the CLI:

```bash
# 1. Check sync status (free, instant)
npx translate status -s ~/source -t ~/target

# 2. Run backward analysis to find improvements (LLM, ~$1.10 for 51 files)
npx translate backward -s ~/source -t ~/target

# 3. Review suggestions interactively, create Issues for accepted ones
npx translate review reports/lecture-python-intro/backward-2026-03-06-zh-cn --repo QuantEcon/lecture-python-intro

# 4. Forward resync any outdated files (LLM, ~$0.16/file)
npx translate forward -s ~/source -t ~/target
cd ~/target && git diff  # Review changes
```

For initial project onboarding, use `setup` + `init`:

```bash
# Scaffold a new target repository
npx translate setup --source QuantEcon/lecture-python-intro --target-language zh-cn

# Translate entire project from scratch
npx translate init -s ~/source -t ~/target --target-language zh-cn --dry-run
npx translate init -s ~/source -t ~/target --target-language zh-cn
```

For existing paired projects, bootstrap `.translate/` metadata:

```bash
# One-time: write .translate/ config + per-file state
npx translate status -s ~/source -t ~/target -l zh-cn --write-state
```

On a partial edition, run `forward` (step 4 above) and `--write-state` per translated lecture instead, or with the English copies excluded, so that no copy is rewritten or gets a state file (see [Bootstrapping existing projects](#bootstrapping-existing-projects)).

## Cost estimates

Approximate costs using `claude-sonnet-5` ($2 / $10 per M input/output tokens; cache reads $0.20 per M). The figures below are rough estimates made before prompt caching and at an earlier $3 / $15 price; the uncached whole-file French translation measured in the [thinking-sonnet5 report](https://github.com/QuantEcon/action-translation/blob/main/experiments/thinking-sonnet5/REPORT.md) (9,715 output tokens, $0.21 at that price) comes to about $0.14 at $2 / $10:

| Operation | Cost | Notes |
|-----------|------|-------|
| `status` | Free | No LLM calls |
| `backward` Stage 1 (triage) | ~$0.06/file | 1 LLM call per file |
| `backward` Stage 2 (evaluation) | ~$0.13/file | 1 LLM call per flagged file |
| `backward` full run (51 files) | ~$1.10 total | Stage 1 filters ~80% of files |
| `forward` triage | ~$0.06/file | 1 LLM call per file |
| `forward` RESYNC | ~$0.16/file | 1 LLM call per file (whole-file) |
| `init` (bulk translate) | ~$0.16/file | 1 LLM call per lecture (whole-file) |
| `review` | Free | Reads existing reports, no LLM calls |
| `setup` | Free | Creates GitHub repo (no LLM calls) |
| `doctor` | Free | No LLM calls |
| `headingmap` | Free | No LLM calls |

---

## `.translate/` metadata folder

The `.translate/` folder in the target repo stores persistent sync metadata. It enables exact staleness detection, skip optimisation for backward analysis, and translation provenance. The sync Action reads it too: under `sync-scope: existing`, a lecture's state file is what puts it in scope (see [Partial editions](action-reference.md#partial-editions)).

### Structure

```
.translate/
├── config.yml              # Project-level settings
└── state/
    ├── intro.md.yml        # Per-file sync metadata
    ├── cobweb.md.yml
    └── advanced/
        └── topic.md.yml    # Mirrors docs-folder subdirectories
```

`refused/` appears beside them once the parity guard refuses a translation; it is never committed (see [What the parity guard refused](#what-the-parity-guard-refused)).

### `config.yml`

```yaml
source-language: en
target-language: zh-cn
docs-folder: lectures
tool-version: <tool version>    # Version that last wrote this config
```

Provides defaults so CLI flags don't need to be repeated every invocation. A partial edition can also declare the lectures meant to have no state file, such as an English copy, under `state-exceptions`, which `doctor --require-state` reads (see [Declaring exceptions](#declaring-exceptions)). Commands that rewrite the file keep keys they do not set, but not YAML comments.

### Per-file state (`state/<file>.yml`)

```yaml
source-sha: abc1234f           # Commit SHA that last touched the source file
synced-at: "2026-03-06"        # ISO date of last sync
model: claude-sonnet-5     # Model used for translation
mode: NEW                      # Translation mode: NEW / UPDATE / RESYNC
section-count: 5               # Source section count at sync time
tool-version: <tool version>   # Version that performed this sync
```

A file written by hand needs `source-sha`, `synced-at`, `model` and `mode` as text and `section-count` as a number. A bare date (`synced-at: 2026-03-06`) is read as text, but a value YAML reads as a number must be quoted: an all-digit `source-sha: 1111111` is rejected, and `doctor` and `status --write-state` name the key.

**Other keys are kept** ([#290](https://github.com/QuantEcon/action-translation/issues/290)). The six keys above belong to the engine: every write sets them. Any other top-level key, such as an editor's `reviewed:` sign-off block, is kept when `init`, `forward` (on disk and with `--github`), `status --write-state`, `headingmap` or the sync Action writes the file, and when rebase mode rebuilds it. The engine's keys come first, in the order above, and the kept keys follow in their own order. A file with no other key is written exactly as before. A renamed lecture's state file moves with it, its other keys included, unless the new path already has a state file of its own. A removed lecture's state file is still deleted, other keys and all.

- **A kept key is carried as the text it was**: its line, every line under it (a nested map, a list, a block scalar), and the comment and blank lines just above it. So `target-sha: 0123456` keeps its leading zero, `1.10` its trailing zero, and a quoted or commented value its form. Line endings in the kept text are written as LF.
- **Comments among the engine's keys are lost**: one at the top of the file above an engine key, between engine keys, or after one on its line. Keep notes with the kept keys, or in values.
- **When the kept text cannot be carried as written**, the kept keys are written out again from their values, with a warning that their quoting, comments and layout may have changed. Each value keeps its text: a plain `1234e56`, `0x1f`, `0123456`, `true` or `1e5` is written back exactly so, unquoted, and a quoted `"true"` stays quoted, so an abbreviated commit SHA is never turned into a number. An empty value is written `null`. That happens for a file with a byte-order mark, a tab, a `...` marker, a `%YAML` directive or more than one YAML document, indented top-level keys, CR-only line endings, a flow mapping (`{...}`) or a complex key (`? ...`) at the top, or a kept key that aliases an anchor defined in an engine key; the file is loaded again after the write, and any kept value that would not come back the same takes this path too. A mapping key YAML reads as a number (`0x2a: ...`) is written back as its text as well; one already in YAML's own form (`42`, `true`) is written quoted, the same key. A few rare files cannot be written back this way: one that writes a key both plain and quoted (`0x2a:` and `"0x2a":`), one that uses a sequence with a number in it as a key (`? [1, 0x1f]`), or one with an anchor that refers to itself. Then the values are re-serialised as `config.yml`'s are, and the warning says number formatting may have changed too.
- **A file that is not a YAML mapping is overwritten, with a warning** naming it: it has no keys to keep. That includes a file that repeats a key, which YAML does not allow, and a file with a value that carries an explicit YAML tag (`!!timestamp`, `!!binary`, or a custom one such as `!signoff`), which state files do not support: the warning, and the PR's notice, say so. The sync Action also names each such file in its PR, under "State Files Overwritten", with the reason. An empty or comment-only file is overwritten too, with a warning that it held no keys. `status --write-state` refuses a file that is not a mapping unless `--force` is given, and is the repair for one. A state file that cannot be read at all (a folder in its place, say) still fails the write. The sync Action holds back a lecture whose state file it could not read for any reason but a 404, rather than write over it, and its failure issue advises a `\translate-resync` once the file reads again; rebase mode stops the rebase of that PR, and its comment advises re-running the workflow.
- **Rebase mode rebuilds a lecture's state file from the copy on the edition's default branch**, which it reads at the commit it rebases onto. A key added there after the PR opened is kept. A key that exists only in the state file on the PR's branch is not kept, except for a lecture the PR adds, whose state file is carried from the branch unchanged.

### How each command uses `.translate/`

| Command | Reads | Writes |
|---------|-------|--------|
| `status` | Takes the language from the config unless `-l` names one; uses `source-sha` for exact staleness, and with `--write-state` to find English changes since it | `--write-state` bootstraps config + state |
| `backward` | Takes the languages from the config unless flags name them; skips files whose English is unchanged since `source-sha` | — |
| `forward` | Takes the languages from the config unless flags name them | Updates state after successful resync; keeps a refused output in `refused/` |
| `init` | `--skip-existing` skips lectures the edition has, and warns when one has no readable state file | Writes config, and state for each lecture it translates; keeps a refused output in `refused/` |
| `setup` | — | Creates config as part of scaffolding |
| `doctor` | Reads config, checks state files; with `--require-state`, also `state-exceptions` | — |
| `headingmap` | — | Injects heading-maps into target files |
| Sync Action | Under `sync-scope: existing`, syncs a changed lecture only if its state file exists | Writes state for each lecture it syncs, keeping keys it does not own; deletes it with a removed lecture |

Without its state file a lecture is out of scope under `sync-scope: existing`, so `init` fails a lecture whose state file it cannot write: the translation stays on disk, the lecture is reported failed (`state-write` in `--report-json`), and the run exits 1. A state folder it cannot write at all stops the run before any translation. For each lecture left without its state file, the run prints the `translate status --write-state` command that records it once the cause is fixed, with the edition's own `-s`, `-t`, `-l` and `-d`, since `status` takes the docs folder from its flags. That run records the lecture's sync point with `model: unknown` and `mode: RESYNC`; if it refuses because the English has a commit dated after the lecture's last commit, commit the lecture first. `forward` reports the same failure for a file it writes locally. When the source clone has no commit for a lecture, both warn that its state file records `source-sha: unknown`, which `status` reports `OUTDATED` once the lecture is committed.

`init`, `forward` and `status --write-state` read the English from the source clone's working tree, and record the last commit that changed the lecture as its `source-sha`. When the lecture has uncommitted changes, that commit does not hold the text read, so the run names the lecture in a warning and goes on. Commit the changes in the source, then set `source-sha` in the state file to that commit. With `--json`, `status --write-state` lists these lectures in `writeState.uncommitted`.

### What the parity guard refused

Before `init` or `forward` writes a translation, the structural parity guard checks the exact bytes it would write: among other checks, every directive and anchor of the English must survive. When the guard refuses them, the lecture fails as before and nothing is written to the docs folder, but the refused bytes are kept, so the refusal can be diagnosed ([#364](https://github.com/QuantEcon/action-translation/issues/364)): a whole-document code fence, for instance, reads in the guard's message only as a renamed directive.

- **Where.** `.translate/refused/<lecture>` in the target, at the lecture's path under the docs folder, `.md` kept: `cobweb.md` goes to `.translate/refused/cobweb.md`, `_admonition/gpu.md` to `.translate/refused/_admonition/gpu.md`. `forward --github` keeps it in the same place in the target clone.
- **Named.** The failure says `The refused output is kept at .translate/refused/<lecture>`: in `TRANSLATION-REPORT.md`'s Failures entry, in the full error `init -f` prints on stderr, in `forward`'s log and bulk summary, and in `--report-json` as the failure's `refusedOutput`; on the console, `init` also names it above the preview, since its one-line failure summary keeps 200 characters. The console, and the Failures entry, also show the output's first and last three lines, where a wrapper shows at a glance: the first three are the body's, after the front matter `init` and `forward` put on it, so a code fence that opens the reply is the first line shown. Each preview line drops a Windows line ending, shows other control characters as `�`, and stops at 200 characters, saying how many more there were.
- **Whole message.** `--report-json` keeps a parity failure's message whole, every violation listed; other failures' messages are still cut at 500 characters ([#430](https://github.com/QuantEcon/action-translation/issues/430)).
- **Out of git.** The folder holds a `.gitignore` of `*`, checked before every write and replaced when it has no `*` line (an empty one, say), so the folder is never committed, in an edition set up before this folder existed too. A lecture named `.gitignore` is not kept there. `setup` also lists `.translate/refused/` in the `.gitignore` it writes. `status`, `doctor` (with `--require-state` too) and sync do not read the folder: a refused output is neither a lecture nor a state file.
- **Cleared.** A later translation of the lecture that is written removes its refused output.
- **Not kept** when the way there is a symbolic link (`.translate`, `.translate/refused`, its `.gitignore`, a folder below it or the file) or the folder cannot be written: the failure says `The refused output was not kept:` and why, and the lecture fails as it would have.
- **A local build at the root.** With `docs-folder: .`, `.translate/refused/` is inside the docs folder. CI never sees it, since it is not committed, but a local `jupyter-book build .` does not skip folders whose names start with a dot, so it would parse a refused lecture and, with a kernelspec, execute it. Delete `.translate/refused/` before a local build, or add `.translate` to `exclude_patterns` in `_config.yml`.

`rate-check.sh` runs `init` with each draw's run directory as the target, so a refused draw's output is in `<draw>/.translate/refused/` there.

### Graceful absence

If `.translate/` doesn't exist, `status`, `backward` and `forward` fall back to git heuristics, and a sync under the default `sync-scope: all` works as before; `doctor` reports the folder missing. Under `sync-scope: existing`, absence is not graceful: a lecture without a state file is out of scope, so an edition with no state files syncs no lecture. Only removals and `_toc.yml` changes reach it.

### Bootstrapping existing projects

For projects that predate `.translate/`, bootstrap state with `status --write-state`:

```bash
npx translate status \
  -s /path/to/source \
  -t /path/to/target \
  -l zh-cn \
  --write-state
```

This:
1. Creates `.translate/config.yml` from the flags. A project without the file needs `-l` (see [Target language](#target-language))
2. For each translated file, records the current source commit as `source-sha`
3. Uses the target file's last commit date as `synced-at`
4. Keeps the model a file's existing state names; otherwise marks `model: unknown` (not recoverable from history)

It refuses in three cases:

- **An English commit dated after the translation's last commit.** The translation may predate the English it would be recorded against: bring it up to date first, for example with `forward`. For a file without a state file this is the only check, and any later commit to the translation passes it, whether or not the translation carries the English: confirm the translation matches the current English before writing its state (`--check-sync`; Step 2 of [Tutorial: Connect an Existing Target](tutorials/connect-existing.md#step-2-check-sync-before-bootstrapping)).
- **English changes since the commit a state file records.** When a file already has a state file and the English file has changed since the commit it records, recording the current commit would mark those changes as carried into the translation. The refusal lists each such file with the English commits since its recorded commit. It also refuses a file whose recorded commit is not in the local source clone, since git cannot tell what changed: pull or unshallow the clone. Once the translation carries every change and is committed, rerun with `--carried` to confirm it. A recorded commit whose version of the file is the current one, such as the merge commit a sync records, passes.
- **A state file that exists but cannot be read.** It is left as it is: repair or delete it.

The first two checks refuse the whole run before anything is written. The third lets the run write the config and the other files' state, then fails, naming each unreadable file. `--force` skips all three; `--carried` skips only the second.

A file gets a state file only when both repositories have it. After the table, the run prints how many state files it wrote, then each file it left without one and why: `source only`, `target only`, `not found` (a `-f` name neither repository has), or the error that stopped the write. An `UNLISTED` lecture keeps the state file it has, and is listed as `state file left as it is (not in the lecture set)`. A run that wrote no state file, or failed to write one, exits 1. One that can write none, such as a mistyped `-f`, also leaves `.translate/config.yml` as it was. With `--json` the same record is the `writeState` field of the output.

On a partial edition, write state only for the lectures it has translated. Without `-f` or `--exclude`, `--write-state` writes one for every lecture both lecture sets hold, subfolders and included files such as `_admonition/gpu.md` too, English copies included, and under `sync-scope: existing` each state file puts its lecture in scope. Run it once per translated lecture with `-f`, or leave the English copies out with `--exclude`, by their paths in the docs folder (`--exclude _admonition/gpu.md`). Pass the edition's own `-d` every time, and never another language's `-l`, since each run rewrites `.translate/config.yml` from the flags:

```bash
npx translate status \
  -s /path/to/source \
  -t /path/to/target \
  -l ml \
  -d lectures \
  -f functions.md \
  --write-state
```

---

## `setup` — Scaffold a target repository

Creates a new GitHub repository for hosting translations. Pairs with `init` for the complete onboarding workflow: `setup` → `init` → push → configure Action.

```bash
npx translate setup --source <owner/repo> --target-language <code> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `--source <owner/repo>` | *(required)* | Source repository (e.g., `QuantEcon/lecture-python-intro`) |
| `--target-language <code>` | *(required)* | Target language code (e.g., `zh-cn`, `fa`) |
| `--source-language <code>` | `en` | Source language code |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder within repos |
| `--visibility <type>` | `public` | Repository visibility (`public` or `private`) |
| `--source-workflow <path>` | *(none)* | Also write the source repo's sync workflow to this file path |
| `--dry-run` | `false` | Preview what would be created |

**What it does:**

1. Derives target repo name: `{source-repo}.{lang}` (e.g., `lecture-python-intro.zh-cn`)
2. Creates GitHub repo via `gh repo create` and clones it locally
3. Writes `.translate/config.yml`, `.github/workflows/review-translations.yml`, `.github/workflows/rebase-translations.yml` (both name the source repository and the docs folder), `.gitignore`, `README.md`
4. Makes initial commit and pushes

**Requirements:** The `gh` CLI must be installed and authenticated (`gh auth login`).

**Example:**

```bash
# Scaffold and clone a new target repo
npx translate setup --source QuantEcon/lecture-python-intro --target-language zh-cn

# Preview without creating
npx translate setup --source QuantEcon/lecture-python-intro --target-language zh-cn --dry-run
```

## `doctor` — Health check for target repos

Validates that a target translation repository is properly configured. Like `brew doctor` or `flutter doctor` — traffic-light output.

```bash
npx translate doctor -t <target-path> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-t, --target <path>` | *(required)* | Target repository path |
| `-s, --source <path>` | *(optional)* | Source repository path (enables cross-repo checks) |
| `-d, --docs-folder <folder>` | from config | Documentation folder (reads from `.translate/config.yml` if not provided) |
| `--check-gh` | `false` | Also check `gh` CLI availability and authentication |
| `--require-state` | `false` | Fail on any gap in the edition's state files, for a required CI check (see [Requiring state files](#requiring-state-files)) |
| `--json` | `false` | Output as JSON |

**What it checks:**

| Check | Description |
|-------|-------------|
| `.translate/config.yml` | Config exists, can be read (a repeated key is named) and has required fields |
| Lecture set | The edition's `_toc.yml` can be read; counts its lectures, and the entries with no file in the edition |
| `.translate/state/` | Every lecture in the edition's lecture set has a state entry. With `--require-state`, the four checks below |
| Heading maps | Every lecture in it that has sections has a `heading-map` in frontmatter |
| Workflow | `.github/workflows/` has a translation workflow |
| Source repo | Source path is accessible, and its docs folder has a lecture set (if `-s` provided) |
| Section alignment | Section counts match between source and target, for the lectures both lecture sets hold (if `-s` provided) |
| `gh` CLI | `gh` is installed and authenticated (if `--check-gh`) |

The lecture set is the edition's own (see [Which files the commands see](#which-files-the-commands-see)). Without a `_toc.yml` the `Lecture set` check fails with the reason, and the state-file, heading-map and section-alignment checks, which run on it, do not run; the others still do.

Exits with code 1 if any check fails — suitable for CI.

**Example:**

```bash
# Check a target repo
npx translate doctor -t ~/repos/lecture-python-intro.zh-cn

# Include source cross-checks
npx translate doctor -t ~/repos/lecture-python-intro.zh-cn -s ~/repos/lecture-python-intro

# JSON output for scripting
npx translate doctor -t ~/repos/lecture-python-intro.zh-cn --json

# Fail on any gap in the state files, as a required CI check does
npx translate doctor -t ~/repos/lecture-python-programming.ml --require-state
```

### Requiring state files

Under `sync-scope: existing` a lecture's state file decides whether it syncs: a lecture without one is never synced, and an English copy with one is (see [Partial editions](action-reference.md#partial-editions)). Without the flag, a lecture without a state file is only a warning. With `--require-state`, the `.translate/state/` check fails on each of these, and names every file ([#370](https://github.com/QuantEcon/action-translation/issues/370)):

| | Fails on | Fix |
|---|---|---|
| (a) | A lecture in the edition's lecture set with no state file, `.translate/state/<path>.yml`, that `state-exceptions` does not declare | Record its sync point with `translate status -f <file> --write-state`, or declare it |
| (b) | A declared exception in the lecture set that has a state file, which puts it in sync's scope | Delete the state file, or take the file out of `state-exceptions` |
| (c) | A file under `.translate/state/` with no lecture: the edition has no `.md` at its path, or it is not a `<path>.md.yml` at all (a `.gitkeep`, a `.DS_Store`, a `notes.yml`), which sync never reads | Restore the lecture, or delete the file |
| (d) | A state file of a lecture the edition has that cannot be read, with the reason, which names the key it rejects | Repair it, or delete it |

It also fails on a `state-exceptions` it cannot use (see [Declaring exceptions](#declaring-exceptions)). Every item is reported in one run.

The lecture set is the edition's own (see [Which files the commands see](#which-files-the-commands-see)): the documents its `_toc.yml` lists, then the `.md` files they include, limited to the files the edition has. A partial edition's mirrored ToC lists lectures it has not taken; with no file behind them they are not lectures, and they do not fail. An included file such as `_admonition/gpu.md` is in the set only when one of the edition's own lectures includes it. A state file that has no lecture and cannot be read counts as one with no lecture. Names are compared exactly, so on a macOS clone a state file `Intro.md.yml` for `intro.md` fails as both a missing state file and one without a lecture, as it does on a Linux runner and for sync.

Two cases warn and do not fail:

- **A lecture outside the lecture set kept with its state file**, which `status` lists as `UNLISTED`: a lecture taken out of the ToC and kept, which sync no longer updates ([#449](https://github.com/QuantEcon/action-translation/issues/449)). If its state file cannot be read, that still fails (d).
- **A stale exception**: a declared file the edition does not have, or one outside its lecture set. It changes nothing for sync, so it does not block CI; remove it to keep the list honest.

Without a `_toc.yml` the edition has no lecture set: the `Lecture set` check fails, and so does the state check, which then checks nothing. `doctor` exits 1 on any failed check, so a CI job that runs `--require-state` also fails on the other checks, such as `.translate/config.yml`, `Lecture set` and `Workflow`.

The console names the first five files of each group. `--json` adds `"requireState": true` at the top, and the state check's `data` holds every one, each list sorted: `missing` (a), `declaredWithState` (b), `orphaned` (c, as paths under `.translate/state/`), `corrupt` (d, each with its `reason`), `unlisted`, `staleExceptions`, and `exceptionErrors`, the problems with `state-exceptions`. `summary` is unchanged.

#### Declaring exceptions

A lecture meant to have no state file, such as an English copy that a partial edition keeps until its review round, is declared in `.translate/config.yml` under `state-exceptions`, a mapping from its path, relative to the docs folder, to the reason:

```yaml
state-exceptions:
  intro.md: English copy until its review round
```

It is a mapping rather than a list so that each reason survives the commands that rewrite the config, such as `status --write-state`, which keep the key but drop YAML comments. A bare date as a reason (`2026-12-01`) is read as text. A key is read in the lecture set's spelling, so `./intro.md` names `intro.md`. A key written relative to the repository, such as `lectures/intro.md`, names no lecture: `doctor` lists it as stale and says to write it relative to the docs folder. The check fails, naming each problem, on a `state-exceptions` that is not a mapping, a reason that is not non-empty text, a path that is absolute or leaves the docs folder, a path that is not a `.md` file, a repeated key, and two keys that name one file.

Declare only what the lecture set holds. An included file such as `_admonition/gpu.md` joins the set when the edition takes the first lecture that includes it, and needs its declaration from then on; declared before, it is a stale exception.

`doctor` has no `--exclude`. [#370](https://github.com/QuantEcon/action-translation/issues/370) proposed one; the exceptions are declared in the config instead, each by name, so that they are reviewed in the edition's own PRs and every CI job runs the same command.

#### Running it in CI

The check is meant to run in every edition that syncs, as a required status check on every PR and on pushes to `main`: `sync-scope` retires once every syncing edition does (see [Partial editions](action-reference.md#partial-editions)). The CLI is not on npm, so the job checks out this repository at a release tag beside the edition and builds it, as in [Installation](#installation). Pin a release that has `--require-state`, and move the pin when you upgrade. `translate setup` is to scaffold this job ([#371](https://github.com/QuantEcon/action-translation/issues/371)).

```yaml
name: State files

on:
  pull_request:
  push:
    branches: [main]

jobs:
  state-files:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          path: edition
      - uses: actions/checkout@v7
        with:
          repository: QuantEcon/action-translation
          ref: v0.33.0 # or a later release; v0.33.0 is the first with --require-state
          path: action-translation
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Build the translate CLI
        working-directory: action-translation
        run: npm ci && npm run build:cli
      - name: Check the state files
        run: node action-translation/dist/cli/index.js doctor -t edition --require-state
```

`doctor` reads the docs folder from the edition's `.translate/config.yml`. Then make the job a required status check in the edition's branch protection, so that a PR cannot merge while it fails.

## `headingmap` — Generate heading-maps

Generates heading-maps by comparing source and target section headings by position. No LLM calls required — a pure structural comparison.

```bash
npx translate headingmap -s <source-path> -t <target-path> [options]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `-s, --source <path>` | *(required)* | Source repository path |
| `-t, --target <path>` | *(required)* | Target repository path |
| `-f, --file <filename>` | *(optional)* | Single file to process; exits 1 when either repository lacks it |
| `-d, --docs-folder <folder>` | `lectures` | Documentation folder |
| `--exclude <glob>` | *(optional)* | Exclude files by docs-relative path; `*` at either end matches any text (repeatable) |
| `--json` | `false` | Output as JSON |
| `--dry-run` | `false` | Show what would be generated without writing |

**What it does**, for each lecture both lecture sets hold, or the `-f` file (see [Which files the commands see](#which-files-the-commands-see)):

1. Parses both source and target files to extract section headings
2. Matches sections by position (first source section → first target section)
3. Builds a `heading-map` mapping source headings → target headings
4. Injects the `heading-map` into the target file's YAML frontmatter

**Example:**

```bash
# Generate heading-maps for every lecture
npx translate headingmap -s ~/repos/lecture-python-intro -t ~/repos/lecture-python-intro.zh-cn

# Single file, preview only
npx translate headingmap -s ~/source -t ~/target -f intro.md --dry-run

# Exclude specific files
npx translate headingmap -s ~/source -t ~/target --exclude status.md --exclude about.md
```
