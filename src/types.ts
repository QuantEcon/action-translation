/**
 * Types and interfaces for the translation sync action
 *
 * This action uses a SECTION-BASED approach:
 * - Documents are parsed into sections based on ## headings
 * - Changes are detected at the section level
 * - Translations are performed on entire sections with full context
 * - Documents are reconstructed from translated sections
 */

// ============================================================================
// ACTION CONFIGURATION
// ============================================================================

export interface ActionInputs {
  targetRepo: string;
  targetLanguage: string;
  docsFolder: string;
  sourceLanguage: string;
  glossaryPath: string;
  anthropicApiKey: string;
  claudeModel: string;
  githubToken: string;
  prLabels: string[];
  prReviewers: string[];
  prTeamReviewers: string[];
  testMode: boolean; // If true, run on PR head instead of merge commit
  /** How to handle citations a sync introduces that the target bibliography lacks (#117) */
  bibliographyMode: import('./bibliography.js').BibliographyMode;
  /** Which changed lectures the sync may touch: all, or only those with a state file (#344) */
  syncScope: import('./contracts.js').SyncScope;
}

export interface ReviewInputs {
  sourceRepo: string; // Source repository for English content (owner/repo)
  maxSuggestions: number; // Maximum suggestions in review comment
  docsFolder: string; // Documentation folder pattern
  sourceLanguage: string; // Source language code (default: en)
  glossaryPath: string; // Path to custom glossary
  anthropicApiKey: string; // Anthropic API key for Claude
  claudeModel: string; // Claude model for evaluation
  githubToken: string; // GitHub token for API access
  autoMergeMode: 'off' | 'shadow'; // Shadow gate: record would-auto-merge without acting (#103)
}

export interface RebaseInputs {
  docsFolder: string; // Documentation folder pattern
  glossaryPath: string; // Path to custom glossary
  anthropicApiKey: string; // Anthropic API key for Claude
  githubToken: string; // GitHub token for API access
  /**
   * Refresh non-overlapping sibling PRs against the new base instead of skipping them.
   * Off by default — see action.yml for why this is opt-in rather than automatic.
   */
  rebaseStaleSiblings: boolean;
  /** How to handle citations a rebase introduces that the target bibliography lacks (#117) */
  bibliographyMode: import('./bibliography.js').BibliographyMode;
  /**
   * The edition's source repository (`owner/repo`), from the `source-repo` input, or `''`
   * when the workflow names none. When set, a PR whose metadata names another source
   * repository fails validation (#495).
   */
  sourceRepo: string;
}

// ============================================================================
// REBASE CACHE
// ============================================================================

/**
 * Per-file cache data used during rebase to skip redundant Claude API calls.
 *
 * During rebase, we compare old target sections (at the SHA when the PR was
 * originally created) with current target sections (after the merged PR).
 * If a section's target content is unchanged, its translation inputs are
 * identical and the cached result from the PR branch can be reused.
 */
export interface RebaseCacheData {
  previousTranslation: string; // Full translated file content from the PR branch
  oldTargetContent: string; // Target file content at targetBaseSha
}

/** Map from filename to per-file rebase cache data */
export type RebaseCache = Map<string, RebaseCacheData>;

// ============================================================================
// GLOSSARY
// ============================================================================

export interface GlossaryTerm {
  en: string;
  context?: string;
  [key: string]: string | undefined; // Support for multiple target languages (zh-cn, ja, etc.)
}

/**
 * An editor-approved source → target sentence pair, shown to the translator as
 * a style exemplar. Style classes that resist rule statement (comma rhythm,
 * verb aspect, clause order) are taught by example rather than by another rule.
 */
export interface StyleExample {
  en: string;
  /** Where the pair comes from (e.g. `lecture-python-programming.ml functions`). */
  source?: string;
  [key: string]: string | undefined; // target text keyed by language code, like GlossaryTerm
}

export interface Glossary {
  version: string;
  terms: GlossaryTerm[];
  /** Optional editor-approved sentence pairs, rendered after the terms. */
  style_examples?: StyleExample[];
  style_guide?: {
    preserve_code_blocks?: boolean;
    preserve_math?: boolean;
    preserve_citations?: boolean;
    preserve_myst_directives?: boolean;
  };
}

// ============================================================================
// SECTION-BASED PARSING
// ============================================================================

/**
 * A section represents a ## heading and all its content (including subsections)
 * until the next ## heading
 */
export interface Section {
  heading: string; // Full heading text: "## Economic Models"
  level: number; // Heading level: 2 (for ##)
  id: string; // Anchor/slug: "economic-models"
  content: string; // Full markdown content of section (including subsections)
  startLine: number; // Starting line in original document
  endLine: number; // Ending line in original document
  parentId?: string; // ID of parent section (for nested sections)
  subsections: Section[]; // Nested subsections (### headings)
}

export interface ParsedSections {
  sections: Section[];
  frontmatter?: string; // YAML frontmatter (if present)
  preamble?: string; // Content before first ## heading (title, intro, etc.)
  metadata: {
    filepath: string;
    totalLines: number;
    sectionCount: number;
  };
}

/**
 * Document broken into explicit components
 * Every valid document has: CONFIG + TITLE + INTRO + SECTIONS
 * - INTRO and SECTIONS can be empty
 */
export interface DocumentComponents {
  config: string; // YAML frontmatter (always present, even if empty)
  preTitle: string; // Content between frontmatter and # title (cross-ref targets, raw blocks, etc.)
  title: string; // The # heading line (e.g., "# Introduction to Economics")
  titleText: string; // Just the heading text (e.g., "Introduction to Economics")
  intro: string; // Content between # title and first ## (can be empty)
  sections: Section[]; // All ## level sections (can be empty array)
  metadata: {
    filepath: string;
    totalLines: number;
    sectionCount: number;
  };
}

// ============================================================================
// SECTION-BASED DIFF DETECTION
// ============================================================================

export type SectionChangeType = 'added' | 'modified' | 'deleted';

/**
 * Represents a change at the section level
 */
export interface SectionChange {
  type: SectionChangeType;
  oldSection?: Section; // For modified/deleted
  newSection?: Section; // For modified/added
  position?: {
    // For added sections
    afterSectionId?: string;
    parentSectionId?: string;
    index?: number; // Position among siblings
  };
}

// ============================================================================
// SECTION-BASED TRANSLATION
// ============================================================================

/**
 * Request to translate a section
 * - 'update' mode: Claude sees old/new English + current translation → produces updated translation
 * - 'new' mode: Claude sees new English → produces new translation
 * - 'resync' mode: Claude sees current English + current translation → drift recovery (no baseline)
 */
export interface SectionTranslationRequest {
  mode: 'update' | 'new' | 'resync';
  sourceLanguage: string;
  targetLanguage: string;
  glossary?: Glossary;
  customInstructions?: string;
  // For update mode
  oldEnglish?: string; // Current English section
  newEnglish?: string; // Updated English section
  currentTranslation?: string; // Current translation (generalized from currentChinese)
  // For new mode
  englishSection?: string; // New English section to translate
  // For resync mode (uses newEnglish + currentTranslation)
}

export interface SectionTranslationResult {
  success: boolean;
  translatedSection?: string;
  error?: string;
  tokensUsed?: number;
  /** translateDocumentResync only: glossary terms rendered into the request (#348). */
  glossaryTermsSent?: number;
  /** translateDocumentResync only: the target language's rules rendered into the request (#348). */
  languageRulesSent?: number;
}

/**
 * Request to translate a full document (for new files)
 */
export interface FullDocumentTranslationRequest {
  sourceLanguage: string;
  targetLanguage: string;
  glossary?: Glossary;
  customInstructions?: string;
  content: string;
}

/**
 * Request to resync a full document (whole-file RESYNC for forward command).
 * Claude sees the complete source + complete existing translation and produces
 * an updated translation that faithfully reflects the current source while
 * preserving the existing translation's style and localization.
 */
export interface DocumentResyncRequest {
  sourceLanguage: string;
  targetLanguage: string;
  glossary?: Glossary;
  customInstructions?: string;
  sourceContent: string; // Current authoritative source document
  targetContent: string; // Existing translation (may be outdated)
}

// ============================================================================
// FILE PROCESSING & GITHUB
// ============================================================================

export interface FileChange {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  additions: number;
  deletions: number;
  patch?: string;
  previous_filename?: string; // For renamed files
}

export interface TranslatedFile {
  path: string;
  content: string;
  sha?: string; // SHA of existing file (for updates)
}

// ============================================================================
// REVIEW MODE TYPES
// ============================================================================

/**
 * Represents a changed section identified for review
 */
export interface ChangedSection {
  heading: string; // The section heading (e.g., "## Introduction")
  changeType: 'added' | 'modified' | 'deleted';
  englishContent?: string; // For added/modified sections
  translatedContent?: string; // For added/modified sections (target language)
}

/**
 * Severity of a structured review finding (verdict v2, #103).
 * Ordered most to least severe; `blocker` and `major` always gate auto-merge.
 */
export type FindingSeverity = 'blocker' | 'major' | 'minor' | 'nit';

/**
 * Category of a structured review finding (verdict v2, #103).
 * `other` is the fail-closed bucket: anything the model labelled outside the
 * known set lands here and gates auto-merge at minor+ severity.
 */
export type FindingCategory =
  | 'accuracy'
  | 'fluency'
  | 'terminology'
  | 'formatting'
  | 'syntax'
  | 'structure'
  /**
   * A model-asserted diff check reported a failure (#148). Gating, so routing
   * is unchanged, but distinguishable in shadow data from a deterministic
   * check — the model has been confidently wrong here on real production PRs.
   */
  | 'diff-check'
  | 'other';

/**
 * A structured review finding — the unit of the verdict v2 contract (#66).
 */
export interface ReviewFinding {
  severity: FindingSeverity;
  category: FindingCategory;
  /** PR file the finding is about; null when not attributable. */
  file: string | null;
  /** Free-text location within the file (section heading, short quote); null when absent. */
  location: string | null;
  description: string;
  /** Proposed replacement, when the model offered one; null otherwise. */
  suggestion: string | null;
}

/**
 * Result of translation quality evaluation
 */
export interface TranslationQualityResult {
  score: number; // Overall score 1-10
  accuracy: number; // Accuracy score 1-10
  fluency: number; // Fluency score 1-10
  terminology: number; // Terminology score 1-10
  formatting: number; // Formatting score 1-10
  syntaxErrors: string[]; // Markdown/MyST syntax errors found
  syntaxErrorsMalformed: boolean; // True when the model's syntaxErrors payload was not an array — gates auto-merge
  findings: ReviewFinding[]; // Every structured finding, worst first (verdict v2)
  findingsMalformed: boolean; // True when the model's findings payload was unusable — gates auto-merge
  issues: string[]; // The worst findings, capped, as display strings (review comment)
  strengths: string[]; // Positive aspects
  summary: string; // Brief overall assessment
}

/**
 * Result of diff quality evaluation
 */
export interface DiffQualityResult {
  score: number; // Overall score 1-10
  scopeCorrect: boolean; // Only intended files changed?
  positionCorrect: boolean; // Changes in correct document locations?
  structurePreserved: boolean; // Document structure maintained?
  headingMapCorrect: boolean; // Heading-map properly updated?
  issues: string[]; // Issues found
  summary: string; // Brief overall assessment
  scopeDetails: string; // Explanation of scope check
  positionDetails: string; // Explanation of position check
  structureDetails: string; // Explanation of structure check
}

/**
 * Overall review result for a PR
 */
export interface ReviewResult {
  prNumber: number;
  timestamp: string;
  translationQuality: TranslationQualityResult;
  diffQuality: DiffQualityResult;
  overallScore: number;
  verdict: 'PASS' | 'WARN' | 'FAIL';
  /** Categorical routing recommendation from the verdict v2 rubric (#103). */
  recommendation: 'auto-merge' | 'editor';
  /** Why the recommendation is `editor`; empty when `auto-merge`. */
  recommendationReasons: string[];
  /** Mode the review ran under; `shadow` records the gate decision without acting. */
  autoMergeMode: 'off' | 'shadow';
  /** Present only in shadow mode: the decision the gate would have taken. */
  wouldAutoMerge?: boolean;
  /** Head SHA of the PR the verdict was computed against. */
  reviewedHeadSha: string;
  reviewComment: string;
}
