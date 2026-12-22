/**
 * Reviewer verdict v2 — the machine-readable review contract (#103, #66).
 *
 * Review mode has always posted a prose report with nothing a collector can
 * parse: no data payload in the comment, the composite score never printed,
 * action outputs per-run only. This module makes the verdict machine-actionable:
 *
 *   - a structured JSON block embedded in the review comment (HTML-comment
 *     wrapper, the `translation-sync-metadata` pattern),
 *   - a categorical routing recommendation (`auto-merge` | `editor`) computed
 *     from rubric logic, never from the blended scalar score, and
 *   - a shadow flag that records "would auto-merge" without acting.
 *
 * Fail-closed throughout (#102 polarity): malformed findings, unknown
 * severities/categories, failed checks — anything unexpected routes to
 * `editor`, never toward a merge. Downstream consumers must treat a missing
 * or unparseable block the same way.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ReviewFinding, FindingSeverity, FindingCategory } from './types.js';
import { DiffCheckSource } from './diff-checks.js';

/** Marker naming the verdict block inside the review comment. */
export const REVIEW_VERDICT_MARKER = 'translation-review-verdict';

/** Schema version of the verdict block. Bump on breaking changes (#66). */
export const REVIEW_VERDICT_SCHEMA_VERSION = 1;

/**
 * The fixed phrase every finding carries when the diff evaluation returned no
 * parseable verdict after its retries (#284). The review then degrades instead
 * of failing: the model-judged diff checks are recorded as failed and gate
 * through `diff-check` findings that carry this phrase, so calibration data can
 * tell an unparseable reply from a check the model really reported as failed.
 * Changing it breaks every query that greps for it; see
 * docs/user/metadata-contract.md.
 */
export const DIFF_EVALUATION_UNPARSEABLE = 'diff evaluation returned no parseable verdict';

/**
 * The reason a model-asserted diff check that reported failure gates by
 * (#477), followed by `: <check>`. Worded unlike a deterministic check's
 * `diff check failed: <check>` on purpose (#148): calibration can still tell
 * model opinion from measured fact by the reason alone. See
 * docs/user/metadata-contract.md.
 */
export const MODEL_ASSERTED_CHECK_FAILED = 'model-asserted check failed';

/**
 * Findings published in the block and the comment, worst first — bounds the
 * comment size. The gate never sees this cut: it counts every finding.
 */
const MAX_FINDINGS = 20;

/** Free-text fields are truncated to this many characters. */
const MAX_FIELD_LENGTH = 400;

const SEVERITIES: readonly FindingSeverity[] = ['blocker', 'major', 'minor', 'nit'];
const CATEGORIES: readonly FindingCategory[] = [
  'accuracy',
  'fluency',
  'terminology',
  'formatting',
  'syntax',
  'structure',
  'diff-check',
  'other',
];

/**
 * Categories where even a `minor` finding gates auto-merge. `accuracy` and
 * `terminology` carry the fluent-but-wrong class; `syntax` is structural and
 * can break the build; `other` is the fail-closed bucket for anything the
 * model labelled outside the known set. `blocker`/`major` gate everywhere.
 *
 * `fluency`, `formatting` and `structure` are absent deliberately: a minor
 * finding there is a style note, and for `structure` the authoritative signal
 * is the `diffChecks` booleans.
 *
 * `diff-check` gates because that is how a model-asserted diff check now
 * reaches the gate at all (#148) — demoting it out of the boolean field must
 * not quietly open the gate it used to close.
 */
const GATING_CATEGORIES: readonly FindingCategory[] = [
  'accuracy',
  'terminology',
  'syntax',
  'diff-check',
  'other',
];

/** Highest score any criterion may report. Anything above is a scale error. */
const MAX_CRITERION_SCORE = 10;

/** The four diff checks, enumerated so a missing key gates rather than vanishing. */
export const DIFF_CHECK_NAMES = [
  'scopeCorrect',
  'positionCorrect',
  'structurePreserved',
  'headingMapCorrect',
] as const;

export type DiffCheckName = (typeof DIFF_CHECK_NAMES)[number];

/**
 * Per-criterion floors for the auto-merge recommendation. PROVISIONAL:
 * deliberately conservative until Stage 4 shadow-mode data calibrates them
 * (#103 — floors are set empirically, not a priori).
 */
export const CRITERION_FLOORS: Record<
  'accuracy' | 'fluency' | 'terminology' | 'formatting',
  number
> = {
  accuracy: 9,
  terminology: 9,
  fluency: 8,
  formatting: 8,
};

/**
 * The verdict v2 block, as serialised into the review comment.
 * Field additions are non-breaking; renames/removals/type changes bump
 * `schemaVersion` (#66 contract rules).
 */
export interface ReviewVerdictV2 {
  schemaVersion: number;
  engineVersion: string;
  /**
   * Ref the action executed from (`GITHUB_ACTION_REF`: `v0`, `main`, a pinned
   * SHA), verbatim. Absent outside GitHub Actions. Pure field addition (#244)
   * — consumers ignore unknown fields, so no schemaVersion bump, per the
   * `diffCheckSources` precedent.
   */
  engineRef?: string;
  reviewerModel: string;
  /** Head SHA of the PR the verdict was computed against — any push invalidates it. */
  reviewedHeadSha: string;
  targetBaseSha: string;
  sourceRepo: string;
  prNumber: number;
  timestamp: string;
  verdict: 'PASS' | 'WARN' | 'FAIL';
  recommendation: 'auto-merge' | 'editor';
  /** Why the recommendation is `editor`; empty when `auto-merge`. */
  recommendationReasons: string[];
  autoMergeMode: 'off' | 'shadow';
  /** Present only in shadow mode: the decision the gate would have taken. */
  wouldAutoMerge?: boolean;
  scores: {
    accuracy: number;
    fluency: number;
    terminology: number;
    formatting: number;
    /** Weighted translation composite (0.35/0.25/0.25/0.15). */
    translation: number;
    /** Diff-quality score: (passed checks / 4) × 10. */
    diff: number;
    /** translation × 0.7 + diff × 0.3 — trending signal only, never a gate. */
    overall: number;
  };
  diffChecks: {
    scopeCorrect: boolean;
    positionCorrect: boolean;
    structurePreserved: boolean;
    headingMapCorrect: boolean;
  };
  /**
   * Provenance of each `diffChecks` entry (#148). Added rather than folded into
   * `diffChecks` because changing those booleans to objects would be a type
   * change, and the contract makes that a `schemaVersion` bump; this is a pure
   * field addition.
   *
   * Only `deterministic` entries gate as checks. A `model` entry that reports
   * failure gates through a `diff-check` finding instead, so routing is
   * unchanged while shadow-mode calibration can report the two precisions
   * separately rather than blending measured fact with model opinion.
   *
   * **Optional, and absent means gate.** Blocks written before v0.23.0 have no
   * provenance: every check there was model-derived, but every check there also
   * gated absolutely, so a consumer that reads absence as "`model`, therefore
   * advisory" turns historical data fail-OPEN. Absence means *treat every check
   * as gating*; that the values happened to be model-derived is a separate fact
   * about their origin, not licence to discount them.
   */
  diffCheckSources?: Record<DiffCheckName, DiffCheckSource>;
  syntaxErrorCount: number;
  findings: ReviewFinding[];
}

// ============================================================================
// ENGINE VERSION
// ============================================================================

let _cachedPackageVersion: string | undefined;

/**
 * Package version from package.json. The action runs from its ref checkout so
 * package.json sits beside dist-action/; in Jest, __dirname is src/. Memoized;
 * 'unknown' when it cannot be located — a missing version must never fail a
 * review.
 */
function resolvePackageVersion(): string {
  if (_cachedPackageVersion !== undefined) return _cachedPackageVersion;

  if (typeof __dirname === 'string') {
    try {
      const pkgPath = path.resolve(__dirname, '../package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.name === 'action-translation' && typeof pkg.version === 'string') {
        _cachedPackageVersion = pkg.version;
        return _cachedPackageVersion!;
      }
    } catch {
      /* fall through */
    }
    try {
      const pkgPath = path.resolve(__dirname, '../../package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.name === 'action-translation' && typeof pkg.version === 'string') {
        _cachedPackageVersion = pkg.version;
        return _cachedPackageVersion!;
      }
    } catch {
      /* fall through */
    }
  }

  _cachedPackageVersion = 'unknown';
  return _cachedPackageVersion;
}

/**
 * Ref the action is executing from — GITHUB_ACTION_REF, which the runner sets
 * for the executing action step (`v0`, `main`, a pinned SHA). Undefined
 * outside GitHub Actions (Jest, CLI). Returned verbatim; sanitisation happens
 * only where the ref is folded into the engineVersion suffix.
 */
export function getEngineRef(): string | undefined {
  const ref = process.env.GITHUB_ACTION_REF?.trim();
  return ref ? ref : undefined;
}

/** Release-shaped ref (`v0`, `v0.25`, `v0.25.0`) — package.json is authoritative there. */
const RELEASE_TAG_RE = /^v\d+(\.\d+){0,2}$/;

/**
 * Pure suffix rule for engineVersion, exported for direct testing (the
 * `unknown` branch is unreachable in Jest through getEngineVersion, where
 * package.json always resolves). A non-release ref is appended as semver
 * build metadata, sanitised; a release-shaped tag keeps the bare version.
 * The `unknown` sentinel is never suffixed: the contract documents the exact
 * string, consumers key off it, and the ref is already carried verbatim in
 * `engineRef`, so `unknown+main` would break the sentinel while adding
 * nothing.
 */
export function formatEngineVersion(version: string, ref: string | undefined): string {
  if (version === 'unknown') return version;
  if (ref !== undefined && !RELEASE_TAG_RE.test(ref)) {
    return `${version}+${ref.replace(/[^0-9A-Za-z.-]/g, '-')}`;
  }
  return version;
}

/**
 * Engine version for verdict provenance (#244). package.json on a branch
 * carries the *previous* release's number until a release commit bumps it, so
 * a bare version from a non-release ref asserts a release that did not produce
 * the verdict — every `@main` harness verdict was mislabelled this way. When
 * the executing ref is not a release-shaped tag, the ref is appended as semver
 * build metadata (`0.25.0+main`) so the value is falsifiable; a release-tag
 * checkout is the one case where the bare version is already truthful.
 */
export function getEngineVersion(): string {
  return formatEngineVersion(resolvePackageVersion(), getEngineRef());
}

// ============================================================================
// FINDINGS NORMALISATION
// ============================================================================

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Truncate a free-text field to the contract's bound.
 *
 * Exported because the reviewer builds syntax and diff findings directly
 * rather than through `normalizeFindings`, and those bypassed the bound: 25
 * long syntax errors produced a ~400 KB block against GitHub's 65,536-char
 * comment limit, so the post failed and the PR got no verdict at all.
 */
export function truncateField(value: unknown): string {
  return truncate(value);
}

function truncate(value: unknown): string {
  const s = typeof value === 'string' ? value : String(value);
  return s.length > MAX_FIELD_LENGTH ? `${s.slice(0, MAX_FIELD_LENGTH - 1)}…` : s;
}

function asOptionalText(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return truncate(value);
}

/** Compose a description from the looser shapes models emit (see normalizeIssues). */
function describeLooseObject(obj: Record<string, unknown>): string {
  const description = obj.description || obj.issue || obj.problem || obj.message;
  if (description) return truncate(description);
  const original = obj.original || obj.current || obj.translated || obj.text;
  const suggestion = obj.suggestion || obj.recommended || obj.fix || obj.correction;
  if (original && suggestion) return truncate(`"${original}" → "${suggestion}"`);
  return truncate(JSON.stringify(obj));
}

function severityRank(severity: FindingSeverity): number {
  return SEVERITIES.indexOf(severity);
}

/**
 * Normalise the model's findings payload into ReviewFinding[].
 *
 * Coercions are fail-closed: an unknown severity becomes `major` (gates), an
 * unknown category becomes `other` (gates at minor+), a bare string becomes a
 * `major`/`other` finding. A payload that is not an array at all — or absent
 * entirely, with no legacy `issues` array either — sets `malformed`, which
 * the recommendation treats as gating. Findings are sorted worst-first and
 * all of them are returned: `computeRecommendation` must count every one, and
 * only what is published is cut (`sortAndCapFindings`). Cutting here dropped a
 * gating `minor` that sorted after twenty others, and the review recorded
 * `auto-merge`.
 *
 * `validFiles` are the PR's reviewed markdown paths; a single-file PR forces
 * attribution (the common sync case), otherwise a claimed file must be one of
 * the valid paths or it is nulled.
 */
export function normalizeFindings(
  rawFindings: unknown,
  legacyIssues: unknown,
  validFiles: string[]
): { findings: ReviewFinding[]; malformed: boolean } {
  const soleFile = validFiles.length === 1 ? validFiles[0] : null;

  const toFinding = (item: unknown, forceConservative: boolean): ReviewFinding => {
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const severity =
        !forceConservative && SEVERITIES.includes(obj.severity as FindingSeverity)
          ? (obj.severity as FindingSeverity)
          : 'major';
      const category =
        !forceConservative && CATEGORIES.includes(obj.category as FindingCategory)
          ? (obj.category as FindingCategory)
          : 'other';
      const claimedFile = typeof obj.file === 'string' ? obj.file : null;
      const file =
        soleFile ?? (claimedFile && validFiles.includes(claimedFile) ? claimedFile : null);
      return {
        severity,
        category,
        file,
        location: asOptionalText(obj.location),
        description: describeLooseObject(obj),
        suggestion: asOptionalText(obj.suggestion),
      };
    }
    return {
      severity: 'major',
      category: 'other',
      file: soleFile,
      location: null,
      description: truncate(item),
      suggestion: null,
    };
  };

  let items: unknown[];
  let forceConservative = false;
  let malformed = false;

  if (Array.isArray(rawFindings) && rawFindings.length > 0) {
    items = rawFindings;
  } else if (
    Array.isArray(rawFindings) &&
    rawFindings.length === 0 &&
    Array.isArray(legacyIssues) &&
    legacyIssues.length > 0
  ) {
    // The model answered in both shapes and left `findings` empty. Trusting
    // the empty array would read as a clean review while real issues sit in
    // the legacy field, so fall back to those, rated conservatively.
    items = legacyIssues;
    forceConservative = true;
  } else if (Array.isArray(rawFindings)) {
    items = rawFindings;
  } else if (rawFindings === undefined && Array.isArray(legacyIssues)) {
    // Legacy `issues` shape with no `findings` key at all: the response
    // ignored the requested schema, so its items are coerced conservatively
    // AND the payload is marked malformed. An empty legacy array is the case
    // that forces this — it is indistinguishable from "the model did not
    // understand what was asked", and reading it as a confident clean review
    // would open the gate on a schema violation.
    items = legacyIssues;
    forceConservative = true;
    malformed = true;
  } else {
    // Non-array findings, or both fields absent: unusable payload. No findings
    // are recorded, and `malformed` gates the recommendation instead — an
    // empty list must never read as "clean review".
    items = [];
    malformed = true;
  }

  const findings = items
    .map((item) => toFinding(item, forceConservative))
    .filter((f) => f.description !== '' && f.description !== '{}')
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

  // Items went in and nothing came out: every one was empty or unreadable
  // (`[{}]`, `[null]`, `['']`). Returning a trusted empty list would read as
  // "the model found nothing wrong" when in fact it said nothing usable.
  if (items.length > 0 && findings.length === 0) {
    malformed = true;
  }

  return { findings, malformed };
}

/**
 * Sort worst-first and cap: what the block and the comment publish.
 *
 * For publication only. `computeRecommendation` takes the whole list, or a
 * gating finding cut here would not gate. The reviewer concatenates syntax and
 * diff findings onto the model's sorted ones, so the assembled array needs the
 * sort as well as the bound.
 */
export function sortAndCapFindings(findings: ReviewFinding[]): ReviewFinding[] {
  return [...findings]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, MAX_FINDINGS);
}

// ============================================================================
// FINDING ATTRIBUTION (#223)
// ============================================================================

/** A quoted span shorter than this, in characters once normalised, is not used. */
export const MIN_QUOTED_SPAN = 6;

/**
 * A single usable span this long, in characters once normalised, can move a
 * finding by itself; shorter ones take two. A short phrase or a glossary term
 * is too often in several lectures, or in the named one in another form.
 */
export const STRONG_QUOTED_SPAN = 20;

/**
 * Text quoted in a finding: in backticks, or in straight, curly, CJK corner
 * or guillemet quotation marks. A straight quote, and a curly single quote,
 * opens only where no letter or digit touches it from before, and closes only
 * where none follows, so an apostrophe (`the firms' profits`) or an inch mark
 * (`5"`) opens nothing. A curly single quote runs to the last closing mark
 * before the next opening one, so a curly apostrophe inside it (as in a
 * quoted "the workers' wages") does not end it.
 */
const QUOTED_SPAN_PATTERNS: readonly RegExp[] = [
  /`([^`\n]+)`/g,
  /(?<![\p{L}\p{N}])"(?=\S)([^"\n]+)(?<=\S)"(?![\p{L}\p{N}])/gu,
  /\u{201c}([^\u{201d}\n]+)\u{201d}/gu,
  /(?<![\p{L}\p{N}])\u{2018}([^\u{2018}\n]+)\u{2019}(?![\p{L}\p{N}])/gu,
  /\u{300c}([^\u{300d}\n]+)\u{300d}/gu,
  /\u{300e}([^\u{300f}\n]+)\u{300f}/gu,
  /\u{ab}([^\u{bb}\n]+)\u{bb}/gu,
  /\u{2039}([^\u{203a}\n]+)\u{203a}/gu,
  /(?<![\p{L}\p{N}])'([^'\n]+)'(?![\p{L}\p{N}])/gu,
];

/** Han, kana and Hangul: text with any of them is compared without whitespace. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Text as the attribution check compares it. Compatibility forms are folded
 * (NFKC: full-width Latin, digits and punctuation to half-width, and U+00A0
 * and U+202F to spaces); a MyST role's `{name}` prefix, backticks, `*`, and an
 * `_` at a word's edge (emphasis, not `w_1`) are removed; curly apostrophes
 * read as straight ones; every run of whitespace is one space; letters are in
 * lower case.
 */
export function normalizeForAttribution(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\{[A-Za-z][\w.:+-]*\}(?=`)/g, '')
    .replace(/[`*]/g, '')
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/[\u{2018}\u{2019}]/gu, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Normalised text with no whitespace at all, as CJK text is compared. */
function withoutSpaces(normalized: string): string {
  return normalized.replace(/\s+/g, '');
}

/** The quoted spans of `text` long enough to use, normalised, without repeats. */
export function quotedSpans(text: string): string[] {
  const spans = new Set<string>();
  for (const pattern of QUOTED_SPAN_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const span = normalizeForAttribution(match[1]);
      if ([...span].length < MIN_QUOTED_SPAN) continue;
      spans.add(span);
    }
  }
  return [...spans];
}

/**
 * A reviewed file and the texts a finding about it may quote: its English
 * (`sources`) and its translation (`targets`), each before and after the PR
 * where the file had them.
 */
export interface AttributionFile {
  filename: string;
  sources: string[];
  targets: string[];
}

/** One finding moved to another file: its index in the list, and the two files. */
export interface FindingReattribution {
  index: number;
  from: string;
  to: string;
}

/**
 * Re-attribute a finding whose quotes belong to another file of the PR (#223).
 *
 * The reviewer sometimes files a finding under one lecture while its
 * description quotes another (lecture-python.zh-cn#208). For each finding
 * named to a reviewed file, the quoted spans of its description (see
 * `quotedSpans`; never its suggestion, which proposes text rather than
 * quoting it) are looked for in every reviewed file's texts. The finding
 * moves, with its location cleared since that described the wrong file, only
 * when all of these hold:
 *
 * - the named file has both an English and a translated text to search;
 * - no span is in the named file, compared forgivingly: as normalised, and
 *   also with all whitespace removed, since a miss there is what licenses the
 *   move;
 * - every span found is in one and the same other file, and in no other;
 * - the evidence is enough: two spans found there, or one of at least
 *   `STRONG_QUOTED_SPAN` characters;
 * - no span is found nowhere, except one beside two or more found there: the
 *   reviewer's own proposed wording, as in the #223 example. A span found
 *   nowhere is otherwise most often the named file's own text, quoted in a
 *   form the comparison missed.
 *
 * A span with CJK characters is compared with all whitespace removed on both
 * sides, so a hard-wrapped line or spacing around inline math does not hide
 * it. Everything else is left as it is, so a string common to several
 * lectures, such as a heading like "Exercises" or a glossary term, never
 * moves a finding. No finding is dropped, and severity, category and text are
 * never changed.
 *
 * Pure and deterministic. The caller runs it on multi-file PRs only: a
 * single-file PR already attributes every finding to its one file.
 */
export function reattributeFindings(
  findings: ReviewFinding[],
  files: AttributionFile[]
): { findings: ReviewFinding[]; reattributed: FindingReattribution[] } {
  const texts = new Map(
    files.map((file) => {
      const spaced = [...file.sources, ...file.targets].map(normalizeForAttribution);
      return [
        file.filename,
        {
          spaced,
          unspaced: spaced.map(withoutSpaces),
          bothSides: file.sources.length > 0 && file.targets.length > 0,
        },
      ];
    })
  );
  /** Whether a file's texts hold `span`; CJK spans are compared without whitespace. */
  const holds = (filename: string, span: string) => {
    const file = texts.get(filename);
    if (!file) return false;
    return CJK.test(span)
      ? file.unspaced.some((text) => text.includes(withoutSpaces(span)))
      : file.spaced.some((text) => text.includes(span));
  };
  /** The named file's side: also with all whitespace removed, whatever the span. */
  const namedHolds = (filename: string, span: string) =>
    holds(filename, span) ||
    (texts.get(filename)?.unspaced ?? []).some((text) => text.includes(withoutSpaces(span)));

  const reattributed: FindingReattribution[] = [];
  const result = findings.map((finding, index) => {
    const named = finding.file;
    if (named === null || !texts.get(named)?.bothSides) return finding;
    const spans = quotedSpans(finding.description);
    if (spans.length === 0) return finding;
    if (spans.some((span) => namedHolds(named, span))) return finding;

    const others = [...texts.keys()].filter((filename) => filename !== named);
    const found: string[] = [];
    let nowhere = 0;
    let destination: string | undefined;
    for (const span of spans) {
      const holders = others.filter((filename) => holds(filename, span));
      if (holders.length === 0) {
        nowhere++;
        continue;
      }
      if (holders.length > 1) return finding;
      if (destination !== undefined && destination !== holders[0]) return finding;
      destination = holders[0];
      found.push(span);
    }
    if (destination === undefined) return finding;
    const strong = found.length >= 2 || [...found[0]].length >= STRONG_QUOTED_SPAN;
    if (!strong) return finding;
    if (nowhere > 1 || (nowhere === 1 && found.length < 2)) return finding;

    reattributed.push({ index, from: named, to: destination });
    return { ...finding, file: destination, location: null };
  });
  return { findings: result, reattributed };
}

/** Render a finding for the human-readable review comment. */
export function findingToDisplayString(finding: ReviewFinding): string {
  const tag = `**[${finding.severity} · ${finding.category}]**`;
  const where = [finding.file, finding.location].filter(Boolean).join(' — ');
  const suggestion = finding.suggestion ? ` → ${finding.suggestion}` : '';
  return where
    ? `${tag} ${where}: ${finding.description}${suggestion}`
    : `${tag} ${finding.description}${suggestion}`;
}

// ============================================================================
// RECOMMENDATION RUBRIC
// ============================================================================

export interface RecommendationInput {
  verdict: 'PASS' | 'WARN' | 'FAIL';
  scores: { accuracy: number; fluency: number; terminology: number; formatting: number };
  diffChecks: {
    scopeCorrect: boolean;
    positionCorrect: boolean;
    structurePreserved: boolean;
    headingMapCorrect: boolean;
  };
  /**
   * Provenance of each diff check (#148). A check absent from this map — or an
   * absent map entirely — gates as a check, the same reading `ReviewVerdictV2`
   * documents for a block with no provenance: absence must never downgrade a
   * check to advisory, which would be fail-open. A model-asserted check gates
   * through its `diff-check` finding and through a reason of its own
   * (`MODEL_ASSERTED_CHECK_FAILED`, #477), never as `diff check failed`.
   */
  diffCheckSources?: Partial<Record<DiffCheckName, DiffCheckSource>>;
  syntaxErrorCount: number;
  /** The reply's `syntaxErrors` was not an array, so `syntaxErrorCount` proves nothing. */
  syntaxErrorsMalformed: boolean;
  /** Every finding, before the published list is capped: a cut one still gates. */
  findings: ReviewFinding[];
  findingsMalformed: boolean;
  /** Source content could not be fetched: the comparison was against nothing. */
  sourceContentMissing?: boolean;
  /**
   * Reviewed files whose source side is absent (a 404) while others were
   * compared (#261): that part of the review compared against nothing.
   */
  sourceContentMissingFiles?: string[];
  /** `max-suggestions: 0` asked the model for no findings, so an empty list proves nothing. */
  findingsSuppressed?: boolean;
  /**
   * The diff evaluation returned no parseable verdict (#284), so the
   * model-judged checks were never judged. Gates by a reason of its own: the
   * `diff-check` findings that also record it can be capped out of the
   * published list by twenty model findings, and the model-sourced booleans
   * are skipped above.
   */
  diffEvaluationUnparseable?: boolean;
}

/**
 * Categorical routing recommendation — rubric logic, not the blended score
 * (#103 Decision 1: a weighted overall can average away a meaning inversion).
 *
 * `auto-merge` requires ALL of: verdict PASS, zero syntax errors, all four
 * diff checks passing, well-formed `syntaxErrors` and findings payloads, zero
 * blocker/major findings, zero minor findings in gating categories
 * (accuracy/terminology/other), and every criterion at or above its
 * provisional floor. `nit` findings never gate. Anything else — including
 * anything malformed — is `editor`, with the reasons recorded for shadow-mode
 * calibration.
 */
export function computeRecommendation(input: RecommendationInput): {
  recommendation: 'auto-merge' | 'editor';
  reasons: string[];
} {
  const reasons: string[] = [];

  if (input.verdict !== 'PASS') {
    reasons.push(`verdict ${input.verdict} (auto-merge requires PASS)`);
  }
  if (input.syntaxErrorCount > 0) {
    reasons.push(`${input.syntaxErrorCount} syntax error(s)`);
  }
  if (input.syntaxErrorsMalformed) {
    reasons.push('syntaxErrors payload missing or malformed (fail-closed)');
  }
  // Three hazards here, all fail-open if handled loosely.
  //
  // Strict identity, not truthiness: a check read off model JSON can be a
  // quoted "false", which is a truthy string, so `!passed` would admit it.
  //
  // A fixed list of names, not `Object.entries(input.diffChecks)`: that
  // enumerates the object's own keys, so `{}` — or any object missing a key —
  // never enters the loop and reports no failures at all. Absent must gate.
  //
  // And only DETERMINISTIC checks gate here (#148). A model-asserted check is
  // an opinion, and one hallucinated boolean routed a correct PR to `editor` on
  // the second organic production PR under verdict v2. Such a check still gates
  // — through a `diff-check` finding, which is a gating category — so routing is
  // unchanged and fail-closed, but it is no longer recorded in the same field
  // Stage 4 will treat as ground truth. Unknown provenance counts as
  // deterministic: that is the branch that gates.
  for (const check of DIFF_CHECK_NAMES) {
    if (input.diffCheckSources?.[check] === 'model') continue;
    if (input.diffChecks?.[check] !== true) reasons.push(`diff check failed: ${check}`);
  }
  // A model-asserted check that reported failure gates by a reason of its own
  // too (#477). Its `diff-check` finding is `minor`, so twenty other minor
  // findings could cap it out of `findings` and leave nothing to gate. The
  // reason is worded apart from the deterministic one above, so the #148 split
  // between opinion and fact survives in the reasons. Not added when the diff
  // evaluation did not parse: nothing was judged, and that has its own reason.
  if (!input.diffEvaluationUnparseable) {
    for (const check of DIFF_CHECK_NAMES) {
      if (input.diffCheckSources?.[check] !== 'model') continue;
      if (input.diffChecks?.[check] !== true) {
        reasons.push(`${MODEL_ASSERTED_CHECK_FAILED}: ${check}`);
      }
    }
  }
  if (input.diffEvaluationUnparseable) {
    reasons.push(
      `${DIFF_EVALUATION_UNPARSEABLE} — scopeCorrect and positionCorrect were not judged`
    );
  }
  if (input.findingsMalformed) {
    reasons.push('findings payload missing or malformed (fail-closed)');
  }
  if (input.sourceContentMissing) {
    reasons.push('source content could not be fetched — the review compared against nothing');
  } else if (input.sourceContentMissingFiles && input.sourceContentMissingFiles.length > 0) {
    const files = input.sourceContentMissingFiles;
    reasons.push(
      `source content could not be fetched for ${files.join(', ')} — the review compared ` +
        `${files.length === 1 ? 'that file' : 'those files'} against nothing`
    );
  }
  if (input.findingsSuppressed) {
    reasons.push(
      'findings suppressed by max-suggestions=0 — the findings half of the gate is blind'
    );
  }

  const blockers = input.findings.filter((f) => f.severity === 'blocker').length;
  const majors = input.findings.filter((f) => f.severity === 'major').length;
  const gatingMinors = input.findings.filter(
    (f) => f.severity === 'minor' && GATING_CATEGORIES.includes(f.category)
  ).length;
  if (blockers > 0) reasons.push(`${blockers} blocker finding(s)`);
  if (majors > 0) reasons.push(`${majors} major finding(s)`);
  if (gatingMinors > 0) {
    reasons.push(
      `${gatingMinors} minor finding(s) in gating categories (${GATING_CATEGORIES.join('/')})`
    );
  }

  // Bounded on both sides. A response on a 0-100 scale (accuracy: 85) clears
  // every floor while meaning nothing of the sort, so an out-of-range score is
  // a scale error and gates rather than passing.
  // `input.scores` is read defensively rather than indexed directly: a null or
  // non-object value threw a TypeError out of the gate. Throwing is not the
  // same as gating — a caller that catches must not be able to interpret the
  // failure as anything but `editor`, so an unusable score set gates here.
  const scores: Record<string, unknown> = isPlainObject(input.scores) ? input.scores : {};
  for (const [criterion, floor] of Object.entries(CRITERION_FLOORS)) {
    const score = scores[criterion];
    if (typeof score !== 'number' || !Number.isFinite(score)) {
      reasons.push(`${criterion} score missing or non-numeric`);
    } else if (!(score >= floor)) {
      reasons.push(`${criterion} ${score} below floor ${floor}`);
    } else if (!(score <= MAX_CRITERION_SCORE)) {
      reasons.push(`${criterion} ${score} above the ${MAX_CRITERION_SCORE}-point scale`);
    }
  }

  return { recommendation: reasons.length === 0 ? 'auto-merge' : 'editor', reasons };
}

// ============================================================================
// BLOCK SERIALISATION
// ============================================================================

/**
 * Neutralise HTML-comment openings in model-authored prose before it is
 * rendered into the review comment body.
 *
 * The reviewer summarises lecture content an attacker may control, and its
 * summaries, strengths and finding descriptions are rendered verbatim into the
 * comment. Without this, crafted content could induce the model to emit a
 * literal `<!-- translation-review-verdict … -->` block inside a description;
 * that forged block lands *earlier* in the body than the real one, and a
 * consumer parsing the comment would read the attacker's verdict —
 * `recommendation: "auto-merge"` against a SHA of their choosing — instead of
 * the engine's. Escaping the opening `<` to `&lt;` makes the sequence render
 * as literal text and, decisively, leaves the raw body with no verdict marker
 * the engine did not itself write.
 *
 * Applies to the prose only. The JSON payload keeps the original text: `<!--`
 * is inert inside a JSON string value, and `buildVerdictBlock` separately
 * escapes the sequences that could close the block early.
 */
export function sanitizeCommentText(text: string): string {
  return text.replace(/<!--/g, '&lt;!--');
}

/**
 * Serialise the verdict into its HTML-comment block.
 *
 * Model-authored text can contain `-->` (or the HTML5 `--!>` variant), which
 * would terminate the comment early and dump raw JSON into the rendered
 * review. Those sequences can only occur inside JSON string values, so they
 * are re-escaped as `>` — the parsed data is unchanged.
 */
export function buildVerdictBlock(verdict: ReviewVerdictV2): string {
  const json = JSON.stringify(verdict, null, 2)
    .replace(/-->/g, '--\\u003e')
    .replace(/--!>/g, '--!\\u003e');
  return `<!-- ${REVIEW_VERDICT_MARKER}\n${json}\n-->`;
}

/**
 * Parse a verdict block out of a review comment body.
 *
 * Takes the **last** block in the body, never the first. `buildVerdictBlock`
 * appends the real verdict at the end of the comment, so any earlier block is
 * either a forgery smuggled through model-authored prose (see
 * `sanitizeCommentText`) or a stale fragment. Selecting the last one is
 * defence in depth: if sanitisation is ever bypassed, the engine's own block
 * still wins. A malformed last block returns undefined rather than falling
 * back to an earlier one — that fallback is exactly how a forgery would win.
 *
 * Returns undefined for a missing, unparseable, or wrong-shape block —
 * consumers must fail closed and treat that as an `editor` route.
 */
export function parseReviewVerdict(commentBody: string): ReviewVerdictV2 | undefined {
  const matches = [
    ...commentBody.matchAll(
      new RegExp(`<!-- ${REVIEW_VERDICT_MARKER}\\r?\\n([\\s\\S]*?)\\r?\\n-->`, 'g')
    ),
  ];
  if (matches.length === 0) return undefined;
  const match = matches[matches.length - 1];

  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;

  return isWellFormedVerdict(parsed) ? (parsed as ReviewVerdictV2) : undefined;
}

const isString = (v: unknown): boolean => typeof v === 'string';
const isNonEmptyString = (v: unknown): boolean => typeof v === 'string' && v !== '';
const isFiniteNumber = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const isNullableString = (v: unknown): boolean => v === null || typeof v === 'string';

/**
 * Whether a parsed payload is a structurally complete verdict.
 *
 * Every required field is checked for presence *and* type, not just the few
 * the routing decision reads. Two failures motivate the completeness: a block
 * carrying only the routing fields parses, and then a consumer reading
 * `scores.overall` throws on `undefined`; and an unchecked `autoMergeMode`
 * can arrive as `"active"` — outside the declared union — which a downstream
 * router could act on. A partially-valid block is a wrong-shape block, and the
 * contract promises those are rejected.
 */
function isWellFormedVerdict(parsed: unknown): boolean {
  if (!isPlainObject(parsed)) return false;
  const b = parsed;

  if (b.schemaVersion !== REVIEW_VERDICT_SCHEMA_VERSION) return false;
  if (!['PASS', 'WARN', 'FAIL'].includes(b.verdict as string)) return false;
  if (!['auto-merge', 'editor'].includes(b.recommendation as string)) return false;
  if (!['off', 'shadow'].includes(b.autoMergeMode as string)) return false;
  if (b.wouldAutoMerge !== undefined && typeof b.wouldAutoMerge !== 'boolean') return false;

  if (!isNonEmptyString(b.reviewedHeadSha)) return false;
  if (!isString(b.engineVersion) || !isString(b.reviewerModel)) return false;
  // Optional like wouldAutoMerge/diffCheckSources: absent is fine, present
  // but malformed is a wrong-shape block.
  if (b.engineRef !== undefined && !isNonEmptyString(b.engineRef)) return false;
  if (!isString(b.targetBaseSha) || !isString(b.sourceRepo) || !isString(b.timestamp)) return false;
  if (!isFiniteNumber(b.prNumber) || !isFiniteNumber(b.syntaxErrorCount)) return false;

  if (!Array.isArray(b.recommendationReasons) || !b.recommendationReasons.every(isString)) {
    return false;
  }

  const scores = b.scores;
  if (!isPlainObject(scores)) return false;
  for (const key of [
    'accuracy',
    'fluency',
    'terminology',
    'formatting',
    'translation',
    'diff',
    'overall',
  ]) {
    if (!isFiniteNumber(scores[key])) return false;
  }

  const diffChecks = b.diffChecks;
  if (!isPlainObject(diffChecks)) return false;
  for (const key of DIFF_CHECK_NAMES) {
    if (typeof diffChecks[key] !== 'boolean') return false;
  }

  // Provenance is optional — pre-v0.23.0 blocks have none, and absence reads as
  // "gate every check". Present but malformed is a different matter: a partial
  // or junk map would be read key-by-key, and a garbage value that is not
  // literally 'model' falls to the gating branch, so it cannot open the gate.
  // Reject it anyway rather than hand a consumer a field it cannot trust.
  if (b.diffCheckSources !== undefined) {
    const sources = b.diffCheckSources;
    if (!isPlainObject(sources)) return false;
    for (const key of DIFF_CHECK_NAMES) {
      if (sources[key] !== 'deterministic' && sources[key] !== 'model') return false;
    }
  }

  if (!Array.isArray(b.findings)) return false;
  for (const f of b.findings) {
    if (!isPlainObject(f)) return false;
    if (!SEVERITIES.includes(f.severity as FindingSeverity)) return false;
    if (!CATEGORIES.includes(f.category as FindingCategory)) return false;
    if (!isNullableString(f.file) || !isNullableString(f.location)) return false;
    if (!isString(f.description) || !isNullableString(f.suggestion)) return false;
  }

  return true;
}
