/**
 * What a PR declares and does not deliver (#368), from its metadata and its
 * diff. The merge itself runs in the bundle: `action-rebase.test.ts`.
 */

import { undeliveredLectures, type ChangedFile } from '../rebase-merge.js';
import { undeliveredLines } from '../recovery-advice.js';

type Declared = Parameters<typeof undeliveredLectures>[0];

const tree = (...paths: string[]) => new Map(paths.map((path) => [path, {}]));
const modified = (...paths: string[]): ChangedFile[] =>
  paths.map((filename) => ({ filename, status: 'modified' }));
/** The paths named, for one declared entry. */
const named = (
  entry: Declared[number],
  changed: ChangedFile[],
  trees?: Parameters<typeof undeliveredLectures>[3]
) => undeliveredLectures([entry], changed, 'lectures/', trees).map(({ path }) => path);

const A = { path: 'lectures/a.md', type: 'markdown' as const };
const RENAME = {
  path: 'lectures/new.md',
  previousPath: 'lectures/old.md',
  type: 'renamed' as const,
};
const REMOVAL = { path: 'lectures/a.md', type: 'removed' as const };

describe('undeliveredLectures', () => {
  it('names a declared lecture the diff does not change, and no other', () => {
    expect(named(A, modified('lectures/b.md', 'lectures/_static/a.bib'))).toEqual([A.path]);
    expect(named(A, modified('lectures/a.md'))).toEqual([]);
  });

  it('takes a lecture whose state file the PR changes for delivered', () => {
    expect(named(A, modified('.translate/state/a.md.yml'))).toEqual([]);
    expect(named(A, modified('.translate/state/b.md.yml'))).toEqual([A.path]);
  });

  it('names no ToC, and no entry from an engine that declared what it wrote', () => {
    expect(named({ path: 'lectures/_toc.yml', type: 'toc' }, [])).toEqual([]);
    expect(named({ path: 'lectures/a.md' }, [])).toEqual([]);
  });

  it('names a removal only when `main` is seen to have the lecture', () => {
    const [has, lacks] = [tree('lectures/a.md'), tree()];
    expect(named(REMOVAL, [], { fork: has, main: has })).toEqual([REMOVAL.path]);
    expect(named(REMOVAL, [], { fork: lacks, main: lacks })).toEqual([]);
    expect(named(REMOVAL, [], { fork: has, main: lacks })).toEqual([]);
    expect(named(REMOVAL, [])).toEqual([]);
    expect(
      named(REMOVAL, [{ filename: 'lectures/a.md', status: 'removed' }], { fork: has, main: has })
    ).toEqual([]);
  });

  it('takes a rename for delivered by its new path, however GitHub shows it', () => {
    const [NEW, OLD] = [RENAME.path, RENAME.previousPath];
    const shown = { filename: NEW, status: 'renamed', previous_filename: OLD };
    expect(named(RENAME, [shown])).toEqual([]);
    // Too much changed for GitHub to call it a rename.
    expect(named(RENAME, modified(NEW, OLD))).toEqual([]);
    // The old lecture changed or gone, and no new one.
    expect(named(RENAME, modified(OLD))).toEqual([NEW]);
    expect(undeliveredLectures([RENAME], [], 'lectures/')).toEqual([RENAME]);
  });

  it('takes a file the diff renames for changed under its old path, but not one it copies', () => {
    const from = (status: string) => [
      { filename: 'lectures/z.md', status, previous_filename: 'lectures/a.md' },
    ];
    expect(named(A, from('renamed'))).toEqual([]);
    expect(named(REMOVAL, from('renamed'), { fork: tree(A.path), main: tree(A.path) })).toEqual([]);
    expect(named(A, from('copied'))).toEqual([A.path]);
  });

  it('leaves out a lecture deleted from `main` since the PR parted from it', () => {
    expect(named(A, [], { fork: tree(A.path), main: tree() })).toEqual([]);
    expect(named(A, [], { fork: tree(), main: tree() })).toEqual([A.path]);
    expect(named(A, [], { fork: tree(A.path), main: tree(A.path) })).toEqual([A.path]);
    expect(named(A, [], { fork: tree(), main: tree(A.path) })).toEqual([A.path]);
  });
});

describe('undeliveredLines', () => {
  const SOURCE = { sourceRepo: 'QuantEcon/source', sourcePR: 12, targetLanguage: 'zh-cn' };
  const text = (lectures: Parameters<typeof undeliveredLines>[0], source = SOURCE) =>
    undeliveredLines(lectures, source, 'main').join('\n');
  const ALREADY = '`main` may already have the change';

  it('says what is known of each lecture', () => {
    const body = text([
      { ...A, onMain: true },
      { ...RENAME, onMain: false },
      { ...REMOVAL, path: 'lectures/gone.md', onMain: true },
    ]);
    expect(body).toContain('- `lectures/a.md`\n');
    expect(body).toContain(
      '- `lectures/new.md` (renamed from `lectures/old.md`; `main` does not have it either)\n'
    );
    expect(body).toContain('- `lectures/gone.md` (to be deleted; `main` still has it)\n');
    expect(body).toContain(ALREADY);
  });

  it('does not suggest that `main` has the change where it cannot', () => {
    expect(text([{ ...A, onMain: false }])).not.toContain(ALREADY);
    expect(text([{ ...REMOVAL, onMain: true }])).not.toContain(ALREADY);
    expect(text([{ ...A, onMain: false }, RENAME])).toContain(ALREADY);
  });

  it('points at the failure issue without promising one, and links no PR of the edition', () => {
    expect(text([A])).toContain('for the source PR, QuantEcon/source#12, if one was opened');
    // A bare `#12` would link the edition's own PR 12, so the title is code.
    expect(text([A])).toContain('`Translation sync failed for PR #12 (zh-cn)`');
    expect(text([A], { ...SOURCE, sourcePR: 0 })).not.toContain('source PR');
  });
});
