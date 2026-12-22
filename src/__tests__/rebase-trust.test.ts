/**
 * What rebase mode trusts in an open PR before it acts on it.
 *
 * Rebase mode reads each open translation PR's `translation-sync-metadata`
 * block and rebuilds the PR from it: the source it fetches, the model it calls
 * and the paths it commits all come from the block. On a public edition anyone
 * can open a PR, from a fork, with a translation-like branch name and a block of
 * their choosing. So rebase acts only on PRs whose head branch is in the edition
 * (`isOwnTranslationPull`, which sync's premise check uses too), and checks the
 * block before using any of it (`validateSyncMetadata`). The bundle tests in
 * action-rebase.test.ts run both through the built action; these pin the rules.
 */

import { isOwnTranslationPull } from '../branch-naming.js';
import {
  buildPrBody,
  namesAnotherSource,
  parseTranslationSyncMetadata,
  PrCreatorConfig,
  TranslationSyncMetadata,
  validateSyncMetadata,
} from '../pr-creator.js';
import { buildForwardSyncMetadata } from '../cli/forward-pr-creator.js';
import { invalidMetadataComment } from '../recovery-advice.js';

const EDITION = 'QuantEcon/lecture-python.zh-cn';
const SHA_A = 'a'.repeat(40);
const SHA_B = '0123456789abcdef0123456789abcdef01234567';

describe('isOwnTranslationPull', () => {
  const pull = (ref: string, fullName: string | null | undefined) => ({
    head: {
      ref,
      repo: fullName === undefined ? undefined : fullName === null ? null : { full_name: fullName },
    },
  });

  it('accepts a translation branch in the edition itself', () => {
    expect(
      isOwnTranslationPull(pull('translation-sync-2026-12-01T00-00-00-pr-1', EDITION), EDITION)
    ).toBe(true);
    expect(isOwnTranslationPull(pull('resync/aiyagari', EDITION), EDITION)).toBe(true);
  });

  it('refuses the same branch name from a fork', () => {
    expect(
      isOwnTranslationPull(
        pull('translation-sync-2026-12-01T00-00-00-pr-1', 'someone/lecture-python.zh-cn'),
        EDITION
      )
    ).toBe(false);
  });

  it('refuses a head whose repository was deleted, or is not named', () => {
    expect(isOwnTranslationPull(pull('resync/aiyagari', null), EDITION)).toBe(false);
    expect(isOwnTranslationPull(pull('resync/aiyagari', undefined), EDITION)).toBe(false);
    expect(isOwnTranslationPull(pull('resync/aiyagari', ''), EDITION)).toBe(false);
    expect(isOwnTranslationPull({ head: null }, EDITION)).toBe(false);
    expect(isOwnTranslationPull({}, EDITION)).toBe(false);
  });

  it('refuses a branch in the edition that is not a translation branch', () => {
    expect(isOwnTranslationPull(pull('feature/x', EDITION), EDITION)).toBe(false);
  });

  it('with a base branch, accepts only a PR that targets it', () => {
    const own = pull('resync/aiyagari', EDITION);
    expect(isOwnTranslationPull({ ...own, base: { ref: 'main' } }, EDITION, 'main')).toBe(true);
    expect(isOwnTranslationPull({ ...own, base: { ref: 'dev' } }, EDITION, 'main')).toBe(false);
    expect(isOwnTranslationPull({ ...own, base: null }, EDITION, 'main')).toBe(false);
    expect(isOwnTranslationPull(own, EDITION, 'main')).toBe(false);
    expect(isOwnTranslationPull({ ...own, base: { ref: 'dev' } }, EDITION)).toBe(true);
  });

  it('compares the repository case-insensitively, as GitHub does', () => {
    expect(
      isOwnTranslationPull(pull('resync/aiyagari', 'quantecon/Lecture-Python.ZH-CN'), EDITION)
    ).toBe(true);
  });
});

/** A sync PR's block as `createTranslationPR` writes it, with each kind of file. */
const SYNC_BLOCK: TranslationSyncMetadata = {
  schemaVersion: 1,
  sourceRepo: 'QuantEcon/lecture-python.myst',
  sourcePR: 883,
  mode: 'sync',
  sourceCommitSha: SHA_A,
  targetBaseSha: SHA_B,
  sourceLanguage: 'en',
  targetLanguage: 'zh-cn',
  claudeModel: 'claude-sonnet-5',
  files: [
    { path: 'lectures/aiyagari.md', type: 'markdown' },
    { path: 'lectures/new_name.md', type: 'renamed', previousPath: 'lectures/old_name.md' },
    { path: 'lectures/gone.md', type: 'removed' },
    { path: 'lectures/_toc.yml', type: 'toc' },
  ],
};

const problemsWith = (change: Partial<TranslationSyncMetadata>, docsFolder = 'lectures/') =>
  validateSyncMetadata({ ...SYNC_BLOCK, ...change }, docsFolder);

const fileProblems = (files: unknown[], docsFolder = 'lectures/') =>
  problemsWith({ files: files as TranslationSyncMetadata['files'] }, docsFolder);

describe('validateSyncMetadata', () => {
  it('passes a sync block with every kind of file', () => {
    expect(validateSyncMetadata(SYNC_BLOCK, 'lectures/')).toEqual([]);
  });

  describe("against the workflow's source-repo (#495)", () => {
    it('passes a block naming it, compared case-insensitively as GitHub does', () => {
      expect(
        validateSyncMetadata(SYNC_BLOCK, 'lectures/', 'QuantEcon/lecture-python.myst')
      ).toEqual([]);
      expect(
        validateSyncMetadata(SYNC_BLOCK, 'lectures/', 'quantecon/Lecture-Python.MyST')
      ).toEqual([]);
    });

    it('refuses a block naming another repository', () => {
      expect(
        validateSyncMetadata(SYNC_BLOCK, 'lectures/', 'QuantEcon/lecture-python-intro')
      ).toEqual([
        'sourceRepo "QuantEcon/lecture-python.myst" is not this edition\'s source repository, ' +
          "QuantEcon/lecture-python-intro (the rebase workflow's source-repo)",
      ]);
      expect(
        validateSyncMetadata(
          { ...SYNC_BLOCK, sourceRepo: 'someone/lecture-python.myst' },
          'lectures/',
          'QuantEcon/lecture-python.myst'
        )
      ).toHaveLength(1);
    });

    it('does not check the repository when the workflow names none', () => {
      expect(
        validateSyncMetadata({ ...SYNC_BLOCK, sourceRepo: 'someone/else' }, 'lectures/', '')
      ).toEqual([]);
    });

    it('namesAnotherSource: another well-formed repository only, and nothing when none is named', () => {
      expect(namesAnotherSource('someone/fork', 'QuantEcon/x')).toBe(true);
      expect(namesAnotherSource('QUANTECON/X', 'QuantEcon/x')).toBe(false);
      expect(namesAnotherSource('nonsense', 'QuantEcon/x')).toBe(false);
      expect(namesAnotherSource('someone/fork', '')).toBe(false);
    });

    it('reports a malformed sourceRepo once, as malformed', () => {
      expect(
        validateSyncMetadata({ ...SYNC_BLOCK, sourceRepo: 'nonsense' }, 'lectures/', 'QuantEcon/x')
      ).toEqual(['sourceRepo "nonsense" is not owner/repo']);
    });

    it("passes the block `translate forward` writes, given the edition's source", () => {
      const forward = buildForwardSyncMetadata(
        'aiyagari.md',
        'QuantEcon/lecture-python.myst',
        'lectures',
        {
          sourceCommitSha: SHA_A,
          targetBaseSha: SHA_B,
          sourceLanguage: 'en',
          targetLanguage: 'zh-cn',
          model: 'claude-sonnet-5',
          statePath: '.translate/state/aiyagari.md.yml',
        }
      );
      expect(validateSyncMetadata(forward, 'lectures/', 'QuantEcon/lecture-python.myst')).toEqual(
        []
      );
    });
  });

  it('passes a block the sync writer produced', () => {
    const config: PrCreatorConfig = {
      targetOwner: 'QuantEcon',
      targetRepo: 'lecture-python.zh-cn',
      sourceLanguage: 'en',
      targetLanguage: 'zh-cn',
      claudeModel: 'claude-sonnet-5',
      sourceRepoOwner: 'QuantEcon',
      sourceRepoName: 'lecture-python.myst',
      prNumber: 883,
      sourceCommitSha: SHA_A,
      prLabels: [],
      prReviewers: [],
      prTeamReviewers: [],
    };
    const body = buildPrBody(
      [{ path: 'lectures/aiyagari.md', content: '# 标题\n', sha: 'blob' }],
      [{ path: 'lectures/gone.md', sha: 'blob' }],
      config,
      undefined,
      undefined,
      SHA_B,
      [
        { path: 'lectures/aiyagari.md', type: 'markdown' },
        { path: 'lectures/gone.md', type: 'removed' },
        { path: 'lectures/_toc.yml', type: 'toc' },
      ]
    );
    const metadata = parseTranslationSyncMetadata(body);
    expect(metadata).toBeDefined();
    expect(validateSyncMetadata(metadata as TranslationSyncMetadata, 'lectures/')).toEqual([]);
  });

  it('passes a block `translate forward` produced, state file included, in a folder or at the root', () => {
    const info = {
      sourceCommitSha: SHA_A,
      targetBaseSha: SHA_B,
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      model: 'claude-sonnet-5',
      statePath: '.translate/state/pv.md.yml',
    };
    const inFolder = buildForwardSyncMetadata(
      'pv.md',
      'QuantEcon/lecture-python-programming',
      'lectures',
      info
    );
    expect(validateSyncMetadata(inFolder, 'lectures/')).toEqual([]);
    const atRoot = buildForwardSyncMetadata(
      'pv.md',
      'QuantEcon/lecture-python-programming',
      '.',
      info
    );
    expect(validateSyncMetadata(atRoot, '')).toEqual([]);
  });

  it('passes a block from before targetBaseSha, which the parser reads as empty', () => {
    expect(problemsWith({ targetBaseSha: '' })).toEqual([]);
  });

  it('passes root-level files when the docs folder is the root', () => {
    expect(
      fileProblems(
        [
          { path: 'lecture.md', type: 'markdown' },
          { path: '_toc.yml', type: 'toc' },
          { path: '.translate/state/lecture.md.yml' },
        ],
        ''
      )
    ).toEqual([]);
  });

  it('accepts any Claude model ID, newer ones included, and refuses what is not one', () => {
    // Sync and `translate forward` only warn on a model the engine does not
    // list, so a block may carry a newer one; rebase uses it with a warning.
    for (const claudeModel of ['claude-fable-5-2', 'claude-sonnet-4-5-20250929', 'claude-3.7-x']) {
      expect(problemsWith({ claudeModel })).toEqual([]);
    }
    for (const claudeModel of ['gpt-9', 'claude-', 'claude-opus-5-5; rm', 'Claude-Opus', '']) {
      expect(problemsWith({ claudeModel })).toEqual([
        `claudeModel ${JSON.stringify(claudeModel)} is not a Claude model ID`,
      ]);
    }
  });

  it('refuses a source that is not owner/repo', () => {
    for (const sourceRepo of [
      'QuantEcon',
      'QuantEcon/a/b',
      'https://example.com/a/b',
      '../a',
      'QuantEcon/.',
      'QuantEcon/..',
      '',
    ]) {
      expect(problemsWith({ sourceRepo })).toEqual([
        `sourceRepo ${JSON.stringify(sourceRepo)} is not owner/repo`,
      ]);
    }
  });

  it('refuses commits that are not full SHAs', () => {
    expect(problemsWith({ sourceCommitSha: 'abc1234' })).toEqual([
      'sourceCommitSha "abc1234" is not a full commit SHA',
    ]);
    expect(problemsWith({ sourceCommitSha: 'main' })).toHaveLength(1);
    expect(problemsWith({ targetBaseSha: 'z'.repeat(40) })).toEqual([
      `targetBaseSha "${'z'.repeat(40)}" is not a full commit SHA`,
    ]);
  });

  it("accepts `translate forward`'s 'unknown' source commit on a resync block only", () => {
    // forward records 'unknown' when the source file has no git history.
    expect(problemsWith({ mode: 'resync', sourcePR: 0, sourceCommitSha: 'unknown' })).toEqual([]);
    expect(problemsWith({ mode: 'sync', sourceCommitSha: 'unknown' })).toEqual([
      'sourceCommitSha "unknown" is not a full commit SHA',
    ]);
    expect(problemsWith({ mode: undefined, sourceCommitSha: 'unknown' })).toHaveLength(1);
  });

  it('refuses a target language it has no configuration for, prototype names included', () => {
    for (const targetLanguage of ['xx', 'toString', 'constructor', '__proto__']) {
      expect(problemsWith({ targetLanguage })).toEqual([
        `targetLanguage ${JSON.stringify(targetLanguage)} is not a supported language`,
      ]);
    }
    expect(problemsWith({ targetLanguage: 'ZH-CN' })).toEqual([]);
  });

  it('refuses a source language that is not a language code', () => {
    expect(problemsWith({ sourceLanguage: 'en; rm' })).toEqual([
      'sourceLanguage "en; rm" is not a language code',
    ]);
  });

  it('refuses a sourcePR that is not a whole number, and an unknown mode', () => {
    expect(problemsWith({ sourcePR: -1 })).toHaveLength(1);
    expect(problemsWith({ sourcePR: 1.5 })).toHaveLength(1);
    expect(problemsWith({ mode: 'other' as TranslationSyncMetadata['mode'] })).toEqual([
      'mode "other" is not "sync" or "resync"',
    ]);
  });

  it('refuses an empty file list', () => {
    expect(fileProblems([])).toEqual(['files is empty']);
  });

  it('refuses paths that are not canonical and repo-relative', () => {
    const cases: Array<[string, string]> = [
      ['../etc/passwd', 'is not in canonical form'],
      ['lectures/../.github/workflows/x.yml', 'is not in canonical form'],
      ['lectures//a.md', 'is not in canonical form'],
      ['lectures/./a.md', 'is not in canonical form'],
      ['lectures/a.md/', 'is not in canonical form'],
      ['/lectures/a.md', 'is absolute'],
      ['lectures\\a.md', 'contains a control character or a backslash'],
      ['lectures/a\nb.md', 'contains a control character or a backslash'],
    ];
    for (const [path, reason] of cases) {
      expect(fileProblems([{ path, type: 'markdown' }])).toEqual([
        `files[0].path ${JSON.stringify(path)} ${reason}`,
      ]);
    }
  });

  it('refuses paths outside the docs folder and the state folder', () => {
    expect(fileProblems([{ path: 'scripts/a.md', type: 'markdown' }])).toEqual([
      'files[0].path "scripts/a.md" is outside the docs folder (lectures/) and .translate/state/',
    ]);
    expect(fileProblems([{ path: 'lecturesX/a.md', type: 'markdown' }])).toHaveLength(1);
  });

  it('refuses anything under .github/, even when the docs folder is the root', () => {
    expect(fileProblems([{ path: '.github/workflows/x.yml', type: 'markdown' }], '')).toEqual([
      'files[0].path ".github/workflows/x.yml" is under .github/',
    ]);
    expect(fileProblems([{ path: '.GitHub/workflows/x.yml', type: 'markdown' }], '')).toHaveLength(
      1
    );
  });

  it('refuses a type outside the contract, and a toc entry that is not a _toc.yml', () => {
    expect(fileProblems([{ path: 'lectures/a.md', type: 'script' }])).toEqual([
      `files[0].type "script" is not one of the contract's types`,
    ]);
    expect(fileProblems([{ path: 'lectures/a.md', type: 'toc' }])).toEqual([
      'files[0] is a toc entry for "lectures/a.md", not a _toc.yml',
    ]);
    expect(fileProblems([{ path: 'lectures/sub/_toc.yml', type: 'toc' }])).toEqual([]);
  });

  it("checks a rename's previous path by the same rules", () => {
    expect(
      fileProblems([{ path: 'lectures/b.md', type: 'renamed', previousPath: '../b.md' }])
    ).toEqual(['files[0].previousPath "../b.md" is not in canonical form']);
  });

  it('refuses an entry that is not an object, or has no path', () => {
    expect(fileProblems([null])).toEqual(['files[0] is not an object']);
    expect(fileProblems(['lectures/a.md'])).toEqual(['files[0] is not an object']);
    expect(fileProblems([{ type: 'markdown' }])).toEqual([
      'files[0].path is not a non-empty string',
    ]);
  });

  it('lists every problem, not only the first', () => {
    expect(
      problemsWith({
        claudeModel: 'x',
        sourceCommitSha: 'y',
        files: [{ path: '../a', type: 'markdown' }],
      })
    ).toHaveLength(3);
  });
});

describe('invalidMetadataComment', () => {
  it('says the PR was not rebased and lists each problem', () => {
    const body = invalidMetadataComment(31, [
      'claudeModel "x" is not a recognised model',
      'files is empty',
    ]);
    expect(body).toContain('⚠️ **Not rebased** after #31 was merged');
    expect(body).toContain("the PR's branch is as it was");
    expect(body.split('\n')).toEqual(
      expect.arrayContaining(['- claudeModel "x" is not a recognised model', '- files is empty'])
    );
  });

  it('shortens long problems and lists at most twenty', () => {
    const long = `files[0].path ${JSON.stringify('lectures/' + 'a'.repeat(500))} is not in canonical form`;
    const problems = [long, ...Array.from({ length: 24 }, (_, i) => `problem ${i}`)];
    const lines = invalidMetadataComment(31, problems).split('\n');
    const listed = lines.filter((line) => line.startsWith('- '));
    expect(listed).toHaveLength(21);
    expect(listed[0].length).toBeLessThanOrEqual(2 + 300 + 1);
    expect(listed[0].endsWith('…')).toBe(true);
    expect(listed[20]).toBe('- …and 5 more');
  });

  it('says how to correct the workflow when the block names another source (#495)', () => {
    const problem =
      'sourceRepo "someone/source" is not this edition\'s source repository, QuantEcon/x ' +
      "(the rebase workflow's source-repo)";
    const body = invalidMetadataComment(31, [problem], 'QuantEcon/x');
    expect(body).toContain('otherwise regenerate the PR.');
    expect(
      body.endsWith(
        "If the block's source repository is the edition's, the workflow is what is wrong: " +
          "correct `source-repo` in this repository's rebase workflow, which names `QuantEcon/x`."
      )
    ).toBe(true);
    expect(invalidMetadataComment(31, ['files is empty'])).not.toContain('source-repo');
  });
});
