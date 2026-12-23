#!/usr/bin/env node
/**
 * Translate CLI — Entry Point
 *
 * Commands:
 * - init:          Bulk-translate a new project (Phase 5)
 * - backward:      Two-stage analysis → suggestion reports
 * - forward:       Translate SOURCE changes to TARGET
 * - status:        Show sync status overview
 * - review:        Interactive review of backward suggestions
 * - setup:         Scaffold a new target translation repository
 */

import * as path from 'path';
import { fileURLToPath } from 'url';
import chalk from 'chalk';
import { Command } from 'commander';
import { runBackwardSingleFile, runBackwardBulk } from './commands/backward.js';
import {
  runStatus,
  formatStatusTable,
  formatStatusJson,
  formatWriteStateSummary,
  StatusOptions,
  statusFailure,
  writeStateFailed,
} from './commands/status.js';
import { runReview, ReviewOptions } from './commands/review.js';
import { runForwardBulk, runForwardSingleFile } from './commands/forward.js';
import { runInit, InitOptions } from './commands/init.js';
import { runSetup, SetupOptions } from './commands/setup.js';
import {
  runHeadingmap,
  formatHeadingmapTable,
  formatHeadingmapJson,
  HeadingmapOptions,
} from './commands/headingmap.js';
import { DEFAULT_CLAUDE_MODEL } from '../models.js';
import {
  runDoctor,
  formatDoctorTable,
  formatDoctorJson,
  DoctorOptions,
} from './commands/doctor.js';
import { BackwardOptions, ForwardOptions } from './types.js';
import { DEFAULT_RULES, parseLocalizationRules } from '../localization-rules.js';
import { checkGhAvailable } from './issue-creator.js';
import { resolveTargetLanguage } from './shared-flags.js';
import { readConfig } from './translate-state.js';
import { LectureSetError } from '../lecture-set.js';

// Read version from package.json — use createRequire since JSON imports
// need import assertions which aren't stable in all Node versions.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { version } = require('../../package.json');

// Packaged glossaries live at <package-root>/glossary, alongside dist/. Resolve
// them relative to this module, never to process.cwd() — no edition repository
// carries a glossary, so a CWD-relative lookup silently found nothing whenever
// the CLI was run from anywhere but an action-translation checkout (#149).
// This stays in the entry point deliberately: `import.meta.url` cannot be loaded
// by the Jest CJS module registry, so the directory is threaded into the
// commands as an option and the resolution logic lives in a testable module.
const CLI_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUILT_IN_GLOSSARY_DIR = path.resolve(CLI_DIR, '..', '..', 'glossary');
// Canonical workflow templates (<package-root>/examples) — threaded into
// `setup` the same way, and for the same Jest-CJS reason, as the glossary dir.
const EXAMPLES_DIR = path.resolve(CLI_DIR, '..', '..', 'examples');

const program = new Command();

program
  .name('translate')
  .description('Translate and sync documentation between source and target repositories')
  .version(version);

/**
 * Terminal failure: print the message, then the stack the catch sites used to
 * discard (#160/F29 — without it a crash in a bulk run reads as one message
 * with no pointer into the code), and exit non-zero. A lecture set the reader
 * refuses (no `_toc.yml`, #449) is the operator's to fix, not a crash: its
 * message says what to do, and a stack would only bury it.
 */
function fail(error: unknown): never {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.stack && !(error instanceof LectureSetError)) {
    console.error(chalk.dim(error.stack));
  }
  process.exit(1);
}

/**
 * Validate --min-confidence value: must be a number in [0, 1].
 */
function validateMinConfidence(raw: string): number {
  const value = parseFloat(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    console.error(`❌ --min-confidence must be a number between 0 and 1 (got "${raw}")`);
    process.exit(1);
  }
  return value;
}

/**
 * Validate --parallel value: must be an integer in [1, 10].
 */
function validateParallel(raw: string): number {
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 1 || value > 10) {
    console.error('❌ --parallel must be between 1 and 10');
    process.exit(1);
  }
  return value;
}

/**
 * Resolve source language: CLI flag > .translate/config.yml > default ('en').
 * @param cliValue - The value from the CLI flag, or undefined if not explicitly set.
 */
function resolveSourceLanguage(cliValue: string | undefined, targetPath: string): string {
  // If user explicitly set a value, use it
  if (cliValue !== undefined) return cliValue;
  // Check .translate/config.yml
  const config = readConfig(targetPath);
  if (config?.['source-language']) return config['source-language'];
  return 'en';
}

/** The `-l` help of the commands that read the language from the edition's config. */
const TARGET_LANGUAGE_HELP =
  'Target language code (default: target-language in the target .translate/config.yml)';

/**
 * Resolve target language: CLI flag > .translate/config.yml > error.
 * The warning goes to stderr, so `--json` output stays JSON.
 */
function targetLanguage(cliValue: string | undefined, targetPath: string): string {
  try {
    return resolveTargetLanguage(cliValue, targetPath, (msg) => console.error(`⚠️  ${msg}`));
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

/**
 * Parse --exclude into an array. Supports comma-separated and repeated flags.
 */
function collectExclude(value: string, previous: string[]): string[] {
  return previous.concat(
    value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

// ─── backward command ───────────────────────────────────────────────────────

program
  .command('backward')
  .description('Analyze target translation for improvements worth backporting to source')
  .requiredOption('-s, --source <path>', 'Path to SOURCE (English) repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET (translated) repository')
  .option('-f, --file <filename>', 'Analyze a single file (relative to docs-folder)')
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option('-l, --language <code>', TARGET_LANGUAGE_HELP)
  .option('--source-language <code>', 'Source language code')
  .option(
    '-o, --output <path>',
    'Output directory (or .md/.json file path for single-file mode)',
    './reports'
  )
  .option('-m, --model <model>', 'Claude model to use', DEFAULT_CLAUDE_MODEL)
  .option('--json', 'Output reports as JSON', false)
  .option('--test', 'Use deterministic mock responses (no LLM calls)', false)
  .option('--min-confidence <number>', 'Minimum confidence for reporting', '0.6')
  .option(
    '--exclude <pattern>',
    'Exclude files by docs-relative path; * at either end matches any text (repeatable, comma-separated)',
    collectExclude,
    []
  )
  .option('--resume', 'Continue the last bulk run of the same source and language', false)
  .option('-j, --parallel <n>', 'Number of parallel translations (default: 5)', '5')
  .action(async (opts) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey && !opts.test) {
      console.error('❌ ANTHROPIC_API_KEY environment variable is required (or use --test)');
      process.exit(1);
    }

    const parallel = validateParallel(opts.parallel);

    const options: BackwardOptions & { apiKey: string } = {
      source: opts.source,
      target: opts.target,
      file: opts.file,
      docsFolder: opts.docsFolder,
      language: targetLanguage(opts.language, opts.target),
      sourceLanguage: resolveSourceLanguage(opts.sourceLanguage, opts.target),
      output: opts.output,
      model: opts.model,
      json: opts.json,
      test: opts.test,
      minConfidence: validateMinConfidence(opts.minConfidence),
      parallel,
      apiKey: apiKey || 'test-key',
    };

    if (opts.file) {
      // Single file mode
      try {
        const report = await runBackwardSingleFile(options);
        const backportCount = report.suggestions.filter(
          (s) => s.recommendation === 'BACKPORT'
        ).length;

        if (backportCount > 0) {
          const outputLabel = /\.(md|json)$/i.test(opts.output) ? opts.output : `${opts.output}/`;
          console.log(
            `\n✅ Found ${backportCount} suggestion(s). Report written to ${outputLabel}`
          );
        } else {
          console.log('\n✅ No backport suggestions found.');
        }
      } catch (error) {
        fail(error);
      }
    } else {
      // Bulk mode
      try {
        const report = await runBackwardBulk(options, undefined, opts.exclude, opts.resume);
        // A run with errored files must not exit 0 — that reads as "analysis
        // complete" when part of the corpus was never analyzed (#160/F39).
        if ((report.filesErrored ?? 0) > 0) {
          console.error(
            `\n❌ ${report.filesErrored} file(s) failed — rerun with --resume to retry them.`
          );
          process.exit(1);
        }
      } catch (error) {
        fail(error);
      }
    }
  });

// ─── status command ─────────────────────────────────────────────────────────

program
  .command('status')
  .description('Show sync status overview (no LLM calls)')
  .requiredOption('-s, --source <path>', 'Path to SOURCE (English) repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET (translated) repository')
  .option('-f, --file <filename>', 'Check a single file (relative to docs-folder)')
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option('-l, --language <code>', TARGET_LANGUAGE_HELP)
  .option('--source-language <code>', 'Source language code (required with --write-state)', 'en')
  .option(
    '--exclude <pattern>',
    'Exclude files by docs-relative path; * at either end matches any text (repeatable, comma-separated)',
    collectExclude,
    []
  )
  .option('--json', 'Output as JSON', false)
  .option('--write-state', 'Bootstrap .translate/ metadata from current state', false)
  .option(
    '--force',
    'Skip every --write-state safety check (sync dates, carried changes, unreadable state files)',
    false
  )
  .option(
    '--carried',
    "With --write-state: confirm the translation carries the English changes since each lecture's recorded sync point",
    false
  )
  .option('--check-sync', 'LLM-based content sync check (requires ANTHROPIC_API_KEY)', false)
  .option('--test', 'Use mock triage responses for --check-sync (no LLM calls)', false)
  .action(async (opts) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (opts.checkSync && !apiKey && !opts.test) {
      console.error(
        '❌ ANTHROPIC_API_KEY environment variable is required for --check-sync (or use --test)'
      );
      process.exit(1);
    }

    const statusOptions: StatusOptions = {
      source: opts.source,
      target: opts.target,
      file: opts.file,
      docsFolder: opts.docsFolder,
      language: targetLanguage(opts.language, opts.target),
      exclude: opts.exclude,
      writeState: opts.writeState,
      sourceLanguage: opts.sourceLanguage,
      force: opts.force,
      carried: opts.carried,
      checkSync: opts.checkSync,
      apiKey: apiKey || 'test-key',
      model: DEFAULT_CLAUDE_MODEL,
      testMode: opts.test,
    };

    try {
      const result = await runStatus(statusOptions);

      if (opts.json) {
        console.log(formatStatusJson(result));
      } else {
        console.log(formatStatusTable(result));
      }

      // With --json the record is in the JSON. Either way, a run that wrote
      // no state file, or failed to write one, exits 1 (#401).
      // Set, not process.exit(): that cuts off JSON still on its way down a pipe.
      if (result.writeState) {
        if (!opts.json) console.log(formatWriteStateSummary(result.writeState, opts.target));
        if (writeStateFailed(result.writeState)) process.exitCode = 1;
      }

      const failure = statusFailure(result);
      if (failure) {
        console.error(`\n❌ ${failure}.`);
        process.exitCode = 1;
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── review command ─────────────────────────────────────────────────────────

program
  .command('review')
  .description('Interactively review backward suggestions and create GitHub Issues')
  .argument(
    '<report-dir>',
    'Path to the backward report directory (must contain a .resync/ subfolder)'
  )
  .option(
    '--repo <owner/repo>',
    'SOURCE repository for Issue creation (e.g. QuantEcon/lecture-python-intro)'
  )
  .option('--dry-run', 'Preview Issues without creating them', false)
  .option('--min-confidence <number>', 'Minimum confidence threshold for suggestions', '0.6')
  .action(async (reportDir: string, opts) => {
    const options: ReviewOptions = {
      reportDir,
      repo: opts.repo,
      dryRun: opts.dryRun,
      minConfidence: validateMinConfidence(opts.minConfidence),
    };
    try {
      await runReview(options);
    } catch (error) {
      fail(error);
    }
  });

// ─── forward command ────────────────────────────────────────────────────────

program
  .command('forward')
  .description('Resync TARGET translations to match current SOURCE (forward resync)')
  .requiredOption('-s, --source <path>', 'Path to SOURCE (English) repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET (translated) repository')
  .option('-f, --file <filename>', 'Resync a single file (relative to docs-folder)')
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option('-l, --language <code>', TARGET_LANGUAGE_HELP)
  .option('--source-language <code>', 'Source language code')
  .option('-m, --model <model>', 'Claude model to use', DEFAULT_CLAUDE_MODEL)
  .option('--test', 'Use deterministic mock responses (no LLM calls)', false)
  .option('--github <owner/repo>', 'Create one PR per file in TARGET repo')
  .option(
    '--glossary <path>',
    'Path to glossary JSON file (default: built-in glossary for the language)'
  )
  .option(
    '--exclude <pattern>',
    'Exclude files by docs-relative path; * at either end matches any text (repeatable, comma-separated)',
    collectExclude,
    []
  )
  .option('-j, --parallel <n>', 'Number of parallel translations (default: 5)', '5')
  .action(async (opts) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey && !opts.test) {
      console.error('❌ ANTHROPIC_API_KEY environment variable is required (or use --test)');
      process.exit(1);
    }

    const parallel = validateParallel(opts.parallel);

    const options: ForwardOptions = {
      source: opts.source,
      target: opts.target,
      file: opts.file,
      docsFolder: opts.docsFolder,
      language: targetLanguage(opts.language, opts.target),
      sourceLanguage: resolveSourceLanguage(opts.sourceLanguage, opts.target),
      model: opts.model,
      test: opts.test,
      github: opts.github,
      parallel,
      apiKey: apiKey || 'test-key',
      glossaryPath: opts.glossary,
      builtInGlossaryDir: BUILT_IN_GLOSSARY_DIR,
    };

    try {
      // Pre-flight: check `gh` CLI before doing any work
      if (opts.github) {
        checkGhAvailable();
      }
      if (opts.file) {
        // Single file mode: prints the outcome, and the API usage even when
        // a paid call throws (#356)
        const { summary } = await runForwardSingleFile(opts.file, options);
        if (summary.errors > 0) {
          process.exit(1);
        }
      } else {
        // Bulk mode
        const results = await runForwardBulk(options, undefined, opts.exclude);
        // Errored files include failed pushes and PR creations — a wave where
        // every PR failed used to exit 0 (#160/F66).
        const errored = results.filter((r) => r.summary.errors > 0).length;
        if (errored > 0) {
          console.error(`\n❌ ${errored} file(s) failed — see the summary above.`);
          process.exit(1);
        }
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── init command ───────────────────────────────────────────────────────────

program
  .command('init')
  .description('Bulk-translate a new project from a local source repository')
  .requiredOption('-s, --source <path>', 'Path to SOURCE (English) repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET directory (will be created)')
  .requiredOption('--target-language <code>', 'Target language code (e.g., zh-cn, fa)')
  .option('--source-language <code>', 'Source language code', 'en')
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option('-m, --model <model>', 'Claude model to use', DEFAULT_CLAUDE_MODEL)
  .option('--batch-delay <ms>', 'Delay between batches in ms (rate limiting)', '1000')
  .option('-j, --parallel <n>', 'Number of parallel translations (default: 1)', '1')
  .option('-f, --file <file>', 'Translate a single lecture file (e.g., cobweb.md)')
  .option(
    '--resume-from <file>',
    'Resume a bulk run from a specific lecture file (e.g., cobweb.md); not with -f'
  )
  .option(
    '--skip-existing',
    'Skip lectures the edition already has; never overwrites a translation',
    false
  )
  .option(
    '--glossary <path>',
    'Path to glossary JSON file (default: built-in glossary for the language)'
  )
  .option(
    '--localize <rules>',
    `Localization rules for code cells (use "none" to disable)`,
    DEFAULT_RULES.join(',')
  )
  .option('--report-json <path>', 'Write a machine-readable run report (JSON) to <path>')
  .option('--dry-run', 'Preview lectures without translating', false)
  .action(async (opts) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey && !opts.dryRun) {
      console.error('❌ ANTHROPIC_API_KEY environment variable is required (or use --dry-run)');
      process.exit(1);
    }

    const batchDelay = parseInt(opts.batchDelay, 10);
    if (!Number.isFinite(batchDelay) || batchDelay < 0) {
      console.error('❌ --batch-delay must be a non-negative integer');
      process.exit(1);
    }

    const parallel = validateParallel(opts.parallel);

    let localizeRules;
    try {
      localizeRules = parseLocalizationRules(opts.localize);
    } catch (error) {
      console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }

    const options: InitOptions = {
      source: opts.source,
      target: opts.target,
      targetLanguage: opts.targetLanguage,
      sourceLanguage: opts.sourceLanguage,
      docsFolder: opts.docsFolder,
      model: opts.model,
      batchDelay,
      parallel,
      file: opts.file,
      resumeFrom: opts.resumeFrom,
      skipExisting: opts.skipExisting,
      glossaryPath: opts.glossary,
      builtInGlossaryDir: BUILT_IN_GLOSSARY_DIR,
      localize: localizeRules,
      dryRun: opts.dryRun,
      apiKey: apiKey || '',
      reportJson: opts.reportJson,
    };

    try {
      const stats = await runInit(options);
      if (stats.failureCount > 0) {
        process.exit(1);
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── doctor command ─────────────────────────────────────────────────────────

program
  .command('doctor')
  .description('Check health of a target translation repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET (translated) repository')
  .option('-s, --source <path>', 'Path to SOURCE (English) repository (enables cross-repo checks)')
  .option('-d, --docs-folder <folder>', 'Documentation folder (overrides .translate/config.yml)')
  .option('--check-gh', 'Check gh CLI availability and authentication', false)
  .option(
    '--require-state',
    'Fail on a lecture without a state file unless .translate/config.yml declares it under ' +
      'state-exceptions, a declared one with a state file, a state file without a lecture, ' +
      'or an unreadable one (for a required CI check)',
    false
  )
  .option('--json', 'Output as JSON', false)
  .action(async (opts) => {
    const doctorOptions: DoctorOptions = {
      target: opts.target,
      source: opts.source,
      docsFolder: opts.docsFolder,
      checkGh: opts.checkGh,
      json: opts.json,
      requireState: opts.requireState,
    };

    try {
      const result = await runDoctor(doctorOptions);

      if (opts.json) {
        console.log(formatDoctorJson(result));
      } else {
        console.log(formatDoctorTable(result));
      }

      // Exit 1 if any check failed (for CI/scripting)
      if (result.summary.fail > 0) {
        process.exit(1);
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── headingmap command ─────────────────────────────────────────────────────

program
  .command('headingmap')
  .description(
    'Generate heading-maps by comparing source and target section headings (no LLM calls)'
  )
  .requiredOption('-s, --source <path>', 'Path to SOURCE (English) repository')
  .requiredOption('-t, --target <path>', 'Path to TARGET (translated) repository')
  .option(
    '-f, --file <filename>',
    'Generate heading-map for a single file (relative to docs-folder)'
  )
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option(
    '--exclude <pattern>',
    'Exclude files by docs-relative path; * at either end matches any text (repeatable, comma-separated)',
    collectExclude,
    []
  )
  .option('--json', 'Output as JSON', false)
  .option('--dry-run', 'Show what heading-maps would be generated without modifying files', false)
  .action(async (opts) => {
    const options: HeadingmapOptions = {
      source: opts.source,
      target: opts.target,
      docsFolder: opts.docsFolder,
      file: opts.file,
      exclude: opts.exclude,
      dryRun: opts.dryRun,
    };

    try {
      const result = await runHeadingmap(options);

      if (opts.json) {
        console.log(formatHeadingmapJson(result));
      } else {
        console.log(formatHeadingmapTable(result, opts.dryRun));
      }

      // A bulk run skips a file one repository lacks and passes; the file -f
      // names is the whole run (#175).
      if (opts.file && result.summary.skipped > 0) {
        console.error(`\n❌ ${opts.file}: ${result.results[0].warnings.join('; ')}.`);
        process.exitCode = 1;
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── setup command ──────────────────────────────────────────────────────────

program
  .command('setup')
  .description('Scaffold a new target translation repository')
  .requiredOption(
    '--source <owner/repo>',
    'Source repository (e.g., QuantEcon/lecture-python-intro)'
  )
  .requiredOption('--target-language <code>', 'Target language code (e.g., zh-cn, fa)')
  .option('--source-language <code>', 'Source language code', 'en')
  .option('-d, --docs-folder <folder>', 'Documentation folder within repos', 'lectures')
  .option('--visibility <type>', 'Repository visibility (public or private)', 'public')
  .option('--source-workflow <path>', 'Write the source repo sync workflow to this file path')
  .option('--dry-run', 'Preview what would be created without doing it', false)
  .action(async (opts) => {
    // Pre-flight: check gh CLI
    if (!opts.dryRun) {
      checkGhAvailable();
    }

    if (opts.visibility !== 'public' && opts.visibility !== 'private') {
      console.error('❌ --visibility must be "public" or "private"');
      process.exit(1);
    }

    const setupOptions: SetupOptions = {
      source: opts.source,
      targetLanguage: opts.targetLanguage,
      sourceLanguage: opts.sourceLanguage,
      docsFolder: opts.docsFolder,
      visibility: opts.visibility,
      dryRun: opts.dryRun,
      sourceWorkflow: opts.sourceWorkflow,
      examplesDir: EXAMPLES_DIR,
    };

    try {
      const result = await runSetup(setupOptions);
      if (!result.success) {
        console.error(`\n❌ ${result.error}`);
        process.exit(1);
      }
    } catch (error) {
      fail(error);
    }
  });

// ─── Parse and run ─────────────────────────────────────────────────────────

program.parse();
