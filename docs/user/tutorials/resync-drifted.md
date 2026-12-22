---
title: "Tutorial: Resync a Drifted Target"
subtitle: Catch up when translations fall behind the source
---

# Tutorial: Resync a Drifted Target

This tutorial covers diagnosing and recovering when translations have fallen behind the source — whether due to failed syncs, rapid source changes, manual edits, or periods where the automated pipeline wasn't active.

By the end, you'll have all drifted files resynced to match the current source content.

**Time:** ~15 minutes for diagnosis + ~2 minutes per file for resync
**Cost:** ~$0.16/file for resync using `claude-sonnet-5`

## When to use this tutorial

Use this when:

- **Source moved faster than the sync pipeline** — multiple PRs merged before translation PRs were reviewed
- **The sync workflow was turned off** or broken for a period
- **You manually edited the source** without going through PRs
- **You're onboarding** and some files were already outdated when you connected

## Overview

```
Step 1: Diagnose drift                (translate status)
Step 2: Triage — understand changes   (translate backward, optional)
Step 3: Resync drifted files          (translate forward)
Step 4: Review and commit             (git diff + git commit)
Step 5: Verify alignment              (translate status)
```

---

## Step 1: Diagnose drift

Run `status` to see which files have drifted:

```bash
npx translate status \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn
```

`status`, `backward` and `forward` take the language from the target's `.translate/config.yml`. If the target has none, add `-l zh-cn` to each of these commands below (see [Target language](../cli-reference.md#target-language)).

Example output:

```
Sync Status: lecture-python-intro ↔ lecture-python-intro.zh-cn (zh-cn)

  File                              Status
  ────────────────────────────────  ────────────────────
  intro.md                          ✅ ALIGNED
  cobweb.md                         ✅ ALIGNED
  solow.md                          ⏳ OUTDATED
    ↳ SOURCE has 3 newer commits
  cagan_adaptive.md                 ⏳ OUTDATED
    ↳ SOURCE has 1 newer commit
  pv.md                             ⚠️ SOURCE_AHEAD
    ↳ SOURCE: 8 sections, TARGET: 7
  new_lecture.md                    ➕ SOURCE_ONLY
```

**Understanding the drift categories:**

| Status | What happened | Recovery approach |
|---|---|---|
| `OUTDATED` | Source has newer commits since last sync | `forward` resync |
| `SOURCE_AHEAD` | Source added new sections | `forward` resync |
| `SOURCE_ONLY` | Entirely new file in source | `init -f <file>` |
| `TARGET_AHEAD` | Target has more sections than source | Investigate manually |
| `UNLISTED` | Taken out of the ToC, kept in the edition with its state file; sync no longer updates it | Put it back in the ToC, or remove it and its state file |

`status` lists the lectures in either repository's lecture set: the documents its `_toc.yml` lists, and the files they include, such as `_admonition/gpu.md` (see [Which files the commands see](../cli-reference.md#which-files-the-commands-see)).

Before resyncing, run a health check to verify the target repo is properly configured:

```bash
npx translate doctor \
  -t ~/repos/lecture-python-intro.zh-cn
```

Fix any ❌ failures before proceeding — for example, missing heading-maps can be fixed with:

```bash
npx translate headingmap \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn
```

For JSON output (useful for scripting):

```bash
npx translate status \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --json
```

---

## Step 2: Understand what changed (optional)

Before blindly resyncing, you may want to understand *what* changed in the source. This is especially useful if significant time has passed.

### Quick: Check git log

```bash
cd ~/repos/lecture-python-intro
git log --oneline --since="2026-01-01" -- lectures/solow.md
```

### Thorough: Run backward analysis

The `backward` command does a deeper analysis — it can tell you whether the translations contain improvements worth preserving:

```bash
npx translate backward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  -f solow.md
```

This produces a report with categorized suggestions. If the translation contains bug fixes or clarifications not in the source, you might want to backport those before resyncing.

For a full analysis of all files:

```bash
npx translate backward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn
```

:::{tip}
`backward` with `.translate/` state files is smart — it automatically skips files where the source hasn't changed since the last sync. This makes bulk runs efficient even on large projects.
:::

---

## Step 3: Resync drifted files

### Single file resync

For surgical recovery, resync one file at a time:

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  -f solow.md
```

The forward pipeline:
1. **Triage** — lightweight LLM call to distinguish real content changes from i18n-only differences
2. **RESYNC** — sends complete source + existing translation to Claude, which produces an updated translation preserving existing style
3. **Write** — writes the updated file to disk and updates `.translate/state/`

Review the changes:

```bash
cd ~/repos/lecture-python-intro.zh-cn
git diff lectures/solow.md
```

The RESYNC mode is designed to preserve existing translation style and terminology — it only changes sections where the source content actually differs. Look for:

- New sections that were added
- Updated content that reflects source changes
- Existing translations that should be largely unchanged

If the changes look wrong, undo with:

```bash
git restore lectures/solow.md
```

### Bulk resync (all outdated files)

To resync everything that's drifted:

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn
```

This automatically:
1. Runs `status` and selects every file carrying a divergence flag (OUTDATED, SOURCE_AHEAD, TARGET_AHEAD, or MISSING_HEADINGMAP)
2. Triages each candidate (skips files with only i18n differences)
3. Resyncs files with real content changes
4. Shows a summary table

```{warning} Discovery has a blind spot before bootstrap
Discovery works from structural and git-metadata signals. A file whose *content* is stale but whose section structure matches the source, whose heading map is present, and whose `.translate/state/` is absent (e.g. a repo not yet bootstrapped with `status --write-state`) carries no divergence flag and will not be discovered. Run `npx translate status --check-sync` (LLM content triage) to find such files, then resync them explicitly with `-f <file>`. After the first resync wave is merged, per-file state makes discovery exact.
```

Example output:

```
─── Forward Resync Summary ───────────────────────────
  Files processed: 4
  Files resynced:  3
  Files skipped:   1
    intro.md: i18n only
  API usage:       7 call(s), 24210 input + 12150 output tokens, cache: 0 read + 0 written
─────────────────────────────────────────────────────
```

### Excluding files

Skip specific files from a bulk resync:

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --exclude intro.md \
  --exclude "troubleshooting*"
```

### GitHub PR mode

Instead of writing changes locally, create one PR per file in the target repo:

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --github QuantEcon/lecture-python-intro.zh-cn
```

Each PR is created on a `resync/{filename}` branch with labels `action-translation`, `action-translation-sync`, and `resync`. The `action-translation` label is what the review workflow triggers on, so resync PRs get AI review automatically. All three labels must already exist in the target repo — `gh pr create` fails if any is missing.

---

## Step 4: Review and commit

After running `forward` locally, review all changes:

```bash
cd ~/repos/lecture-python-intro.zh-cn

# See which files changed
git status

# Review all diffs
git diff

# Review a specific file
git diff lectures/solow.md
```

**What to check:**

- Heading-maps should be intact or updated correctly
- Code cells should be preserved (especially i18n font configuration)
- New sections should be present and well-translated
- Existing sections should have minimal changes

**Selective commit** — if some files look good but others need manual fixes:

```bash
# Stage the good files
git add lectures/solow.md lectures/cagan_adaptive.md

# Undo the one that needs manual attention
git restore lectures/pv.md

git commit -m "Resync solow.md and cagan_adaptive.md to match current source"
git push origin main
```

**Commit everything:**

```bash
git add .
git commit -m "Resync all drifted files to match current source"
git push origin main
```

---

## Step 5: Verify alignment

After committing and pushing, run `status` again:

```bash
npx translate status \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn
```

All previously-drifted files should now show `✅ ALIGNED`.

If any files still show as `OUTDATED`, it may be because the source changed *again* between your resync and your status check. This is normal in active repos.

---

## Handling special cases

### New files (SOURCE_ONLY)

Files that exist only in the source need a fresh translation, which is `init`'s job — `forward` resyncs an *existing* translation and errors with `Target file not found` when there is nothing to resync. Use `init -f` to translate the single new file, which may be one the lectures include, such as `-f _admonition/gpu.md`:

```bash
npx translate init \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --target-language zh-cn \
  -f new_lecture.md
```

`init -f` leaves the edition's other files alone: it copies only the non-markdown files from the source docs folder that the target lacks, never overwriting a localized `_config.yml`, `_toc.yml` or asset, and with `-f` it writes no `TRANSLATION-REPORT.md`. The edition's `.translate/config.yml` must match the flags (`--target-language`, and `-d` if the docs folder is not `lectures`), or the run stops before translating anything. Run it on a clean working tree and check `git status` before committing: a non-markdown file the source added since the edition last copied one is copied in, and the PR may not need it. The edition's `_toc.yml` is kept too, so add the new lecture's entry to it by hand.

### Target-only files (TARGET_ONLY)

Files that exist only in the target are either **deliberate additions** — the supported way to carry edition-specific content, since sync never touches a file without a source counterpart (see [the FAQ on adding content to a translated edition](../faq.md#how-do-i-add-content-to-a-translated-edition-that-isnt-in-the-source)) — or **orphans**, left behind when the source file was deleted or renamed. Check git history:

```bash
cd ~/repos/lecture-python-intro
git log --oneline --all --follow -- lectures/old_name.md
git show --name-status -M <newest commit from that log>
```

The second command says which it was: `D lectures/old_name.md` for a deletion, or `R100 lectures/old_name.md lectures/new_name.md` for a rename (the log alone lists the commit either way). Two cases read differently:

- **The commit is a merge.** `git show` then prints no file list at all. Compare the merge with its first parent instead: `git show --name-status -M -m --first-parent <commit>`.
- **The rename came with heavy edits.** Below 50% similarity git does not pair the two names, so the rename shows as `D lectures/old_name.md` beside an `A` for a new file in the same commit. A `D` for the old name beside an `A` for a new one in the same commit is a rename with edits: treat it as a rename.

If the file was deleted intentionally, remove it from the target together with its state file, `.translate/state/<file>.yml` (for `lectures/old_name.md`, `.translate/state/old_name.md.yml`):

```bash
cd ~/repos/lecture-python-intro.zh-cn
git rm --ignore-unmatch lectures/old_name.md .translate/state/old_name.md.yml
git commit -m "Remove orphaned translation (source deleted)"
```

`--ignore-unmatch` lets the command pass when the lecture never had a state file. If the edition's `_toc.yml` still lists the lecture, remove its entry too. Removing only the `.md` leaves the state file behind. The file reads as a lecture the edition still tracks, and under `sync-scope: existing` a state file puts the lecture in sync's scope, so a lecture the English later restores is not synced as new.

If the source **renamed** the file (the `R` line above gives the new name, or the `A` line beside the `D`), keep the translation and move it, with its state file, to the new name:

```bash
cd ~/repos/lecture-python-intro.zh-cn
git mv lectures/old_name.md lectures/new_name.md
git mv .translate/state/old_name.md.yml .translate/state/new_name.md.yml   # skip if it has no state file
```

Update the lecture's entry in the edition's `_toc.yml` to the new name, then run `npx translate status -s ~/repos/lecture-python-intro -t . -f new_name.md`. The state file still records the commit from before the rename, so the lecture reads `OUTDATED`. Resync it with `forward -f new_name.md`. If `forward` finds nothing to change (its triage reports the content identical, or the changes only i18n), it skips the file and writes no state file, so record the rename commit with `status -f new_name.md --write-state`. That command stops and lists the rename commit as an English change since the recorded sync point, because it cannot tell that the commit changed no content. Once you have checked that the translation matches the renamed source, rerun it with `--carried`. Then commit the moved files and the new state file.

### TARGET_AHEAD (more sections in target)

This usually means someone added content directly to the translation that doesn't exist in the source. Before resyncing, run `backward` to check if the extra content is worth backporting:

```bash
npx translate backward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  -f problem_file.md
```

If the backward analysis finds valuable additions, create Issues in the source repo:

```bash
npx translate review reports \
  --repo QuantEcon/lecture-python-intro
```

After backporting the content to the source, run `forward` to realign.

### Large-scale drift (most files outdated)

For very large drift (e.g., dozens of files), consider using the GitHub PR mode so changes can be reviewed individually:

```bash
npx translate forward \
  -s ~/repos/lecture-python-intro \
  -t ~/repos/lecture-python-intro.zh-cn \
  --github QuantEcon/lecture-python-intro.zh-cn
```

This creates one PR per file, making it easier for reviewers to handle.

---

## Preventing future drift

To minimize drift:

1. **Keep the sync workflow active** — it handles routine changes automatically
2. **Merge translation PRs promptly** — a backlog of unmerged PRs causes compound drift
3. **Run `status` periodically** — a quick check catches problems early:
   ```bash
   npx translate status -s ~/source -t ~/target
   ```
4. **Use the review workflow** — automated quality checks catch issues before they're merged

## Next steps

- [Tutorial: Fresh Setup](fresh-setup.md) — for new translation projects
- [Tutorial: Connect an Existing Target](connect-existing.md) — for repos that pre-date action-translation
- [Tutorial: Backward Analysis & Review](backward-review.md) — find improvements worth backporting
- [Tutorial: Automated Maintenance](automated-maintenance.md) — set up scheduled drift detection
- [CLI Reference](../cli-reference.md) — full command documentation
