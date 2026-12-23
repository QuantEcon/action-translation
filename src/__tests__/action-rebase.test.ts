/**
 * Rebase mode's write, run end to end in the built bundle (#280).
 *
 * git-commit.test.ts covers the commit module against a mock Octokit. The
 * rebase itself, `runRebase` and `rebaseSinglePR`, lives in `src/index.ts`,
 * which runs the action as soon as it is loaded, so no test can import it
 * (#169). This file runs the built bundle, dist-action/index.js, in a child
 * Node process against the fake GitHub API in
 * src/test-support/action-bundle-runner.cjs, as action-sync-scope.test.ts does
 * for sync mode, and pins what a rebase does:
 *
 * - every read of the edition is made at the `main` SHA pinned when the PR's
 *   rebase began, except the rebase cache's reads of the PR branch and of the
 *   PR's old baseline;
 * - the branch moves once, to one commit whose only parent is that SHA, and
 *   never to the SHA itself, and nothing is written or deleted through the
 *   contents API;
 * - the PR is read back after the move, and one that is no longer open fails
 *   the run;
 * - a rebuilt tree equal to `main`'s closes the PR with a comment, and moves
 *   nothing;
 * - a commit that cannot be built fails the run with the branch untouched.
 *
 * It runs the bundle, so it needs `npm run build` first, as CI does. GitHub
 * and the model host are both fakes, on names that never resolve. The sibling
 * PR carries a ToC change and a removed lecture, which need no model call, and
 * the runner counts every request to the model host.
 */

import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..');
const BUNDLE = path.join(ROOT, 'dist-action', 'index.js');
const RUNNER = path.join(ROOT, 'src', 'test-support', 'action-bundle-runner.cjs');
// The runner fakes GitHub with undici's MockAgent; see action-sync-scope.test.ts.
const UNDICI = require.resolve('undici');

// =============================================================================
// SCENARIO FIXTURES
// =============================================================================

const SOURCE_REPO = 'QuantEcon/source';
const EDITION = 'QuantEcon/edition.ml';
/** Hosts that never resolve, so nothing could reach a real service. */
const GITHUB_API = 'https://api.github.invalid';
const MODEL_HOST = 'https://anthropic.invalid';

/** The edition PR whose merge starts the rebase. */
const MERGED_PR = 31;
/** The open sibling PR that shares a file with it. */
const SIBLING_PR = 32;
const SIBLING_BRANCH = 'translation-sync-2026-11-01T00-00-00-pr-12';
/** The source commit the sibling translates. */
const SOURCE_SHA = 'feed000000000000000000000000000000000000';
/** The edition's `main` when the sibling was opened: its rebase-cache baseline. */
const OLD_BASE = '01d0000000000000000000000000000000000000';
/** `OLD_BASE` as messages print it. */
const OLD_BASE_SHORT = OLD_BASE.slice(0, 7);
/** The edition's `main` now, as the fake reports it, and the tree it points at. */
const BASE = 'base000';
const BASE_TREE = `tree-of-${BASE}`;

const TOC_BEFORE = 'format: jb-book\nroot: intro\nchapters:\n  - file: a\n  - file: old\n';
const TOC_AFTER = 'format: jb-book\nroot: intro\nchapters:\n  - file: a\n';
const OLD_LECTURE = '# പഴയത്\n\nഉള്ളടക്കം.\n';
const STATE = [
  'source-sha: 1111111',
  'synced-at: "2026-10-01"',
  'model: claude-sonnet-5',
  'mode: NEW',
  'section-count: 1',
  '',
].join('\n');

const METADATA = {
  schemaVersion: 1,
  sourceRepo: SOURCE_REPO,
  sourcePR: 12,
  mode: 'sync',
  sourceCommitSha: SOURCE_SHA,
  targetBaseSha: OLD_BASE,
  sourceLanguage: 'en',
  targetLanguage: 'ml',
  claudeModel: 'claude-sonnet-5',
  files: [
    { path: 'lectures/_toc.yml', type: 'toc' },
    { path: 'lectures/old.md', type: 'removed' },
  ],
};
/** A sibling PR's body, carrying `metadata`. */
function bodyFor(metadata: object): string {
  return [
    'Translation sync for source PR #12.',
    '',
    '<!-- translation-sync-metadata',
    JSON.stringify(metadata, null, 2),
    '-->',
    '',
  ].join('\n');
}
const SIBLING_BODY = bodyFor(METADATA);

interface Scenario {
  mergedPrFiles: Array<{ filename: string; status: string }>;
  openPulls: Array<{
    number: number;
    /** `repo` left out is a branch in the edition itself; set it for a fork, or null. */
    head: { ref: string; sha: string; repo?: { full_name: string } | null };
    /** Left out, the PR targets `main`. */
    base?: { ref: string };
    body: string;
  }>;
  /** As `target`, without the plain-path and array forms. */
  source: Record<string, string | { status: number }>;
  /** A path absent here answers 404; `{ status }` fails the read with that status. */
  target: Record<string, string | { status: number }>;
  /** What an open PR reads back as, in turn when a list; `ref` is a renamed head branch. */
  pullStates?: Record<string, string | Array<string | { state: string; ref: string }>>;
  treeUnchanged?: boolean;
  gitFailures?: { trees?: number; commits?: number; refs?: number };
  /** The files an open PR changes on GitHub, by its number; one not listed changes none. */
  pullFiles?: Record<string, string[] | { status: number }>;
  /** The edition's whole tree at a commit, by its SHA. */
  commits?: Record<
    string,
    | Record<string, string | { content: string; mode: string; type?: string }>
    | { status: number }
    | { truncated: Record<string, string> }
  >;
  /** Where `main` and a PR's branch parted. */
  mergeBase?: string;
  /** The model's replies, in turn; with none, every model call fails. */
  modelReplies?: string[];
  /**
   * The source's commit comparisons, by `<base>...<head>`: a status string, or
   * `{ status }` to fail the request. One not listed answers 404.
   */
  compare?: Record<string, string | { status: number }>;
}

function rebaseScenario(extra: Partial<Scenario> = {}): Scenario {
  return {
    mergedPrFiles: [{ filename: 'lectures/_toc.yml', status: 'modified' }],
    openPulls: [
      { number: SIBLING_PR, head: { ref: SIBLING_BRANCH, sha: 'head000' }, body: SIBLING_BODY },
    ],
    source: { [`lectures/_toc.yml@${SOURCE_SHA}`]: TOC_AFTER },
    target: {
      'lectures/_toc.yml': TOC_BEFORE,
      'lectures/old.md': OLD_LECTURE,
      '.translate/state/old.md.yml': STATE,
    },
    ...extra,
  };
}

// =============================================================================
// RUNNING THE BUNDLE
// =============================================================================

interface RunLog {
  requests: string[];
  writes: unknown[];
  deletes: unknown[];
  comments: Array<{ on: string; body: string }>;
  trees: Array<{ base_tree: string; tree: Array<Record<string, unknown>> }>;
  commits: Array<{ message: string; tree: string; parents: string[] }>;
  refUpdates: Array<{ ref: string; sha: string; force: boolean }>;
  pullUpdates: Array<{ number: number; state?: string }>;
  modelRequests: number;
  modelPrompts: string[];
  unmocked: string[];
  mockKept: boolean;
  crash: string | null;
}

interface BundleRun {
  name: string;
  status: number | null;
  stdout: string;
  stderr: string;
  log?: RunLog;
}

let bundleChecked = false;
let tmpRoot: string | undefined;

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

/** Newest mtime of a file the build compiles, as action-sync-scope.test.ts reckons it. */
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

/** Fail with the fix when the bundle is missing or older than src/. */
function requireCurrentBundle(): void {
  if (bundleChecked) return;
  if (!fs.existsSync(BUNDLE)) {
    throw new Error(`${BUNDLE} not found. Run \`npm run build\` before running these tests.`);
  }
  if (newestSourceMtime(path.join(ROOT, 'src')) > fs.statSync(BUNDLE).mtimeMs) {
    throw new Error(
      `${BUNDLE} is older than src/. Run \`npm run build\` before running these tests.`
    );
  }
  bundleChecked = true;
}

/**
 * Run the bundle in rebase mode, as the edition's workflow does when the
 * merged PR closes. Its environment is built from scratch, never inherited.
 */
function runRebase(
  name: string,
  scenario: Scenario,
  inputs: Record<string, string> = {}
): BundleRun {
  requireCurrentBundle();
  tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), 'action-rebase-'));
  const dir = fs.mkdtempSync(path.join(tmpRoot, `${name}-`));
  const file = (base: string, content: string) => {
    const p = path.join(dir, base);
    fs.writeFileSync(p, content);
    return p;
  };

  const event = {
    action: 'closed',
    pull_request: {
      number: MERGED_PR,
      merged: true,
      head: { ref: 'translation-sync-2026-10-31T00-00-00-pr-11' },
      base: { ref: 'main' },
    },
    repository: { default_branch: 'main' },
  };
  const scenarioPath = file('scenario.json', JSON.stringify(scenario));
  const eventPath = file('event.json', JSON.stringify(event));
  const logPath = path.join(dir, 'log.json');

  const env: NodeJS.ProcessEnv = {
    UNDICI_PATH: UNDICI,
    BUNDLE_PATH: BUNDLE,
    ANTHROPIC_BASE_URL: MODEL_HOST,
    GITHUB_API_URL: GITHUB_API,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: eventPath,
    // Rebase mode runs in the edition; the runner learns the source separately.
    GITHUB_REPOSITORY: EDITION,
    RUNNER_SOURCE_REPO: SOURCE_REPO,
    'INPUT_TARGET-REPO': EDITION,
    GITHUB_STEP_SUMMARY: file('summary.md', ''),
    GITHUB_OUTPUT: file('output.txt', ''),
    INPUT_MODE: 'rebase',
    'INPUT_DOCS-FOLDER': 'lectures',
    'INPUT_ANTHROPIC-API-KEY': 'test-key',
    'INPUT_GITHUB-TOKEN': 'test-token',
    TMPDIR: dir,
    ...inputs,
  };
  for (const variable of ['PATH', 'HOME']) {
    const value = process.env[variable];
    if (value !== undefined) env[variable] ??= value;
  }

  const child = spawnSync(process.execPath, [RUNNER, scenarioPath, logPath], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });

  let log: RunLog | undefined;
  try {
    log = JSON.parse(fs.readFileSync(logPath, 'utf8')) as RunLog;
  } catch {
    log = undefined;
  }
  return {
    name,
    status: child.status,
    stdout: child.stdout ?? '',
    stderr: child.stderr ?? '',
    log,
  };
}

/** The run's own record, to read beside a failed assertion. */
function describeRun(run: BundleRun): string {
  const quote = (text: string) =>
    text.trimEnd() === ''
      ? '│ (empty)'
      : text
          .trimEnd()
          .split('\n')
          .map((line) => `│ ${line}`)
          .join('\n');
  return [
    `── bundle run "${run.name}": exit status ${run.status}`,
    '── requests:',
    quote((run.log?.requests ?? []).join('\n')),
    '── stdout:',
    quote(run.stdout),
    '── stderr:',
    quote(run.stderr),
  ].join('\n');
}

/**
 * The run's log, after the checks every rebase run must pass. A run makes no
 * model call unless the test says how many.
 */
function checkedLog(run: BundleRun, expectedStatus: number, modelRequests = 0): RunLog {
  const where = `\n${describeRun(run)}`;
  if (!run.log) throw new Error(`the runner left no log${where}`);
  if (run.log.crash) throw new Error(`the bundle crashed: ${run.log.crash}${where}`);
  if (run.status !== expectedStatus) {
    throw new Error(`exit status ${run.status}, expected ${expectedStatus}${where}`);
  }
  expect(run.log.unmocked).toEqual([]);
  expect(run.log.mockKept).toBe(true);
  expect(run.log.modelRequests).toBe(modelRequests);
  // Nothing reaches the branch through the contents API any more.
  expect(run.log.writes).toEqual([]);
  expect(run.log.deletes).toEqual([]);
  expect(run.log.requests.filter((line) => /^(PUT|DELETE) /.test(line))).toEqual([]);
  return run.log;
}

const editionReads = (log: RunLog) =>
  log.requests.filter((line) => line.startsWith(`GET /repos/${EDITION}/contents/`));

// =============================================================================
// TESTS
// =============================================================================

describe('rebase mode, run in the built bundle', () => {
  it('reads the edition at the pinned main and moves the branch once, to one commit on it', () => {
    const run = runRebase('moved', rebaseScenario());
    const log = checkedLog(run, 0);

    // Every read of the edition carries a ref; all but the rebase cache's are at BASE.
    const reads = editionReads(log);
    expect(reads.filter((line) => !line.includes('?ref='))).toEqual([]);
    expect(reads.filter((line) => !line.endsWith(`?ref=${BASE}`)).sort()).toEqual(
      [
        `GET /repos/${EDITION}/contents/lectures/_toc.yml?ref=${SIBLING_BRANCH}`,
        `GET /repos/${EDITION}/contents/lectures/_toc.yml?ref=${OLD_BASE}`,
        `GET /repos/${EDITION}/contents/lectures/old.md?ref=${SIBLING_BRANCH}`,
        `GET /repos/${EDITION}/contents/lectures/old.md?ref=${OLD_BASE}`,
      ].sort()
    );
    // The ToC, the removal, its state file, and the bibliography config.
    expect(reads).toEqual(
      expect.arrayContaining([
        `GET /repos/${EDITION}/contents/lectures/_toc.yml?ref=${BASE}`,
        `GET /repos/${EDITION}/contents/lectures/old.md?ref=${BASE}`,
        `GET /repos/${EDITION}/contents/.translate/state/old.md.yml?ref=${BASE}`,
        `GET /repos/${EDITION}/contents/lectures/_config.yml?ref=${BASE}`,
      ])
    );
    // The source is read at the commit the PR translates, bibliography included.
    const sourceReads = log.requests.filter((line) =>
      line.startsWith(`GET /repos/${SOURCE_REPO}/contents/`)
    );
    expect(sourceReads.length).toBeGreaterThan(0);
    for (const line of sourceReads) expect(line).toContain(`?ref=${SOURCE_SHA}`);

    // `main` is read once, before any content.
    const mainReads = log.requests
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line === `GET /repos/${EDITION}/git/ref/heads/main`);
    expect(mainReads).toHaveLength(1);
    const firstContentRead = log.requests.findIndex((line) => line.includes('/contents/'));
    expect(mainReads[0].index).toBeLessThan(firstContentRead);

    // One tree on main's, one commit whose only parent is main, one ref move.
    expect(log.trees).toEqual([
      {
        base_tree: BASE_TREE,
        tree: [
          { path: 'lectures/_toc.yml', mode: '100644', type: 'blob', content: TOC_AFTER },
          { path: 'lectures/old.md', mode: '100644', type: 'blob', sha: null },
          { path: '.translate/state/old.md.yml', mode: '100644', type: 'blob', sha: null },
        ],
      },
    ]);
    expect(log.commits).toHaveLength(1);
    expect(log.commits[0].parents).toEqual([BASE]);
    expect(log.commits[0].tree).toBe('tree-rebased');
    expect(log.commits[0].message).toContain(`after #${MERGED_PR}`);
    expect(log.refUpdates).toEqual([
      { ref: `heads/${SIBLING_BRANCH}`, sha: 'commit-rebased', force: true },
    ]);

    // The move comes after the commit, and the PR is read back after it.
    const at = (line: string) => log.requests.indexOf(line);
    const move = at(`PATCH /repos/${EDITION}/git/refs/heads/${SIBLING_BRANCH}`);
    expect(move).toBeGreaterThan(at(`POST /repos/${EDITION}/git/commits`));
    expect(at(`GET /repos/${EDITION}/pulls/${SIBLING_PR}`)).toBeGreaterThan(move);

    expect(log.pullUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].on).toBe(`${EDITION}#${SIBLING_PR}`);
    expect(log.comments[0].body).toContain(
      `♻️ **Automatically rebased** after #${MERGED_PR} was merged.`
    );
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it("closes the PR with a comment, and moves nothing, when the rebuilt tree is main's own", () => {
    const run = runRebase('unchanged', rebaseScenario({ treeUnchanged: true }));
    const log = checkedLog(run, 0);

    expect(log.trees).toHaveLength(1);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.pullUpdates).toEqual([{ number: SIBLING_PR, state: 'closed' }]);
    expect(log.comments).toHaveLength(1);
    const [comment] = log.comments;
    expect(comment.on).toBe(`${EDITION}#${SIBLING_PR}`);
    expect(comment.body).toContain('Closed: nothing left to carry.');
    expect(comment.body).toContain('- `lectures/_toc.yml`\n- `lectures/old.md`');
    expect(comment.body).not.toContain('Automatically rebased');
    // The comment goes before the close.
    expect(
      log.requests.indexOf(`POST /repos/${EDITION}/issues/${SIBLING_PR}/comments`)
    ).toBeLessThan(log.requests.indexOf(`PATCH /repos/${EDITION}/pulls/${SIBLING_PR}`));
    expect(run.stdout).toContain(
      '♻️ Rebase complete: 0 rebased, 1 closed (nothing left to carry), 0 skipped, 0 errors.'
    );
  });

  it('fails the run, naming the PR and the branch, when the PR is closed after the move', () => {
    const run = runRebase(
      'closed-after',
      rebaseScenario({ pullStates: { [SIBLING_PR]: 'closed' } })
    );
    const log = checkedLog(run, 1);

    expect(log.refUpdates).toHaveLength(1);
    // No attempt to reopen it.
    expect(log.pullUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      `⚠️ **Automatic rebase failed** after #${MERGED_PR} was merged.`
    );
    expect(log.comments[0].body).toContain(
      `PR #${SIBLING_PR} is closed after ${SIBLING_BRANCH} moved to the rebased commit`
    );
    // The recovery advice (#281): the CLI route, and a resync of the source
    // PR, named across repositories, only under #276's precondition.
    expect(log.comments[0].body).toContain('`translate forward -f <file>`');
    expect(log.comments[0].body).toContain(
      `This PR syncs ${SOURCE_REPO}#12. A \`\\translate-resync\` on that PR`
    );
    // Every mention of the command carries its backslash.
    expect(log.comments[0].body).not.toMatch(/(^|[^\\])translate-resync/);
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  it('fails the run with the branch untouched when the commit cannot be built', () => {
    const run = runRebase('unbuilt', rebaseScenario({ gitFailures: { commits: 422 } }));
    const log = checkedLog(run, 1);

    expect(log.commits).toHaveLength(1);
    expect(log.refUpdates).toEqual([]);
    expect(log.pullUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      `could not build the rebased commit on main (${BASE}); branch left untouched`
    );
  });
});

describe('rebase mode, a removed lecture main cannot serve (#396)', () => {
  const target = rebaseScenario().target;

  it('fails the run with the branch untouched when the lecture read fails', () => {
    const run = runRebase(
      'removal-502',
      rebaseScenario({ target: { ...target, 'lectures/old.md': { status: 502 } } })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      `⚠️ **Automatic rebase failed** after #${MERGED_PR} was merged.`
    );
    expect(log.comments[0].body).toContain(
      `content fetch failed for 1 file(s); branch left untouched: lectures/old.md: Error: ` +
        `Could not read lectures/old.md from ${EDITION} at ${BASE} (status 502)`
    );
  });

  it('fails the run with the branch untouched when its state file read fails', () => {
    const run = runRebase(
      'removal-state-502',
      rebaseScenario({ target: { ...target, '.translate/state/old.md.yml': { status: 502 } } })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      'state read failed for 1 file(s); branch left untouched: Fetch failed (state): ' +
        `lectures/old.md: could not read .translate/state/old.md.yml from ${EDITION} ` +
        '(status 502: HTTP 502), so whether to delete it is unknown. It was not removed.'
    );
  });

  it('deletes the state file alone when main no longer has the lecture', () => {
    const withoutLecture = Object.fromEntries(
      Object.entries(target).filter(([p]) => p !== 'lectures/old.md')
    );
    const run = runRebase('removal-orphan-state', rebaseScenario({ target: withoutLecture }));
    const log = checkedLog(run, 0);

    expect(log.trees).toEqual([
      {
        base_tree: BASE_TREE,
        tree: [
          { path: 'lectures/_toc.yml', mode: '100644', type: 'blob', content: TOC_AFTER },
          { path: '.translate/state/old.md.yml', mode: '100644', type: 'blob', sha: null },
        ],
      },
    ]);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });
});

describe('rebase mode, a new lecture the PR did not deliver (#259)', () => {
  // A partial sync PR: its new lecture failed, so the PR declares only the
  // ToC and the removal, lists the lecture in `failed`, and left its entry out
  // of the ToC. The source's ToC at the PR's commit lists it.
  const TOC_WITH_NEW = `${TOC_AFTER}  - file: new\n`;
  const PARTIAL = {
    ...METADATA,
    failed: [
      { path: 'lectures/new.md', type: 'markdown', isNew: true, reason: 'its translation failed' },
    ],
  };
  const partial = (extra: Partial<Scenario> = {}) =>
    rebaseScenario({
      openPulls: [
        {
          number: SIBLING_PR,
          head: { ref: SIBLING_BRANCH, sha: 'head000' },
          body: bodyFor(PARTIAL),
        },
      ],
      source: { [`lectures/_toc.yml@${SOURCE_SHA}`]: TOC_WITH_NEW },
      ...extra,
    });
  const tocInTree = (log: RunLog) =>
    log.trees[0]?.tree.find((entry) => entry.path === 'lectures/_toc.yml')?.content;

  it('keeps its entry out of the rebuilt ToC while main lacks it, and does not retry it', () => {
    const run = runRebase('undelivered-new', partial());
    const log = checkedLog(run, 0);

    expect(editionReads(log)).toContain(
      `GET /repos/${EDITION}/contents/lectures/new.md?ref=${BASE}`
    );
    expect(
      log.requests.filter((line) => line.includes(`lectures/new.md?ref=${SOURCE_SHA}`))
    ).toEqual([]);
    expect(tocInTree(log)).toBe(TOC_AFTER);
    expect(log.trees[0].tree.map((entry) => entry.path)).not.toContain('lectures/new.md');
    expect(log.refUpdates).toHaveLength(1);
  });

  it('leaves the entry of a failed file the edition had to the source, and reads nothing for it', () => {
    // A failed rename of a lecture the edition has: not new, so its entry is
    // the source's, as sync shipped it, and the PR body warns about it.
    const withRename = {
      ...PARTIAL,
      failed: [
        ...PARTIAL.failed,
        {
          path: 'lectures/b-new.md',
          type: 'renamed',
          previousPath: 'lectures/b.md',
          reason: 'its translation failed',
        },
      ],
    };
    const run = runRebase(
      'undelivered-rename',
      partial({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor(withRename),
          },
        ],
        source: { [`lectures/_toc.yml@${SOURCE_SHA}`]: `${TOC_WITH_NEW}  - file: b-new\n` },
      })
    );
    const log = checkedLog(run, 0);

    expect(log.requests.filter((line) => line.includes('lectures/b-new.md'))).toEqual([]);
    expect(tocInTree(log)).toBe(`${TOC_AFTER}  - file: b-new\n`);
  });

  it('keeps its entry when main has the lecture by now', () => {
    const run = runRebase(
      'undelivered-new-on-main',
      partial({ target: { ...rebaseScenario().target, 'lectures/new.md': '# നവം\n' } })
    );
    const log = checkedLog(run, 0);

    expect(tocInTree(log)).toBe(TOC_WITH_NEW);
  });

  it('keeps its entry out, and the lecture that main gained since in, where both sit in one place', () => {
    const run = runRebase(
      'undelivered-new-main-gained',
      partial({
        target: {
          ...rebaseScenario().target,
          [`lectures/_toc.yml@${BASE}`]: `${TOC_BEFORE}  - file: gained\n`,
        },
      })
    );
    const log = checkedLog(run, 0);

    expect(tocInTree(log)).toBe(`${TOC_AFTER}  - file: gained\n`);
    expect(log.modelRequests).toBe(0);
  });

  it('fails the run with the branch untouched when main cannot say whether it has it', () => {
    const run = runRebase(
      'undelivered-new-502',
      partial({ target: { ...rebaseScenario().target, 'lectures/new.md': { status: 502 } } })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      `Could not read lectures/new.md from ${EDITION} at ${BASE}, which says whether the ` +
        'rebuilt ToC lists it'
    );
  });

  it('refuses a failed entry whose path is outside the lectures, with no read or move', () => {
    const run = runRebase(
      'undelivered-new-invalid',
      partial({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...PARTIAL,
              failed: [{ path: '.github/x.md', type: 'markdown', isNew: 'yes', reason: 'x' }],
            }),
          },
        ],
      })
    );
    const log = checkedLog(run, 1);

    expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain('- failed[0].path ".github/x.md" is under .github/');
    expect(log.comments[0].body).toContain('- failed[0].isNew "yes" is not true or false');
  });
});

describe('rebase mode, a lecture main does not have (#389, #351)', () => {
  const EN = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one, revised.\n';
  const EN_BEFORE = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one.\n';
  const ML = '# പാഠം X\n\nആമുഖം.\n\n## ഭാഗം ഒന്ന്\n\nഉള്ളടക്കം.\n';
  const ML_REVIEWED = '# പാഠം X\n\nആമുഖം.\n\n## ഭാഗം ഒന്ന്\n\nപരിശോധിച്ച ഉള്ളടക്കം.\n';
  const NEW_STATE = STATE.replace('mode: NEW', 'mode: NEW\n# carried');

  /** The sibling PR, its metadata listing `extra` too, with or without a baseline. */
  function siblingWith(
    extra: Array<{ path: string; type: string; previousPath?: string }>,
    baseline = true
  ): Scenario['openPulls'] {
    const metadata = Object.fromEntries(
      Object.entries({ ...METADATA, files: [...METADATA.files, ...extra] }).filter(
        ([key]) => baseline || key !== 'targetBaseSha'
      )
    );
    return [
      {
        number: SIBLING_PR,
        head: { ref: SIBLING_BRANCH, sha: 'head000' },
        body: bodyFor(metadata),
      },
    ];
  }
  const base = rebaseScenario();
  const reads = (log: RunLog, p: string) =>
    editionReads(log).filter((line) => line.includes(`/contents/${p}?`));
  const at = (p: string, ref: string) => `GET /repos/${EDITION}/contents/${p}?ref=${ref}`;

  it('fails, with the branch untouched, for a lecture a PR merged since deleted (#389)', () => {
    const run = runRebase(
      'deleted-since-opened',
      rebaseScenario({
        mergedPrFiles: [
          { filename: 'lectures/_toc.yml', status: 'modified' },
          { filename: 'lectures/x.md', status: 'removed' },
        ],
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: {
          ...base.target,
          [`lectures/x.md@${OLD_BASE}`]: ML,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 1);

    // Main, the baseline, which has it, and the branch, which still has it.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
      at('lectures/x.md', SIBLING_BRANCH),
    ]);
    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { body } = log.comments[0];
    expect(body).toContain(
      `lectures/x.md: Error: lectures/x.md was on main when this PR opened (${OLD_BASE_SHORT}) and ` +
        `is not there now (${BASE}): a PR merged since deleted it, so this PR's change to it ` +
        'was not carried'
    );
    expect(body).toContain(
      '`lectures/x.md` is no longer on `main`: it was there when this PR opened, and a PR ' +
        'merged since deleted it. The rebase does not bring a deleted lecture back.'
    );
    // The deleted lecture is not offered for regeneration.
    expect(body).not.toContain('(here: `x.md`)');
  });

  it('fails the same way for a rename whose old path a PR merged since deleted', () => {
    const run = runRebase(
      'renamed-deleted-since-opened',
      rebaseScenario({
        openPulls: siblingWith([
          { path: 'lectures/x-new.md', type: 'renamed', previousPath: 'lectures/x.md' },
        ]),
        source: {
          ...base.source,
          [`lectures/x-new.md@${SOURCE_SHA}`]: EN,
          [`lectures/x-new.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: {
          ...base.target,
          [`lectures/x.md@${OLD_BASE}`]: ML,
          [`lectures/x-new.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 1);

    // The old path on main and at the baseline; the new path on main and on the branch.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
    ]);
    expect(reads(log, 'lectures/x-new.md')).toEqual([
      at('lectures/x-new.md', BASE),
      at('lectures/x-new.md', SIBLING_BRANCH),
    ]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `lectures/x-new.md: Error: lectures/x.md was on main when this PR opened (${OLD_BASE_SHORT})`
    );
    expect(body).toContain(
      '`lectures/x.md` (`lectures/x-new.md` in this PR) is no longer on `main`'
    );
  });

  it('leaves out a lecture deleted since the PR opened once its branch no longer has it', () => {
    const run = runRebase(
      'deleted-and-dropped',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: { ...base.target, [`lectures/x.md@${OLD_BASE}`]: ML },
      })
    );
    const log = checkedLog(run, 0);

    expect(log.trees).toEqual([
      {
        base_tree: BASE_TREE,
        tree: [
          { path: 'lectures/_toc.yml', mode: '100644', type: 'blob', content: TOC_AFTER },
          { path: 'lectures/old.md', mode: '100644', type: 'blob', sha: null },
          { path: '.translate/state/old.md.yml', mode: '100644', type: 'blob', sha: null },
        ],
      },
    ]);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain(
      `lectures/x.md: deleted from main since this PR opened, and lectures/x.md is no longer ` +
        `on ${SIBLING_BRANCH}: nothing to carry`
    );
  });

  it('rebuilds a rename as an update of its new path when main already has it there', () => {
    const run = runRebase(
      'renamed-already-on-main',
      rebaseScenario({
        openPulls: siblingWith([
          { path: 'lectures/x-new.md', type: 'renamed', previousPath: 'lectures/x.md' },
        ]),
        // The English did not change, so the update needs no model call. The
        // parent has it at the old path, where the rebase reads it (#478).
        source: {
          ...base.source,
          [`lectures/x-new.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN,
        },
        target: { ...base.target, [`lectures/x-new.md@${BASE}`]: ML },
      })
    );
    const log = checkedLog(run, 0);

    // The old path is read on main only: the new path there settles it.
    expect(reads(log, 'lectures/x.md')).toEqual([at('lectures/x.md', BASE)]);
    expect(reads(log, 'lectures/x-new.md')).toContain(at('lectures/x-new.md', BASE));
    const paths = log.trees[0].tree.map((entry) => entry.path);
    expect(paths).toContain('lectures/x-new.md');
    expect(paths).not.toContain('lectures/x.md');
    expect(run.stdout).toContain(
      'lectures/x-new.md: on main already, and lectures/x.md is not: rebuilt as an update of ' +
        'lectures/x-new.md'
    );
  });

  it('carries a lecture the PR adds, and its state file, unchanged from the branch (#351)', () => {
    const run = runRebase(
      'carried',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/new.md', type: 'markdown' }]),
        source: { ...base.source, [`lectures/new.md@${SOURCE_SHA}`]: EN },
        target: {
          ...base.target,
          [`lectures/new.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
          [`.translate/state/new.md.yml@${SIBLING_BRANCH}`]: NEW_STATE,
        },
      })
    );
    // No model call: checkedLog fails on one.
    const log = checkedLog(run, 0);

    expect(reads(log, 'lectures/new.md')).toEqual([
      at('lectures/new.md', BASE),
      at('lectures/new.md', OLD_BASE),
      at('lectures/new.md', SIBLING_BRANCH),
    ]);
    expect(log.trees).toEqual([
      {
        base_tree: BASE_TREE,
        tree: [
          { path: 'lectures/_toc.yml', mode: '100644', type: 'blob', content: TOC_AFTER },
          { path: 'lectures/new.md', mode: '100644', type: 'blob', content: ML_REVIEWED },
          { path: '.translate/state/new.md.yml', mode: '100644', type: 'blob', content: NEW_STATE },
          { path: 'lectures/old.md', mode: '100644', type: 'blob', sha: null },
          { path: '.translate/state/old.md.yml', mode: '100644', type: 'blob', sha: null },
        ],
      },
    ]);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain(
      `lectures/new.md: new to the edition and on ${SIBLING_BRANCH}: carried unchanged, with ` +
        'its state file'
    );
  });

  it('rebases a PR whose only file left to write is the one it carries', () => {
    const run = runRebase(
      'carried-only',
      rebaseScenario({
        // The sibling removes old.md and adds new.md, and the merged PR
        // removed old.md first: main no longer has it or its state file, so
        // nothing is left to rebuild but the carried lecture.
        mergedPrFiles: [{ filename: 'lectures/old.md', status: 'removed' }],
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...METADATA,
              files: [
                { path: 'lectures/old.md', type: 'removed' },
                { path: 'lectures/new.md', type: 'markdown' },
              ],
            }),
          },
        ],
        source: { [`lectures/new.md@${SOURCE_SHA}`]: EN },
        target: {
          [`lectures/new.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
          [`.translate/state/new.md.yml@${SIBLING_BRANCH}`]: NEW_STATE,
        },
      })
    );
    const log = checkedLog(run, 0);

    expect(log.trees).toEqual([
      {
        base_tree: BASE_TREE,
        tree: [
          { path: 'lectures/new.md', mode: '100644', type: 'blob', content: ML_REVIEWED },
          { path: '.translate/state/new.md.yml', mode: '100644', type: 'blob', content: NEW_STATE },
        ],
      },
    ]);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('fails for a lecture main lacks when the PR records no baseline', () => {
    const run = runRebase(
      'no-baseline',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }], false),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
      })
    );
    const log = checkedLog(run, 1);

    expect(reads(log, 'lectures/x.md')).toEqual([at('lectures/x.md', BASE)]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain(
      'lectures/x.md: Error: lectures/x.md is not on main, and this PR records no baseline (it ' +
        'predates the rebase cache), so a lecture deleted since it opened cannot be told from ' +
        'one it adds. It was not translated from scratch'
    );
  });

  it('stops, with no model call and the branch untouched, for a lecture main got first (#467)', () => {
    const run = runRebase(
      'added-on-main-since-opened',
      rebaseScenario({
        mergedPrFiles: [
          { filename: 'lectures/_toc.yml', status: 'modified' },
          { filename: 'lectures/x.md', status: 'added' },
        ],
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        // New in the source commit: no English before it.
        source: { ...base.source, [`lectures/x.md@${SOURCE_SHA}`]: EN },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    // No model call: checkedLog fails on one.
    const log = checkedLog(run, 1);

    // The source parent, which lacks it; main, which has it; the baseline,
    // which lacks it; the branch, which has it.
    expect(
      log.requests.filter((line) =>
        line.startsWith(`GET /repos/${SOURCE_REPO}/contents/lectures/x`)
      )
    ).toEqual([
      `GET /repos/${SOURCE_REPO}/contents/lectures/x.md?ref=${SOURCE_SHA}`,
      `GET /repos/${SOURCE_REPO}/contents/lectures/x.md?ref=${SOURCE_SHA}^`,
    ]);
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
      at('lectures/x.md', SIBLING_BRANCH),
    ]);
    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.pullUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { body } = log.comments[0];
    expect(body).toContain(`⚠️ **Automatic rebase failed** after #${MERGED_PR} was merged.`);
    expect(body).toContain(
      `lectures/x.md: Error: lectures/x.md was not on main when this PR opened (${OLD_BASE_SHORT}) ` +
        `and is there now (${BASE}): a PR merged since added it, and this PR's source change ` +
        'adds it too, so neither translation was replaced'
    );
    expect(body).toContain(
      '`lectures/x.md` is on `main` now but was not when this PR opened: a PR merged since ' +
        "added it, and this PR's source change adds it too"
    );
    expect(body).toContain('Decide which copy wins.');
    // Only the advice for this stop: neither copy is offered for
    // regeneration, and no resync, which would make a third.
    expect(body).not.toContain('translate forward');
    expect(body).not.toContain('translate-resync');
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  it('updates a lecture main got since the PR opened that its source change edits, as a stacked update (#467)', () => {
    // Source PR 11 added x.md and PR 12 then edited its second section; the
    // edition merged PR 11's sync after PR 12's sync opened, which carries
    // x.md too under `sync-scope: all`.
    const EN_TWO =
      '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one.\n\n## Part Two\n\nBody two.\n';
    const EN_TWO_EDITED = EN_TWO.replace('Body two.', 'Body two, changed.');
    const ML_TWO =
      '# ml-title\n\nml-intro.\n\n## ml-one\n\nml-body-one.\n\n## ml-two\n\nml-body-two.\n';
    const run = runRebase(
      'stacked-edit',
      rebaseScenario({
        mergedPrFiles: [{ filename: 'lectures/x.md', status: 'added' }],
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN_TWO_EDITED,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_TWO,
        },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML_TWO,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_TWO.replace('ml-intro.', 'ml-intro, branch.'),
        },
        modelReplies: ['## ml-two\n\nml-body-two, changed.'],
      })
    );
    // One model call, for the one section the source change edits.
    const log = checkedLog(run, 0, 1);
    expect(log.modelPrompts[0]).toContain(
      '[OLD en VERSION]\n## Part Two\n\nBody two.\n[/OLD en VERSION]'
    );
    expect(log.modelPrompts[0]).toContain(
      '[CURRENT ml TRANSLATION]\n## ml-two\n\nml-body-two.\n[/CURRENT ml TRANSLATION]'
    );

    // The branch is not read: the source parent has the lecture.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
    ]);
    // The rest of main's copy is kept, and the branch's own copy is not used.
    const written = log.trees[0].tree.find((entry) => entry.path === 'lectures/x.md');
    expect(written?.content).toBe(
      '---\ntranslation:\n  title: ml-title\n  headings:\n    Part One: ml-one\n' +
        '    Part Two: ml-two\n---\n\n' +
        ML_TWO.replace('ml-body-two.', 'ml-body-two, changed.')
    );
    expect(log.refUpdates).toHaveLength(1);
    expect(log.comments[0].body).toContain('Automatically rebased');
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('fails, with the branch untouched, when main got the lecture since and the source parent read fails (#467)', () => {
    const run = runRebase(
      'source-parent-502',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: { status: 502 },
        },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 1);

    // Neither taken as a stop nor as an update: the branch is never read.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
    ]);
    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain(
      `lectures/x.md: Error: Could not read lectures/x.md from ${SOURCE_REPO} at ` +
        `${SOURCE_SHA.slice(0, 7)}^, which says whether this PR's source change adds the ` +
        'lecture (status 502: HTTP 502)'
    );
    expect(log.comments[0].body).not.toContain('Decide which copy wins.');
    expect(log.comments[0].body).toContain('re-run the failed rebase workflow run');
    expect(log.comments[0].body).not.toContain('translate forward');
  });

  it('for a deleted lecture beside a failed read on another, advises a re-run and not regeneration', () => {
    const run = runRebase(
      'deleted-and-failed-read',
      rebaseScenario({
        mergedPrFiles: [
          { filename: 'lectures/_toc.yml', status: 'modified' },
          { filename: 'lectures/x.md', status: 'removed' },
        ],
        openPulls: siblingWith([
          { path: 'lectures/x.md', type: 'markdown' },
          { path: 'lectures/y.md', type: 'markdown' },
        ]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
          [`lectures/y.md@${SOURCE_SHA}`]: EN,
          [`lectures/y.md@${SOURCE_SHA}^`]: { status: 502 },
        },
        target: {
          ...base.target,
          [`lectures/x.md@${OLD_BASE}`]: ML,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
          [`lectures/y.md@${BASE}`]: ML,
        },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain('`lectures/x.md` is no longer on `main`');
    expect(body).toContain('re-run the failed rebase workflow run');
    // The deletion is not one of the other errors: no regeneration advice.
    expect(body).not.toContain('Resolve the conflicts by hand');
    expect(body).not.toContain('translate forward');
  });

  it('updates a lecture main and the baseline both have, reading the baseline once for the plan and the cache', () => {
    const run = runRebase(
      'update-with-cache',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        // The English did not change, so the update needs no model call.
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN,
        },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${OLD_BASE}`]: ML,
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 0);

    // Main, then the baseline once (the plan's read, which the cache reuses),
    // then the branch for the cache.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
      at('lectures/x.md', SIBLING_BRANCH),
    ]);
    expect(run.stdout).toContain(
      'lectures/x.md: Loaded rebase cache (previous translation + old baseline)'
    );
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('fails, with the branch untouched, when main has the lecture and the baseline read fails (#467)', () => {
    const run = runRebase(
      'baseline-read-502',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: { ...base.source, [`lectures/x.md@${SOURCE_SHA}`]: EN },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${OLD_BASE}`]: { status: 502 },
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 1);

    // Not taken as missing: the branch is never read.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
    ]);
    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain(
      `lectures/x.md: Error: Could not read lectures/x.md at this PR's baseline ${OLD_BASE_SHORT} ` +
        '(status 502: HTTP 502)'
    );
    expect(log.comments[0].body).not.toContain('Decide which copy wins.');
    // A failed read gets the re-run advice, not regeneration.
    expect(log.comments[0].body).toContain('re-run the failed rebase workflow run');
    expect(log.comments[0].body).toContain(
      `- \`lectures/x.md\`: lectures/x.md at this PR's baseline ${OLD_BASE_SHORT} (status 502: HTTP 502)`
    );
    expect(log.comments[0].body).not.toContain('translate forward');
  });

  it('rebases, without the cache, a lecture whose baseline read fails when its source change edits it', () => {
    // The baseline decides nothing when the source parent has the lecture:
    // an update either way. Its failed read costs the cache only, as before #467.
    const run = runRebase(
      'baseline-read-502-edit',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        // The English did not change, so the update needs no model call.
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN,
        },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${OLD_BASE}`]: { status: 502 },
          [`lectures/x.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
      })
    );
    const log = checkedLog(run, 0);

    // Main, the baseline (502); the cache does not read again, nor the branch.
    expect(reads(log, 'lectures/x.md')).toEqual([
      at('lectures/x.md', BASE),
      at('lectures/x.md', OLD_BASE),
    ]);
    expect(run.stdout).toContain(
      'lectures/x.md: Could not load rebase cache \u{2014} will re-translate'
    );
    expect(log.trees[0].tree.map((entry) => entry.path)).toContain('lectures/x.md');
    expect(log.refUpdates).toHaveLength(1);
    expect(log.comments[0].body).toContain('Automatically rebased');
    expect(run.stdout).toContain('Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('does not take a rename for an addition: main got its old path since, and the rename is rebuilt (#467, #478)', () => {
    // `main` got q1.md since the PR opened, and the PR renames q1.md to
    // q2.md. The source parent has q1.md, so the rebase reads the old
    // English there, once, takes an update, and moves the translation.
    const run = runRebase(
      'renamed-old-path-on-main',
      rebaseScenario({
        // The ToC makes the overlap: the sibling check ignores a rename's old
        // path (a defect on `main`, outside this change).
        mergedPrFiles: [
          { filename: 'lectures/_toc.yml', status: 'modified' },
          { filename: 'lectures/q1.md', status: 'added' },
        ],
        openPulls: siblingWith([
          { path: 'lectures/q2.md', type: 'renamed', previousPath: 'lectures/q1.md' },
        ]),
        source: {
          ...base.source,
          [`lectures/q2.md@${SOURCE_SHA}`]: EN,
          [`lectures/q1.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: {
          ...base.target,
          [`lectures/q1.md@${BASE}`]: ML,
          [`lectures/q2.md@${SIBLING_BRANCH}`]: ML_REVIEWED,
        },
        modelReplies: ['## ഭാഗം ഒന്ന്\n\nപുതുക്കിയ ഉള്ളടക്കം.'],
      })
    );
    // One model call, for the one section the source change edits.
    const log = checkedLog(run, 0, 1);

    // The new English at the new path; the old English at the old path, and
    // never at the new one, which the parent does not have.
    expect(
      log.requests.filter((line) =>
        line.startsWith(`GET /repos/${SOURCE_REPO}/contents/lectures/q`)
      )
    ).toEqual([
      `GET /repos/${SOURCE_REPO}/contents/lectures/q2.md?ref=${SOURCE_SHA}`,
      `GET /repos/${SOURCE_REPO}/contents/lectures/q1.md?ref=${SOURCE_SHA}^`,
    ]);
    expect(log.modelPrompts[0]).toContain(
      '[OLD en VERSION]\n## Part One\n\nBody one.\n[/OLD en VERSION]'
    );
    // The translation moves: written at the new path, deleted at the old.
    const written = log.trees[0].tree.find((entry) => entry.path === 'lectures/q2.md');
    expect(written?.content).toContain('പുതുക്കിയ ഉള്ളടക്കം.');
    expect(log.trees[0].tree.find((entry) => entry.path === 'lectures/q1.md')).toMatchObject({
      sha: null,
    });
    expect(log.refUpdates).toHaveLength(1);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain('Automatically rebased');
    expect(run.stdout).not.toContain('MissingTitleError');
  });

  it('fails, with the branch untouched and a re-run advised, when the old English of an update cannot be read', () => {
    // main and the baseline both have x.md, so the plan takes an update
    // without asking the source parent. The update still needs that English:
    // a failed read stops the rebase, where it used to diff against nothing.
    const run = runRebase(
      'update-parent-502',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: { status: 502 },
        },
        target: {
          ...base.target,
          [`lectures/x.md@${BASE}`]: ML,
          [`lectures/x.md@${OLD_BASE}`]: ML,
        },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `Could not read lectures/x.md from ${SOURCE_REPO} at ${SOURCE_SHA.slice(0, 7)}^, the ` +
        "English this PR's update is diffed against (status 502: HTTP 502)"
    );
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).not.toContain('MissingTitleError');
    expect(body).not.toContain('translate forward');
  });

  it('still rebases a file with no title that the edition has and the source parent lacks', () => {
    // A fragment such as `_admonition/gpu.md` (#449) is updated whole and
    // never needs the earlier English, so a 404 for it at the parent is not
    // a stop: the PR's own translation is kept through the rebase cache.
    const FRAGMENT = 'lectures/_admonition/gpu.md';
    const FRAGMENT_EN = 'Use a GPU for this lecture.\n';
    const FRAGMENT_ML = 'ഈ പാഠത്തിന് GPU ഉപയോഗിക്കുക.\n';
    const FRAGMENT_ML_PR = 'ഈ പാഠത്തിന് ഒരു GPU ഉപയോഗിക്കുക.\n';
    const run = runRebase(
      'fragment-parent-404',
      rebaseScenario({
        openPulls: siblingWith([{ path: FRAGMENT, type: 'markdown' }]),
        source: { ...base.source, [`${FRAGMENT}@${SOURCE_SHA}`]: FRAGMENT_EN },
        target: {
          ...base.target,
          [`${FRAGMENT}@${BASE}`]: FRAGMENT_ML,
          [`${FRAGMENT}@${OLD_BASE}`]: FRAGMENT_ML,
          [`${FRAGMENT}@${SIBLING_BRANCH}`]: FRAGMENT_ML_PR,
        },
      })
    );
    const log = checkedLog(run, 0);

    const written = log.trees[0].tree.find((entry) => entry.path === FRAGMENT);
    expect(written?.content).toBe(FRAGMENT_ML_PR);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it("fails, with a re-run advised, when a renamed lecture's old English cannot be read at its old path", () => {
    const run = runRebase(
      'renamed-parent-502',
      rebaseScenario({
        openPulls: siblingWith([
          { path: 'lectures/q2.md', type: 'renamed', previousPath: 'lectures/q1.md' },
        ]),
        source: {
          ...base.source,
          [`lectures/q2.md@${SOURCE_SHA}`]: EN,
          [`lectures/q1.md@${SOURCE_SHA}^`]: { status: 502 },
        },
        target: {
          ...base.target,
          [`lectures/q1.md@${BASE}`]: ML,
          [`lectures/q1.md@${OLD_BASE}`]: ML,
        },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `Could not read lectures/q1.md from ${SOURCE_REPO} at ${SOURCE_SHA.slice(0, 7)}^, the ` +
        "English this PR's update is diffed against (status 502: HTTP 502)"
    );
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).not.toContain('translate forward');
  });

  it('fails when the read of main fails, rather than translate the lecture as new', () => {
    const run = runRebase(
      'main-read-502',
      rebaseScenario({
        openPulls: siblingWith([{ path: 'lectures/x.md', type: 'markdown' }]),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: EN,
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: { ...base.target, 'lectures/x.md': { status: 502 } },
      })
    );
    const log = checkedLog(run, 1);

    expect(reads(log, 'lectures/x.md')).toEqual([at('lectures/x.md', BASE)]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain(
      `lectures/x.md: Error: Could not read lectures/x.md from ${EDITION} at ${BASE} ` +
        '(status 502: HTTP 502)'
    );
  });
});

describe("rebase mode, a lecture's state file with keys the engine does not own (#290)", () => {
  const EN = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one.\n';
  const ML = '# പാഠം X\n\nആമുഖം.\n\n## ഭാഗം ഒന്ന്\n\nഉള്ളടക്കം.\n';
  const SIGN_OFF = 'reviewed:\n  by: an-editor\n  date: 2026-11-20\n';
  const base = rebaseScenario();
  /** The sibling PR rebuilds x.md, whose English did not change: no model call. */
  const scenario = (state: string | { status: number }) =>
    rebaseScenario({
      openPulls: [
        {
          number: SIBLING_PR,
          head: { ref: SIBLING_BRANCH, sha: 'head000' },
          body: bodyFor({
            ...METADATA,
            files: [...METADATA.files, { path: 'lectures/x.md', type: 'markdown' }],
          }),
        },
      ],
      source: {
        ...base.source,
        [`lectures/x.md@${SOURCE_SHA}`]: EN,
        [`lectures/x.md@${SOURCE_SHA}^`]: EN,
      },
      target: {
        ...base.target,
        'lectures/x.md': ML,
        [`.translate/state/x.md.yml@${BASE}`]: state,
      },
    });

  it("rebuilds the state file with main's other keys after the engine's", () => {
    const run = runRebase('state-keys-kept', scenario(STATE + SIGN_OFF));
    const log = checkedLog(run, 0);

    const entry = log.trees[0].tree.find((e) => e.path === '.translate/state/x.md.yml');
    expect(entry).toBeDefined();
    const content = String(entry!.content);
    expect(content).toMatch(new RegExp(`^source-sha: ${SOURCE_SHA}\n`));
    expect(content).toContain('mode: UPDATE\n');
    expect(content.endsWith(SIGN_OFF)).toBe(true);
    // The state file is read once, at the pinned main, as before.
    expect(
      editionReads(log).filter((line) => line.includes('/contents/.translate/state/x.md.yml'))
    ).toEqual([`GET /repos/${EDITION}/contents/.translate/state/x.md.yml?ref=${BASE}`]);
  });

  it("rebuilds the state file from main's copy: a key only the PR's branch holds is not kept", () => {
    // The branch's state file has a sign-off; main's, read at the pinned SHA,
    // has a key added since the PR opened. The rebase regenerates the
    // lecture, and keeps main's keys, not the branch's (#290).
    const added = 'checked-by: a-maintainer\n';
    const run = runRebase(
      'state-keys-main-wins',
      rebaseScenario({
        ...scenario(STATE + added),
        target: {
          ...scenario(STATE + added).target,
          [`.translate/state/x.md.yml@${SIBLING_BRANCH}`]: STATE + SIGN_OFF,
          [`.translate/state/x.md.yml@${OLD_BASE}`]: STATE,
        },
      })
    );
    const log = checkedLog(run, 0);

    const entry = log.trees[0].tree.find((e) => e.path === '.translate/state/x.md.yml');
    const content = String(entry!.content);
    expect(content).toMatch(/\ntool-version: [^\n]+\nchecked-by: a-maintainer\n$/);
    expect(content).not.toContain('reviewed:');
    // The branch's state file is never read.
    expect(
      editionReads(log).filter((line) => line.includes('/contents/.translate/state/x.md.yml'))
    ).toEqual([`GET /repos/${EDITION}/contents/.translate/state/x.md.yml?ref=${BASE}`]);
  });

  it('fails, with the branch untouched, when the state file read fails, and advises a re-run', () => {
    const run = runRebase('state-keys-502', scenario({ status: 502 }));
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      'state read failed for 1 file(s); branch left untouched: Fetch failed (state): ' +
        `lectures/x.md: could not read .translate/state/x.md.yml from ${EDITION} ` +
        '(status 502: HTTP 502), so the keys it holds besides the ones sync writes could not ' +
        'be kept. It was not rebased.'
    );
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).toContain('- `lectures/x.md`: `.translate/state/x.md.yml` (status 502: HTTP 502)');
    // Not the advice for a lecture that failed to translate.
    expect(body).not.toContain('translate forward');
    expect(body).not.toContain('translate-resync');
  });
});

describe('rebase mode, PRs it does not act on', () => {
  /** A fork's PR on the sibling's own branch name, whose block names its own source and model. */
  const forkPull = (number: number, repo: { full_name: string } | null) => ({
    number,
    head: { ref: SIBLING_BRANCH, sha: 'fork000', repo },
    body: bodyFor({
      ...METADATA,
      sourceRepo: 'someone/source',
      claudeModel: 'claude-opus-5-5',
      files: [{ path: 'lectures/_toc.yml', type: 'toc' }],
    }),
  });

  it('ignores PRs from a fork, a deleted repository or aimed at another base: no read, model call, comment or move', () => {
    const run = runRebase(
      'not-own',
      rebaseScenario({
        openPulls: [
          forkPull(40, { full_name: 'someone/edition.ml' }),
          forkPull(41, null),
          { ...forkPull(42, { full_name: EDITION }), base: { ref: 'dev' } },
        ],
      })
    );
    const log = checkedLog(run, 0);
    expect(log.refUpdates).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.comments).toEqual([]);
    expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
    expect(log.requests.filter((line) => line.includes('someone/'))).toEqual([]);
    expect(run.stdout).toContain(
      `Ignoring 3 open PR(s) on a translation branch name that are not ${EDITION}'s own ` +
        'translation PRs: #40 (head in someone/edition.ml), #41 (head in a deleted repository), ' +
        '#42 (targets dev, not main). Rebase acts only on PRs from branches in this repository ' +
        'that target main.'
    );
    expect(run.stdout).toContain('No other open translation PRs found. Nothing to rebase.');
  });

  it("rebases the edition's own PR once when a fork's PR copies its branch name", () => {
    const run = runRebase(
      'fork-and-sibling',
      rebaseScenario({
        openPulls: [
          forkPull(40, { full_name: 'someone/edition.ml' }),
          { number: SIBLING_PR, head: { ref: SIBLING_BRANCH, sha: 'head000' }, body: SIBLING_BODY },
        ],
      })
    );
    const log = checkedLog(run, 0);
    expect(log.refUpdates).toHaveLength(1);
    expect(log.refUpdates[0].ref).toBe(`heads/${SIBLING_BRANCH}`);
    expect(log.comments.map((comment) => comment.on)).toEqual([`${EDITION}#${SIBLING_PR}`]);
    expect(log.requests.filter((line) => line.includes('someone/'))).toEqual([]);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('fails an own PR whose metadata fails validation, with a comment and no read or move', () => {
    const run = runRebase(
      'invalid-metadata',
      rebaseScenario({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...METADATA,
              claudeModel: 'gpt-9',
              files: [...METADATA.files, { path: '.github/workflows/x.yml', type: 'toc' }],
            }),
          },
        ],
      })
    );
    const log = checkedLog(run, 1);
    expect(log.refUpdates).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { on, body } = log.comments[0];
    expect(on).toBe(`${EDITION}#${SIBLING_PR}`);
    expect(body).toContain(`⚠️ **Not rebased** after #${MERGED_PR} was merged`);
    expect(body).toContain('- claudeModel "gpt-9" is not a Claude model ID');
    expect(body).toContain('- files[2].path ".github/workflows/x.yml" is under .github/');
    expect(body).toContain(
      '- files[2] is a toc entry for ".github/workflows/x.yml", not a _toc.yml'
    );
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  it('checks the metadata of a PR that does not overlap the merged one, before the overlap', () => {
    const run = runRebase(
      'invalid-no-overlap',
      rebaseScenario({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...METADATA,
              sourceCommitSha: 'main',
              files: [{ path: 'lectures/elsewhere.md', type: 'markdown' }],
            }),
          },
        ],
      })
    );
    const log = checkedLog(run, 1);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain('- sourceCommitSha "main" is not a full commit SHA');
    expect(run.stdout).not.toContain('No file overlap');
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  it('rebases an own PR whose block names a Claude model the engine does not list, with a warning', () => {
    const run = runRebase(
      'unlisted-model',
      rebaseScenario({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({ ...METADATA, claudeModel: 'claude-fable-5-2' }),
          },
        ],
      })
    );
    const log = checkedLog(run, 0);
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain(
      `PR #${SIBLING_PR}: unrecognised Claude model 'claude-fable-5-2' in its metadata`
    );
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  describe("the workflow's source-repo (#495)", () => {
    const sibling = (metadata: object): Scenario['openPulls'] => [
      {
        number: SIBLING_PR,
        head: { ref: SIBLING_BRANCH, sha: 'head000' },
        body: bodyFor(metadata),
      },
    ];
    const NO_SOURCE_WARNING = 'The rebase workflow names no source-repo';

    it('refuses a PR whose metadata names another source repository, before any read', () => {
      const run = runRebase(
        'other-source',
        rebaseScenario({ openPulls: sibling({ ...METADATA, sourceRepo: 'someone/source' }) }),
        { 'INPUT_SOURCE-REPO': SOURCE_REPO }
      );
      const log = checkedLog(run, 1);
      expect(log.refUpdates).toEqual([]);
      expect(log.commits).toEqual([]);
      expect(log.requests.filter((line) => line.includes('someone/'))).toEqual([]);
      expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
      expect(log.comments).toHaveLength(1);
      expect(log.comments[0].on).toBe(`${EDITION}#${SIBLING_PR}`);
      expect(log.comments[0].body).toContain(
        `- sourceRepo "someone/source" is not this edition's source repository, ${SOURCE_REPO} ` +
          "(the rebase workflow's source-repo)"
      );
      expect(log.comments[0].body).toContain(
        "the workflow is what is wrong: correct `source-repo` in this repository's rebase " +
          `workflow, which names \`${SOURCE_REPO}\`.`
      );
      expect(run.stdout).not.toContain(NO_SOURCE_WARNING);
      expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
    });

    it('rebases a PR whose metadata names it, in another case, with no warning', () => {
      const run = runRebase('same-source', rebaseScenario({ openPulls: sibling(METADATA) }), {
        'INPUT_SOURCE-REPO': SOURCE_REPO.toLowerCase(),
      });
      const log = checkedLog(run, 0);
      expect(log.refUpdates).toHaveLength(1);
      expect(run.stdout).not.toContain(NO_SOURCE_WARNING);
      expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
    });

    it('rebases as before without it, with a warning naming the fix', () => {
      const run = runRebase('no-source-input', rebaseScenario({ openPulls: sibling(METADATA) }));
      const log = checkedLog(run, 0);
      expect(log.refUpdates).toHaveLength(1);
      expect(run.stdout).toContain(`::warning::${NO_SOURCE_WARNING}`);
      expect(run.stdout).toContain("source-repo: '<owner>/<repo>'");
      expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
    });

    it('leaves a `translate forward` PR to its own stop, whatever source its block names', () => {
      // Never rebuilt, so its block's source is never read; the CLI writes its
      // clone's origin there, which may be a fork.
      const forward = {
        ...METADATA,
        sourceRepo: 'someone/fork',
        sourcePR: 0,
        mode: 'resync',
        files: [{ path: 'lectures/x.md', type: 'markdown' }, { path: '.translate/state/x.md.yml' }],
      };
      const run = runRebase(
        'forward-other-source',
        rebaseScenario({
          mergedPrFiles: [{ filename: 'lectures/x.md', status: 'modified' }],
          openPulls: [
            {
              number: SIBLING_PR,
              head: { ref: 'resync/x', sha: 'head000' },
              body: bodyFor(forward),
            },
          ],
          source: {},
          target: { 'lectures/x.md': '# പാഠം X\n' },
        }),
        { 'INPUT_SOURCE-REPO': SOURCE_REPO }
      );
      const log = checkedLog(run, 1);
      expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
      expect(log.refUpdates).toEqual([]);
      expect(log.comments).toHaveLength(1);
      expect(log.comments[0].body).toContain('`translate forward -f <file>` (here: `x.md`)');
      expect(log.comments[0].body).not.toContain('fails validation');
    });

    it('fails the run on a malformed source-repo, before anything is read', () => {
      const run = runRebase('bad-source-input', rebaseScenario({ openPulls: sibling(METADATA) }), {
        'INPUT_SOURCE-REPO': 'source',
      });
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('Invalid source-repo format: source');
      expect(run.log?.refUpdates ?? []).toEqual([]);
      expect(run.log?.comments ?? []).toEqual([]);
    });
  });
});

describe("rebase mode, a file the PR carries that the source's commit cannot serve", () => {
  const EN_BEFORE = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one.\n';
  const ML = '# പാഠം X\n\nആമുഖം.\n\n## ഭാഗം ഒന്ന്\n\nഉള്ളടക്കം.\n';
  const base = rebaseScenario();
  const withLecture = (): Scenario['openPulls'] => [
    {
      number: SIBLING_PR,
      head: { ref: SIBLING_BRANCH, sha: 'head000' },
      body: bodyFor({
        ...METADATA,
        files: [...METADATA.files, { path: 'lectures/x.md', type: 'markdown' }],
      }),
    },
  ];

  it('fails, with the branch untouched, when a lecture read fails, and does not rebuild the PR without it', () => {
    // Before, the lecture was skipped: the PR was rebuilt from its ToC and
    // its removal alone, its branch moved, and the comment said "rebased".
    const run = runRebase(
      'source-lecture-502',
      rebaseScenario({
        openPulls: withLecture(),
        source: {
          ...base.source,
          [`lectures/x.md@${SOURCE_SHA}`]: { status: 502 },
          [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        },
        target: { ...base.target, [`lectures/x.md@${BASE}`]: ML },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { body } = log.comments[0];
    expect(body).toContain('Automatic rebase failed');
    expect(body).toContain(
      `lectures/x.md: Error: Could not read lectures/x.md from ${SOURCE_REPO} at ` +
        `${SOURCE_SHA.slice(0, 7)} (status 502: HTTP 502)`
    );
    // A failed read alone: the re-run, and no regeneration.
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).not.toContain('translate forward');
    expect(run.stdout).toContain('♻️ Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  describe("when main's `_toc.yml` has changed since the PR opened (#259)", () => {
    const TOC = 'lectures/_toc.yml';
    const toc = (...files: string[]) =>
      `format: jb-book\nroot: intro\nchapters:\n${files.map((f) => `  - file: ${f}\n`).join('')}`;
    /** The PR takes `old` out; `main` has gained `new` beside it. */
    const moved = (extra: Partial<Scenario['target']> = {}, source = TOC_AFTER) =>
      rebaseScenario({
        source: { [`${TOC}@${SOURCE_SHA}`]: source },
        target: {
          ...rebaseScenario().target,
          [`${TOC}@${BASE}`]: toc('a', 'old', 'new'),
          ...extra,
        } as Scenario['target'],
      });
    const written = (log: RunLog) => log.trees[0].tree.find((file) => file.path === TOC)?.content;

    it('keeps the lecture that main gained, and still takes out the one the PR deletes', () => {
      const run = runRebase('toc-main-gained', moved());
      const log = checkedLog(run, 0);

      expect(written(log)).toBe(toc('a', 'new'));
      expect(log.modelRequests).toBe(0);
      expect(run.stdout).toContain(
        `${TOC}: merged with what main changed since this PR opened, by its entries alone`
      );
    });

    it('takes out a lecture that main gained and the PR deletes', () => {
      const run = runRebase(
        'toc-gained-then-deleted',
        moved({ [`${TOC}@${OLD_BASE}`]: toc('a'), [`${TOC}@${BASE}`]: toc('new', 'a', 'old') })
      );
      const log = checkedLog(run, 0);

      expect(written(log)).toBe(toc('new', 'a'));
      expect(run.stdout).toMatch(/merged with what main changed since this PR opened$/m);
      expect(log.trees[0].tree).toContainEqual(
        expect.objectContaining({ path: 'lectures/old.md', sha: null })
      );
    });

    it('stops, with the re-run advice, when the file the PR opened on cannot be read', () => {
      const run = runRebase('toc-baseline-502', moved({ [`${TOC}@${OLD_BASE}`]: { status: 502 } }));
      const log = checkedLog(run, 1);

      expect(log.trees).toEqual([]);
      expect(log.refUpdates).toEqual([]);
      expect(log.comments[0].body).toContain(
        `Could not read ${TOC} at this PR's baseline ${OLD_BASE_SHORT} (status 502: HTTP 502)`
      );
      expect(log.comments[0].body).toContain('re-run the failed rebase workflow run');
    });

    it('stops, and says why, when the two cannot be merged', () => {
      const run = runRebase('toc-clash', moved({ [`${TOC}@${BASE}`]: toc('new') }, toc('x')));
      const log = checkedLog(run, 1);

      expect(log.trees).toEqual([]);
      expect(log.refUpdates).toEqual([]);
      expect(log.modelRequests).toBe(0);
      const { body } = log.comments[0];
      expect(body).toContain(
        `Error: merge failed for 1 file(s); branch left untouched: ${TOC}: Error: main and this PR ` +
          'have both changed it, and the two could not be merged: they changed the same lines, ' +
          'and x has no neighbour'
      );
      expect(body).toContain(`Merge \`main\` into this PR's branch by hand, and in \`${TOC}\``);
      expect(body).not.toContain('translate forward');
      expect(body).not.toContain('This PR syncs');
    });

    it.each([
      ['records no baseline', 'toc-no-baseline', { targetBaseSha: '' }, {}],
      [
        'opened before the edition had one',
        'toc-404',
        {},
        { [`${TOC}@${OLD_BASE}`]: { status: 404 } },
      ],
    ])(
      "takes the source's file, with a warning, when the PR %s",
      (_what, name, metadata, extra) => {
        const scenario = moved(extra);
        scenario.openPulls[0].body = bodyFor({ ...METADATA, ...metadata });
        const run = runRebase(name, scenario);

        expect(written(checkedLog(run, 0))).toBe(TOC_AFTER);
        expect(run.stdout).toMatch(
          /::warning::lectures\/_toc\.yml: the edition's file when this PR/
        );
      }
    );
  });

  it('fails the same way when the ToC read fails', () => {
    const run = runRebase(
      'source-toc-502',
      rebaseScenario({ source: { [`lectures/_toc.yml@${SOURCE_SHA}`]: { status: 502 } } })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `lectures/_toc.yml: Error: Could not read lectures/_toc.yml from ${SOURCE_REPO} at ` +
        `${SOURCE_SHA.slice(0, 7)} (status 502: HTTP 502)`
    );
    expect(body).toContain('re-run the failed rebase workflow run');
  });

  it("fails, without the re-run advice, when the source's commit has no such file", () => {
    const run = runRebase(
      'source-lecture-404',
      rebaseScenario({
        openPulls: withLecture(),
        target: { ...base.target, [`lectures/x.md@${BASE}`]: ML },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `lectures/x.md from ${SOURCE_REPO} at ${SOURCE_SHA.slice(0, 7)} answered "not found", ` +
        "though this PR's metadata says it carries that file."
    );
    expect(body).toContain('The PR was not rebuilt without the file');
    expect(body).not.toContain('re-run the failed rebase workflow run');
  });
});

describe('rebase mode, a `translate forward` PR the merged PR overlaps (#169 F19)', () => {
  const RESYNC_BRANCH = 'resync/x';
  const ML = '# പാഠം X\n\nആമുഖം.\n';
  const resyncPull = (metadata: object): Scenario['openPulls'] => [
    { number: SIBLING_PR, head: { ref: RESYNC_BRANCH, sha: 'head000' }, body: bodyFor(metadata) },
  ];
  const RESYNC_METADATA = {
    ...METADATA,
    sourcePR: 0,
    mode: 'resync',
    files: [{ path: 'lectures/x.md', type: 'markdown' }, { path: '.translate/state/x.md.yml' }],
  };
  const scenario = (metadata: object) =>
    rebaseScenario({
      mergedPrFiles: [{ filename: 'lectures/x.md', status: 'modified' }],
      openPulls: resyncPull(metadata),
      source: {},
      target: { 'lectures/x.md': ML },
    });

  it('is not rebuilt: no source or edition read, no model call, the branch left alone, and the run fails', () => {
    const log = checkedLog(runRebase('resync-overlap', scenario(RESYNC_METADATA)), 1);

    expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { body } = log.comments[0];
    expect(body).toContain(`**Not rebased** after #${MERGED_PR} was merged.`);
    expect(body).toContain('`translate forward -f <file>` (here: `x.md`)');
    expect(body).not.toContain('translate-resync');
  });

  it('is told by its branch when its body records no mode', () => {
    const withoutMode = Object.fromEntries(
      Object.entries(RESYNC_METADATA).filter(([key]) => key !== 'mode')
    );
    const log = checkedLog(runRebase('resync-no-mode', scenario(withoutMode)), 1);

    expect(log.requests.filter((line) => line.includes('/contents/'))).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain('**Not rebased**');
  });
});

describe("rebase mode, the premise of the rebuild: main's translation starts from this PR's English (#276, #287)", () => {
  const EN_BEFORE = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one.\n';
  // The English the PR's source change leaves is the English it starts from,
  // so a rebuild that goes ahead needs no model call.
  const EN = EN_BEFORE;
  /** English from a source change `main` got that this PR's change predates. */
  const LATER = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one, revised later.\n';
  /** English from a source change that never reached the edition. */
  const OLDER = '# Lecture X\n\nIntro.\n\n## Part One\n\nBody one, as first written.\n';
  const ML = '# പാഠം X\n\nആമുഖം.\n\n## ഭാഗം ഒന്ന്\n\nഉള്ളടക്കം.\n';
  /** The source commit `main`'s state file for x.md records. */
  const STATE_SHA = 'cafe000000000000000000000000000000000000';
  const STATE_SHORT = STATE_SHA.slice(0, 7);
  const SOURCE_SHORT = SOURCE_SHA.slice(0, 7);
  const COMPARE_KEY = `${STATE_SHA}...${SOURCE_SHA}`;
  const X_STATE = STATE.replace('source-sha: 1111111', `source-sha: ${STATE_SHA}`).replace(
    'mode: NEW',
    'mode: UPDATE'
  );
  /** An open translation PR in the edition, for another source PR, that carries x.md. */
  const CARRIER = 33;
  const carrierPull = {
    number: CARRIER,
    head: { ref: 'translation-sync-2026-10-30T00-00-00-pr-11', sha: 'head033' },
    body: bodyFor({
      ...METADATA,
      sourcePR: 11,
      sourceCommitSha: 'bead000000000000000000000000000000000000',
      files: [{ path: 'lectures/x.md', type: 'markdown' }],
    }),
  };
  const base = rebaseScenario();
  /** The sibling rebuilds x.md as an update of main's copy; `main` records `STATE_SHA` for it. */
  const scenario = (
    englishAtState: string | { status: number },
    compare: Record<string, string | { status: number }> = {},
    extraPulls: Scenario['openPulls'] = []
  ) =>
    rebaseScenario({
      openPulls: [
        {
          number: SIBLING_PR,
          head: { ref: SIBLING_BRANCH, sha: 'head000' },
          body: bodyFor({
            ...METADATA,
            files: [...METADATA.files, { path: 'lectures/x.md', type: 'markdown' }],
          }),
        },
        ...extraPulls,
      ],
      source: {
        ...base.source,
        [`lectures/x.md@${SOURCE_SHA}`]: EN,
        [`lectures/x.md@${SOURCE_SHA}^`]: EN_BEFORE,
        [`lectures/x.md@${STATE_SHA}`]: englishAtState,
      },
      target: {
        ...base.target,
        'lectures/x.md': ML,
        [`.translate/state/x.md.yml@${BASE}`]: X_STATE,
      },
      compare,
    });
  const sourceRead = `GET /repos/${SOURCE_REPO}/contents/lectures/x.md?ref=${STATE_SHA}`;
  const compareRead = `GET /repos/${SOURCE_REPO}/compare/${COMPARE_KEY}`;
  const pullListings = (log: RunLog) =>
    log.requests.filter((line) => line === `GET /repos/${EDITION}/pulls`);

  it("stops, with no model call and the branch untouched, for a lecture main's translation has carried past this PR's source commit", () => {
    const run = runRebase('premise-ahead', scenario(LATER, { [COMPARE_KEY]: 'behind' }));
    const log = checkedLog(run, 1);

    expect(log.requests).toContain(sourceRead);
    expect(log.requests).toContain(compareRead);
    // Nothing to look for in the open PRs: a lecture ahead has no carrier.
    expect(pullListings(log)).toHaveLength(1);
    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    const { body } = log.comments[0];
    expect(body).toContain(
      'premise check stopped 1 lecture(s); branch left untouched: Translation ahead: ' +
        "lectures/x.md: the translation of it on the edition's default branch is at source " +
        `\`${STATE_SHORT}\`, which is later than the source commit this PR translates, ` +
        `\`${SOURCE_SHORT}\`.`
    );
    expect(body).toContain(
      `- \`lectures/x.md\`: \`main\`'s translation is at source \`${STATE_SHORT}\`, later than ` +
        `\`${SOURCE_SHORT}\`, the source commit this PR translates.`
    );
    expect(body).toContain(
      "A later rebase checks it again against `main`'s state file, whatever this PR's branch " +
        'then holds'
    );
    // Its own advice only: no resync, which rebuilds from the same snapshot,
    // and no regeneration of lectures that were never in question.
    expect(body).not.toContain('translate-resync');
    expect(body).not.toContain('Resolve the conflicts by hand');
    expect(body).not.toContain('re-run the failed rebase workflow run');
  });

  it('stops, with no model call and the branch untouched, for a lecture behind a change no open PR carries', () => {
    const run = runRebase('premise-behind', scenario(OLDER, { [COMPARE_KEY]: 'ahead' }));
    const log = checkedLog(run, 1);

    // The run's own listing, and the check's, which finds only this PR.
    expect(pullListings(log)).toHaveLength(2);
    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      "Translation behind: lectures/x.md: the translation of it on the edition's default " +
        `branch is at source \`${STATE_SHORT}\`.`
    );
    expect(body).toContain('QuantEcon/action-translation#287');
    expect(body).toContain(
      'Recover the lecture on `main` first with `translate forward -f x.md`, run from a ' +
        "checkout of the source's default branch."
    );
    expect(body).toContain(
      '`translate status -s <source clone> -t <edition clone> -l ml -d lectures -f x.md ' +
        '--write-state --carried`'
    );
    expect(body).not.toContain('translate-resync');
  });

  it('rebuilds, as a stacked PR, a lecture behind a change an open translation PR carries', () => {
    const run = runRebase(
      'premise-still-open',
      scenario(OLDER, { [COMPARE_KEY]: 'ahead' }, [carrierPull])
    );
    const log = checkedLog(run, 0);

    expect(run.stdout).toContain(
      `lectures/x.md: the translation is at source ${STATE_SHORT}, behind the English this PR ` +
        `changed; translation PR ${EDITION}#${CARRIER}, still open in the edition, carries the ` +
        'lecture. Rebuilding as before'
    );
    expect(log.refUpdates).toHaveLength(1);
    expect(log.comments.map((c) => c.body)).toEqual([
      expect.stringContaining('**Automatically rebased**'),
    ]);
    const entry = log.trees[0].tree.find((e) => e.path === '.translate/state/x.md.yml');
    expect(String(entry!.content)).toMatch(new RegExp(`^source-sha: ${SOURCE_SHA}\n`));
  });

  it("rebuilds a lecture whose translation on main starts from this PR's English at an earlier commit", () => {
    const run = runRebase('premise-holds', scenario(EN_BEFORE, { [COMPARE_KEY]: 'ahead' }));
    const log = checkedLog(run, 0);

    expect(log.requests).toContain(sourceRead);
    expect(log.requests).toContain(compareRead);
    expect(run.stdout).toContain(
      `lectures/x.md: premise holds — the translation is at source ${STATE_SHORT}, whose ` +
        'English is the English this PR changed'
    );
    expect(log.refUpdates).toHaveLength(1);
  });

  it('stops for a lecture whose English matches but whose state file on main is at a later commit: source-sha never moves back', () => {
    const run = runRebase('premise-holds-later', scenario(EN_BEFORE, { [COMPARE_KEY]: 'behind' }));
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain(
      "Translation ahead: lectures/x.md: the translation of it on the edition's default branch " +
        `is at source \`${STATE_SHORT}\`, which is later than the source commit this PR translates`
    );
    expect(log.comments[0].body).not.toContain('translate-resync');
  });

  it('stops, with the re-run advice, when the comparison that tells ahead from behind fails', () => {
    const run = runRebase(
      'premise-compare-502',
      scenario(LATER, { [COMPARE_KEY]: { status: 502 } }, [carrierPull])
    );
    const log = checkedLog(run, 1);

    // Not taken as behind: the open PRs are not looked at for it.
    expect(pullListings(log)).toHaveLength(1);
    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).toContain(
      `- \`lectures/x.md\`: the comparison of ${STATE_SHORT} with ${SOURCE_SHORT} in ` +
        `${SOURCE_REPO} (status 502: HTTP 502)`
    );
    expect(body).not.toContain('translate forward');
    expect(body).not.toContain('translate-resync');
  });

  it("stops, with the re-run advice, when the English at main's recorded commit cannot be read", () => {
    const run = runRebase('premise-source-502', scenario({ status: 502 }));
    const log = checkedLog(run, 1);

    expect(log.requests.filter((line) => line.includes('/compare/'))).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      `- \`lectures/x.md\`: lectures/x.md from ${SOURCE_REPO} at ${STATE_SHORT} ` +
        '(status 502: HTTP 502)'
    );
    expect(body).toContain('re-run the failed rebase workflow run');
    expect(body).not.toContain('translate forward');
  });

  it('stops a rename whose new path main already holds at a later commit, rather than overwrite that copy', () => {
    // A later source PR edited q2.md, and its sync translated q2.md as new and
    // merged first: main has q1.md at STATE_SHA and q2.md at a later commit.
    const DEST_SHA = 'dade000000000000000000000000000000000000';
    const run = runRebase(
      'premise-rename-destination',
      rebaseScenario({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...METADATA,
              files: [
                ...METADATA.files,
                { path: 'lectures/q2.md', type: 'renamed', previousPath: 'lectures/q1.md' },
              ],
            }),
          },
        ],
        source: {
          ...base.source,
          [`lectures/q2.md@${SOURCE_SHA}`]: EN,
          [`lectures/q1.md@${SOURCE_SHA}^`]: EN_BEFORE,
          [`lectures/q1.md@${STATE_SHA}`]: EN_BEFORE,
        },
        target: {
          ...base.target,
          [`lectures/q1.md@${BASE}`]: ML,
          [`lectures/q2.md@${BASE}`]: ML,
          [`.translate/state/q1.md.yml@${BASE}`]: X_STATE,
          [`.translate/state/q2.md.yml@${BASE}`]: X_STATE.replace(STATE_SHA, DEST_SHA),
        },
        compare: { [`${DEST_SHA}...${SOURCE_SHA}`]: 'behind' },
      })
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    const { body } = log.comments[0];
    expect(body).toContain(
      "Translation ahead: lectures/q2.md (renamed from lectures/q1.md): the edition's default " +
        'branch already has the lecture under its new name, translated at source `dade000`'
    );
    expect(body).toContain("keeping this PR's removal of `lectures/q1.md` and its state file");
    expect(body).toContain('Where it overlaps #' + MERGED_PR + ', in `lectures/_toc.yml`');
    expect(body).not.toContain('translate-resync');
  });

  it('rebuilds as before when the source has no file at the recorded commit', () => {
    const base404 = scenario(EN_BEFORE);
    delete (base404.source as Record<string, unknown>)[`lectures/x.md@${STATE_SHA}`];
    const run = runRebase('premise-uncheckable', base404);
    const log = checkedLog(run, 0);

    expect(run.stdout).toContain(
      `lectures/x.md: premise not checked — the source has no lectures/x.md at ${STATE_SHORT}; ` +
        'rebuilding as before'
    );
    expect(log.refUpdates).toHaveLength(1);
  });
});

describe('rebase mode, the bibliography entries of a lecture the PR adds (#368)', () => {
  const EN = '# Lecture X\n\nIntro {cite}`NewKey`.\n';
  const ML = '# പാഠം X\n\nആമുഖം {cite}`NewKey`.\n';
  const NEW_STATE = STATE.replace('source-sha: 1111111', `source-sha: ${SOURCE_SHA}`);
  const CONFIG = 'title: T\nbibtex_bibfiles:\n  - _static/refs.bib\n';
  const BIB = 'lectures/_static/refs.bib';
  const PRESENT = '@article{Present,\n  year = {2000}\n}\n';
  const FROM_SOURCE = '@book{NewKey,\n  title = {From the source}\n}';
  const REVIEWED = '@book{NewKey,\n  title = {Corrected by a reviewer}\n}';
  /** `main`'s bibliography with `entry` appended, as a sync or a rebase writes it. */
  const withEntry = (entry: string) =>
    `${PRESENT}\n% --- Entries below added automatically by action-translation (#117) ---\n\n${entry}\n`;

  /** The sibling adds `new.md`, its citation's entry and a ToC line; the merged PR changed the ToC. */
  const adds = (
    branchBib: string | { status: number } | undefined,
    sourceBib: string,
    extra: Partial<Scenario> = {}
  ): Scenario =>
    rebaseScenario({
      openPulls: [
        {
          number: SIBLING_PR,
          head: { ref: SIBLING_BRANCH, sha: 'head000' },
          body: bodyFor({
            ...METADATA,
            files: [
              { path: 'lectures/_toc.yml', type: 'toc' },
              { path: 'lectures/new.md', type: 'markdown' },
            ],
          }),
        },
      ],
      source: {
        [`lectures/_toc.yml@${SOURCE_SHA}`]: TOC_AFTER,
        [`lectures/new.md@${SOURCE_SHA}`]: EN,
        [`${BIB}@${SOURCE_SHA}`]: sourceBib,
      },
      target: {
        'lectures/_toc.yml': TOC_BEFORE,
        'lectures/_config.yml': CONFIG,
        [`${BIB}@${BASE}`]: PRESENT,
        ...(branchBib === undefined ? {} : { [`${BIB}@${SIBLING_BRANCH}`]: branchBib }),
        [`lectures/new.md@${SIBLING_BRANCH}`]: ML,
        [`.translate/state/new.md.yml@${SIBLING_BRANCH}`]: NEW_STATE,
      },
      ...extra,
    });
  const written = (log: RunLog) =>
    Object.fromEntries(log.trees[0].tree.map((entry) => [entry.path, entry.content]));

  it("keeps the entry the PR adds, in the branch's text", () => {
    const run = runRebase('bib-kept', adds(withEntry(REVIEWED), `${PRESENT}\n${FROM_SOURCE}\n`));
    const log = checkedLog(run, 0);

    expect(written(log)).toEqual({
      'lectures/_toc.yml': TOC_AFTER,
      'lectures/new.md': ML,
      '.translate/state/new.md.yml': NEW_STATE,
      [BIB]: withEntry(REVIEWED),
    });
    expect(log.refUpdates).toHaveLength(1);
    expect(run.stdout).toContain('♻️ Rebase complete: 1 rebased, 0 skipped, 0 errors.');
  });

  it('gives a PR that an earlier rebase stripped of its entry the entry back, from the source', () => {
    // The branch's bibliography is `main`'s own, as lecture-python.zh-cn#340's was.
    const run = runRebase('bib-restored', adds(PRESENT, `${PRESENT}\n${FROM_SOURCE}\n`));

    expect(written(checkedLog(run, 0))[BIB]).toBe(withEntry(FROM_SOURCE));
  });

  it('keeps an entry added by hand that the source lacks, rather than refuse the PR', () => {
    const run = runRebase('bib-by-hand', adds(withEntry(REVIEWED), PRESENT));

    expect(written(checkedLog(run, 0))[BIB]).toBe(withEntry(REVIEWED));
  });

  it('writes the entry when the carried lecture is all the rebuild has', () => {
    const run = runRebase(
      'bib-carried-only',
      adds(undefined, `${PRESENT}\n${FROM_SOURCE}\n`, {
        // The merged PR removed old.md, which the sibling removes too, so
        // `main` has nothing left for the sibling to change but new.md.
        mergedPrFiles: [{ filename: 'lectures/old.md', status: 'removed' }],
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: SIBLING_BRANCH, sha: 'head000' },
            body: bodyFor({
              ...METADATA,
              files: [
                { path: 'lectures/old.md', type: 'removed' },
                { path: 'lectures/new.md', type: 'markdown' },
              ],
            }),
          },
        ],
      })
    );

    expect(written(checkedLog(run, 0))).toEqual({
      'lectures/new.md': ML,
      '.translate/state/new.md.yml': NEW_STATE,
      [BIB]: withEntry(FROM_SOURCE),
    });
  });

  it("does not take a note in a carried lecture's state file for a citation", () => {
    const noted = `${NEW_STATE}reviewed: "see {cite}\`Nowhere\`"\n`;
    const base = adds(withEntry(REVIEWED), PRESENT);
    const run = runRebase('bib-state-note', {
      ...base,
      target: { ...base.target, [`.translate/state/new.md.yml@${SIBLING_BRANCH}`]: noted },
    });

    expect(written(checkedLog(run, 0))['.translate/state/new.md.yml']).toBe(noted);
  });

  it('stops, with the branch untouched, for a citation that resolves nowhere', () => {
    const run = runRebase('bib-unresolved', adds(PRESENT, PRESENT));
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain(
      "lectures/new.md:3: citation 'NewKey' resolves in neither the target nor the source " +
        'bibliography'
    );
  });

  it("stops, with a re-run advised, when the branch's bibliography cannot be read", () => {
    const run = runRebase(
      'bib-branch-read-failed',
      adds({ status: 502 }, `${PRESENT}\n${FROM_SOURCE}\n`)
    );
    const log = checkedLog(run, 1);

    expect(log.trees).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain('re-run the failed rebase workflow run');
    expect(log.comments[0].body).toContain(`\`${BIB}\`: ${BIB} on ${SIBLING_BRANCH} (status 502`);
  });
});

describe('rebase mode, a PR that shares only the bibliography with the merged one (#368)', () => {
  const FORK = 'fork000';
  const HEAD = 'head000';
  const BIB = 'lectures/_static/refs.bib';
  const HEADER = '% --- Entries below added automatically by action-translation (#117) ---';
  const PRESENT = '@article{Present,\n  year = {2000}\n}\n';
  const THEIRS = '@book{FromTheMergedPR,\n  title = {One}\n}\n';
  const OURS = '@book{FromThisPR,\n  title = {Two}\n}\n';
  const appended = (...entries: string[]) => `${PRESENT}\n${HEADER}\n\n${entries.join('\n')}`;

  const lecture = (title: string, two: string) =>
    `---\ntranslation:\n  title: ${title}\n  headings:\n    Two: ${two}\n---\n\n` +
    `# ${title}\n\nആമുഖം.\n\n## ${two}\n\nരണ്ട്.\n`;
  /** The lecture the PR updates: as `main` has it, and with a reviewer's corrected title and heading. */
  const UPDATED = lecture('പഴയ ശീർഷകം', 'പഴയ തലക്കെട്ട്');
  const HAND_EDITED = lecture('തിരുത്തിയ ശീർഷകം', 'തിരുത്തിയ തലക്കെട്ട്');
  /** The lecture the PR adds, corrected by hand too. */
  const ADDED = '# പുതിയത്\n\nകൈകൊണ്ട് തിരുത്തിയത് {cite}`FromThisPR`.\n';

  const AT_FORK = {
    'lectures/x.md': UPDATED,
    'lectures/other.md': 'before\n',
    'lectures/gone.md': 'removed by the PR\n',
    [BIB]: PRESENT,
  };
  const ON_MAIN = { ...AT_FORK, 'lectures/other.md': 'after\n', [BIB]: appended(THEIRS) };
  const ON_BRANCH = {
    'lectures/x.md': HAND_EDITED,
    'lectures/other.md': 'before\n',
    'lectures/new.md': ADDED,
    'notes/by-hand.md': 'A file no metadata declares.\n',
    [BIB]: appended(OURS),
  };
  const FILES = [
    { path: 'lectures/gone.md', type: 'removed' },
    { path: 'lectures/new.md', type: 'markdown' },
    { path: 'lectures/x.md', type: 'markdown' },
  ];

  /** The merged PR changed other.md and the bibliography; the sibling's metadata declares neither. */
  const shares = (extra: Partial<Scenario> = {}): Scenario =>
    rebaseScenario({
      mergedPrFiles: [
        { filename: 'lectures/other.md', status: 'modified' },
        { filename: BIB, status: 'modified' },
      ],
      openPulls: [
        {
          number: SIBLING_PR,
          head: { ref: SIBLING_BRANCH, sha: HEAD },
          body: bodyFor({ ...METADATA, files: FILES }),
        },
      ],
      pullFiles: { [SIBLING_PR]: [...FILES.map(({ path: p }) => p), BIB] },
      mergeBase: FORK,
      commits: { [FORK]: AT_FORK, [BASE]: ON_MAIN, [HEAD]: ON_BRANCH },
      source: {},
      target: {},
      ...extra,
    });
  /** The whole tree the run committed: `main`'s, with the run's entries applied. */
  const committed = (log: RunLog) => {
    const files: Record<string, string> = { ...ON_MAIN };
    const known = [ON_MAIN, ON_BRANCH].flatMap((tree) => Object.values(tree));
    const bySha = new Map(
      known.map((content) => [createHash('sha1').update(content).digest('hex'), content])
    );
    expect(log.trees[0].base_tree).toBe(BASE_TREE);
    for (const entry of log.trees[0].tree) {
      const name = entry.path as string;
      if (entry.sha === null) delete files[name];
      else files[name] = (entry.content as string) ?? bySha.get(entry.sha as string);
    }
    return files;
  };
  const untouched = (log: RunLog) => {
    expect(log.trees).toEqual([]);
    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
  };

  it("gives the PR both PRs' entries, and keeps every edit made on its branch, with no model call", () => {
    const run = runRebase('shared-bib', shares());
    const log = checkedLog(run, 0);

    expect(committed(log)).toEqual({
      'lectures/x.md': HAND_EDITED,
      'lectures/new.md': ADDED,
      'notes/by-hand.md': 'A file no metadata declares.\n',
      'lectures/other.md': 'after\n',
      [BIB]: appended(THEIRS, OURS),
    });
    expect(log.commits).toHaveLength(1);
    expect(log.commits[0].parents).toEqual([HEAD, BASE]);
    // Not forced, so a commit pushed meanwhile stops the move.
    expect(log.refUpdates).toEqual([
      { ref: `heads/${SIBLING_BRANCH}`, sha: 'commit-rebased', force: false },
    ]);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].on).toBe(`${EDITION}#${SIBLING_PR}`);
    expect(log.comments[0].body).toContain('♻️ **Merged `main` into this branch**');
    expect(log.comments[0].body).toContain(`Both PRs change \`${BIB}\``);
    expect(log.comments[0].body).toContain("`main`'s other changes since the branch last had it");
    expect(run.stdout).toContain(
      '♻️ Rebase complete: 0 rebased, 1 merged with main, 0 skipped, 0 errors.'
    );
  });

  describe('naming the declared lectures the PR does not change', () => {
    const NOTICE = '**Not delivered by this PR.**';
    /** The PR also declares two lectures the sync refused: one the edition has, one it lacks. */
    const declares = (extra: Partial<Scenario> = {}) => {
      const files = [
        { path: 'lectures/refused.md', type: 'markdown' },
        { path: 'lectures/refused-new.md', type: 'markdown' },
        ...FILES,
      ];
      const base = shares();
      return shares({
        openPulls: [{ ...base.openPulls[0], body: bodyFor({ ...METADATA, files }) }],
        commits: {
          [FORK]: { ...AT_FORK, 'lectures/refused.md': 'old\n' },
          [BASE]: { ...ON_MAIN, 'lectures/refused.md': 'old\n' },
          [HEAD]: { ...ON_BRANCH, 'lectures/refused.md': 'old\n' },
        },
        ...extra,
      });
    };

    it('names them in the comment of a merge, and warns in the log', () => {
      const run = runRebase('undelivered-merged', declares());
      const { comments, refUpdates } = checkedLog(run, 0);

      expect(refUpdates).toHaveLength(1);
      const [done, notice] = comments[0].body.split(`\n\n⚠️ ${NOTICE}`);
      expect(done).toMatch(/^♻️ \*\*Merged `main` into this branch\*\*.*came in too\.$/s);
      expect(notice.split('\n').filter((line) => line.startsWith('- '))).toEqual([
        '- `lectures/refused.md`',
        '- `lectures/refused-new.md` (`main` does not have it either)',
      ]);
      expect(notice).toContain(`the source PR, ${SOURCE_REPO}#12, if one was opened`);
      expect(notice).toContain('`Translation sync failed for PR #12 (ml)`');
      expect(run.stdout).toContain(
        `::warning::PR #${SIBLING_PR}: declares 2 lecture(s) that its diff does not change, so ` +
          'merging it does not deliver them: lectures/refused.md, lectures/refused-new.md'
      );
    });

    it('names them when the merge is left to a person, who would clear the conflict too', () => {
      const base = declares();
      const run = runRebase('undelivered-conflict', {
        ...base,
        commits: { ...base.commits, [HEAD]: { ...ON_BRANCH, 'lectures/other.md': 'mine\n' } },
      });
      const { comments } = checkedLog(run, 1);

      expect(comments[0].body).toContain('**Not brought up to date**');
      expect(comments[0].body).toContain(NOTICE);
      expect(comments[0].body).toContain('- `lectures/refused-new.md` (`main` does not have');
      expect(run.stdout).toContain('declares 2 lecture(s) that its diff does not change');
    });

    it('names what the two lists show when a tree cannot be read', () => {
      const base = declares();
      const run = runRebase('undelivered-half-read', {
        ...base,
        commits: { ...base.commits, [BASE]: { status: 403 } },
      });
      const { body } = checkedLog(run, 1).comments[0];

      expect(body).toContain('- `lectures/refused.md`\n- `lectures/refused-new.md`\n');
    });

    it("says nothing of them when the PR's files are unread, or it is no longer open", () => {
      const pullFiles = { [SIBLING_PR]: { status: 403 } };
      const unread = checkedLog(runRebase('undelivered-unread', declares({ pullFiles })), 1);
      expect(unread.comments[0].body).not.toContain(NOTICE);

      const pullStates = { [SIBLING_PR]: ['open', 'closed'] };
      const closed = runRebase('undelivered-closed', declares({ pullStates }));
      expect(checkedLog(closed, 0).comments).toEqual([]);
      expect(closed.stdout).not.toContain('declares 2 lecture(s)');
    });

    it('says nothing on a PR whose diff changes all it declares', () => {
      const run = runRebase('undelivered-none', shares());

      expect(checkedLog(run, 0).comments[0].body).not.toContain(NOTICE);
      expect(run.stdout).not.toContain('that its diff does not change');
    });
  });

  it('skips a PR that shares no file with the merged one, state files included', () => {
    const run = runRebase(
      'shared-nothing',
      shares({
        mergedPrFiles: [
          { filename: 'lectures/other.md', status: 'modified' },
          { filename: '.translate/state/other.md.yml', status: 'modified' },
          { filename: BIB, status: 'modified' },
        ],
        pullFiles: { [SIBLING_PR]: ['lectures/x.md', '.translate/state/x.md.yml'] },
      })
    );
    const log = checkedLog(run, 0);

    untouched(log);
    expect(log.comments).toEqual([]);
    expect(run.stdout).toContain(`PR #${SIBLING_PR}: No file overlap with merged PR — skipping.`);
    expect(run.stdout).toContain('♻️ Rebase complete: 0 rebased, 1 skipped, 0 errors.');
  });

  it('skips a PR that changes the bibliography when the merged one did not', () => {
    const run = runRebase(
      'bib-not-merged',
      shares({ mergedPrFiles: [{ filename: 'lectures/other.md', status: 'modified' }] })
    );
    const log = checkedLog(run, 0);

    untouched(log);
    expect(log.comments).toEqual([]);
    expect(run.stdout).toContain('♻️ Rebase complete: 0 rebased, 1 skipped, 0 errors.');
  });

  it("fails, rather than skip the PR, when the PR's files cannot be read", () => {
    const run = runRebase('files-unread', shares({ pullFiles: { [SIBLING_PR]: { status: 403 } } }));
    const log = checkedLog(run, 1);

    untouched(log);
    expect(log.comments).toHaveLength(1);
    expect(log.comments[0].body).toContain('files unread');
    expect(log.comments[0].body).toContain('re-run the failed rebase workflow run');
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  it('only warns about a shared file that is not a bibliography', () => {
    const run = runRebase(
      'shared-other',
      shares({ pullFiles: { [SIBLING_PR]: ['lectures/x.md', 'lectures/other.md'] } })
    );

    untouched(checkedLog(run, 0));
    expect(run.stdout).toContain(`PR #${SIBLING_PR}: also changes lectures/other.md, which`);
    expect(run.stdout).toContain('0 rebased, 1 skipped, 0 errors.');
  });

  it('leaves the branch alone when main and the PR changed another file too', () => {
    const run = runRebase(
      'shared-conflict',
      shares({
        commits: {
          [FORK]: AT_FORK,
          [BASE]: { ...ON_MAIN, 'lectures/x.md': `${UPDATED}\nമറ്റൊന്ന്.\n` },
          [HEAD]: ON_BRANCH,
        },
      })
    );
    const log = checkedLog(run, 1);

    untouched(log);
    expect(log.comments[0].body).toContain('main and this PR have both changed `lectures/x.md`');
    expect(log.comments[0].body).not.toContain('resync');
  });

  describe('when main and the PR have both changed `_toc.yml` too', () => {
    const TOC = 'lectures/_toc.yml';
    const toc = (...files: string[]) =>
      `format: jb-book\nroot: intro\nchapters:\n${files.map((f) => `- file: ${f}\n`).join('')}`;
    const MERGED = toc('from_main', 'a', 'b', 'c', 'new');
    /** `main` lists a lecture first, the PR lists its own last, unless `extra` says otherwise. */
    const both = (extra: { main?: object; branch?: object; fork?: object } = {}) =>
      shares({
        commits: {
          [FORK]: { ...AT_FORK, [TOC]: toc('a', 'b', 'c'), ...extra.fork },
          [BASE]: { ...ON_MAIN, [TOC]: toc('from_main', 'a', 'b', 'c'), ...extra.main },
          [HEAD]: { ...ON_BRANCH, [TOC]: toc('a', 'b', 'c', 'new'), ...extra.branch },
        } as Scenario['commits'],
      });

    it('merges it as git does, and says so', () => {
      const run = runRebase('shared-toc', both());
      const log = checkedLog(run, 0);
      const files = committed(log);

      expect(files[TOC]).toBe(MERGED);
      expect(files[BIB]).toBe(appended(THEIRS, OURS));
      expect(log.commits[0].parents).toEqual([HEAD, BASE]);
      expect(log.comments[0].body).toContain(`Both PRs change \`${BIB}\`. Both`);
      expect(log.comments[0].body).toContain(
        `\`main\` and this PR had both changed \`${TOC}\` too; it now has the changes of both.`
      );
      expect(run.stdout).toContain(`keeping both sides' changes to ${BIB}, ${TOC}.`);
    });

    it('says nothing of a ToC only one side changed', () => {
      const run = runRebase('shared-toc-one', both({ main: { [TOC]: toc('a', 'b', 'c') } }));
      const log = checkedLog(run, 0);

      expect(log.trees[0].tree.find(({ path: name }) => name === TOC)).toHaveProperty('sha');
      expect(log.comments[0].body).not.toContain(TOC);
      expect(log.comments[0].body).not.toContain('had both changed');
    });

    const other = 'lectures/other_toc.yml';
    const state = '.translate/state/x.md.yml';
    it.each([
      [
        'the two changed the same lines',
        { main: { [TOC]: toc('a', 'b', 'c', 'mine') } },
        `both changed \`${TOC}\`: they changed the same lines`,
      ],
      [
        'the merge would list a lecture twice',
        { main: { [TOC]: toc('new', 'a', 'b', 'c') } },
        `both changed \`${TOC}\`: merged line by line, it lists new twice`,
      ],
      // The texts would merge, so only the mode stands in the way.
      [
        'the PR made it a link',
        { branch: { [TOC]: { content: toc('a', 'b', 'c', 'new'), mode: '120000' } } },
        `both changed \`${TOC}\``,
      ],
      [
        'main made it executable',
        { main: { [TOC]: { content: toc('from_main', 'a', 'b', 'c'), mode: '100755' } } },
        `both changed \`${TOC}\``,
      ],
      ['the PR deleted it', { branch: { [TOC]: undefined } }, `both changed \`${TOC}\``],
      [
        'a state file differs as well',
        { fork: { [state]: '1\n' }, main: { [state]: '2\n' }, branch: { [state]: '3\n' } },
        `both changed \`${state}\``,
      ],
      [
        'a lecture was changed in different places by the two',
        { main: { 'lectures/x.md': UPDATED.replace('രണ്ട്.', 'രണ്ട്, main-ൽ.') } },
        'both changed `lectures/x.md`',
      ],
      [
        'the file is named otherwise',
        {
          fork: { [other]: toc('a', 'b', 'c') },
          main: { [other]: toc('from_main', 'a', 'b', 'c') },
          branch: { [other]: toc('a', 'b', 'c', 'new') },
        },
        `both changed \`${other}\``,
      ],
    ])('leaves the branch alone when %s', (_what, extra, error) => {
      const log = checkedLog(runRebase('shared-toc-conflict', both(extra)), 1);

      untouched(log);
      expect(log.comments[0].body).toContain(`main and this PR have ${error}`);
    });

    it('leaves the branch alone, and says why, when git cannot be run', () => {
      const run = runRebase('shared-toc-no-git', both(), { PATH: '/nonexistent' });
      const log = checkedLog(run, 1);

      untouched(log);
      expect(log.comments[0].body).toMatch(
        /both changed `lectures\/_toc\.yml`: git could not merge it \(.*ENOENT/
      );
    });

    it('names what the PR does not deliver, which the ToC no longer shows', () => {
      const base = both();
      const files = [...FILES, { path: 'lectures/refused.md', type: 'markdown' }];
      const openPulls = [{ ...base.openPulls[0], body: bodyFor({ ...METADATA, files }) }];
      const log = checkedLog(runRebase('shared-toc-undelivered', { ...base, openPulls }), 0);

      expect(log.comments[0].body).toContain('- `lectures/refused.md` (`main` does not have it');
    });
  });

  it('leaves the branch alone when both changed the same entry', () => {
    const run = runRebase(
      'shared-entry',
      shares({
        commits: {
          [FORK]: AT_FORK,
          [BASE]: ON_MAIN,
          [HEAD]: { ...ON_BRANCH, [BIB]: appended(THEIRS.replace('One', 'Uno')) },
        },
      })
    );
    const log = checkedLog(run, 1);

    untouched(log);
    expect(log.comments[0].body).toContain('to be settled by hand: FromTheMergedPR');
  });

  it('writes nothing when the branch has main in it already', () => {
    const run = runRebase(
      'shared-merged',
      shares({ mergeBase: BASE, commits: { [BASE]: ON_MAIN, [HEAD]: ON_BRANCH } })
    );

    untouched(checkedLog(run, 0));
    expect(run.stdout).toContain('0 rebased, 1 skipped, 0 errors.');
  });

  it('leaves the branch alone when GitHub does not list all its files', () => {
    // Taken for the whole branch, the cut list would say that the PR deletes z.md.
    const z = { 'lectures/z.md': 'on every side\n' };
    const commits = {
      [FORK]: { ...AT_FORK, ...z },
      [BASE]: { ...ON_MAIN, ...z },
      [HEAD]: { truncated: ON_BRANCH },
    };
    const log = checkedLog(runRebase('shared-truncated', shares({ commits })), 1);

    untouched(log);
    expect(log.comments[0].body).toContain('GitHub did not list every file at ');
  });

  it('fails when the branch moved meanwhile, and the PR is told', () => {
    const run = runRebase('shared-raced', shares({ gitFailures: { refs: 422 } }));
    const log = checkedLog(run, 1);

    expect(log.refUpdates[0].force).toBe(false);
    expect(log.comments[0].body).toContain('ref refused');
    expect(run.stdout).toContain('Rebase complete: 0 rebased, 0 skipped, 1 errors.');
  });

  const without = (tree: Record<string, string>, name: string) =>
    Object.fromEntries(Object.entries(tree).filter(([key]) => key !== name));
  const BOTH_CHANGED = `have both changed \`${BIB}\``;
  it.each([
    ['was deleted on main', without(ON_MAIN, BIB), ON_BRANCH, BOTH_CHANGED],
    ['was deleted by the PR', ON_MAIN, without(ON_BRANCH, BIB), BOTH_CHANGED],
    [
      'has an entry with no closing brace on the branch',
      ON_MAIN,
      { ...ON_BRANCH, [BIB]: appended(OURS.replace(/\}\n$/, '')) },
      'FromThisPR has no closing brace in this PR',
    ],
  ])('leaves the branch alone when the bibliography %s', (_what, main, branch, error) => {
    const commits = { [FORK]: AT_FORK, [BASE]: main, [HEAD]: branch };
    const log = checkedLog(runRebase('shared-bib-unmergeable', shares({ commits })), 1);

    untouched(log);
    expect(log.comments[0].body).toContain(error);
  });

  it('keeps an executable file, a link, a submodule and a mode the branch changed', () => {
    const script = { content: '#!/bin/sh\n', mode: '100755' };
    const link = { content: 'x.md', mode: '120000' };
    const submodule = { content: 'theme commit', mode: '160000', type: 'commit' };
    const run = runRebase(
      'shared-modes',
      shares({
        commits: {
          [FORK]: { ...AT_FORK, 'tools/run.sh': script.content },
          [BASE]: { ...ON_MAIN, 'tools/run.sh': script.content },
          [HEAD]: {
            ...ON_BRANCH,
            'tools/run.sh': script,
            'lectures/link.md': link,
            theme: submodule,
          },
        },
      })
    );
    const { tree } = checkedLog(run, 0).trees[0];
    const entry = (name: string) => tree.find((item) => item.path === name);

    expect(entry('tools/run.sh')).toMatchObject({ mode: '100755', type: 'blob' });
    expect(entry('lectures/link.md')).toMatchObject({ mode: '120000', type: 'blob' });
    expect(entry('theme')).toMatchObject({ mode: '160000', type: 'commit' });
  });

  it('moves nothing, and says so, when main already holds all that the PR changes', () => {
    const run = runRebase('shared-nothing-left', shares({ treeUnchanged: true }));
    const log = checkedLog(run, 1);

    expect(log.commits).toEqual([]);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain('main already holds everything this PR changes');
  });

  it.each([
    ['before its turn', ['closed'], {}, 0],
    // Its branch is deleted, so the read of its files fails.
    ['while its files are read', ['open', 'closed'], { [HEAD]: { status: 404 } }, 0],
    ['once its commit is ready', ['open', 'closed'], {}, 1],
  ])('leaves a PR merged or closed %s alone, with no comment', (_when, states, commits, made) => {
    const base = shares();
    const run = runRebase('shared-closed', {
      ...base,
      pullStates: { [SIBLING_PR]: states },
      commits: { ...base.commits, ...commits },
    });
    const log = checkedLog(run, 0);

    expect(log.commits).toHaveLength(made);
    expect(log.refUpdates).toEqual([]);
    expect(log.comments).toEqual([]);
    expect(run.stdout).toContain(`PR #${SIBLING_PR}: merged or closed since the run began`);
    expect(run.stdout).not.toContain('No file overlap');
    expect(run.stdout).toContain('♻️ Rebase complete: 0 rebased, 1 skipped, 0 errors.');
  });

  it("does not refresh a closed PR's branch with `rebase-stale-siblings` on", () => {
    const run = runRebase(
      'shared-closed-stale',
      shares({ pullStates: { [SIBLING_PR]: 'closed' } }),
      {
        'INPUT_REBASE-STALE-SIBLINGS': 'true',
      }
    );

    expect(checkedLog(run, 0).comments).toEqual([]);
  });

  it('fails when the head branch was renamed meanwhile', () => {
    const run = runRebase(
      'shared-renamed',
      shares({ pullStates: { [SIBLING_PR]: ['open', { state: 'open', ref: 'renamed' }] } })
    );
    const log = checkedLog(run, 1);

    expect(log.refUpdates).toEqual([]);
    expect(log.comments[0].body).toContain('is now renamed, which a re-run of the workflow');
  });

  it('merges with `bibliography: off` too', () => {
    const run = runRebase('shared-off', shares(), { INPUT_BIBLIOGRAPHY: 'off' });

    expect(committed(checkedLog(run, 0))[BIB]).toBe(appended(THEIRS, OURS));
  });

  it('leaves a `translate forward` PR to its usual treatment, its files unread', () => {
    const run = runRebase(
      'shared-resync',
      shares({
        openPulls: [
          {
            number: SIBLING_PR,
            head: { ref: 'resync/x', sha: HEAD },
            body: bodyFor({ ...METADATA, mode: 'resync', sourcePR: 0, files: [FILES[2]] }),
          },
        ],
      })
    );
    const log = checkedLog(run, 0);

    untouched(log);
    expect(log.requests.filter((line) => line.includes(`/pulls/${SIBLING_PR}/files`))).toEqual([]);
    expect(run.stdout).toContain('0 rebased, 1 skipped, 0 errors.');
  });
});
