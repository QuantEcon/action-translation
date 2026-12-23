/**
 * Setup Command — Scaffold a new target translation repository
 *
 * Creates a GitHub repo, copies scaffolding files, plants .translate/config.yml,
 * creates the translation sync workflow, and makes an initial commit.
 *
 * Usage:
 *   translate setup --source QuantEcon/lecture-python-intro --target-language zh-cn
 *   translate setup --source QuantEcon/lecture-python-intro --target-language zh-cn --dry-run
 *
 * Pairs with `translate init` for the complete onboarding workflow:
 *   setup → init → push → configure Action
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { writeConfig } from '../translate-state.js';
import { TranslateConfig } from '../types.js';
import { FAILURE_ISSUE_LABEL, TARGET_REPO_LABELS } from '../../contracts.js';

// ============================================================================
// TYPES
// ============================================================================

export interface SetupOptions {
  source: string; // GitHub owner/repo (e.g., "QuantEcon/lecture-python-intro")
  targetLanguage: string; // Target language code (e.g., "zh-cn")
  sourceLanguage: string; // Source language code (default: "en")
  docsFolder: string; // Documentation folder within repos (default: "lectures")
  visibility: 'public' | 'private'; // Repo visibility (default: "public")
  dryRun: boolean; // Preview without creating
  sourceWorkflow?: string; // Path to write source workflow file (optional)
  examplesDir: string; // Packaged canonical workflow templates (<package-root>/examples)
}

export interface SetupResult {
  repoName: string; // e.g., "lecture-python-intro.zh-cn"
  repoFullName: string; // e.g., "QuantEcon/lecture-python-intro.zh-cn"
  localPath: string; // Local clone path
  filesCreated: string[]; // Files written to the repo
  success: boolean;
  error?: string;
}

/**
 * Injectable runner for `gh` CLI calls (testability).
 */
export type GhRunner = (args: string[]) => {
  stdout: string;
  stderr: string;
  status: number | null;
};

/**
 * Injectable runner for `git` CLI calls (testability).
 */
export type GitRunner = (
  args: string[],
  opts?: { cwd?: string }
) => { stdout: string; stderr: string; status: number | null };

// ============================================================================
// RUNNERS (I/O)
// ============================================================================

export function realGhRunner(args: string[]): ReturnType<GhRunner> {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 30_000 }) as {
    stdout: string;
    stderr: string;
    status: number | null;
    error?: Error;
  };
  if (result.error) {
    const err = result.error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT')
      throw new Error('`gh` CLI not found. Install from https://cli.github.com/');
    throw result.error;
  }
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
}

export function realGitRunner(args: string[], opts?: { cwd?: string }): ReturnType<GitRunner> {
  const result = spawnSync('git', args, { encoding: 'utf8', cwd: opts?.cwd, timeout: 30_000 }) as {
    stdout: string;
    stderr: string;
    status: number | null;
    error?: Error;
  };
  if (result.error) throw result.error;
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
}

// ============================================================================
// REPO NAME DERIVATION
// ============================================================================

/**
 * Derive target repo name from source repo + language.
 * "lecture-python-intro" + "zh-cn" → "lecture-python-intro.zh-cn"
 */
export function deriveTargetRepoName(sourceRepo: string, language: string): string {
  // sourceRepo is "owner/repo" — extract the repo part
  const repoName = sourceRepo.includes('/') ? sourceRepo.split('/')[1] : sourceRepo;
  return `${repoName}.${language}`;
}

/**
 * Extract owner from "owner/repo" format.
 */
function extractOwner(sourceRepo: string): string {
  if (!sourceRepo.includes('/')) {
    throw new Error(`Source must be in owner/repo format (got "${sourceRepo}")`);
  }
  return sourceRepo.split('/')[0];
}

// ============================================================================
// WORKFLOW TEMPLATES
// ============================================================================

/**
 * Generate the SOURCE repository workflow YAML.
 * Triggers on merged PRs that touch docs files — creates translation PRs in TARGET.
 */

// Strip leading `./`//`/` and trailing slashes from a docs-folder value.
// The `g` flag and `\/+` matter: without them only one decoration comes off,
// and `./lectures/` or `lectures//` leaves a broken double slash behind.
function trimDocsFolder(docsFolder: string): string {
  return docsFolder.replace(/^\.?\/+|\/+$/g, '');
}

// Normalize docsFolder for workflow path filters.
// When docs are at repo root, emit '**/*.md' instead of broken patterns.
function normalizePathsFilter(docsFolder: string): string {
  const trimmed = trimDocsFolder(docsFolder);
  return trimmed === '' || trimmed === '.' ? '**/*.md' : `${trimmed}/**/*.md`;
}

// The table of contents the action syncs lives at <docs-folder>/_toc.yml; a bare
// `_toc.yml` filter matches only a file at the repository root, which the action
// ignores, so a TOC-only PR would never start a sync (#382).
function normalizeTocFilter(docsFolder: string): string {
  const trimmed = trimDocsFolder(docsFolder);
  return trimmed === '' || trimmed === '.' ? '_toc.yml' : `${trimmed}/_toc.yml`;
}

export function generateSourceWorkflowYaml(
  targetRepo: string,
  targetLanguage: string,
  docsFolder: string
): string {
  const pathsFilter = normalizePathsFilter(docsFolder);
  const tocFilter = normalizeTocFilter(docsFolder);
  // Echo the cleaned value into the input line too — a decorated folder like
  // `lectures//` should not survive into the scaffolded workflow.
  docsFolder = trimDocsFolder(docsFolder) || '.';
  return `# Auto-generated by \`translate setup\`
# Place this file in the SOURCE repository: .github/workflows/sync-translations.yml
name: Sync Translations

on:
  pull_request:
    types: [closed]
    # Only merges into main sync. Without this, a PR merged into any branch
    # (a long-lived migration branch, say) opens translation PRs for content
    # the published edition does not carry.
    branches: [main]
    paths:
      - '${pathsFilter}'
      - '${tocFilter}'
  issue_comment:
    types: [created]

jobs:
  sync:
    # Merged PRs sync; the issue_comment trigger lets \`\\translate-resync\`
    # on a merged PR retry a failed sync. That path requires all three: a
    # comment on a PR (not a bare issue), the command, and a trusted author —
    # otherwise any account could fire a secrets-bearing run (Anthropic spend
    # plus the PAT) from any comment on the repo.
    #
    # A PR merged from a fork never syncs on its own: GitHub gives a run that a
    # fork's pull request triggers no secrets, so the run is held for approval
    # or fails, and approving it cannot help. Comment \`\\translate-resync\` on
    # the PR as soon as it has merged, before a later merge changes the same
    # files (action-translation#415 and #276).
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.merged == true) ||
      (github.event_name == 'issue_comment' &&
       github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '\\translate-resync') &&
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
          target-repo: ${targetRepo}
          target-language: ${targetLanguage}
          docs-folder: ${docsFolder}
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}
          github-token: \${{ secrets.TRANSLATION_PAT }}
`;
}

/**
 * Read a canonical workflow template from the packaged examples/ directory.
 * The templates are the single source the docs quote and the drift test locks.
 */
export function loadWorkflowTemplate(examplesDir: string, name: string): string {
  const templatePath = path.join(examplesDir, name);
  try {
    return fs.readFileSync(templatePath, 'utf-8');
  } catch {
    throw new Error(`Cannot read canonical workflow template ${templatePath}`);
  }
}

/**
 * Render the TARGET repository review workflow from the canonical template
 * (examples/review-translations.yml), substituting the per-repo inputs.
 * The target language is deliberately NOT an input: review mode detects it
 * from the repository-name suffix.
 */
export function generateTargetWorkflowYaml(
  template: string,
  sourceRepo: string,
  docsFolder: string,
  sourceLanguage: string = 'en'
): string {
  return substituteWorkflowInputs(template, 'review', [
    ['source-repo', sourceRepo],
    ['source-language', sourceLanguage],
    ['docs-folder', docsFolder],
  ]);
}

/**
 * Render the TARGET repository rebase workflow from the canonical template
 * (examples/rebase-translations.yml), naming the edition's source repository:
 * rebase mode refuses a PR whose metadata names another (#495). It refuses one
 * whose files are outside docs-folder too, which defaults to `lectures/` (#175).
 */
export function generateRebaseWorkflowYaml(
  template: string,
  sourceRepo: string,
  docsFolder: string
): string {
  return substituteWorkflowInputs(template, 'rebase', [
    ['source-repo', sourceRepo],
    ['docs-folder', docsFolder],
  ]);
}

/** Set each `key:` line of a canonical template to its value; a missing line throws. */
function substituteWorkflowInputs(
  template: string,
  workflow: string,
  substitutions: Array<[string, string]>
): string {
  let rendered = template;
  for (const [key, value] of substitutions) {
    const pattern = new RegExp(`^(\\s*${key}:).*$`, 'm');
    if (!pattern.test(rendered)) {
      throw new Error(
        `Canonical ${workflow} workflow template has no \`${key}:\` line to substitute`
      );
    }
    // A function: a `$` in the value is text, not a replacement pattern.
    rendered = rendered.replace(pattern, (_line, start: string) => `${start} '${value}'`);
  }
  return rendered;
}

// ============================================================================
// SCAFFOLDING FILES
// ============================================================================

/**
 * Generate .gitignore content for a translation repo.
 */
function generateGitignore(): string {
  return `# Build outputs
_build/
__pycache__/

# OS files
.DS_Store
Thumbs.db

# Environment
.env

# Translation output the parity guard refused, kept for diagnosis (#364)
.translate/refused/
`;
}

// ============================================================================
// MAIN COMMAND
// ============================================================================

/**
 * Run the setup command — scaffold a new target translation repository.
 */
export async function runSetup(
  options: SetupOptions,
  ghRunner: GhRunner = realGhRunner,
  gitRunner: GitRunner = realGitRunner
): Promise<SetupResult> {
  const owner = extractOwner(options.source);
  const targetRepoName = deriveTargetRepoName(options.source, options.targetLanguage);
  const targetFullName = `${owner}/${targetRepoName}`;
  const localPath = path.resolve(targetRepoName);
  const filesCreated: string[] = [];

  if (options.dryRun) {
    console.log(`\n🔍 DRY RUN — would create:\n`);
    console.log(`  Repository: ${targetFullName} (${options.visibility})`);
    console.log(`  Local clone: ${localPath}`);
    console.log(`  Target repo files:`);
    console.log(`    .translate/config.yml`);
    console.log(`    .github/workflows/review-translations.yml`);
    console.log(`    .github/workflows/rebase-translations.yml`);
    console.log(`    .gitignore`);
    console.log(`    README.md`);
    console.log(`  PR labels (target repo): ${TARGET_REPO_LABELS.join(', ')}`);
    console.log(`  Failure-issue label (source repo): ${FAILURE_ISSUE_LABEL}`);
    if (options.sourceWorkflow) {
      console.log(`  Source repo workflow:`);
      console.log(`    ${options.sourceWorkflow}`);
    }
    console.log('');
    return {
      repoName: targetRepoName,
      repoFullName: targetFullName,
      localPath,
      filesCreated: [
        '.translate/config.yml',
        '.github/workflows/review-translations.yml',
        '.github/workflows/rebase-translations.yml',
        '.gitignore',
        'README.md',
      ],
      success: true,
    };
  }

  // The canonical workflow templates ship in <package-root>/examples — resolved
  // by the entry point (import.meta cannot load under the Jest CJS registry, so
  // the directory is threaded in as an option, like the glossary dir).
  const reviewTemplate = loadWorkflowTemplate(options.examplesDir, 'review-translations.yml');
  const rebaseTemplate = loadWorkflowTemplate(options.examplesDir, 'rebase-translations.yml');

  // Step 1: Create GitHub repo and clone
  console.log(`\n📦 Creating repository ${targetFullName}…`);
  const createResult = ghRunner([
    'repo',
    'create',
    targetFullName,
    `--${options.visibility}`,
    '--clone',
    '--description',
    `${options.targetLanguage} translation of ${options.source}`,
  ]);

  if (createResult.status !== 0) {
    return {
      repoName: targetRepoName,
      repoFullName: targetFullName,
      localPath,
      filesCreated,
      success: false,
      error: `gh repo create failed: ${createResult.stderr.trim()}`,
    };
  }

  // Step 2: Write scaffolding files
  console.log(`📁 Writing scaffolding files…`);

  // .translate/config.yml
  const config: TranslateConfig = {
    'source-language': options.sourceLanguage,
    'target-language': options.targetLanguage,
    'docs-folder': options.docsFolder,
  };
  writeConfig(localPath, config);
  filesCreated.push('.translate/config.yml');

  // .github/workflows/review-translations.yml (TARGET repo)
  const workflowDir = path.join(localPath, '.github', 'workflows');
  fs.mkdirSync(workflowDir, { recursive: true });
  const workflowDocsFolder = trimDocsFolder(options.docsFolder) || '.';
  const targetWorkflowContent = generateTargetWorkflowYaml(
    reviewTemplate,
    options.source,
    workflowDocsFolder,
    options.sourceLanguage
  );
  fs.writeFileSync(
    path.join(workflowDir, 'review-translations.yml'),
    targetWorkflowContent,
    'utf-8'
  );
  filesCreated.push('.github/workflows/review-translations.yml');

  // .github/workflows/rebase-translations.yml (TARGET repo), naming the source.
  fs.writeFileSync(
    path.join(workflowDir, 'rebase-translations.yml'),
    generateRebaseWorkflowYaml(rebaseTemplate, options.source, workflowDocsFolder),
    'utf-8'
  );
  filesCreated.push('.github/workflows/rebase-translations.yml');

  // .gitignore
  fs.writeFileSync(path.join(localPath, '.gitignore'), generateGitignore(), 'utf-8');
  filesCreated.push('.gitignore');

  // README.md
  const readmeContent = `# ${targetRepoName}\n\n${options.targetLanguage} translation of [${options.source}](https://github.com/${options.source}).\n\nGenerated by [\`translate setup\`](https://github.com/QuantEcon/action-translation).\n`;
  fs.writeFileSync(path.join(localPath, 'README.md'), readmeContent, 'utf-8');
  filesCreated.push('README.md');

  // Step 3: Initial commit
  console.log(`📝 Making initial commit…`);
  gitRunner(['add', '.'], { cwd: localPath });
  gitRunner(['commit', '-m', `Initial scaffold for ${options.targetLanguage} translation`], {
    cwd: localPath,
  });

  // Step 4: Push
  console.log(`🚀 Pushing to origin…`);
  const pushResult = gitRunner(['push', '-u', 'origin', 'main'], { cwd: localPath });
  if (pushResult.status !== 0) {
    // Try HEAD (in case default branch isn't main)
    const fallbackResult = gitRunner(['push', '-u', 'origin', 'HEAD'], { cwd: localPath });
    if (fallbackResult.status !== 0) {
      console.error(`❌ Push failed. You may need to push manually from ${localPath}`);
      return {
        repoName: targetRepoName,
        repoFullName: targetFullName,
        localPath,
        filesCreated,
        success: false,
      };
    }
  }

  console.log(`\n✅ Repository created: ${targetFullName}`);
  console.log(`   Local path: ${localPath}`);

  // Step 5: Bootstrap the labels the pipeline gates on. `gh pr create --label`
  // fails outright on a missing label, the Action's label call degrades to a
  // PR the review workflow never fires on, and no code path created these
  // until now (#162). `--force` makes each call idempotent.
  console.log(`🏷️  Creating PR labels…`);
  for (const label of TARGET_REPO_LABELS) {
    const labelResult = ghRunner(['label', 'create', label, '-R', targetFullName, '--force']);
    if (labelResult.status !== 0) {
      console.warn(
        `⚠️  Could not create label '${label}' — run manually: gh label create ${label} -R ${targetFullName} --force`
      );
    }
  }
  // The failure-issue label lives in the SOURCE repo, where failed syncs open issues.
  const failureLabelResult = ghRunner([
    'label',
    'create',
    FAILURE_ISSUE_LABEL,
    '-R',
    options.source,
    '--force',
  ]);
  if (failureLabelResult.status !== 0) {
    console.warn(
      `⚠️  Could not create label '${FAILURE_ISSUE_LABEL}' in ${options.source} — run manually: gh label create ${FAILURE_ISSUE_LABEL} -R ${options.source} --force`
    );
  }

  // Step 6 (optional): Write source workflow file
  if (options.sourceWorkflow) {
    const sourceWorkflowContent = generateSourceWorkflowYaml(
      targetFullName,
      options.targetLanguage,
      options.docsFolder
    );
    const sourceWorkflowPath = path.resolve(options.sourceWorkflow);
    fs.mkdirSync(path.dirname(sourceWorkflowPath), { recursive: true });
    fs.writeFileSync(sourceWorkflowPath, sourceWorkflowContent, 'utf-8');
    filesCreated.push(options.sourceWorkflow);
    console.log(`   Source workflow written to: ${sourceWorkflowPath}`);
  }

  console.log(`\nNext steps:`);
  console.log(`  1. Translate content:`);
  console.log(
    `     translate init -s /path/to/${options.source.split('/')[1]} -t ${localPath} --target-language ${options.targetLanguage}`
  );
  console.log(`  2. Add secrets to SOURCE repo (${options.source}):`);
  console.log(`     gh secret set ANTHROPIC_API_KEY -R ${options.source}`);
  console.log(`     gh secret set TRANSLATION_PAT -R ${options.source}`);
  console.log(`  3. Add secrets to TARGET repo (${targetFullName}):`);
  console.log(`     gh secret set ANTHROPIC_API_KEY -R ${targetFullName}`);
  if (!options.sourceWorkflow) {
    console.log(`  4. Add sync workflow to SOURCE repo:`);
    console.log(`     Copy the workflow template from docs/user/quickstart.md into`);
    console.log(`     ${options.source}/.github/workflows/sync-translations.yml`);
    console.log(`     Or re-run setup with --source-workflow on the initial invocation.`);
  }
  console.log('');

  return {
    repoName: targetRepoName,
    repoFullName: targetFullName,
    localPath,
    filesCreated,
    success: true,
  };
}
