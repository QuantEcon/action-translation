/**
 * Tests for the sync premise check (#420): a lecture in update mode syncs only
 * when the edition's translation starts from the English the source PR
 * changed, or when an open translation PR in the edition carries the English
 * in between; that lecture syncs as a stacked PR, with its diagnosis recorded.
 *
 * The check reads the `source-sha` the edition's state file records, reads the
 * source file at that commit, and compares the text with the old English the
 * run fetched. The fake reader below answers each read from a table and
 * records it, so each test states what the source holds and checks exactly
 * what was read. `runSync` wires the check in `src/index.ts`, which no test
 * can import (#169); src/__tests__/action-sync-scope.test.ts runs that wiring
 * in the built bundle.
 */

import {
  checkSyncPremise,
  editionPath,
  findCarryingPulls,
  formatHeldBackError,
  formatPremiseRecovery,
  formatRebasePremiseRecovery,
  formatStillOpenDiagnosis,
  githubPremiseReader,
  HeldBackLecture,
  judgePremise,
  OpenPull,
  PremiseInput,
  PremiseReader,
  recordedSourceSha,
  StateRead,
  StillOpenLecture,
  takesUpdateMode,
} from '../sync-premise.js';
import { FileToSync, Logger } from '../sync-orchestrator.js';

// =============================================================================
// FIXTURES
// =============================================================================

const SOURCE = { owner: 'QuantEcon', repo: 'lecture-python.myst' };
const EDITION = { owner: 'QuantEcon', repo: 'lecture-python.zh-cn' };
const EDITION_NAME = 'QuantEcon/lecture-python.zh-cn';
const PR = 1105;
/** This run's source commit: the PR's merge commit. */
const MERGE = 'abcdef0123456789';
/** The commit a state file records. */
const STATE_SHA = 'a4fbd86c0ffee000';

const OLD = '# Lecture\n\nOld text.\n';
const NEW = '# Lecture\n\nNew text.\n';
/** English from a change that never reached the edition. */
const OLDER = '# Lecture\n\nOlder text.\n';

function state(sha: string): string {
  return [
    `source-sha: ${sha}`,
    'synced-at: "2026-11-02"',
    'model: claude-sonnet-5',
    'mode: UPDATE',
    'section-count: 4',
    '',
  ].join('\n');
}

const found = (content: string): StateRead => ({ status: 'found', content });

function updated(filename: string, extra: Partial<FileToSync> = {}): FileToSync {
  return {
    filename,
    type: 'markdown',
    newContent: NEW,
    oldContent: OLD,
    targetContent: '# 讲座\n',
    existingFileSha: 't-sha',
    isNewFile: false,
    sourceCommitSha: MERGE,
    ...extra,
  };
}

function renamed(filename: string, previousFilename: string): FileToSync {
  return {
    filename,
    type: 'renamed',
    newContent: NEW,
    oldContent: OLD,
    targetContent: '# 讲座\n',
    previousFilename,
    oldFileSha: 't-old',
    isNewFile: false,
    sourceCommitSha: MERGE,
  };
}

function metadataBody(
  files: unknown[],
  sourcePR = 1101,
  sourceRepo = 'QuantEcon/lecture-python.myst'
) {
  const metadata = {
    sourceRepo,
    sourcePR,
    sourceCommitSha: 'eeee111',
    targetBaseSha: 'ffff222',
    sourceLanguage: 'en',
    targetLanguage: 'zh-cn',
    claudeModel: 'claude-sonnet-5',
    files,
  };
  return `Body\n\n<!-- translation-sync-metadata\n${JSON.stringify(metadata)}\n-->`;
}

function syncPull(number: number, files: unknown[], sourcePR = 1101): OpenPull {
  return {
    number,
    head: {
      ref: `translation-sync-2026-11-02T00-00-00-pr-${sourcePR}`,
      repo: { full_name: EDITION_NAME },
    },
    body: metadataBody(files, sourcePR),
  };
}

/** A fake reader: source text by `<path>@<ref>`, comparisons by `<base>...<head>`. */
function fakeReader(options: {
  source?: Record<string, string>;
  sourceFailure?: Record<string, Error>;
  compare?: Record<string, string | Error>;
  pulls?: OpenPull[] | Error;
}) {
  const calls: string[] = [];
  const reader: PremiseReader = {
    async readSource(path, ref) {
      calls.push(`source ${path}@${ref}`);
      const failure = options.sourceFailure?.[`${path}@${ref}`];
      if (failure) throw failure;
      return options.source?.[`${path}@${ref}`];
    },
    async compareSource(base, head) {
      calls.push(`compare ${base}...${head}`);
      const answer = options.compare?.[`${base}...${head}`];
      if (answer === undefined) throw new Error('no comparison');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async listOpenPulls() {
      calls.push('list pulls');
      if (options.pulls instanceof Error) throw options.pulls;
      return options.pulls ?? [];
    },
  };
  return { reader, calls };
}

function recordingLogger() {
  const lines: string[] = [];
  const logger: Logger = {
    info: (m) => lines.push(`info: ${m}`),
    warning: (m) => lines.push(`warning: ${m}`),
    error: (m) => lines.push(`error: ${m}`),
  };
  return { logger, lines };
}

function input(files: FileToSync[], reads: Record<string, StateRead>): PremiseInput {
  return {
    files,
    stateReads: new Map(Object.entries(reads)),
    docsFolder: 'lectures/',
    sourceSha: MERGE,
    source: SOURCE,
    prNumber: PR,
    edition: EDITION,
    targetLanguage: 'zh-cn',
  };
}

// =============================================================================
// PURE PARTS
// =============================================================================

describe('recordedSourceSha', () => {
  it('takes a plain or quoted SHA', () => {
    expect(recordedSourceSha(state('a4fbd86'))).toBe('a4fbd86');
    expect(recordedSourceSha(state('"a4fbd86"'))).toBe('a4fbd86');
    expect(recordedSourceSha(state(' "  a4fbd86  "'))).toBe('a4fbd86');
  });

  it('takes no SHA from a missing, empty or `unknown` value', () => {
    expect(recordedSourceSha('synced-at: "2026-11-02"\nmode: NEW\n')).toBeUndefined();
    expect(recordedSourceSha(state('""'))).toBeUndefined();
    expect(recordedSourceSha(state('unknown'))).toBeUndefined();
    expect(recordedSourceSha(state('~'))).toBeUndefined();
  });

  it('takes no SHA that YAML loads as a number, whose leading zeros may be gone', () => {
    expect(recordedSourceSha(state('1111111'))).toBeUndefined();
    expect(recordedSourceSha(state('0123456'))).toBeUndefined();
  });

  it('takes no SHA from text that is not a YAML mapping', () => {
    expect(recordedSourceSha('')).toBeUndefined();
    expect(recordedSourceSha('- a\n- b\n')).toBeUndefined();
    expect(recordedSourceSha('just text')).toBeUndefined();
    expect(recordedSourceSha('source-sha: [unclosed\n')).toBeUndefined();
  });
});

describe('takesUpdateMode and editionPath', () => {
  it('is true for a changed lecture the edition has, and a rename with a translation', () => {
    expect(takesUpdateMode(updated('lectures/a.md'))).toBe(true);
    expect(takesUpdateMode(renamed('lectures/b.md', 'lectures/a.md'))).toBe(true);
  });

  it('is false for a new lecture, a rename without one, a ToC and a removal', () => {
    expect(takesUpdateMode(updated('lectures/a.md', { isNewFile: true }))).toBe(false);
    expect(
      takesUpdateMode({ ...renamed('lectures/b.md', 'lectures/a.md'), targetContent: '' })
    ).toBe(false);
    expect(takesUpdateMode({ filename: 'lectures/_toc.yml', type: 'toc', isNewFile: false })).toBe(
      false
    );
    expect(takesUpdateMode({ filename: 'lectures/a.md', type: 'removed', isNewFile: false })).toBe(
      false
    );
  });

  it('places a renamed lecture under its old path', () => {
    expect(editionPath(updated('lectures/a.md'))).toBe('lectures/a.md');
    expect(editionPath(renamed('lectures/b.md', 'lectures/a.md'))).toBe('lectures/a.md');
  });
});

describe('judgePremise', () => {
  it('holds when the English at the recorded commit is the English this PR changed', () => {
    expect(judgePremise(OLD, NEW, OLD)).toBe('holds');
  });

  it('is carried when it is the English this PR changed to', () => {
    expect(judgePremise(OLD, NEW, NEW)).toBe('carried');
  });

  it('is a mismatch otherwise, by exact text', () => {
    expect(judgePremise(OLD, NEW, OLDER)).toBe('mismatch');
    expect(judgePremise(OLD, NEW, `${OLD}\n`)).toBe('mismatch');
  });

  it('holds for a pure rename, whose old and new English are the same', () => {
    expect(judgePremise(OLD, OLD, OLD)).toBe('holds');
  });
});

describe('findCarryingPulls', () => {
  const sourcePr = { repo: 'QuantEcon/lecture-python.myst', number: PR };

  it('finds open translation PRs that declare the lecture, in number order', () => {
    const pulls = [
      syncPull(312, [{ path: 'lectures/a.md', type: 'markdown' }]),
      syncPull(311, [{ path: 'lectures/other.md', type: 'markdown' }, { path: 'lectures/a.md' }]),
      syncPull(310, [{ path: 'lectures/other.md', type: 'markdown' }]),
    ];
    expect(findCarryingPulls(pulls, ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([311, 312]);
  });

  it('matches either name of a rename, on either side', () => {
    const pulls = [
      syncPull(20, [{ path: 'lectures/b.md', type: 'renamed', previousPath: 'lectures/a.md' }]),
      syncPull(21, [{ path: 'lectures/a.md', type: 'markdown' }]),
    ];
    expect(findCarryingPulls(pulls, ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([20, 21]);
    expect(
      findCarryingPulls(pulls, ['lectures/b.md', 'lectures/a.md'], sourcePr, EDITION_NAME)
    ).toEqual([20, 21]);
  });

  it('counts a forward resync PR, on a `resync/` branch', () => {
    const pull: OpenPull = {
      number: 30,
      head: { ref: 'resync/a', repo: { full_name: EDITION_NAME } },
      body: metadataBody([{ path: 'lectures/a.md', type: 'markdown' }], 0),
    };
    expect(findCarryingPulls([pull], ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([30]);
  });

  it('ignores removals, ToCs, other branches, PRs without metadata and this same source PR', () => {
    const pulls: OpenPull[] = [
      syncPull(40, [{ path: 'lectures/a.md', type: 'removed' }]),
      syncPull(41, [{ path: 'lectures/a.md', type: 'toc' }]),
      { number: 42, head: { ref: 'seed/a' }, body: metadataBody([{ path: 'lectures/a.md' }]) },
      { number: 43, head: { ref: 'translation-sync-x-pr-1' }, body: 'no metadata' },
      { number: 44, head: { ref: 'translation-sync-x-pr-1' }, body: null },
      syncPull(45, [{ path: 'lectures/a.md', type: 'markdown' }], PR),
    ];
    expect(findCarryingPulls(pulls, ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([]);
  });

  it('ignores a PR whose head branch is in a fork or a deleted repository', () => {
    // Anyone can open such a PR on a public edition, with any branch name and
    // any metadata; counting it would sync a lecture the check holds back.
    const declaring = syncPull(50, [{ path: 'lectures/a.md', type: 'markdown' }]);
    const pulls: OpenPull[] = [
      {
        ...declaring,
        number: 50,
        head: { ...declaring.head, repo: { full_name: 'someone/lecture-python.zh-cn' } },
      },
      { ...declaring, number: 51, head: { ...declaring.head, repo: null } },
      { ...declaring, number: 52, head: { ref: declaring.head.ref } },
    ];
    expect(findCarryingPulls(pulls, ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([]);
  });

  it('compares the head repository case-insensitively, as GitHub does', () => {
    const declaring = syncPull(53, [{ path: 'lectures/a.md', type: 'markdown' }]);
    const pull: OpenPull = {
      ...declaring,
      head: { ...declaring.head, repo: { full_name: 'quantecon/Lecture-Python.zh-CN' } },
    };
    expect(findCarryingPulls([pull], ['lectures/a.md'], sourcePr, EDITION_NAME)).toEqual([53]);
  });
});

describe('message wording', () => {
  const failure = (extra: Partial<HeldBackLecture>): HeldBackLecture => ({
    file: 'lectures/olg_adaptive_money.md',
    statePath: '.translate/state/olg_adaptive_money.md.yml',
    stateSha: STATE_SHA,
    sourceSha: MERGE,
    case: 'behind',
    ...extra,
  });
  const stillOpen = (openPulls: string[]): StillOpenLecture => ({
    file: 'lectures/olg_adaptive_money.md',
    statePath: '.translate/state/olg_adaptive_money.md.yml',
    stateSha: STATE_SHA,
    sourceSha: MERGE,
    case: 'still-open',
    openPulls,
  });

  it('diagnoses a translation behind an open PR: names it, says to merge it first', () => {
    expect(formatStillOpenDiagnosis(stillOpen([`${EDITION_NAME}#311`]), 'zh-cn')).toBe(
      "Translation behind: lectures/olg_adaptive_money.md: zh-cn's translation of it is at " +
        "source `a4fbd86`. This PR's change assumes the English that translation PR " +
        'QuantEcon/lecture-python.zh-cn#311 carries, and it is still open in the edition. ' +
        'Merge it, then carry this change.'
    );
  });

  it('names every open PR that carries the lecture', () => {
    const diagnosis = formatStillOpenDiagnosis(stillOpen(['o/e#1', 'o/e#2', 'o/e#3']), 'zh-cn');
    expect(diagnosis).toContain(
      'translation PRs o/e#1, o/e#2 and o/e#3 carry, and they are still open in the edition. ' +
        'Merge them, then carry this change.'
    );
  });

  it('says a translation is behind a change that never arrived, and to recover first', () => {
    expect(formatHeldBackError(failure({}), 'zh-cn')).toBe(
      "Translation behind: lectures/olg_adaptive_money.md: zh-cn's translation of it is at " +
        'source `a4fbd86`. The source changed the lecture after that, and that change never ' +
        'reached the edition. Recover the lecture first; that brings in this change too. ' +
        'It was not synced, and no model call was made.'
    );
  });

  it('says a translation past this change would have later changes undone', () => {
    expect(formatHeldBackError(failure({ case: 'ahead' }), 'fa')).toBe(
      "Translation ahead: lectures/olg_adaptive_money.md: fa's translation of it is at source " +
        "`a4fbd86`, which is later than this PR's merge commit `abcdef0`. Carrying this " +
        'change into it would undo the source changes made since ' +
        '(QuantEcon/action-translation#276). It was not synced, ' +
        'and no model call was made.'
    );
  });

  it('names both paths of a rename', () => {
    expect(
      formatHeldBackError(
        failure({ file: 'lectures/mle_intro.md', previousPath: 'lectures/mle.md' }),
        'zh-cn'
      )
    ).toMatch(/^Translation behind: lectures\/mle_intro\.md \(renamed from lectures\/mle\.md\): /);
  });

  /** The sub-item that says how to correct a wrong state file, for `-f <file>`. */
  const correctState = (file: string, docs = 'lectures', language = 'zh-cn') =>
    '  - If the edition already has the changes made since `a4fbd86`, the state file is ' +
    'wrong, not the lecture: sibling sync PRs merged out of source order leave it at the older ' +
    "PR's commit. Correct it instead of regenerating the lecture: check out this PR's parent, " +
    '`abcdef0^`, in a source clone, run `translate status -s <source clone> -t <edition clone> ' +
    `-l ${language} -d ${docs} -f ${file} --write-state --carried\`, and commit the state ` +
    'file to the edition. A `\\translate-resync` of this PR can then carry its change, if none ' +
    "of the PR's files has changed on the source's default branch since it merged " +
    '(QuantEcon/action-translation#276).';

  it('gives each case its own recovery, and no resync advice for regenerating', () => {
    const lines = formatPremiseRecovery(
      [
        failure({ file: 'lectures/mle_intro.md', previousPath: 'lectures/mle.md' }),
        failure({ file: 'lectures/sub/cons_smooth.md' }),
        failure({ file: 'lectures/later.md', case: 'ahead' }),
      ],
      'lectures/',
      'zh-cn'
    );
    expect(lines.join('\n').split('\n')).toEqual([
      "These lectures were not synced: zh-cn's translation of each does not start from the " +
        'English this PR changed, so its change cannot be carried in.',
      '',
      '- `lectures/mle_intro.md` (renamed from `lectures/mle.md`): recover the lecture first ' +
        "with `translate forward -f mle_intro.md`, after moving the edition's " +
        '`lectures/mle.md` and its state file to the new name, run from a checkout of the ' +
        "source's default branch. That includes this PR's change. A `\\translate-resync` of " +
        'this PR cannot recover it.',
      // The state file and the source at this PR's parent go by the old name.
      correctState('mle.md'),
      '- `lectures/sub/cons_smooth.md`: recover the lecture first with `translate forward -f ' +
        "sub/cons_smooth.md`, run from a checkout of the source's default branch. That " +
        "includes this PR's change. A `\\translate-resync` of this PR cannot recover it.",
      correctState('sub/cons_smooth.md'),
      "- `lectures/later.md`: if the lecture already has this PR's change, nothing is owed. " +
        'If it does not, bring it up to date with `translate forward -f later.md`, run from a ' +
        "checkout of the source's default branch.",
      '',
      '`translate forward` regenerates the whole lecture. On a lecture that has been natively ' +
        'reviewed, carry the missed changes in by hand instead.',
    ]);
  });

  it('names the docs folder as the CLI takes it: no trailing slash, `.` for the root', () => {
    expect(formatPremiseRecovery([failure({ file: 'a.md' })], '', 'fa')).toContain(
      [
        '- `a.md`: recover the lecture first with `translate forward -f a.md`, run from a ' +
          "checkout of the source's default branch. That includes this PR's change. A " +
          '`\\translate-resync` of this PR cannot recover it.',
        correctState('a.md', '.', 'fa'),
      ].join('\n')
    );
    expect(
      formatPremiseRecovery([failure({ file: 'docs/a.md' })], 'docs', 'ml').join('\n')
    ).toContain('-l ml -d docs -f a.md --write-state --carried');
  });

  it('gives no recovery lines when no lecture was held back', () => {
    expect(formatPremiseRecovery([], 'lectures/', 'zh-cn')).toEqual([]);
  });

  describe('for a rebase (#276, #287)', () => {
    it('says a translation on main behind a change no open PR carries would be stamped past it', () => {
      expect(formatHeldBackError(failure({}), 'zh-cn', 'rebase')).toBe(
        'Translation behind: lectures/olg_adaptive_money.md: the translation of it on the ' +
          "edition's default branch is at source `a4fbd86`. The source changed the lecture " +
          'after that and before the change this PR carries, that change never reached the ' +
          'edition, and no open translation PR carries it, so rebuilding this PR on it would ' +
          'record the lecture as synced past a change it never got ' +
          '(QuantEcon/action-translation#287). This PR was not rebuilt, and no model call was ' +
          'made.'
      );
    });

    it('says a translation on main past this change would have later changes undone and its state moved back', () => {
      expect(formatHeldBackError(failure({ case: 'ahead' }), 'fa', 'rebase')).toBe(
        'Translation ahead: lectures/olg_adaptive_money.md: the translation of it on the ' +
          "edition's default branch is at source `a4fbd86`, which is later than the source " +
          "commit this PR translates, `abcdef0`. Rebuilding this PR's change on it would move " +
          'its state file back to that older commit, and undo any change the source made to the ' +
          'lecture since (QuantEcon/action-translation#276). This PR was not rebuilt, and no ' +
          'model call was made.'
      );
    });

    it('names both paths of a rename', () => {
      expect(
        formatHeldBackError(
          failure({ file: 'lectures/mle_intro.md', previousPath: 'lectures/mle.md' }),
          'zh-cn',
          'rebase'
        )
      ).toMatch(
        /^Translation behind: lectures\/mle_intro\.md \(renamed from lectures\/mle\.md\): /
      );
    });

    const match =
      "make the lecture and its state file on this PR's branch match `main`'s, or close the " +
      'PR if nothing else is left in it';

    it('gives each case its own recovery on main or on the branch, and no resync', () => {
      const lines = formatRebasePremiseRecovery(
        [
          failure({ file: 'lectures/mle_intro.md', previousPath: 'lectures/mle.md' }),
          failure({ file: 'lectures/later.md', case: 'ahead' }),
        ],
        'lectures/',
        'zh-cn'
      );
      expect(lines.join('\n').split('\n')).toEqual([
        "The rebase stopped before the branch moved, and translated nothing: `main`'s " +
          "translation of each lecture below is at a source commit this PR's change cannot be " +
          "rebuilt on. A later rebase checks them again against `main`'s state files, whatever " +
          "this PR's branch then holds, since a rebase rebuilds the PR from its source change " +
          "and not from its branch: once `main` is past this PR's source commit, as after " +
          '`translate forward`, every later rebase of this PR stops here until it merges or ' +
          'closes.',
        '',
        "- `lectures/mle_intro.md` (renamed from `lectures/mle.md`): `main`'s translation is " +
          "at source `a4fbd86`, behind the English this PR's change starts from, and no open " +
          'translation PR carries the changes in between. Recover the lecture on `main` first ' +
          "with `translate forward -f mle_intro.md`, after moving the edition's " +
          '`lectures/mle.md` and its state file to the new name, run from a checkout of the ' +
          `source's default branch. That includes this PR's change, so then ${match}.`,
        // The state file goes by the old name, as in sync's advice.
        '  - If `main` already has the changes made since `a4fbd86`, the state file is wrong, ' +
          'not the lecture: sibling sync PRs merged out of source order can leave it at the ' +
          "older PR's commit. Correct it instead of regenerating the lecture: check out " +
          "`abcdef0^`, the parent of this PR's source commit, in a source clone, run " +
          '`translate status -s <source clone> -t <edition clone> -l zh-cn -d lectures -f ' +
          'mle.md --write-state --carried`, bring the state file to `main` by PR, and then ' +
          're-run the failed rebase workflow run.',
        "- `lectures/later.md`: `main`'s translation is at source `a4fbd86`, later than " +
          "`abcdef0`, the source commit this PR translates. If it already has this PR's " +
          `change, nothing is owed for the lecture: ${match}. If it does not, carry this PR's ` +
          "change into `main`'s translation by hand on this branch, keeping `main`'s state " +
          'file, or bring the lecture up to date on `main` with `translate forward -f ' +
          "later.md`, run from a checkout of the source's default branch, and then " +
          `${match}.`,
        '',
        '`translate forward` regenerates the whole lecture. On a lecture that has been ' +
          'natively reviewed, carry the missed changes in by hand instead.',
      ]);
      expect(lines.join('\n')).not.toContain('translate-resync');
    });

    it('speaks of one lecture as one, and gives no lines for none', () => {
      expect(formatRebasePremiseRecovery([failure({ case: 'ahead' })], '', 'fa')[0]).toContain(
        "`main`'s translation of the lecture below is at a source commit"
      );
      expect(formatRebasePremiseRecovery([], 'lectures/', 'zh-cn')).toEqual([]);
    });
  });
});

// =============================================================================
// THE CHECK
// =============================================================================

describe('checkSyncPremise', () => {
  const A = 'lectures/a.md';
  const A_STATE = '.translate/state/a.md.yml';
  const atState = (path: string) => `${path}@${STATE_SHA}`;

  it('keeps a lecture whose translation starts from the old English', async () => {
    const { reader, calls } = fakeReader({ source: { [atState(A)]: OLD } });
    const { logger, lines } = recordingLogger();
    const file = updated(A);
    const result = await checkSyncPremise(
      input([file], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      logger
    );
    expect(result).toEqual({ files: [file], heldBack: [], stillOpen: [], errors: [] });
    expect(calls).toEqual([`source ${A}@${STATE_SHA}`]);
    expect(lines).toEqual([
      `info: ${A}: premise holds — the translation is at source a4fbd86, whose English is the ` +
        'English this PR changed',
    ]);
  });

  it('holds back a lecture behind a change that never arrived, and lists the open PRs once', async () => {
    const { reader, calls } = fakeReader({
      source: { [atState(A)]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
      pulls: [syncPull(310, [{ path: 'lectures/other.md', type: 'markdown' }])],
    });
    const { logger, lines } = recordingLogger();
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      logger
    );
    expect(result.files).toEqual([]);
    expect(result.heldBack).toEqual([
      {
        file: A,
        statePath: A_STATE,
        stateSha: STATE_SHA,
        sourceSha: MERGE,
        case: 'behind',
      },
    ]);
    expect(result.stillOpen).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^Translation behind: lectures\/a\.md: zh-cn's /);
    expect(lines).toContain(`error: ${result.errors[0]}`);
    expect(calls).toEqual([
      `source ${A}@${STATE_SHA}`,
      `compare ${STATE_SHA}...${MERGE}`,
      'list pulls',
    ]);
  });

  it('holds back a lecture behind a change when only a PR from a fork declares it', async () => {
    const forked = syncPull(313, [{ path: A, type: 'markdown' }]);
    const { reader } = fakeReader({
      source: { [atState(A)]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
      pulls: [{ ...forked, head: { ...forked.head, repo: { full_name: 'someone/fork' } } }],
    });
    const { logger } = recordingLogger();
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      logger
    );
    expect(result.files).toEqual([]);
    expect(result.stillOpen).toEqual([]);
    expect(result.heldBack.map((lecture) => lecture.case)).toEqual(['behind']);
  });

  it('syncs a lecture behind an open translation PR that carries it, and records the diagnosis', async () => {
    const { reader, calls } = fakeReader({
      source: { [atState(A)]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
      pulls: [
        syncPull(312, [{ path: A, type: 'markdown' }]),
        syncPull(311, [{ path: A, type: 'markdown' }]),
      ],
    });
    const { logger, lines } = recordingLogger();
    const file = updated(A);
    const result = await checkSyncPremise(
      input([file], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      logger
    );
    expect(result).toEqual({
      files: [file],
      heldBack: [],
      stillOpen: [
        {
          file: A,
          statePath: A_STATE,
          stateSha: STATE_SHA,
          sourceSha: MERGE,
          case: 'still-open',
          openPulls: [`${EDITION_NAME}#311`, `${EDITION_NAME}#312`],
        },
      ],
      errors: [],
    });
    expect(calls).toEqual([
      `source ${A}@${STATE_SHA}`,
      `compare ${STATE_SHA}...${MERGE}`,
      'list pulls',
    ]);
    // A warning, not an error: nothing is held back.
    expect(lines).toEqual([
      `warning: ${A}: the translation is at source a4fbd86, behind the English this PR ` +
        `changed; translation PRs ${EDITION_NAME}#311 and ${EDITION_NAME}#312, still open in ` +
        'the edition, carry the lecture. Syncing as before',
    ]);
  });

  it('reports a lecture as behind, without a PR, when the listing fails', async () => {
    const { reader } = fakeReader({
      source: { [atState(A)]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
      pulls: Object.assign(new Error('Server Error'), { status: 502 }),
    });
    const { logger, lines } = recordingLogger();
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      logger
    );
    expect(result.files).toEqual([]);
    expect(result.heldBack.map((f) => f.case)).toEqual(['behind']);
    expect(result.errors).toHaveLength(1);
    expect(lines).toContain(
      `warning: Could not list the open PRs in ${EDITION_NAME} (Server Error); the lectures ` +
        'behind are reported without one'
    );
  });

  it('reports a lecture as behind when the comparison fails', async () => {
    const { reader } = fakeReader({ source: { [atState(A)]: OLDER } });
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      recordingLogger().logger
    );
    expect(result.heldBack.map((f) => f.case)).toEqual(['behind']);
  });

  it('holds back a lecture already past this change, and lists no PRs for it', async () => {
    const { reader, calls } = fakeReader({
      source: { [atState(A)]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'behind' },
    });
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      recordingLogger().logger
    );
    expect(result.files).toEqual([]);
    expect(result.heldBack.map((f) => f.case)).toEqual(['ahead']);
    expect(result.errors[0]).toMatch(/^Translation ahead: /);
    expect(calls).not.toContain('list pulls');
  });

  it('keeps a lecture whose translation already carries this change', async () => {
    const { reader, calls } = fakeReader({ source: { [atState(A)]: NEW } });
    const file = updated(A);
    const result = await checkSyncPremise(
      input([file], { [A_STATE]: found(state(STATE_SHA)) }),
      reader,
      recordingLogger().logger
    );
    expect(result).toEqual({ files: [file], heldBack: [], stillOpen: [], errors: [] });
    expect(calls).toEqual([`source ${A}@${STATE_SHA}`]);
  });

  describe('a premise it cannot check: the lecture syncs as before', () => {
    const cases: Array<[string, StateRead | undefined, string]> = [
      ['no state file', { status: 'missing' }, `QuantEcon/lecture-python.zh-cn has no ${A_STATE}`],
      ['no state read at all', undefined, `QuantEcon/lecture-python.zh-cn has no ${A_STATE}`],
      ['a state file without source-sha', found('mode: NEW\n'), `${A_STATE} records no usable`],
      ['source-sha: unknown', found(state('unknown')), `${A_STATE} records no usable`],
      ['an unquoted all-digit SHA', found(state('1111111')), `${A_STATE} records no usable`],
    ];
    it.each(cases)('%s: no read, an info line', async (_name, read, why) => {
      const { reader, calls } = fakeReader({});
      const { logger, lines } = recordingLogger();
      const file = updated(A);
      const result = await checkSyncPremise(
        input([file], read ? { [A_STATE]: read } : {}),
        reader,
        logger
      );
      expect(result).toEqual({ files: [file], heldBack: [], stillOpen: [], errors: [] });
      expect(calls).toEqual([]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^info: lectures\/a\.md: premise not checked — /);
      expect(lines[0]).toContain(why);
      expect(lines[0]).toMatch(/; syncing as before$/);
    });

    it('the source has no such file or commit at the recorded SHA', async () => {
      const { reader, calls } = fakeReader({});
      const { logger, lines } = recordingLogger();
      const file = updated(A);
      const result = await checkSyncPremise(
        input([file], { [A_STATE]: found(state(STATE_SHA)) }),
        reader,
        logger
      );
      expect(result.files).toEqual([file]);
      expect(result.errors).toEqual([]);
      expect(calls).toEqual([`source ${A}@${STATE_SHA}`]);
      expect(lines).toEqual([
        `info: ${A}: premise not checked — the source has no ${A} at a4fbd86; syncing as before`,
      ]);
    });

    it('the source read fails: a warning, never an error', async () => {
      const { reader } = fakeReader({
        sourceFailure: { [atState(A)]: Object.assign(new Error('Bad gateway'), { status: 502 }) },
      });
      const { logger, lines } = recordingLogger();
      const file = updated(A);
      const result = await checkSyncPremise(
        input([file], { [A_STATE]: found(state(STATE_SHA)) }),
        reader,
        logger
      );
      expect(result.files).toEqual([file]);
      expect(result.errors).toEqual([]);
      expect(lines).toEqual([
        `warning: ${A}: premise not checked — could not read ${A} at a4fbd86 from the source ` +
          '(status 502): Bad gateway; syncing as before',
      ]);
    });

    it('the run has no previous English for the lecture', async () => {
      const { reader, calls } = fakeReader({});
      const file = updated(A, { oldContent: '' });
      const result = await checkSyncPremise(
        input([file], { [A_STATE]: found(state(STATE_SHA)) }),
        reader,
        recordingLogger().logger
      );
      expect(result.files).toEqual([file]);
      expect(calls).toEqual([]);
    });
  });

  it('holds back, with an error, a lecture whose state file the edition cannot serve', async () => {
    const { reader, calls } = fakeReader({});
    const { logger, lines } = recordingLogger();
    const result = await checkSyncPremise(
      input([updated(A)], { [A_STATE]: { status: 'error', message: 'status 500: HTTP 500' } }),
      reader,
      logger
    );
    const error =
      `Fetch failed (state): ${A}: could not read ${A_STATE} from ${EDITION_NAME} (status 500: ` +
      "HTTP 500), so whether its translation starts from this PR's English could not be " +
      'checked. It was not synced.';
    expect(result).toEqual({
      files: [],
      heldBack: [],
      stillOpen: [],
      errors: [error],
      // For the failure issue's advice: a re-run, not the CLI (#290).
      unreadStates: [{ file: A, statePath: A_STATE, status: 'status 500: HTTP 500' }],
    });
    expect(calls).toEqual([]);
    expect(lines).toEqual([`error: ${error}`]);
  });

  it('reads nothing for a new lecture, a ToC or a removal, even with a state file', async () => {
    const { reader, calls } = fakeReader({});
    const files: FileToSync[] = [
      updated(A, { isNewFile: true, targetContent: '' }),
      { filename: 'lectures/_toc.yml', type: 'toc', newContent: 'x', isNewFile: false },
      { filename: 'lectures/gone.md', type: 'removed', existingFileSha: 't', isNewFile: false },
    ];
    const result = await checkSyncPremise(
      input(files, {
        [A_STATE]: found(state(STATE_SHA)),
        '.translate/state/gone.md.yml': found(state(STATE_SHA)),
      }),
      reader,
      recordingLogger().logger
    );
    expect(result).toEqual({ files, heldBack: [], stillOpen: [], errors: [] });
    expect(calls).toEqual([]);
  });

  it('checks a rename by its old name: the old state file, and the old path at that commit', async () => {
    const { reader, calls } = fakeReader({
      source: { [atState('lectures/mle.md')]: OLDER },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
    });
    const result = await checkSyncPremise(
      input([renamed('lectures/mle_intro.md', 'lectures/mle.md')], {
        '.translate/state/mle_intro.md.yml': { status: 'missing' },
        '.translate/state/mle.md.yml': found(state(STATE_SHA)),
      }),
      reader,
      recordingLogger().logger
    );
    expect(calls).toEqual([
      `source lectures/mle.md@${STATE_SHA}`,
      `compare ${STATE_SHA}...${MERGE}`,
      'list pulls',
    ]);
    expect(result.heldBack).toEqual([
      {
        file: 'lectures/mle_intro.md',
        previousPath: 'lectures/mle.md',
        statePath: '.translate/state/mle.md.yml',
        stateSha: STATE_SHA,
        sourceSha: MERGE,
        case: 'behind',
      },
    ]);
  });

  it('keeps the other files and the still-open lecture, in order, and lists the open PRs once', async () => {
    const B = 'lectures/b.md';
    const C = 'lectures/c.md';
    const { reader, calls } = fakeReader({
      source: {
        [atState(A)]: OLDER,
        [atState(B)]: OLD,
        [atState(C)]: OLDER,
        [atState('lectures/d.md')]: OLDER,
      },
      compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
      pulls: [syncPull(311, [{ path: C, type: 'markdown' }])],
    });
    const toc: FileToSync = {
      filename: 'lectures/_toc.yml',
      type: 'toc',
      newContent: 'x',
      isNewFile: false,
    };
    const b = updated(B);
    const c = updated(C);
    const d = updated('lectures/d.md');
    const result = await checkSyncPremise(
      input([c, updated(A), b, toc, d], {
        [A_STATE]: found(state(STATE_SHA)),
        '.translate/state/b.md.yml': found(state(STATE_SHA)),
        '.translate/state/c.md.yml': found(state(STATE_SHA)),
        '.translate/state/d.md.yml': found(state(STATE_SHA)),
      }),
      reader,
      recordingLogger().logger
    );
    expect(result.files).toEqual([c, b, toc]);
    expect(result.heldBack.map((f) => [f.file, f.case])).toEqual([
      [A, 'behind'],
      ['lectures/d.md', 'behind'],
    ]);
    expect(result.stillOpen.map((f) => [f.file, f.case])).toEqual([[C, 'still-open']]);
    expect(result.errors.map((e) => e.split(':').slice(0, 2).join(':'))).toEqual([
      'Translation behind: lectures/a.md',
      'Translation behind: lectures/d.md',
    ]);
    expect(calls.filter((call) => call === 'list pulls')).toHaveLength(1);
  });

  describe('for a rebase: what decides the case is never guessed (#276, #287)', () => {
    const SOURCE_NAME = 'QuantEcon/lecture-python.myst';
    const rebaseInput = (files: FileToSync[], reads: Record<string, StateRead>): PremiseInput => ({
      ...input(files, reads),
      caller: 'rebase',
    });
    const reads = { [A_STATE]: found(state(STATE_SHA)) };
    const badGateway = () => Object.assign(new Error('Bad gateway'), { status: 502 });
    /** The stop for a failed read that decides the case, and its entry for the advice. */
    const stopped = (what: string) => ({
      error:
        `Fetch failed (premise): ${A}: could not read ${what} (status 502: Bad gateway), so ` +
        "whether its translation starts from this PR's English could not be checked. This PR " +
        'was not rebuilt.',
      failedRead: { file: A, read: what, status: 'status 502: Bad gateway' },
    });

    it('stops a lecture whose English at the recorded commit cannot be read', async () => {
      const { reader, calls } = fakeReader({ sourceFailure: { [atState(A)]: badGateway() } });
      const { logger, lines } = recordingLogger();
      const result = await checkSyncPremise(rebaseInput([updated(A)], reads), reader, logger);
      const { error, failedRead } = stopped(`${A} from ${SOURCE_NAME} at a4fbd86`);
      expect(result).toEqual({
        files: [],
        heldBack: [],
        stillOpen: [],
        errors: [error],
        failedReads: [failedRead],
      });
      expect(calls).toEqual([`source ${A}@${STATE_SHA}`]);
      expect(lines).toEqual([`error: ${error}`]);
    });

    it('stops a lecture whose comparison fails, rather than take it as behind and look for a carrier', async () => {
      const { reader, calls } = fakeReader({
        source: { [atState(A)]: OLDER },
        compare: { [`${STATE_SHA}...${MERGE}`]: badGateway() },
        pulls: [syncPull(311, [{ path: A, type: 'markdown' }])],
      });
      const result = await checkSyncPremise(
        rebaseInput([updated(A)], reads),
        reader,
        recordingLogger().logger
      );
      const { error, failedRead } = stopped(
        `the comparison of a4fbd86 with abcdef0 in ${SOURCE_NAME}`
      );
      expect(result).toEqual({
        files: [],
        heldBack: [],
        stillOpen: [],
        errors: [error],
        failedReads: [failedRead],
      });
      expect(calls).not.toContain('list pulls');
    });

    it('stops a lecture behind when the open PRs cannot be listed, rather than refuse it', async () => {
      const { reader } = fakeReader({
        source: { [atState(A)]: OLDER },
        compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
        pulls: badGateway(),
      });
      const result = await checkSyncPremise(
        rebaseInput([updated(A)], reads),
        reader,
        recordingLogger().logger
      );
      const { error, failedRead } = stopped(
        `the open PRs in ${EDITION_NAME}, one of which may carry the lecture`
      );
      expect(result).toEqual({
        files: [],
        heldBack: [],
        stillOpen: [],
        errors: [error],
        failedReads: [failedRead],
      });
    });

    it('refuses each lecture ahead, in its own words, with no failed read', async () => {
      const B = 'lectures/b.md';
      const { reader } = fakeReader({
        source: { [atState(A)]: OLDER, [atState(B)]: OLDER },
        compare: { [`${STATE_SHA}...${MERGE}`]: 'behind' },
        pulls: [],
      });
      const both = { ...reads, '.translate/state/b.md.yml': found(state(STATE_SHA)) };
      const result = await checkSyncPremise(
        rebaseInput([updated(A), updated(B)], both),
        reader,
        recordingLogger().logger
      );
      expect(result.files).toEqual([]);
      expect(result.heldBack.map((f) => f.case)).toEqual(['ahead', 'ahead']);
      expect(result.errors[0]).toContain('This PR was not rebuilt, and no model call was made.');
      expect(result.failedReads).toBeUndefined();
    });

    it('rebuilds, with a warning in its own words, a lecture an open PR carries', async () => {
      const { reader } = fakeReader({
        source: { [atState(A)]: OLDER },
        compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
        pulls: [syncPull(311, [{ path: A, type: 'markdown' }])],
      });
      const { logger, lines } = recordingLogger();
      const file = updated(A);
      const result = await checkSyncPremise(rebaseInput([file], reads), reader, logger);
      expect(result.files).toEqual([file]);
      expect(result.errors).toEqual([]);
      expect(lines).toEqual([
        `warning: ${A}: the translation is at source a4fbd86, behind the English this PR ` +
          `changed; translation PR ${EDITION_NAME}#311, still open in the edition, carries the ` +
          'lecture. Rebuilding as before',
      ]);
    });

    it('says a state file it cannot read stops the rebuild', async () => {
      const { reader } = fakeReader({});
      const result = await checkSyncPremise(
        rebaseInput([updated(A)], {
          [A_STATE]: { status: 'error', message: 'status 500: HTTP 500' },
        }),
        reader,
        recordingLogger().logger
      );
      expect(result.errors).toEqual([
        `Fetch failed (state): ${A}: could not read ${A_STATE} from ${EDITION_NAME} (status 500: ` +
          "HTTP 500), so whether its translation starts from this PR's English could not be " +
          'checked. This PR was not rebuilt.',
      ]);
      expect(result.unreadStates).toEqual([
        { file: A, statePath: A_STATE, status: 'status 500: HTTP 500' },
      ]);
    });

    it('rebuilds as before, saying so, a lecture whose premise it cannot check', async () => {
      const { reader } = fakeReader({});
      const { logger, lines } = recordingLogger();
      const file = updated(A);
      const result = await checkSyncPremise(rebaseInput([file], reads), reader, logger);
      expect(result.files).toEqual([file]);
      expect(lines).toEqual([
        `info: ${A}: premise not checked — the source has no ${A} at a4fbd86; rebuilding as before`,
      ]);
    });

    describe('a translation whose English matches: never rebuilt onto a later state file', () => {
      it('rebuilds one that starts from the old English at an earlier commit, after comparing', async () => {
        const { reader, calls } = fakeReader({
          source: { [atState(A)]: OLD },
          compare: { [`${STATE_SHA}...${MERGE}`]: 'ahead' },
        });
        const { logger, lines } = recordingLogger();
        const file = updated(A);
        const result = await checkSyncPremise(rebaseInput([file], reads), reader, logger);
        expect(result).toEqual({ files: [file], heldBack: [], stillOpen: [], errors: [] });
        expect(calls).toEqual([`source ${A}@${STATE_SHA}`, `compare ${STATE_SHA}...${MERGE}`]);
        expect(lines).toEqual([
          `info: ${A}: premise holds — the translation is at source a4fbd86, whose English is ` +
            'the English this PR changed',
        ]);
      });

      it('refuses, as ahead, one that starts from the old English at a later commit (a revert)', async () => {
        const { reader } = fakeReader({
          source: { [atState(A)]: OLD },
          compare: { [`${STATE_SHA}...${MERGE}`]: 'behind' },
        });
        const result = await checkSyncPremise(
          rebaseInput([updated(A)], reads),
          reader,
          recordingLogger().logger
        );
        expect(result.files).toEqual([]);
        expect(result.heldBack.map((f) => f.case)).toEqual(['ahead']);
        expect(result.errors[0]).toMatch(/^Translation ahead: lectures\/a\.md: /);
      });

      it("refuses, as ahead, one that carries this PR's change at a later commit", async () => {
        const { reader, calls } = fakeReader({
          source: { [atState(A)]: NEW },
          compare: { [`${STATE_SHA}...${MERGE}`]: 'behind' },
        });
        const result = await checkSyncPremise(
          rebaseInput([updated(A)], reads),
          reader,
          recordingLogger().logger
        );
        expect(result.heldBack.map((f) => f.case)).toEqual(['ahead']);
        expect(calls).not.toContain('list pulls');
      });

      it('rebuilds one that carries the change at the same commit, or on a diverged one', async () => {
        for (const status of ['identical', 'diverged']) {
          const { reader } = fakeReader({
            source: { [atState(A)]: NEW },
            compare: { [`${STATE_SHA}...${MERGE}`]: status },
          });
          const { logger, lines } = recordingLogger();
          const file = updated(A);
          const result = await checkSyncPremise(rebaseInput([file], reads), reader, logger);
          expect(result.files).toEqual([file]);
          expect(lines).toEqual([
            `info: ${A}: the translation is at source a4fbd86, whose English is this PR's new ` +
              'English; rebuilding as before',
          ]);
        }
      });

      it('stops, with the re-run advice, when that comparison fails', async () => {
        const { reader } = fakeReader({
          source: { [atState(A)]: OLD },
          compare: { [`${STATE_SHA}...${MERGE}`]: badGateway() },
        });
        const result = await checkSyncPremise(
          rebaseInput([updated(A)], reads),
          reader,
          recordingLogger().logger
        );
        const { error, failedRead } = stopped(
          `the comparison of a4fbd86 with abcdef0 in ${SOURCE_NAME}`
        );
        expect(result).toEqual({
          files: [],
          heldBack: [],
          stillOpen: [],
          errors: [error],
          failedReads: [failedRead],
        });
      });
    });

    describe('a rename whose new path main already holds (#276)', () => {
      const NEW_PATH = 'lectures/mle_intro.md';
      const OLD_PATH = 'lectures/mle.md';
      /** The commit the new path's state file on main records: a later PR's sync. */
      const DEST_SHA = 'c0ffee0123456789';
      const renameReads = {
        '.translate/state/mle_intro.md.yml': found(state(DEST_SHA)),
        '.translate/state/mle.md.yml': found(state(STATE_SHA)),
      };

      it("refuses it as ahead when the new path's state file is at a later commit", async () => {
        const { reader, calls } = fakeReader({
          source: { [atState(OLD_PATH)]: OLD },
          compare: { [`${DEST_SHA}...${MERGE}`]: 'behind' },
        });
        const { logger, lines } = recordingLogger();
        const result = await checkSyncPremise(
          rebaseInput([renamed(NEW_PATH, OLD_PATH)], renameReads),
          reader,
          logger
        );
        expect(calls).toEqual([`compare ${DEST_SHA}...${MERGE}`]);
        expect(result.files).toEqual([]);
        expect(result.heldBack).toEqual([
          {
            file: NEW_PATH,
            previousPath: OLD_PATH,
            statePath: '.translate/state/mle_intro.md.yml',
            stateSha: DEST_SHA,
            sourceSha: MERGE,
            case: 'ahead',
            atDestination: true,
          },
        ]);
        expect(lines).toEqual([
          `error: Translation ahead: ${NEW_PATH} (renamed from ${OLD_PATH}): the edition's ` +
            'default branch already has the lecture under its new name, translated at source ' +
            '`c0ffee0`, which is later than the source commit this PR translates, `abcdef0`. ' +
            "Rebuilding this PR's rename would overwrite that copy, and move its state file " +
            'back to the older commit (QuantEcon/action-translation#276). This PR was not ' +
            'rebuilt, and no model call was made.',
        ]);
      });

      it('goes on to the old path when the new path is at an earlier commit', async () => {
        const { reader, calls } = fakeReader({
          source: { [atState(OLD_PATH)]: OLD },
          compare: { [`${DEST_SHA}...${MERGE}`]: 'ahead', [`${STATE_SHA}...${MERGE}`]: 'ahead' },
        });
        const file = renamed(NEW_PATH, OLD_PATH);
        const result = await checkSyncPremise(
          rebaseInput([file], renameReads),
          reader,
          recordingLogger().logger
        );
        expect(result.files).toEqual([file]);
        expect(calls).toEqual([
          `compare ${DEST_SHA}...${MERGE}`,
          `source ${OLD_PATH}@${STATE_SHA}`,
          `compare ${STATE_SHA}...${MERGE}`,
        ]);
      });

      it('stops, with the re-run advice, when that comparison fails', async () => {
        const { reader } = fakeReader({
          source: { [atState(OLD_PATH)]: OLD },
          compare: { [`${DEST_SHA}...${MERGE}`]: badGateway() },
        });
        const result = await checkSyncPremise(
          rebaseInput([renamed(NEW_PATH, OLD_PATH)], renameReads),
          reader,
          recordingLogger().logger
        );
        expect(result.files).toEqual([]);
        expect(result.failedReads).toEqual([
          {
            file: NEW_PATH,
            read: `the comparison of c0ffee0 with abcdef0 in ${SOURCE_NAME}`,
            status: 'status 502: Bad gateway',
          },
        ]);
      });

      it('is not looked at by sync', async () => {
        const { reader, calls } = fakeReader({ source: { [atState(OLD_PATH)]: OLD } });
        const file = renamed(NEW_PATH, OLD_PATH);
        const result = await checkSyncPremise(
          input([file], renameReads),
          reader,
          recordingLogger().logger
        );
        expect(result.files).toEqual([file]);
        expect(calls).toEqual([`source ${OLD_PATH}@${STATE_SHA}`]);
      });

      it("advises keeping main's copy under the new name and removing the old one", () => {
        const lines = formatRebasePremiseRecovery(
          [
            {
              file: NEW_PATH,
              previousPath: OLD_PATH,
              statePath: '.translate/state/mle_intro.md.yml',
              stateSha: DEST_SHA,
              sourceSha: MERGE,
              case: 'ahead',
              atDestination: true,
            },
          ],
          'lectures/',
          'zh-cn'
        );
        expect(lines[2]).toBe(
          `- \`${NEW_PATH}\` (renamed from \`${OLD_PATH}\`): \`main\` already has the lecture ` +
            'under its new name, translated at source `c0ffee0`, later than `abcdef0`, the ' +
            "source commit this PR translates, so that copy is newer than this PR's rebuild " +
            `would be. Keep it: make \`${NEW_PATH}\` and its state file on this PR's branch ` +
            `match \`main\`'s, keeping this PR's removal of \`${OLD_PATH}\` and its state ` +
            'file. If nothing else is left in the PR, close it and remove ' +
            `\`${OLD_PATH}\` and its state file from \`main\` by PR instead.`
        );
        expect(lines.join('\n')).not.toContain('after moving the edition');
      });
    });
  });
});

// =============================================================================
// THE GITHUB READER
// =============================================================================

describe('githubPremiseReader', () => {
  function fakeOctokit(answers: {
    content?: unknown;
    contentError?: unknown;
    compare?: unknown;
    pulls?: unknown[];
  }) {
    const requests: Array<[string, unknown]> = [];
    const list = { endpoint: 'pulls.list' };
    const octokit = {
      rest: {
        repos: {
          getContent: async (params: unknown) => {
            requests.push(['getContent', params]);
            if (answers.contentError) throw answers.contentError;
            return { data: answers.content };
          },
          compareCommitsWithBasehead: async (params: unknown) => {
            requests.push(['compare', params]);
            return { data: answers.compare };
          },
        },
        pulls: { list },
      },
      paginate: async (route: unknown, params: unknown) => {
        requests.push(['paginate', { same: route === list, params }]);
        return answers.pulls ?? [];
      },
    };
    return { octokit, requests };
  }

  it('reads the source file at the commit, decoding its content', async () => {
    const { octokit, requests } = fakeOctokit({
      content: { type: 'file', content: Buffer.from('English ✓').toString('base64') },
    });
    const reader = githubPremiseReader(octokit, SOURCE, EDITION);
    await expect(reader.readSource('lectures/a.md', STATE_SHA)).resolves.toBe('English ✓');
    expect(requests).toEqual([
      ['getContent', { ...SOURCE, path: 'lectures/a.md', ref: STATE_SHA }],
    ]);
  });

  it('answers undefined for a 404, a 422 (no such commit) and a directory', async () => {
    for (const status of [404, 422]) {
      const { octokit } = fakeOctokit({ contentError: Object.assign(new Error('x'), { status }) });
      await expect(
        githubPremiseReader(octokit, SOURCE, EDITION).readSource('a', 'b')
      ).resolves.toBeUndefined();
    }
    const { octokit } = fakeOctokit({ content: [{ name: 'a.md' }] });
    await expect(
      githubPremiseReader(octokit, SOURCE, EDITION).readSource('a', 'b')
    ).resolves.toBeUndefined();
  });

  it('throws any other failure', async () => {
    const { octokit } = fakeOctokit({
      contentError: Object.assign(new Error('Server Error'), { status: 500 }),
    });
    await expect(
      githubPremiseReader(octokit, SOURCE, EDITION).readSource('a', 'b')
    ).rejects.toThrow('Server Error');
  });

  it('compares the recorded commit with the merge commit in the source', async () => {
    const { octokit, requests } = fakeOctokit({ compare: { status: 'ahead', files: [] } });
    await expect(
      githubPremiseReader(octokit, SOURCE, EDITION).compareSource(STATE_SHA, MERGE)
    ).resolves.toBe('ahead');
    expect(requests).toEqual([
      ['compare', { ...SOURCE, basehead: `${STATE_SHA}...${MERGE}`, per_page: 1 }],
    ]);
  });

  it("lists the edition's open PRs", async () => {
    const pulls = [syncPull(1, [])];
    const { octokit, requests } = fakeOctokit({ pulls });
    await expect(githubPremiseReader(octokit, SOURCE, EDITION).listOpenPulls()).resolves.toEqual(
      pulls
    );
    expect(requests).toEqual([
      ['paginate', { same: true, params: { ...EDITION, state: 'open', per_page: 100 } }],
    ]);
  });
});
