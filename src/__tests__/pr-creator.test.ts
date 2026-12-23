/**
 * Tests for PR Creator utilities
 *
 * Tests the pure functions that don't require GitHub API calls:
 * - buildPrBody
 * - buildPrTitle
 * - buildLabelSet
 *
 * GitHub API interaction (createTranslationPR) is tested via
 * integration tests with the real GitHub Action workflow, and here, against a
 * mock Octokit, for what happens when `pulls.create` fails (#92).
 */

import {
  buildPrBody,
  MAX_PR_BODY_LENGTH,
  buildPrTitle,
  buildLabelSet,
  createTranslationPR,
  FILES_FAILED_HEADING,
  formatFailedFilesNotice,
  formatOverwrittenStatesNotice,
  formatStillOpenNotice,
  NO_CHANGE_HEADING,
  OverwrittenState,
  parseTranslationSyncMetadata,
  PrCreatorConfig,
  StillOpenNotice,
} from '../pr-creator.js';
import {
  formatScopeNotice,
  LECTURE_MISSING_HEADING,
  NOT_SYNCED_HEADING,
  ScopeSkip,
} from '../sync-scope.js';
import {
  formatLectureSetNotice,
  LectureSetReport,
  MISSING_INCLUDES_HEADING,
  OUTSIDE_SET_HEADING,
  TOC_ADDED_HEADING,
  TOC_REMOVED_HEADING,
} from '../sync-lecture-set.js';
import { TranslatedFile } from '../types.js';
import type { FailedFileNotice } from '../sync-delivery.js';

// =============================================================================
// TEST HELPERS
// =============================================================================

const baseConfig: PrCreatorConfig = {
  targetOwner: 'QuantEcon',
  targetRepo: 'lecture-python.zh-cn',
  sourceLanguage: 'en',
  targetLanguage: 'zh-cn',
  claudeModel: 'claude-sonnet-4-20250514',
  sourceRepoOwner: 'QuantEcon',
  sourceRepoName: 'lecture-python',
  prNumber: 42,
  sourceCommitSha: 'abc123def456',
  prLabels: ['action-translation', 'automated'],
  prReviewers: [],
  prTeamReviewers: [],
};

// =============================================================================
// buildPrTitle TESTS
// =============================================================================

describe('buildPrTitle', () => {
  it('should use source PR title when available', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const title = buildPrTitle(files, [], baseConfig, { title: 'Fix inflation model', labels: [] });

    expect(title).toBe('🌐 [translation-sync] Fix inflation model');
  });

  it('should show single filename when no source PR title', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const title = buildPrTitle(files, [], baseConfig);

    expect(title).toBe('🌐 [translation-sync] lectures/intro.md');
  });

  it('should show "file + 1 more" for two files', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/intro.md', content: 'c1' },
      { path: 'lectures/ch1.md', content: 'c2' },
    ];
    const title = buildPrTitle(files, [], baseConfig);

    expect(title).toBe('🌐 [translation-sync] lectures/intro.md + 1 more');
  });

  it('should show file count for 3+ files', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/intro.md', content: 'c1' },
      { path: 'lectures/ch1.md', content: 'c2' },
      { path: 'lectures/ch2.md', content: 'c3' },
    ];
    const title = buildPrTitle(files, [], baseConfig);

    expect(title).toBe('🌐 [translation-sync] 3 files');
  });

  it('should include deleted files in count', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'c1' }];
    const deleted = [{ path: 'lectures/old.md', sha: 'sha123' }];
    const title = buildPrTitle(files, deleted, baseConfig);

    expect(title).toBe('🌐 [translation-sync] lectures/intro.md + 1 more');
  });
});

// =============================================================================
// buildPrBody TESTS
// =============================================================================

describe('buildPrBody', () => {
  it('should include source PR reference', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig, { title: 'Test PR', labels: [] });

    expect(body).toContain('#42');
    expect(body).toContain('Test PR');
    expect(body).toContain('QuantEcon/lecture-python');
  });

  it('should list added files (no SHA)', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/new-file.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toContain('### Files Added');
    expect(body).toContain('lectures/new-file.md');
    expect(body).toContain('✅');
  });

  it('should list updated files (with SHA)', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/existing.md', content: 'content', sha: 'sha123' },
    ];
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toContain('### Files Updated');
    expect(body).toContain('lectures/existing.md');
    expect(body).toContain('✏️');
  });

  it('should list deleted files', () => {
    const deleted = [{ path: 'lectures/removed.md', sha: 'sha456' }];
    const body = buildPrBody([], deleted, baseConfig);

    expect(body).toContain('### Files Deleted');
    expect(body).toContain('lectures/removed.md');
    expect(body).toContain('❌');
  });

  it('should include language and model details', () => {
    const body = buildPrBody([], [], baseConfig);

    expect(body).toContain('**Source Language**: en');
    expect(body).toContain('**Target Language**: zh-cn');
    expect(body).toContain('**Model**: claude-sonnet-4-20250514');
  });

  it('should handle mixed file operations', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/new.md', content: 'c1' },
      { path: 'lectures/updated.md', content: 'c2', sha: 'sha1' },
    ];
    const deleted = [{ path: 'lectures/removed.md', sha: 'sha2' }];
    const body = buildPrBody(files, deleted, baseConfig);

    expect(body).toContain('### Files Added');
    expect(body).toContain('### Files Updated');
    expect(body).toContain('### Files Deleted');
  });

  it('should include skipped sections notice when provided', () => {
    const skipped = new Map<string, string[]>([
      ['lectures/intro.md', ['Type Hints', 'Advanced Topics']],
    ]);
    const body = buildPrBody([], [], baseConfig, undefined, skipped);

    expect(body).toContain('### ⚠️ Sections Pending Earlier Translation PR');
    expect(body).toContain('`lectures/intro.md`');
    expect(body).toContain('`Type Hints`');
    expect(body).toContain('`Advanced Topics`');
  });

  it('recovers an abandoned earlier PR with translate forward, not a resync (#281)', () => {
    const skipped = new Map<string, string[]>([['lectures/intro.md', ['Type Hints']]]);
    const body = buildPrBody([], [], baseConfig, undefined, skipped);

    expect(body).toContain(
      'An earlier translation PR should add them. If that PR is abandoned, recover the ' +
        "lecture with `translate forward -f <file>`, run from a checkout of the source's " +
        "default branch, where `<file>` is the lecture's path inside the docs folder. That " +
        'regenerates the whole lecture, so on a lecture that has been natively reviewed, add ' +
        'the missing sections by hand instead.'
    );
    expect(body).not.toContain('translate-resync');
  });

  it('should not include skipped sections notice when empty', () => {
    const body = buildPrBody([], [], baseConfig, undefined, new Map());

    expect(body).not.toContain('Sections Pending');
  });

  it('should escape backticks in skipped section headings', () => {
    const skipped = new Map<string, string[]>([['test.md', ['Code `example` section']]]);
    const body = buildPrBody([], [], baseConfig, undefined, skipped);

    // Heading should be wrapped in backticks with inner backticks escaped
    expect(body).toContain('`Code \\`example\\` section`');
  });

  it('should include removed target-only sections notice when provided (#90 defect 2)', () => {
    const dropped = new Map<string, string[]>([['lectures/solow.md', ['练习', '模拟']]]);
    const body = buildPrBody(
      [],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      undefined,
      dropped
    );

    expect(body).toContain('### ⚠️ Target-Only Sections Removed');
    expect(body).toContain('`lectures/solow.md`');
    expect(body).toContain('`练习`');
    expect(body).toContain('`模拟`');
    // Must route human-authored cases to the supported pattern
    expect(body).toContain('faq.md#how-do-i-add-content-to-a-translated-edition');
  });

  it('should not include removed target-only sections notice when empty or absent', () => {
    expect(buildPrBody([], [], baseConfig)).not.toContain('Target-Only Sections Removed');
    expect(
      buildPrBody([], [], baseConfig, undefined, undefined, undefined, undefined, new Map())
    ).not.toContain('Target-Only Sections Removed');
  });

  /** A failed file for the notice: a new lecture whose translation failed. */
  function failedNew(path: string): FailedFileNotice {
    return { path, type: 'markdown', isNew: true, reason: 'its translation failed' };
  }

  it('names the removed TOC entries when failed new files were filtered from a TOC (#156)', () => {
    const body = buildPrBody(
      [],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        failed: [failedNew('lectures/failed-lecture.md'), failedNew('lectures/another-failed.md')],
        filteredTocPaths: ['lectures/_toc.yml'],
        failureIssue: 'Translation sync failed for PR #42 (zh-cn)',
      }
    );

    expect(body).toContain(FILES_FAILED_HEADING);
    expect(body).toContain(
      '- ❌ `lectures/failed-lecture.md` (new to the edition): its translation failed'
    );
    expect(body).toContain('`lectures/another-failed.md`');
    expect(body).toContain("The new files' entries have been removed from `lectures/_toc.yml`");
    expect(body).not.toContain('No `_toc.yml` was part of this sync');
    expect(body).toContain(
      'the failure issue this run opens on the source PR, `Translation sync failed for PR #42 (zh-cn)`'
    );
  });

  it('says nothing was removed when the run had no TOC in its changeset (#156)', () => {
    const body = buildPrBody(
      [],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { failed: [failedNew('lectures/failed-lecture.md')], filteredTocPaths: [] }
    );

    expect(body).toContain(FILES_FAILED_HEADING);
    expect(body).toContain('No `_toc.yml` was part of this sync');
    expect(body).not.toContain('have been removed from');
  });

  it('omits the failed files notice when nothing failed', () => {
    expect(buildPrBody([], [], baseConfig)).not.toContain(FILES_FAILED_HEADING);
    expect(
      buildPrBody([], [], baseConfig, undefined, undefined, undefined, undefined, undefined, {
        failed: [],
        filteredTocPaths: [],
      })
    ).not.toContain(FILES_FAILED_HEADING);
  });
});

// =============================================================================
// FILES FAILED AND NO CHANGE REQUIRED (#259)
// =============================================================================

describe('the failed and no-change notices (#259)', () => {
  const existing: FailedFileNotice = {
    path: 'lectures/a.md',
    type: 'markdown',
    isNew: false,
    reason: 'its translation failed',
    detail: 'Model refused: `stop_reason` @someone <b>x</b>',
  };
  const renamed: FailedFileNotice = {
    path: 'lectures/c-new.md',
    type: 'renamed',
    previousPath: 'lectures/c.md',
    isNew: false,
    reason: 'its content could not be read',
  };

  it('lists an existing lecture that failed, with its reason and its error as code', () => {
    const notice = formatFailedFilesNotice({
      failed: [existing],
      filteredTocPaths: [],
      failureIssue: 'Translation sync failed for PR #42 (zh-cn)',
    });

    expect(notice).toContain(FILES_FAILED_HEADING);
    // Backticks inside the error are replaced, so the code span holds it all
    // and nothing in it renders or mentions anyone.
    expect(notice.split('\n')).toContain(
      "- ❌ `lectures/a.md`: its translation failed: `Model refused: 'stop_reason' @someone <b>x</b>`"
    );
    expect(notice).toContain('does not advance its state file');
    // No new file failed, so there is no ToC sentence.
    expect(notice).not.toContain('_toc.yml');
  });

  it('lists a rename by both paths', () => {
    const notice = formatFailedFilesNotice({ failed: [renamed], filteredTocPaths: [] });

    expect(notice.split('\n')).toContain(
      '- ❌ `lectures/c-new.md` (renamed from `lectures/c.md`): its content could not be read'
    );
  });

  it('warns, per ToC, that the entries naming failed renames must change back', () => {
    const notice = formatFailedFilesNotice({
      failed: [renamed],
      filteredTocPaths: [],
      renamedTocEntries: [
        { toc: 'lectures/_toc.yml', listed: 'c-new', edition: 'c' },
        { toc: 'lectures/_toc.yml', listed: 'd-new', edition: 'd' },
        { toc: 'lectures/sub/_toc.yml', listed: 'e-new', edition: 'e' },
      ],
    });
    const lines = notice.split('\n');

    expect(lines).toContain(
      "⚠️ **Change this PR's ToC before merging.** `lectures/_toc.yml` comes from the source, " +
        'so it lists `c-new` and `d-new`, the new names of renames this PR did not deliver, and ' +
        'not `c` and `d`, the names the edition has the lectures under. The target build fails ' +
        'until the entries are changed back: `c-new` to `c`, `d-new` to `d`. Do it just before ' +
        "merging: a rebase of this PR takes the source's ToC again and undoes the change. Once a " +
        'rename is delivered, change its entry to the new name again.'
    );
    expect(lines.filter((line) => line.includes('`lectures/sub/_toc.yml` comes from'))).toEqual([
      expect.stringContaining('lists `e-new`, the new name of a rename this PR did not deliver'),
    ]);
    // After the list of files, so the list stays one list.
    expect(notice.indexOf('⚠️ **Change')).toBeGreaterThan(notice.indexOf('- ❌'));
  });

  it('says in test mode that no failure issue opens', () => {
    const notice = formatFailedFilesNotice({ failed: [existing], filteredTocPaths: [] });

    expect(notice).toContain('opens no failure issue');
    expect(notice).not.toContain('opens on the source PR');
  });

  it('lists the files that needed no change, after the failed ones', () => {
    const body = buildPrBody(
      [{ path: 'lectures/_toc.yml', content: 'toc', sha: 'sha-toc' }],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      [{ path: 'lectures/_toc.yml', type: 'toc' }],
      undefined,
      {
        failed: [existing],
        explained: [{ path: 'lectures/gone.md', reason: 'the edition does not have it' }],
        filteredTocPaths: [],
      }
    );

    expect(body.split('\n')).toContain('- `lectures/gone.md`: the edition does not have it');
    expect(body.indexOf(NO_CHANGE_HEADING)).toBeGreaterThan(body.indexOf(FILES_FAILED_HEADING));
    expect(body.indexOf(NO_CHANGE_HEADING)).toBeLessThan(body.indexOf('### Details'));
  });

  it("declares the failed files in the metadata's failed, never in its files", () => {
    const body = buildPrBody(
      [{ path: 'lectures/b.md', content: 'b', sha: 'sha-b' }],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      [{ path: 'lectures/b.md', type: 'markdown' }],
      undefined,
      { failed: [existing, renamed], filteredTocPaths: [] }
    );
    const metadata = parseTranslationSyncMetadata(body);

    expect(metadata?.files).toEqual([{ path: 'lectures/b.md', type: 'markdown' }]);
    // The reason is the clause alone: the error is in the body, once.
    expect(metadata?.failed).toEqual([
      {
        path: 'lectures/a.md',
        type: 'markdown',
        reason: 'its translation failed',
      },
      {
        path: 'lectures/c-new.md',
        type: 'renamed',
        previousPath: 'lectures/c.md',
        reason: 'its content could not be read',
      },
    ]);
  });

  it('keeps a metadata field that quotes --> inside the metadata comment', () => {
    const body = buildPrBody(
      [{ path: 'lectures/b.md', content: 'b', sha: 'sha-b' }],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      [{ path: 'lectures/b.md', type: 'markdown' }],
      undefined,
      {
        failed: [{ ...existing, reason: 'parity: <!-- a comment --> was lost' }],
        filteredTocPaths: [],
      }
    );
    const block = body.slice(body.indexOf('<!-- translation-sync-metadata'));

    // The block's only `-->` is the one that closes it.
    expect(block.indexOf('-->')).toBe(block.length - '-->'.length);
    expect(parseTranslationSyncMetadata(body)?.failed?.[0].reason).toBe(
      'parity: <!-- a comment --> was lost'
    );
  });

  it('carries each error once, in the body, so many failures stay within the size limit', () => {
    const detail = 'x'.repeat(199);
    const failed = Array.from({ length: 150 }, (_, i) => ({
      ...existing,
      path: `lectures/lecture-${String(i).padStart(3, '0')}.md`,
      detail,
    }));
    const body = buildPrBody(
      [{ path: 'lectures/b.md', content: 'b', sha: 'sha-b' }],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      [{ path: 'lectures/b.md', type: 'markdown' }],
      undefined,
      { failed, filteredTocPaths: [] }
    );

    expect(body.split(detail)).toHaveLength(151);
    expect(body.length).toBeLessThan(65_536);
  });

  it('leaves the errors out, and nothing else, of a body GitHub would refuse as too long', () => {
    const buildWith = (count: number) => {
      const failed = Array.from({ length: count }, (_, i) => ({
        ...renamed,
        path: `lectures/renamed-lecture-${i}.md`,
        previousPath: `lectures/lecture-${i}.md`,
        detail: 'x'.repeat(199),
      }));
      const files = [{ path: 'lectures/b.md', content: 'b', sha: 'sha-b' }];
      const declared = [{ path: 'lectures/b.md', type: 'markdown' }];
      const notice = { failed, filteredTocPaths: [] };
      return buildPrBody(
        files,
        [],
        baseConfig,
        undefined,
        undefined,
        undefined,
        declared,
        undefined,
        notice
      );
    };

    // 100 failed renames fit with their errors; 150 do not.
    expect(buildWith(100).split('x'.repeat(199))).toHaveLength(101);
    const body = buildWith(150);
    expect(body.length).toBeLessThanOrEqual(MAX_PR_BODY_LENGTH);
    expect(body).not.toContain('xxx');
    expect(body.split('\n').filter((line) => line.startsWith('- ❌ '))).toHaveLength(150);
    expect(parseTranslationSyncMetadata(body)?.failed).toHaveLength(150);
  });

  it('adds no failed field to the metadata when every file was delivered', () => {
    const body = buildPrBody(
      [{ path: 'lectures/b.md', content: 'b', sha: 'sha-b' }],
      [],
      baseConfig,
      undefined,
      undefined,
      undefined,
      [{ path: 'lectures/b.md', type: 'markdown' }],
      undefined,
      { failed: [], explained: [], filteredTocPaths: [] }
    );

    expect(body).not.toContain('"failed"');
    expect(body).not.toContain(NO_CHANGE_HEADING);
  });
});

// =============================================================================
// SYNC-SCOPE NOTICE TESTS (#344)
// =============================================================================

describe('buildPrBody sync-scope notice (#344)', () => {
  const files: TranslatedFile[] = [
    { path: 'lectures/functions.md', content: 'c1', sha: 'sha-functions' },
  ];
  const deleted = [{ path: 'lectures/old_lecture.md', sha: 'sha-old' }];
  const fileMetadata = [
    { path: 'lectures/functions.md', type: 'markdown' },
    { path: 'lectures/old_lecture.md', type: 'removed' },
  ];
  const sourcePrInfo = { title: 'Update the functions lecture', labels: [] };
  const pendingSections = new Map([['lectures/functions.md', ['Exercises']]]);
  const droppedSections = new Map([['lectures/functions.md', ['Local Notes']]]);
  const failedNewFiles = {
    failed: [
      {
        path: 'lectures/new_lecture.md',
        type: 'markdown' as const,
        isNew: true,
        reason: 'its translation failed',
      },
    ],
    filteredTocPaths: ['lectures/_toc.yml'],
    failureIssue: 'Translation sync failed for PR #42 (zh-cn)',
  };

  const scopeSkipped: ScopeSkip[] = [
    {
      path: 'lectures/intro.md',
      statePath: '.translate/state/intro.md.yml',
      reason: 'not-in-edition',
    },
    {
      path: 'lectures/names.md',
      previousPath: 'lectures/naming.md',
      statePath: '.translate/state/naming.md.yml',
      reason: 'not-in-edition',
    },
    {
      path: 'lectures/getting_started.md',
      statePath: '.translate/state/getting_started.md.yml',
      reason: 'lecture-missing',
    },
  ];

  /** A body carrying every earlier notice, with `skipped` as the scope argument. */
  function bodyWithNotices(skipped: ScopeSkip[] | undefined): string {
    return buildPrBody(
      files,
      deleted,
      baseConfig,
      sourcePrInfo,
      pendingSections,
      'target-sha',
      fileMetadata,
      droppedSections,
      failedNewFiles,
      skipped
    );
  }

  it('leaves the body byte-identical when the run left nothing out (sync-scope: all)', () => {
    // Under 'all', runSync passes `scope?.skipped`, which is undefined, and
    // that is the same call as one without the argument. The snapshot pins
    // the body that call builds. It matched main's buildPrBody when it was
    // taken, so a change to it changes the PR body of every edition.
    const body = buildPrBody(
      files,
      deleted,
      baseConfig,
      sourcePrInfo,
      pendingSections,
      'target-sha',
      fileMetadata,
      droppedSections,
      failedNewFiles
    );

    expect(body).toMatchSnapshot();
    // A scoped run that left nothing out passes an empty list.
    expect(bodyWithNotices([])).toBe(body);
    expect(body).not.toContain(NOT_SYNCED_HEADING);
    expect(body).not.toContain(LECTURE_MISSING_HEADING);
  });

  it('leaves a body with no other notice byte-identical when the run left nothing out', () => {
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toMatchSnapshot();
    expect(
      buildPrBody(
        files,
        [],
        baseConfig,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        []
      )
    ).toBe(body);
  });

  it('lists the lectures left out after the other notices and before the details', () => {
    const body = bodyWithNotices(scopeSkipped);

    expect(body).toContain(NOT_SYNCED_HEADING);
    expect(body.split('\n')).toEqual(
      expect.arrayContaining([
        '- `lectures/intro.md`',
        '- `lectures/names.md` (renamed from `lectures/naming.md`)',
      ])
    );
    // The whole notice sits between the other notices and the details.
    expect(body).toContain(`${formatScopeNotice(scopeSkipped)}\n\n### Details`);
    for (const notice of [
      FILES_FAILED_HEADING,
      '### ⚠️ Sections Pending Earlier Translation PR',
      '### ⚠️ Target-Only Sections Removed',
    ]) {
      expect(body.indexOf(notice)).toBeGreaterThan(-1);
      expect(body.indexOf(notice)).toBeLessThan(body.indexOf(NOT_SYNCED_HEADING));
    }
  });

  it('lists a lecture whose state file has no lecture beside it, with the state file', () => {
    const body = bodyWithNotices(scopeSkipped);

    expect(body).toContain(LECTURE_MISSING_HEADING);
    expect(body.split('\n')).toContain(
      '- `lectures/getting_started.md`: `.translate/state/getting_started.md.yml`'
    );
  });

  it('keeps the lectures left out of the metadata files', () => {
    // The metadata's `files` names what the PR delivers (#259's
    // declared-vs-delivered check). A lecture left out is listed, never declared.
    const withTypes = parseTranslationSyncMetadata(bodyWithNotices(scopeSkipped));
    const pathOnly = parseTranslationSyncMetadata(
      buildPrBody(
        files,
        deleted,
        baseConfig,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        scopeSkipped
      )
    );

    expect(withTypes).toBeDefined();
    expect(withTypes!.files).toEqual([
      { path: 'lectures/functions.md', type: 'markdown' },
      { path: 'lectures/old_lecture.md', type: 'removed' },
    ]);
    expect(pathOnly).toBeDefined();
    expect(pathOnly!.files).toEqual([
      { path: 'lectures/functions.md' },
      { path: 'lectures/old_lecture.md' },
    ]);
  });
});

// =============================================================================
// EARLIER TRANSLATION PR STILL OPEN NOTICE (#420)
// =============================================================================

describe('buildPrBody still-open notice (#420)', () => {
  const files: TranslatedFile[] = [
    { path: 'lectures/functions.md', content: 'c1', sha: 'sha-functions' },
    { path: 'lectures/names.md', content: 'c2', sha: 'sha-names' },
  ];
  const pendingSections = new Map([['lectures/functions.md', ['Exercises']]]);
  const stillOpen: StillOpenNotice[] = [
    {
      file: 'lectures/functions.md',
      stateSha: 'a4fbd86c0ffee000',
      openPulls: ['QuantEcon/lecture-python.zh-cn#311'],
    },
    {
      file: 'lectures/names.md',
      stateSha: '0066783aaaa',
      openPulls: ['QuantEcon/lecture-python.zh-cn#311', 'QuantEcon/lecture-python.zh-cn#312'],
    },
  ];

  function body(notice: StillOpenNotice[] | undefined): string {
    return buildPrBody(
      files,
      [],
      baseConfig,
      undefined,
      pendingSections,
      'target-sha',
      undefined,
      undefined,
      undefined,
      undefined,
      notice
    );
  }

  it('names each lecture, the source its translation is at, and the open PRs to merge first', () => {
    expect(body(stillOpen)).toContain(
      [
        '### ⚠️ Earlier Translation PR Still Open',
        '',
        'The translation of each lecture below is at an earlier source commit than the English ' +
          'this source PR changed, and an open translation PR carries the changes in between. ' +
          'This PR was built on the translation without them. **Merge the earlier PR first**: ' +
          'once it merges, rebase mode rebuilds this PR on top of it.',
        '',
        '- `lectures/functions.md`: translation at source `a4fbd86`; ' +
          'QuantEcon/lecture-python.zh-cn#311 carries earlier changes to it',
        '- `lectures/names.md`: translation at source `0066783`; ' +
          'QuantEcon/lecture-python.zh-cn#311, QuantEcon/lecture-python.zh-cn#312 carry earlier ' +
          'changes to it',
      ].join('\n')
    );
  });

  it('comes before the pending-sections notice, which it explains', () => {
    const text = body(stillOpen);
    expect(text.indexOf('### ⚠️ Earlier Translation PR Still Open')).toBeLessThan(
      text.indexOf('### ⚠️ Sections Pending Earlier Translation PR')
    );
  });

  it('leaves the body byte-identical when no lecture is behind an open PR', () => {
    expect(body([])).toBe(body(undefined));
    expect(body(undefined)).not.toContain('Still Open');
    expect(formatStillOpenNotice([])).toBe('');
  });

  it('names each state file written over one that was not a YAML mapping, after the other notices (#290)', () => {
    const files = [{ path: 'lectures/a.md', content: 'x', sha: 's' }];
    const withOverwritten = (paths: OverwrittenState[] | undefined) =>
      buildPrBody(
        files,
        [],
        baseConfig,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        paths
      );
    expect(formatOverwrittenStatesNotice([])).toBe('');
    expect(withOverwritten([])).toBe(withOverwritten(undefined));
    const text = withOverwritten([
      { path: '.translate/state/a.md.yml', reason: 'it is not a YAML mapping of keys to values' },
      {
        path: '.translate/state/b.md.yml',
        reason: 'it uses the YAML tag !!timestamp, which state files do not support',
      },
    ]);
    expect(text).toContain(
      '\n\n### \u{26a0}\u{fe0f} State Files Overwritten\n\nEach state file below could not be ' +
        'read as a YAML mapping, so this PR writes it afresh: any keys it held besides the ones ' +
        "sync writes, such as a sign-off, are gone. Restore them from the file's history if " +
        'they matter.\n\n- `.translate/state/a.md.yml`: it is not a YAML mapping of keys to ' +
        'values\n- `.translate/state/b.md.yml`: it uses the YAML tag !!timestamp, which state ' +
        'files do not support\n'
    );
    expect(parseTranslationSyncMetadata(text)?.files).toEqual([{ path: 'lectures/a.md' }]);
  });

  it('keeps the notice out of the metadata', () => {
    expect(parseTranslationSyncMetadata(body(stillOpen))).toEqual(
      parseTranslationSyncMetadata(body(undefined))
    );
  });
});

// =============================================================================
// LECTURE SET NOTICE (#449)
// =============================================================================

describe('buildPrBody lecture-set notice (#449)', () => {
  const files: TranslatedFile[] = [
    { path: 'lectures/jv.md', content: 'c1', sha: 'sha-jv' },
    { path: 'lectures/_toc.yml', content: 'toc', sha: 'sha-toc' },
  ];
  const fileMetadata = [
    { path: 'lectures/jv.md', type: 'markdown' },
    { path: 'lectures/_toc.yml', type: 'toc' },
  ];
  const scopeSkipped: ScopeSkip[] = [
    {
      path: 'lectures/intro.md',
      statePath: '.translate/state/intro.md.yml',
      reason: 'not-in-edition',
    },
  ];
  const report: LectureSetReport = {
    docsFolder: 'lectures/',
    outside: [{ path: 'lectures/README.md' }],
    tocRemoved: ['lectures/old.md'],
    tocAdded: [{ path: 'lectures/fresh.md', inEdition: false }],
    missingIncludes: [{ path: 'lectures/_admonition/gpu.md', includedBy: ['lectures/jv.md'] }],
  };

  function body(lectureSet: LectureSetReport | undefined): string {
    return buildPrBody(
      files,
      [],
      baseConfig,
      undefined,
      undefined,
      'target-sha',
      fileMetadata,
      undefined,
      undefined,
      scopeSkipped,
      undefined,
      lectureSet
    );
  }

  it('lists the lecture set after the scope notice and before the details', () => {
    const text = body(report);

    expect(text).toContain(`${formatLectureSetNotice(report)}\n\n### Details`);
    for (const heading of [
      OUTSIDE_SET_HEADING,
      TOC_REMOVED_HEADING,
      TOC_ADDED_HEADING,
      MISSING_INCLUDES_HEADING,
    ]) {
      expect(text.indexOf(heading)).toBeGreaterThan(text.indexOf(NOT_SYNCED_HEADING));
    }
  });

  it('leaves the body byte-identical when there is nothing to list', () => {
    const empty: LectureSetReport = {
      docsFolder: 'lectures/',
      outside: [],
      tocRemoved: [],
      tocAdded: [],
      missingIncludes: [],
    };
    expect(body(empty)).toBe(body(undefined));
  });

  it('keeps every file it lists out of the metadata, which rebase still parses', () => {
    const metadata = parseTranslationSyncMetadata(body(report));

    expect(metadata).toBeDefined();
    expect(metadata).toEqual(parseTranslationSyncMetadata(body(undefined)));
    expect(metadata!.files).toEqual([
      { path: 'lectures/jv.md', type: 'markdown' },
      { path: 'lectures/_toc.yml', type: 'toc' },
    ]);
  });
});

// =============================================================================
// buildLabelSet TESTS
// =============================================================================

describe('buildLabelSet', () => {
  it('should include input labels', () => {
    const labels = buildLabelSet(['action-translation', 'automated']);

    expect(labels).toContain('action-translation');
    expect(labels).toContain('automated');
  });

  it('should include source PR labels', () => {
    const labels = buildLabelSet([], ['enhancement', 'documentation']);

    expect(labels).toContain('enhancement');
    expect(labels).toContain('documentation');
  });

  it('should deduplicate labels', () => {
    const labels = buildLabelSet(['automated', 'documentation'], ['documentation', 'enhancement']);

    expect(labels).toHaveLength(3);
    expect(labels).toContain('automated');
    expect(labels).toContain('documentation');
    expect(labels).toContain('enhancement');
  });

  it('should return empty array when no labels', () => {
    const labels = buildLabelSet([]);
    expect(labels).toHaveLength(0);
  });

  it('should handle undefined source labels', () => {
    const labels = buildLabelSet(['action-translation']);
    expect(labels).toEqual(['action-translation']);
  });
});

// =============================================================================
// METADATA BLOCK TESTS
// =============================================================================

describe('buildPrBody metadata block', () => {
  it('should embed translation-sync-metadata HTML comment', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toContain('<!-- translation-sync-metadata');
    expect(body).toContain('-->');
  });

  it('should include sourceCommitSha in metadata', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toContain('"sourceCommitSha": "abc123def456"');
  });

  it('should include source repo and PR number in metadata', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig);

    expect(body).toContain('"sourceRepo": "QuantEcon/lecture-python"');
    expect(body).toContain('"sourcePR": 42');
  });

  it('should include all file paths in metadata', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/intro.md', content: 'c1' },
      { path: 'lectures/ch1.md', content: 'c2' },
    ];
    const deleted = [{ path: 'lectures/old.md', sha: 'sha1' }];
    const body = buildPrBody(files, deleted, baseConfig);

    expect(body).toContain('"path": "lectures/intro.md"');
    expect(body).toContain('"path": "lectures/ch1.md"');
    expect(body).toContain('"path": "lectures/old.md"');
  });

  it('should produce parseable metadata', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig, { title: 'Test', labels: [] });
    const metadata = parseTranslationSyncMetadata(body);

    expect(metadata).toBeDefined();
    expect(metadata!.sourceRepo).toBe('QuantEcon/lecture-python');
    expect(metadata!.sourcePR).toBe(42);
    expect(metadata!.sourceCommitSha).toBe('abc123def456');
    expect(metadata!.sourceLanguage).toBe('en');
    expect(metadata!.targetLanguage).toBe('zh-cn');
    expect(metadata!.claudeModel).toBe('claude-sonnet-4-20250514');
    expect(metadata!.files).toEqual([{ path: 'lectures/intro.md' }]);
    expect(metadata!.targetBaseSha).toBe('');
  });

  it('should include targetBaseSha in metadata when provided', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig, undefined, undefined, 'target-sha-abc123');
    const metadata = parseTranslationSyncMetadata(body);

    expect(metadata).toBeDefined();
    expect(metadata!.targetBaseSha).toBe('target-sha-abc123');
  });
});

// =============================================================================
// parseTranslationSyncMetadata TESTS
// =============================================================================

describe('parseTranslationSyncMetadata', () => {
  it('should return undefined for body without metadata block', () => {
    const result = parseTranslationSyncMetadata('Just a normal PR body');
    expect(result).toBeUndefined();
  });

  it('should return undefined for malformed JSON', () => {
    const body = '<!-- translation-sync-metadata\n{invalid json}\n-->';
    const result = parseTranslationSyncMetadata(body);
    expect(result).toBeUndefined();
  });

  it('should return undefined for missing required fields', () => {
    const body = '<!-- translation-sync-metadata\n{"sourceRepo": "foo/bar"}\n-->';
    const result = parseTranslationSyncMetadata(body);
    expect(result).toBeUndefined();
  });

  it('should parse valid metadata block', () => {
    const metadata = {
      sourceRepo: 'QuantEcon/lecture-python',
      sourcePR: 100,
      sourceCommitSha: 'deadbeef',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      claudeModel: 'claude-sonnet-4-20250514',
      files: [{ path: 'lectures/intro.md' }],
    };
    const body = `Some PR text\n<!-- translation-sync-metadata\n${JSON.stringify(metadata, null, 2)}\n-->\nMore text`;
    const result = parseTranslationSyncMetadata(body);

    // Parser adds targetBaseSha='' for backward compatibility with pre-cache PRs
    expect(result).toEqual({ ...metadata, targetBaseSha: '' });
  });

  it('should parse metadata block with targetBaseSha', () => {
    const metadata = {
      sourceRepo: 'QuantEcon/lecture-python',
      sourcePR: 100,
      sourceCommitSha: 'deadbeef',
      targetBaseSha: 'abc123target',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      claudeModel: 'claude-sonnet-4-20250514',
      files: [{ path: 'lectures/intro.md' }],
    };
    const body = `Some PR text\n<!-- translation-sync-metadata\n${JSON.stringify(metadata, null, 2)}\n-->\nMore text`;
    const result = parseTranslationSyncMetadata(body);

    expect(result).toEqual(metadata);
  });

  it('should handle metadata block surrounded by other content', () => {
    const metadata = {
      sourceRepo: 'Org/repo',
      sourcePR: 5,
      sourceCommitSha: 'aaa111',
      sourceLanguage: 'en',
      targetLanguage: 'zh-cn',
      claudeModel: 'claude-sonnet-4-20250514',
      files: [],
    };
    const body = `## Title\nLots of text here\n\n<!-- translation-sync-metadata\n${JSON.stringify(metadata)}\n-->\n\n*Footer*`;
    const result = parseTranslationSyncMetadata(body);

    expect(result).toBeDefined();
    expect(result!.sourcePR).toBe(5);
  });

  it('should parse metadata with CRLF line endings', () => {
    const metadata = {
      sourceRepo: 'Org/repo',
      sourcePR: 10,
      sourceCommitSha: 'crlf123',
      sourceLanguage: 'en',
      targetLanguage: 'zh-cn',
      claudeModel: 'claude-sonnet-4-20250514',
      targetBaseSha: 'base456',
      files: [{ path: 'intro.md' }],
    };
    const body = `## Title\r\n\r\n<!-- translation-sync-metadata\r\n${JSON.stringify(metadata)}\r\n-->\r\n`;
    const result = parseTranslationSyncMetadata(body);

    expect(result).toBeDefined();
    expect(result!.sourcePR).toBe(10);
    expect(result!.targetBaseSha).toBe('base456');
  });

  it('should include file types in metadata when fileMetadata is provided', () => {
    const files: TranslatedFile[] = [
      { path: 'lectures/intro.md', content: 'content' },
      { path: 'lectures/renamed.md', content: 'content' },
    ];
    const deleted = [{ path: 'lectures/old.md', sha: 'sha1' }];
    const fileMetadata = [
      { path: 'lectures/intro.md', type: 'markdown' },
      { path: 'lectures/renamed.md', type: 'renamed', previousPath: 'lectures/old-name.md' },
      { path: 'lectures/old.md', type: 'removed' },
    ];
    const body = buildPrBody(
      files,
      deleted,
      baseConfig,
      undefined,
      undefined,
      undefined,
      fileMetadata
    );
    const metadata = parseTranslationSyncMetadata(body);

    expect(metadata).toBeDefined();
    expect(metadata!.files).toEqual([
      { path: 'lectures/intro.md', type: 'markdown' },
      { path: 'lectures/renamed.md', type: 'renamed', previousPath: 'lectures/old-name.md' },
      { path: 'lectures/old.md', type: 'removed' },
    ]);
  });

  it('should default to path-only files when no fileMetadata provided', () => {
    const files: TranslatedFile[] = [{ path: 'lectures/intro.md', content: 'content' }];
    const body = buildPrBody(files, [], baseConfig);
    const metadata = parseTranslationSyncMetadata(body);

    expect(metadata).toBeDefined();
    expect(metadata!.files).toEqual([{ path: 'lectures/intro.md' }]);
    // No type field — backward compatible
    expect(metadata!.files[0]).not.toHaveProperty('type');
  });

  it('should parse file types from metadata (rebase reconstruction)', () => {
    const metadataObj = {
      sourceRepo: 'Org/repo',
      sourcePR: 10,
      sourceCommitSha: 'abc',
      targetBaseSha: '',
      sourceLanguage: 'en',
      targetLanguage: 'zh-cn',
      claudeModel: 'claude-sonnet-4-20250514',
      files: [
        { path: 'intro.md', type: 'markdown' },
        { path: 'newname.md', type: 'renamed', previousPath: 'oldname.md' },
        { path: 'deleted.md', type: 'removed' },
        { path: '_toc.yml', type: 'toc' },
      ],
    };
    const body = `<!-- translation-sync-metadata\n${JSON.stringify(metadataObj)}\n-->`;
    const result = parseTranslationSyncMetadata(body);

    expect(result).toBeDefined();
    expect(result!.files[0].type).toBe('markdown');
    expect(result!.files[1].type).toBe('renamed');
    expect(result!.files[1].previousPath).toBe('oldname.md');
    expect(result!.files[2].type).toBe('removed');
    expect(result!.files[3].type).toBe('toc');
  });
});

// =============================================================================
// createTranslationPR: a pulls.create that fails (#92)
// =============================================================================

describe('createTranslationPR when pulls.create fails (#92)', () => {
  const PR = { number: 73, html_url: 'https://github.com/QuantEcon/lecture-python.zh-cn/pull/73' };
  const createError = new Error("We couldn't respond to your request in time.");
  const files: TranslatedFile[] = [{ path: 'lecture.md', content: '# 标题\n' }];
  const config: PrCreatorConfig = {
    ...baseConfig,
    prReviewers: ['reviewer'],
  };

  function mockOctokit(create: jest.Mock, list: jest.Mock) {
    return {
      rest: {
        repos: {
          get: jest.fn().mockResolvedValue({ data: { default_branch: 'main' } }),
          createOrUpdateFileContents: jest.fn().mockResolvedValue({}),
          deleteFile: jest.fn().mockResolvedValue({}),
        },
        git: {
          getRef: jest.fn().mockResolvedValue({ data: { object: { sha: 'base-sha' } } }),
          createRef: jest.fn().mockResolvedValue({}),
        },
        pulls: {
          create,
          list,
          requestReviewers: jest.fn().mockResolvedValue({}),
        },
        issues: { addLabels: jest.fn().mockResolvedValue({}) },
      },
    };
  }

  function mockLogger() {
    return { info: jest.fn(), error: jest.fn(), warning: jest.fn() };
  }

  /** The branch the run created, which the lookup must name. */
  function createdBranch(octokit: ReturnType<typeof mockOctokit>): string {
    return octokit.rest.git.createRef.mock.calls[0][0].ref.replace(/^refs\/heads\//, '');
  }

  /** Run createTranslationPR with fake timers, so the lookups' waits take no time. */
  async function run(octokit: ReturnType<typeof mockOctokit>, logger = mockLogger()) {
    const promise = createTranslationPR(octokit, files, [], config, logger);
    const settled = promise.then(
      (value) => ({ value, error: undefined as unknown }),
      (error: unknown) => ({ value: undefined, error })
    );
    await jest.runAllTimersAsync();
    return settled;
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('adopts the PR the lookup finds, applies labels and reviewers, and creates no second PR', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest.fn();
    const octokit = mockOctokit(create, list);
    list.mockImplementation(async () => ({
      data: [{ ...PR, head: { ref: createdBranch(octokit) } }],
    }));
    const logger = mockLogger();

    const { value, error } = await run(octokit, logger);

    expect(error).toBeUndefined();
    expect(value).toEqual({ prUrl: PR.html_url, branchName: createdBranch(octokit), prNumber: 73 });
    expect(create).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({
      owner: 'QuantEcon',
      repo: 'lecture-python.zh-cn',
      head: `QuantEcon:${createdBranch(octokit)}`,
      state: 'all',
    });
    expect(octokit.rest.issues.addLabels).toHaveBeenCalledWith(
      expect.objectContaining({ issue_number: 73, labels: ['action-translation', 'automated'] })
    );
    expect(octokit.rest.pulls.requestReviewers).toHaveBeenCalledWith(
      expect.objectContaining({ pull_number: 73, reviewers: ['reviewer'] })
    );
    expect(logger.warning).toHaveBeenCalledWith(expect.stringContaining('adopting it'));
  });

  it('finds the PR on a later lookup, when the first lists none', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest.fn();
    const octokit = mockOctokit(create, list);
    list.mockResolvedValueOnce({ data: [] }).mockImplementation(async () => ({
      data: [{ ...PR, head: { ref: createdBranch(octokit) } }],
    }));

    const { value, error } = await run(octokit);

    expect(error).toBeUndefined();
    expect(value?.prNumber).toBe(73);
    expect(list).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rethrows the original error when three lookups find no PR', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest.fn().mockResolvedValue({ data: [] });
    const octokit = mockOctokit(create, list);

    const { error } = await run(octokit);

    expect(error).toBe(createError);
    expect(list).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(1);
    expect(octokit.rest.issues.addLabels).not.toHaveBeenCalled();
    expect(octokit.rest.pulls.requestReviewers).not.toHaveBeenCalled();
  });

  it('waits two seconds between lookups', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest.fn().mockResolvedValue({ data: [] });
    const octokit = mockOctokit(create, list);

    const settled = createTranslationPR(octokit, files, [], config, mockLogger()).catch(
      (error: unknown) => error
    );
    await jest.advanceTimersByTimeAsync(1999);
    expect(list).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(2);
    await jest.runAllTimersAsync();
    expect(await settled).toBe(createError);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('ignores a listed PR whose head is another branch', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest
      .fn()
      .mockResolvedValue({ data: [{ ...PR, head: { ref: 'translation-sync-other' } }] });
    const octokit = mockOctokit(create, list);

    const { error } = await run(octokit);

    expect(error).toBe(createError);
  });

  it('rethrows the original error when the lookup itself fails', async () => {
    const create = jest.fn().mockRejectedValue(createError);
    const list = jest.fn().mockRejectedValue(new Error('lookup failed'));
    const octokit = mockOctokit(create, list);

    const { error } = await run(octokit);

    expect(error).toBe(createError);
    expect(list).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('makes no lookup when pulls.create succeeds', async () => {
    const create = jest.fn().mockResolvedValue({ data: PR });
    const list = jest.fn();
    const octokit = mockOctokit(create, list);

    const { value, error } = await run(octokit);

    expect(error).toBeUndefined();
    expect(value?.prUrl).toBe(PR.html_url);
    expect(list).not.toHaveBeenCalled();
    expect(octokit.rest.issues.addLabels).toHaveBeenCalledTimes(1);
  });
});
