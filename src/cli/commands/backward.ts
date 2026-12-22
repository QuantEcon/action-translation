/**
 * Backward Command
 *
 * Orchestrates the two-stage backward analysis pipeline:
 *
 * Stage 1: Document-level triage (single LLM call per file)
 *   - Determines if a file has substantive changes beyond translation
 *   - IN_SYNC files are skipped (cheap filter)
 *
 * Stage 2: Whole-file analysis (one LLM call per flagged file)
 *   - Matches sections by position with heading-map validation
 *   - Evaluates all section pairs in a single LLM call
 *   - Produces structured per-section suggestions with category/confidence
 *
 * Supports two modes:
 * - Single-file: `npx resync backward -f file.md`
 * - Bulk: `npx resync backward` (the lectures both repositories' lecture sets
 *   hold, #449: the ToC's documents and the files they include)
 *   - Writes reports to a folder of the run's own, named for its date and
 *     language, at each lecture's docs-relative path
 *   - Incremental checkpointing via .resync/_progress.json
 *   - Supports --resume to continue an interrupted run of the same source and language
 */

import * as fs from 'fs';
import * as path from 'path';
import cliProgress from 'cli-progress';
import { MystParser } from '../../parser.js';
import { extractHeadingMap } from '../../heading-map.js';
import {
  matchSections,
  getMatchingSummary,
  validateMatchesWithHeadingMap,
} from '../section-matcher.js';
import { triageDocument } from '../document-comparator.js';
import { evaluateFile } from '../backward-evaluator.js';
import { getFileGitMetadata, getFileTimeline } from '../git-metadata.js';
import {
  generateMarkdownReport,
  generateJsonReport,
  generateBulkMarkdownReport,
  generateBulkJsonReport,
} from '../report-generator.js';
import { BackwardReport, BackwardOptions, BulkBackwardReport, OneSidedFile } from '../types.js';
import { SCHEMA_VERSION, parseProgressCheckpoint } from '../schema.js';
import { resolveFilePairs, applyExcludes } from './status.js';
import { readBulkLectures } from '../lecture-discovery.js';
import { readFileState, isSourceChanged } from '../translate-state.js';
import { languageLabel } from '../../language-config.js';

/**
 * Logger interface for backward command output
 */
export interface BackwardLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const defaultLogger: BackwardLogger = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(`⚠️  ${msg}`),
  error: (msg) => console.error(`❌ ${msg}`),
};

/**
 * A logger that buffers all output, then flushes it in one block.
 * Used for parallel processing so file outputs don't interleave.
 */
export class BufferedLogger implements BackwardLogger {
  private buffer: string[] = [];

  info(message: string): void {
    this.buffer.push(message);
  }
  warn(message: string): void {
    this.buffer.push(`⚠️  ${message}`);
  }
  error(message: string): void {
    this.buffer.push(`❌ ${message}`);
  }

  /** Flush all buffered output to a parent logger (for console). */
  flush(parent: BackwardLogger): void {
    for (const line of this.buffer) {
      parent.info(line);
    }
    this.buffer = [];
  }

  /** Append all buffered output to a log file. */
  flushToFile(logPath: string): void {
    if (this.buffer.length === 0) return;
    fs.appendFileSync(logPath, this.buffer.join('\n') + '\n', 'utf-8');
    this.buffer = [];
  }
}

/**
 * Execute backward analysis for a single file
 *
 * @param options - Backward command options
 * @param logger - Logger for console output
 * @returns BackwardReport
 */
export async function runBackwardSingleFile(
  options: BackwardOptions & { apiKey: string },
  logger: BackwardLogger = defaultLogger
): Promise<BackwardReport> {
  const { file, source, target, docsFolder, language, model, test: testMode } = options;

  if (!file) {
    throw new Error('Single-file mode requires --file (-f) option');
  }

  // Resolve file paths
  const sourceFilePath = resolveFilePath(source, docsFolder, file);
  const targetFilePath = resolveFilePath(target, docsFolder, file);

  logger.info(`Analyzing: ${file}`);
  logger.info(`  SOURCE: ${sourceFilePath}`);
  logger.info(`  TARGET: ${targetFilePath}`);

  // Read files
  if (!fs.existsSync(sourceFilePath)) {
    throw new Error(`SOURCE file not found: ${sourceFilePath}`);
  }
  if (!fs.existsSync(targetFilePath)) {
    throw new Error(`TARGET file not found: ${targetFilePath}`);
  }

  const sourceContent = fs.readFileSync(sourceFilePath, 'utf-8');
  const targetContent = fs.readFileSync(targetFilePath, 'utf-8');

  // Get git metadata
  logger.info('  Getting git metadata...');
  const sourceMetadata = await getFileGitMetadata(source, path.join(docsFolder, file));
  const targetMetadata = await getFileGitMetadata(target, path.join(docsFolder, file));

  if (sourceMetadata) {
    logger.info(
      `  SOURCE last modified: ${sourceMetadata.lastModified.toISOString().split('T')[0]}`
    );
  }
  if (targetMetadata) {
    logger.info(
      `  TARGET last modified: ${targetMetadata.lastModified.toISOString().split('T')[0]}`
    );
  }

  // Get interleaved commit timeline
  logger.info('  Building commit timeline...');
  const timeline = await getFileTimeline(source, target, path.join(docsFolder, file));
  if (timeline) {
    logger.info(
      `  Timeline: ${timeline.sourceCommitCount} source + ${timeline.targetCommitCount} target commits`
    );
    if (timeline.estimatedSyncDate) {
      logger.info(`  Estimated sync point: ${timeline.estimatedSyncDate}`);
      if (timeline.sourceCommitsAfterSync > 0) {
        logger.info(`  SOURCE has ${timeline.sourceCommitsAfterSync} commit(s) after sync point`);
      }
    }
  }

  // ─── Stage 1: Document-Level Triage ───
  logger.info('');
  logger.info('  Stage 1: Document-level triage...');

  const triageResult = await triageDocument(
    file,
    sourceContent,
    targetContent,
    sourceMetadata,
    targetMetadata,
    timeline,
    {
      apiKey: options.apiKey,
      model,
      sourceLanguage: languageLabel(options.sourceLanguage),
      targetLanguage: languageLabel(language),
      testMode,
    }
  );

  logger.info(`  Stage 1 verdict: ${triageResult.verdict}`);
  if (triageResult.notes) {
    logger.info(`  Notes: ${triageResult.notes}`);
  }

  // If IN_SYNC, we're done
  if (triageResult.verdict === 'IN_SYNC') {
    logger.info('  ✓ File is in sync. No suggestions.');

    const report: BackwardReport = {
      schemaVersion: SCHEMA_VERSION,
      file,
      timestamp: new Date().toISOString(),
      model,
      sourceRepo: path.basename(source),
      targetRepo: path.basename(target),
      sourceMetadata,
      targetMetadata,
      timeline,
      triageResult,
      suggestions: [],
    };

    await writeReport(report, options, logger);
    return report;
  }

  // ─── Stage 2: Whole-File Analysis ───
  logger.info('');
  logger.info('  Stage 2: Section-level analysis...');

  const parser = new MystParser();
  const sourceParsed = await parser.parseSections(sourceContent, sourceFilePath);
  const targetParsed = await parser.parseSections(targetContent, targetFilePath);

  // Extract heading-map from target for validation
  const headingMap = extractHeadingMap(targetContent);
  if (headingMap.size > 0) {
    logger.info(`  Heading-map: ${headingMap.size} entries`);
  } else {
    logger.warn('  No heading-map found in TARGET. Using position-only matching.');
  }

  // Match sections
  const pairs = matchSections(
    sourceParsed.sections,
    targetParsed.sections,
    headingMap.size > 0 ? headingMap : undefined
  );

  const summary = getMatchingSummary(pairs);
  logger.info(
    `  Sections: ${summary.matched} matched, ${summary.sourceOnly} source-only, ${summary.targetOnly} target-only`
  );

  // Validate matches against heading-map if available
  if (headingMap.size > 0) {
    const warnings = validateMatchesWithHeadingMap(pairs, headingMap);
    for (const warning of warnings) {
      logger.warn(`Heading-map mismatch: ${warning}`);
    }
  }

  // Evaluate all matched sections in a single LLM call
  logger.info(`  Evaluating ${summary.matched} sections (1 LLM call)...`);

  const suggestions = await evaluateFile(
    pairs,
    sourceMetadata,
    targetMetadata,
    triageResult.notes,
    timeline,
    {
      apiKey: options.apiKey,
      model,
      sourceLanguage: languageLabel(options.sourceLanguage),
      targetLanguage: languageLabel(language),
      testMode,
    }
  );

  for (const suggestion of suggestions) {
    if (suggestion.recommendation === 'BACKPORT') {
      logger.info(
        `    → BACKPORT: ${suggestion.sectionHeading} (${suggestion.category}, confidence: ${suggestion.confidence.toFixed(2)})`
      );
    }
  }

  // Filter suggestions by min-confidence
  const minConfidence = options.minConfidence ?? 0;
  const filteredSuggestions = suggestions.map((s) => {
    // Downgrade to NO_BACKPORT if below confidence threshold
    if (s.recommendation === 'BACKPORT' && s.confidence < minConfidence) {
      return { ...s, recommendation: 'NO_BACKPORT' as const };
    }
    return s;
  });

  // Build report
  const backportCount = filteredSuggestions.filter((s) => s.recommendation === 'BACKPORT').length;
  logger.info('');
  logger.info(
    `  Done: ${backportCount} suggestion(s) from ${filteredSuggestions.length} sections analyzed.`
  );

  const report: BackwardReport = {
    schemaVersion: SCHEMA_VERSION,
    file,
    timestamp: new Date().toISOString(),
    model,
    sourceRepo: path.basename(source),
    targetRepo: path.basename(target),
    sourceMetadata,
    targetMetadata,
    timeline,
    triageResult,
    suggestions: filteredSuggestions,
    sectionPairs: pairs,
  };

  await writeReport(report, options, logger);
  return report;
}

/**
 * Resolve a file path within a repo's docs folder
 */
function resolveFilePath(repoPath: string, docsFolder: string, filename: string): string {
  return path.join(repoPath, docsFolder, filename);
}

/**
 * Write report to output path.
 *
 * In single-file mode, if `options.output` ends with `.md` or `.json` it is
 * treated as a **file path** (the user chose the exact name).  Otherwise it is
 * treated as a **directory** and a filename is generated from the source file.
 */
async function writeReport(
  report: BackwardReport,
  options: BackwardOptions,
  logger: BackwardLogger
): Promise<void> {
  const output = options.output;

  // Detect whether the user specified a file path or a directory.
  const looksLikeFile = /\.(md|json)$/i.test(output);
  const isSingleFile = !!options.file;

  if (isSingleFile && looksLikeFile) {
    // Single-file mode with an explicit file path
    const dir = path.dirname(output);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const content = output.endsWith('.json')
      ? generateJsonReport(report)
      : generateMarkdownReport(report);
    fs.writeFileSync(output, content, 'utf-8');
    logger.info(`  Report written: ${output}`);

    // Always write a JSON sidecar for resume reliability (in .resync/ subfolder)
    if (!output.endsWith('.json')) {
      const resyncDir = path.join(path.dirname(output), '.resync');
      if (!fs.existsSync(resyncDir)) fs.mkdirSync(resyncDir, { recursive: true });
      const jsonSidecar = path.join(resyncDir, path.basename(output).replace(/\.md$/i, '.json'));
      fs.writeFileSync(jsonSidecar, generateJsonReport(report), 'utf-8');
    }
  } else {
    // Directory mode (bulk, or single-file without extension)
    if (!fs.existsSync(output)) {
      fs.mkdirSync(output, { recursive: true });
    }

    if (options.json) {
      const jsonPath = `${reportStem(output, report.file)}.json`;
      fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
      fs.writeFileSync(jsonPath, generateJsonReport(report), 'utf-8');
      logger.info(`  Report written: ${jsonPath}`);
    } else {
      const mdPath = `${reportStem(output, report.file)}.md`;
      fs.mkdirSync(path.dirname(mdPath), { recursive: true });
      fs.writeFileSync(mdPath, generateMarkdownReport(report), 'utf-8');
      logger.info(`  Report written: ${mdPath}`);

      // Always write a JSON sidecar for resume reliability (in .resync/ subfolder)
      const jsonSidecar = resolveReportPath(output, report.file, true);
      fs.mkdirSync(path.dirname(jsonSidecar), { recursive: true });
      fs.writeFileSync(jsonSidecar, generateJsonReport(report), 'utf-8');
    }
  }
}

/**
 * A lecture's report under `dir`, without its extension: its docs-relative
 * path without `.md`, so `_admonition/gpu.md` has the stem `_admonition/gpu`
 * (`_admonition/gpu.md`, `.resync/_admonition/gpu.json`), and two lectures that share a name in different folders never share a report
 * or a resume sidecar (#449). A path that would leave `dir` falls back to the
 * file's name.
 */
function reportStem(dir: string, file: string): string {
  const stem = path.normalize(file.replace(/\.md$/, ''));
  if (path.isAbsolute(stem) || stem === '..' || stem.startsWith(`..${path.sep}`)) {
    return path.join(dir, path.basename(stem));
  }
  return path.join(dir, stem);
}

// ============================================================================
// BULK BACKWARD — File discovery, checkpointing, orchestration
// ============================================================================

/**
 * Progress manifest for incremental checkpointing.
 * Written to .resync/_progress.json in the output folder when the run starts
 * and after each batch of files.
 */
export interface BulkProgress {
  /** The run's source, by folder name, and target language: --resume matches both (#175). */
  source?: string; // Absent, with `language`, in a checkpoint from v0.34.1 or older
  language?: string;
  startedAt: string;
  lastUpdated: string;
  totalFiles: number;
  completedFiles: string[];
  /** Files that errored — retried on --resume (#160 reversed the original skip) */
  erroredFiles: { file: string; error: string }[];
}

/**
 * Read existing progress from .resync/_progress.json, or return null if not found.
 */
export function readProgress(outputDir: string, logger?: BackwardLogger): BulkProgress | null {
  const progressPath = path.join(outputDir, '.resync', '_progress.json');
  if (!fs.existsSync(progressPath)) {
    return null;
  }
  // Validated, not cast (#165/F84): an unvalidated JSON.parse handed shapes
  // like a missing erroredFiles array straight to .map(), and a corrupt
  // checkpoint silently became a fresh start.
  const result = parseProgressCheckpoint(fs.readFileSync(progressPath, 'utf-8'));
  if (!result.success) {
    logger?.warn(`Corrupt progress checkpoint at ${progressPath} — ignoring it: ${result.error}`);
    return null;
  }
  return result.data;
}

/**
 * Write progress to .resync/_progress.json.
 */
export function writeProgress(outputDir: string, progress: BulkProgress): void {
  const resyncDir = path.join(outputDir, '.resync');
  if (!fs.existsSync(resyncDir)) fs.mkdirSync(resyncDir, { recursive: true });
  const progressPath = path.join(resyncDir, '_progress.json');
  fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2), 'utf-8');
}

/**
 * Create a run's output folder, scoped to the source repo and named for the
 * date and the target language:
 *   reports/lecture-python-intro/backward-2026-03-03-zh-cn/
 *
 * Grouping by sourceName means multiple repos never collide and all
 * historical runs for a repo are discoverable under one subfolder.
 * The folder is always a new one: a later run on the same day gets `-2`,
 * then `-3`, so no run writes over or deletes another's reports (#175).
 */
export function createBulkOutputDir(
  baseOutput: string,
  sourceName: string,
  language: string
): string {
  const parent = path.join(baseOutput, sourceName);
  fs.mkdirSync(parent, { recursive: true });
  const dateStr = new Date().toISOString().split('T')[0]; // "2026-03-03"
  // Any language code is accepted, so one is kept from adding a path segment
  const name = `backward-${dateStr}-${language.replace(/[^\w-]+/g, '-')}`;
  for (let run = 1; ; run++) {
    const dir = path.join(parent, run === 1 ? name : `${name}-${run}`);
    try {
      fs.mkdirSync(dir); // Not recursive, so that it fails when the folder exists
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/**
 * Discover files to analyze in bulk mode: the lectures both repositories'
 * lecture sets hold, after exclusions (#449, #400). Each side is its own set:
 * the source's, and the edition's from its own `_toc.yml`; a docs folder
 * without one throws. Backward analysis compares a translation with its
 * source, so a file on one side only has nothing to compare: a lecture the
 * edition has not translated yet, an edition-only page, or a translation whose
 * English was removed. Analysing one threw before any model call and counted
 * as an error, so on an edition with any, every run and every resume exited 1.
 * They are returned apart, for the run to report; `-f` stays strict.
 */
export async function discoverBulkFiles(
  sourceRepoPath: string,
  targetRepoPath: string,
  docsFolder: string,
  exclude: string[]
): Promise<{
  files: string[];
  oneSided: OneSidedFile[];
  excluded: number;
  sourceCount: number;
  targetCount: number;
}> {
  const lectures = await readBulkLectures(sourceRepoPath, targetRepoPath, docsFolder);
  const sourceFiles = new Set(lectures.source.lectures);
  const targetFiles = new Set(lectures.target.lectures);
  const allFiles = resolveFilePairs([...sourceFiles], [...targetFiles]);
  const kept = applyExcludes(allFiles, exclude);
  const files: string[] = [];
  const oneSided: OneSidedFile[] = [];
  for (const file of kept) {
    if (sourceFiles.has(file) && targetFiles.has(file)) {
      files.push(file);
    } else {
      oneSided.push({ file, side: sourceFiles.has(file) ? 'source only' : 'target only' });
    }
  }
  return {
    files,
    oneSided,
    excluded: allFiles.length - kept.length,
    sourceCount: sourceFiles.size,
    targetCount: targetFiles.size,
  };
}

/**
 * Execute bulk backward analysis across all files.
 *
 * Reports are written incrementally to a folder of the run's own.
 * Supports --resume to skip already-completed files.
 *
 * @param options - Backward command options (file should be undefined for bulk)
 * @param logger - Logger for console output
 * @param exclude - Exclude patterns
 * @param resume - Whether to resume from a previous run
 * @returns BulkBackwardReport
 */
export async function runBackwardBulk(
  options: BackwardOptions & { apiKey: string },
  logger: BackwardLogger = defaultLogger,
  exclude: string[] = [],
  resume: boolean = false
): Promise<BulkBackwardReport> {
  const { source, target, docsFolder, language } = options;

  // Discover files, before the output folder is created: a refusal below
  // leaves no empty run behind. A wrong path usually stops here, as a docs
  // folder with no _toc.yml (#449).
  const discovered = await discoverBulkFiles(source, target, docsFolder, exclude);
  // One side with no lectures is a wrong path, not an edition (#400): every
  // file would read as one-sided and the run would pass having done nothing.
  if ((discovered.sourceCount === 0) !== (discovered.targetCount === 0)) {
    const [flag, repo] = discovered.sourceCount === 0 ? ['--source', source] : ['--target', target];
    throw new Error(
      `No lectures in ${path.join(repo, docsFolder)}: no entry in its _toc.yml has a .md file ` +
        `behind it, though the other repository has lectures. Check ${flag} and --docs-folder.`
    );
  }

  // Output directory — scoped to the source repo's name. Resolved first, so
  // that `-s .` names the repo too, and not every source as `.`.
  const sourceName = path.basename(path.resolve(source));
  const resumed = resume
    ? findResumableRun(options.output, sourceName, language, logger)
    : undefined;
  const outputDir = resumed?.outputDir ?? createBulkOutputDir(options.output, sourceName, language);

  if (discovered.oneSided.length > 0) {
    logger.info(
      `Skipped ${discovered.oneSided.length} file(s) present on one side only: ` +
        discovered.oneSided.map((f) => `${f.file} (${f.side})`).join(', ') +
        '.'
    );
  }
  let allFiles = discovered.files;

  // Skip files where source hasn't changed since last sync (source-sha optimisation)
  let skippedByState = 0;
  const filesToAnalyze: string[] = [];
  for (const file of allFiles) {
    const state = readFileState(target, file);
    const changed = await isSourceChanged(source, docsFolder, file, state);
    if (!changed) {
      skippedByState++;
    } else {
      filesToAnalyze.push(file);
    }
  }

  if (skippedByState > 0) {
    logger.info(`Skipped ${skippedByState} file(s) — source unchanged since last sync.`);
  }
  allFiles = filesToAnalyze;
  logger.info(`Found ${allFiles.length} files to analyze.`);

  if (allFiles.length === 0) {
    // The path hint fits only when discovery itself found nothing (#400).
    const left: string[] = [];
    if (skippedByState > 0) left.push(`${skippedByState} unchanged since last sync`);
    if (discovered.oneSided.length > 0) left.push(`${discovered.oneSided.length} on one side only`);
    if (discovered.excluded > 0) left.push(`${discovered.excluded} excluded`);
    if (left.length === 0) {
      logger.warn('No files found. Check --source, --target, and --docs-folder paths.');
    } else {
      logger.info(`No files to analyze: ${left.join(', ')}.`);
    }
    const emptyReport = buildEmptyBulkReport(
      source,
      target,
      language,
      options.model,
      discovered.oneSided
    );
    // A fresh run's summary still lists the one-sided files. A resume keeps
    // the summary its earlier run wrote.
    if (resume) {
      logger.info(`\nAggregate report from the earlier run: ${outputDir}`);
    } else if (left.length > 0) {
      writeBulkSummary(outputDir, emptyReport, options.json, logger);
    }
    return emptyReport;
  }

  // Check for resume
  let progress: BulkProgress;
  const existingProgress = resumed?.progress;
  if (existingProgress) {
    // Only completed files count as done: errored files are retried, so a
    // resume converges on a clean run instead of silently skipping failures
    // (#160 reversed the original choice, which treated errors as complete).
    const doneSet = new Set(existingProgress.completedFiles);
    const remaining = allFiles.filter((f) => !doneSet.has(f));
    const retrying = existingProgress.erroredFiles.filter((e) => remaining.includes(e.file)).length;
    logger.info(
      `Resuming: ${existingProgress.completedFiles.length} already done, ${remaining.length} remaining${retrying > 0 ? ` (retrying ${retrying} errored)` : ''}.`
    );
    progress = existingProgress;
  } else {
    progress = {
      source: sourceName,
      language,
      startedAt: new Date().toISOString(),
      lastUpdated: new Date().toISOString(),
      totalFiles: allFiles.length,
      completedFiles: [],
      erroredFiles: [],
    };
    // Before the first batch, so that a run stopped in it is the one --resume
    // finds, and not an earlier run.
    writeProgress(outputDir, progress);
  }

  const doneSet = new Set(progress.completedFiles);

  // Process files with concurrency
  const fileReports: BackwardReport[] = [];
  const CONCURRENCY = options.parallel ?? 5;

  // Load any already-written reports for the aggregate (always from JSON sidecar)
  let corruptSidecars = 0;
  for (const doneFile of progress.completedFiles) {
    const jsonPath = resolveReportPath(outputDir, doneFile, true);
    if (fs.existsSync(jsonPath)) {
      try {
        const report = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as BackwardReport;
        fileReports.push(report);
      } catch (error) {
        // The file drops out of the aggregate — say so instead of silently
        // shrinking the report (#165/F84).
        corruptSidecars++;
        logger.warn(
          `Corrupt report sidecar for ${doneFile} — excluded from the aggregate: ${error}`
        );
      }
    }
  }

  const filesToProcess = allFiles.filter((f) => !doneSet.has(f));

  // Every carried-over error record is stale at this point: files still in
  // scope are about to be retried and get a fresh verdict, and files no longer
  // discovered (deleted, excluded, or newly skipped by the source-sha
  // optimization) can never be re-verdicted — keeping their records would pin
  // filesErrored > 0 and the exit code at 1 on every resume, forever. Drop
  // them all, loudly for the ones that left the corpus.
  const retrySet = new Set(filesToProcess);
  for (const e of progress.erroredFiles) {
    if (!retrySet.has(e.file)) {
      logger.warn(`  ${e.file}: previously errored but no longer in scope — dropping its record.`);
    }
  }
  if (progress.erroredFiles.length > 0) {
    progress.erroredFiles = [];
    // Persist the cleanup now — the per-batch checkpoint never runs when
    // everything left was out of scope, and the stale records would reload
    // on the next resume.
    progress.lastUpdated = new Date().toISOString();
    writeProgress(outputDir, progress);
  }

  /**
   * Process a single file in the bulk pipeline.
   * Uses a BufferedLogger so parallel output doesn't interleave.
   * Returns { file, report? } so the caller can track progress.
   */
  async function processOneFile(
    file: string,
    logPath: string
  ): Promise<{ file: string; report?: BackwardReport; error?: string }> {
    const globalIdx = allFiles.indexOf(file) + 1;
    const buffered = new BufferedLogger();
    buffered.info(`\n[${globalIdx}/${allFiles.length}] ${file}`);

    try {
      const fileOptions: BackwardOptions & { apiKey: string } = {
        ...options,
        file,
        output: outputDir,
      };

      const report = await runBackwardSingleFile(fileOptions, buffered);

      // Always write a JSON sidecar for resume reliability (in .resync/ subfolder)
      if (!options.json) {
        const jsonSidecarPath = resolveReportPath(outputDir, file, true);
        const resyncDir = path.dirname(jsonSidecarPath);
        if (!fs.existsSync(resyncDir)) fs.mkdirSync(resyncDir, { recursive: true });
        fs.writeFileSync(jsonSidecarPath, generateJsonReport(report), 'utf-8');
      }

      // Write detailed output to log file
      buffered.flushToFile(logPath);
      return { file, report };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      buffered.error(`  Failed: ${errorMsg}`);
      buffered.flushToFile(logPath);
      return { file, error: errorMsg };
    }
  }

  // Set up log file for detailed output
  const resyncDir = path.join(outputDir, '.resync');
  if (!fs.existsSync(resyncDir)) fs.mkdirSync(resyncDir, { recursive: true });
  const logPath = path.join(resyncDir, '_log.txt');
  fs.writeFileSync(logPath, `Backward analysis started: ${new Date().toISOString()}\n`, 'utf-8');

  // Track running stats for progress bar
  let completedCount = progress.completedFiles.length;
  let inSyncCount = 0;
  let suggestionsCount = 0;
  let errorsCount = progress.erroredFiles.length;

  // Set up progress bar (only for interactive TTY, skip in tests/piped output)
  const isTTY = process.stderr.isTTY && logger === defaultLogger;
  const bar = isTTY
    ? new cliProgress.SingleBar({
        format:
          '  {bar} {value}/{total} | ✓ {inSync} sync  📝 {suggestions} suggestions  ❌ {errors} errors | {currentFile}',
        barCompleteChar: '█',
        barIncompleteChar: '░',
        hideCursor: true,
        clearOnComplete: true,
        stream: process.stderr,
      })
    : null;

  logger.info(
    `Backward analysis: ${filesToProcess.length} files${CONCURRENCY > 1 ? ` (${CONCURRENCY} parallel)` : ''}`
  );
  bar?.start(allFiles.length, completedCount, {
    inSync: inSyncCount,
    suggestions: suggestionsCount,
    errors: errorsCount,
    currentFile: filesToProcess[0] || '',
  });

  // Process in batches of CONCURRENCY
  for (let i = 0; i < filesToProcess.length; i += CONCURRENCY) {
    const batch = filesToProcess.slice(i, i + CONCURRENCY);

    // Show first file in batch as current
    bar?.update({ currentFile: batch[0] });

    const results = await Promise.all(batch.map((f) => processOneFile(f, logPath)));

    for (const result of results) {
      completedCount++;
      if (result.report) {
        fileReports.push(result.report);
        progress.completedFiles.push(result.file);

        // Update stats
        if (result.report.triageResult.verdict === 'IN_SYNC') {
          inSyncCount++;
        }
        const backports = result.report.suggestions.filter(
          (s) => s.recommendation === 'BACKPORT'
        ).length;
        suggestionsCount += backports;
      } else if (result.error) {
        progress.erroredFiles.push({ file: result.file, error: result.error });
        errorsCount++;
      }

      bar?.update(completedCount, {
        inSync: inSyncCount,
        suggestions: suggestionsCount,
        errors: errorsCount,
        currentFile: result.file,
      });
    }

    // Update progress checkpoint after each batch
    progress.lastUpdated = new Date().toISOString();
    writeProgress(outputDir, progress);
  }

  bar?.stop();

  // Build aggregate report
  const bulkReport = buildBulkReport(
    source,
    target,
    language,
    fileReports,
    options.model,
    progress.erroredFiles,
    discovered.oneSided
  );

  writeBulkSummary(outputDir, bulkReport, options.json, logger);

  // Print console summary
  const s = bulkReport;
  logger.info('');
  logger.info(`Done: ${s.filesAnalyzed} files analyzed.`);
  logger.info(`  In sync: ${s.filesInSync}`);
  logger.info(`  Suggestions: ${s.totalSuggestions} across ${s.filesFlagged} file(s)`);
  if (s.filesSkipped > 0) {
    logger.info(`  Skipped (too large): ${s.filesSkipped}`);
  }
  if (discovered.oneSided.length > 0) {
    logger.info(`  Skipped (one side only): ${discovered.oneSided.length}`);
  }
  if (progress.erroredFiles.length > 0) {
    logger.info(`  Errors: ${progress.erroredFiles.length}`);
  }
  if (corruptSidecars > 0) {
    logger.info(`  Corrupt sidecars excluded from aggregate: ${corruptSidecars}`);
  }
  logger.info(`\nReports: ${outputDir}`);
  logger.info(`Log: ${logPath}`);

  return bulkReport;
}

/**
 * Build a BulkBackwardReport from individual file reports.
 */
export function buildBulkReport(
  sourceRepo: string,
  targetRepo: string,
  language: string,
  fileReports: BackwardReport[],
  model?: string,
  erroredFiles: Array<{ file: string; error: string }> = [],
  oneSidedFiles: OneSidedFile[] = []
): BulkBackwardReport {
  const allSuggestions = fileReports.flatMap((r) =>
    r.suggestions.filter((s) => s.recommendation === 'BACKPORT')
  );

  return {
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    model,
    sourceRepo,
    targetRepo,
    language,
    filesErrored: erroredFiles.length,
    erroredFiles,
    oneSidedFiles,
    filesAnalyzed: fileReports.length,
    filesInSync: fileReports.filter((r) => r.triageResult.verdict === 'IN_SYNC').length,
    filesFlagged: fileReports.filter((r) =>
      r.suggestions.some((s) => s.recommendation === 'BACKPORT')
    ).length,
    filesSkipped: fileReports.filter((r) => r.triageResult.verdict === 'SKIPPED_TOO_LARGE').length,
    totalSuggestions: allSuggestions.length,
    highConfidence: allSuggestions.filter((s) => s.confidence >= 0.85).length,
    mediumConfidence: allSuggestions.filter((s) => s.confidence >= 0.6 && s.confidence < 0.85)
      .length,
    lowConfidence: allSuggestions.filter((s) => s.confidence < 0.6).length,
    fileReports,
  };
}

/** Write the aggregate summary, `_summary.json` with `--json`, else `_summary.md`. */
function writeBulkSummary(
  outputDir: string,
  report: BulkBackwardReport,
  json: boolean | undefined,
  logger: BackwardLogger
): void {
  const summaryPath = path.join(outputDir, json ? '_summary.json' : '_summary.md');
  const content = json ? generateBulkJsonReport(report) : generateBulkMarkdownReport(report);
  fs.writeFileSync(summaryPath, content, 'utf-8');
  logger.info(`\nAggregate report: ${summaryPath}`);
}

function buildEmptyBulkReport(
  sourceRepo: string,
  targetRepo: string,
  language: string,
  model?: string,
  oneSidedFiles: OneSidedFile[] = []
): BulkBackwardReport {
  return buildBulkReport(sourceRepo, targetRepo, language, [], model, [], oneSidedFiles);
}

function resolveReportPath(outputDir: string, file: string, json: boolean): string {
  const ext = json ? '.json' : '.md';
  // JSON sidecars live in .resync/ subfolder; markdown reports stay in outputDir
  const dir = json ? path.join(outputDir, '.resync') : outputDir;
  return `${reportStem(dir, file)}${ext}`;
}

/**
 * Find the run --resume continues: one of the same source and language (#175).
 *
 * Checks (in order):
 * 1. If options.output itself contains .resync/_progress.json → that run, or an error
 * 2. If options.output contains backward-* subdirs → the last started that matches
 * 3. Otherwise → error (nothing to resume from)
 *
 * The checkpoint decides, not the folder's name. One that names no source and
 * language, from an older version, or that cannot be read may be another
 * edition's run, so it is never resumed.
 */
function findResumableRun(
  outputPath: string,
  sourceName: string,
  language: string,
  logger: BackwardLogger
): { outputDir: string; progress: BulkProgress } {
  const hasCheckpoint = (dir: string) => fs.existsSync(path.join(dir, '.resync', '_progress.json'));
  const wanted = `${sourceName} in ${language}`;
  const unnamed = 'its checkpoint, from an older version, does not name its source and language';
  /** Why a run is not the one to resume, or undefined when it is. */
  const mismatch = (progress: BulkProgress | null): string | undefined => {
    if (!progress) return 'its checkpoint cannot be read';
    if (!progress.source || !progress.language) return unnamed;
    if (progress.source === sourceName && progress.language === language) return undefined;
    return `it is a run of ${progress.source} in ${progress.language}`;
  };
  const refusal = (what: string, runs: Array<{ dir: string; reason?: string }>) =>
    new Error(
      `${what}:\n` +
        runs.map((run) => `  ${run.dir}: ${run.reason}`).join('\n') +
        '\nRun without --resume to start a new run in a folder of its own.' +
        (runs.some((run) => run.reason === unnamed)
          ? ` Or, if the older run is one of ${wanted}, add "source": "${sourceName}" and ` +
            `"language": "${language}" to its .resync/_progress.json, and resume it.`
          : '')
    );

  // Case 1: Direct path to a run directory (user pointed --output at the backward-* folder)
  if (hasCheckpoint(outputPath)) {
    const progress = readProgress(outputPath, logger);
    const reason = mismatch(progress);
    if (progress && !reason) return { outputDir: outputPath, progress };
    throw refusal(`Cannot resume this run as ${wanted}`, [{ dir: outputPath, reason }]);
  }

  // Case 2: Repo-scoped subfolder (e.g., ./reports/lecture-python-intro) — find most recent run
  const repoScopedPath = path.join(outputPath, sourceName);
  const searchPath = fs.existsSync(repoScopedPath) ? repoScopedPath : outputPath;

  if (fs.existsSync(searchPath)) {
    const runs = fs
      .readdirSync(searchPath)
      .filter((d) => d.startsWith('backward-') && hasCheckpoint(path.join(searchPath, d)))
      .map((d) => {
        const dir = path.join(searchPath, d);
        const progress = readProgress(dir, logger);
        return { dir, progress, reason: mismatch(progress) };
      });
    // By start time: the names do not sort by it, with a language and a run
    // number after the date (`-10` sorts before `-2`).
    const started = (p: BulkProgress | null) => Date.parse(p?.startedAt ?? '') || 0;
    const [latest] = runs
      .filter((run) => !run.reason)
      .sort((a, b) => started(b.progress) - started(a.progress));
    if (latest?.progress) return { outputDir: latest.dir, progress: latest.progress };
    if (runs.length > 0) throw refusal(`No run of ${wanted} to resume in ${searchPath}`, runs);
  }

  throw new Error(
    `No resumable run found in ${outputPath}. ` +
      'Run without --resume first, or point --output to a specific backward-* folder.'
  );
}
