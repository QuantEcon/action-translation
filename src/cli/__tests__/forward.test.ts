/**
 * Tests for the forward command orchestrator.
 *
 * Uses --test mode (no real LLM calls) and temp directories
 * for file I/O tests.
 *
 * The forward command uses whole-file RESYNC: triage → whole-file RESYNC → output.
 * Section-level matching and reconstruction are no longer performed.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import { resyncSingleFile } from '../commands/forward.js';
import { ForwardOptions } from '../types.js';

// ── helpers ────────────────────────────────────────────────────────────────

function makeOptions(overrides: Partial<ForwardOptions> = {}): ForwardOptions {
  return {
    source: '/tmp/source',
    target: '/tmp/target',
    docsFolder: 'lectures',
    language: 'zh-cn',
    sourceLanguage: 'en',
    model: 'claude-sonnet-4-6',
    test: true,
    apiKey: 'test-key',
    ...overrides,
  };
}

/** Quiet logger that suppresses output */
const silentLogger = {
  info: (_msg: string) => {},
  warn: (_msg: string) => {},
  error: (_msg: string) => {},
};

/**
 * Create a temp directory with SOURCE and TARGET files.
 */
function createTempFixture(opts: {
  sourceContent: string;
  targetContent: string;
  filename?: string;
  docsFolder?: string;
}): { sourceRepo: string; targetRepo: string; filename: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forward-test-'));
  const filename = opts.filename ?? 'test.md';
  const docsFolder = opts.docsFolder ?? 'lectures';

  const sourceDir = path.join(tmpDir, 'source', docsFolder);
  const targetDir = path.join(tmpDir, 'target', docsFolder);
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });

  fs.writeFileSync(path.join(sourceDir, filename), opts.sourceContent, 'utf-8');
  fs.writeFileSync(path.join(targetDir, filename), opts.targetContent, 'utf-8');

  return {
    sourceRepo: path.join(tmpDir, 'source'),
    targetRepo: path.join(tmpDir, 'target'),
    filename,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

/** Make a fixture's source folder a git repository with every file committed. */
function commitAll(repo: string): void {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  for (const args of [
    ['init', '-q'],
    ['add', '--all'],
    [...identity, 'commit', '-q', '--no-verify', '--no-gpg-sign', '-m', 'Add lectures'],
  ]) {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  }
}

// =============================================================================
// resyncSingleFile — test mode triage
// =============================================================================

describe('resyncSingleFile', () => {
  describe('triage phase', () => {
    it('skips files with "aligned" in name (IDENTICAL verdict)', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nContent',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n内容',
        filename: 'aligned-test.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.triageResult.verdict).toBe('IDENTICAL');
        expect(result.summary.resynced).toBe(0);
      } finally {
        fixture.cleanup();
      }
    });

    it('skips files with "i18n" in name (I18N_ONLY verdict)', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Intro\n\nContent',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 介绍\n\n内容',
        filename: 'i18n-changes.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.triageResult.verdict).toBe('I18N_ONLY');
      } finally {
        fixture.cleanup();
      }
    });

    it('proceeds with CONTENT_CHANGES for regular files', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section A\n\nEnglish content here.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分A\n\n中文内容。',
        filename: 'cobweb.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.triageResult.verdict).toBe('CONTENT_CHANGES');
        // Whole-file resync: output should contain the test marker
        expect(result.outputContent).toBeDefined();
        expect(result.outputContent).toContain('[TEST RESYNC]');
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe('whole-file resync', () => {
    it('produces output content in test mode', async () => {
      const fixture = createTempFixture({
        sourceContent:
          '---\ntitle: Test\n---\n\n# Title\n\n## Section A\n\nContent A\n\n## Section B\n\nContent B',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## A翻译\n\n翻译A\n\n## B翻译\n\n翻译B',
        filename: 'multi-section.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.triageResult.verdict).toBe('CONTENT_CHANGES');
        expect(result.outputContent).toBeDefined();
        // Test mode wraps target content with [TEST RESYNC] marker
        expect(result.outputContent).toContain('[TEST RESYNC]');
        expect(result.outputContent).toContain('翻译A');
        expect(result.outputContent).toContain('翻译B');
      } finally {
        fixture.cleanup();
      }
    });

    it('writes output to target file on disk', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'disk-write.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.outputContent).toBeDefined();

        // Verify file was written to disk
        const targetPath = path.join(fixture.targetRepo, 'lectures', fixture.filename);
        const written = fs.readFileSync(targetPath, 'utf-8');
        expect(written).toContain('[TEST RESYNC]');
      } finally {
        fixture.cleanup();
      }
    });

    it('writes a file that ends with a newline (#116)', async () => {
      // Fixture content is unterminated, like the trimmed model response —
      // without the fix the written file reproduces `\ No newline at end of
      // file`, which every Track B resync PR diff carried.
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'newline-write.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        const targetPath = path.join(fixture.targetRepo, 'lectures', fixture.filename);
        const written = fs.readFileSync(targetPath, 'utf-8');
        expect(written.endsWith('\n')).toBe(true);
        expect(written.endsWith('\n\n')).toBe(false);
      } finally {
        fixture.cleanup();
      }
    });

    // Adopted from PR #232 (@LunaMeerkats): pin that already-terminated
    // content survives byte-for-byte — CRLF included, since `endsWith('\n')`
    // is true for `\r\n` and must not earn a second terminator.
    it.each([
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ])('preserves an existing %s ending byte-for-byte (#116)', async (label, ending) => {
      const targetContent = `---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。${ending}`;
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent,
        filename: `preserve-${label.toLowerCase()}.md`,
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        const expected = `[TEST RESYNC]\n${targetContent}`;
        const targetPath = path.join(fixture.targetRepo, 'lectures', fixture.filename);
        expect(result.outputContent).toBe(expected);
        expect(fs.readFileSync(targetPath, 'utf-8')).toBe(expected);
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe('the state file (#378)', () => {
    it('counts a state file it could not write as an error, keeping the translation', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'state-write.md',
      });
      // A file where the state folder should be: the state write throws.
      fs.mkdirSync(path.join(fixture.targetRepo, '.translate'), { recursive: true });
      fs.writeFileSync(path.join(fixture.targetRepo, '.translate', 'state'), 'not a folder');
      const errors: string[] = [];

      try {
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          makeOptions({ source: fixture.sourceRepo, target: fixture.targetRepo }),
          { ...silentLogger, error: (msg: string) => errors.push(msg) }
        );

        expect(result.summary.errors).toBe(1);
        expect(result.summary.resynced).toBe(0);
        expect(errors).toEqual([
          expect.stringMatching(
            /state-write\.md was written, but \.translate\/state\/state-write\.md\.yml was not: /
          ),
        ]);
        const written = path.join(fixture.targetRepo, 'lectures', fixture.filename);
        expect(fs.readFileSync(written, 'utf-8')).toContain('[TEST RESYNC]');
      } finally {
        fixture.cleanup();
      }
    });

    // An editor's sign-off, which the engine does not own (#290).
    const SIGN_OFF = 'reviewed:\n  by: an-editor\n  date: 2026-11-20\n';
    const seedState = (targetRepo: string, file: string, content: string): string => {
      const statePath = path.join(targetRepo, '.translate', 'state', `${file}.yml`);
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      fs.writeFileSync(statePath, content, 'utf-8');
      return statePath;
    };
    const okGitRunner = (args: string[], _cwd: string) => {
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return { stdout: 'main', stderr: '', status: 0 };
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        return { stdout: '', stderr: '', status: 1 };
      }
      return { stdout: '', stderr: '', status: 0 };
    };
    const okGhRunner = () => ({
      stdout: 'https://github.com/Org/Repo/pull/3',
      stderr: '',
      status: 0,
    });

    it.each([
      ['on disk', undefined],
      ['in the --github commit', 'Org/Repo'],
    ])('keeps the keys the engine does not own, %s (#290)', async (_where, github) => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'signed.md',
      });
      const statePath = seedState(
        fixture.targetRepo,
        'signed.md',
        'source-sha: old\nmode: NEW\n' + SIGN_OFF
      );

      try {
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          makeOptions({ source: fixture.sourceRepo, target: fixture.targetRepo, github }),
          silentLogger,
          okGhRunner,
          okGitRunner
        );

        expect(result.summary.errors).toBe(0);
        const written = fs.readFileSync(statePath, 'utf-8');
        expect(written).toContain('mode: RESYNC\n');
        expect(written).not.toContain('source-sha: old');
        expect(written.endsWith(SIGN_OFF)).toBe(true);
      } finally {
        fixture.cleanup();
      }
    });

    it.each([
      ['on disk', undefined],
      ['in the --github commit', 'Org/Repo'],
    ])(
      'overwrites a state file that is not a YAML mapping, %s, with a warning (#290)',
      async (_where, github) => {
        const fixture = createTempFixture({
          sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
          targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
          filename: 'broken.md',
        });
        const statePath = seedState(fixture.targetRepo, 'broken.md', '- not\n- a mapping\n');
        const warnings: string[] = [];

        try {
          const result = await resyncSingleFile(
            fixture.filename,
            fixture.sourceRepo,
            fixture.targetRepo,
            'lectures',
            makeOptions({ source: fixture.sourceRepo, target: fixture.targetRepo, github }),
            { ...silentLogger, warn: (msg: string) => warnings.push(msg) },
            okGhRunner,
            okGitRunner
          );

          expect(result.summary.errors).toBe(0);
          expect(fs.readFileSync(statePath, 'utf-8')).toContain('mode: RESYNC\n');
          expect(warnings).toContainEqual(
            '  broken.md: .translate/state/broken.md.yml was not a YAML mapping of keys to ' +
              'values, so it was overwritten: any keys it held besides the ones sync writes are gone'
          );
        } finally {
          fixture.cleanup();
        }
      }
    );

    it('fails the --github file when the existing state file cannot be read (#290)', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'unread.md',
      });
      // A folder where the state file should be: reading it throws.
      fs.mkdirSync(path.join(fixture.targetRepo, '.translate', 'state', 'unread.md.yml'), {
        recursive: true,
      });
      const errors: string[] = [];
      const gitCalls: string[][] = [];

      try {
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          makeOptions({
            source: fixture.sourceRepo,
            target: fixture.targetRepo,
            github: 'Org/Repo',
          }),
          { ...silentLogger, error: (msg: string) => errors.push(msg) },
          okGhRunner,
          (args, cwd) => {
            gitCalls.push(args);
            return okGitRunner(args, cwd);
          }
        );

        expect(result.summary.errors).toBe(1);
        expect(result.prUrl).toBeUndefined();
        expect(gitCalls).toEqual([]);
        expect(errors).toEqual([
          expect.stringMatching(
            /^ {2}unread\.md: could not read \.translate\/state\/unread\.md\.yml, so its keys could not be kept: .*EISDIR/
          ),
        ]);
      } finally {
        fixture.cleanup();
      }
    });

    it('warns when the source clone has no commit for the lecture', async () => {
      // createTempFixture makes plain folders, not git clones.
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'no-commit.md',
      });
      const warnings: string[] = [];

      try {
        await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          makeOptions({ source: fixture.sourceRepo, target: fixture.targetRepo }),
          { ...silentLogger, warn: (msg: string) => warnings.push(msg) }
        );

        expect(warnings).toContainEqual(
          expect.stringContaining('no-commit.md: the source clone has no commit for it')
        );
      } finally {
        fixture.cleanup();
      }
    });

    it('warns when the English it translated has uncommitted changes (#175)', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nNew content.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n旧内容。',
        filename: 'edited.md',
      });
      const resync = async () => {
        const warnings: string[] = [];
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          makeOptions({ source: fixture.sourceRepo, target: fixture.targetRepo }),
          { ...silentLogger, warn: (msg: string) => warnings.push(msg) }
        );
        expect(result.summary.errors).toBe(0);
        return warnings.filter((msg) => msg.includes('uncommitted'));
      };

      try {
        commitAll(fixture.sourceRepo);
        expect(await resync()).toEqual([]);

        fs.appendFileSync(path.join(fixture.sourceRepo, 'lectures', 'edited.md'), '\n\nMore.\n');
        expect(await resync()).toEqual([
          expect.stringMatching(/^ {2}edited\.md: the source clone has uncommitted changes to it/),
        ]);
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe('error handling', () => {
    it('throws on missing source file', async () => {
      const fixture = createTempFixture({
        sourceContent: 'content',
        targetContent: 'content',
        filename: 'exists.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });

        await expect(
          resyncSingleFile(
            'nonexistent.md',
            fixture.sourceRepo,
            fixture.targetRepo,
            'lectures',
            options,
            silentLogger
          )
        ).rejects.toThrow('Source file not found');
      } finally {
        fixture.cleanup();
      }
    });

    it('throws on missing target file', async () => {
      const fixture = createTempFixture({
        sourceContent: 'content',
        targetContent: 'content',
        filename: 'source-only.md',
      });
      // Remove target file
      const targetPath = path.join(fixture.targetRepo, 'lectures', 'source-only.md');
      fs.unlinkSync(targetPath);

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });

        await expect(
          resyncSingleFile(
            'source-only.md',
            fixture.sourceRepo,
            fixture.targetRepo,
            'lectures',
            options,
            silentLogger
          )
        ).rejects.toThrow('Target file not found');
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe('github mode', () => {
    it('calls gh runner when --github is specified', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nContent here.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n翻译内容。',
        filename: 'gh-test.md',
      });

      try {
        let capturedGhArgs: string[] = [];
        const mockGhRunner = (args: string[], _stdin: string) => {
          capturedGhArgs = args;
          return { stdout: 'https://github.com/Org/Repo/pull/1', stderr: '', status: 0 };
        };

        // Mock git runner — returns success for all operations
        const gitCalls: string[][] = [];
        const mockGitRunner = (args: string[], _cwd: string) => {
          gitCalls.push(args);
          // rev-parse --abbrev-ref HEAD → return branch name
          if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
            return { stdout: 'main', stderr: '', status: 0 };
          }
          // rev-parse --verify branchName → branch doesn't exist
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            return { stdout: '', stderr: '', status: 1 };
          }
          // All other git commands succeed
          return { stdout: '', stderr: '', status: 0 };
        };

        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
          github: 'Org/Repo',
          test: true,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger,
          mockGhRunner,
          mockGitRunner
        );

        // In test mode the file triggers CONTENT_CHANGES and whole-file resync
        // produces output, so PR should be created.
        expect(result.outputContent).toBeDefined();
        expect(result.prUrl).toBe('https://github.com/Org/Repo/pull/1');
        expect(capturedGhArgs).toContain('Org/Repo');

        // Verify git operations were called
        const gitOps = gitCalls.map((c) => c[0]);
        expect(gitOps).toContain('rev-parse'); // detect branch
        expect(gitOps).toContain('checkout'); // create branch + switch back
        expect(gitOps).toContain('add'); // stage
        expect(gitOps).toContain('commit'); // commit
        expect(gitOps).toContain('push'); // push

        // The committed bytes end with a newline too — the --github route is
        // the one that produced the 69 `\ No newline at end of file` diffs (#116)
        const committed = fs.readFileSync(
          path.join(fixture.targetRepo, 'lectures', fixture.filename),
          'utf-8'
        );
        expect(committed.endsWith('\n')).toBe(true);
      } finally {
        fixture.cleanup();
      }
    });

    it('removes an earlier refused output once the PR is created, and keeps it when the PR fails (#364)', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nContent here.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n翻译内容。',
        filename: 'stale.md',
      });

      try {
        const mockGitRunner = (args: string[], _cwd: string) => {
          if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
            return { stdout: 'main', stderr: '', status: 0 };
          }
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            return { stdout: '', stderr: '', status: 1 };
          }
          return { stdout: '', stderr: '', status: 0 };
        };
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
          github: 'Org/Repo',
          test: true,
        });
        const stale = path.join(fixture.targetRepo, '.translate', 'refused', 'stale.md');
        fs.mkdirSync(path.dirname(stale), { recursive: true });
        fs.writeFileSync(stale, 'an earlier refusal');
        const run = (status: number) =>
          resyncSingleFile(
            fixture.filename,
            fixture.sourceRepo,
            fixture.targetRepo,
            'lectures',
            options,
            silentLogger,
            () => ({
              stdout: status === 0 ? 'https://github.com/Org/Repo/pull/2' : '',
              stderr: status === 0 ? '' : 'permission denied',
              status,
            }),
            mockGitRunner
          );

        expect((await run(1)).summary.errors).toBe(1);
        expect(fs.existsSync(stale)).toBe(true);

        expect((await run(0)).prUrl).toBe('https://github.com/Org/Repo/pull/2');
        expect(fs.existsSync(stale)).toBe(false);
      } finally {
        fixture.cleanup();
      }
    });

    it('reports error when PR creation fails', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nContent here.',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n翻译内容。',
        filename: 'pr-fail.md',
      });

      try {
        const failGhRunner = (_args: string[], _stdin: string) => {
          return { stdout: '', stderr: 'permission denied', status: 1 };
        };

        const mockGitRunner = (args: string[], _cwd: string) => {
          if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
            return { stdout: 'main', stderr: '', status: 0 };
          }
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            return { stdout: '', stderr: '', status: 1 };
          }
          return { stdout: '', stderr: '', status: 0 };
        };

        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
          github: 'Org/Repo',
          test: true,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger,
          failGhRunner,
          mockGitRunner
        );

        expect(result.summary.errors).toBe(1);
        expect(result.summary.resynced).toBe(0);
        expect(result.prUrl).toBeUndefined();
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe('summary counts', () => {
    it('reports resynced=1 for successful whole-file resync', async () => {
      const fixture = createTempFixture({
        sourceContent:
          '---\ntitle: Test\n---\n\n# Title\n\n## A\n\nContent A\n\n## B\n\nContent B\n\n## C\n\nContent C',
        targetContent:
          '---\ntitle: Test\n---\n\n# 标题\n\n## A翻译\n\n翻译A\n\n## B翻译\n\n翻译B\n\n## 附加\n\n附加内容',
        filename: 'counting.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        // Whole-file mode: summary shows 1 resynced file
        expect(result.summary.resynced).toBe(1);
        expect(result.summary.errors).toBe(0);
        expect(result.summary.unchanged).toBe(0);
        expect(result.summary.new).toBe(0);
        expect(result.summary.removed).toBe(0);
      } finally {
        fixture.cleanup();
      }
    });

    it('reports resynced=0 for skipped files', async () => {
      const fixture = createTempFixture({
        sourceContent: '---\ntitle: Test\n---\n\n# Title\n\n## Section\n\nContent',
        targetContent: '---\ntitle: Test\n---\n\n# 标题\n\n## 部分\n\n内容',
        filename: 'aligned-skip.md',
      });

      try {
        const options = makeOptions({
          source: fixture.sourceRepo,
          target: fixture.targetRepo,
        });
        const result = await resyncSingleFile(
          fixture.filename,
          fixture.sourceRepo,
          fixture.targetRepo,
          'lectures',
          options,
          silentLogger
        );

        expect(result.triageResult.verdict).toBe('IDENTICAL');
        expect(result.summary.resynced).toBe(0);
        expect(result.summary.errors).toBe(0);
      } finally {
        fixture.cleanup();
      }
    });
  });
});
