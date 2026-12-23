/**
 * CLI-specific types for the resync tool
 *
 * These types support the three-command architecture:
 * - backward: Two-stage triage + section analysis → suggestion reports
 * - backward-sync: Apply accepted suggestions to SOURCE (Phase 3)
 * - forward: Translate SOURCE changes to TARGET (Phase 3)
 */

import { Glossary, Section } from '../types.js';
import { ApiUsage } from '../models.js';

// ============================================================================
// STAGE 1: DOCUMENT-LEVEL TRIAGE
// ============================================================================

/**
 * Verdict from Stage 1 whole-document comparison
 */
export type TriageVerdict =
  | 'CHANGES_DETECTED' // Substantive changes found beyond translation
  | 'IN_SYNC' // Translation is faithful, no backport candidates
  | 'SKIPPED_TOO_LARGE'; // Document too large for single-call triage

/**
 * Result of Stage 1 document-level triage
 */
export interface TriageResult {
  file: string;
  verdict: TriageVerdict;
  notes: string; // Brief description of what looks different (empty if IN_SYNC)
  tokenCount?: number; // Approximate tokens used for the triage call
}

// ============================================================================
// STAGE 2: SECTION-LEVEL ANALYSIS
// ============================================================================

/**
 * Status of a matched section pair (cross-language)
 */
export type SectionSyncStatus =
  | 'SOURCE_ONLY' // Section exists only in source (new, not yet translated)
  | 'TARGET_ONLY' // Section exists only in target (extra, or deleted from source)
  | 'MATCHED'; // Section exists in both (position-based match)

/**
 * A pair of sections matched across SOURCE and TARGET
 */
export interface SectionPair {
  sourceSection: Section | null; // null if TARGET_ONLY
  targetSection: Section | null; // null if SOURCE_ONLY
  status: SectionSyncStatus;
  sourceHeading?: string; // For logging/reporting
  targetHeading?: string; // For logging/reporting
}

/**
 * Category of a backward suggestion
 */
export type BackportCategory =
  | 'BUG_FIX' // Correction of errors (formulas, code, facts)
  | 'CLARIFICATION' // Better explanation or wording
  | 'EXAMPLE' // Additional example or context
  | 'CODE_IMPROVEMENT' // Non-i18n code change
  | 'I18N_ONLY' // Only translation/locale changes (no backport needed)
  | 'NO_CHANGE'; // Sections are equivalent

/**
 * A specific change identified in a section
 */
export interface SpecificChange {
  type: string; // Description of change type
  original: string; // What was in SOURCE
  improved: string; // What is in TARGET (translated back to English if needed)
}

/**
 * A suggestion to improve the English source based on translation improvements
 */
export interface BackportSuggestion {
  sectionHeading: string; // The section this suggestion applies to
  recommendation: 'BACKPORT' | 'NO_BACKPORT';
  category: BackportCategory;
  confidence: number; // 0.0 to 1.0
  summary: string; // Brief description of the improvement
  specificChanges: SpecificChange[];
  reasoning: string; // Why this should/shouldn't be backported
}

// ============================================================================
// GIT METADATA
// ============================================================================

/**
 * File-level git metadata for temporal context
 */
export interface FileGitMetadata {
  lastModified: Date;
  lastCommit: string; // SHA
  lastAuthor: string;
}

/**
 * A single entry in the interleaved commit timeline
 */
export interface TimelineEntry {
  date: string; // ISO date "YYYY-MM-DD", in UTC (for display)
  fullDate: string; // Full timestamp "YYYY-MM-DD HH:MM:SS +ZZZZ" (for sorting)
  repo: 'SOURCE' | 'TARGET';
  sha: string; // Short SHA (7-8 chars)
  message: string; // Commit message (first line)
}

/**
 * Interleaved commit timeline for a file across both repos.
 * Sorted newest-first. Helps the LLM reason about which repo
 * changed what and when — preventing directional errors.
 */
export interface FileTimeline {
  entries: TimelineEntry[];
  sourceCommitCount: number;
  targetCommitCount: number;
  /** Date of the earliest TARGET commit — approximate sync point */
  estimatedSyncDate: string | null;
  /** Number of SOURCE commits after the estimated sync point */
  sourceCommitsAfterSync: number;
}

// ============================================================================
// REPORTS
// ============================================================================

/**
 * Complete backward analysis report for a single file
 */
export interface BackwardReport {
  schemaVersion?: string; // Added in v1.0.0; absent in pre-schema reports
  file: string;
  timestamp: string;
  model?: string; // Claude model used for analysis
  sourceRepo?: string; // Source repo name (basename of path)
  targetRepo?: string; // Target repo name (basename of path)
  sourceMetadata: FileGitMetadata | null;
  targetMetadata: FileGitMetadata | null;
  timeline: FileTimeline | null;
  triageResult: TriageResult;
  suggestions: BackportSuggestion[];
  sectionPairs?: SectionPair[]; // Included for detail/debugging
}

/** A file only one repository has, which bulk `backward` does not analyse (#400). */
export interface OneSidedFile {
  file: string;
  side: 'source only' | 'target only';
}

/**
 * Summary report across multiple files (bulk mode)
 */
export interface BulkBackwardReport {
  schemaVersion?: string; // Added in v1.0.0
  timestamp: string;
  model?: string; // Claude model used for analysis
  sourceRepo: string;
  targetRepo: string;
  language: string;
  filesAnalyzed: number;
  filesInSync: number;
  filesFlagged: number;
  filesSkipped: number;
  /** Files that errored during analysis — optional: absent on pre-#160 reports */
  filesErrored?: number;
  /** Per-file error detail for the errored files (added with filesErrored) */
  erroredFiles?: Array<{ file: string; error: string }>;
  /** Files only one repository has, left out of the analysis — optional: absent before #400 */
  oneSidedFiles?: OneSidedFile[];
  totalSuggestions: number;
  highConfidence: number; // confidence >= 0.85
  mediumConfidence: number; // confidence 0.6-0.85
  lowConfidence: number; // confidence < 0.6
  fileReports: BackwardReport[];
}

// ============================================================================
// CLI CONFIGURATION
// ============================================================================

/**
 * Common CLI options shared across commands
 */
export interface CommonOptions {
  source: string; // Source repository path
  target: string; // Target repository path
  docsFolder: string; // Documentation folder (default: "lectures")
  language: string; // Target language code (no default: see resolveTargetLanguage)
  sourceLanguage: string; // Source language code (default: "en")
  output: string; // Output directory for reports (default: "./reports")
  model: string; // Claude model (default: DEFAULT_CLAUDE_MODEL - see src/models.ts)
  json: boolean; // Output as JSON
  test: boolean; // Use deterministic mock responses (no LLM calls)
}

/**
 * Backward command options
 */
export interface BackwardOptions extends CommonOptions {
  file?: string; // Single file mode
  minConfidence: number; // Minimum confidence for reporting (default: 0.6)
  parallel?: number; // Number of parallel translations (default: 5)
}

// ============================================================================
// FORWARD RESYNC TYPES
// ============================================================================

/**
 * Forward triage verdict: content change vs i18n-only differences
 */
export type ForwardTriageVerdict =
  | 'CONTENT_CHANGES' // Substantive content differences — proceed to RESYNC
  | 'TARGET_HAS_ADDITIONS' // TARGET has content not in SOURCE — warn before RESYNC
  | 'I18N_ONLY' // Only internationalisation differences — skip
  | 'IDENTICAL'; // Files are equivalent — skip

/**
 * Result of forward triage for a single file
 */
export interface ForwardTriageResult {
  file: string;
  verdict: ForwardTriageVerdict;
  reason: string; // Brief explanation (e.g., "punctuation and terminology style")
  tokenCount?: number; // Approximate tokens used for the triage call
}

/**
 * Result of forward resync for a single file.
 *
 * Uses whole-file RESYNC: the entire document is sent to Claude in one call.
 * (The always-empty legacy `sections` field was deleted in #166.)
 */
export interface ForwardFileResult {
  file: string;
  triageResult: ForwardTriageResult;
  outputContent?: string; // Full resynced TARGET file (undefined if skipped/errored)
  prUrl?: string; // PR URL if --github mode
  tokensUsed?: number; // The RESYNC call's final response: input + output tokens
  usage?: ApiUsage; // Every API call for this file, triage and resync, on every path (#356)
  refusedOutput?: string; // Where the parity guard's refused output was kept, from the target root (#364)
  summary: {
    resynced: number; // 1 if whole-file resync succeeded, 0 otherwise
    unchanged: number; // Not used in whole-file mode
    new: number; // Not used in whole-file mode
    removed: number; // Not used in whole-file mode
    errors: number; // 1 if resync failed, 0 otherwise
  };
}

/**
 * Forward command options
 */
export interface ForwardOptions {
  source: string; // Source repository path
  target: string; // Target repository path
  file?: string; // Single file mode
  docsFolder: string; // Documentation folder (default: "lectures")
  language: string; // Target language code (no default: see resolveTargetLanguage)
  sourceLanguage: string; // Source language code (default: "en")
  model: string; // Claude model (default: DEFAULT_CLAUDE_MODEL - see src/models.ts)
  test: boolean; // Use deterministic mock responses (no LLM calls)
  github?: string; // TARGET repo in owner/repo format for PR creation
  apiKey: string; // Anthropic API key
  parallel?: number; // Number of parallel translations (default: 5)
  glossaryPath?: string; // Explicit path to glossary JSON file (--glossary)
  builtInGlossaryDir?: string; // Packaged glossary directory (<package-root>/glossary)
  glossary?: Glossary; // Pre-resolved glossary — bulk resolves once and threads it through
}

// ============================================================================
// .translate/ METADATA (Phase 6)
// ============================================================================

/**
 * Project-level configuration stored in .translate/config.yml
 * Provides defaults so CLI flags don't need to be repeated every invocation.
 */
export interface TranslateConfig {
  'source-language': string; // e.g., "en"
  'target-language': string; // e.g., "zh-cn"
  'docs-folder': string; // e.g., "lectures"
  'tool-version'?: string; // Version of action-translation that last wrote this config
  /**
   * Lectures meant to have no state file, such as an English copy in a
   * partial edition: docs-relative path → why. `doctor --require-state` fails
   * a lecture without a state file unless it is listed here (#370). A mapping,
   * so that the reason survives `writeConfig`, which keeps the key but not
   * YAML comments. Read with `readStateExceptions`, which checks its shape.
   */
  'state-exceptions'?: Record<string, string>;
}

/**
 * Per-file sync metadata stored in .translate/state/<file>.yml
 * Records the exact state at the last translation/sync operation.
 */
export interface FileState {
  'source-sha': string; // Commit SHA that last touched the source file
  'synced-at': string; // ISO date (YYYY-MM-DD)
  model: string; // Claude model used (e.g., "claude-sonnet-5")
  mode: 'NEW' | 'UPDATE' | 'RESYNC'; // Translation mode used
  'section-count': number; // Source section count at sync time
  'tool-version'?: string; // Version of action-translation that performed this sync
}
