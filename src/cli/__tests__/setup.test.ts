/**
 * Tests for the setup command
 *
 * Tests repo name derivation, workflow template generation, dry-run mode,
 * and the scaffolding pipeline using injected gh/git runners.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  deriveTargetRepoName,
  generateSourceWorkflowYaml,
  generateRebaseWorkflowYaml,
  generateTargetWorkflowYaml,
  loadWorkflowTemplate,
  runSetup,
  SetupOptions,
  GhRunner,
  GitRunner,
} from '../commands/setup.js';
import { readConfig } from '../translate-state.js';
import { FAILURE_ISSUE_LABEL, TARGET_REPO_LABELS } from '../../contracts.js';

/** The packaged canonical templates — what the CLI entry threads in. */
const EXAMPLES_DIR = path.join(__dirname, '..', '..', '..', 'examples');
const REVIEW_TEMPLATE = loadWorkflowTemplate(EXAMPLES_DIR, 'review-translations.yml');
const REBASE_TEMPLATE = loadWorkflowTemplate(EXAMPLES_DIR, 'rebase-translations.yml');

// ============================================================================
// SETUP
// ============================================================================

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-setup-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ============================================================================
// REPO NAME DERIVATION
// ============================================================================

describe('deriveTargetRepoName', () => {
  test('appends language to repo name', () => {
    expect(deriveTargetRepoName('QuantEcon/lecture-python-intro', 'zh-cn')).toBe(
      'lecture-python-intro.zh-cn'
    );
  });

  test('handles different languages', () => {
    expect(deriveTargetRepoName('QuantEcon/lecture-python-intro', 'fa')).toBe(
      'lecture-python-intro.fa'
    );
  });

  test('handles repo name without owner', () => {
    expect(deriveTargetRepoName('lecture-python-intro', 'zh-cn')).toBe(
      'lecture-python-intro.zh-cn'
    );
  });
});

// ============================================================================
// WORKFLOW TEMPLATE
// ============================================================================

describe('generateSourceWorkflowYaml', () => {
  test('generates a workflow that can fire on merges and resync comments', () => {
    const yaml = generateSourceWorkflowYaml(
      'QuantEcon/lecture-python-intro.zh-cn',
      'zh-cn',
      'lectures'
    );

    expect(yaml).toContain('name: Sync Translations');
    expect(yaml).toContain('pull_request:');
    expect(yaml).toContain('types: [closed]');
    expect(yaml).toContain('issue_comment:');
    expect(yaml).toContain('types: [created]');
    expect(yaml).toContain("startsWith(github.event.comment.body, '\\translate-resync')");
    expect(yaml).toContain('github.event.pull_request.merged == true');
    // #192: the resync clause is a trust gate, not a convenience. Without the
    // author check any account can fire a run that spends Anthropic credits
    // and carries the PAT; without the issue.pull_request check a comment on
    // a plain issue fires it too. workflow-templates.test.ts holds the same
    // line for every documented copy.
    expect(yaml).toContain('github.event.issue.pull_request');
    expect(yaml).toContain(
      'contains(fromJSON(\'["OWNER", "MEMBER", "COLLABORATOR"]\'), github.event.comment.author_association)'
    );
    expect(yaml).toContain('permissions:\n      contents: read');
    expect(yaml).toContain('paths:');
    expect(yaml).toContain("'lectures/**/*.md'");
    expect(yaml).toContain("'lectures/_toc.yml'");
    expect(yaml).not.toMatch(/^\s+- '_toc\.yml'/m);
    expect(yaml).toContain('target-repo: QuantEcon/lecture-python-intro.zh-cn');
    expect(yaml).toContain('target-language: zh-cn');
    expect(yaml).toContain('docs-folder: lectures');
    expect(yaml).toContain('QuantEcon/action-translation@v0');
    // The floating tag, not a pinned @v0.x — the old scaffold shipped @v0.9.0.
    expect(yaml).not.toMatch(/action-translation@v0\.\d/);
    expect(yaml).toContain('actions/checkout@v7');
    expect(yaml).toContain('mode: sync');
    expect(yaml).toContain('${{ secrets.TRANSLATION_PAT }}');
    expect(yaml).not.toContain('repository_dispatch');
  });

  test('uses custom docs-folder in paths filter', () => {
    const yaml = generateSourceWorkflowYaml('Owner/repo.fa', 'fa', 'docs');
    expect(yaml).toContain("'docs/**/*.md'");
    expect(yaml).toContain("'docs/_toc.yml'");
    expect(yaml).toContain('docs-folder: docs');
  });

  test('normalizes root-level and decorated docs-folders in paths filter', () => {
    for (const root of ['.', '/', '']) {
      const yaml = generateSourceWorkflowYaml('Owner/repo.fa', 'fa', root);
      expect(yaml).toContain("'**/*.md'");
      expect(yaml).not.toContain("'./**/*.md'");
      // A root docs folder keeps the bare filter: its TOC is the root one.
      expect(yaml).toMatch(/^\s+- '_toc\.yml'/m);
    }
    // `./lectures/` used to emit a broken `lectures//**/*.md` — the strip
    // regex was missing its `g` flag, so only one decoration came off.
    for (const decorated of ['lectures', 'lectures/', 'lectures//', './lectures/', '/lectures/']) {
      const yaml = generateSourceWorkflowYaml('Owner/repo.fa', 'fa', decorated);
      expect(yaml).toContain("'lectures/**/*.md'");
      expect(yaml).toContain("'lectures/_toc.yml'");
      expect(yaml).not.toContain('//');
    }
  });
});

describe('generateTargetWorkflowYaml', () => {
  test('renders the canonical template with substituted inputs', () => {
    const yaml = generateTargetWorkflowYaml(
      REVIEW_TEMPLATE,
      'QuantEcon/lecture-python-programming',
      'docs',
      'fr'
    );

    expect(yaml).toContain('name: Review Translations');
    expect(yaml).toContain('types: [opened, synchronize, labeled, reopened]');
    expect(yaml).toContain("github.event.label.name == 'action-translation'");
    expect(yaml).toContain('pull-requests: write');
    expect(yaml).toContain('group: review-translations-${{ github.event.pull_request.number }}');
    expect(yaml).toContain('mode: review');
    expect(yaml).toContain("source-repo: 'QuantEcon/lecture-python-programming'");
    expect(yaml).toContain("source-language: 'fr'");
    expect(yaml).toContain("docs-folder: 'docs'");
    expect(yaml).toContain('QuantEcon/action-translation@v0');
    expect(yaml).not.toMatch(/action-translation@v0\.\d/);
    expect(yaml).toContain('actions/checkout@v7');
    // Review mode has no target-language input — it detects from the repo suffix.
    expect(yaml).not.toContain('target-language');
  });

  test('rendering the template with its own example values is the identity', () => {
    const yaml = generateTargetWorkflowYaml(
      REVIEW_TEMPLATE,
      'QuantEcon/lecture-python-intro',
      'lectures',
      'en'
    );
    expect(yaml).toBe(REVIEW_TEMPLATE);
  });

  // In a replacement string `$1` is the matched key and `$&` the whole line.
  test('writes a value with a $ in it as it is (#90)', () => {
    const yaml = generateTargetWorkflowYaml(REVIEW_TEMPLATE, 'Owner/repo', 'docs$1/$&', 'en');
    expect(yaml).toContain("docs-folder: 'docs$1/$&'\n");
  });

  test('throws when the template loses a substitution key', () => {
    const broken = REVIEW_TEMPLATE.replace(/^\s*source-repo:.*$/m, '');
    expect(() => generateTargetWorkflowYaml(broken, 'Owner/repo', 'lectures')).toThrow(
      /no `source-repo:` line/
    );
  });
});

describe('generateRebaseWorkflowYaml (#495)', () => {
  test('names the source repository and the docs folder, and changes nothing else', () => {
    const yaml = generateRebaseWorkflowYaml(
      REBASE_TEMPLATE,
      'QuantEcon/lecture-python.myst',
      'book'
    );
    expect(yaml).toContain("source-repo: 'QuantEcon/lecture-python.myst'");
    expect(yaml).not.toContain('lecture-python-intro');
    expect(yaml).toBe(
      REBASE_TEMPLATE.replace(
        "source-repo: 'QuantEcon/lecture-python-intro'",
        "source-repo: 'QuantEcon/lecture-python.myst'"
      ).replace("docs-folder: 'lectures'", "docs-folder: 'book'")
    );
  });

  test('rendering the template with its own example values is the identity', () => {
    expect(
      generateRebaseWorkflowYaml(REBASE_TEMPLATE, 'QuantEcon/lecture-python-intro', 'lectures')
    ).toBe(REBASE_TEMPLATE);
  });

  test.each(['source-repo', 'docs-folder'])('throws when the template loses its %s line', (key) => {
    const broken = REBASE_TEMPLATE.replace(new RegExp(`^\\s*${key}:.*$`, 'm'), '');
    expect(() => generateRebaseWorkflowYaml(broken, 'Owner/repo', 'lectures')).toThrow(
      `Canonical rebase workflow template has no \`${key}:\` line`
    );
  });
});

// ============================================================================
// DRY RUN
// ============================================================================

describe('runSetup dry-run', () => {
  test('dry run does not create files', async () => {
    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: true,
      examplesDir: EXAMPLES_DIR,
    };

    const result = await runSetup(options);

    expect(result.success).toBe(true);
    expect(result.repoName).toBe('lecture-python-intro.zh-cn');
    expect(result.repoFullName).toBe('QuantEcon/lecture-python-intro.zh-cn');
    expect(result.filesCreated).toContain('.translate/config.yml');
    expect(result.filesCreated).toContain('.github/workflows/review-translations.yml');
    expect(result.filesCreated).toContain('.github/workflows/rebase-translations.yml');

    // No actual files created in dry run
    expect(fs.existsSync(path.join(result.localPath, '.translate'))).toBe(false);
  });
});

// ============================================================================
// FULL SETUP WITH MOCK RUNNERS
// ============================================================================

describe('runSetup with mock runners', () => {
  /** Mock gh runner that simulates gh repo create --clone */
  function mockGhRunner(cloneDir: string): GhRunner {
    return (args: string[]) => {
      // gh repo create → create the local directory (simulating --clone)
      if (args[0] === 'repo' && args[1] === 'create') {
        fs.mkdirSync(cloneDir, { recursive: true });
        // Simulate git init
        fs.mkdirSync(path.join(cloneDir, '.git'), { recursive: true });
      }
      return { stdout: '', stderr: '', status: 0 };
    };
  }

  /** Mock git runner that just succeeds */
  const mockGitRunner: GitRunner = () => ({ stdout: '', stderr: '', status: 0 });

  test('creates repo and scaffolding files', async () => {
    const repoDir = path.join(tmpDir, 'lecture-python-intro.zh-cn');

    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };

    // Override cwd so path.resolve lands inside tmpDir
    const origCwd = process.cwd();
    process.chdir(tmpDir);

    try {
      const result = await runSetup(options, mockGhRunner(repoDir), mockGitRunner);

      expect(result.success).toBe(true);
      expect(result.repoName).toBe('lecture-python-intro.zh-cn');

      // Check .translate/config.yml was created
      const config = readConfig(repoDir);
      expect(config).toBeDefined();
      expect(config?.['target-language']).toBe('zh-cn');
      expect(config?.['docs-folder']).toBe('lectures');

      // Check workflow file (review workflow in target repo)
      const workflowPath = path.join(repoDir, '.github', 'workflows', 'review-translations.yml');
      expect(fs.existsSync(workflowPath)).toBe(true);
      const workflowContent = fs.readFileSync(workflowPath, 'utf-8');
      expect(workflowContent).toContain("source-repo: 'QuantEcon/lecture-python-intro'");
      expect(workflowContent).toContain('mode: review');
      expect(workflowContent).toContain('types: [opened, synchronize, labeled, reopened]');

      // The rebase workflow is the canonical template naming the source (#495),
      // which for this source is the template itself
      const rebasePath = path.join(repoDir, '.github', 'workflows', 'rebase-translations.yml');
      expect(fs.existsSync(rebasePath)).toBe(true);
      expect(fs.readFileSync(rebasePath, 'utf-8')).toBe(
        loadWorkflowTemplate(EXAMPLES_DIR, 'rebase-translations.yml')
      );
      expect(result.filesCreated).toContain('.github/workflows/rebase-translations.yml');

      // Check .gitignore
      expect(fs.existsSync(path.join(repoDir, '.gitignore'))).toBe(true);
      // What the parity guard refuses stays out of git (#364)
      expect(fs.readFileSync(path.join(repoDir, '.gitignore'), 'utf-8')).toContain(
        '\n.translate/refused/\n'
      );

      // Check README
      const readme = fs.readFileSync(path.join(repoDir, 'README.md'), 'utf-8');
      expect(readme).toContain('zh-cn translation');
      expect(readme).toContain('QuantEcon/lecture-python-intro');
    } finally {
      process.chdir(origCwd);
    }
  });

  test('names another source in both target workflows (#495)', async () => {
    const repoDir = path.join(tmpDir, 'lecture-python.myst.fr');
    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python.myst',
      targetLanguage: 'fr',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };
    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const result = await runSetup(options, mockGhRunner(repoDir), mockGitRunner);
      expect(result.success).toBe(true);
      for (const workflow of ['review-translations.yml', 'rebase-translations.yml']) {
        const content = fs.readFileSync(
          path.join(repoDir, '.github', 'workflows', workflow),
          'utf-8'
        );
        expect(content).toContain("source-repo: 'QuantEcon/lecture-python.myst'");
        expect(content).not.toContain("source-repo: 'QuantEcon/lecture-python-intro'");
      }
    } finally {
      process.chdir(origCwd);
    }
  });

  // Rebase mode refuses a PR whose files are outside docs-folder, so without
  // the edition's own it takes `lectures/` and rebases nothing (#175)
  test.each([
    ['book', 'book'],
    ['book/part//', 'book/part'],
    ['.', '.'],
  ])('writes --docs-folder %s into both target workflows', async (docsFolder, written) => {
    const repoDir = path.join(tmpDir, 'lecture-python.myst.fr');
    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python.myst',
      targetLanguage: 'fr',
      sourceLanguage: 'en',
      docsFolder,
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };
    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const result = await runSetup(options, mockGhRunner(repoDir), mockGitRunner);
      expect(result.success).toBe(true);
      for (const workflow of ['review-translations.yml', 'rebase-translations.yml']) {
        const content = fs.readFileSync(
          path.join(repoDir, '.github', 'workflows', workflow),
          'utf-8'
        );
        expect(content.match(/^ *docs-folder:.*$/gm)).toEqual([
          `          docs-folder: '${written}'`,
        ]);
      }
    } finally {
      process.chdir(origCwd);
    }
  });

  test('reports error on gh repo create failure', async () => {
    const failGhRunner: GhRunner = () => ({
      stdout: '',
      stderr: 'repository already exists',
      status: 1,
    });

    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };

    const origCwd = process.cwd();
    process.chdir(tmpDir);

    try {
      const result = await runSetup(options, failGhRunner, mockGitRunner);

      expect(result.success).toBe(false);
      expect(result.error).toContain('repository already exists');
    } finally {
      process.chdir(origCwd);
    }
  });

  test('returns success: false when git push fails', async () => {
    const repoDir = path.join(tmpDir, 'lecture-python-intro.zh-cn');

    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };

    const origCwd = process.cwd();
    process.chdir(tmpDir);

    // Git runner that fails on push commands
    const failPushGitRunner: GitRunner = (args: string[]) => {
      if (args[0] === 'push') {
        return { stdout: '', stderr: 'push failed', status: 1 };
      }
      return { stdout: '', stderr: '', status: 0 };
    };

    try {
      const result = await runSetup(options, mockGhRunner(repoDir), failPushGitRunner);
      expect(result.success).toBe(false);
    } finally {
      process.chdir(origCwd);
    }
  });

  test('bootstraps the pipeline labels in target and source repos (#162)', async () => {
    const repoDir = path.join(tmpDir, 'lecture-python-intro.zh-cn');
    const ghCalls: string[][] = [];
    const recordingGh: GhRunner = (args) => {
      ghCalls.push(args);
      if (args[0] === 'repo' && args[1] === 'create') {
        fs.mkdirSync(repoDir, { recursive: true });
        fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
      }
      return { stdout: '', stderr: '', status: 0 };
    };

    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      examplesDir: EXAMPLES_DIR,
    };

    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const result = await runSetup(options, recordingGh, mockGitRunner);
      expect(result.success).toBe(true);

      const labelCalls = ghCalls.filter((a) => a[0] === 'label' && a[1] === 'create');
      // Every target-repo label, then the failure-issue label in the source repo.
      expect(labelCalls.map((a) => a[2])).toEqual([...TARGET_REPO_LABELS, FAILURE_ISSUE_LABEL]);
      for (const call of labelCalls) {
        expect(call).toContain('--force'); // idempotent re-runs
      }
      const failureCall = labelCalls[labelCalls.length - 1];
      expect(failureCall).toContain('QuantEcon/lecture-python-intro'); // source, not target
      const targetCalls = labelCalls.slice(0, -1);
      for (const call of targetCalls) {
        expect(call).toContain('QuantEcon/lecture-python-intro.zh-cn');
      }
    } finally {
      process.chdir(origCwd);
    }
  });

  test('writes source workflow when --source-workflow is set', async () => {
    const repoDir = path.join(tmpDir, 'lecture-python-intro.zh-cn');
    const sourceWorkflowPath = path.join(
      tmpDir,
      'source-repo',
      '.github',
      'workflows',
      'sync-translations.yml'
    );

    const options: SetupOptions = {
      source: 'QuantEcon/lecture-python-intro',
      targetLanguage: 'zh-cn',
      sourceLanguage: 'en',
      docsFolder: 'lectures',
      visibility: 'public',
      dryRun: false,
      sourceWorkflow: sourceWorkflowPath,
      examplesDir: EXAMPLES_DIR,
    };

    const origCwd = process.cwd();
    process.chdir(tmpDir);

    try {
      const result = await runSetup(options, mockGhRunner(repoDir), mockGitRunner);

      expect(result.success).toBe(true);

      // Check source workflow was written
      expect(fs.existsSync(sourceWorkflowPath)).toBe(true);
      const content = fs.readFileSync(sourceWorkflowPath, 'utf-8');
      expect(content).toContain('name: Sync Translations');
      expect(content).toContain('pull_request:');
      expect(content).toContain('types: [closed]');
      expect(content).toContain('target-repo: QuantEcon/lecture-python-intro.zh-cn');
      expect(content).toContain('mode: sync');
    } finally {
      process.chdir(origCwd);
    }
  });
});
