/**
 * Tests for the sync's delivery record (#259): every file a run sets out to
 * sync ends delivered, failed with a reason, or with no change required; every
 * path the run wrote or deleted belongs to a delivered file; and the metadata
 * declares the delivered files and nothing else.
 *
 * `runSync` gathers the record's inputs in `src/index.ts`, which no test can
 * import (#169); src/__tests__/action-sync-scope.test.ts runs that wiring in
 * the built bundle.
 */

import {
  computeDelivery,
  declaredFiles,
  DeliveryInput,
  explainedFiles,
  failedFiles,
  filesDropped,
  firstLine,
  heldBackBy,
  NOT_DELIVERED_REASONS,
  NOTHING_TO_CHANGE_REASONS,
  renamedTocEntries,
  RunFile,
  runFileOf,
  runFilesOf,
  tocStem,
} from '../sync-delivery.js';
import { classifyChangedFiles, FileToSync } from '../sync-orchestrator.js';
import { buildPrBody, parseTranslationSyncMetadata, PrCreatorConfig } from '../pr-creator.js';
import { validateSyncMetadata } from '../pr-creator.js';
import { findCarryingPulls } from '../sync-premise.js';
import { SYNC_BRANCH_PREFIX } from '../branch-naming.js';
import type { CitationPlan } from '../bibliography.js';

const DOCS = 'lectures';
const STATE_A = '.translate/state/a.md.yml';
const STATE_B = '.translate/state/b.md.yml';

function markdown(path: string, extra: Partial<FileToSync> = {}): FileToSync {
  return { filename: path, type: 'markdown', newContent: 'new', isNewFile: false, ...extra };
}

function renamed(path: string, previousPath: string, extra: Partial<FileToSync> = {}): FileToSync {
  return {
    filename: path,
    type: 'renamed',
    previousFilename: previousPath,
    newContent: 'new',
    isNewFile: false,
    ...extra,
  };
}

function removed(path: string, existingFileSha?: string): FileToSync {
  return { filename: path, type: 'removed', existingFileSha, isNewFile: false };
}

function toc(path: string): FileToSync {
  return {
    filename: path,
    type: 'toc',
    newContent: 'toc',
    existingFileSha: 'sha-toc',
    isNewFile: false,
  };
}

/** A record's input: the files sent are the files, and nothing was held back. */
function input(
  sent: FileToSync[],
  result: Partial<DeliveryInput['result']>,
  extra: Partial<DeliveryInput> = {}
): DeliveryInput {
  return {
    files: sent.map(runFileOf),
    heldBack: [],
    nothingToChange: [],
    sent,
    result: {
      translatedFiles: [],
      filesToDelete: [],
      processedFiles: [],
      fileErrors: new Map(),
      ...result,
    },
    docsFolder: DOCS,
    ...extra,
  };
}

function write(path: string, sha?: string) {
  return { path, content: `content of ${path}`, sha };
}

function remove(path: string) {
  return { path, sha: `sha-${path}` };
}

describe('computeDelivery', () => {
  it('delivers a lecture with its state file as a companion', () => {
    const a = markdown('lectures/a.md');
    const record = computeDelivery(
      input([a], {
        translatedFiles: [write('lectures/a.md', 'sha-a'), write(STATE_A, 'sha-state')],
        processedFiles: ['lectures/a.md'],
      })
    );

    expect(record.files).toEqual([
      {
        file: { path: 'lectures/a.md', type: 'markdown' },
        state: 'delivered',
        writes: ['lectures/a.md', STATE_A],
        deletes: [],
      },
    ]);
    expect([...record.accounted]).toEqual(['lectures/a.md', STATE_A]);
    expect(record.unaccounted).toEqual([]);
    expect(record.errors).toEqual([]);
  });

  it('accounts for a rename by its new path, new state, old path and old state', () => {
    const c = renamed('lectures/c-new.md', 'lectures/c.md', { oldFileSha: 'sha-c' });
    const record = computeDelivery(
      input([c], {
        translatedFiles: [write('lectures/c-new.md'), write('.translate/state/c-new.md.yml')],
        filesToDelete: [remove('lectures/c.md'), remove('.translate/state/c.md.yml')],
        processedFiles: ['lectures/c-new.md'],
      })
    );

    expect(record.files[0]).toEqual({
      file: { path: 'lectures/c-new.md', type: 'renamed', previousPath: 'lectures/c.md' },
      state: 'delivered',
      writes: ['lectures/c-new.md', '.translate/state/c-new.md.yml'],
      deletes: ['lectures/c.md', '.translate/state/c.md.yml'],
    });
    expect(record.errors).toEqual([]);
  });

  it('delivers a ToC change and a removal with its state file', () => {
    const record = computeDelivery(
      input([toc('lectures/_toc.yml'), removed('lectures/old.md', 'sha-old')], {
        translatedFiles: [write('lectures/_toc.yml', 'sha-toc')],
        filesToDelete: [remove('lectures/old.md'), remove('.translate/state/old.md.yml')],
        processedFiles: ['lectures/_toc.yml', 'lectures/old.md'],
      })
    );

    expect(record.files.map((f) => f.state)).toEqual(['delivered', 'delivered']);
    expect(record.files[1]).toMatchObject({
      deletes: ['lectures/old.md', '.translate/state/old.md.yml'],
    });
    expect(record.errors).toEqual([]);
  });

  it('delivers the state file alone of a lecture the edition no longer has', () => {
    const record = computeDelivery(
      input([removed('lectures/old.md')], {
        filesToDelete: [remove('.translate/state/old.md.yml')],
        processedFiles: ['lectures/old.md'],
      })
    );

    expect(record.files[0]).toMatchObject({
      state: 'delivered',
      deletes: ['.translate/state/old.md.yml'],
    });
    expect(record.errors).toEqual([]);
  });

  it('explains a removal that found nothing to delete', () => {
    const record = computeDelivery(input([removed('lectures/old.md')], {}));

    expect(record.files[0]).toEqual({
      file: { path: 'lectures/old.md', type: 'removed' },
      state: 'explained',
      reason: NOTHING_TO_CHANGE_REASONS.absentWithState,
    });
    expect(record.errors).toEqual([]);
  });

  it('attaches the bibliography append only to the lecture whose citations it is for', () => {
    const a = markdown('lectures/a.md');
    const b = markdown('lectures/b.md');
    const backfill: CitationPlan = {
      bibPath: 'lectures/_static/quant-econ.bib',
      mergedBib: '@book{x}',
      backfilled: new Map([['lectures/a.md', ['x']]]),
      unresolved: new Map(),
      preExisting: new Map(),
      warnings: [],
      errors: [],
    } as unknown as CitationPlan;
    const record = computeDelivery(
      input([a, b], {
        translatedFiles: [
          write('lectures/a.md', 'sha-a'),
          write(STATE_A),
          write('lectures/b.md', 'sha-b'),
          write('lectures/_static/quant-econ.bib', 'sha-bib'),
        ],
        processedFiles: ['lectures/a.md', 'lectures/b.md'],
        citationBackfill: backfill,
      })
    );

    expect(record.files[0]).toMatchObject({
      writes: ['lectures/a.md', STATE_A, 'lectures/_static/quant-econ.bib'],
    });
    expect(record.files[1]).toMatchObject({ writes: ['lectures/b.md'] });
    expect(record.unaccounted).toEqual([]);
  });

  it('records a file held back before translation as failed, with its reason', () => {
    const b = markdown('lectures/b.md');
    const record = computeDelivery(
      input(
        [],
        {},
        {
          files: [runFileOf(b)],
          heldBack: [{ file: runFileOf(b), reason: NOT_DELIVERED_REASONS.premiseBehind }],
        }
      )
    );

    expect(record.files).toEqual([
      {
        file: { path: 'lectures/b.md', type: 'markdown' },
        state: 'failed',
        reason: NOT_DELIVERED_REASONS.premiseBehind,
      },
    ]);
    expect(record.errors).toEqual([]);
  });

  it('records a removal found absent before translation as explained', () => {
    const t = { path: 'lectures/_toc.yml', type: 'removed' as const };
    const record = computeDelivery(
      input(
        [],
        {},
        {
          files: [t],
          nothingToChange: [{ file: t, reason: NOTHING_TO_CHANGE_REASONS.absent }],
        }
      )
    );

    expect(record.files[0]).toMatchObject({ state: 'explained' });
    expect(explainedFiles(record)).toEqual([
      { path: 'lectures/_toc.yml', reason: NOTHING_TO_CHANGE_REASONS.absent },
    ]);
  });

  it('records a lecture whose translation failed, with the first line of its error', () => {
    const a = markdown('lectures/a.md');
    const b = markdown('lectures/b.md');
    const record = computeDelivery(
      input([a, b], {
        translatedFiles: [write('lectures/b.md', 'sha-b'), write(STATE_B)],
        processedFiles: ['lectures/b.md'],
        fileErrors: new Map([['lectures/a.md', '\nModel refused the request\nmore detail']]),
      })
    );

    expect(record.files[0]).toEqual({
      file: { path: 'lectures/a.md', type: 'markdown' },
      state: 'failed',
      reason: 'its translation failed',
      detail: 'Model refused the request',
    });
    expect(record.files[1].state).toBe('delivered');
    expect(record.errors).toEqual([]);
  });

  it("leaves a failed lecture's state file out of the PR, and fails the run", () => {
    // The orchestrator stamps a lecture's state only once it is delivered. A
    // regression that stamped a failed one would advance its source-sha past
    // a change it never got; the check catches that path.
    const a = markdown('lectures/a.md');
    const record = computeDelivery(
      input([a], {
        translatedFiles: [write(STATE_A)],
        fileErrors: new Map([['lectures/a.md', 'parity check failed']]),
      })
    );

    expect(record.files[0].state).toBe('failed');
    expect(record.accounted.has(STATE_A)).toBe(false);
    expect(record.unaccounted).toEqual([STATE_A]);
    expect(record.errors).toEqual([expect.stringContaining(`Not accounted for: ${STATE_A}`)]);
  });

  it('leaves out a deletion no delivered file accounts for', () => {
    const record = computeDelivery(
      input([markdown('lectures/a.md')], {
        translatedFiles: [write('lectures/a.md', 'sha-a')],
        filesToDelete: [remove('lectures/stray.md')],
        processedFiles: ['lectures/a.md'],
      })
    );

    expect(record.unaccounted).toEqual(['lectures/stray.md']);
    expect(record.errors).toEqual([expect.stringContaining('the run deleted it')]);
  });

  it('fails a file that was neither sent nor held back: an unexplained empty', () => {
    const lost: RunFile = { path: 'lectures/lost.md', type: 'markdown' };
    const record = computeDelivery(input([], {}, { files: [lost] }));

    expect(record.files[0]).toMatchObject({ state: 'failed' });
    expect(record.errors).toEqual([
      expect.stringContaining('Not accounted for: lectures/lost.md: it was neither sent'),
    ]);
  });

  it('fails a file sent and neither processed nor errored', () => {
    const record = computeDelivery(input([markdown('lectures/a.md')], {}));

    expect(record.files[0]).toMatchObject({ state: 'failed' });
    expect(record.errors).toEqual([expect.stringContaining('recorded no error')]);
  });

  it('fails a file counted as processed whose own write is missing', () => {
    const record = computeDelivery(
      input([markdown('lectures/a.md')], {
        translatedFiles: [write(STATE_A)],
        processedFiles: ['lectures/a.md'],
      })
    );

    expect(record.files[0]).toMatchObject({ state: 'failed' });
    expect(record.unaccounted).toEqual([STATE_A]);
    expect(record.errors).toHaveLength(2);
  });

  it('takes a failure over a processed mark', () => {
    const record = computeDelivery(
      input([markdown('lectures/a.md')], {
        translatedFiles: [write('lectures/a.md', 'sha-a')],
        processedFiles: ['lectures/a.md'],
        fileErrors: new Map([['lectures/a.md', 'boom']]),
      })
    );

    expect(record.files[0].state).toBe('failed');
    expect(record.unaccounted).toEqual(['lectures/a.md']);
  });
});

describe('what the PR declares from the record', () => {
  const a = markdown('lectures/a.md');
  const b = markdown('lectures/b.md', { isNewFile: true });
  const record = computeDelivery(
    input([a, b], {
      translatedFiles: [write('lectures/a.md', 'sha-a'), write(STATE_A)],
      processedFiles: ['lectures/a.md'],
      fileErrors: new Map([['lectures/b.md', 'refused']]),
    })
  );

  it('declares the delivered files and nothing else, companions included', () => {
    expect(declaredFiles(record)).toEqual([{ path: 'lectures/a.md', type: 'markdown' }]);
  });

  it('lists the failed files, marking those new to the edition', () => {
    expect(failedFiles(record, ['lectures/b.md'])).toEqual([
      {
        path: 'lectures/b.md',
        type: 'markdown',
        isNew: true,
        reason: 'its translation failed',
        detail: 'refused',
      },
    ]);
  });

  // The premise check of a later sync and rebase both read this PR's metadata
  // `files`: a lecture declared there is read as carried by this PR, and
  // rebase rebuilds it. A failed lecture must be neither (#287's class).
  it('is not read as carrying a failed lecture, by the premise check or by rebase', () => {
    const config: PrCreatorConfig = {
      targetOwner: 'QuantEcon',
      targetRepo: 'edition.ml',
      sourceLanguage: 'en',
      targetLanguage: 'ml',
      claudeModel: 'claude-sonnet-5',
      sourceRepoOwner: 'QuantEcon',
      sourceRepoName: 'source',
      prNumber: 7,
      sourceCommitSha: 'c'.repeat(40),
      prLabels: [],
      prReviewers: [],
      prTeamReviewers: [],
    };
    const body = buildPrBody(
      [write('lectures/a.md', 'sha-a'), write(STATE_A)],
      [],
      config,
      undefined,
      undefined,
      'b'.repeat(40),
      declaredFiles(record),
      undefined,
      { failed: failedFiles(record, ['lectures/b.md']), filteredTocPaths: [] }
    );
    const pull = {
      number: 31,
      head: {
        ref: `${SYNC_BRANCH_PREFIX}2026-12-22-pr-7`,
        repo: { full_name: 'QuantEcon/edition.ml' },
      },
      body,
    };
    const laterPr = { repo: 'QuantEcon/source', number: 8 };

    expect(findCarryingPulls([pull], ['lectures/b.md'], laterPr, 'QuantEcon/edition.ml')).toEqual(
      []
    );
    expect(findCarryingPulls([pull], ['lectures/a.md'], laterPr, 'QuantEcon/edition.ml')).toEqual([
      31,
    ]);

    // Rebase reads `files`, and accepts the metadata with its `failed` field.
    const metadata = parseTranslationSyncMetadata(body);
    expect(metadata).not.toBeNull();
    expect(metadata!.files.map((f) => f.path)).toEqual(['lectures/a.md']);
    expect(metadata!.failed?.map((f) => f.path)).toEqual(['lectures/b.md']);
    expect(validateSyncMetadata(metadata!, DOCS, 'QuantEcon/source')).toEqual([]);
  });
});

describe('the record helpers', () => {
  it('cuts an error to its first non-empty line, and long lines to 200 characters', () => {
    expect(firstLine('\n  first  \nsecond')).toBe('first');
    const long = firstLine('x'.repeat(500));
    expect(long).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
  });

  it("lists a source PR's files in the order the content fetch reads them", () => {
    const classified = classifyChangedFiles(
      [
        { filename: 'lectures/gone.md', status: 'removed' },
        { filename: 'lectures/a.md', status: 'modified' },
        { filename: 'lectures/c-new.md', status: 'renamed', previous_filename: 'lectures/c.md' },
        { filename: 'lectures/_toc.yml', status: 'modified' },
      ],
      DOCS
    );

    expect(runFilesOf(classified)).toEqual([
      { path: 'lectures/a.md', type: 'markdown' },
      { path: 'lectures/c-new.md', type: 'renamed', previousPath: 'lectures/c.md' },
      { path: 'lectures/_toc.yml', type: 'toc' },
      { path: 'lectures/gone.md', type: 'removed' },
    ]);
  });

  it('finds the files a stage dropped, leaving out those listed elsewhere', () => {
    const before: RunFile[] = [
      { path: 'lectures/a.md', type: 'markdown' },
      { path: 'lectures/b.md', type: 'markdown' },
      { path: 'lectures/c.md', type: 'markdown' },
    ];
    expect(
      filesDropped(before, [before[0]], new Set(['lectures/c.md'])).map((f) => f.path)
    ).toEqual(['lectures/b.md']);
  });

  it('gives each fetched file a check held back its reason', () => {
    const a = markdown('lectures/a.md');
    const c = renamed('lectures/c-new.md', 'lectures/c.md');
    expect(heldBackBy([a, c], [a], (f) => `held ${f.filename}`)).toEqual([
      {
        file: { path: 'lectures/c-new.md', type: 'renamed', previousPath: 'lectures/c.md' },
        reason: 'held lectures/c-new.md',
      },
    ]);
    expect(heldBackBy([a], [], 'why')).toEqual([
      { file: { path: 'lectures/a.md', type: 'markdown' }, reason: 'why' },
    ]);
  });
});

describe('the ToC entries of failed renames (#259)', () => {
  const rename = (path: string, previousPath: string, isNew = false) => ({
    path,
    type: 'renamed' as const,
    previousPath,
    isNew,
    reason: 'its translation failed',
  });
  // `n-new` is listed too: a new rename's entry is the ToC filter's (#156), not a warning's.
  const TOC =
    'format: jb-book\nroot: intro\nchapters:\n  - file: a-new\n  - file: sub/b-new.md\n  - file: n-new\n';

  it('finds each failed rename of a lecture the edition has that the ToC lists by its new name', () => {
    expect(
      renamedTocEntries(
        [
          rename('lectures/a-new.md', 'lectures/a.md'),
          rename('lectures/sub/b-new.md', 'lectures/sub/b.md'),
          // Not listed: a fragment, which a lecture includes.
          rename('lectures/frag-new.md', 'lectures/frag.md'),
          // New to the edition: its entry was left out instead (#156).
          rename('lectures/n-new.md', 'lectures/n.md', true),
          { path: 'lectures/x.md', type: 'markdown', isNew: false, reason: 'r' },
        ],
        [
          { path: 'lectures/_toc.yml', content: TOC },
          // A lecture, which does not parse as YAML: only a `_toc.yml` is read.
          { path: 'lectures/a-new.md', content: '---\ntitle: A\n---\n# A\n' },
        ]
      )
    ).toEqual([
      { toc: 'lectures/_toc.yml', listed: 'a-new', edition: 'a' },
      { toc: 'lectures/_toc.yml', listed: 'sub/b-new', edition: 'sub/b' },
    ]);
  });

  it('takes a ToC it cannot parse to list the rename', () => {
    expect(
      renamedTocEntries(
        [rename('lectures/a-new.md', 'lectures/a.md')],
        [{ path: 'lectures/_toc.yml', content: 'chapters: [unclosed' }]
      )
    ).toEqual([{ toc: 'lectures/_toc.yml', listed: 'a-new', edition: 'a' }]);
  });

  it("counts the ToC's root, which a rename can move too", () => {
    expect(
      renamedTocEntries(
        [rename('lectures/intro-new.md', 'lectures/intro.md')],
        [{ path: 'lectures/_toc.yml', content: 'format: jb-book\nroot: intro-new\nchapters: []\n' }]
      )
    ).toEqual([{ toc: 'lectures/_toc.yml', listed: 'intro-new', edition: 'intro' }]);
  });

  it('names a path as a ToC in its folder does', () => {
    expect(tocStem('lectures/sub/b.md', 'lectures')).toBe('sub/b');
    expect(tocStem('b.md', '.')).toBe('b');
  });
});
