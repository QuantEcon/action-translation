---
title: GitHub Action Reference
---

# GitHub Action Reference

Complete reference for the `QuantEcon/action-translation` GitHub Action.

## Modes

The action operates in three modes, specified by the `mode` input:

### Sync mode

Runs in the **source** (English) repository. When a PR that changes Markdown files is merged into the default branch, the action:

1. Detects which lectures and sections changed. A lecture is a document the docs folder's `_toc.yml` lists, or a `.md` file one of them includes (see [Which files sync](#which-files-sync))
2. Translates only the changed sections using Claude
3. Reconstructs the target document, preserving unchanged sections
4. Creates a PR in the target repository with the updated translations
5. Posts a confirmation comment on the source PR

If sync fails, it automatically opens a GitHub Issue with error details and recovery instructions.

An edition that takes lectures one reviewed PR at a time can limit sync to the lectures it already has: see [Partial editions](#partial-editions).

### Review mode

Runs in the **target** (translated) repository. When a translation PR is opened (typically by sync mode), the action:

1. Compares the translation against the source content
2. Evaluates translation quality and diff accuracy
3. Posts a review comment with scores, structured findings, and a machine-readable verdict block (see [Metadata contract](metadata-contract.md))

### Rebase mode

Runs in the **target** (translated) repository, triggered when a translation PR is merged. Open translation PRs go stale as soon as the base moves, so the action:

1. Finds the other open translation PRs — both sync (`translation-sync-*`) and CLI resync (`resync/*`) branches — whose head branch is in the edition itself and that target its default branch. A PR from a fork is never acted on, whatever its branch is called: its body was written by whoever opened it. Each PR's `translation-sync-metadata` block is checked before any of it is used ([metadata contract](metadata-contract.md)), including, when the workflow sets `source-repo`, that it names the edition's source repository; a PR whose block fails is not rebased, gets a comment listing the problems, and fails the run
2. For each one whose files **overlap** the merged PR, re-runs the sync pipeline on the current `main` and moves the PR's branch, in one step, to a single new commit on it, resolving the conflict while preserving translated content. When the rebuilt files are identical to what `main` already holds, it closes the PR with a comment naming its files instead; when anything fails before the move, the branch is left as it was. A lecture the PR adds, which its branch holds, is carried unchanged, not translated again. The bibliography entries it cites that `main` lacks go with it: in the branch's own text where the branch has the entry, so a reviewer's correction is kept, and otherwise copied from the source, which also gives a PR whose entries an earlier version's rebase dropped those entries back. A citation in it that resolves in none of the three fails the rebase with the branch as it was, as one in a rebuilt lecture does (#368). A lecture that was on `main` when the PR opened, that a PR merged since deleted, and that the PR's branch still holds fails the rebase with a comment, instead of coming back (#389, #351). So does a lecture whose source change in the PR adds it, when a PR merged since added it to `main` first: the edition then has two translations of it and no earlier English to diff against, so the rebase stops before any model call with the branch as it was (where it used to fail with a missing-title error), and its comment asks a person to decide which copy wins. A later rebase of the PR stops on it again until the PR merges or closes. A lecture `main` got since the PR opened that the PR's source change only edits is rebased as an update of `main`'s copy, as before, and a renamed lecture is outside this stop (#467). A read that fails where it decides what the rebase does fails the rebase too, and its comment advises re-running the workflow once the file reads again. A file the PR carries that cannot be read from the source at the PR's source commit fails the rebase as well, with the same re-run advice for a failed read and a plain error for a "not found": the rebase never rebuilds a PR without one of its files. A `_toc.yml` the PR changes is taken from the source at that commit, with the edition's part captions, and merged with what `main`'s has gained or lost since the PR opened, so a lecture another PR added meanwhile stays listed, in whatever order the two were merged, unless this PR deletes or renames it (#259). Where the two changed the same lines, the PR's entries are put beside the same neighbours in `main`'s file; a title or a move in the PR's change is then left out, and the log says so. If that does not list each entry once, leaves a part or a `sections:` list empty, or an entry has no neighbour there, the rebase fails with the branch as it was, and its comment asks you to merge the file by hand. A change made by hand to `_toc.yml` on the PR's branch is not kept by a later rebuild. For a PR that records no baseline, from an old version, the source's file is taken as it is, with a warning in the log. A failed read of the earlier English an update is diffed against does the same as a failed read of a file. A renamed lecture's earlier English is read at its old path (#478). Before any model call, each lecture rebuilt as an update is checked against `main`'s state file as a sync is (the premise check below, #276): a lecture whose translation on `main` is at a source commit later than the PR's, whose rebuild would undo the changes made since and move its `source-sha` backwards, fails the rebase with the branch as it was, and so does one whose translation is behind a change that no open translation PR carries, which the rebuild would record as synced past it (#287). A rename whose new path `main` already holds at a later commit fails the same way, rather than being overwritten. A lecture behind a change an open translation PR carries is rebuilt as before, and a failed read that decides between these cases fails the rebase with the re-run advice. The comment says how to bring the lecture on `main` and the PR's branch into line. A later rebase rebuilds the PR from its source change again, not from its branch, so once `main`'s state file is past the PR's source commit, every later rebase of the PR stops on the lecture until the PR merges or closes. A `translate forward` PR (`resync/*`) that overlaps is **not** rebuilt: it has no source change to run again, so its branch is left as it was, a comment says how to redo it, and the run fails
3. For each sync PR that shares **only the bibliography** with the merged PR, merges `main` into the PR's branch instead of rebuilding it (#368). Two PRs that each append entries to the same `.bib` file conflict on it, although neither's metadata declares it, so each PR's own file list is read from GitHub. Both sides' entries are kept. A `_toc.yml` that `main` and the PR have both changed is merged line by line, as `git merge` would, and used only if the result parses and lists, once each, the entries both sides have and those either added. A `format` other than `jb-book` or `jb-article`, `subtrees:`, or `sections:` directly under a part cannot be checked for that and is left to you. Every other file the PR changes stays as it is, a reviewer's edits to its lectures included, and no model is called. (Step 2's rebuild does not keep all such edits: in a lecture the PR updates, it keeps those in the sections the source change touches and takes the rest from `main`.) The branch moves by one merge commit, never by a forced update, so a commit pushed meanwhile is not lost. The branch is left as it was, with a comment, and the run fails when a request fails, when `main` and the PR have both changed a lecture, a state file or anything else but a `.bib` and `_toc.yml`, when each has changed the same entry or the same lines of `_toc.yml` in its own way, when `git` cannot be run, or when an entry in the `.bib` file has no closing brace, on `main`, on the PR's branch or at the commit where the two parted: settle it by hand then. Either comment, and a warning in the log, also names the lectures that the PR's metadata declares and its diff does not change, since merging the PR does not deliver them and, with the conflict gone, nothing else on it shows that: a sync may have refused one, or `main` may already have the change, and the comment says where the failure issue would be. A PR merged or closed after the run began is left alone. This runs whatever the `bibliography` input says, since it copies nothing from the source. A shared file that is neither declared nor a bibliography is only named in a warning in the run's log
4. For each one that does **not** overlap, skips by default — or, with `rebase-stale-siblings`, refreshes it against the new base without re-translating

The rebase workflow template ([`examples/rebase-translations.yml`](https://github.com/QuantEcon/action-translation/blob/main/examples/rebase-translations.yml)) runs one rebase at a time and queues the rest with `queue: max`, so that every merge's run executes, in merge order. Without it, a third merge in quick succession cancels the run still waiting for the second.

## Inputs

### Required inputs

| Input | Description |
|-------|-------------|
| `mode` | Operation mode: `sync`, `review`, or `rebase` |
| `anthropic-api-key` | Anthropic API key for Claude |
| `github-token` | GitHub token for API access (cross-repo requires a PAT with `repo` scope) |

### Sync mode inputs

| Input | Default | Description |
|-------|---------|-------------|
| `target-repo` | *(required)* | Target repository for translations (`owner/repo`) |
| `target-language` | *(required)* | Target language code (e.g., `zh-cn`, `fa`) |
| `docs-folder` | `lectures/` | Documentation folder containing Markdown files. Its `_toc.yml` says which of them are lectures (see [Which files sync](#which-files-sync)) |
| `source-language` | `en` | Source language code |
| `glossary-path` | *(empty)* | Path to custom glossary JSON file. **Overrides** the built-in glossary for the target language; if empty, the built-in one is used. Honoured by all three modes — sync, rebase and review. A path that cannot be read or parsed **fails the run** rather than falling back to different terminology |
| `claude-model` | `claude-sonnet-5` | Claude model for translation |
| `bibliography` | `backfill` | How to handle citations a run introduces that the target bibliography lacks (#117). `backfill` copies the entry from the source bibliography; `lint` reports and fails the run without copying; `off` disables the check; a rebase then no longer carries the entries of the lectures a rebuilt PR adds, but still merges `main` into a PR that shares only the bibliography with the merged one (see [Rebase mode](#rebase-mode)). Copying from the source only ever **appends** — a key that already resolves in the target is never a candidate, so an edition that has localised an entry cannot have it clobbered. The rebase-mode merge copies nothing from the source, and takes each side's own changes to the file: an entry that `main` or the PR has edited or removed is edited or removed in the result. An unrecognised value **fails the run** |
| `sync-scope` | `all` | Which changed lectures a sync translates. `all` takes every one in the lecture set. `existing` syncs a changed or renamed lecture only when the edition has its state file, `.translate/state/<file>.yml`; the others are skipped and listed. A temporary input for an edition built one reviewed lecture at a time (see [Partial editions](#partial-editions)). An unrecognised value **fails the run** |
| `pr-labels` | `action-translation,automated` | Comma-separated labels for created PRs |
| `pr-reviewers` | *(empty)* | GitHub usernames to request as reviewers |
| `pr-team-reviewers` | *(empty)* | GitHub team slugs to request as reviewers |
| `test-mode` | `false` | Use PR head commit instead of merge commit (for testing) |

### Review mode inputs

| Input | Default | Description |
|-------|---------|-------------|
| `source-repo` | *(required)* | Source repository for English content (`owner/repo`) |
| `source-language` | `en` | Source language code |
| `docs-folder` | `lectures/` | Documentation folder |
| `max-suggestions` | `5` | Maximum findings in review comment |
| `claude-model` | `claude-sonnet-5` | Claude model for review |
| `auto-merge-mode` | `off` | `off` or `shadow`. Shadow records the would-auto-merge decision in the verdict block and outputs without acting on it. `active` is not implemented and fails loudly ([#103](https://github.com/QuantEcon/action-translation/issues/103)) |

There is no `target-language` input in review mode: the language is detected from the repository-name suffix (`lecture-python-intro.zh-cn` → `zh-cn`), which selects the glossary for terminology review. A repo whose name carries no language suffix logs a warning and reviews without a glossary.

### Rebase mode inputs

| Input | Default | Description |
|-------|---------|-------------|
| `source-repo` | *(empty)* | The edition's source repository (`owner/repo`). A sync PR whose metadata names another is not rebased: it gets a comment and fails the run (a `translate forward` PR, which rebase never rebuilds, is not checked) ([#495](https://github.com/QuantEcon/action-translation/issues/495)). Optional for now, so that no edition's workflow fails before it names one; without it each run logs a warning and does not check the repository. The template and `translate setup` set it. A value that is not `owner/repo` **fails the run** |
| `docs-folder` | `lectures/` | The edition's documentation folder, `.` for the repository's root. A sync PR whose metadata names a file outside it is not rebased: it gets a comment and fails the run. The template and `translate setup` set it |
| `rebase-stale-siblings` | `false` | Also refresh open translation PRs that do **not** overlap the merged PR, so their checks re-run against the new base. No re-translation and no model calls — the branch is merged forward, nothing else. |

`rebase-stale-siblings` exists for **drift-recovery waves**. `translate forward --github` opens one PR per lecture, and each PR touches only that lecture and its own state file — so no two siblings ever overlap, none are conflict-rebased, and every merge leaves the rest of the wave stale. Enabling this keeps them current.

It is off by default because the cost scales with the wave: with 60 open PRs, every merge refreshes up to 59 branches and re-runs their checks. Turn it on while a wave is in flight, and off again afterwards.

**Token caveat — this applies to all of rebase mode, not just the new input.** Commits pushed with the default `GITHUB_TOKEN` do not trigger workflows (GitHub's recursion guard), so a branch rebased or refreshed with it gets its new commit but **no CI runs on it** — verified live on the test harness, where 13 force-push rebased PRs ended with zero check runs on their new heads. If the goal is re-run checks (it usually is), pass a PAT or GitHub App token as `github-token` in the rebase workflow, exactly as the sync workflows already do with the machine-user PAT. With required status checks, a `GITHUB_TOKEN` refresh is worse than nothing: the PR goes from stale-but-green to a head with no runs at all, which blocks merging until someone triggers checks by hand.

## Outputs

### Sync mode outputs

| Output | Description |
|--------|-------------|
| `pr-url` | URL of the created translation PR |
| `files-synced` | Number of files synchronized |

### Review mode outputs

| Output | Description |
|--------|-------------|
| `review-verdict` | Review verdict: `PASS`, `WARN`, or `FAIL` |
| `translation-score` | Overall translation quality score (1–10) |
| `diff-score` | Diff accuracy score (1–10) |
| `review-recommendation` | Categorical routing recommendation: `auto-merge` or `editor` (verdict v2) |
| `reviewed-head-sha` | Head SHA the verdict was computed against |
| `would-auto-merge` | Shadow-gate decision (`true`/`false`); only set when `auto-merge-mode: shadow` |

## Workflow examples

### Basic sync (single language)

```yaml
name: Sync Translations

on:
  pull_request:
    types: [closed]
    branches: [main]
    paths:
      - 'lectures/**/*.md'
      - 'lectures/_toc.yml'
  issue_comment:
    types: [created]

jobs:
  sync-to-chinese:
    # The issue_comment path requires all three: a comment on a PR (not a bare
    # issue), the command, and a trusted author — otherwise any account could
    # fire a secrets-bearing run (Anthropic spend plus the PAT) from any comment.
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.merged == true) ||
      (github.event_name == 'issue_comment' &&
       github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '\translate-resync') &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest

    # The action authenticates with TRANSLATION_PAT; the ambient GITHUB_TOKEN
    # is unused beyond checkout, so keep it read-only.
    permissions:
      contents: read

    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 2

      - uses: QuantEcon/action-translation@v0
        with:
          mode: sync
          target-repo: 'QuantEcon/lecture-intro.zh-cn'
          target-language: 'zh-cn'
          docs-folder: 'lectures/'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          github-token: ${{ secrets.TRANSLATION_PAT }}
```

The `issue_comment` trigger enables the `\translate-resync` command — comment it on any merged PR to re-run its sync, while no file the PR changed has changed on the source since it merged (see [How sync mode works](#how-sync-mode-works) for that precondition and the other recovery routes). The command must start the comment (both the workflow gate and the action check for it there — a comment merely mentioning it mid-text does nothing). To retrigger only one language, add the language code: `\translate-resync fa` or `\translate-resync zh-cn`. Bare `\translate-resync` retriggers all languages. Only the comment's first line is read, so a note can go below it. Anything else on that line, such as a mistyped code, a second language or a note, is refused: nothing is translated, and each language's run says so in a comment on the PR.

**A PR merged from a fork needs `\translate-resync` every time.** GitHub gives a run that a fork's pull request triggers no secrets, so that PR's sync runs are held for approval or fail without the Anthropic key, and approving a held run cannot help. Nothing reports it: no failure issue, no comment, no red check. A `\translate-resync` comment runs in the source repository's own context, with its secrets, so comment it on the PR as soon as it has merged (#415). A resync regenerates from the PR's merge-time snapshot, so once a later merge has changed the same files, use `translate forward` instead (#276).

**The four conditions on that clause are load-bearing.** `issue_comment` workflows run in default-branch context with full access to secrets, and GitHub cannot filter the event by comment body at the trigger level — so the `if:` is the only gate. It checks that the comment is on a **pull request** (`github.event.issue.pull_request`; plain issues raise the same event), that it carries the command, and that its author is an `OWNER`, `MEMBER` or `COLLABORATOR`. Without the last one, any GitHub account can spend your Anthropic credits by commenting on a merged PR. `CONTRIBUTOR` — anyone with one merged PR — is deliberately excluded, and the action enforces the same set internally, so widening the workflow alone would only buy a run that no-ops. `permissions: contents: read` completes the picture: the action authenticates to the target repo with `TRANSLATION_PAT`, so the ambient `GITHUB_TOKEN` never needs write.

**`branches: [main]` is the other half of the trigger.** `pull_request: types: [closed]` fires for a PR closed against *any* base branch, and `github.event.pull_request.merged` says nothing about which branch it merged into — so without the filter a PR merged into a long-lived work branch (a theme migration, a lecture rewrite in progress) is forwarded to every target repo as if it had been published. The action checks too: a merged PR whose base is not the repository's default branch is skipped, on the `pull_request` path and on `\translate-resync` (an `issue_comment` trigger cannot carry a branch filter). If your default branch is not `main`, change the filter to match; the action's check follows the repository setting.

### Multi-language sync

Use separate jobs for each target language. They run in parallel and create independent PRs:

```yaml
name: Sync Translations

on:
  pull_request:
    types: [closed]
    branches: [main]
    paths:
      - 'lectures/**/*.md'
      - 'lectures/_toc.yml'
  issue_comment:
    types: [created]

jobs:
  sync-to-chinese:
    # Every job carries the same guard — the trust gate belongs on each one,
    # not on the first.
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.merged == true) ||
      (github.event_name == 'issue_comment' &&
       github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '\translate-resync') &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 2
      - uses: QuantEcon/action-translation@v0
        with:
          mode: sync
          target-repo: 'QuantEcon/lecture-intro.zh-cn'
          target-language: 'zh-cn'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          github-token: ${{ secrets.TRANSLATION_PAT }}

  sync-to-farsi:
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.merged == true) ||
      (github.event_name == 'issue_comment' &&
       github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '\translate-resync') &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 2
      - uses: QuantEcon/action-translation@v0
        with:
          mode: sync
          target-repo: 'QuantEcon/lecture-intro.fa'
          target-language: 'fa'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          github-token: ${{ secrets.TRANSLATION_PAT }}
```

### Review on translation PRs

```yaml
name: Review Translations

on:
  pull_request:
    types: [opened, synchronize, labeled, reopened]

jobs:
  review:
    # `labeled` matters: the sync applies its labels after opening the PR.
    # The second clause ignores `labeled` events for every other label.
    if: >
      contains(github.event.pull_request.labels.*.name, 'action-translation') &&
      (github.event.action != 'labeled' || github.event.label.name == 'action-translation')
    runs-on: ubuntu-latest

    permissions:
      contents: read
      pull-requests: write

    # One review per PR — supersede an in-flight review instead of running both
    concurrency:
      group: review-translations-${{ github.event.pull_request.number }}
      cancel-in-progress: true

    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 2

      - uses: QuantEcon/action-translation@v0
        with:
          mode: review
          source-repo: 'QuantEcon/lecture-python-intro'
          source-language: 'en'
          docs-folder: 'lectures/'
          max-suggestions: 5
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

### Using outputs

```yaml
- uses: QuantEcon/action-translation@v0
  id: translate
  with:
    mode: sync
    # ... other inputs

- name: Comment on PR
  if: steps.translate.outputs.pr-url
  run: |
    echo "Translation PR created: ${{ steps.translate.outputs.pr-url }}"
    echo "Files synced: ${{ steps.translate.outputs.files-synced }}"
```

## How sync mode works

When a PR is merged into the default branch, sync mode:

1. **Identifies changed files** — Compares the PR's diff against the docs folder pattern. A rename counts as one only when both of its paths are lectures in the docs folder. A lecture moved out of the folder is deleted from the edition, with its state file, as a removal. A lecture renamed inside the folder to a name that is not `.md` is left in the edition, with a warning that sync no longer updates it. A move of the folder's own `_toc.yml` out of it, or its removal beside a `_toc.yml` added outside it, means the source moved its book, and the run fails with a failure issue saying how to move the edition (#307, #398)
2. **Keeps the lecture set** — Reads the source's `_toc.yml` at the commit being synced and keeps each changed or renamed `.md` it lists, or that a lecture it lists includes. The others are listed in the PR body and the job summary, and not synced. If nothing is left to sync, the run passes with no PR. A ToC that cannot be read fails the run with nothing synced (see [Which files sync](#which-files-sync))
3. **Checks scope** — Under `sync-scope: existing` only: keeps a changed or renamed lecture only if the edition has both its state file and the lecture, before any content is fetched. If nothing is left to sync, the run ends here with a job summary and no PR: it passes if every check succeeded, and otherwise fails and opens the failure issue (see [Partial editions](#partial-editions))
4. **Classifies each file** — New file (full translation) or existing file (section-level update)
5. **Parses sections** — Splits documents at `##` headings using a stack-based parser
6. **Detects section changes** — Compares old and new source to find which sections differ
7. **Translates changed sections** — Sends only modified sections to Claude (UPDATE mode)
8. **Reconstructs the document** — Merges translated sections back with unchanged content
9. **Updates heading-map** — Refreshes the section ID mapping in the target frontmatter
10. **Creates a PR** — Commits all updated files to a branch in the target repo, with each synced lecture's state file. A state file keeps every key the engine does not own, such as an editor's sign-off, as the text it was, comments above and within it included; comments among the engine's own keys are lost. A state file that was not a YAML mapping is written afresh and named in the PR body. A lecture whose state file the edition could not serve (any answer but a 404) is held back rather than written over, and the failure issue advises a resync once it reads. Rebase mode rebuilds a lecture's state file from the default branch's copy: a key added there since the PR opened is kept, and a key only the PR's branch holds is not, except for a lecture the PR adds (#290; see the [CLI reference](cli-reference.md#per-file-state-statefileyml))
11. **Posts a success comment** — Confirms sync completion on the source PR with a link to the translation PR

The PR carries what the run delivered and says what it did not (#259). Each file the run set out to sync ends in one of three states: **delivered**, with every path the PR commits for it (the lecture, its state file and any bibliography entries its citations need, or for a rename its old path and old state file deleted); **failed**, with the reason; or **no change required**, such as a removal of a lecture the edition no longer has. The PR's Files Added, Updated and Deleted, and its metadata `files`, come from the delivered files. A run with failed files still opens its PR for the others, and the body lists every failed file under **Files Failed**, existing lectures as well as new ones, each with its reason; a lecture that failed is left as the edition has it, and its state file is not advanced. The run then fails and opens the failure issue, which the section names. A new lecture that failed, or that a check held back, has its entry left out of the PR's `_toc.yml`, and nothing puts it back: add it by hand once the lecture is in the edition. A failed rename of a lecture the edition has leaves the PR's `_toc.yml` listing the new name, which the edition lacks, when the PR changes that ToC; the body warns under the failed files, naming the entry to change back before merging, when the run read that the edition lacks the new name. A rename counts as new to the edition only when the edition answers 404 for both its names. The body lists the files that needed no change under **Files With No Change Required**. A path the run wrote that no delivered file accounts for, such as a failed lecture's state file, is left out of the PR and fails the run, and so does a file that ends in none of the three states.

Before step 7, each lecture the edition already has is checked against the English the PR changed (#420). The edition's state file for it records `source-sha`, the source commit its translation was last synced to; the run reads the source file at that commit and compares it with the English at the PR's parent. When the two differ, the translation does not start from the English this change was written against. If an open translation PR in the edition carries the lecture, the lecture is synced as before: when that PR left the lecture's structure alone, the sync succeeds as a stacked PR, whose body names the open PR and says to merge it first, and rebase mode rebuilds it once the open PR merges. Otherwise the change cannot be carried in: the lecture is not synced, no model call is made for it, and the run fails while the PR's other files still sync. A lecture with no state file, or one whose `source-sha` is missing or `unknown`, is synced as before. Rebase mode runs the same check on `main`'s state file before it rebuilds a PR, and fails the rebase where a sync would hold the lecture back ([rebase mode](#rebase-mode)).

If any files fail to process, the action opens a GitHub Issue on the source repository, titled `Translation sync failed for PR #N (language)`, with the errors and recovery advice:

- **A lecture whose translation is behind or ahead** (the check above) gets advice for its case. *Behind*: a change never reached the edition: recover the lecture first with `translate forward -f <file>`, which includes this change. If the edition does have that change and only its state file is behind, as when sibling sync PRs merged out of source order and left it at the older PR's commit, the issue says how to correct the state file with `translate status --write-state --carried` instead. *Ahead*: the translation is at a source commit later than the PR's merge, as after a resync of an older PR: nothing is owed if the lecture has this change. A `\translate-resync` cannot help either while the state file stands: it carries the same change into the same translation.
- **A lecture behind an open translation PR that then failed** keeps its own error, and the issue adds beside it that the open PR, which it names, carries the English this change assumes: merge it first, then carry this change.
- **Any other failed lecture** is recovered with the CLI, from a checkout of the source's default branch: `translate forward -f <file>` for a lecture the edition has, `translate init -f <file>` for one it does not. `translate forward` regenerates the whole lecture, so carry the change into a natively reviewed lecture by hand instead; `translate init -f` overwrites without asking, so use it only for a lecture the edition does not have.
- **`\translate-resync`** re-runs the whole PR from its merge-time snapshot, every file it changed and not only the one that failed. Use it only when none of those files has changed on the source's default branch since the PR merged: `git rev-list --count <merge sha>..origin/main -- <path>` must print 0 for each. Otherwise it reverts the later changes (#276). It also repeats a structural-parity failure exactly. When it is safe, comment `\translate-resync` on the merged PR to retry all languages, or `\translate-resync fa` to retry one.

For new files, the entire document is translated in a single call (NEW mode). Under `sync-scope: existing` this never happens: a lecture is in scope only if the edition already has it.

## Which files sync

Sync carries changes to the source's **lecture set**: the documents the docs folder's `_toc.yml` lists, and the `.md` files they include with an `{include}` directive, followed through further includes (#449). `lectures/_admonition/gpu.md`, which lectures include and no ToC entry lists, is a lecture. A draft, a `README.md` or an entry commented out of the ToC is not. The set is read at the commit being synced: the source's file list, in one tree read, then `_toc.yml`, whose entries are resolved against that list as Jupyter Book resolves them. `intro` is `intro.md` when that file exists, an entry backed only by a notebook is left out, and an entry with nothing behind it is noted in the log. Only the docs folder's own `_toc.yml` counts, never one in a subfolder. A changed `.md` that is not a ToC document costs a scan of the lectures for an `{include}` of it, which stops at the first lecture that includes it. A ToC change costs the same scan for each lecture it takes out (at the commit) or adds back (at its parent), to tell whether another lecture includes it, so a PR that reorganises the ToC of a large book can spend a few hundred reads of the token's API allowance.

- **A changed `.md` outside the set** is left alone: it is not translated, and it is listed under **Files Outside the Lecture Set** in the PR body and in the job summary. That is not a failure. A source PR that changes only such files, such as a `README.md`, passes with no PR. Under `sync-scope: existing` the lecture set is checked first, so a file outside it is never checked for a state file.
- **A removed `.md`** is still deleted from the edition, with its state file, whether or not the ToC listed it. A lecture moved out of the docs folder is removed the same way (#398).
- **A lecture renamed to a path outside the set** is not carried. The edition keeps its translation and state file under the old name, which sync no longer updates, and the PR body lists the rename under **Files Outside the Lecture Set**. A renamed fragment is carried, since the lectures that include it name its new path in the same PR.
- **A change to `_toc.yml`** is compared with the ToC before it, read at the merge commit's parent against the file list there, as the old English of a changed lecture is. For a PR merged by rebase from several commits, that parent is the PR's next-to-last commit, so a ToC edit made in an earlier commit of the PR is not compared. A lecture the PR takes out of the ToC but keeps in the folder stops syncing: the edition keeps its translation and state file, its mirrored `_toc.yml` no longer lists it, and the PR body lists it under **Lectures Taken Out of the ToC**. A lecture the PR adds to the ToC without changing it gets nothing from this PR, though the mirrored ToC now lists it. The PR body lists it under **ToC Entries With Nothing Delivered**, with its catch-up: `translate status -f <file>`, then `translate forward -f <file>`, when the edition has its state file (a lecture listed again), and `translate init -f <file>` when it has none (one listed for the first time).
- **An included file the edition lacks.** For each lecture the PR delivers, each `.md` its English includes that the edition does not have, and that the PR does not deliver, is listed under **Included Files the Edition Lacks**, with `translate init -f <file>` as the catch-up.

Sync translates none of these: it lists them, and none is in the PR's metadata `files`, which names what the PR delivers. `<file>` is the path inside the docs folder, and each command runs from a checkout of the source's default branch. Deciding a catch-up, and whether the edition lacks an included file, costs one read of the edition each. Only a 404 means the edition does not have the file: any other answer is an error, which fails the run and opens the failure issue.

**When the set cannot be read.** A source `_toc.yml` that is missing, cannot be parsed, has a layout the action does not read (a `format` other than `jb-book` or `jb-article`, or mystmd's `myst.yml`), or cannot be fetched holds the whole run: nothing is synced, not even a removal, and the run fails and opens the failure issue. The run retries the file list and the ToC twice on a 5xx or a rate limit before it gives up. No later sync deletes a lecture the held PR removed or renamed, since that PR's change is the one that removed it, so the failure issue names each, to delete from the edition by hand with its state file. So does a file list that GitHub truncated. The run never falls back to every `.md` in the folder, which would sync drafts in silence. A resync of the PR reads the same commit, so it helps only after a transient error. A lecture that cannot be read during the include scan is an error for the changed file whose place it decides: that file is neither synced nor listed, the run fails and opens the failure issue, and the other files still sync.

**The job summary.** Under `sync-scope: all`, a run writes a job summary on the workflow run's page when it has any of these files to list, or one of these errors. A run under `existing` writes one every time, as before, with these lists after its scope sections.

## Partial editions

A partial edition takes lectures one reviewed PR at a time, so the source has lectures the edition does not have yet. Under the default `sync-scope: all`, a source PR that changes one of them has it translated from scratch in the sync PR. Set `sync-scope: existing` on the edition's sync job to sync only the lectures the edition already has:

```yaml
- uses: QuantEcon/action-translation@v0
  with:
    mode: sync
    target-repo: 'QuantEcon/lecture-python-programming.ml'
    target-language: 'ml'
    sync-scope: existing
    # ... other inputs
```

**What is in scope.** A changed lecture syncs only when the edition's default branch has its state file, `.translate/state/<path>.yml`, with `<path>` relative to `docs-folder`: `lectures/cobweb.md` needs `.translate/state/cobweb.md.yml`, and `lectures/_admonition/gpu.md` needs `.translate/state/_admonition/gpu.md.yml`. A renamed lecture is decided by its previous path. `translate init` writes the state file with the lecture, so a lecture joins sync when the PR that adds it, state file included, merges. A lecture new to the source is out of scope, since the edition has no state file for it. The run checks only that the state file exists, not what it says.

A lecture's `.md` file is not enough. `QuantEcon/lecture-python-programming.ml` carries English copies of `intro.md` and `_admonition/gpu.md`, and syncing them would turn an English change into a half-translated page; with no state files, they stay out of scope. By the same rule, an edition with no state files syncs no lecture under `existing`. Before an edition switches to `existing`, every lecture it has translated needs a state file, and no other lecture should have one (see [Bootstrapping existing projects](cli-reference.md#bootstrapping-existing-projects)). `translate doctor --require-state` checks both, once the English copies in the edition's lecture set are declared under `state-exceptions` in `.translate/config.yml` (see [Requiring state files](cli-reference.md#requiring-state-files)).

**How a scoped run behaves.**

- The lecture set comes first. A changed `.md` outside it is listed under **Files Outside the Lecture Set** and is never checked for a state file (see [Which files sync](#which-files-sync)).
- Each changed or renamed lecture is checked before any of its content is fetched, so one out of scope costs a request or two and no model call.
- Only a 404 counts as absent. Any other read error leaves that lecture's scope unknown, and the lecture is neither synced nor skipped: the run fails and opens the failure issue, and the job summary lists the error under **Scope unknown**. The lectures the run could check still sync, in a PR as usual. If the bibliography check then cannot read the edition's `_config.yml`, or a bibliography it lists, the whole sync is held instead: no PR, and the failure issue and the job summary count both errors (#386).
- Before checking any lecture, the run reads the edition itself. GitHub also answers 404 for a repository the token cannot see, so without this read a `target-repo` that names no repository the token can see (a misspelt name, or a token without access) would pass with every lecture skipped. If the read fails, the run syncs nothing, not even a `_toc.yml` change or a removal, since an edition it cannot read can take no change. It fails at once and opens the failure issue, and the job summary lists the error under **Scope unknown**.
- Removals are not scoped: a lecture deleted upstream is deleted from the edition, with its state file, as under `all`. When a rename comes with a large rewrite, GitHub can report it as a removal plus an addition instead: the removal then deletes the edition's lecture and its state file, and the addition is out of scope. Add the lecture back at its new path in a reviewed PR.
- A rename is scoped by its previous path. When the edition has no state file there, as for an English copy, the rename is skipped: the edition keeps the file under its old name, and when the source PR also changes `_toc.yml`, as a rename usually does, the mirrored ToC drops the old name's entry, leaving the file outside the ToC. Move or remove it by hand.
- `_toc.yml` is not scoped either. It is mirrored from the source with the edition's translated part captions kept, as under `all`, so it lists lectures the edition does not have yet. A partial edition prunes it at build time (the Malayalam edition runs `scripts/prune_toc.py`).
- Lectures the edition does not have yet are listed under **Lectures Not Synced** in the PR body, when there is one, and in the job summary on the workflow run's page. They are not in the PR's metadata `files`, which names what the PR delivers, and the comment on the source PR does not mention them.
- When nothing is left to sync (no lecture in scope, no `_toc.yml` change, no removal) and every check succeeded, the run passes without a PR, a new failure issue or a comment on the source PR, and its job summary lists what it skipped. If an earlier run opened a failure issue for the same PR and language, for example after a failed scope read, this run closes it, with a comment that links the run. A scoped run that gets past the scope check and passes without a PR, because it had nothing to deliver, does the same. So does a run under `all` that passes without a PR, whether every changed `.md` was outside the lecture set (it passes the same way, with its job summary) or it had nothing to deliver; its closing comment does not name a scope (#387). Runs that end before the scope check (a PR with no docs changes, or a resync aimed at another language) close nothing, and neither does a test-mode run.
- A lecture is never translated from scratch. If its state file exists but its `.md` does not, it is skipped with a warning and listed under **State File Without a Lecture**: restore the lecture, or remove the state file. If the content of a lecture in scope cannot be read, the run fails.

**Known gap.** An English change that merges after a lecture is drafted (`translate init`) and before its PR merges does not reach that lecture: the lecture is out of scope until its PR merges. `translate init` records the English commit the draft was made from, so a check before merging catches such a change: run `translate status -f <file>` with the edition's clone on the PR's branch, and both clones up to date. `OUTDATED` means the PR should carry the change. Once the change is committed, record the new English commit in the lecture's state file: run the same check with `--write-state --carried`, and with the edition's own `-l` and `-d`, because that run rewrites `.translate/config.yml` from its flags. `--carried` confirms that the PR carries every English change since the commit the state file records. Without it, `--write-state` refuses, and lists the English commits since that one, or says that commit is not in the local source clone. Restore `.translate/config.yml` if the run changed it, commit the state file to the PR, and run the check again: it should now read `ALIGNED`. [Tutorial: Fresh Setup](tutorials/fresh-setup.md#one-reviewed-lecture-at-a-time) walks through it. A rename opens the same gap: until the rename's sync PR merges, the edition's state file is under the old name, so a change to the lecture at its new path is not synced. Once that PR merges, `translate status -f <new name>` reports the lecture `OUTDATED`.

**The input is temporary.** `sync-scope` retires once three things land: sync never first-translates a lecture the edition lacks ([#259](https://github.com/QuantEcon/action-translation/issues/259)); one `_toc.yml` rule for every edition, under which the committed ToC lists the lectures that have a state file and those the PR delivers, and `translate init` inserts a new lecture's entry ([#259](https://github.com/QuantEcon/action-translation/issues/259), [#142](https://github.com/QuantEcon/action-translation/issues/142)); and a check that fails any lecture in the edition that has no state file. That check is `translate doctor --require-state` ([#370](https://github.com/QuantEcon/action-translation/issues/370)), run in each syncing edition's CI as a required check on every PR and on pushes to `main`. It fails on a lecture in the edition's lecture set (the documents its `_toc.yml` lists and the `.md` files they include, limited to the files the edition has, [#449](https://github.com/QuantEcon/action-translation/issues/449)) that has no state file and is not declared under `state-exceptions` in `.translate/config.yml` (such as an English copy), on a declared exception that has one, on a state file with no lecture, and on an unreadable state file. See [Requiring state files](cli-reference.md#requiring-state-files) for the check, the exceptions and a CI job. The condition is met once every syncing edition runs it. State-aware sync is then every edition's only behaviour, and an edition with a state file for every lecture loses nothing. An edition that completes before then stays on `existing`: there is no switch back to `all`.

## Claude model selection

The default model is `claude-sonnet-5`. The same `claude-model` input sets the model for sync and for review. Options:

| Model | Price per M tokens (input / output) | Best for |
|-------|------|----------|
| `claude-sonnet-5` | $2 / $10 | Daily sync operations (the default) |
| `claude-sonnet-5-6` | $2 / $10 | The current Sonnet, to be evaluated against the default before any switch (always thinks; thinking is billed as output) |
| `claude-sonnet-5-5` | $2 / $10 | The previous Sonnet |
| `claude-opus-5-6` | $4 / $20 | The current Opus (always thinks; thinking is billed as output) |
| `claude-opus-5-5` | $4 / $20 | High-stakes translations and one-time bulk seeds (always thinks; thinking is billed as output) |
| `claude-fable-5-2` | $8 / $40 | The highest-capability tier, at four times the default's price (always thinks; thinking is billed as output) |
| `claude-haiku-4-5` | $1 / $5 | Budget-conscious bulk operations |

With a Sonnet model a typical lecture costs roughly $0.10–0.25 to translate. The glossary dominates the input, and calls after the first read it from the prompt cache at $0.20 per M tokens ($0.10 on Sonnet 5.5 and 5.6); the French lecture measured in the [thinking-sonnet5 report](https://github.com/QuantEcon/action-translation/blob/main/experiments/thinking-sonnet5/REPORT.md) (one uncached whole-file call, 9,715 output tokens, $0.21 at the earlier $3 / $15) comes to about $0.14 at $2 / $10.

Each model is sent request settings it accepts. Sonnet 5 and older models run with extended thinking disabled; Sonnet 5.5 runs with its lowest setting (`between_tools`, no extended thinking) at effort `high`. The models that always think run with adaptive thinking and output limits raised to leave room for it: Sonnet 5.6, which accepts no way to turn thinking off, at effort `low`, and Opus 5.5 and 5.6 and the Fable models at effort `medium`. Opus 5.6 and Fable 5.2 need an organization with 30-day data retention, unless Anthropic has made the organization eligible to use the model under zero data retention; otherwise the API rejects it. If the model declines a request (`stop_reason: refusal`), the file fails with the refusal category instead of using partial output.

## File naming conventions

The action follows QuantEcon's repository naming convention:

- **Source**: `lecture-python-intro` (English)
- **Target**: `lecture-intro.zh-cn` (Chinese), `lecture-intro.fa` (Farsi)

The `target-repo` input must be the full `owner/repo` path (e.g., `QuantEcon/lecture-intro.zh-cn`).

## Root-level docs folder

If your Markdown files are in the repository root (not a subfolder), set `docs-folder` to `.`:

```yaml
docs-folder: '.'
```

The lecture set is then read from the `_toc.yml` at the repository root, so a changed `README.md` there, which the ToC does not list, is listed as outside the lecture set and not synced.
