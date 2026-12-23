/** Merging a `_toc.yml` that `main` and a PR have both changed (#368). */

import * as fs from 'fs';
import * as os from 'os';
import { entriesTakenAway, mergeTocs, rebuildToc } from '../toc-merge.js';

const toc = (root: string, ...files: string[]) =>
  `format: jb-book\nroot: ${root}\nchapters:\n${files.map((f) => `- file: ${f}\n`).join('')}`;
const FORK = toc('intro', 'a', 'b', 'c', 'd', 'e', 'f');

describe('mergeTocs', () => {
  it('keeps what each side changed, in its place', () => {
    const main = toc('intro', 'a', 'main_new', 'b', 'c', 'd', 'e', 'f');
    const branch = toc('intro', 'a', 'b', 'c', 'd', 'branch_new', 'f');
    expect(mergeTocs(FORK, main, branch)).toBe(
      toc('intro', 'a', 'main_new', 'b', 'c', 'd', 'branch_new', 'f')
    );
  });

  it('leaves the same lines changed on both sides to a person', () => {
    const [main, branch] = ['x', 'y'].map((f) => toc('intro', 'a', f, 'b', 'c', 'd', 'e', 'f'));
    expect(() => mergeTocs(FORK, main, branch)).toThrow('they changed the same lines');
  });

  // Each of these merges cleanly line by line.
  it.each([
    [
      'a lecture the two sides moved to different places',
      toc('intro', 'b', 'c', 'a', 'd', 'e', 'f'),
      toc('intro', 'b', 'c', 'd', 'e', 'f', 'a'),
      'it lists a twice',
    ],
    [
      'a lecture one side removed and the other moved',
      toc('intro', 'b', 'c', 'd', 'e', 'f'),
      toc('intro', 'b', 'c', 'd', 'e', 'f', 'a'),
      'it lists a, which one side removed or neither lists',
    ],
    [
      'the root one side changed to a lecture the other moved',
      toc('a', 'b', 'c', 'd', 'e', 'f'),
      toc('intro', 'b', 'c', 'd', 'e', 'f', 'a'),
      'it lists a twice',
    ],
    [
      'a lecture listed with and without its extension',
      toc('intro', 'a', 'new', 'b', 'c', 'd', 'e', 'f'),
      toc('intro', 'a', 'b', 'c', 'd', 'e', 'new.md', 'f'),
      'it lists new twice',
    ],
  ])('does not take %s', (_what, main, branch, why) => {
    expect(() => mergeTocs(FORK, main, branch)).toThrow(`merged line by line, ${why}`);
  });

  it('does not lose a lecture that was listed twice and each side listed once', () => {
    const fork = toc('intro', 'a', 'b', 'c', 'd', 'a');
    const [main, branch] = [toc('intro', 'b', 'c', 'd', 'a'), toc('intro', 'a', 'b', 'c', 'd')];
    expect(() => mergeTocs(fork, main, branch)).toThrow('it does not list a');
  });

  it('does not take a result that does not parse', () => {
    const options = 'options:\n  numbered: true\n';
    const main = FORK.replace('root: intro\n', `root: intro\n${options}`);
    expect(() => mergeTocs(FORK, main, FORK + options)).toThrow(
      'the merged file cannot be checked (_toc.yml is not valid YAML: duplicated mapping key'
    );
  });

  it('does not take a side that does not parse', () => {
    const main = toc('intro', 'a', '"new', 'b', 'c', 'd', 'e', 'f');
    expect(() => mergeTocs(FORK, main, `${FORK}- file: g\n`)).toThrow(
      "the default branch's file cannot be checked (_toc.yml is not valid YAML"
    );
  });

  // In each, the two sides move `a` to different places and git lists it twice.
  const moved = (head: string) =>
    [
      ['a', 'b', 'c', 'd', 'e', 'f'],
      ['b', 'c', 'a', 'd', 'e', 'f'],
      ['b', 'c', 'd', 'e', 'f', 'a'],
    ].map((files) => head + files.map((f) => `  - file: ${f}\n`).join('')) as [
      string,
      string,
      string,
    ];
  it.each([
    [
      'a format the reader does not know',
      'format: other\nroot: intro\nsubtrees:\n- entries:\n',
      "_toc.yml has format 'other'",
    ],
    [
      '`subtrees` and no format',
      'root: intro\nsubtrees:\n- entries:\n',
      '6 of its entries are where the reader does not look',
    ],
    [
      '`sections` directly under a part',
      'format: jb-book\nroot: intro\nparts:\n- caption: One\n  sections:\n',
      '6 of its entries are where the reader does not look',
    ],
  ])('does not take %s, where a lecture listed twice would go unseen', (_what, head, why) => {
    expect(() => mergeTocs(...moved(head))).toThrow(`cannot be checked (${why}`);
  });

  it('reads parts, nested sections, globs and links', () => {
    const book = (one: string, two: string) =>
      'format: jb-book\nroot: intro\nparts:\n' +
      `- caption: One\n  chapters:\n  - file: a\n    sections:\n    - file: b\n${one}    - glob: c/*\n` +
      `- caption: Two\n  chapters:\n  - url: https://example.org\n    title: A link\n  - file: d\n${two}`;
    const [main, branch] = [book('    - file: x\n', ''), book('', '  - file: y\n')];
    expect(mergeTocs(book('', ''), main, branch)).toBe(book('    - file: x\n', '  - file: y\n'));
  });

  // A `git` that is not there is in `action-rebase.test.ts`: Jest gives a test
  // its own `process.env`, so a `PATH` changed here never reaches the child.
  it('says so when git fails', () => {
    expect(() => mergeTocs(FORK, `${FORK}\0`, `x${FORK}`)).toThrow(
      /^git could not merge it \(.*binary/
    );
  });

  it('leaves no temporary file behind, merged or not', () => {
    const left = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('toc-merge-'));
    const before = left();
    mergeTocs(FORK, `${FORK}- file: g\n`, FORK);
    expect(() => mergeTocs(FORK, `${FORK}- file: g\n`, `${FORK}- file: h\n`)).toThrow();
    expect(left()).toEqual(before);
  });
});

/** The ToC of a PR rebuilt on a `main` that has moved since the PR opened (#259). */
describe('rebuildToc', () => {
  const rebuilt = (...args: Parameters<typeof rebuildToc>) => rebuildToc(...args).content;
  const small = (...files: string[]) => toc('intro', 'a', ...files, 'z');

  it("is the source's file when main's has not changed since the PR opened", () => {
    // Not even read: a layout the reader does not know is mirrored as before.
    const unknown = 'format: other\nroot: intro\n';
    expect(rebuilt(unknown, unknown, small('x'))).toBe(small('x'));
  });

  it('merges changes made at different places line by line', () => {
    const main = toc('intro', 'a', 'main_new', 'b', 'c', 'd', 'e', 'f');
    const source = toc('intro', 'a', 'b', 'c', 'd', 'e', 'pr_new', 'f');
    expect(rebuilt(FORK, main, source)).toBe(
      toc('intro', 'a', 'main_new', 'b', 'c', 'd', 'e', 'pr_new', 'f')
    );
  });

  // Every case below changes the same lines on both sides, which git leaves to a person.
  it.each([
    ['the older PR merged first', small('x'), small('x', 'y'), small('x', 'y')],
    ['the newer PR merged first', small('x', 'y'), small('x'), small('x', 'y')],
  ])('keeps two neighbouring new lectures when %s', (_when, main, source, want) => {
    expect(() => mergeTocs(small(), main, source)).toThrow('they changed the same lines');
    expect(rebuilt(small(), main, source)).toBe(want);
  });

  const ENDS = (...files: string[]) => toc('intro', 'a', ...files);
  it.each([
    ['deletes', ENDS(), ENDS('new')],
    ['renames', ENDS('moved'), ENDS('moved', 'new')],
    ['replaces with two', ENDS('x', 'y'), ENDS('x', 'y', 'new')],
  ])('keeps a lecture added beside one the PR %s', (_what, source, want) => {
    const main = ENDS('old', 'new');
    expect(() => mergeTocs(ENDS('old'), main, source)).toThrow('they changed the same lines');
    expect(rebuilt(ENDS('old'), main, source)).toBe(want);
  });

  it('puts an entry ahead of the next one when none before it is there', () => {
    const [fork, main, source] = [
      ['old', 'b'],
      ['new', 'b'],
      ['x', 'b'],
    ];
    const want = toc('intro', 'new', 'x', 'b');
    expect(rebuilt(toc('intro', ...fork), toc('intro', ...main), toc('intro', ...source))).toBe(
      want
    );
  });

  const book = (one: string, two: string) =>
    `format: jb-book\nroot: intro\nparts:\n- caption: 一\n  chapters:\n${one}` +
    `- caption: 二\n  chapters:\n${two}`;

  it("takes the source's file as it is when it has all of main's, a part it adds included", () => {
    const part = '- caption: New\n  chapters:\n  - file: y\n';
    const [fork, main] = ['', '  - file: x\n'].map((x) =>
      book('  - file: a\n', `  - file: b\n${x}`)
    );
    const source = main.replace('- file: x\n', '- file: x\n    title: X\n') + part;
    expect(() => mergeTocs(fork, main, source)).toThrow('they changed the same lines');
    expect(rebuilt(fork, main, source)).toBe(source);
  });

  it("keeps an entry in its own part, with its lines, at that file's indent", () => {
    const fork = book('    - file: a\n    - file: old\n', '    - file: b\n');
    const main = book('    - file: a\n    - file: new\n', '    - file: b\n');
    const source = book(
      '  - file: a\n  # said of x\n  - file: "x"  # why\n    title: 十\n\n    sections:\n    - file: x_1\n',
      '  - file: b\n'
    );
    expect(rebuilt(fork, main, source)).toBe(
      book(
        '    - file: a\n    - file: "x"  # why\n      title: 十\n\n      sections:\n      - file: x_1\n    - file: new\n',
        '    - file: b\n'
      )
    );
  });

  it('takes an entry out whether or not it is written with its extension', () => {
    const [fork, main] = [ENDS('old.md'), ENDS('old.md', 'new')];
    expect(rebuilt(fork, main, ENDS())).toBe(ENDS('new'));
  });

  // Source order: the PR that adds `q` merges first, then the one that deletes or renames it.
  describe('with a lecture main gained that this PR deletes or renames', () => {
    const FAR = ['b', 'c', 'd', 'e'];
    it.each([
      ['deletes', ENDS('b'), ENDS('q', 'b'), ENDS('b')],
      ['renames', ENDS('b'), ENDS('q', 'b'), ENDS('q2', 'b')],
      ['deletes far from its own', ENDS(...FAR), ENDS('q', ...FAR), ENDS(...FAR, 'mine')],
    ])('takes its entry out when the PR %s it', (_what, fork, main, source) => {
      expect(rebuilt(fork, main, source, ['q'])).toBe(source);
      // Not told, it cannot know: the entry looks like any other that `main` gained.
      expect(rebuilt(fork, main, source)).toContain('- file: q\n');
    });

    it("takes it out of main's file too, beside another that main gained", () => {
      const [main, source] = [ENDS('q', 'new', 'b'), ENDS('q2', 'b')];
      expect(rebuilt(ENDS('b'), main, source, ['q'])).toBe(ENDS('q2', 'new', 'b'));
    });

    it("keeps it when the source's file still lists it", () => {
      const main = ENDS('q', 'new', 'b');
      expect(rebuilt(ENDS('b'), main, ENDS('q', 'b'), ['q'])).toBe(main);
    });

    it('keeps one that only the source lists, as when a new lecture takes the old name', () => {
      const [main, source] = [ENDS('new', 'b'), ENDS('q', 'b')];
      expect(rebuilt(ENDS('b'), main, source, ['q'])).toBe(ENDS('q', 'new', 'b'));
    });
  });

  describe("with main's other changes beside a lecture this PR deletes", () => {
    const FAR = ['b', 'c', 'd', 'e'];
    const titled = (text: string) => text.replace('- file: e\n', '- file: e\n  title: E\n');
    const [fork, source] = [ENDS(...FAR), ENDS(...FAR)];

    it("keeps a title of main's", () => {
      expect(rebuilt(fork, titled(ENDS('q', ...FAR)), source, ['q'])).toBe(titled(source));
    });

    it("keeps this PR's title beside a lecture that main gained", () => {
      const main = ENDS('q', 'new', ...FAR);
      expect(rebuilt(fork, main, titled(source), ['q'])).toBe(titled(ENDS('new', ...FAR)));
    });

    it('leaves a lecture that main nested under it to a person', () => {
      const main = ENDS('q', ...FAR).replace(
        '- file: q\n',
        '- file: q\n  sections:\n  - file: n\n'
      );
      expect(() => rebuilt(fork, main, source, ['q'])).toThrow('it does not list n');
    });
  });

  describe('leaves a list with nothing in it to a person, since it does not build', () => {
    const parts = (...lists: string[][]) =>
      'format: jb-book\nroot: intro\nparts:\n' +
      lists
        .map(([caption, ...files]) => {
          const entries = files.map((f) => `  - file: ${f}\n`).join('');
          return `- caption: ${caption}\n  chapters:\n${entries}`;
        })
        .join('');
    it.each([
      [
        'the sections of a lecture',
        ENDS('b'),
        ENDS('b', 'new').replace('- file: a\n', '- file: a\n  sections:\n  - file: old\n'),
        ENDS('b'),
        ['old'],
      ],
      [
        'a part',
        parts(['One', 'a', 'b'], ['Two', 'last']),
        parts(['One', 'a', 'b', 'new'], ['Two', 'last']),
        parts(['One', 'a', 'b']),
        ['last'],
      ],
    ])('%s', (_what, fork, main, source, deleted) => {
      expect(() => rebuilt(fork, main, source, deleted)).toThrow(
        'it has a list with nothing in it'
      );
    });
  });

  it('says when only the entries were merged', () => {
    const [fork, main, source] = [ENDS('old'), ENDS('old', 'new'), ENDS()];
    expect(rebuildToc(fork, main, source).entriesOnly).toBe(true);
    expect(rebuildToc(fork, ENDS('new', 'old'), ENDS('old', 'x')).entriesOnly).toBe(false);
    expect(rebuildToc(fork, fork, source).entriesOnly).toBe(false);
  });

  it.each([
    [
      'an entry with no neighbour on main, as in a part the PR adds',
      book('  - file: a\n  - file: old\n', '  - file: b\n'),
      book('  - file: a\n  - file: new\n', '  - file: b\n'),
      book('  - file: a\n', '  - file: x\n'),
      "they changed the same lines, and x has no neighbour in the default branch's file to go beside",
    ],
    [
      'an entry that brings a lecture main has elsewhere',
      ENDS('old', 'b'),
      ENDS('new', 'b'),
      `${ENDS('x')}  sections:\n  - file: b\n`,
      'they changed the same lines, and merged entry by entry, it lists b twice',
    ],
    [
      'a removed entry with one nested under it that stays',
      `${ENDS('old')}  sections:\n  - file: b\n`,
      `${ENDS('new', 'old')}  sections:\n  - file: b\n`,
      ENDS('x', 'b'),
      'it does not list b',
    ],
    [
      'a root both sides changed',
      ENDS('b'),
      ENDS('b').replace('intro', 'main_root'),
      ENDS('b').replace('intro', 'pr_root'),
      'they changed the same lines, and pr_root is not a `- file:` entry',
    ],
    [
      'a layout the reader does not know',
      'format: other\nroot: intro\n',
      'format: other\nroot: main\n',
      'format: other\nroot: pr\n',
      "the default branch's file cannot be checked (_toc.yml has format 'other'",
    ],
  ])('leaves %s to a person', (_what, fork, main, source, why) => {
    expect(() => rebuilt(fork, main, source)).toThrow(why);
  });
});

it('entriesTakenAway names the lectures a PR deletes and the old path of each it renames', () => {
  const files = [
    { path: 'lectures/_toc.yml', type: 'toc' as const },
    { path: 'lectures/edited.md', type: 'markdown' as const },
    { path: 'lectures/gone.md', type: 'removed' as const },
    { path: 'lectures/sub/new.md', type: 'renamed' as const, previousPath: 'lectures/sub/old.md' },
    { path: 'lectures/other/_toc.yml', type: 'removed' as const },
  ];
  expect(entriesTakenAway(files, 'lectures/_toc.yml')).toEqual(['gone', 'sub/old']);
  expect(entriesTakenAway([{ path: 'gone.md', type: 'removed' }], '_toc.yml')).toEqual(['gone']);
});
