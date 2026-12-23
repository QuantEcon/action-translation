/**
 * Translation Reviewer for GitHub Action Review Mode
 *
 * Provides AI-powered quality assessment of translation PRs.
 * Adapted from tool-test-action-on-github/evaluate/src/evaluator.ts
 */

import * as core from '@actions/core';
import * as github from '@actions/github';
import Anthropic from '@anthropic-ai/sdk';
import { AuthenticationError, BadRequestError } from '@anthropic-ai/sdk';
import {
  TranslationQualityResult,
  DiffQualityResult,
  ReviewResult,
  ReviewFinding,
  ChangedSection,
  FileChange,
} from './types.js';
import { parseTranslationSyncMetadata, TranslationSyncMetadata } from './pr-creator.js';
import { REVIEW_TRIGGER_LABEL } from './contracts.js';
import { getLanguageConfig } from './language-config.js';
import { MystParser } from './parser.js';
import {
  runDeterministicDiffChecks,
  ReviewedFilePair,
  DiffCheckSource,
  DeterministicCheckResult,
} from './diff-checks.js';
import {
  DEFAULT_CLAUDE_MODEL,
  maxTokensFor,
  modelRequestParams,
  assertCompleteResponse,
  extractResponseText,
  isRetryableAnthropicError,
  ApiUsage,
  emptyApiUsage,
  addUsage,
} from './models.js';
import {
  ReviewVerdictV2,
  REVIEW_VERDICT_SCHEMA_VERSION,
  buildVerdictBlock,
  computeRecommendation,
  findingToDisplayString,
  getEngineVersion,
  getEngineRef,
  normalizeFindings,
  reattributeFindings,
  AttributionFile,
  sanitizeCommentText,
  sortAndCapFindings,
  truncateField,
  DiffCheckName,
  DIFF_CHECK_NAMES,
  DIFF_EVALUATION_UNPARSEABLE,
} from './review-verdict.js';

// Default model for review (can be overridden)
const DEFAULT_REVIEW_MODEL = DEFAULT_CLAUDE_MODEL;

/** Retry configuration for review API calls */
const REVIEW_RETRY_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 1000, // 1s, 2s, 4s with exponential backoff
};

/**
 * Hidden marker on the first line of every review comment this action posts.
 * Invisible on GitHub; lets later runs find their own comment without prose matching.
 */
export const REVIEW_COMMENT_MARKER = '<!-- action-translation-review -->';

/** Heading of review comments posted before the marker existed (v0.16.1 and earlier). */
const LEGACY_REVIEW_HEADING = /^#{2} .*Translation Quality Review/;

/** Attempts for the comment upsert; >1 only matters when a concurrent run deletes our target. */
const REVIEW_COMMENT_UPSERT_ATTEMPTS = 3;

/**
 * Structural type for items from `pulls.listFiles` — the @octokit majors that
 * arrived with @actions/github@8 no longer infer element types through
 * `paginate()`, so the fields the reviewer uses are pinned here explicitly.
 */
interface PrListFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  previous_filename?: string;
}

/** The four criteria a translation review must score, with their verdict weights. */
export const REVIEW_CRITERIA = [
  { key: 'accuracy', weight: 0.35 },
  { key: 'fluency', weight: 0.25 },
  { key: 'terminology', weight: 0.25 },
  { key: 'formatting', weight: 0.15 },
] as const;

export type CriterionScores = Record<(typeof REVIEW_CRITERIA)[number]['key'], number>;

/**
 * The PASS/WARN/FAIL rule, extracted pure (#163/F70) so the thresholds — and
 * the interaction where syntax errors hold a high-scoring review at WARN —
 * are testable outside reviewPR. The caller keeps its own rounding for the
 * published result field.
 */
export function computeVerdict(
  translationScore: number,
  diffScore: number,
  syntaxErrors: string[]
): { overallScore: number; verdict: 'PASS' | 'WARN' | 'FAIL' } {
  const overallScore = translationScore * 0.7 + diffScore * 0.3;
  let verdict: 'PASS' | 'WARN' | 'FAIL';
  if (overallScore >= 8 && syntaxErrors.length === 0) {
    verdict = 'PASS';
  } else if (overallScore >= 6) {
    verdict = 'WARN';
  } else {
    verdict = 'FAIL';
  }
  return { overallScore, verdict };
}

/**
 * Validate the criterion scores in a model review response (#102).
 *
 * A missing criterion previously flowed straight into the weighted sum —
 * `undefined * 0.15` → NaN → both verdict thresholds false → automatic FAIL
 * on a clean PR, rendered as "undefined/10" and "NaN/10". Scores must be
 * finite numbers; numeric strings ("9") are coerced as a mercy since the
 * model occasionally quotes values. Exported for testing.
 */
export function validateCriterionScores(result: Record<string, unknown>): {
  valid: boolean;
  missing: string[];
  scores?: CriterionScores;
} {
  const scores = {} as CriterionScores;
  const missing: string[] = [];

  for (const { key } of REVIEW_CRITERIA) {
    const raw = result[key];
    const value =
      typeof raw === 'number' ? raw : typeof raw === 'string' && raw !== '' ? Number(raw) : NaN;
    // Range-checked, not merely finite. A response on a 0-100 scale
    // (accuracy: 85) is finite, clears every floor, and means nothing of the
    // sort — a scale error must be rejected like a missing criterion.
    if (Number.isFinite(value) && value >= 0 && value <= 10) {
      scores[key] = value;
    } else {
      missing.push(key);
    }
  }

  return missing.length === 0 ? { valid: true, missing, scores } : { valid: false, missing };
}

/**
 * A free-text field of a model reply, as text. The prompt asks for a string,
 * but nothing holds the model to it, and a `summary` that came back as a list
 * threw in the comment builder after both review calls were paid for. Another
 * shape is shown as its JSON; an absent or empty one is the empty string.
 */
function replyText(value: unknown): string {
  if (!value) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Whether `body` is a review comment posted by this action.
 *
 * Both patterns are anchored at the start of the body: these comments get deleted as
 * duplicates, so matching a human's comment that quotes a review would destroy it.
 */
export function isActionReviewComment(body: string | undefined | null): boolean {
  if (!body) return false;
  if (body.startsWith(REVIEW_COMMENT_MARKER)) return true;
  return LEGACY_REVIEW_HEADING.test(body) && body.includes(REVIEW_TRIGGER_LABEL);
}

/** Whether an Octokit error is a 404 — the comment was already deleted by a concurrent run. */
function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { status?: number }).status === 404
  );
}

/**
 * A review call's retry budget ended on a reply that does not parse as the
 * verdict JSON (#284). Thrown by `callWithRetry` when its last attempt is a
 * parse failure. Earlier attempts may have failed to parse too, or may have
 * hit a retryable API error such as an overload, so this does not mean every
 * attempt was unparseable. API errors, refusals, truncation and an empty
 * response keep their own errors. `reviewPR` degrades on this error from
 * `evaluateDiff` alone; from `evaluateTranslation` it fails the run, as before.
 */
export class ReviewParseExhaustedError extends Error {
  readonly operation: string;
  readonly attempts: number;

  constructor(operation: string, attempts: number, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `${operation}: the retry budget of ${attempts} attempts ended on a reply that does not ` +
        `parse: ${detail}`,
      { cause }
    );
    this.name = 'ReviewParseExhaustedError';
    this.operation = operation;
    this.attempts = attempts;
  }
}

/**
 * A reply that came back complete but does not parse as the JSON verdict,
 * thrown only at the parse site in `callWithRetry`. Its message is the parse
 * error's own, and the parse error is its cause.
 */
class ReplyParseError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'ReplyParseError';
  }
}

/**
 * The diff result recorded when `evaluateDiff` returned no parseable verdict
 * (#284, ruled 2026-11-15 and 2026-11-25): every model-judged check false, and
 * one issue naming the failure with the fixed phrase. `structurePreserved` and
 * `headingMapCorrect` are false here too, but `reviewPR` replaces both with the
 * deterministic results, so they are reported as themselves.
 */
function unparseableDiffQuality(attempts: number): DiffQualityResult {
  const notJudged = `Not evaluated: ${DIFF_EVALUATION_UNPARSEABLE}.`;
  return {
    score: 0,
    scopeCorrect: false,
    positionCorrect: false,
    structurePreserved: false,
    headingMapCorrect: false,
    issues: [
      `${DIFF_EVALUATION_UNPARSEABLE}: the retry budget of ${attempts} attempts ended on a ` +
        `parse failure. The model-judged diff checks were not judged and are recorded as ` +
        `failed (#284).`,
    ],
    summary:
      `The ${DIFF_EVALUATION_UNPARSEABLE}: the retry budget of ${attempts} attempts ended on a ` +
      `parse failure, and the model-judged diff checks are recorded as failed.`,
    scopeDetails: notJudged,
    positionDetails: notJudged,
    structureDetails: notJudged,
  };
}

/** A contents response with no content for a non-empty file (see `decodeFileContent`). */
class FileContentOmittedError extends Error {
  constructor(side: 'source' | 'target', path: string, ref: string, size: number) {
    super(
      `Could not read ${side} ${path} @ ${ref.substring(0, 7)}: the contents API returned no ` +
        `content for this ${size}-byte file (GitHub omits the content of a file over 1 MB) — ` +
        `failing the review rather than reviewing the PR without this file`
    );
    this.name = 'FileContentOmittedError';
  }
}

/**
 * A source read that failed for a reason other than 404, named by file.
 *
 * Only a 404 means a source file is absent (D-2026-11-15-only-a-404-means-absent).
 * Anything else — a rate limit, a 5xx — used to read as absence: the file
 * dropped out of the review and the run could PASS having reviewed less than
 * the PR (#261). It now fails the run, so a rerun reviews the whole PR.
 */
function sourceReadError(path: string, ref: string, error: unknown): Error {
  // Already names the file, its ref and why.
  if (error instanceof FileContentOmittedError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new Error(
    `Could not read source ${path} @ ${ref.substring(0, 7)}: ${message} — ` +
      `failing the review rather than reviewing the PR without this file`,
    { cause: error }
  );
}

/**
 * Decode a contents-API file response, refusing one that came back without
 * its content. Above 1 MB GitHub returns the file with `content: ""` and its
 * real `size`; decoded as is, that is an empty document, so the file was
 * neither reviewed nor named and the PR could still record `auto-merge`. It
 * is not a 404 — the file exists — so it fails the run like any other failed
 * read, naming the file and its size. A genuinely empty file (`size` 0)
 * decodes to the empty string, as before.
 */
function decodeFileContent(
  data: { content: string; size?: number },
  side: 'source' | 'target',
  path: string,
  ref: string
): string {
  if (data.content === '' && typeof data.size === 'number' && data.size > 0) {
    throw new FileContentOmittedError(side, path, ref, data.size);
  }
  return Buffer.from(data.content, 'base64').toString('utf-8');
}

/**
 * Extract JSON from an LLM response string.
 * Tries multiple strategies: raw parse, markdown code block extraction, greedy regex.
 * Returns a non-null object (throws if the parsed value is not an object).
 */
export function parseJsonResponse(text: string): Record<string, unknown> {
  let parsed: unknown;

  // Strategy 1: Direct parse (response is pure JSON)
  try {
    parsed = JSON.parse(text);
  } catch {
    // Continue to next strategy
  }

  // Strategy 2: Extract from markdown code block (```json ... ``` or ``` ... ```)
  if (parsed === undefined) {
    const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (codeBlockMatch) {
      const content = codeBlockMatch[1].trim();
      try {
        parsed = JSON.parse(content);
      } catch {
        // Continue to next strategy
      }
    }
  }

  // Strategy 3: Greedy regex to find outermost JSON object
  if (parsed === undefined) {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsed = JSON.parse(jsonMatch[0]);
    }
  }

  if (parsed === undefined) {
    throw new Error('No JSON object found in response');
  }

  // Validate that the result is a non-null object (not a number, string, array, etc.)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Response JSON is not an object');
  }

  return parsed as Record<string, unknown>;
}

/**
 * Extract preamble (content before first heading) from a markdown document
 */
function extractPreamble(content: string): string {
  const lines = content.split('\n');
  const preambleLines: string[] = [];

  for (const line of lines) {
    if (line.match(/^#{1,6}\s+/)) {
      break;
    }
    preambleLines.push(line);
  }

  return preambleLines.join('\n').trim();
}

/**
 * Extract sections from a markdown document
 * Returns an array of {heading, content} in document order
 */
function extractSections(content: string): Array<{ heading: string; content: string }> {
  const sections: Array<{ heading: string; content: string }> = [];
  const lines = content.split('\n');

  let currentHeading = '';
  let currentContent: string[] = [];
  let inSection = false;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{2,6})\s+(.+)$/);
    if (headingMatch) {
      // Save previous section
      if (inSection && currentHeading) {
        sections.push({
          heading: currentHeading,
          content: currentContent.join('\n').trim(),
        });
      }
      currentHeading = line;
      currentContent = [];
      inSection = true;
    } else if (inSection) {
      currentContent.push(line);
    }
  }

  // Save last section
  if (inSection && currentHeading) {
    sections.push({
      heading: currentHeading,
      content: currentContent.join('\n').trim(),
    });
  }

  return sections;
}

/**
 * Generate a simple ID from heading text for matching.
 * Uses Unicode-aware matching to preserve non-Latin scripts.
 */
function headingToId(heading: string): string {
  return heading
    .replace(/^#{2,6}\s+/, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Matching keys for the sections of a before/after pair (#283).
 *
 * `headingToId` drops the heading level, so `## Exercises` and
 * `### Exercises` share an id, and so does a heading repeated at one level.
 * Keyed on the id alone, the later section overwrote the earlier in the
 * lookup map, and the earlier was compared against the other's content: an
 * unchanged section was reported as changed on every diff of the document.
 *
 * An id that occurs more than once on either side is keyed on level + id +
 * occurrence instead, so the nth such heading at a level matches the nth. An
 * id unique on both sides keeps the id alone as its key, so a document with
 * no such collision matches exactly as before, a heading whose level changed
 * included. `pairSections` then pairs what these keys leave over.
 */
function sectionMatchKeys(
  before: Array<{ heading: string }>,
  after: Array<{ heading: string }>
): { beforeKeys: string[]; afterKeys: string[] } {
  const count = (sections: Array<{ heading: string }>) => {
    const counts = new Map<string, number>();
    for (const s of sections) {
      const id = headingToId(s.heading);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  };
  const beforeCounts = count(before);
  const afterCounts = count(after);
  const collides = (id: string) =>
    (beforeCounts.get(id) ?? 0) > 1 || (afterCounts.get(id) ?? 0) > 1;

  const keysFor = (sections: Array<{ heading: string }>) => {
    const seen = new Map<string, number>();
    return sections.map((s) => {
      const id = headingToId(s.heading);
      if (!collides(id)) return id;
      const level = (s.heading.match(/^#+/) ?? [''])[0].length;
      const levelled = `${level}\u0000${id}`;
      const n = seen.get(levelled) ?? 0;
      seen.set(levelled, n + 1);
      // NUL cannot occur in an id, so a levelled key never equals a bare one.
      return `${levelled}\u0000${n}`;
    });
  };
  return { beforeKeys: keysFor(before), afterKeys: keysFor(after) };
}

/**
 * Pair each after-section with its before-section (#283): the index into
 * `before`, or `undefined` for a section with no counterpart (added).
 *
 * First by `sectionMatchKeys`. Then the sections left over on both sides that
 * share an id are paired in document order: with a colliding id the key
 * carries the level, so a level change would otherwise read as a deletion
 * plus an addition, where the same change on a unique heading reads as one
 * modification. Only colliding ids can be left over on both sides — a unique
 * id present on both matched in the first pass — so a document with no such
 * collision is paired exactly as by the keys alone.
 */
function pairSections(
  before: Array<{ heading: string }>,
  after: Array<{ heading: string }>
): Array<number | undefined> {
  const { beforeKeys, afterKeys } = sectionMatchKeys(before, after);
  const beforeIndexByKey = new Map(beforeKeys.map((key, j) => [key, j]));
  const afterToBefore = afterKeys.map((key) => beforeIndexByKey.get(key));

  const matched = new Set(afterToBefore.filter((j): j is number => j !== undefined));
  const leftoverById = new Map<string, number[]>();
  before.forEach((s, j) => {
    if (matched.has(j)) return;
    const id = headingToId(s.heading);
    leftoverById.set(id, [...(leftoverById.get(id) ?? []), j]);
  });
  after.forEach((s, i) => {
    if (afterToBefore[i] !== undefined) return;
    afterToBefore[i] = leftoverById.get(headingToId(s.heading))?.shift();
  });
  return afterToBefore;
}

/**
 * Identify changed sections by comparing before and after content
 */
export function identifyChangedSections(
  sourceBefore: string,
  sourceAfter: string,
  targetBefore: string,
  targetAfter: string
): ChangedSection[] {
  const changedSections: ChangedSection[] = [];

  // Handle empty documents
  if (!sourceAfter && !targetAfter) {
    return [{ heading: '(document deleted)', changeType: 'deleted' }];
  }

  if (!sourceBefore && !targetBefore) {
    const sections = extractSections(sourceAfter);
    if (sections.length === 0) {
      return [{ heading: '(new document)', changeType: 'added', englishContent: sourceAfter }];
    }
    return sections.map((s) => ({
      heading: s.heading,
      changeType: 'added' as const,
      englishContent: s.content,
    }));
  }

  // Check for pure rename (no content changes)
  const normalizeForComparison = (s: string) => s.replace(/\r\n/g, '\n').trim();
  if (
    normalizeForComparison(sourceBefore) === normalizeForComparison(sourceAfter) &&
    normalizeForComparison(targetBefore) === normalizeForComparison(targetAfter)
  ) {
    return [{ heading: '(no content changes - file renamed)', changeType: 'modified' as const }];
  }

  // Check preamble changes
  const sourcePreambleBefore = extractPreamble(sourceBefore);
  const sourcePreambleAfter = extractPreamble(sourceAfter);
  const targetPreambleBefore = extractPreamble(targetBefore);
  const targetPreambleAfter = extractPreamble(targetAfter);

  if (
    sourcePreambleBefore !== sourcePreambleAfter ||
    targetPreambleBefore !== targetPreambleAfter
  ) {
    changedSections.push({
      heading: '(preamble/frontmatter)',
      changeType: 'modified',
      englishContent: sourcePreambleAfter,
      translatedContent: targetPreambleAfter,
    });
  }

  // Extract sections
  const sourceBeforeSections = extractSections(sourceBefore);
  const sourceAfterSections = extractSections(sourceAfter);
  const targetAfterSections = extractSections(targetAfter);

  // Pair sections before and after (#283: not by the bare id, which collides
  // for headings that differ only by level or repeat)
  const afterToBefore = pairSections(sourceBeforeSections, sourceAfterSections);
  const pairedBefore = new Set(afterToBefore);

  // Check for added and modified sections
  for (let i = 0; i < sourceAfterSections.length; i++) {
    const section = sourceAfterSections[i];
    const j = afterToBefore[i];
    const beforeSection = j === undefined ? undefined : sourceBeforeSections[j];
    const targetSection = targetAfterSections[i];

    if (!beforeSection) {
      changedSections.push({
        heading: section.heading,
        changeType: 'added',
        englishContent: section.content,
        translatedContent: targetSection?.content,
      });
    } else if (
      beforeSection.content !== section.content ||
      beforeSection.heading !== section.heading
    ) {
      changedSections.push({
        heading: section.heading,
        changeType: 'modified',
        englishContent: section.content,
        translatedContent: targetSection?.content,
      });
    }
  }

  // Check for deleted sections
  for (let i = 0; i < sourceBeforeSections.length; i++) {
    const section = sourceBeforeSections[i];
    if (!pairedBefore.has(i)) {
      changedSections.push({
        heading: section.heading,
        changeType: 'deleted',
      });
    }
  }

  return changedSections;
}

/**
 * Translation Reviewer class
 * Evaluates translation quality and posts review comments on PRs
 */
export class TranslationReviewer {
  private anthropic: Anthropic;
  private octokit: ReturnType<typeof github.getOctokit>;
  private model: string;
  private maxSuggestions: number;
  /** Section parsing for the deterministic diff checks (#148). */
  private parser: MystParser;
  // Counted at the chokepoint so retried/discarded attempts are included (#164/F53).
  private usage: ApiUsage = emptyApiUsage();

  constructor(
    anthropicApiKey: string,
    githubToken: string,
    model: string = DEFAULT_REVIEW_MODEL,
    maxSuggestions: number = 5
  ) {
    // maxRetries: 0 — callWithRetry owns the whole retry budget (#164).
    this.anthropic = new Anthropic({ apiKey: anthropicApiKey, maxRetries: 0 });
    this.octokit = github.getOctokit(githubToken);
    this.model = model;
    this.maxSuggestions = maxSuggestions;
    this.parser = new MystParser();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Total API usage this instance has accumulated, retries included. */
  getUsage(): ApiUsage {
    return { ...this.usage };
  }

  /**
   * Call Claude API with retry logic and exponential backoff.
   * Retries on transient API errors and parse failures.
   */
  private async callWithRetry(
    prompt: string,
    maxTokens: number,
    operationName: string
  ): Promise<Record<string, unknown>> {
    const { maxRetries, baseDelayMs } = REVIEW_RETRY_CONFIG;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const stream = this.anthropic.messages.stream({
          model: this.model,
          max_tokens: maxTokens,
          ...modelRequestParams(this.model, 'review'),
          messages: [{ role: 'user', content: prompt }],
        });
        const response = await stream.finalMessage();
        addUsage(this.usage, response.usage);

        // Only an end_turn is a verdict. A max_tokens stop means the JSON was
        // cut off, and a refusal or any other stop reason is no verdict at all.
        // None of them is retried below: a rerun at the same cap cannot fit,
        // and a refusal is not transient.
        assertCompleteResponse(response, operationName, maxTokens);

        // Every text block (a thinking block can come first). No text is an
        // error, deliberately not a parse failure, so it is not retried.
        const text = extractResponseText(response);
        if (!text.trim()) {
          throw new Error(`${operationName}: response contained no text`);
        }

        // A parse failure is marked here, at the parse of a reply that came
        // back, so that no other error (a transport rejecting with a raw
        // SyntaxError, say) is taken for one and turned into a degraded review.
        try {
          return parseJsonResponse(text);
        } catch (parseError) {
          throw new ReplyParseError(parseError);
        }
      } catch (error) {
        // Don't retry on non-transient API errors
        if (error instanceof AuthenticationError || error instanceof BadRequestError) {
          throw error;
        }

        // Retry on transient API errors or parse failures. The shared
        // predicate carries the overloaded_error branch this hand-copy
        // lacked — an overload on either streamed review call aborted the
        // whole review and re-paid both prompts (#164/F52).
        const isApiRetryable = isRetryableAnthropicError(error);
        const isParseFailure = error instanceof ReplyParseError;

        if ((!isApiRetryable && !isParseFailure) || attempt === maxRetries) {
          // Typed, so the caller can tell a spent parse budget from an API
          // failure (#284). The caller decides whether it is fatal.
          if (isParseFailure) {
            throw new ReviewParseExhaustedError(operationName, maxRetries, error.cause);
          }
          throw error;
        }

        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        core.info(
          `${operationName}: retryable error on attempt ${attempt}/${maxRetries}: ${error instanceof Error ? error.message : error}. Retrying in ${delay}ms...`
        );
        await this.sleep(delay);
      }
    }

    throw new Error('Unexpected: retry loop completed without result');
  }

  /**
   * Parse source PR number from translation PR body
   * Looks for: ### Source PR\n**[#123 - ...
   */
  private parseSourcePRNumber(prBody: string | null): number | null {
    if (!prBody) return null;

    // Match: ### Source PR\n**[#123
    // \r?\n: GitHub normalizes edited PR bodies to CRLF — a \n-only match
    // permanently breaks review mode for any PR whose body was edited.
    const match = prBody.match(/### Source PR\r?\n\*\*\[#(\d+)/);
    if (match) {
      return parseInt(match[1], 10);
    }
    return null;
  }

  /**
   * Get source PR diff (English before/after)
   *
   * `removed` names the files the source PR **deleted**, which is why the
   * `after` fetch is skipped for them below. Reporting it lets the caller tell
   * "there is no source content because the document was deleted on purpose"
   * from "the fetch failed" — two states the F40 guard could not distinguish,
   * so every deletion PR failed its review run (#210).
   *
   * A lecture the source PR moved out of `docsFolder` counts as deleted too:
   * sync deletes its translation as for a removal (#398), and GitHub lists
   * the move as `renamed`, under the new path.
   *
   * Fail-closed by construction: if listing the source PR throws, the catch
   * returns EMPTY maps and an EMPTY `removed` set, so no file is excused and
   * absent source content stays fatal. Absence of evidence is never read as
   * evidence of deletion.
   *
   * That catch covers the listing only (#261). A per-file read that fails with
   * anything but a 404 throws, naming the file: inside the old catch-all it
   * returned partial maps, the file dropped out of the review, and the run
   * could PASS having reviewed less than the PR. A 404 leaves the file out of
   * the maps; the caller routes such a file to `editor` by name.
   */
  private async getSourceDiff(
    sourceOwner: string,
    sourceRepoName: string,
    sourcePrNumber: number,
    filenames: string[],
    docsFolder: string
  ): Promise<{ before: Map<string, string>; after: Map<string, string>; removed: Set<string> }> {
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    const removed = new Set<string>();

    let sourcePr: { base: { sha: string }; head: { sha: string } };
    let sourceFiles: PrListFile[];
    try {
      // Get source PR details
      ({ data: sourcePr } = await this.octokit.rest.pulls.get({
        owner: sourceOwner,
        repo: sourceRepoName,
        pull_number: sourcePrNumber,
      }));

      // Get files changed in source PR (paginate — PRs can touch >30 files)
      sourceFiles = await this.octokit.paginate(this.octokit.rest.pulls.listFiles, {
        owner: sourceOwner,
        repo: sourceRepoName,
        pull_number: sourcePrNumber,
      });
    } catch (error) {
      core.warning(`Could not fetch source PR #${sourcePrNumber}: ${error}`);
      return { before, after, removed };
    }

    for (const filename of filenames) {
      // Check if this file was changed in source PR
      const sourceFile = sourceFiles.find((f: PrListFile) => f.filename === filename);
      const movedOut = sourceFiles.some(
        (f: PrListFile) =>
          f.status === 'renamed' &&
          f.previous_filename === filename &&
          !f.filename.startsWith(docsFolder)
      );

      if (sourceFile?.status === 'removed' || (!sourceFile && movedOut)) {
        removed.add(filename);
      }

      // For renamed files, use previous filename for "before"
      const beforeFilename =
        sourceFile?.status === 'renamed' && sourceFile.previous_filename
          ? sourceFile.previous_filename
          : filename;

      // Get content BEFORE (from base ref)
      if (!sourceFile || sourceFile.status !== 'added') {
        try {
          const { data: beforeData } = await this.octokit.rest.repos.getContent({
            owner: sourceOwner,
            repo: sourceRepoName,
            path: beforeFilename,
            ref: sourcePr.base.sha,
          });
          if ('content' in beforeData) {
            before.set(
              filename,
              decodeFileContent(beforeData, 'source', beforeFilename, sourcePr.base.sha)
            );
          }
        } catch (error) {
          // A 404: the file didn't exist before. Anything else is a failed read.
          if (!isNotFoundError(error)) {
            throw sourceReadError(beforeFilename, sourcePr.base.sha, error);
          }
        }
      }

      // Get content AFTER (from head ref)
      if (!removed.has(filename)) {
        try {
          const { data: afterData } = await this.octokit.rest.repos.getContent({
            owner: sourceOwner,
            repo: sourceRepoName,
            path: filename,
            ref: sourcePr.head.sha,
          });
          if ('content' in afterData) {
            after.set(
              filename,
              decodeFileContent(afterData, 'source', filename, sourcePr.head.sha)
            );
          }
        } catch (error) {
          // A 404: the source has no such file at head, and the caller routes
          // it to `editor` by name. Anything else is a failed read.
          if (!isNotFoundError(error)) {
            throw sourceReadError(filename, sourcePr.head.sha, error);
          }
        }
      }
    }

    core.info(
      `✓ Fetched source PR #${sourcePrNumber} diff: ${after.size}/${filenames.length} file(s) at head`
    );

    return { before, after, removed };
  }

  /**
   * Get source content at a specific commit (for resync PRs, which have no
   * source PR). Returns the same shape as getSourceDiff with an empty
   * `before` map — a resync review compares the whole target against the
   * current source, not against a source-side diff.
   *
   * `removed` is always empty: a commit is a state, not a diff, so there is no
   * "this file was deleted by the change under review" to read off it. Absent
   * source content on the resync path therefore stays fatal, exactly as before
   * (#210 is a sync-path fix).
   *
   * A read that fails with anything but a 404 throws, naming the file (#261).
   */
  private async getSourceAtCommit(
    sourceOwner: string,
    sourceRepoName: string,
    commitSha: string,
    filenames: string[]
  ): Promise<{ before: Map<string, string>; after: Map<string, string>; removed: Set<string> }> {
    const before = new Map<string, string>();
    const after = new Map<string, string>();

    for (const filename of filenames) {
      try {
        const { data } = await this.octokit.rest.repos.getContent({
          owner: sourceOwner,
          repo: sourceRepoName,
          path: filename,
          ref: commitSha,
        });
        if ('content' in data) {
          after.set(filename, decodeFileContent(data, 'source', filename, commitSha));
        }
      } catch (error) {
        // Only a 404 means the source has no such file (#261); the caller
        // routes it to `editor` by name. Anything else fails the run.
        if (!isNotFoundError(error)) throw sourceReadError(filename, commitSha, error);
        core.warning(`Source ${filename} not found @ ${commitSha.substring(0, 7)}`);
      }
    }

    core.info(
      `✓ Fetched source @ ${commitSha.substring(0, 7)} for ${after.size}/${filenames.length} file(s)`
    );
    return { before, after, removed: new Set<string>() };
  }

  /**
   * Review a translation PR
   */
  async reviewPR(
    prNumber: number,
    sourceRepo: string,
    targetOwner: string,
    targetRepo: string,
    docsFolder: string,
    glossaryTerms?: string,
    targetLanguage?: string,
    autoMergeMode: 'off' | 'shadow' = 'off'
  ): Promise<ReviewResult> {
    core.info(`Starting review of PR #${prNumber}...`);

    // Get PR details
    const { data: pr } = await this.octokit.rest.pulls.get({
      owner: targetOwner,
      repo: targetRepo,
      pull_number: prNumber,
    });

    // Get changed files in the PR (paginate — PRs can touch >30 files)
    const files: PrListFile[] = await this.octokit.paginate(this.octokit.rest.pulls.listFiles, {
      owner: targetOwner,
      repo: targetRepo,
      pull_number: prNumber,
    });

    // Filter for markdown files in docs folder
    const markdownFiles = files.filter(
      (f: PrListFile) => f.filename.startsWith(docsFolder) && f.filename.endsWith('.md')
    );

    if (markdownFiles.length === 0) {
      core.info('No markdown files to review');
      const emptyResult: ReviewResult = {
        prNumber,
        timestamp: new Date().toISOString(),
        translationQuality: {
          score: 10,
          accuracy: 10,
          fluency: 10,
          terminology: 10,
          formatting: 10,
          syntaxErrors: [],
          syntaxErrorsMalformed: false,
          findings: [],
          findingsMalformed: false,
          issues: [],
          strengths: ['No markdown files to review'],
          summary: 'No markdown files changed in this PR.',
        },
        diffQuality: {
          score: 10,
          scopeCorrect: true,
          positionCorrect: true,
          structurePreserved: true,
          headingMapCorrect: true,
          issues: [],
          summary: 'No changes to evaluate.',
          scopeDetails: 'No markdown files changed.',
          positionDetails: 'N/A',
          structureDetails: 'N/A',
        },
        overallScore: 10,
        verdict: 'PASS',
        // Fail-closed: with nothing reviewed there is nothing to gate on.
        recommendation: 'editor',
        recommendationReasons: ['no markdown files reviewed — nothing to gate'],
        autoMergeMode,
        ...(autoMergeMode === 'shadow' ? { wouldAutoMerge: false } : {}),
        reviewedHeadSha: pr.head.sha,
        reviewComment: 'No markdown files to review in this PR.',
      };
      return emptyResult;
    }

    // Get content for evaluation
    const [sourceOwner, sourceRepoName] = sourceRepo.split('/');

    // Parse source PR number from translation PR body
    // Format: "### Source PR\n**[#123 - Title](url)**"
    // Always present for PRs created by sync mode. CLI forward resync PRs
    // have no source PR — they carry a translation-sync-metadata block with
    // mode "resync" and a source commit SHA instead (#104).
    const sourcePrNumber = this.parseSourcePRNumber(pr.body);
    let resyncMetadata: TranslationSyncMetadata | undefined;
    if (!sourcePrNumber) {
      const metadata = parseTranslationSyncMetadata(pr.body || '');
      if (metadata && !metadata.sourcePR && metadata.sourceCommitSha) {
        resyncMetadata = metadata;
        core.info(
          `No source PR reference — resync PR detected; reviewing against source @ ${metadata.sourceCommitSha.substring(0, 7)}`
        );
      } else {
        throw new Error(
          'Could not find source PR reference in translation PR body. ' +
            'This PR may not have been created by the translation action. ' +
            'Expected format: "### Source PR\\n**[#123..." ' +
            '(or a translation-sync-metadata block for resync PRs)'
        );
      }
    } else {
      core.info(`Found source PR reference: #${sourcePrNumber}`);
    }

    // Get filenames for fetching
    const filenames = markdownFiles.map((f) => f.filename);

    // Fetch source content (English before/after).
    // Sync PRs: from the source PR diff — accurate change detection.
    // Resync PRs: current source at the recorded commit; there is no
    // source-side "before" because the change under review is target-side.
    const {
      before: sourceBeforeMap,
      after: sourceAfterMap,
      removed: sourceRemoved,
    } = resyncMetadata
      ? await this.getSourceAtCommit(
          sourceOwner,
          sourceRepoName,
          resyncMetadata.sourceCommitSha,
          filenames
        )
      : await this.getSourceDiff(
          sourceOwner,
          sourceRepoName,
          sourcePrNumber as number,
          filenames,
          docsFolder
        );

    // Deletions are not reviewable, and pretending otherwise fails the run
    // (#210). A document the source PR deleted has no source content BY
    // DEFINITION — `getSourceDiff` skips its `after` fetch deliberately — so
    // feeding it to the content loop produced an empty `sourceEnglish` and
    // tripped the F40 guard, turning every routine deletion into a red run in
    // every language. Partition them out here and gate them deterministically
    // below instead of comparing them against nothing.
    //
    // Deliberately keyed on the SOURCE PR's status, not the target PR's: the
    // question is whether the source document was meant to disappear. Reading
    // the target's own status would let a translation PR excuse its own
    // unexplained deletion, which is the defect `unexpectedDeletionFindings`
    // catches further down.
    const deletedFiles = markdownFiles.filter((f) => sourceRemoved.has(f.filename));
    const reviewableFiles = markdownFiles.filter((f) => !sourceRemoved.has(f.filename));
    for (const file of deletedFiles) {
      core.info(
        `Skipping ${file.filename} — deleted in source PR #${sourcePrNumber}; there is no source content to review against`
      );
    }

    // Deletion-only PR: no content to compare, so skip both model calls and
    // report the deletion.
    //
    // This is not a rubber stamp — the deletion set is verified by the
    // partition itself. Reaching here means every markdown file in the
    // translation PR matches a file the source PR deleted; a target file
    // deleted WITHOUT a matching source deletion falls into `reviewableFiles`
    // instead and is flagged as a blocker on the normal path below.
    if (reviewableFiles.length === 0 && deletedFiles.length > 0) {
      return await this.reviewDeletionOnlyPR({
        prNumber,
        pr,
        sourceRepo,
        targetOwner,
        targetRepo,
        deletedFiles: deletedFiles.map((f) => f.filename),
        sourcePrNumber: sourcePrNumber as number,
        autoMergeMode,
      });
    }

    // What gets *reviewed*, as distinct from what the PR *did*. A skipped
    // deletion must not appear in the translation prompt's file list, the
    // abort message, or the `soleFile` attribution on findings — all three
    // report on files that were actually compared.
    //
    // `evaluateDiff` deliberately keeps the full `markdownFiles` list: its
    // argument is a change manifest (status/additions/deletions), not a list
    // of files under review, and a diff evaluator judging scope needs to know
    // the PR also removed a document.
    const reviewableFilenames = reviewableFiles.map((f) => f.filename);

    // Build content strings for evaluation
    let sourceEnglish = '';
    let targetTranslation = '';
    let sourceBefore = '';
    let targetBefore = '';
    const changedSections: ChangedSection[] = [];
    // Per-file pairs for the deterministic diff checks (#148). The evaluation
    // strings above are concatenations across files, which is fine for a prompt
    // but useless for structural comparison — parity and heading maps are
    // per-document properties.
    const filePairs = new Map<string, { source?: string; target?: string }>();
    // Each file's translation before the PR, for the finding attribution
    // check (#223): a finding may quote the text the PR replaced.
    const targetBeforeByFile = new Map<string, string>();

    // No catch-all around this body. There used to be one, and it was the
    // second half of #210: it wrapped the target fetch and the source fetch
    // together, so the 404 every deletion raises skipped the source fetch that
    // would have succeeded — emptying `sourceEnglish` and taking the run down
    // under a misleading "Error processing" line. Each fetch below now owns the
    // failures it can actually expect, and anything else propagates: a review
    // that silently lost a file's content is not a review.
    for (const file of reviewableFiles) {
      // Get target (translation) content - after changes.
      try {
        const { data: targetData } = await this.octokit.rest.repos.getContent({
          owner: targetOwner,
          repo: targetRepo,
          path: file.filename,
          ref: pr.head.sha,
        });

        if ('content' in targetData) {
          // A file over 1 MB comes back with no content and fails the run,
          // naming it, rather than being reviewed as an empty document.
          const content = decodeFileContent(targetData, 'target', file.filename, pr.head.sha);
          targetTranslation += content + '\n\n';
          filePairs.set(file.filename, { ...filePairs.get(file.filename), target: content });
        }
      } catch (error) {
        // Only a 404 is expected here — the file is genuinely absent at head
        // because the PR removed it. Every other failure (rate limit, 5xx,
        // permissions) is infrastructure, and swallowing it would leave this
        // file's target content empty while its source content loaded fine:
        // the review would then compare a real document against nothing and
        // report an API blip as a catastrophic translation defect. That is the
        // F40 case with the sides swapped, so it fails the run instead
        // (#160 — failure is not optional).
        if (!isNotFoundError(error)) throw error;
        core.warning(
          `Target content not found for ${file.filename} @ ${pr.head.sha.substring(0, 7)}` +
            (file.status === 'removed'
              ? ' — the translation PR removes this file, and it was not matched to a deletion in the source PR'
              : '')
        );
      }

      // Get target content before changes (base branch)
      try {
        const { data: targetBeforeData } = await this.octokit.rest.repos.getContent({
          owner: targetOwner,
          repo: targetRepo,
          path: file.filename,
          ref: pr.base.sha,
        });
        if ('content' in targetBeforeData) {
          const content = decodeFileContent(targetBeforeData, 'target', file.filename, pr.base.sha);
          targetBefore += content + '\n\n';
          targetBeforeByFile.set(file.filename, content);
        }
      } catch (error) {
        // A 404 means the file is new in the target — a normal state, and the
        // "before" side is legitimately empty. Anything else is infrastructure.
        if (!isNotFoundError(error)) throw error;
      }

      // Get source (English) content from source PR diff
      if (sourceAfterMap.has(file.filename)) {
        const content = sourceAfterMap.get(file.filename) as string;
        sourceEnglish += content + '\n\n';
        filePairs.set(file.filename, { ...filePairs.get(file.filename), source: content });
      } else {
        core.warning(
          `Source content not found for ${file.filename} in ${
            resyncMetadata
              ? `source @ ${resyncMetadata.sourceCommitSha.substring(0, 7)}`
              : `source PR #${sourcePrNumber}`
          }`
        );
      }

      // Get source content before from source PR diff
      if (sourceBeforeMap.has(file.filename)) {
        sourceBefore += sourceBeforeMap.get(file.filename) + '\n\n';
      }
      // Note: sourceBefore may be empty for new files, which is correct
    }

    // Identify changed sections.
    // A resync PR realigns the whole document, so scoping suggestions to a
    // source-side diff (which doesn't exist) would be wrong — review it all.
    if (resyncMetadata) {
      changedSections.push({
        heading: '(whole-file resync — the entire document was re-aligned to the current source)',
        changeType: 'modified',
      });
    } else {
      const detectedChanges = identifyChangedSections(
        sourceBefore,
        sourceEnglish,
        targetBefore,
        targetTranslation
      );
      changedSections.push(...detectedChanges);
    }

    // A review against no source is a comparison against nothing — refuse
    // BEFORE paying for two model calls (#163/F40). The verdict-stage
    // sourceContentMissing gate routed this case to `editor`, but only after
    // both evaluations ran and a "✅ PASS" header could still top the comment.
    //
    // Still fatal, and deliberately so: the one benign cause of empty source
    // content — a document deleted on purpose — was carved out above, where
    // the source PR's own diff says the deletion was intended (#210). What
    // reaches here is a file that should exist and could not be fetched, which
    // is exactly the F40 case.
    if (sourceEnglish.trim() === '') {
      throw new Error(
        `Review aborted: no source content could be fetched for ${reviewableFilenames.join(', ')} — nothing to review against`
      );
    }

    // Evaluate translation quality
    const evaluatedQuality = await this.evaluateTranslation(
      sourceEnglish,
      targetTranslation,
      changedSections,
      reviewableFilenames,
      glossaryTerms,
      targetLanguage
    );
    // A finding whose quotes are all in one other file of a multi-file PR,
    // and none in its own, is moved to that file (#223). The findings the
    // reviewer is asked for are unchanged; only their file is checked.
    const translationQuality = this.attributeFindings(
      evaluatedQuality,
      reviewableFilenames,
      [...filePairs.entries()].map(([filename, pair]) => ({
        filename,
        sources: [pair.source, sourceBeforeMap.get(filename)].filter(
          (text): text is string => text !== undefined
        ),
        targets: [pair.target, targetBeforeByFile.get(filename)].filter(
          (text): text is string => text !== undefined
        ),
      }))
    );

    // Evaluate diff quality. For resync PRs the source has no before/after —
    // pass the current source as both and tell the evaluator large target
    // diffs are expected.
    //
    // An unparseable reply on every attempt degrades instead of failing the
    // run (#284): the translation evaluation is already paid for, and a run
    // with no verdict block reads like a review that has not run yet. Only
    // the spent parse budget is caught, and only here — an API error, a
    // refusal or a truncation still fails the run, and so does an
    // unparseable `evaluateTranslation`.
    let diffQuality: DiffQualityResult;
    let diffUnparseable = false;
    try {
      diffQuality = await this.evaluateDiff(
        resyncMetadata ? sourceEnglish : sourceBefore,
        sourceEnglish,
        targetBefore,
        targetTranslation,
        markdownFiles.map((f) => ({
          filename: f.filename,
          status: f.status as 'added' | 'modified' | 'removed' | 'renamed',
          additions: f.additions,
          deletions: f.deletions,
        })),
        resyncMetadata !== undefined
      );
    } catch (error) {
      if (!(error instanceof ReviewParseExhaustedError)) throw error;
      core.warning(
        `evaluateDiff: ${DIFF_EVALUATION_UNPARSEABLE} (${error.message}) — scopeCorrect and positionCorrect are recorded as failed and the ` +
          `PR routes to editor; the deterministic diff checks still run (#284)`
      );
      diffUnparseable = true;
      diffQuality = unparseableDiffQuality(error.attempts);
    }

    // Deterministic diff checks (#148). `structurePreserved` and
    // `headingMapCorrect` are recomputed from ground truth the engine already
    // holds, replacing the model's opinion; `scopeCorrect` and `positionCorrect`
    // remain model-asserted and are tagged as such, so a hallucinated boolean is
    // no longer indistinguishable from a measured one in the shadow data.
    //
    // Runs BEFORE the score: the diff score is defined as (passed checks ÷ 4) ×
    // 10 over the checks the block publishes, so deriving it from the model's
    // originals would publish `diff: 10` beside a `false` boolean and — because
    // `overallScore` feeds the PASS/WARN/FAIL threshold — let a deterministic
    // structural failure leave the verdict completely untouched.
    const reviewedPairs: ReviewedFilePair[] = [...filePairs.entries()]
      .filter(([, v]) => v.source !== undefined && v.target !== undefined)
      .map(([filename, v]) => ({
        filename,
        source: v.source as string,
        target: v.target as string,
      }));
    const deterministic = await runDeterministicDiffChecks(
      this.parser,
      reviewedPairs,
      targetLanguage
    );

    const diffChecks = {
      scopeCorrect: diffQuality.scopeCorrect,
      positionCorrect: diffQuality.positionCorrect,
      structurePreserved: deterministic.structurePreserved.passed,
      headingMapCorrect: deterministic.headingMapCorrect.passed,
    };
    const diffCheckSources: Record<DiffCheckName, DiffCheckSource> = {
      scopeCorrect: 'model',
      positionCorrect: 'model',
      structurePreserved: 'deterministic',
      headingMapCorrect: 'deterministic',
    };
    for (const [name, result] of Object.entries(deterministic)) {
      if (result && !result.passed) {
        core.warning(`Deterministic diff check failed — ${name}: ${result.details.join('; ')}`);
      }
    }

    const diffScore =
      Math.round(
        (Object.values(diffChecks).filter(Boolean).length / DIFF_CHECK_NAMES.length) * 10 * 10
      ) / 10;

    // One diff-quality object from here on, carrying the merged checks and the
    // score derived from them. `evaluateDiff` scored the model's own four
    // booleans, so leaving its result in place would publish a `diff-score`
    // action output and a review-comment score that contradict the verdict
    // block sitting in the same comment.
    const mergedDiffQuality: DiffQualityResult = {
      ...diffQuality,
      ...diffChecks,
      score: diffScore,
    };

    // Calculate overall score and verdict
    const { overallScore, verdict } = computeVerdict(
      translationQuality.score,
      diffScore,
      translationQuality.syntaxErrors
    );

    // Verdict v2 (#103, #66): unify every issue class into one findings array,
    // then compute the categorical routing recommendation.
    //
    // Severity assignment differs by source, deliberately:
    //   - model findings carry their own rated severity;
    //   - syntax errors are blockers (the prompt calls them CRITICAL, and
    //     `syntaxErrorCount` gates independently);
    //   - diff-quality issues are recorded at `minor`/`structure`, which does
    //     NOT gate. `evaluateDiff` returns free prose with no severity concept,
    //     and harness runs showed it emits narration and self-correction
    //     ("wait, checking again…", "this matches the new schema, so it's
    //     fine, but…") alongside real observations. Promoting that to `major`
    //     made it an absolute gate, which both buried the real signal and
    //     would poison the shadow-phase calibration data with false negatives.
    //     The authoritative diff signal is the four `diffChecks` booleans,
    //     which gate absolutely; these strings are their explanation.
    const soleFile = reviewableFilenames.length === 1 ? reviewableFilenames[0] : null;
    const syntaxFindings: ReviewFinding[] = translationQuality.syntaxErrors.map((e) => ({
      severity: 'blocker',
      category: 'syntax',
      file: soleFile,
      location: null,
      description: truncateField(e),
      suggestion: null,
    }));
    const diffFindings: ReviewFinding[] = mergedDiffQuality.issues.map((i) => ({
      severity: 'minor',
      category: 'structure',
      file: soleFile,
      location: null,
      description: truncateField(i),
      suggestion: null,
    }));
    // A target file removed with NO matching source deletion: the translation
    // dropped a document the source still has (#210). Everything the source PR
    // did delete was partitioned out above, so a `removed` status surviving
    // into `reviewableFiles` is unexplained by definition. Deterministic, so it
    // gates as a blocker rather than joining the advisory `structure` pile.
    // Sync path only — `sourceRemoved` is read off a diff, and a resync PR has
    // none, so there every deletion would look unexplained.
    const unexpectedDeletionFindings: ReviewFinding[] = resyncMetadata
      ? []
      : reviewableFiles
          .filter((f) => f.status === 'removed')
          .map((f) => ({
            severity: 'blocker' as const,
            category: 'structure' as const,
            file: f.filename,
            location: null,
            description: truncateField(
              `${f.filename} is deleted by this translation PR, but source PR #${sourcePrNumber} does not delete it. ` +
                `The translation would drop a document the source still has.`
            ),
            suggestion: null,
          }));
    // A model-asserted check that reports failure still routes to a human, but
    // as a `diff-check` finding rather than a boolean the gate treats as
    // measured fact. Demoting it out of the boolean field must not open the
    // gate it used to close — `diff-check` is a gating category.
    //
    // A check left unjudged because the diff evaluation never parsed (#284)
    // gates the same way, but says so with the fixed phrase: in calibration
    // data it must not read as the model reporting the check as failed.
    const modelCheckFindings: ReviewFinding[] = (['scopeCorrect', 'positionCorrect'] as const)
      .filter((name) => diffChecks[name] !== true)
      .map((name) => ({
        severity: 'minor' as const,
        category: 'diff-check' as const,
        file: soleFile,
        location: null,
        description: truncateField(
          diffUnparseable
            ? `${name}: ${DIFF_EVALUATION_UNPARSEABLE}, so this check was not judged and is ` +
                `recorded as failed. Not a model judgement and not a defect found in the ` +
                `translation — check the diff by hand (#284).`
            : `${name}: the reviewer reported this check as failed. This is a model judgement, not a ` +
                `deterministic check — verify against the source diff before treating it as a defect (#148).`
        ),
        suggestion: null,
      }));
    // Deterministic failures are recorded for visibility at minor/structure,
    // which does NOT gate — their boolean already gates, and double-gating
    // would double-count one failure in the shadow data.
    // `verbatimDirectives` is excluded here because it gates on its own as a
    // blocker below; every other deterministic result — including any added
    // later — is surfaced without this list needing to change.
    const deterministicFindings: ReviewFinding[] = Object.entries(deterministic)
      .filter(([name, result]) => name !== 'verbatimDirectives' && result !== undefined)
      .flatMap(([, result]) => (result as DeterministicCheckResult).details)
      .map((detail) => ({
        severity: 'minor' as const,
        category: 'structure' as const,
        file: soleFile,
        location: null,
        description: truncateField(detail),
        suggestion: null,
      }));

    // Verbatim-directive policy (ml): an exercise-family block that differs
    // from the source is a blocker in the gating `diff-check` category. It is
    // not one of the four published booleans, so the verdict schema is
    // unchanged; the finding alone routes the PR to the editor
    // (D-2026-09-03-ml-all-exercise-content-stays-english).
    const verbatimFindings: ReviewFinding[] = (deterministic.verbatimDirectives?.details ?? []).map(
      (detail) => ({
        severity: 'blocker' as const,
        category: 'diff-check' as const,
        file: soleFile,
        location: null,
        description: truncateField(
          `${detail} — this edition keeps every exercise, hint and solution block byte-identical to the English source.`
        ),
        suggestion: null,
      })
    );

    // The gate counts all of these; the block publishes them "worst first,
    // capped", as the contract says.
    const allFindings: ReviewFinding[] = [
      ...translationQuality.findings,
      ...syntaxFindings,
      ...diffFindings,
      ...unexpectedDeletionFindings,
      ...verbatimFindings,
      ...modelCheckFindings,
      ...deterministicFindings,
    ];
    // Defence in depth: the pre-flight abort above already refuses a review
    // with no source content at all, so this gate should never fire. That
    // must never reach auto-merge.
    const sourceContentMissing = sourceEnglish.trim() === '';
    if (sourceContentMissing) {
      core.warning(
        'No source content was fetched for any reviewed file — the verdict is not a real comparison and routes to editor'
      );
    }
    // A reviewed file whose source read was a 404 (#261): the rest of the PR
    // was compared, this file was compared against nothing. A non-404 read
    // fails the run before here; this is the genuine-absence residual, and it
    // routes to `editor` with the file named rather than vanishing from
    // `reviewedPairs` unremarked. A file this translation PR removes is left
    // out on the sync path, where `unexpectedDeletionFindings` blocks it.
    const sourceContentMissingFiles = reviewableFiles
      .filter((f) => !sourceAfterMap.has(f.filename))
      .filter((f) => resyncMetadata !== undefined || f.status !== 'removed')
      .map((f) => f.filename);

    const { recommendation, reasons } = computeRecommendation({
      verdict,
      scores: {
        accuracy: translationQuality.accuracy,
        fluency: translationQuality.fluency,
        terminology: translationQuality.terminology,
        formatting: translationQuality.formatting,
      },
      diffChecks,
      diffCheckSources,
      syntaxErrorCount: translationQuality.syntaxErrors.length,
      syntaxErrorsMalformed: translationQuality.syntaxErrorsMalformed,
      findings: allFindings,
      findingsMalformed: translationQuality.findingsMalformed,
      sourceContentMissing,
      sourceContentMissingFiles,
      // Gates by its own reason (#284): the two `diff-check` findings that
      // also record it can be capped out of the published list by twenty model
      // findings, and the model-sourced booleans are skipped by the rubric.
      diffEvaluationUnparseable: diffUnparseable,
      // With max-suggestions: 0 the prompt asks for no findings at all, so an
      // empty findings array is not evidence of a clean translation.
      findingsSuppressed: this.maxSuggestions === 0,
    });

    const wouldAutoMerge = autoMergeMode === 'shadow' ? recommendation === 'auto-merge' : undefined;
    if (autoMergeMode === 'shadow') {
      core.notice(
        `Shadow auto-merge gate: would ${wouldAutoMerge ? '' : 'NOT '}auto-merge PR #${prNumber}` +
          (wouldAutoMerge ? '' : ` — ${reasons.join('; ')}`) +
          ' (recorded in the verdict block; no action taken)'
      );
    }

    const timestamp = new Date().toISOString();
    const verdictV2: ReviewVerdictV2 = {
      schemaVersion: REVIEW_VERDICT_SCHEMA_VERSION,
      engineVersion: getEngineVersion(),
      engineRef: getEngineRef(),
      reviewerModel: this.model,
      reviewedHeadSha: pr.head.sha,
      targetBaseSha: pr.base.sha,
      sourceRepo,
      prNumber,
      timestamp,
      verdict,
      recommendation,
      recommendationReasons: reasons,
      autoMergeMode,
      ...(wouldAutoMerge !== undefined ? { wouldAutoMerge } : {}),
      scores: {
        accuracy: translationQuality.accuracy,
        fluency: translationQuality.fluency,
        terminology: translationQuality.terminology,
        formatting: translationQuality.formatting,
        translation: translationQuality.score,
        diff: mergedDiffQuality.score,
        overall: Math.round(overallScore * 10) / 10,
      },
      diffChecks,
      diffCheckSources,
      syntaxErrorCount: translationQuality.syntaxErrors.length,
      findings: sortAndCapFindings(allFindings),
    };

    // Generate review comment, with the machine-readable block at the end
    const reviewComment =
      this.generateReviewComment(translationQuality, mergedDiffQuality, verdict, {
        recommendation,
        reasons,
        wouldAutoMerge,
      }) +
      '\n\n' +
      buildVerdictBlock(verdictV2);

    // Post review comment
    await this.postReviewComment(prNumber, targetOwner, targetRepo, reviewComment);

    const result: ReviewResult = {
      prNumber,
      timestamp,
      translationQuality,
      diffQuality: mergedDiffQuality,
      overallScore: Math.round(overallScore * 10) / 10,
      verdict,
      recommendation,
      recommendationReasons: reasons,
      autoMergeMode,
      ...(wouldAutoMerge !== undefined ? { wouldAutoMerge } : {}),
      reviewedHeadSha: pr.head.sha,
      reviewComment,
    };

    return result;
  }

  /**
   * Report on a translation PR that only deletes documents (#210).
   *
   * A deletion PR has no translation to evaluate: the source document is gone,
   * the target document is gone, and there is no text on either side to
   * compare. Review mode used to abort the whole run here, because the F40
   * guard read "no source content" as a failed fetch. Deletions are a routine
   * editorial operation, so that turned a healthy pipeline red on every one —
   * and a red that is always expected is exactly what trains people to ignore
   * the reds F40 exists to raise.
   *
   * Two calls deliberately NOT made:
   *
   * - **No model calls.** There is nothing to send them. This returns before
   *   `evaluateTranslation`/`evaluateDiff`, so a deletion PR costs no tokens.
   * - **No `auto-merge`.** Deleting a translated document is consequential and
   *   nothing about the *content* was verified, so this always routes to a
   *   human, with the reason recorded rather than implied.
   *
   * The scores below are 10s because no criterion was evaluated, not because
   * the translation is good — matching the existing "no markdown files"
   * branch. The load-bearing fields are `recommendation` and its reasons, and
   * the comment says in plain text that nothing was compared, so this cannot
   * become the "✅ PASS over nothing" that F40 was raised about.
   */
  private async reviewDeletionOnlyPR(params: {
    prNumber: number;
    pr: { head: { sha: string }; base: { sha: string } };
    sourceRepo: string;
    targetOwner: string;
    targetRepo: string;
    deletedFiles: string[];
    sourcePrNumber: number;
    autoMergeMode: 'off' | 'shadow';
  }): Promise<ReviewResult> {
    const {
      prNumber,
      pr,
      sourceRepo,
      targetOwner,
      targetRepo,
      deletedFiles,
      sourcePrNumber,
      autoMergeMode,
    } = params;

    core.info(
      `Deletion-only PR: ${deletedFiles.length} file(s) removed, all matching deletions in source PR #${sourcePrNumber} — no content to review`
    );

    const timestamp = new Date().toISOString();
    const recommendationReasons = [
      'deletion-only PR — no translation content was evaluated; file removals are matched against the source PR but merging a deletion is an editorial decision',
    ];
    // Only one of these four is a real measurement here: the removed set
    // matches the source PR's deletions, which is what got this PR routed to
    // this branch at all (a mismatch goes down the normal path and gates there
    // as a blocker). The other three are VACUOUS — there is no position,
    // structure, or heading map in a deleted file to check — and are recorded
    // as true because nothing failed, not because anything passed. They are
    // marked `deterministic` rather than `model` for the same reason: no model
    // ran. The recommendation is `editor` regardless, so none of them gates.
    const diffChecks = {
      scopeCorrect: true,
      positionCorrect: true,
      structurePreserved: true,
      headingMapCorrect: true,
    };
    const scores = {
      accuracy: 10,
      fluency: 10,
      terminology: 10,
      formatting: 10,
      translation: 10,
      diff: 10,
      overall: 10,
    };
    const summary = `Deletion-only PR: ${deletedFiles.length} translated document(s) removed to match source PR #${sourcePrNumber}. No translation content was evaluated.`;

    const fileRows = deletedFiles.map((f) => `| \`${f}\` | removed in #${sourcePrNumber} |`);
    const reviewComment =
      `## 🗑️ Translation Review — deletion only\n\n` +
      `This PR removes translated document(s) and adds no content, so there is nothing to compare ` +
      `against the source. **No translation quality evaluation was performed.**\n\n` +
      `| File | Source |\n| --- | --- |\n${fileRows.join('\n')}\n\n` +
      `Every file removed here is also deleted by source PR #${sourcePrNumber}, so the removal is expected. ` +
      `Routing to a human for the merge decision.\n\n` +
      buildVerdictBlock({
        schemaVersion: REVIEW_VERDICT_SCHEMA_VERSION,
        engineVersion: getEngineVersion(),
        engineRef: getEngineRef(),
        reviewerModel: this.model,
        reviewedHeadSha: pr.head.sha,
        targetBaseSha: pr.base.sha,
        sourceRepo,
        prNumber,
        timestamp,
        verdict: 'PASS',
        recommendation: 'editor',
        recommendationReasons,
        autoMergeMode,
        ...(autoMergeMode === 'shadow' ? { wouldAutoMerge: false } : {}),
        scores,
        diffChecks,
        diffCheckSources: {
          scopeCorrect: 'deterministic',
          positionCorrect: 'deterministic',
          structurePreserved: 'deterministic',
          headingMapCorrect: 'deterministic',
        },
        syntaxErrorCount: 0,
        findings: [],
      });

    await this.postReviewComment(prNumber, targetOwner, targetRepo, reviewComment);

    return {
      prNumber,
      timestamp,
      translationQuality: {
        score: 10,
        accuracy: 10,
        fluency: 10,
        terminology: 10,
        formatting: 10,
        syntaxErrors: [],
        syntaxErrorsMalformed: false,
        findings: [],
        findingsMalformed: false,
        issues: [],
        strengths: [],
        summary,
      },
      diffQuality: {
        score: 10,
        ...diffChecks,
        issues: [],
        summary,
        scopeDetails: `All ${deletedFiles.length} removed file(s) match deletions in source PR #${sourcePrNumber}.`,
        positionDetails: 'N/A — deletion only.',
        structureDetails: 'N/A — deletion only.',
      },
      overallScore: 10,
      verdict: 'PASS',
      recommendation: 'editor',
      recommendationReasons,
      autoMergeMode,
      ...(autoMergeMode === 'shadow' ? { wouldAutoMerge: false } : {}),
      reviewedHeadSha: pr.head.sha,
      reviewComment,
    };
  }

  /**
   * Move each finding whose quotes belong to one other reviewed file to that
   * file (#223; see `reattributeFindings`), logging each move, and rebuild
   * the comment's lines from the result. A single-file PR, or one with a
   * reviewed file whose text this run does not hold, is returned unchanged.
   */
  private attributeFindings(
    quality: TranslationQualityResult,
    reviewedFilenames: string[],
    files: AttributionFile[]
  ): TranslationQualityResult {
    if (reviewedFilenames.length < 2) return quality;
    const held = new Set(
      files.filter((f) => f.sources.length + f.targets.length > 0).map((f) => f.filename)
    );
    if (!reviewedFilenames.every((filename) => held.has(filename))) return quality;
    const { findings, reattributed } = reattributeFindings(quality.findings, files);
    if (reattributed.length === 0) return quality;
    for (const move of reattributed) {
      core.info(
        `Finding ${move.index} re-attributed from ${move.from} to ${move.to}: its quotes are ` +
          `in ${move.to} and not in ${move.from} (#223)`
      );
    }
    return {
      ...quality,
      findings,
      issues: sortAndCapFindings(findings).map(findingToDisplayString),
    };
  }

  /**
   * Evaluate translation quality using Claude
   */
  private async evaluateTranslation(
    sourceEnglish: string,
    targetTranslation: string,
    changedSections: ChangedSection[],
    filenames: string[],
    glossaryTerms?: string,
    targetLanguage?: string
  ): Promise<TranslationQualityResult> {
    const changedSectionsPrompt = this.formatChangedSections(changedSections);
    const filesList = filenames.map((f) => `- ${f}`).join('\n');

    // Determine language name for prompt
    const languageNames: Record<string, string> = {
      'zh-cn': 'Simplified Chinese',
      'zh-tw': 'Traditional Chinese',
      fa: 'Persian (Farsi)',
      es: 'Spanish',
      fr: 'French',
      de: 'German',
      ja: 'Japanese',
      ko: 'Korean',
      ml: 'Malayalam',
    };
    // Own properties only: a bare index would resolve 'constructor' up the
    // prototype chain.
    const targetLangName = !targetLanguage
      ? 'the target language'
      : Object.hasOwn(languageNames, targetLanguage)
        ? languageNames[targetLanguage]
        : targetLanguage;

    const glossarySection = glossaryTerms
      ? `\n## Reference Glossary\nThe translation should follow this established terminology glossary:\n${glossaryTerms}\n`
      : '';

    // The translator prompt enforces per-language rules (language-config
    // additionalRules); the judge must evaluate against the same policy, or
    // deliberate choices (e.g. Malayalam keeping technical terms in English)
    // get misread as untranslated content and scored down.
    const languageRules = targetLanguage ? getLanguageConfig(targetLanguage).additionalRules : [];
    const languagePolicySection =
      languageRules.length > 0
        ? `\n## Language-Specific Translation Policy\nThe ${targetLangName} translation is REQUIRED to follow these rules. Compliance with them is correct behavior — do NOT flag it as an accuracy, fluency, or terminology issue. DO flag violations of these rules (category: terminology):\n${languageRules.map((r) => `- ${r}`).join('\n')}\n`
        : '';

    const prompt = `You are a professional translator and quality evaluator specializing in technical/academic content translation from English to ${targetLangName}.

## Task
Evaluate the quality of the ${targetLangName} translation compared to the English source.
${changedSectionsPrompt}
## English Source Document
\`\`\`markdown
${sourceEnglish}
\`\`\`

## ${targetLangName} Translation
\`\`\`markdown
${targetTranslation}
\`\`\`
${glossarySection}${languagePolicySection}
## IMPORTANT: About the Translation Metadata

The ${targetLangName} translation contains a \`translation\` section in the YAML frontmatter that is NOT present in the English source. This is CORRECT and EXPECTED behavior:

\`\`\`yaml
translation:
  title: "介绍"
  headings:
    introduction: "介绍"
    background: "背景"
\`\`\`

This is a feature of the translation sync system that maps English heading IDs to ${targetLangName} headings for section matching across languages. The \`title\` field tracks the translated document title. Do NOT flag this as an issue or formatting problem - it is intentional and does not affect Jupyter Book compilation.

**Note on double-colon notation**: The headings may use \`section::subsection\` notation (e.g., \`supply-and-demand::market-dynamics\`) to represent hierarchical headings. This double-colon \`::\` syntax is intentional and valid - it represents the relationship between a section and its nested subsection. This is safe in YAML because YAML only treats \`:\` as a key-value separator when followed by a space.

## Evaluation Criteria
Rate each criterion from 1-10:

1. **Accuracy** (1-10): Does the translation accurately convey the meaning of the English source?
   - Technical terms translated correctly
   - No missing or added information
   - Mathematical concepts preserved

2. **Fluency** (1-10): Does the translation read naturally in ${targetLangName}?
   - Natural sentence structure
   - Appropriate academic register
   - No awkward phrasing

3. **Terminology** (1-10): Is technical terminology consistent and correct?
   - Does the translation follow the reference glossary above?
   - Domain-specific terms handled appropriately
   - Consistent translation of repeated terms
   - Proper use of established ${targetLangName} terminology

4. **Formatting** (1-10): Is MyST/Markdown formatting preserved?
   - Math equations (LaTeX) intact
   - Code blocks preserved
   - Headings, lists, and structure maintained
   - Links and references correct

5. **Syntax** (check for errors): Check for markdown/MyST syntax errors in the translation:
   - Headings MUST have a space after # (e.g., "## Title" not "##Title")
   - Code blocks must have matching \`\`\` delimiters
   - Math blocks must have matching $$ delimiters
   - MyST directives must use correct syntax: \`\`\`{directive}
   - Report any syntax errors found - these are CRITICAL issues that must be fixed

## Files Under Review
The changed markdown files in this PR are (the document blocks above concatenate them in this order):
${filesList}

## Response Format
Respond with ONLY valid JSON in this exact format (no markdown code blocks):
{
  "accuracy": <number 1-10>,
  "fluency": <number 1-10>,
  "terminology": <number 1-10>,
  "formatting": <number 1-10>,
  "syntaxErrors": ["error 1 with line/location if possible", "error 2"],
  "findings": [
    {
      "severity": "blocker|major|minor|nit",
      "category": "accuracy|fluency|terminology|formatting",
      "file": "<one of the file paths listed under Files Under Review, or null>",
      "location": "<section heading or a short quote locating the finding, or null>",
      "description": "<what is wrong, specific and self-contained>",
      "suggestion": "<proposed replacement text, or null>"
    }
  ],
  "strengths": ["strength 1", "strength 2"],
  "summary": "Brief overall assessment"
}

Note: "syntaxErrors" should be an empty array [] if no markdown syntax errors are found. Syntax errors are CRITICAL and should always be reported even if the array would otherwise be empty.

## Findings Guidelines
- The "findings" array can contain **0 to ${this.maxSuggestions} findings** - an empty array [] is perfectly valid for excellent translations
- Severity meanings:
  - "blocker": meaning inversion, wrong mathematics or code, or broken MyST that will not build
  - "major": an accuracy or terminology error a reader would be misled by
  - "minor": correct but awkward phrasing, or a minor terminology inconsistency
  - "nit": a stylistic preference
- "category" must name the criterion the finding counts against
- "file" must be one of the listed file paths (or null if you cannot attribute the finding)
- Each finding must be specific and actionable; prioritize by importance: accuracy first, then fluency, terminology, formatting
- Do NOT invent findings just to fill the array - quality over quantity

**CRITICAL**: Findings MUST relate ONLY to the sections that were changed in this PR. Do not report findings for unchanged parts of the document.`;

    const maxTokens = maxTokensFor(this.model, 'review');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let result: any = await this.callWithRetry(prompt, maxTokens, 'evaluateTranslation');

    // Validate the four criterion scores before they reach the weighted sum
    // (#102) — retry once on an incomplete response, then fail loudly rather
    // than let a partial review become an automatic FAIL verdict.
    let check = validateCriterionScores(result);
    if (!check.valid) {
      core.warning(
        `evaluateTranslation: response missing numeric criteria [${check.missing.join(', ')}] — retrying`
      );
      result = await this.callWithRetry(prompt, maxTokens, 'evaluateTranslation');
      check = validateCriterionScores(result);
      if (!check.valid) {
        throw new Error(
          `evaluateTranslation: response still missing numeric criterion scores [${check.missing.join(', ')}] after retry — refusing to compute a verdict from an incomplete review`
        );
      }
    }
    const scores = check.scores!;
    const score = REVIEW_CRITERIA.reduce((sum, c) => sum + scores[c.key] * c.weight, 0);

    // Structured findings (verdict v2). Legacy `issues` responses are coerced
    // conservatively; a payload with neither field usable sets the malformed
    // flag, which gates the recommendation (fail-closed).
    const { findings, malformed } = normalizeFindings(result.findings, result.issues, filenames);
    if (malformed) {
      core.warning(
        'evaluateTranslation: findings payload missing or malformed — recommendation will fail closed to editor'
      );
    }

    // The prompt asks for `[]` when there are none, so anything but an array is
    // a reply that did not answer. Reading it as "no errors" let a review that
    // had reported one (`"syntaxErrors": "unclosed fence"`) record auto-merge.
    const syntaxErrorsMalformed = !Array.isArray(result.syntaxErrors);
    if (syntaxErrorsMalformed) {
      core.warning(
        'evaluateTranslation: syntaxErrors payload missing or malformed — recommendation will ' +
          `fail closed to editor. Received: ${truncateField(JSON.stringify(result.syntaxErrors))}`
      );
    }

    return {
      score: Math.round(score * 10) / 10,
      accuracy: scores.accuracy,
      fluency: scores.fluency,
      terminology: scores.terminology,
      formatting: scores.formatting,
      syntaxErrors: syntaxErrorsMalformed ? [] : result.syntaxErrors.map((e: unknown) => String(e)),
      syntaxErrorsMalformed,
      findings,
      findingsMalformed: malformed,
      issues: sortAndCapFindings(findings).map(findingToDisplayString),
      // The one array read the syntaxErrors guard above didn't cover: a model
      // answering `"strengths": "clear"` crashed the comment builder after
      // both review calls were paid for (#163/F81).
      strengths: Array.isArray(result.strengths)
        ? result.strengths.map((s: unknown) => String(s))
        : [],
      summary: replyText(result.summary),
    };
  }

  /**
   * Evaluate diff quality using Claude
   */
  private async evaluateDiff(
    sourceBefore: string,
    sourceAfter: string,
    targetBefore: string,
    targetAfter: string,
    targetFiles: FileChange[],
    isResync = false
  ): Promise<DiffQualityResult> {
    const contextNote = isResync
      ? `A whole-file resync re-aligned the target document to the current source: the source "Before" and "After" below are identical (the current source), and the target diff may legitimately be large — do not penalize its size. Evaluate whether the final target matches the current source's structure and content. We need to verify:`
      : `A translation sync action detected changes in an English source document and created corresponding changes in the target document. We need to verify:`;

    const prompt = `You are an expert code reviewer specializing in translation sync workflows. Your task is to verify that translation changes are correctly positioned in the target document.

## Context
${contextNote}

1. **Scope**: Only the correct files were modified
2. **Position**: Changes appear in the same relative positions
3. **Structure**: Document structure is preserved
4. **Translation metadata**: The translation metadata in frontmatter is correctly updated

## IMPORTANT: About the Translation Metadata System

The \`translation\` section in the frontmatter is a CRITICAL feature of this translation system, NOT a bug. Here's how it works:

- English headings generate IDs from English text: \`## Introduction\` → ID: \`introduction\`
- Translated headings generate IDs from translated text: \`## 介绍\` → ID: \`介绍\`
- The translation headings bridge this gap by mapping English IDs to translated headings

Example:
\`\`\`yaml
translation:
  title: "介绍"
  headings:
    introduction: "介绍"
    supply-and-demand: "供需分析"
\`\`\`

**Note on double-colon notation**: The headings may use \`section::subsection\` notation to represent hierarchical headings. This is intentional and valid YAML.

## Source Document (English)
### Before:
\`\`\`markdown
${sourceBefore}
\`\`\`

### After:
\`\`\`markdown
${sourceAfter}
\`\`\`

## Target Document (Translation)
### Before:
\`\`\`markdown
${targetBefore}
\`\`\`

### After:
\`\`\`markdown
${targetAfter}
\`\`\`

### Files Changed:
${targetFiles.map((f) => `- ${f.filename}: ${f.status} (+${f.additions}/-${f.deletions})`).join('\n')}

## Verification Checks
Evaluate each criterion:

1. **Scope Correct**: Were only the necessary files modified? The target should change the same files as the source.
2. **Position Correct**: Do changes appear in the same sections as source? Section order should match.
3. **Structure Preserved**: Is the document structure (heading levels, nesting) maintained?
4. **Heading-map Correct**: Is the heading-map updated with new/changed headings?

## Response Format
Respond with ONLY valid JSON:
{
  "scopeCorrect": true/false,
  "positionCorrect": true/false,
  "structurePreserved": true/false,
  "headingMapCorrect": true/false,
  "issues": ["issue 1 if any"],
  "summary": "One sentence overall summary",
  "scopeDetails": "Brief explanation of scope check",
  "positionDetails": "Brief explanation of position check",
  "structureDetails": "Brief explanation of structure check"
}`;

    const maxTokens = maxTokensFor(this.model, 'review');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result: any = await this.callWithRetry(prompt, maxTokens, 'evaluateDiff');
    // Strict identity: these come straight off model JSON, and a quoted
    // "false" is truthy. Anything that is not literally `true` is a failed
    // check — including a missing key.
    const isTrue = (v: unknown): boolean => v === true;
    const scopeCorrect = isTrue(result.scopeCorrect);
    const positionCorrect = isTrue(result.positionCorrect);
    const structurePreserved = isTrue(result.structurePreserved);
    const headingMapCorrect = isTrue(result.headingMapCorrect);

    const checks = [scopeCorrect, positionCorrect, structurePreserved, headingMapCorrect];
    const passedChecks = checks.filter(Boolean).length;
    const score = (passedChecks / checks.length) * 10;

    return {
      score: Math.round(score * 10) / 10,
      scopeCorrect,
      positionCorrect,
      structurePreserved,
      headingMapCorrect,
      issues: Array.isArray(result.issues) ? result.issues.map((i: unknown) => String(i)) : [],
      summary: replyText(result.summary),
      scopeDetails: replyText(result.scopeDetails),
      positionDetails: replyText(result.positionDetails),
      structureDetails: replyText(result.structureDetails),
    };
  }

  /**
   * Format changed sections for the prompt
   */
  private formatChangedSections(changedSections: ChangedSection[]): string {
    if (changedSections.length === 0) {
      return '';
    }

    const sectionsList = changedSections
      .map((s) => {
        if (s.changeType === 'deleted') {
          return `- **DELETED**: ${s.heading}`;
        }
        return `- **${s.changeType.toUpperCase()}**: ${s.heading}`;
      })
      .join('\n');

    return `\n## IMPORTANT: Changed Sections in This PR

The following sections were actually modified in this PR. **Your suggestions MUST focus ONLY on these changed sections**. Do NOT suggest improvements for unchanged parts of the document.

${sectionsList}

**Rule**: Any suggestions you make must be about the translation quality of the changed sections listed above. Ignore any issues in other parts of the document - those can be addressed in a separate comprehensive review.
`;
  }

  /**
   * Generate review comment
   */
  private generateReviewComment(
    translationResult: TranslationQualityResult,
    diffResult: DiffQualityResult,
    verdict: 'PASS' | 'WARN' | 'FAIL',
    routing?: {
      recommendation: 'auto-merge' | 'editor';
      reasons: string[];
      wouldAutoMerge?: boolean;
    }
  ): string {
    const emoji = verdict === 'PASS' ? '✅' : verdict === 'WARN' ? '⚠️' : '❌';

    // Routing line (verdict v2): the categorical recommendation, with its
    // reasons when the route is `editor`, plus the shadow-gate note when the
    // gate ran in shadow mode.
    let routingLines = '';
    if (routing) {
      routingLines = `\n**Routing**: \`${routing.recommendation}\`${
        routing.reasons.length > 0
          ? ` — ${routing.reasons.join('; ')}`
          : ' — no gating findings; floors met'
      }`;
      if (routing.wouldAutoMerge !== undefined) {
        routingLines += `\n**Shadow gate**: would ${routing.wouldAutoMerge ? '' : 'NOT '}auto-merge (recorded only; no action taken)`;
      }
    }

    let comment = `## ${emoji} Translation Quality Review

**Verdict**: ${verdict} | **Model**: ${this.model} | **Date**: ${new Date().toISOString().split('T')[0]}${routingLines}

---

### 📝 Translation Quality

| Criterion | Score |
|-----------|-------|
| Accuracy | ${translationResult.accuracy}/10 |
| Fluency | ${translationResult.fluency}/10 |
| Terminology | ${translationResult.terminology}/10 |
| Formatting | ${translationResult.formatting}/10 |
| **Overall** | **${translationResult.score}/10** |

**Summary**: ${sanitizeCommentText(translationResult.summary)}`;

    if (translationResult.strengths.length > 0) {
      comment += ` ${sanitizeCommentText(translationResult.strengths.join(' '))}`;
    }

    if (translationResult.syntaxErrors && translationResult.syntaxErrors.length > 0) {
      comment += `

### ⚠️ Markdown Syntax Errors (CRITICAL)
${translationResult.syntaxErrors.map((e) => `- 🔴 ${sanitizeCommentText(String(e))}`).join('\n')}`;
    }

    if (translationResult.issues.length > 0) {
      comment += `

**Suggestions**:
${translationResult.issues.map((i) => `- ${sanitizeCommentText(i)}`).join('\n')}`;
      const unlisted = translationResult.findings.length - translationResult.issues.length;
      if (unlisted > 0) {
        comment += `\n- ${unlisted} more finding(s) are not listed here. The routing above counts them.`;
      }
    }

    comment += `

---

### 🔍 Diff Quality

| Check | Status |
|-------|--------|
| Scope Correct | ${diffResult.scopeCorrect ? '✅' : '❌'} |
| Position Correct | ${diffResult.positionCorrect ? '✅' : '❌'} |
| Structure Preserved | ${diffResult.structurePreserved ? '✅' : '❌'} |
| Heading-map Correct | ${diffResult.headingMapCorrect ? '✅' : '❌'} |
| **Overall** | **${diffResult.score}/10** |

**Summary**: ${sanitizeCommentText(diffResult.summary)}`;

    if (diffResult.issues.length > 0) {
      comment += `

**Issues**:
${diffResult.issues.map((i) => `- ${sanitizeCommentText(String(i))}`).join('\n')}`;
    }

    comment += `

---
*This review was generated automatically by [action-translation](https://github.com/quantecon/action-translation) review mode.*`;

    return comment;
  }

  /**
   * Our review comments on the PR, oldest first.
   *
   * Paginated: beyond 30 comments the existing one is missed and duplicates accumulate.
   */
  private async listOwnReviewComments(
    prNumber: number,
    owner: string,
    repo: string
  ): Promise<Array<{ id: number }>> {
    const comments: Array<{ id: number; body?: string | null }> = await this.octokit.paginate(
      this.octokit.rest.issues.listComments,
      {
        owner,
        repo,
        issue_number: prNumber,
        per_page: 100,
      }
    );

    return comments
      .filter((c: { id: number; body?: string | null }) => isActionReviewComment(c.body))
      .sort((a: { id: number }, b: { id: number }) => a.id - b.id);
  }

  /**
   * Delete our review comments older than `keepId` — duplicates left by concurrent runs.
   *
   * Best effort: a duplicate comment is not worth failing a review that posted successfully.
   */
  private async deleteOlderReviewComments(
    prNumber: number,
    owner: string,
    repo: string,
    keepId: number
  ): Promise<void> {
    let duplicates: Array<{ id: number }>;
    try {
      duplicates = (await this.listOwnReviewComments(prNumber, owner, repo)).filter(
        (c) => c.id < keepId
      );
    } catch (error) {
      core.warning(`Could not check PR #${prNumber} for duplicate review comments: ${error}`);
      return;
    }

    for (const duplicate of duplicates) {
      try {
        await this.octokit.rest.issues.deleteComment({ owner, repo, comment_id: duplicate.id });
        core.info(`Removed duplicate review comment ${duplicate.id} on PR #${prNumber}`);
      } catch (error) {
        if (isNotFoundError(error)) continue; // Another run deleted it: same end state.
        core.warning(
          `Could not remove duplicate review comment ${duplicate.id} on PR #${prNumber}: ${error}`
        );
      }
    }
  }

  /**
   * Post the review, leaving exactly one review comment on the PR.
   *
   * Concurrent review runs are routine — one sync fires `opened` plus a `labeled` event per
   * label — and list-then-create is a check-then-act race: every run sees "no comment yet"
   * and creates one (issue #96). Issue comments have no conditional-write primitive, so each
   * run instead reconciles after writing, deleting every *older* review comment of ours.
   * Ids increase with creation time and each run lists after it writes, so the run holding the
   * highest id necessarily sees the others and removes them: one comment survives any
   * interleaving. (Deleting *newer* ids instead would not converge — a run that lists before
   * a slower run creates would leave both.)
   */
  private async postReviewComment(
    prNumber: number,
    owner: string,
    repo: string,
    comment: string
  ): Promise<void> {
    const body = `${REVIEW_COMMENT_MARKER}\n${comment}`;

    try {
      for (let attempt = 1; attempt <= REVIEW_COMMENT_UPSERT_ATTEMPTS; attempt++) {
        const existing = await this.listOwnReviewComments(prNumber, owner, repo);

        if (existing.length === 0) {
          const { data: created } = await this.octokit.rest.issues.createComment({
            owner,
            repo,
            issue_number: prNumber,
            body,
          });
          core.info(`Posted review comment on PR #${prNumber}`);
          await this.deleteOlderReviewComments(prNumber, owner, repo, created.id);
          return;
        }

        // Newest wins — anything older is a duplicate, including pre-marker comments.
        const target = existing[existing.length - 1];
        try {
          await this.octokit.rest.issues.updateComment({
            owner,
            repo,
            comment_id: target.id,
            body,
          });
        } catch (error) {
          // A concurrent run pruned it between our list and our update: re-read and retry.
          // Logged at info — these races are diagnosed from run logs, and `core.debug` output
          // only appears when the repo has ACTIONS_STEP_DEBUG set.
          if (isNotFoundError(error) && attempt < REVIEW_COMMENT_UPSERT_ATTEMPTS) {
            core.info(
              `Review comment ${target.id} was removed by a concurrent run, retrying (${attempt})`
            );
            continue;
          }
          throw error;
        }
        core.info(`Updated existing review comment on PR #${prNumber}`);
        await this.deleteOlderReviewComments(prNumber, owner, repo, target.id);
        return;
      }
    } catch (error) {
      core.error(`Failed to post review comment: ${error}`);
      throw error;
    }
  }
}
