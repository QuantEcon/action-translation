---
title: FAQ
---

# Frequently Asked Questions

## General

### What file formats does the action support?

Only MyST Markdown (`.md`) files. The parser is specifically designed for MyST Markdown with its directives, roles, math blocks, and code cells. It does not process Jupyter notebooks, reStructuredText, or other formats.

### What languages are supported?

The GitHub Action supports the configured languages only — the target languages are currently Chinese (`zh-cn`), Farsi (`fa`), French (`fr`), Malayalam (`ml`), and Japanese (`ja`), each with language rules and a glossary, and `en` is configured as the source language (it passes validation too) — anything else is rejected as `target-language` before any work happens. The CLI accepts any language code, using Claude's general translation ability with no language-specific rules for unconfigured codes. Adding a language to the Action means adding a `LANGUAGE_CONFIGS` entry (see [Language configuration](language-config.md)).

### How much does it cost to run?

Costs depend on document size and the Claude model used. With `claude-sonnet-5` ($2 / $10 per M input/output tokens; rough estimates, see the [CLI cost table](cli-reference.md#cost-estimates)):
- **Sync mode** (per PR): ~$0.06–0.25 depending on how many sections changed
- **Backward analysis** (51 files): ~$1.10 total
- **Forward resync** (per file): ~$0.16–0.22

Use `--dry-run` with CLI commands to preview what would be done without making API calls.

### Is an Anthropic API key required?

Yes, for any operation that involves translation or analysis. The `status` CLI command and `review` command (which reads existing reports) do not require an API key.

## Sync mode

### Why did the action create a PR with no changes?

This can happen if:
- The merged PR changed files outside the `docs-folder` pattern
- The changed files were not `.md` files
- The translation of the changed sections is identical to what was already in the target

### Does sync run for PRs merged into branches other than `main`?

No. The workflow's `branches: [main]` filter stops the run before it starts, and the action itself skips a merged PR whose base branch is not the repository's default branch — the `\translate-resync` comment path included. A long-lived work branch (a theme migration, a rewrite in progress) is not a publication, so merging into it must not open translation PRs. If your sync workflow predates the filter, add `branches: [main]` under `pull_request:`; the action's check covers the gap until you do.

### The action created a PR but some sections weren't translated

Check that:
1. The changed sections are detected correctly — the action compares the PR's base and head for each file
2. The heading-map in the target file is up to date (see [Heading Maps](heading-maps.md))
3. The document structure hasn't diverged significantly between source and target

### Can I retrigger the action for a specific PR?

Yes. Comment `\translate-resync` on the **merged** PR in the source repo. The workflow will re-run the sync for that PR's changed files.

To retrigger only a specific language, add the language code. The command is the comment's first line, with nothing else on it:

| First line of the comment | What it retriggers |
|---|---|
| `\translate-resync` | All languages |
| `\translate-resync fa` | Farsi only |
| `\translate-resync zh-cn` | Chinese only |

Requirements:
- The workflow must include the `issue_comment` trigger (see [Action Reference](action-reference.md) for the YAML)
- The comment must be on a pull request, not a plain issue — GitHub raises `issue_comment` for both
- You must be an `OWNER`, `MEMBER` or `COLLABORATOR` of the source repo. A resync run spends Anthropic credits and uses the target-repo PAT, so comments from anyone else are ignored — at the workflow level (no job starts) and again inside the action. `CONTRIBUTOR` (anyone with one merged PR) is deliberately not enough
- The PR must be merged (on an open PR, nothing is translated)
- The comment body must start with `\translate-resync`
- The language code, if you give one, must be one supported language. For anything else on that line, such as a mistyped code (`\translate-resync frr`) or a second language (`\translate-resync fa zh-cn`), nothing is translated, and each language's workflow run says so in a comment on the PR. For two languages, post two comments. A note goes on a line of its own below the command, where it is not read

A resync rebuilds every file the PR changed from the PR's merge-time snapshot, not from the source as it is now. Use it only when none of those files has changed on the source's default branch since the PR merged (`git rev-list --count <merge sha>..origin/main -- <path>` prints 0 for each); otherwise it reverts the later changes (#276). For anything else, including drift recovery beyond a single PR, use the CLI `forward` command — it works on any file regardless of PR history.

### Why didn't a PR merged from a fork sync?

GitHub gives a workflow run that a fork's pull request triggers no secrets, so the sync cannot reach the Anthropic API or the target repo. Depending on the repository's setting for outside contributors' workflows, the runs are either held for approval or run and fail, and approving a held run cannot help. Nothing reports either outcome. Comment `\translate-resync` on the PR as soon as it has merged: that run starts in the source repository's own context, with its secrets (#415). A resync regenerates from the PR's merge-time snapshot, so once a later merge has changed the same files, use `translate forward` instead (#276).

### What happens when the sync workflow fails?

When the sync workflow encounters an error (API failure, parsing error, etc.), it automatically opens a **GitHub Issue** in the source repository with:
- The title `Translation sync failed for PR #N (language)`
- A list of errors encountered
- Recovery advice for each failed lecture
- The label `translation-sync-failure`

To recover, follow the issue's advice. For a lecture the edition has, run `translate forward -f <file>` from a checkout of the source's default branch, except on a natively reviewed lecture, which takes the change by hand; for a lecture the edition does not have yet, run `translate init -f <file>`. Comment `\translate-resync` on the original merged PR only when no file the PR changed has changed on the source's default branch since it merged (#276), and after fixing the cause: a resync repeats a structural-parity failure exactly. To retry only a specific language, use `\translate-resync zh-cn` or `\translate-resync fa`. A later sync of the same PR and language closes the issue when it opens its translation PR without errors, or when it passes with nothing to deliver.

### Why does the failure issue say a lecture's translation is "behind"?

Sync carries one PR's change, from the English before it to the English after, into the edition's translation, so the translation has to match the English before (#420). Before calling the model, sync compares the English at the commit the lecture's state file records with the English the PR changed. If they differ, the lecture is not synced, and the issue says why:

- **behind**: an earlier change never reached the edition, for example because its sync failed. Recover the lecture first with `translate forward -f <file>`; that includes this change. If the edition does have the earlier change, the state file is what is behind: sibling sync PRs merged out of source order leave it at the older PR's commit. The issue then says how to correct it with `translate status --write-state --carried`, from a source clone checked out at the PR's parent, instead of regenerating the lecture.
- **ahead**: the translation is already past this PR, as after a resync of an older PR. Nothing is owed if the lecture has this PR's change.

A `\translate-resync` cannot fix either while the state file stands, since it carries the same change into the same translation.

When an earlier translation PR that carries the lecture is still open in the edition, the lecture is synced anyway, on top of the translation without that PR's change. If that change left the lecture's structure alone, the sync PR is opened and its body names the open PR: merge that one first, and rebase mode rebuilds the sync PR. If the sync fails, the issue keeps the lecture's own error and adds that the open PR carries the English this change assumes, naming it: merge it first, then carry this change.

### Does the action post any status updates?

Yes. On successful sync, the action posts a **confirmation comment** on the source PR with:
- A link to the translation PR in the target repo
- A list of translated files

This gives visibility to the PR author and reviewers that the translation was created. A run left with nothing to sync posts no comment on the source PR; under `sync-scope: existing` its job summary lists what it skipped. Under either scope it closes any failure issue an earlier run opened for the same PR and language, with a comment that links the run.

:::{note}
Because success comments are posted via the GitHub API on the source PR, they trigger the `issue_comment` event again. This causes the sync workflows to start, but the `if:` condition correctly skips them (the comment body doesn't start with `\translate-resync`). These skipped runs use no compute and complete in ~1 second. This is a known GitHub Actions limitation — `issue_comment` cannot filter by comment body at the trigger level.
:::

### Can an edition sync only the lectures it has reviewed?

Yes. Set `sync-scope: existing`, a temporary input, on the edition's sync job. A changed lecture then syncs only when the edition has its state file, `.translate/state/<file>.yml`, on its default branch. `translate init` writes one with each lecture, so a lecture joins sync when the PR that adds it, state file included, merges. Other changed lectures are skipped before any model call and never translated from scratch. See [Partial editions](action-reference.md#partial-editions), which also says when the input retires, and [Tutorial: Fresh Setup](tutorials/fresh-setup.md#one-reviewed-lecture-at-a-time) for adding lectures one at a time.

### What does "Lectures Not Synced" in a sync PR mean?

The edition syncs with `sync-scope: existing`, and the source PR also changed lectures the edition does not have yet: there is no state file for them under `.translate/state/`. They were skipped, not translated, and are left out of the PR's metadata.

Nothing needs doing for a lecture nobody has drafted for the edition yet: it joins sync when the PR that adds it merges. A lecture that has been drafted but whose PR has not merged is another matter: its PR must carry this change before it merges, because sync will not. Run `translate status -f <file>` on that PR's branch to check (see the known gap under [Partial editions](action-reference.md#partial-editions)).

A lecture listed under **State File Without a Lecture** needs fixing: the edition has its state file but not the lecture. Restore the lecture, or remove its state file.

### Why did a changed lecture get no sync PR?

Under either `sync-scope`, a changed `.md` file syncs only when it is in the source's lecture set: listed in the docs folder's `_toc.yml`, or included with `{include}` by a lecture that is. A draft, a `README.md` or an entry commented out of the ToC is left alone, and the job summary on the workflow run's page lists it under **Not synced: outside the lecture set**. A source PR that changes only such files passes with no PR. To sync the file, list it in `_toc.yml`, or include it from a lecture that is listed. See [Which files sync](action-reference.md#which-files-sync).

Under `sync-scope: existing`, it also happens when the lecture is out of scope and the run has nothing else to sync (no `_toc.yml` change, no removal). Such a run passes without a PR, a new failure issue or a comment on the source PR; its job summary, on the workflow run's page, lists each skipped lecture and why. If an earlier run opened a failure issue for the same PR and language, this run closes it.

If the edition does have the lecture, check that:

- Its state file is on the edition's default branch: the lecture's PR must carry `.translate/state/<file>.yml` beside the lecture. `translate doctor --require-state`, run as a required check in the edition's CI, fails a PR without it (see [Requiring state files](cli-reference.md#requiring-state-files)).
- Its PR merged before the change did. A lecture is out of scope until then, so a change that merges after the lecture is drafted and before its PR merges must be carried in that PR (see the known gap under [Partial editions](action-reference.md#partial-editions)).
- It was not renamed in a sync PR that is still open. Until that PR merges, the edition's state file is under the old name, so a change to the lecture at its new path is not synced. Once it merges, `translate status -f <new name>` reports the lecture `OUTDATED`.

An error in the scope check is not a skip: the run fails and opens a failure issue, and its job summary lists the error under **Scope unknown**. (An in-scope lecture whose content then cannot be read fails the run too; that error is in the failure issue and the log.) If the run cannot read the edition at all, as with a `target-repo` that names no repository the token can see, it syncs nothing, not even a `_toc.yml` change or a removal. If it cannot tell whether a lecture is in scope, the lectures it could check still sync; should the edition's bibliography then fail to read as well, nothing syncs, and the failure issue lists both errors.

### How do I add a new language?

1. Create a target repository (e.g., `your-repo.ja` for Japanese)
2. Add a workflow file in the source repo for the new language
3. Optionally add a glossary at `glossary/ja.json`
4. Optionally add language rules in `src/language-config.ts`

See [Language Configuration](language-config.md) for details.

### Why did the translated section captions in `_toc.yml` revert to English after a sync?

They should no longer. A sync mirrors the source `_toc.yml` so that lecture additions, removals and reorderings propagate, and in v0.29.3 and earlier it mirrored the part captions too, overwriting whatever the edition had translated — silently, because English captions build fine and review mode never looks at the TOC. The sync now reads the target's current `_toc.yml` and carries each part's translated caption forward, matching parts by the lectures they contain rather than by name or position, so a part that gains or loses a lecture keeps its caption. Only the caption lines change; the rest of the TOC is byte-identical to the source, unless the same run failed to deliver a new lecture, whose entry is also removed (see *A sync PR lists files under "Files Failed"* below).

Two cases still land in English, both on purpose. A **new part** — one sharing no lectures with any part in the target — arrives with its source caption, and the run log warns `has no counterpart in the target TOC`; translate it in the sync PR before merging. A part whose caption was **never translated** (byte-identical to the source in the target already) stays that way and is logged as `not localised`; that is the state to fix once in the edition, after which every later sync preserves it.

### How do I add content to a translated edition that isn't in the source?

Put it in a **target-only file** — a new `.md` file in the target repo's docs folder, added to the target's `_toc.yml`. Sync only ever touches files that exist in the source, so a target-only file is never modified, resynced, or removed by automation. The `status` command lists such files as `TARGET_ONLY` so they stay visible.

Do **not** add extra sections inside a synced file. The sync mirrors the source document's structure, so a section that has no counterpart in the source is removed on the next sync of that file. The removal is deliberate — it is how upstream deletions propagate — and the sync PR lists every removed target-only section under "Target-Only Sections Removed" so a reviewer can catch the case where the content was human-authored. If that happens, restore the content into a target-only file and merge the sync.

If the addition is an *improvement to existing content* rather than new material, consider contributing it to the source repository instead (`translate backward` helps capture such improvements) — then every language edition benefits and the sync carries it back to yours.

### A sync PR lists files under "Files Failed" — is the PR safe to merge?

Usually, but it is partial: read the failure issue it names first, and look for a ToC warning under the list of failed files, which a failed rename can bring (below). The PR carries the files the run delivered and lists every file it did not under **Files Failed**, each with its reason (#259): a lecture held back before translation, such as one whose translation is behind the change (see [How sync mode works](action-reference.md#how-sync-mode-works)), or one whose translation failed, most often the structural-parity guard refusing a translation whose directive sequence came back scrambled. A failed lecture the edition already has keeps its current translation and its state file, which the PR does not advance, so a later sync still sees the change as owed. The PR's machine-readable metadata declares only the files the PR delivers, with the failed ones in a separate `failed` list, so neither rebase mode nor a later sync's premise check reads the PR as carrying a failed lecture.

A failed lecture that is _new_ to the edition is marked _(new to the edition)_. Its `_toc.yml` entry is removed from the same PR so the target builds cleanly, and the removal takes out only that entry's lines — nothing else in the TOC changes because of it (the translated part captions are still carried forward as usual). A rebase of the PR keeps the entry out while the edition lacks the lecture; it does not retry the lecture, which the failure issue's recovery steps deliver (`translate init -f <file>`). Nothing puts the entry back: a later sync mirrors the source's ToC only when the source PR it syncs changes the ToC, and `translate init -f` does not change a `_toc.yml` the edition has. Once the lecture is in the edition, add its entry back by hand where the source's ToC lists it; the failure issue names the entry and the ToC. A renamed lecture counts as new only when the edition has it under neither name, so one the edition already has under its new name, as on a resync after the rename was delivered, keeps its entry.

A failed **rename** of a lecture the edition has needs a change by hand when the same PR changes a `_toc.yml`. That ToC comes from the source, so it lists the lecture under its new name, which the edition does not have, and no longer under the old name, which it has, and the target build fails. The PR body warns about it under the list of failed files, naming each entry to change back, the ToC's `root` included, and the failure issue repeats it: change the entry back to the old name just before merging, and to the new name again once the rename is delivered. Leave it until then, because a rebase of the PR, which the merge of another PR changing the same file starts, takes the source's ToC again and undoes the change. The warning comes only when the run read that the edition lacks the new name: when the edition has it, the entry is right, and when that read fails, the run cannot tell, so it says nothing rather than ask for a change that could break a correct ToC. The PR does not repair the ToC itself yet; that is the remaining part of #259.

Read the section's ToC sentence carefully. If it names the TOC the entry was removed from, the PR is self-consistent. If it says _no `_toc.yml` was part of this sync_, nothing was removed because nothing needed to be in this changeset — but the target's existing TOC may already list the file (for example, from a concurrent sync that mirrored the whole source TOC), and the build will fail until the file arrives. The failure issue opened on the source repository carries the error details and the recovery steps.

### The `forward` command changed too many lines

The RESYNC translation mode is designed to preserve existing style and only change what's needed. However, Claude may occasionally rephrase sections unnecessarily.

Mitigation:
- Review changes with `git diff` before committing
- Use `git restore .` to undo all changes
- Use `git restore <file>` to undo specific files
- Use `git add -p` to stage only the changes you want

### The `backward` command found no suggestions

This is expected for well-maintained translations. The backward analysis is designed to find rare improvements (typically 5–10% of files have actionable suggestions). If you recently ran a full sync, most files will be in sync.

### What's the difference between `forward` and the sync Action?

| Aspect | Sync Action | Forward CLI |
|--------|------------|-------------|
| **Trigger** | PR merged into the default branch | Manual command |
| **Change signal** | Git diff from PR | Whole-document comparison |
| **Translation mode** | UPDATE (section-level) | RESYNC (whole-file) |
| **Scope** | Files changed in that PR (under `sync-scope: existing`, only lectures with a state file in the edition) | Any drifted files |
| **Output** | PR in target repo | Local file update (or PR with `--github`) |
| **Use case** | Ongoing maintenance | Drift recovery, onboarding |

### I get "ANTHROPIC_API_KEY not set" errors

Set the environment variable before running CLI commands:

```bash
export ANTHROPIC_API_KEY=your-key-here
```

Or use `--test` for development without API calls.

## Heading maps

### My heading map is missing or incomplete

The `status` command reports missing heading maps. To fix:
1. Run `npx translate forward -f <file>` to regenerate the translation (heading map is included automatically)
2. Or manually add the heading-map to the target file's frontmatter (see [Heading Maps](heading-maps.md))

### I changed a heading in the translation — do I need to update the heading map?

Yes. The `translation.headings` value must exactly match the heading text in the document. If you change `## 介绍` to `## 引言`, update the entry:

```yaml
translation:
  headings:
    Introduction: "引言"  # was "介绍"
```

## Troubleshooting

### API rate limits

If you hit Anthropic rate limits during bulk operations, the system automatically retries with exponential backoff (3 attempts: 1s, 2s, 4s delays). For the CLI, the 5-way parallel processing is designed to stay under typical rate limits.

### Large documents fail

Very large documents (30K+ tokens per side) may exceed Claude's context window. The action reports these as `SKIPPED_TOO_LARGE`. Consider:
- Splitting large documents into smaller files
- Using a model with a larger context window

### The `gh` CLI is not found

The `review` command's Issue creation requires the GitHub CLI (`gh`). Install it:

```bash
# macOS
brew install gh

# Then authenticate
gh auth login
```
