/** Merging a `_toc.yml` that `main` and a PR have both changed (#368). */

import * as fs from 'fs';
import * as os from 'os';
import { mergeTocs } from '../toc-merge.js';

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
