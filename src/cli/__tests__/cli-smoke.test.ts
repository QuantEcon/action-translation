/**
 * CLI Smoke Tests
 *
 * Invoke the CLI binary as an external process to validate:
 * - Argument parsing
 * - --help output
 * - --version output
 * - --dry-run and --test modes (no LLM calls)
 * - Error exit codes for missing arguments
 *
 * These tests use the compiled dist/cli/index.js — run `npm run build:cli` first.
 */

import { execFile, execFileSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

const CLI = path.resolve(__dirname, '../../../dist/cli/index.js');
const SRC = path.resolve(__dirname, '../../../src');

/**
 * Newest mtime under src/, skipping test files — they are excluded from the
 * build (tsconfig excludes **\/*.test.ts), so editing them cannot stale dist/.
 */
function newestSourceMtime(dir: string): number {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestSourceMtime(full));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      newest = Math.max(newest, fs.statSync(full).mtimeMs);
    }
  }
  return newest;
}

beforeAll(() => {
  if (!fs.existsSync(CLI)) {
    throw new Error(
      `CLI binary not found at ${CLI}. Run \`npm run build\` before running smoke tests.`
    );
  }
  // A stale binary makes every test below meaningless: they would validate
  // whatever the last build happened to leave behind, not the current source.
  if (newestSourceMtime(SRC) > fs.statSync(CLI).mtimeMs) {
    throw new Error(`${CLI} is older than src/. Run \`npm run build\` before running smoke tests.`);
  }
});

function run(args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile('node', [CLI, ...args], { timeout: 10_000 }, (error, stdout, stderr) => {
      resolve({
        stdout: stdout?.toString() ?? '',
        stderr: stderr?.toString() ?? '',
        code: error ? ((error as any).code ?? 1) : 0,
      });
    });
  });
}

// ============================================================================
// Basic CLI
// ============================================================================

describe('CLI smoke tests', () => {
  it('--version prints version number', async () => {
    const { stdout, code } = await run(['--version']);
    expect(code).toBe(0);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('--help lists all commands', async () => {
    const { stdout, code } = await run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('backward');
    expect(stdout).toContain('forward');
    expect(stdout).toContain('status');
    expect(stdout).toContain('review');
    expect(stdout).toContain('init');
  });

  it('unknown command exits with error', async () => {
    const { stderr, code } = await run(['nonexistent']);
    expect(code).not.toBe(0);
    expect(stderr).toContain('nonexistent');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // status command
  // ──────────────────────────────────────────────────────────────────────────

  describe('status command', () => {
    it('status --help shows options', async () => {
      const { stdout, code } = await run(['status', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--source');
      expect(stdout).toContain('--target');
    });

    // The rules are unit-tested (statusFailure); this pins the exit code (#175).
    it('status -f exits 1 for a file neither repository has, after the table', async () => {
      const args = ['-s', '/tmp', '-t', '/tmp', '-l', 'zh-cn', '-f', 'a_typo.md'];
      const { code, stdout, stderr } = await run(['status', ...args, '--json']);
      expect(code).toBe(1);
      expect(JSON.parse(stdout).entries[0].status).toBe('NOT_FOUND');
      expect(stderr).toContain("❌ a_typo.md is in neither repository's docs folder.");
    });

    // process.exit() drops what a pipe has not taken yet: on macOS, all past
    // the first 64 KB, so a failed run's JSON did not parse. Linux writes pipes
    // at once, so this passes there either way.
    it('status --json arrives whole from a run that exits 1', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-json-'));
      try {
        const [source, target] = ['source', 'target'].map((repo) => path.join(root, repo));
        const names = Array.from({ length: 500 }, (_, i) => `lecture_${i}_${'x'.repeat(100)}`);
        const toc = (files: string[]) =>
          `format: jb-book\nroot: intro\nchapters:\n${files.map((f) => `- file: ${f}\n`).join('')}`;
        for (const [repo, files] of [
          [source, names],
          [target, ['other']],
        ] as const) {
          fs.mkdirSync(repo);
          fs.writeFileSync(path.join(repo, '_toc.yml'), toc([...files]));
          for (const file of ['intro', ...files]) {
            fs.writeFileSync(path.join(repo, `${file}.md`), `# ${file}\n`);
          }
        }
        fs.rmSync(path.join(target, 'intro.md'));
        const args = ['-s', source, '-t', target, '-d', '.', '-l', 'fr', '--write-state', '--json'];
        const { code, stdout } = await run(['status', ...args]);
        expect(code).toBe(1);
        expect(stdout.length).toBeGreaterThan(64 * 1024);
        expect(JSON.parse(stdout).entries.length).toBeGreaterThan(500);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    // A folder with no ToC has no lecture set, so a bulk run stops there and
    // says why (#449); before, it reported 0 files and exited 0.
    it('status exits 1 with the reader’s message when the source has no docs folder', async () => {
      const { code, stderr } = await run([
        'status',
        '-s',
        '/nonexistent/path',
        '-t',
        '/tmp',
        '-l',
        'zh-cn',
      ]);
      expect(code).toBe(1);
      expect(stderr).toContain(
        'SOURCE: the docs folder /nonexistent/path/lectures does not exist\n' +
          "A bulk run takes its lectures from the docs folder's _toc.yml"
      );
      // The operator's to fix, not a crash: no stack under the message.
      expect(stderr).not.toContain('at readRepoLectures');
    });

    // The carried-change guard is unit-tested in status.test.ts; this pins the
    // CLI wiring, so a dropped `carried: opts.carried` cannot make --carried a
    // silent no-op (#380).
    it('status --write-state refuses an unverifiable sync point until --carried', async () => {
      const git = (repo: string, args: string[]): string => {
        const env: NodeJS.ProcessEnv = {};
        for (const [key, value] of Object.entries(process.env)) {
          if (!key.startsWith('GIT_')) env[key] = value;
        }
        Object.assign(env, {
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        });
        return execFileSync('git', args, { cwd: repo, env, encoding: 'utf-8' });
      };
      const commitFile = (repo: string, rel: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), content, 'utf-8');
        git(repo, ['add', '--all']);
        git(repo, ['commit', '-q', '--no-verify', '--no-gpg-sign', '-m', 'commit']);
      };

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-carried-'));
      try {
        const source = path.join(tmpDir, 'source');
        const target = path.join(tmpDir, 'target');
        for (const repo of [source, target]) {
          fs.mkdirSync(repo);
          git(repo, ['init', '-q']);
        }
        // Source first, so the date guard passes
        commitFile(source, 'lectures/lecture.md', '# Lecture\n\n## One\n\nText.\n');
        commitFile(target, 'lectures/lecture.md', '# 讲座\n\n## 一\n\n文字。\n');
        // Both lecture sets list it (#449)
        for (const repo of [source, target]) {
          fs.writeFileSync(
            path.join(repo, 'lectures', '_toc.yml'),
            'format: jb-book\nroot: lecture\n',
            'utf-8'
          );
        }
        // A sync point the source clone does not have: the guard cannot check it
        fs.mkdirSync(path.join(target, '.translate', 'state'), { recursive: true });
        fs.writeFileSync(
          path.join(target, '.translate', 'state', 'lecture.md.yml'),
          "source-sha: 0123456789abcdef0123456789abcdef01234567\nsynced-at: '2026-10-02'\n" +
            'model: claude-sonnet-5\nmode: NEW\nsection-count: 1\n',
          'utf-8'
        );

        const base = ['status', '-s', source, '-t', target, '-l', 'zh-cn', '--write-state'];
        const refused = await run(base);
        expect(refused.code).toBe(1);
        expect(refused.stderr).toContain('--write-state blocked: 1 file(s) have English changes');

        const confirmed = await run([...base, '--carried']);
        expect(confirmed.code).toBe(0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    // The record is unit-tested in status.test.ts; this pins the banner and
    // the exit code, which the CLI sets from it (#401).
    it('status --write-state exits 1 with no banner when it wrote no state file', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-write-state-'));
      try {
        const source = path.join(tmpDir, 'source');
        const target = path.join(tmpDir, 'target');
        for (const repo of [source, target]) {
          fs.mkdirSync(path.join(repo, 'lectures'), { recursive: true });
          fs.writeFileSync(path.join(repo, 'lectures', 'lecture.md'), '# L\n\n## One\n\nText.\n');
        }

        const base = ['status', '-s', source, '-t', target, '-l', 'zh-cn', '--write-state'];
        const typo = await run([...base, '-f', 'a_typo.md']);
        expect(typo.code).toBe(1);
        expect(typo.stdout).not.toContain('metadata written');
        expect(typo.stdout).toContain(
          '❌ --write-state wrote no state file, and left .translate/config.yml as it was'
        );
        expect(typo.stdout).toContain('⊘ a_typo.md: no state file (not found)');
        expect(fs.existsSync(path.join(target, '.translate', 'config.yml'))).toBe(false);

        const written = await run([...base, '-f', 'lecture.md']);
        expect(written.code).toBe(0);
        expect(written.stdout).toContain(
          `📁 .translate/ metadata written to ${target}: 1 state file(s) and the config`
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // -l, in the commands that read the language from the edition's config
  // ──────────────────────────────────────────────────────────────────────────

  // The resolver is unit-tested in shared-flags.test.ts; this pins its wiring
  // in each command, none of which has a default language (#175).
  describe('target language', () => {
    let tmpDir: string;
    let source: string;
    let target: string;
    let reports: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-language-'));
      source = path.join(tmpDir, 'source');
      target = path.join(tmpDir, 'target');
      reports = path.join(tmpDir, 'reports');
      for (const repo of [source, target]) {
        const lectures = path.join(repo, 'lectures');
        fs.mkdirSync(lectures, { recursive: true });
        fs.writeFileSync(path.join(lectures, '_toc.yml'), 'format: jb-book\nroot: lecture\n');
        fs.writeFileSync(path.join(lectures, 'lecture.md'), '# L\n\n## One\n\nText.\n');
      }
      // Not byte-identical, or triage skips it before the glossary is looked up
      fs.appendFileSync(path.join(target, 'lectures', 'lecture.md'), '\nTexte.\n');
      fs.mkdirSync(path.join(target, '.translate'));
      fs.writeFileSync(
        path.join(target, '.translate', 'config.yml'),
        'source-language: en\ntarget-language: fr\ndocs-folder: lectures\n'
      );
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /** Each command, and where its output names the language it ran as. */
    const commands: Array<[string, (language: string) => RegExp, string[]]> = [
      ['status', (l) => new RegExp(`^Sync Status: source ↔ target \\(${l}\\)$`, 'm'), []],
      ['forward', (l) => new RegExp(`glossary/${l}\\.json`), ['--test', '-f', 'lecture.md']],
      ['backward', (l) => new RegExp(`/source/backward-[0-9-]{10}-${l}$`, 'm'), ['--test']],
    ];

    it.each(commands)(
      '%s runs in the config’s language, or the flag’s with a warning',
      async (command, names, extra) => {
        const base = [command, '-s', source, '-t', target, ...extra];
        if (command === 'backward') base.push('-o', reports);

        const configured = await run(base);
        expect(configured.code).toBe(0);
        expect(configured.stdout).toMatch(names('fr'));
        expect(configured.stderr).not.toContain('-l ');

        const flagged = await run([...base, '-l', 'fa']);
        expect(flagged.code).toBe(0);
        expect(flagged.stdout).toMatch(names('fa'));
        expect(flagged.stderr).toContain("⚠️  -l fa is not this edition's language");
      }
    );

    it.each(commands)('%s refuses to run with no language', async (command, _names, extra) => {
      fs.rmSync(path.join(target, '.translate'), { recursive: true });
      const lecture = path.join(target, 'lectures', 'lecture.md');
      const before = fs.readFileSync(lecture, 'utf-8');

      const { code, stderr } = await run([command, '-s', source, '-t', target, ...extra]);

      expect(code).toBe(1);
      expect(stderr).toContain('❌ No target language. Pass -l <code>');
      expect(stderr).not.toContain('at resolveTargetLanguage');
      expect(fs.readFileSync(lecture, 'utf-8')).toBe(before);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // headingmap command
  // ──────────────────────────────────────────────────────────────────────────

  describe('headingmap command', () => {
    it('exits 1 when a repository lacks the -f file, and 0 for a skip in bulk (#175)', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-headingmap-'));
      try {
        const [source, target] = ['source', 'target'].map((name) => {
          const lectures = path.join(tmpDir, name, 'lectures');
          fs.mkdirSync(lectures, { recursive: true });
          fs.writeFileSync(
            path.join(lectures, '_toc.yml'),
            'format: jb-book\nroot: both\nchapters:\n  - file: untranslated\n'
          );
          fs.writeFileSync(path.join(lectures, 'both.md'), '# L\n\n## One\n\nText.\n');
          return path.join(tmpDir, name);
        });
        fs.writeFileSync(path.join(source, 'lectures', 'untranslated.md'), '# U\n');
        const base = ['headingmap', '-s', source, '-t', target, '--json'];

        const typo = await run([...base, '-f', 'a_typo.md']);
        expect(typo.code).toBe(1);
        expect(JSON.parse(typo.stdout).summary.skipped).toBe(1);
        expect(typo.stderr).toContain('❌ a_typo.md: Source file not found.');

        const untranslated = await run([...base, '-f', 'untranslated.md']);
        expect(untranslated.code).toBe(1);
        expect(untranslated.stderr).toContain('❌ untranslated.md: Target file not found.');

        const bulk = await run(base);
        expect(bulk.code).toBe(0);
        expect(JSON.parse(bulk.stdout).summary).toMatchObject({ generated: 1, skipped: 1 });
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // init command
  // ──────────────────────────────────────────────────────────────────────────

  describe('init command', () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-init-'));
      // Create a minimal source repo with _toc.yml
      const lecturesDir = path.join(tmpDir, 'source', 'lectures');
      fs.mkdirSync(lecturesDir, { recursive: true });
      fs.writeFileSync(
        path.join(lecturesDir, '_toc.yml'),
        `
format: jb-book
root: intro
chapters:
  - file: cobweb
`
      );
      fs.writeFileSync(path.join(lecturesDir, 'intro.md'), '# Intro\n\n## Section\n\nContent.');
      fs.writeFileSync(path.join(lecturesDir, 'cobweb.md'), '# Cobweb\n\n## Model\n\nContent.');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('init --dry-run lists lectures without translating', async () => {
      const target = path.join(tmpDir, 'target');
      const { stdout, code } = await run([
        'init',
        '-s',
        path.join(tmpDir, 'source'),
        '-t',
        target,
        '--target-language',
        'zh-cn',
        '--dry-run',
      ]);
      expect(code).toBe(0);
      expect(stdout).toContain('intro.md');
      expect(stdout).toContain('cobweb.md');
      // Target should not be created (dry-run)
      expect(fs.existsSync(target)).toBe(false);
    });

    it('init --help shows all options', async () => {
      const { stdout, code } = await run(['init', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--target-language');
      expect(stdout).toContain('--localize');
      expect(stdout).toContain('--dry-run');
      expect(stdout).toContain('--glossary');
      expect(stdout).toContain('--parallel');
      expect(stdout).toContain('--skip-existing');
      // rate-check.sh detects a reporting engine by grepping this help for it.
      expect(stdout).toContain('--report-json');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // doctor command
  // ──────────────────────────────────────────────────────────────────────────

  // The check is unit-tested in doctor.test.ts; this pins the flag's wiring and
  // the exit code a required CI check reads (#370).
  describe('doctor command', () => {
    let tmpDir: string;
    const config = (extra = '') =>
      fs.writeFileSync(
        path.join(tmpDir, '.translate', 'config.yml'),
        `source-language: en\ntarget-language: ml\ndocs-folder: lectures\n${extra}`,
        'utf-8'
      );

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-smoke-doctor-'));
      const lectures = path.join(tmpDir, 'lectures');
      fs.mkdirSync(lectures, { recursive: true });
      fs.writeFileSync(
        path.join(lectures, '_toc.yml'),
        'format: jb-book\nroot: intro\nchapters:\n  - file: cobweb\n'
      );
      // No `##` sections, so neither needs a heading-map
      fs.writeFileSync(path.join(lectures, 'intro.md'), '# Introduction\n\nAn English copy.\n');
      fs.writeFileSync(path.join(lectures, 'cobweb.md'), '# 蛛网模型\n\n内容。\n');
      fs.mkdirSync(path.join(tmpDir, '.translate', 'state'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, '.translate', 'state', 'cobweb.md.yml'),
        "source-sha: abc123\nsynced-at: '2026-11-16'\nmodel: claude-sonnet-5\nmode: NEW\n" +
          'section-count: 0\n',
        'utf-8'
      );
      config();
      fs.mkdirSync(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, '.github', 'workflows', 'sync.yml'),
        'uses: QuantEcon/action-translation@v0\n',
        'utf-8'
      );
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('doctor --help shows --require-state', async () => {
      const { stdout, code } = await run(['doctor', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--require-state');
    });

    it('--require-state exits 1 on a lecture without a state file, and 0 once it is declared', async () => {
      const plain = await run(['doctor', '-t', tmpDir]);
      expect(plain.code).toBe(0);
      expect(plain.stdout).toContain('⚠️ .translate/state/: 1/2 files tracked (1 missing)');

      const missing = await run(['doctor', '-t', tmpDir, '--require-state']);
      expect(missing.code).toBe(1);
      expect(missing.stdout).toContain(
        '❌ .translate/state/: --require-state: 1 lecture without a state file'
      );
      expect(missing.stdout).toContain('       intro.md');

      config('state-exceptions:\n  intro.md: English copy until its review round\n');
      const declared = await run(['doctor', '-t', tmpDir, '--require-state', '--json']);
      expect(declared.code).toBe(0);
      const json = JSON.parse(declared.stdout);
      expect(json.requireState).toBe(true);
      expect(
        json.checks.find((c: { name: string }) => c.name === '.translate/state/')
      ).toMatchObject({
        status: 'pass',
        message: '2 lectures covered: 1 with a state file, 1 declared in state-exceptions',
      });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // backward command
  // ──────────────────────────────────────────────────────────────────────────

  describe('backward command', () => {
    it('backward --help shows options', async () => {
      const { stdout, code } = await run(['backward', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--source');
      expect(stdout).toContain('--target');
      expect(stdout).toContain('--file');
      expect(stdout).toContain('--parallel');
    });

    it('backward exits with error when api key missing and not --test', async () => {
      const { code } = await run([
        'backward',
        '-s',
        '/tmp',
        '-t',
        '/tmp',
        '-f',
        'x.md',
        '-o',
        '/tmp',
      ]);
      expect(code).not.toBe(0);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // forward command
  // ──────────────────────────────────────────────────────────────────────────

  describe('forward command', () => {
    it('forward --help shows options', async () => {
      const { stdout, code } = await run(['forward', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--source');
      expect(stdout).toContain('--target');
      expect(stdout).toContain('--github');
      expect(stdout).toContain('--parallel');
      expect(stdout).toContain('--glossary');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // review command
  // ──────────────────────────────────────────────────────────────────────────

  describe('review command', () => {
    it('review --help shows options', async () => {
      const { stdout, code } = await run(['review', '--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('--repo');
      expect(stdout).toContain('--dry-run');
    });
  });
});
