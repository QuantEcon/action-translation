/**
 * Merging a `_toc.yml` that `main` and a PR have both changed (#368).
 *
 * Two PRs that each add a lecture each add a line to the ToC, often at
 * different places. `git merge-file` merges the lines, as git would in a merge
 * by hand, and the result is checked as a ToC before it is used, since a merge
 * that is clean line by line can still list a lecture twice, when the two sides
 * moved it to different places. Anything but a clean merge that passes is for a
 * person, a `git` that cannot be run included.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { TOC_YML } from './lecture-set.js';

/** How many `file:`, `glob:` and `url:` values a parsed ToC holds, under any key. */
function countEntries(node: unknown): number {
  if (typeof node !== 'object' || node === null) return 0;
  return Object.entries(node).reduce(
    (count, [key, value]) =>
      count +
      (['file', 'glob', 'url'].includes(key) && typeof value === 'string'
        ? 1
        : countEntries(value)),
    0
  );
}

/**
 * What a ToC lists, its `root` included, without `.md`. Throws on a layout the
 * reader does not know, and on one it reads only in part (`sections:` directly
 * under a part, `subtrees:`), where an entry listed twice would go unseen.
 */
function listed(toc: string, whose: string): string[] {
  try {
    const entries = TOC_YML.entries(toc);
    const unread = countEntries(yaml.load(toc)) - (entries.length - 1);
    if (unread !== 0)
      throw new Error(`${unread} of its entries are where the reader does not look`);
    return entries.map(({ value }) => value.replace(/\.md$/, ''));
  } catch (error) {
    const why = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new Error(`${whose} cannot be checked (${why})`);
  }
}

/** `git merge-file` on the three texts. Throws, saying why, unless the merge is clean. */
function mergeLines(fork: string, main: string, branch: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-merge-'));
  try {
    const files = Object.entries({ branch, fork, main }).map(([name, text]) => {
      fs.writeFileSync(path.join(dir, name), text);
      return name;
    });
    const git = spawnSync('git', ['merge-file', '-p', ...files], { cwd: dir, encoding: 'utf8' });
    if (git.status === 0) return git.stdout;
    // The exit status counts the conflicts, up to 127. Above that it is an error.
    if (git.status !== null && git.status <= 127) throw new Error('they changed the same lines');
    throw new Error(`git could not merge it (${git.error?.message ?? git.stderr.trim()})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Merge a `_toc.yml` both sides changed. Throws, saying why, when a person has
 * to do it. The result must be a ToC the reader can read in full, and list once
 * each the entries both sides list and the ones either side added, and nothing
 * else. Where in the ToC an entry lands is git's choice, and is not checked.
 */
export function mergeTocs(fork: string, main: string, branch: string): string {
  const merged = mergeLines(fork, main, branch);

  const before = new Set(listed(fork, 'the file where the two parted'));
  const theirs = new Set(listed(main, "the default branch's file"));
  const ours = new Set(listed(branch, "this PR's file"));
  const got = listed(merged, 'the merged file');
  const wanted = new Set(
    [...theirs, ...ours].filter(
      (entry) => (theirs.has(entry) && ours.has(entry)) || !before.has(entry)
    )
  );
  const wrong = [
    ...got.filter((entry, i) => got.indexOf(entry) < i).map((entry) => `lists ${entry} twice`),
    ...got
      .filter((entry) => !wanted.has(entry))
      .map((entry) => `lists ${entry}, which one side removed or neither lists`),
    ...[...wanted].filter((entry) => !got.includes(entry)).map((entry) => `does not list ${entry}`),
  ];
  if (wrong.length > 0) throw new Error(`merged line by line, it ${wrong.join('; it ')}`);
  return merged;
}
