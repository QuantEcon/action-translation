# AGENTS.md

Guidance for coding agents working in this repository (GitHub Action + `translate` CLI for
translating QuantEcon MyST lectures via the Anthropic API; TypeScript).

## Project notes (`.qe/dev/`)

Working notes — state, decisions, design ideas — live in [`.qe/dev/`](.qe/dev/README.md),
inside [`.qe/`](.qe/README.md), the repository's QuantEcon folder (this repo pilots the
convention; its home is the Project Management Protocols QEP — QuantEcon/qeps QEP-7, in draft).

- Read [`.qe/dev/STATE.md`](.qe/dev/STATE.md) before starting; it carries a `verified: <date>`
  first line — trust it less as that ages. It points to [`PLAN.md`](.qe/dev/PLAN.md),
  [`FUTURE.md`](.qe/dev/FUTURE.md), and [`ARCHITECTURE.md`](.qe/dev/ARCHITECTURE.md). The
  project trackers are the current-state register (reading order in
  [`.qe/NEXT-STEPS.md`](.qe/NEXT-STEPS.md)); keep STATE.md to orientation and the resume
  checklist rather than restating them.
- Finish each session by appending a short log entry to [`.qe/dev/log/`](.qe/dev/log/)
  (`YYYY-MM-DD-<id>.md`) and updating STATE.md if reality changed. What happened goes in
  the log and in the tracker's revision-log comment, never in the tracker's status section.
- Record settled decisions in [`.qe/dev/decisions/`](.qe/dev/decisions/) in the same PR that
  makes them (`D-YYYY-MM-DD-<slug>.md`; never edited — supersede with a new file + a note at
  the top of the old one). A record explains the choice as of its date and guides the next
  one; to change a decision, write the superseding record.
- Tag cross-repo findings inline with `#promote`; `.qe/dev/` is about this repository only.
- Keep it curated: distill, supersede, or delete — git holds the history.
- `.qe/` is public: no credentials, no unpatched-vulnerability specifics (security
  advisories until fixed). Nothing under it is git-ignored; scratch lives outside the tree.

## Commands

- `npm install` — setup
- `npm run build` — compile TypeScript (`dist/`) + bundle the action (`dist-action/`)
- `npm test` — Jest suite (build first: the CLI smoke tests execute `dist/cli/index.js`)
- `npm run lint` — ESLint

## Rules

- `dist-action/` is committed and must stay in sync with `src/` — always `npm run build`
  after source changes; CI fails on drift.
- Scratch and working files live outside the tree (the agent's own scratchpad, or
  `SCRATCH=$(mktemp -d)`); never create standalone summary/notes markdown files for
  individual changes.
- For a user-visible change, add a changelog fragment, `changelog.d/<branch without its
  prefix>.md`, in the format of [`changelog.d/README.md`](changelog.d/README.md). Never edit
  `CHANGELOG.md`'s `[Unreleased]`: it stays empty until the release PR collects the
  fragments, and `npm run changelog:check` fails in CI otherwise.

---

## Module Structure

One module map is maintained, in [`docs/developer/architecture.md`](docs/developer/architecture.md)
(a structural test asserts it names every source module, so it cannot silently drift).
Quick orientation: `src/` is the GitHub Action (entry `index.ts`, pipeline
`sync-orchestrator.ts`, Claude calls in `translator.ts`/`reviewer.ts`), `src/cli/` is the
`translate` CLI (entry `cli/index.ts`, one file per command under `cli/commands/`).

Full module responsibilities: `docs/developer/architecture.md`

---

## Critical Constraints

❌ **No AST parsing** — keep line-by-line approach (no `unified`/`remark`)
❌ **No block-based approach** — translate sections, not paragraphs
❌ **Don't append subsections from `content`** — use `section.subsections` array (prevents duplication)
❌ **Don't match sections by content** — use position/ID
❌ **Don't translate entire documents** — only changed sections (UPDATE mode)

### Key Gotchas

**Subsection reconstruction** (`file-processor.ts`):
- Always use `contentWithoutSubsections`, then append from `section.subsections`
- Never read subsections back out of `content` — they'll be duplicated

**Root-level files** — GitHub Actions converts `docs-folder: '.'` → `'/'`:
```typescript
if (docsFolder === '.' || docsFolder === '/') docsFolder = '';
// Then filter: file.endsWith('.md') && !file.includes('/')
```

**Translation metadata** — required because translated headings have different IDs:
```yaml
translation:
  title: 经济学导论
  headings:
    Introduction: "介绍"   # English heading text → translated heading
```
Title is stored explicitly; headings are a flat YAML map (nesting is encoded in the key as `Parent::Child` paths, never as nested YAML), include all heading levels, auto-populated on first translation. Keys are heading text verbatim minus `#` markers and MyST roles — no lowercasing or hyphenation (#91). Reads legacy `heading-map:` format (with a deprecation warning, #53), always writes `translation:` format.

**Retry logic** (`models.ts` → `isRetryableAnthropicError`) — retries `RateLimitError`, `APIConnectionError`, 5xx, mid-stream overloads and a stream cut short below the API (`isStreamCutShort`: a connection dropped mid-read, which the SDK raises as a plain `AnthropicError('terminated')` wrapping fetch's `TypeError`, or a body that ended early) and a non-streamed body cut off mid-read (`isBodyCutShort`: the bare `TypeError('terminated')` the SDK passes through from `messages.create()`); never retries `AuthenticationError`, `BadRequestError`, a truncation (`max_tokens`) or a model refusal.

**Model request policy** (`models.ts` → `requestPolicyFor`) — every Claude call spreads `modelRequestParams(model, operation)` and caps output with `maxTokensFor(model, operation)`. Never hard-code `thinking`: Sonnet 5.5 and 5.6, Opus 5.5 and 5.6, and Fable reject `{type: 'disabled'}`. Call `assertCompleteResponse` first (only `end_turn` is usable; a refusal throws `ModelRefusalError`), then read text with `extractResponseText`, never `content[0]` (models that always think put a thinking block first). Recognising a model in `VALID_MODEL_PATTERNS` sends it `{type: 'disabled'}` unless `MODEL_REQUEST_POLICIES` has an entry for it, so a model that rejects `disabled` needs its entry in the same change.

**Sync notifications** (`index.ts`) — On success, posts a confirmation comment on the source PR. On failure, opens a GitHub Issue with error details and recovery instructions. Comment `\translate-resync` on a merged PR to re-trigger sync.

---

## Developer Workflow

### Running Tests
```bash
npm test                          # Full test suite
npm test -- parser.test.ts        # Single file
npm test -- --watch               # Watch mode
npm test -- --coverage            # Coverage report
```

### Build
```bash
npm run build    # Compile TypeScript + bundle dist-action/index.js
```

### Branch & PR Process
- Always work on a branch, never commit directly to `main`
- Use PRs for all changes, including docs
- **Always use create/edit file tools** for file content — never heredoc or shell string escaping
- **Never trust a bulk find-and-replace; verify the result, not the command's exit code.**
  Scripted edits fail *silently* and look successful. Four real examples from one session:
  a slice whose end marker matched earlier in the file produced `""`, and
  `str.replace("", new)` inserted between every character — 232 lines became 46,677;
  a blanket rename rewrote a path to `.github/AGENTS.md`, which does not exist;
  another rewrote an append-only decision record it should never have touched;
  and a `printf` whose format string held an em-dash aborted, leaving the extracted
  value empty so every branch took the "nothing to do" path and 24 GitHub release
  titles were overwritten instead of migrated. In each case the command reported
  success. After any scripted edit: `grep` for what should be gone, `grep` for what
  should be there, and check the file still parses or renders. Prefer exact-match
  edits over pattern replacement whenever the target is known.
- Multi-line commit messages: write to a temporary file outside the repository first
  (`SCRATCH=$(mktemp -d)`), then use `-F`:
  ```bash
  git commit -F $SCRATCH/msg.txt
  ```

### Using the `gh` CLI

Write command output and drafted bodies to a temporary directory outside the repository — `SCRATCH=$(mktemp -d)`, or the agent's own scratchpad — since nothing under `.qe/` is git-ignored and the repository holds no scratch location.

Name the repository on every command with `--repo QuantEcon/action-translation`. A clone with no default repository set makes `gh` stop with "No default remote repository has been set" (it did at the v0.30.1 release), and naming it also keeps a command copied to another checkout pointed at the right place:

```bash
# Read PR details
gh pr view 123 --repo QuantEcon/action-translation > $SCRATCH/pr.txt && cat $SCRATCH/pr.txt

# Create PR (write body with file tool first, then:)
gh pr create --repo QuantEcon/action-translation --title "..." --body-file $SCRATCH/pr-body.txt --base main > $SCRATCH/pr-result.txt && cat $SCRATCH/pr-result.txt

# Create release (write notes with file tool first; title is the tag alone — see the
# release checklist for why)
gh release create vX.Y.Z --repo QuantEcon/action-translation --title "vX.Y.Z" --notes-file $SCRATCH/release-notes.md > $SCRATCH/release-result.txt && cat $SCRATCH/release-result.txt
```

A closing keyword before an issue reference in a PR body closes that issue when the PR merges. That holds for this repository's own issues and in mid-sentence: "#280's close sequence, which closes #349" in #434's body closed #349 on merge while #280 was still open (reopened 2026-11-15). Write `Closes #N` only for an issue the PR resolves, and "#N waits on #M" otherwise. After opening a PR, check what it will close:

```bash
gh pr view N --repo QuantEcon/action-translation --json closingIssuesReferences --jq '[.closingIssuesReferences[].number]'
```


### Addressing PR Review Comments

Each PR gets one independent review before it is reported ready, with the reviewer chosen by
what its diff changes (since 2026-12-01). The full tiers, including the Copilot exception for
small code changes and the Fable tier for high-stakes ones, are in
`D-2026-12-01-each-pr-gets-one-independent-review` and the `pr-review` skill in
QuantEcon/coordinator, which governs; in outline, Copilot reviews records and docs, a fresh
subagent reviews code, and a person reviews lecture content. Never request Copilot on an
edition repository. Every review's findings are dealt with: a subagent's are fixed in new
commits, each checked as a delta. When a review on GitHub, from Copilot or a person, leaves
inline comments, address them:

1. **Fetch review comments** — get comment IDs:
   ```bash
   gh api repos/QuantEcon/action-translation/pulls/PR_NUM/comments \
     --jq '.[] | {id, path, line, body: (.body | split("\n")[0])}' \
     > $SCRATCH/pr-comments.txt && cat $SCRATCH/pr-comments.txt
   ```
2. **Push fixes** to the PR branch addressing the feedback
3. **Reply to each comment** — write reply to a file, then post:
   ```bash
   gh api repos/QuantEcon/action-translation/pulls/PR_NUM/comments/COMMENT_ID/replies \
     -f body="$(cat $SCRATCH/reply.txt)" 2>&1 | jq -r '.html_url'
   ```
4. **Resolve threads** on the GitHub web interface

---

## E2E Testing Tool (`tool-test-action-on-github/`)

End-to-end testing against real GitHub repos. Creates test PRs that trigger the action workflow.

### Test Repos

| Repo | Role |
|------|------|
| `QuantEcon/test-translation-sync` | Source (English) — PRs created here |
| `QuantEcon/test-translation-sync.zh-cn` | Target (Chinese) — translation PRs land here |
| `QuantEcon/test-translation-sync.fa` | Target (Farsi) — translation PRs land here |
| `QuantEcon/test-translation-sync.ml` | Target (Malayalam) — translation PRs land here |

**Which version gets tested** — the harness writes **every** workflow across all four repos (one sync per language, plus review and rebase in each target) and pins them all to the same ref, printing a per-workflow census before creating any PRs. Read the census rather than assuming. The ref defaults to **`main`**; `--action-ref vX.Y.Z` is the release gate and `--action-ref v0` is the post-release smoke that checks floating-tag resolution (#109/#202). Adding a language is one line in the script's `LANGUAGES` array plus three `base-*-<code>` fixtures — and a target repo that already exists.

### Running

```bash
./tool-test-action-on-github/test-action-on-github.sh                       # main HEAD
./tool-test-action-on-github/test-action-on-github.sh --dry-run             # Preview only
./tool-test-action-on-github/test-action-on-github.sh --action-ref vX.Y.Z   # Release gate
./tool-test-action-on-github/test-action-on-github.sh --action-ref v0       # Post-release smoke
./tool-test-action-on-github/test-action-on-github.sh --sync-scope existing --scenarios 17,19,20   # Scope smoke (#344)
```

**What the script does**: resets all repos to clean state (force-push `main`), closes all open PRs, creates 28 draft PRs with `test-translation` label. The label triggers one sync workflow per configured language.

**⚠ Real API spend**: `test-mode` suppresses PR side effects, not model calls — a run makes real, billed Claude calls. A three-language run is ~78 sync runs **plus ~78 review runs**. The ~1.4M input tokens measured on two languages pre-dates review coverage, so it is a floor, not an estimate.

**⚠ Terminal timeout**: The script creates 28 PRs sequentially and can take 5+ minutes. Set a generous timeout (≥ 600000ms) or run without one.

### Folder Structure

```
tool-test-action-on-github/
├── test-action-on-github.sh           # Main test script
├── README.md                          # Detailed docs (scenarios, evaluation)
├── test-action-on-github-data/        # Test fixtures + workflow templates
│   ├── sync-workflow-template.yml     # ONE sync workflow, rendered per language
│   ├── base-*.md / base-*.yml        # Base state files for source + targets
│   └── 01-*.md ... 28-*.md           # Test scenario files (28 total)
├── evaluate/                          # Phase 2: LLM-based quality evaluation
└── reports/                           # Saved evaluation reports
```

### Test Scenarios (28 total, 5 phases)

- **Phase 1 (01–08)**: Basic structure — intro, title, section content, reorder, add/delete section, subsection, multi-element (minimal doc)
- **Phase 2 (09–15)**: Complex structure — real-world lecture, sub-subsections, code cells, math, delete subsection/sub-subsection (lecture doc)
- **Phase 3 (16–20)**: Structural changes — pure reorder, new/deleted/renamed document + TOC, multi-file
- **Phase 4 (21–26)**: Edge cases — preamble-only, deep nesting, special chars, empty sections, pre-title content, heading case change
- **Phase 5 (27–28)**: Shared assets and directives — citation backfill, exercise family

---

## Documentation Guidelines

✅ Collect the changelog fragments into `CHANGELOG.md` for every release: `npm run changelog -- --release X.Y.Z`
✅ Update `README.md` for user-facing changes
✅ Update the test count in `.qe/dev/STATE.md` (*Health & context*) when a change moves it — this file carries none
✅ Clean up any `.backup` or `-old` files before committing
❌ Never create standalone summary/notes markdown files for individual changes

Docs live in `docs/` — see `docs/index.md` for the full structure.

### Release Checklist

Before creating a release, verify the following:

1. **CHANGELOG is up to date** — every merged PR with a user-visible change has its fragment in `changelog.d/`. Run `npm run -s changelog -- --release X.Y.Z > $SCRATCH/release-notes.md` (`-s` keeps npm's own lines out of the notes). It writes the fragments under `## [X.Y.Z] - YYYY-MM-DD`, below a fresh empty `## [Unreleased]` (the rule since v0.28.0, #304), deletes them, and prints the release's sections, the draft for step 6's notes. The date is today's local date unless `--date` is given. Review `git diff CHANGELOG.md` and reorder entries by hand if the order matters; `git checkout -- CHANGELOG.md changelog.d` undoes it (D-2026-11-16-changelog-fragments)
2. **Version bumped** — `npm version X.Y.Z --no-git-tag-version`, which updates `package.json` and both version fields of `package-lock.json`. No other file carries the current version; this file and `.qe/dev/PLAN.md` hold none
3. **Tests pass** — run `npm test` and confirm all tests pass
4. **Build succeeds** — run `npm run build` to compile TypeScript and update `dist-action/`
4a. **E2E-gate the tagged release** — after tagging and before moving the floating tag:

   ```bash
   ./tool-test-action-on-github/test-action-on-github.sh --action-ref vX.Y.Z
   ```

   The harness defaults to `main`, so the release itself is only gated if you ask for it by
   name. This step verifies the **tagged bytes**, not a branch that may have moved since.

   Once its sync runs have finished, and before any other harness run resets the lanes,
   check that every translation PR kept the sign-off block the reset lays down in
   `lecture.md`'s state file (#290; `gh` only, no model calls):

   ```bash
   node tool-test-action-on-github/check-state-keys.mjs --expect-full
   ```

   On a full three-lane gate its last line must read `state keys kept: 42 across 84 PRs —
   PASS`; put it on the release PR beside the gate tally. `--expect-full` fails a lane that
   does not hold all 28 translation PRs, so a check run too early, or after the `@v0` smoke
   has reset the lanes, fails rather than passing on what is left.
4b. **Rate-check the full-document fixtures at the tag** — alongside 4a, before moving the floating tag:

   ```bash
   ./tool-test-action-on-github/rate-check.sh --ref vX.Y.Z
   ```

   The gate takes one draw per scenario, so it cannot see a model-side defect that fails
   less than always: scenario 17's new document was refused on ~40% of draws from v0.28.0 to
   v0.29.0 and passed three gates (#320). This runs the CLI at the tag twelve times per
   full-document fixture and language and fails if any cell shows more than one refusal.
   Local only, ~36 translations against a cached prompt; the summary goes on the release PR
   beside the gate tally.

   On an engine with `init --report-json` (after v0.29.5), a failure is any non-infra
   failure: a refusal, a truncation, a parity break or a crash. Draws lost to rate limits,
   overloads or dropped connections are left out. A cell where those exceed 10% of its
   attempts reads **UNRELIABLE**, and a cell cut short reads **INCOMPLETE**. Neither is a
   verdict on the release. An INCOMPLETE run continues with `--run-dir <dir> --resume`. An
   UNRELIABLE cell needs a fresh run, ideally at another time, or more draws: `--run-dir <dir>
   --resume --redraw-infra --draws <larger N>`. A plain `--resume` has nothing left to draw
   and reads UNRELIABLE again, and the replaced infra attempts stay in the share, so
   `--redraw-infra` alone cannot clear it either (2 infra of 12 redrawn is still 2 of 14).

   **If a cell fails**, find out whether this release caused it before holding the tag.
   Draw a same-day control for the failing cell, 24 draws at the previous release and 24
   more at this tag:

   ```bash
   ./tool-test-action-on-github/rate-check.sh --ref vPREV  --languages <lang> --draws 24
   ./tool-test-action-on-github/rate-check.sh --ref vX.Y.Z --languages <lang> --draws 24
   ```

   Compare the two runs on one rule. A tag without `init --report-json` (v0.29.5 and older)
   is scored by the legacy rule, which counts every draw that wrote no output, infra
   included. Set its count against the newer tag's `legacy.refused` out of `legacy.draws` in
   `summary.json`, not against the newer tag's classified failures. `legacy` judges each draw
   on its first attempt, so a run topped up with `--redraw-infra` still compares with the
   old tag's control, which cannot redraw. If the two tags lock different dependencies
   (`git diff vPREV vX.Y.Z -- package-lock.json`), add `--ref-deps own` to the control at
   vPREV, so that it runs the SDK it shipped with.

   Then check whether anything that reaches that language's request changed between the
   two tags: `src/translator.ts`, `glossary/<lang>.json`, the language's `LANGUAGE_CONFIGS`
   entry, and the modules the CLI `init` path imports.

   - **This tag's rate is clearly higher** than the previous release's (Fisher's exact
     test, p < 0.05): treat it as a failed gate. The floating tag stays where it is, the
     tally goes on the release PR, and the repair ships as the next patch.
   - **The two cannot be told apart**, and above all when the request did not change: the
     rate predates this release, and holding the tag protects no one from it. Release,
     put both tables on the release PR, and post the measurement on the defect's issue.

   Keep the threshold as it is. At #320's ~40% it misses about 2% of the time; at a latent
   ~4% it fails about 8% of releases by chance, and this control is the answer to that.
   First applied at v0.29.4: zh-cn `game-theory.md` read 2/12, and with the controls 0/36 at
   v0.29.3 against 3/36 at v0.29.4, with identical request bytes (#203, #354;
   `D-2026-10-09-rate-check-failure-control`).

5. **Commit, tag, push** — commit all changes, create git tag `vX.Y.Z`, push with `--tags`; **then move the floating major tag** to the release commit:

   ```bash
   git tag -f v0 vX.Y.Z && git push -f origin v0
   ```

   Only `v0` moves. QuantEcon's standalone actions move one floating major tag each, and no consumer pins a `v0.N`; the `v0.N` tags made up to v0.30.2 stay where they are, and none is added (`D-2026-11-16-one-floating-major-tag`). The README quickstart recommends `@v0`; it went stale for 9 releases once (stuck at v0.7.0-era code through v0.16.0).

   Then smoke the moved tag — cheap, and the only check that the alias resolves:

   ```bash
   ./tool-test-action-on-github/test-action-on-github.sh --action-ref v0 --scenarios 01
   ```
6. **Create GitHub release** — the title is **the tag and nothing else**:

   ```bash
   gh release create vX.Y.Z --repo QuantEcon/action-translation --title "vX.Y.Z" --notes-file $SCRATCH/release-notes.md
   ```

   `$SCRATCH/release-notes.md` starts as step 1's output: add the headline as its first line. `--generate-notes` in place of `--notes-file` builds the notes from the merged PR titles instead; add `--notes "<headline>"` beside it to put the headline first.

   The repo sidebar and the releases list truncate long titles, so a descriptive
   suffix is cut off exactly where it stops being readable — `v0.24.0 — tech-debt
   Wave…` tells a visitor less than `v0.24.0` does. Put the headline in the **notes
   body** instead, as the first line: it renders in full on the release page, in the
   Atom feed, and in email notifications, none of which truncate.

---

## Key Files by Task

| Task | File → Symbol |
|---|---|
| Subsection reconstruction | `file-processor.ts` → `parseTranslatedSubsections` |
| Translation prompts | `translator.ts` → `translateSection` / `translateNewSection` / `translateSectionResync` / `translateDocumentResync` |
| Model request policy / response checks | `models.ts` → `requestPolicyFor` / `modelRequestParams` / `maxTokensFor` / `assertCompleteResponse` |
| Review logic | `reviewer.ts` → `TranslationReviewer` |
| Parsing | `parser.ts` → `parseSections` |
| Change detection | `diff-detector.ts` → `detectSectionChanges` |
| Heading-maps | `heading-map.ts` → `updateHeadingMap` |
| File classification | `sync-orchestrator.ts` → `classifyChangedFiles` + `StateGenerationConfig` |
| Sync scope (partial editions) | `sync-scope.ts` → `applySyncScope` / `scopeChangedLectures` |
| PR creation | `pr-creator.ts` → `createTranslationPR` |
| Forward resync | `commands/forward.ts` → `resyncSingleFile` / `runForwardBulk` |
| Forward triage | `forward-triage.ts` → `triageForward` |
| Forward PR creation | `forward-pr-creator.ts` → `createForwardPR` |
| .translate/ state | `translate-state.ts` → `readConfig` / `writeFileState` / `isSourceChanged` / `serializeFileState` / `stateFileRelativePath` |
| Repo scaffolding | `commands/setup.ts` → `runSetup` |
| Init (bulk translate) | `commands/init.ts` → `runInit` |
| Health check | `commands/doctor.ts` → `runDoctor` |
| Heading-map generation | `commands/headingmap.ts` → `runHeadingmap` / `buildHeadingMap` |
| Localization rules | `localization-rules.ts` → `buildLocalizationPrompt` / `getFontRequirements` |
| Whole-file RESYNC | `translator.ts` → `translateDocumentResync` |
| Input validation | `inputs.ts` → `getInputs` / `getReviewInputs` / `getRebaseInputs` |
| Resync trigger | `inputs.ts` → `validatePREvent` (handles `issue_comment` events) |
| Sync notifications | `index.ts` → `postSuccessComment` / `createFailureIssue` |
| Rebase mode | `index.ts` → `runRebase` / `rebaseSinglePR` |
| PR metadata | `pr-creator.ts` → `TranslationSyncMetadata` / `parseTranslationSyncMetadata` |
| Translation cache | `file-processor.ts` → `processSectionBased` (rebaseCache param) |
| Refused output (parity guard) | `cli/refused-output.ts` → `keepRefusedOutput` / `removeRefusedOutput` |

