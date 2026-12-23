# Metadata contract

The action embeds machine-readable JSON blocks in the GitHub artifacts it writes, so downstream tooling (dashboards, reports, routing workflows) can consume structured data instead of scraping prose. This page is the stable, versioned specification of those blocks ([#66](https://github.com/QuantEcon/action-translation/issues/66)).

There are two blocks:

| Block | Lives in | Written by |
|-------|----------|------------|
| `translation-sync-metadata` | Sync/resync **PR body** | Sync mode (`pr-creator`), CLI `translate forward --github` |
| `translation-review-verdict` | Review **comment** on a translation PR | Review mode |

## Versioning rules

- Every block carries a `schemaVersion` (integer, currently `1`).
- **Field additions are non-breaking** — consumers must ignore unknown fields.
- Field renames, removals, or type changes are **breaking** and bump `schemaVersion`.
- Blocks written before `schemaVersion` existed (pre-v0.22.0 sync metadata) should be treated as version 1.

## `translation-sync-metadata`

Embedded at the end of every sync and resync PR body:

```html
<!-- translation-sync-metadata
{
  "schemaVersion": 1,
  "sourceRepo": "QuantEcon/lecture-python-programming",
  "sourcePR": 123,
  "mode": "sync",
  "sourceCommitSha": "abc123…",
  "targetBaseSha": "def456…",
  "sourceLanguage": "en",
  "targetLanguage": "zh-cn",
  "claudeModel": "claude-sonnet-5",
  "files": [
    { "path": "lectures/aiyagari.md", "type": "markdown" }
  ]
}
-->
```

| Field | Type | Meaning |
|-------|------|---------|
| `schemaVersion` | number | Contract version (absent on pre-v0.22.0 PRs → treat as 1) |
| `sourceRepo` | string | English source repository (`owner/repo`) |
| `sourcePR` | number | Source PR that triggered the sync; `0` for CLI resync PRs, which have no source PR |
| `mode` | `"sync"` \| `"resync"` | How the PR was produced (absent on older sync PRs) |
| `sourceCommitSha` | string | Source commit the translation was produced from |
| `targetBaseSha` | string | Target branch SHA the PR was based on |
| `sourceLanguage` / `targetLanguage` | string | Language codes |
| `claudeModel` | string | Model used for the translation |
| `files[]` | array | The files the PR delivers, and nothing else ([#259](https://github.com/QuantEcon/action-translation/issues/259)): a file the sync set out to sync and did not deliver is in `failed`, a removal of a file the edition no longer has is in neither, and a lecture's state file and the bibliography entries its citations need go with it undeclared. `type` is one of `markdown`, `renamed`, `removed`, `toc`; renames carry `previousPath`. `path` is repo-relative in canonical single-slash form (`lectures/aiyagari.md` — never `lectures//aiyagari.md`); rebase mode matches these paths byte-for-byte against the merged PR's file list, so a doubled separator silently defeats the overlap check ([#163](https://github.com/QuantEcon/action-translation/issues/163)) |
| `failed[]` | array (optional) | Sync PRs only: the files the sync set out to sync and did not deliver, each with `path`, `type`, `previousPath` for a rename, `isNew: true` for a file the edition did not have, and `reason`, a fixed clause saying why, such as `its translation failed`. The first line of a translation error is in the failure issue and the PR body, not here, and the body leaves it out too when it would pass GitHub's size limit. Absent when every file was delivered, and on PRs written before the field was added. The PR body lists the same files under **Files Failed**. A consumer may treat a non-empty `failed` as a partial PR. Rebase reads only the `isNew` paths: sync left their entries out of the PR's `_toc.yml`, and a rebuilt `_toc.yml` leaves them out too while the edition's `main` lacks the file. Rebase does not retry a failed file: the failure issue on the source PR has its recovery |

Internal consumers: rebase mode reconstructs pipeline inputs from `files`, and review mode uses it to review resync PRs (which have no source PR reference). A sync's premise check reads `files` too: an open translation PR that declares a lecture there is taken to carry it ([#420](https://github.com/QuantEcon/action-translation/issues/420)), which is why a lecture the PR did not deliver must not be declared.

`<` and `>` in the block are written as the JSON escapes `\u003c` and `\u003e`, so a `failed` reason that quotes `-->` cannot end the comment early; `JSON.parse` returns the original text.

Rebase mode acts only on PRs whose head branch is in the edition itself and that target its default branch, and checks the block before it fetches, translates or commits anything from it. It refuses a block:

- whose `sourceRepo` is not `owner/repo`, or `sourcePR` is not a whole number, or `mode` is neither `sync` nor `resync`;
- whose `sourceRepo` is not the edition's source repository, when the rebase workflow names it in `source-repo` (compared case-insensitively, as GitHub does; [#495](https://github.com/QuantEcon/action-translation/issues/495)). A `translate forward` PR is not checked: rebase never rebuilds one, and its block names the `origin` of the clone it was made from;
- whose `sourceCommitSha`, or a non-empty `targetBaseSha`, is not a full 40-character SHA, except that a resync block's `sourceCommitSha` may be `unknown`, which `translate forward` records for a source file with no git history;
- whose `sourceLanguage` is not a language code, or `targetLanguage` has no language configuration;
- whose `claudeModel` is not a Claude model ID (one the engine does not list is used, with a warning, as sync and `translate forward` use it);
- whose `files` is empty, or names a type outside the list above, a `toc` entry that is not a `_toc.yml`, or a `path` or `previousPath` that is not canonical, lies under `.github/`, or is outside `docs-folder` and `.translate/state/`;
- whose `failed`, when present, is not an array, or has a `path` that fails the same path checks, or an `isNew` that is not `true` or `false`.

The blocks the action and `translate forward` write pass, given a Claude model ID. External consumers group sync PRs by `sourcePR`/`sourceRepo` and language.

## `translation-review-verdict`

Embedded at the end of the review comment (the comment whose first line is the `<!-- action-translation-review -->` dedup marker). This is **verdict v2** ([#103](https://github.com/QuantEcon/action-translation/issues/103)): the machine-actionable form of the review.

```html
<!-- translation-review-verdict
{
  "schemaVersion": 1,
  "engineVersion": "0.22.0",
  "engineRef": "v0",
  "reviewerModel": "claude-sonnet-5",
  "reviewedHeadSha": "abc123…",
  "targetBaseSha": "def456…",
  "sourceRepo": "QuantEcon/lecture-python-programming",
  "prNumber": 42,
  "timestamp": "2026-07-22T03:00:00.000Z",
  "verdict": "PASS",
  "recommendation": "editor",
  "recommendationReasons": ["1 minor finding(s) in gating categories (accuracy/terminology)"],
  "autoMergeMode": "shadow",
  "wouldAutoMerge": false,
  "scores": {
    "accuracy": 9, "fluency": 9, "terminology": 8, "formatting": 10,
    "translation": 8.9, "diff": 10, "overall": 9.2
  },
  "diffChecks": {
    "scopeCorrect": true, "positionCorrect": true,
    "structurePreserved": true, "headingMapCorrect": true
  },
  "diffCheckSources": {
    "scopeCorrect": "model", "positionCorrect": "model",
    "structurePreserved": "deterministic", "headingMapCorrect": "deterministic"
  },
  "syntaxErrorCount": 0,
  "findings": [
    {
      "severity": "minor",
      "category": "terminology",
      "file": "lectures/aiyagari.md",
      "location": "## 模型",
      "description": "Glossary term drifted.",
      "suggestion": "模型"
    }
  ]
}
-->
```

| Field | Type | Meaning |
|-------|------|---------|
| `schemaVersion` | number | Contract version |
| `engineVersion` | string | action-translation version that produced the verdict (`unknown` if unresolvable). When the action ran from a non-release ref, the ref is appended as semver build metadata after replacing characters outside `[0-9A-Za-z.-]` with `-` (e.g. `0.25.0+main`; ref `feat/x` → `0.25.0+feat-x`, so the suffix is **not** guaranteed to equal `engineRef`) — `package.json` on a branch carries the previous release's number, so the bare version would assert a release that did not produce the verdict (#244). The `unknown` sentinel is never suffixed |
| `engineRef` | string (optional) | Ref the action executed from (`GITHUB_ACTION_REF`, verbatim: `v0`, `main`, a pinned SHA). Absent outside GitHub Actions and on pre-#244 blocks. Field addition — no `schemaVersion` bump |
| `reviewerModel` | string | Model that performed the review |
| `sourceRepo` | string | English source repository the review compared against (`owner/repo`) |
| `prNumber` | number | The reviewed PR |
| `timestamp` | string | ISO-8601 time the verdict was computed |
| `reviewedHeadSha` | string | **Head SHA the verdict was computed against.** Any push invalidates the verdict; consumers must compare it with the current head before acting |
| `targetBaseSha` | string | Base SHA at review time |
| `verdict` | `PASS` \| `WARN` \| `FAIL` | The threshold verdict (unchanged semantics: PASS ≥ 8 overall with zero syntax errors, WARN ≥ 6, FAIL below) |
| `recommendation` | `auto-merge` \| `editor` | Categorical routing recommendation from rubric logic (below) — never from the blended score |
| `recommendationReasons` | string[] | Why the route is `editor`; empty for `auto-merge` |
| `autoMergeMode` | `off` \| `shadow` | Mode the review ran under |
| `wouldAutoMerge` | boolean | Present only in shadow mode: the decision the gate would have taken |
| `scores` | object | Per-criterion scores (1–10), the weighted `translation` composite (0.35 accuracy / 0.25 fluency / 0.25 terminology / 0.15 formatting), the `diff` score ((passed checks ÷ 4) × 10), and `overall` (translation × 0.7 + diff × 0.3 — a trending signal, not a gate) |
| `diffChecks` | object | The four boolean diff checks |
| `diffCheckSources` | object (optional) | Provenance of each `diffChecks` entry — `deterministic` (computed by the engine) or `model` (the reviewer's judgement). Absent before v0.23.0; see below for how to read absence |
| `syntaxErrorCount` | number | MyST/markdown syntax errors found. 0 also when the reviewer's `syntaxErrors` was not an array; the PR then routes to `editor` by the reason `syntaxErrors payload missing or malformed (fail-closed)`, so read the reason beside a 0 |
| `findings[]` | array | Structured findings, worst first, capped at 20. The cap applies to what is published, not to the gate: `recommendation` counts every finding, so a count in `recommendationReasons` can be higher than what the array holds |

### Findings

| Field | Values |
|-------|--------|
| `severity` | `blocker` (meaning inversion, wrong math/code, build-breaking MyST) · `major` (misleading accuracy/terminology error) · `minor` (correct but awkward; minor inconsistency) · `nit` (stylistic) |
| `category` | `accuracy`, `fluency`, `terminology`, `formatting`, `syntax`, `structure`, `diff-check`, `other` (`other` is the fail-closed bucket for anything unclassifiable; `diff-check` carries a model-asserted diff check that reported failure, or one left unjudged because the diff evaluation did not parse, marked by a fixed phrase; see [When the diff evaluation does not parse](#diff-checks-and-their-provenance)) |
| `file` | One of the PR's reviewed paths, or `null` when not attributable (single-file PRs are always attributed). On a multi-file PR the engine checks a reviewer finding's file against its quotes (below) and may move it to another reviewed file |
| `location` | Free text (section heading or short quote), or `null` |
| `description` / `suggestion` | Free text; `suggestion` may be `null` |

`findings[]` is one list for every source — model findings, syntax errors and diff-quality issues all appear in it, up to the cap — but severity is assigned differently by source:

| Source | Recorded as | Gates? |
|---|---|---|
| Reviewer findings | the model's own `severity` and `category` | per the rubric below |
| Syntax errors | `blocker` / `syntax` | yes (and `syntaxErrorCount` gates independently) |
| Diff-quality issues | `minor` / `structure` | **no** — see below |
| Deterministic check failures | `minor` / `structure` | **no** — their `diffChecks` boolean gates instead, so gating here would double-count |
| Model-asserted check failures | `minor` / `diff-check` | **yes** — and the failure also gates by a reason of its own, so it can be read from the reasons when the cap of 20 drops the finding ([#477](https://github.com/QuantEcon/action-translation/issues/477)) |

**A reviewer finding's file is checked against its quotes** ([#223](https://github.com/QuantEcon/action-translation/issues/223)). The reviewer has filed a finding under one lecture while quoting another of the same PR. On a PR that reviews more than one file, the engine takes the text a reviewer finding quotes in its `description` (never its `suggestion`, which proposes text rather than quoting it): in backticks, or in straight, curly, CJK corner-bracket or guillemet quotation marks, each at least 6 characters once normalised. A straight quote or a curly single quote opens only where no letter or digit comes before it and closes only where none follows, so an apostrophe or an inch mark opens nothing. It looks for each quote in every reviewed file's English and translation, before and after the PR. Both sides are compared normalised: compatibility forms folded (NFKC, so full-width Latin, digits and punctuation read as half-width, and U+00A0 and U+202F as spaces), a MyST role's `{name}` prefix, backticks, `*` and emphasis `_` removed, curly apostrophes read as straight ones, runs of whitespace collapsed, and case ignored; a quote with CJK characters is compared with all whitespace removed, so a hard-wrapped line or spacing around inline math does not hide it. The finding moves to another reviewed file, with `location` set to `null` since it described the wrong file, only when all of these hold: the named file has both an English and a translated text; no quote is in the named file, which is also searched with all whitespace removed; every quote found is in that one other file and in no third; the evidence is two quotes found there, or one of at least 20 characters; and no quote is found nowhere, except one beside two or more found there (as in the #223 finding, which quoted two passages of the other lecture and its own proposed wording). Otherwise the finding stays as the reviewer wrote it, so a quote common to several lectures, a glossary term, a short phrase, or a quote of the named file that the comparison misses never moves one. Severity, category and text never change and no finding is dropped, so routing is unchanged; each move is logged in the review run. Verdicts written before this check may attribute such a finding to the wrong file, so per-file counts across that boundary are not comparable. A finding left where it is keeps its file and location, which may still be wrong. One quote of 20 characters or more found only in another file can still move a finding that only cites that file, such as one saying the named lecture is inconsistent with a phrase the other uses.

**The gate counts findings before the cap.** Up to v0.35.0 it counted them after it, so a gating `minor` finding that sorted after 20 others was dropped and the verdict could read `auto-merge`. For verdicts from those versions, treat one that reads `auto-merge` with exactly 20 entries in `findings[]` as unproven. Those versions also read a `syntaxErrors` reply that was not an array as no errors, and nothing in the block shows it: only the raw reply would. The comment's **Suggestions** list has the same cap, and says how many findings it leaves out.

Diff-quality issues are recorded at `minor`/`structure`, which is not a gating combination. `evaluateDiff` returns free prose with no severity concept, and in practice it mixes real observations with narration and self-correction. The strings are kept in `findings[]` for visibility, not as a signal. Treating that prose as gating would both bury the real signal and bias the shadow-phase calibration data.

### Diff checks and their provenance

`diffChecks` reports four checks; `diffCheckSources` says where each value came from, and the two are read together.

| Check | Source | How it is decided |
|-------|--------|-------------------|
| `structurePreserved` | `deterministic` | Structural parity (directive openings and target anchors) plus the section-tree heading-level sequence |
| `headingMapCorrect` | `deterministic` | The recorded frontmatter map compared against the map `buildHeadingMap` derives from the two documents |
| `scopeCorrect` | `model` | The reviewer's judgement |
| `positionCorrect` | `model` | The reviewer's judgement |

Only `deterministic` checks gate as checks, by a `recommendationReasons` entry `diff check failed: <check>`. A `model` check that reports failure gates through a `minor`/`diff-check` finding and by a reason worded apart, **`model-asserted check failed: <check>`** (`MODEL_ASSERTED_CHECK_FAILED` in `src/review-verdict.ts`), so **routing is unchanged** — a failed check still routes to `editor` either way — while consumers and shadow-mode calibration can tell measured fact from model opinion by the reason alone. The reason is there because `findings[]` is capped at 20, worst first: when 20 findings sorted ahead of the `diff-check` finding (20 `minor` translation findings, say, or 15 of them beside 5 diff-quality issues), it was dropped, and before this fix (released in v0.34.0) the verdict then read `auto-merge` beside a published `scopeCorrect: false` ([#477](https://github.com/QuantEcon/action-translation/issues/477)). Verdicts from before then can carry that false `auto-merge`: one that reads `auto-merge` with a `model` check at `false` is such a case, and calibration should count it as `editor`.

The split exists because these booleans gate absolutely but were all model output, and a confidently wrong one is indistinguishable from a real structural failure. That fired on the second organic production PR reviewed under verdict v2 ([#148](https://github.com/QuantEcon/action-translation/issues/148)). Consumers computing their own gate should treat a `model` check as advisory and a `deterministic` one as fact.

**When the diff evaluation does not parse.** If the diff evaluation's retry budget of three attempts ends on a reply that does not parse as a JSON object (invalid JSON, or valid JSON that is not an object, such as `[1,2]` or `null`), the review still posts its verdict ([#284](https://github.com/QuantEcon/action-translation/issues/284)). `scopeCorrect` and `positionCorrect` are recorded as `false`, and the PR routes to `editor` by a `recommendationReasons` entry that contains the fixed phrase **`diff evaluation returned no parseable verdict`** (`DIFF_EVALUATION_UNPARSEABLE` in `src/review-verdict.ts`). That reason gates on its own, whatever the findings say. Each of the two checks also gets a `minor`/`diff-check` finding whose `description` contains the phrase, and one `minor`/`structure` finding carries it too, but `findings[]` is capped at 20, worst first, so a review with many findings of its own may not show them; read the reason, not the findings, to detect the case. The run ends green with a workflow warning, and the deterministic checks are run and reported as usual. A `diff-check` finding with that phrase means the model gave no answer, not that it judged the check failed, so leave such findings out of calibration counts of model-reported failures. The translation evaluation is not covered: if its reply never parses, the review run fails and no verdict is posted.

**Reading absence.** The field is optional and is missing from every block written before v0.23.0. Absence means **treat every check as gating**. Those checks were in fact all model-derived, but under the contract of the day they also gated absolutely — so reading absence as "`model`, therefore advisory" would retroactively open a gate that was closed, which is fail-open on historical data. Provenance that is present but malformed causes the whole block to fail to parse, so a consumer never sees a partial map.

### The recommendation rubric

`recommendation` is `auto-merge` only when **all** of these hold, otherwise `editor`:

- `verdict` is `PASS` and `syntaxErrorCount` is 0
- every `deterministic` diff check passes, and no `model` diff check reported failure (the latter arrives as a gating `diff-check` finding and a `model-asserted check failed` reason)
- the findings payload and the `syntaxErrors` payload were both well-formed
- zero `blocker` or `major` findings (any category)
- zero `minor` findings in the gating categories `accuracy`, `terminology`, `syntax`, `diff-check`, `other`
- every criterion meets its floor **and sits within the 1–10 scale** — provisionally accuracy ≥ 9, terminology ≥ 9, fluency ≥ 8, formatting ≥ 8, to be calibrated from shadow-mode data
- the diff evaluation returned a parseable verdict (otherwise the review routes to `editor` by the reason described under [When the diff evaluation does not parse](#diff-checks-and-their-provenance))
- the source content was actually fetched for every reviewed file. A file whose source the source repository does not have (a 404) routes to `editor`, named in `recommendationReasons`, when another reviewed file's source was read; when no reviewed file has source content (every source read is a 404), there is nothing to compare against, and the review run fails with `Review aborted: no source content could be fetched for …`, posting no verdict. A source read that fails any other way fails the review run, so no verdict is posted and a rerun reviews the whole PR. A file the contents API returns without its content (GitHub does this above 1 MB, with `content` empty and `size` above 0) is such a failed read, on the source side and on the translation side alike, and the error names the file and its size; a genuinely empty file (`size` 0) is reviewed as empty
- findings were not suppressed by `max-suggestions: 0`

Each `diffChecks` entry must be **literally `true`**; a missing key or a quoted `"false"` is a failed check, not a passing one.

`nit` findings never gate.

### Fail-closed rule for consumers

**Take the last block in the comment, never the first.** `buildVerdictBlock` appends the real verdict at the end, so any earlier block is either a stale fragment or a forgery: the reviewer summarises lecture content an attacker may influence, and although the engine now neutralises comment openings in that prose, a consumer that takes the first match would be exploitable on its own. If the last block is malformed, fail closed — do **not** fall back to an earlier one, because that fallback is exactly how a forgery wins.

Note that the raw marker string may legitimately appear twice in a body: once opening the real block, and once inside the JSON payload when a finding's `description` quotes it. The second is inert — JSON-stringifying turns its newlines into two-character `\n` escapes, so it cannot match the block pattern.

A **missing, unparseable, or wrong-shape verdict block must be treated as `recommendation: "editor"`** — never as permission to merge. The block is also absent when the review run itself failed. The same polarity applies inside the engine: malformed model output gates the recommendation rather than being dropped.

### Shadow mode

With the action input `auto-merge-mode: shadow`, the review computes and records the gate decision (`wouldAutoMerge`, plus a workflow notice and the `would-auto-merge` output) **without acting on it**. Nothing merges. `active` does not exist yet and fails loudly if requested.

### Escaping note

Model-authored text can contain `-->` (or the HTML5 `--!>` variant), which would terminate the HTML comment early. Those sequences can only occur inside JSON string values, and the serialiser rewrites their `>` as the JSON escape `\u003e` — `JSON.parse` returns the original text unchanged.

## Labels

The stable label contract on PRs the tooling creates:

- Sync PRs (action): `action-translation` + `automated`.
- CLI resync PRs (`translate forward --github`): `action-translation-sync` + `resync` + `action-translation` (since v0.21.0, [#131](https://github.com/QuantEcon/action-translation/issues/131)).
- Failure issues (sync mode, source repo): `translation-sync-failure` — applied best-effort to the issue a failed sync opens, and used by nothing as a gate; the issue is closed automatically when a later sync for the same PR and language opens its translation PR without errors ([#160](https://github.com/QuantEcon/action-translation/issues/160)) or passes with nothing to deliver, under either `sync-scope` ([#387](https://github.com/QuantEcon/action-translation/issues/387)). A test-mode run closes nothing.
- `action-translation` is the **canonical detection label** — review workflows gate on it, and it is applied by every PR-creating path.

These values are owned in code by `src/contracts.ts` ([#162](https://github.com/QuantEcon/action-translation/issues/162)): every code consumer imports them, `translate setup` bootstraps the labels via `gh label create`, `translate doctor --check-gh` verifies they exist, and a structural test fails when a source file re-spells one or when `action.yml`, the canonical workflow templates, or this section disagrees with the constants.

The human-review program layers a routing/audit taxonomy on top (`editor`, `audit`, `auto-merged`, `spot-check`, `divergence`); those semantics are defined with the program plan ([#103](https://github.com/QuantEcon/action-translation/issues/103), [#136](https://github.com/QuantEcon/action-translation/issues/136)) and composed with — never replacing — the labels above.
