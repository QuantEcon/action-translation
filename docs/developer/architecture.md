---
title: Architecture
---

# Architecture

This document covers the complete system architecture: design philosophy, operational modes, module structure, data flow, and key design decisions.

## Design philosophy

### Section-based translation

The core design choice: translate at the **section level** (`##` headings), not the paragraph or document level.

**Why sections?**
- **Minimal retranslation** — When one section changes, only that section is re-translated. The rest of the document is preserved exactly.
- **Context preservation** — A section is large enough for Claude to produce coherent, contextual translations. Paragraphs in isolation lose narrative flow.
- **Robust matching** — Sections map reliably across languages via heading-maps. Paragraph-level matching is fragile.
- **Simpler parsing** — A stack-based line-by-line parser is sufficient. No AST library needed.

**Trade-offs accepted:**
- No cross-section context during UPDATE mode (each section translated independently)
- Section reordering requires heading-map updates
- Very large sections (rare) may approach token limits

### Line-by-line parsing (no AST)

The parser (`parser.ts`) processes documents line by line using a state machine, not an AST library like `unified` or `remark`.

**Why?**
- MyST Markdown has constructs (directives, roles) that remark doesn't handle natively
- We only need structural decomposition (frontmatter, title, sections), not semantic analysis
- Line-by-line approach is 43% less code and produces a 28% smaller bundle
- The parser handles all MyST features: fenced directives, nested code blocks, math blocks, frontmatter

### Hub-spoke repository model

English is the single source of truth. Translations are derivatives in separate repositories:

```
lecture-python-intro (English Hub)
├── → lecture-intro.zh-cn (Chinese)
├── → lecture-intro.fa (Farsi)
└── → lecture-intro.es (Spanish — future)
```

Each language syncs independently. A failure in Chinese translation doesn't affect Farsi. Language teams have independent review workflows.

## Operational modes

The system has five operational modes spanning two tools:

| Mode | Tool | Direction | Trigger | Description |
|------|------|-----------|---------|-------------|
| **SYNC** | GitHub Action | SOURCE → TARGET | PR merge | Incremental section-level translation |
| **REVIEW** | GitHub Action | — | PR opened | AI quality review of translation PRs |
| **BACKWARD** | CLI | TARGET → SOURCE | Manual | Discover improvements worth backporting |
| **FORWARD** | CLI | SOURCE → TARGET | Manual | Drift recovery via whole-file RESYNC |
| **STATUS** | CLI | — | Manual | Structural diagnostic (no LLM) |

### Translation modes

The translator (`translator.ts`) supports three translation modes, each with different inputs and use cases:

| Mode | Inputs | Use case | API calls |
|------|--------|----------|-----------|
| **NEW** | SOURCE only | Fresh translation of a new file | 1 per document |
| **UPDATE** | Old SOURCE + New SOURCE + Current TARGET | Section changed in a PR | 1 per changed section |
| **RESYNC** | Current SOURCE + Current TARGET | Drift recovery | 1 per document (whole-file) |

**NEW** and **UPDATE** are used by the GitHub Action (SYNC mode). **RESYNC** is used by the CLI forward command.

### Project lifecycle

```
┌─────────────┐     ┌────────────────┐     ┌──────────────────┐
│ Onboarding  │ ──▶ │  Steady-State  │ ──▶ │   Recovery       │
│             │     │                │     │                  │
│ bulk/forward│     │ SYNC + REVIEW  │     │ forward (RESYNC) │
│ (NEW mode)  │     │ (UPDATE mode)  │     │ backward+review  │
└─────────────┘     └────────────────┘     └──────────────────┘
```

**Onboarding**: Use the forward CLI or bulk translator to create initial translations of all files.

**Steady-state**: The GitHub Action handles incremental translation as PRs are merged. The review workflow provides quality feedback.

**Recovery**: When translations drift (failed syncs, manual edits), use the CLI tools to diagnose (`status`), analyse (`backward`), and fix (`forward`).

## Module structure

### Core modules (GitHub Action)

```
src/
├── index.ts             # GitHub Actions entry point + mode routing + sync notifications
├── runtime-paths.ts     # The one module holding `import.meta.url` — keeps src/action/* CJS-loadable (#169)
├── action/
│   ├── review.ts        # REVIEW mode runner, extracted from index.ts and directly tested (#169)
│   └── core-logger.ts   # @actions/core → Logger adapter, shared by the entry point and mode runners
├── sync-orchestrator.ts # Sync processing pipeline
├── sync-scope.ts        # sync-scope: existing — sync a changed lecture only if the target has its state file (#344)
├── lecture-set.ts       # The lecture set: the ToC's documents plus the .md files they include, for init, sync and the CLI; _toc.yml's front end built, myst.yml's named (#449)
├── sync-lecture-set.ts  # Sync on the lecture set: keep the changed .md files in it, read at the commit; list the rest, the ToC's added and removed lectures, and includes the edition lacks (#449)
├── sync-premise.ts      # Update mode's premise: hold back a lecture whose translation does not start from the PR's old English, and say why; one behind an open translation PR still syncs, with a diagnosis (#420). Rebase runs it on main's state files and fails on what sync holds back (#276, #287)
├── sync-delivery.ts     # The sync's delivery record (#259): every file ends delivered (with its companions), failed or explained; the PR commits, declares and lists from it, and a file or path it cannot account for fails the run
├── recovery-advice.ts   # Recovery text: the sync failure issue's body and the rebase-failure comment (CLI route; resync only under #276's precondition, #281)
├── toc-captions.ts      # _toc.yml part-caption preservation on sync (#254)
├── pr-creator.ts        # PR creation in target repo
├── parser.ts            # MyST Markdown parser (stack-based, line-by-line)
├── diff-detector.ts     # Change detection via section comparison
├── translator.ts        # Claude API — UPDATE/NEW/RESYNC modes + retry
├── reviewer.ts          # Claude API — review mode
├── file-processor.ts    # Document reconstruction + subsection handling
├── heading-map.ts       # Heading-map extract/update/inject
├── language-config.ts   # Language-specific translation rules (prompt-side)
├── localization-rules.ts # Code-cell localization rules for init (native-reviewer authored)
├── typography.ts        # Language typography applied in code, not via the prompt (nesting-aware fence walker)
├── models.ts            # Model IDs, per-model request policy (thinking, effort, max_tokens), response checks (stop_reason, text extraction), shared retry predicate
├── model-pricing.ts     # The one list-price table (cache prices included); costUSD is null for an unpriced model, never $0
├── contracts.ts         # Cross-boundary constants: labels, auto-merge modes (owner module, #162)
├── branch-naming.ts     # Translation branch prefixes — the one owner (#115)
├── structural-parity.ts # Deterministic directive/anchor parity guard on every write path
├── whole-document.ts    # Whole-document response repairs in code: the code-fence unwrap (#363), the head region taken from the source (#326); checkWrittenDocument, every write path's check (parity, #288's front-matter rule, and no fence left open that the source closes)
├── verbatim-directives.ts # Per-language verbatim directive families (ml exercise blocks), restored in code on every write path
├── bibliography.ts      # Citation-key extraction + bibliography backfill for shared .bib assets (#117), a rebased PR's carried lectures and its branch's own entries included (#368)
├── review-verdict.ts    # Verdict v2 block: build/parse/sanitize + recommendation logic
├── diff-checks.ts       # Deterministic halves of the four review diffChecks (#148)
├── rebase-siblings.ts   # Stale-sibling branch refresh for rebase mode (#123)
├── rebase-plan.ts       # What rebase does with a lecture, from main, the PR's baseline and its branch: update, carry, translate as new, or fail (#389, #351, #467)
├── rebase-merge.ts      # A sibling that conflicts on the bibliography alone: main merged into its branch, .bib files by entry, instead of a rebuild; its comment names the lectures the PR declares and does not change (#368)
├── toc-merge.ts         # A _toc.yml main and a PR both changed, checked as a ToC before it is used: that merge's, by `git merge-file` (#368), and a rebuilt PR's, by line and then by entry (#259)
├── git-commit.ts       # Rebase mode's branch write: one Git Data API commit on a pinned base, one ref move (#280)
├── inputs.ts            # Action input validation + resync trigger
└── types.ts             # TypeScript type definitions
```

### CLI modules

```
src/cli/
├── index.ts              # CLI entry point (commander.js)
├── types.ts              # CLI-specific types
├── schema.ts             # Zod schemas for backward report JSON
├── document-comparator.ts # Stage 1: whole-document LLM triage
├── backward-evaluator.ts  # Stage 2: whole-file LLM evaluation
├── section-matcher.ts     # Cross-language section matching
├── git-metadata.ts        # File-level git metadata + commit timeline
├── report-generator.ts    # Markdown/JSON report formatting
├── run-report.ts          # init --report-json: failure classes (classifyFailure), report schema, atomic write
├── refused-output.ts      # What the parity guard refused, kept under .translate/refused/ for diagnosis (#364)
├── review-formatter.ts    # Chalk card renderer for review command
├── review-session.ts      # Pure state machine (accept/skip/reject)
├── issue-generator.ts     # GitHub Issue title/body/label generator
├── issue-creator.ts       # gh issue create runner
├── forward-triage.ts      # Forward: content-vs-i18n LLM filter
├── forward-pr-creator.ts  # Forward: git ops + PR creation via gh CLI
├── glossary-loader.ts     # Shared glossary resolution: --glossary > repo-local > built-in (#149)
├── lecture-discovery.ts   # Each repository's lecture set from disk, for init and the bulk modes; no _toc.yml, no bulk run (#449)
├── shared-flags.ts        # -l: the flag, else the edition's config, else an error. -f: a path inside the docs folder (#175)
├── target-local-reads.ts  # Pins target-only data-source reads through resync (#140)
├── translate-state.ts     # .translate/ config + per-file state
├── components/
│   └── ReviewSession.tsx  # Ink interactive review UI component
└── commands/
    ├── backward.ts        # Backward command orchestrator
    ├── doctor.ts          # Doctor command — health check
    ├── forward.ts         # Forward command — whole-file resync
    ├── headingmap.ts      # Headingmap command — generate heading-maps
    ├── init.ts            # Init command — bulk-translate new projects
    ├── review.ts          # Review command — interactive walk-through
    ├── setup.ts           # Setup command — scaffold target repo
    └── status.ts          # Status command — fast diagnostic
```

### Module dependency map

Which modules are used by which operational modes:

| Module | SYNC | REVIEW | BACKWARD | FORWARD | STATUS |
|--------|------|--------|----------|---------|--------|
| `parser.ts` | ✅ | ✅ | ✅ | — | ✅ |
| `diff-detector.ts` | ✅ | ✅ | ✅ | — | ✅ |
| `translator.ts` | ✅ (UPDATE/NEW) | — | — | ✅ (RESYNC) | — |
| `reviewer.ts` | — | ✅ | — | — | — |
| `heading-map.ts` | ✅ | — | ✅ | — | ✅ |
| `file-processor.ts` | ✅ | — | — | — | — |
| `sync-orchestrator.ts` | ✅ | — | — | — | — |
| `pr-creator.ts` | ✅ | — | — | — | — |
| `language-config.ts` | ✅ | — | — | ✅ | — |

## Data flow

### SYNC mode (GitHub Action)

```
PR merged in SOURCE repo
       │
       ▼
┌─────────────────────────┐
│ index.ts                │  Fetch PR diff, identify changed files
│ (GitHub Action entry)   │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ sync-lecture-set.ts     │  Read the source's lecture set at the
│ (+ lecture-set.ts)      │  commit (tree, _toc.yml, includes); keep
│                         │  the changed .md files in it, list the
│                         │  rest (#449). A ToC that cannot be read
│                         │  holds the run, with the Issue
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ sync-scope.ts           │  Keep the changed lectures whose state file
│ (sync-scope: existing)  │  the target has; skip and list the rest
│                         │  before any content is fetched (#344)
│                         │  Nothing left to sync: job summary, no PR,
│                         │  and the Issue only if a scope read failed
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ sync-premise.ts         │  For each lecture the target already has:
│ (update mode's premise) │  does the English at its state file's
│                         │  source-sha equal the PR's old English?
│                         │  No: hold it back, no model call, and say
│                         │  why in the Issue (#420), unless an open
│                         │  translation PR carries it: then sync it,
│                         │  and name that PR in the PR body or Issue
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ sync-orchestrator.ts    │  Classify files: new vs existing
│                         │  For each file:
│  ┌────────────────────┐ │
│  │ parser.ts          │ │  Parse old/new SOURCE + current TARGET
│  │ diff-detector.ts   │ │  Find changed sections
│  │ translator.ts      │ │  Translate changed sections (UPDATE)
│  │ file-processor.ts  │ │  Reconstruct full document
│  │ heading-map.ts     │ │  Update heading-map in frontmatter
│  └────────────────────┘ │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ sync-delivery.ts        │  One record: each file delivered (with
│ (delivery record)       │  its state file and other companions),
│                         │  failed with a reason, or no change
│                         │  required. A file or a written path it
│                         │  cannot account for fails the run (#259)
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ pr-creator.ts           │  Create branch, commit files, open PR
│                         │  in TARGET repo
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│ index.ts                │  On success: post comment on source PR
│ (sync notifications)    │  On failure: open Issue with error details
│ + recovery-advice.ts    │  + recovery advice per failed lecture
└─────────────────────────┘
```

### BACKWARD analysis (CLI)

```
npx translate backward -s SOURCE -t TARGET
       │
       ▼
┌─────────────────────────────────────┐
│ Stage 1: Document Triage            │  1 LLM call per file
│ (document-comparator.ts)            │  "Any changes beyond translation?"
│                                     │
│ Verdict: IN_SYNC → skip             │  ~80% filtered here
│ Verdict: CHANGES_DETECTED → Stage 2 │
└───────────────┬─────────────────────┘
                │ (flagged files only)
                ▼
┌─────────────────────────────────────┐
│ Stage 2: Section Evaluation         │  1 LLM call per flagged file
│ (backward-evaluator.ts)             │  All section pairs in one prompt
│                                     │
│ Per-section: category, confidence,  │
│ reasoning, suggested changes        │
└───────────────┬─────────────────────┘
                │
                ▼
┌─────────────────────────────────────┐
│ Report Generation                   │  Markdown + JSON per file
│ (report-generator.ts)               │  Aggregate summary
│                                     │  A bulk run has its own folder
└─────────────────────────────────────┘
```

### FORWARD resync (CLI)

```
npx translate forward -s SOURCE -t TARGET
       │
       ▼
┌─────────────────────────────────────┐
│ Forward Triage                      │  1 LLM call per file
│ (forward-triage.ts)                 │  "Content changes or i18n only?"
│                                     │
│ CONTENT_CHANGES → proceed           │
│ I18N_ONLY → skip                    │
│ IDENTICAL → skip                    │
└───────────────┬─────────────────────┘
                │ (content changes only)
                ▼
┌─────────────────────────────────────┐
│ Whole-File RESYNC                   │  1 LLM call per file
│ (translator.ts →                    │  Full SOURCE + TARGET + glossary
│  translateDocumentResync)           │  → updated TARGET
└───────────────┬─────────────────────┘
                │
                ▼
        Write to disk (local)
        — or —
        Create PR (--github)
```

## Key design decisions

### Why whole-file RESYNC for forward (not section-by-section)

The forward command was originally designed to RESYNC section-by-section (matching the SYNC architecture). An experiment on `pv.md` (7 sections, 458 lines) showed whole-file is better:

| Metric | Whole-file | Section-by-section |
|--------|-----------|-------------------|
| Changed lines | 29 | 52 |
| API calls | 1 | 7 |
| Cost | $0.137 | $0.281 |
| Localization preserved? | ✅ Yes | ❌ Reverted Chinese plot labels |

Section-by-section failed because each section is translated in isolation — the LLM can't see the document's consistent Chinese localisation pattern, so it reverts translated labels to English.

Section-by-section remains correct for **SYNC mode** (PR-driven) because git diff provides exact change signals and only 1–3 sections change per PR.

### Two-stage backward architecture

The backward command uses two stages to minimize cost:

**Stage 1 (triage):** Full SOURCE + TARGET in one call → "Any substantive changes?" Most files (~80%) are filtered here at ~$0.05/file.

**Stage 2 (evaluation):** All section pairs in one call (not per-section) → detailed suggestions. Originally Stage 2 was 1 call per section, but whole-file evaluation produced better results:

| Metric | Per-section | Per-file |
|--------|------------|----------|
| API calls (51 files) | 182 | 32 |
| High-confidence findings | 6 | 7 |
| Noise (medium-confidence) | 25 | 17 |

### Heading-map design

Heading maps are flat (no nesting), contain all heading levels, and use English IDs as keys. This design was chosen because:
- Flat maps are simpler to parse and update
- English IDs are stable across translations (they're derived from English headings)
- Heading-map entries for subsections prevent false matches when sections move

### i18n code preservation

Translated documents often contain extra code in code cells for localisation (e.g., Chinese font configuration). The system uses prompt-based rules to prevent the LLM from removing this code:

> **NEVER remove i18n/localization code from code cells.** The translation may contain extra code inside code cells that does NOT exist in the source — this is intentional localization.

All three translation modes (UPDATE, section RESYNC, whole-file RESYNC) include this rule with specific examples.

### Retry logic

API calls use exponential backoff retry (3 attempts: 1s, 2s, 4s delays):
- **Retries on**: `RateLimitError`, `APIConnectionError`, transient 5xx errors, mid-stream overloads, and a stream cut short below the API (a connection dropped mid-read, or a body that ended early: `isStreamCutShort` in `models.ts`), and the same drop under a non-streamed call (`isBodyCutShort`: exactly `TypeError('terminated')`)
- **Never retries on**: `AuthenticationError`, `BadRequestError`, a truncation or a refusal, document-too-large errors

### ESM + CJS dual build

The CLI uses ESM (required by `ink` v4 for interactive rendering). The GitHub Action uses CJS (required by the Actions runtime). The build system produces both:
- `npm run build:cli` → ESM via `tsc` (CLI, outputs `dist/`)
- `npm run build` → `tsc` then `esbuild` (compiles `dist/` **and** bundles the CJS action at `dist-action/index.js`)

## Parser internals

The parser (`parser.ts`) uses a **stack-based state machine** that processes documents line by line. It tracks:

- **Frontmatter** — YAML between `---` markers
- **Title** — First `#` heading
- **Introduction** — Content between title and first `##`
- **Sections** — Content under `##` headings, with recursive subsections for `###`–`######`

**State tracking:**
- Fence depth (for nested code blocks and directives)
- Current heading level
- Subsection stack (for recursive nesting)

The parser produces a `DocumentComponents` structure:

```typescript
interface DocumentComponents {
  frontmatter: string;
  title: string;
  titleText: string;
  introduction: string;
  sections: Section[];
}
```

Each `Section` contains:
```typescript
interface Section {
  heading: string;
  level: number;
  content: string;           // Content without subsections
  subsections: Section[];    // Recursive children
}
```

**Critical rule:** Always use `contentWithoutSubsections` for reconstruction, then append from `section.subsections`. Never read subsections back out of `content` — they will be duplicated.

## Document reconstruction

After translating changed sections, `file-processor.ts` reconstructs the full document:

1. Start with the target's frontmatter (with updated heading-map)
2. Add the title
3. Add the introduction
4. For each section:
   - If changed: use the translated content
   - If unchanged: use the existing target content
5. Recursively handle subsections at all levels

The reconstruction preserves exact whitespace and formatting for unchanged sections.

## Change detection

`diff-detector.ts` compares old and new source documents to identify changed sections:

1. Parse both documents into sections
2. Match sections by position (with heading-map validation)
3. Compare each pair's content (ignoring whitespace differences)
4. Recursively compare subsections
5. Return a list of changed section indices with their old/new content

Only sections detected as changed are sent to Claude for translation. This typically means 1–3 sections per PR, keeping costs low.

## Build and packaging

```bash
npm run build        # tsc compile (dist/) + esbuild bundle (dist-action/index.js)
npm run build:cli    # CLI-only TypeScript compile (dist/)
npm test             # Run the full Jest suite
```

The action's code is distributed as a single bundled file (`dist-action/index.js`, entered via the `run.cjs` source-map shim) with no npm dependencies at runtime. Glossaries are NOT bundled: the runtime resolves `path.join(__dirname, '..', 'glossary')` — the repo root's `glossary/` directory, present because `uses: QuantEcon/action-translation@vN` checks out the whole repository.
