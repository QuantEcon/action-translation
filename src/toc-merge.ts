/**
 * Merging a `_toc.yml` that `main` and a PR have both changed: when `main` is
 * merged into the PR (`mergeTocs`, #368), and when the PR is rebuilt on `main`
 * (`rebuildToc`, #259).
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
import type { TranslationSyncMetadata } from './pr-creator.js';
import { TOC_YML } from './lecture-set.js';
import { removeTocFileEntries, TOC_FILE_LINE_RE } from './sync-orchestrator.js';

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

/** Whether a parsed ToC has a list with nothing in it, which does not build. */
function hasEmptyList(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  return Object.entries(node).some(
    ([key, value]) =>
      (['parts', 'chapters', 'sections'].includes(key) && !(value as unknown[] | null)?.length) ||
      hasEmptyList(value)
  );
}

/** A ToC without these entries, and without what is nested under them. */
const without = (toc: string, entries: string[]): string =>
  removeTocFileEntries(toc, new Set(entries.flatMap((entry) => [entry, `${entry}.md`])));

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
 * What a merge should list: what both sides list, and what either added. An
 * entry of `deleted` that only `main` lists is not wanted, whoever added it.
 */
function wantedEntries(
  before: string[],
  theirs: string[],
  ours: string[],
  deleted: readonly string[]
): Set<string> {
  const [had, main, branch] = [new Set(before), new Set(theirs), new Set(ours)];
  return new Set(
    [...main, ...branch].filter(
      (entry) =>
        (main.has(entry) && branch.has(entry)) ||
        (!had.has(entry) && (branch.has(entry) || !deleted.includes(entry)))
    )
  );
}

/** How a list of entries differs from the wanted ones, each listed once. */
function faults(got: string[], wanted: ReadonlySet<string>): string[] {
  return [
    ...got.filter((entry, i) => got.indexOf(entry) < i).map((entry) => `lists ${entry} twice`),
    ...got
      .filter((entry) => !wanted.has(entry))
      .map((entry) => `lists ${entry}, which one side removed or neither lists`),
    ...[...wanted].filter((entry) => !got.includes(entry)).map((entry) => `does not list ${entry}`),
  ];
}

/** What is wrong with a merged file: how its entries differ, and a list left empty. */
function mergeFaults(merged: string, wanted: ReadonlySet<string>): string[] {
  const wrong = faults(listed(merged, 'the merged file'), wanted);
  return hasEmptyList(yaml.load(merged)) ? [...wrong, 'has a list with nothing in it'] : wrong;
}

const FORK = 'the file where the two parted';
const MAIN = "the default branch's file";

/**
 * Merge a `_toc.yml` both sides changed. Throws, saying why, when a person has
 * to do it. The result must be a ToC the reader can read in full, and list once
 * each the entries both sides list and the ones either side added, and nothing
 * else, with no list left empty. Where in the ToC an entry lands is git's choice, and is not checked.
 */
export function mergeTocs(fork: string, main: string, branch: string): string {
  const merged = mergeLines(fork, main, branch);
  const wanted = wantedEntries(
    listed(fork, FORK),
    listed(main, MAIN),
    listed(branch, "this PR's file"),
    []
  );
  return checked(merged, wanted);
}

/** The line merge, when it is what it should be. */
function checked(merged: string, wanted: ReadonlySet<string>): string {
  const wrong = mergeFaults(merged, wanted);
  if (wrong.length > 0) throw new Error(`merged line by line, it ${wrong.join('; it ')}`);
  return merged;
}

/** A `- file:` entry in a ToC's lines: its own line, and those indented under it. */
interface EntryLines {
  start: number;
  /** The line after its last, blank lines left out. */
  end: number;
  indent: number;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
/** Blank lines and comments belong to no entry. */
const isFiller = (line: string): boolean => /^\s*(#|$)/.test(line);

/** The entry a `- file:` line names, without `.md`, or undefined for another line. */
function entryOn(line: string): string | undefined {
  const match = TOC_FILE_LINE_RE.exec(line);
  return (match?.[2] ?? match?.[3] ?? match?.[4])?.replace(/\.md$/, '');
}

function linesOf(lines: readonly string[], entry: string): EntryLines | undefined {
  const start = lines.findIndex((line) => entryOn(line) === entry);
  if (start < 0) return undefined;
  const indent = indentOf(lines[start]);
  let end = start + 1;
  for (let i = end; i < lines.length; i++) {
    if (isFiller(lines[i])) continue;
    if (indentOf(lines[i]) <= indent) break;
    end = i + 1;
  }
  return { start, end, indent };
}

/** The entries before (`-1`) or after (`1`) this one in its own list, nearest first. */
function neighbours(lines: readonly string[], at: EntryLines, step: -1 | 1): string[] {
  const found: string[] = [];
  for (let i = step < 0 ? at.start - 1 : at.end; i >= 0 && i < lines.length; i += step) {
    if (isFiller(lines[i]) || indentOf(lines[i]) > at.indent) continue;
    // The line that opens the list, or the one after it, can be at the same indent.
    if (indentOf(lines[i]) < at.indent || !lines[i].trimStart().startsWith('- ')) break;
    const entry = entryOn(lines[i]);
    if (entry !== undefined) found.push(entry);
  }
  return found;
}

/**
 * Put an entry of `from` into `into`, beside the nearest entry of its own list
 * that `into` has too: after the one before it or, with none before, ahead of
 * the one after. Returns undefined when there is no such entry.
 */
function insertEntry(into: string[], from: readonly string[], entry: string): string[] | undefined {
  const at = linesOf(from, entry);
  if (!at) return undefined;
  for (const step of [-1, 1] as const) {
    for (const neighbour of neighbours(from, at, step)) {
      const beside = linesOf(into, neighbour);
      if (!beside) continue;
      const block = from
        .slice(at.start, at.end)
        // A blank line, or a comment further out than the entry, stays as it is.
        .map((line) =>
          line.trim() === '' || indentOf(line) < at.indent
            ? line
            : ' '.repeat(beside.indent) + line.slice(at.indent)
        );
      const where = step < 0 ? beside.end : beside.start;
      return [...into.slice(0, where), ...block, ...into.slice(where)];
    }
  }
  return undefined;
}

/**
 * The entries of the ToC at `tocPath` whose file a PR takes away: the lectures
 * it deletes, and the old path of each it renames.
 */
export function entriesTakenAway(
  files: TranslationSyncMetadata['files'],
  tocPath: string
): string[] {
  return files.flatMap(({ path: file, type, previousPath }) => {
    const gone = type === 'removed' ? file : type === 'renamed' ? previousPath : undefined;
    if (!gone?.endsWith('.md')) return [];
    return [path.posix.relative(path.posix.dirname(tocPath), gone).replace(/\.md$/, '')];
  });
}

/**
 * The `_toc.yml` of a PR rebuilt on `main` (#259). A rebuild takes the source's
 * file at the PR's own commit, which lacks what `main` has gained since the PR
 * opened: written as it is, it takes the lectures of a PR merged meanwhile out
 * of the book. So it is merged with `main`'s, from the edition's file when the
 * PR opened (`fork`). `source` has the edition's captions already. `deleted` is
 * what `entriesTakenAway` gives: a lecture `main` gained that this PR deletes or
 * renames goes, unless the source's file still lists it.
 *
 * In order, the first that lists what the merge should:
 * 1. the merge line by line, as `mergeTocs` makes it, with what goes for
 *    `deleted` taken out of `main`'s first, so that its other changes stay;
 * 2. the source's file, when the two changed the same lines and it has all of
 *    `main`'s too: PRs merged in source order that add neighbouring lectures;
 * 3. `main`'s file, with the entries this PR removes taken out and those it adds
 *    put beside their neighbours. For PRs merged out of source order that is
 *    often `main`'s file as it is. Only entries are merged then (`entriesOnly`):
 *    a title or a move in the PR's change is not.
 *
 * Throws, saying why, when none does: a person merges it then.
 */
export function rebuildToc(
  fork: string,
  main: string,
  source: string,
  deleted: readonly string[] = []
): { content: string; entriesOnly: boolean } {
  const whole = (content: string) => ({ content, entriesOnly: false });
  if (main === fork) return whole(source);
  const [theirs, before] = [listed(main, MAIN), listed(fork, FORK)];
  const ours = listed(source, "the source's file");
  const wanted = wantedEntries(before, theirs, ours, deleted);
  const removed = theirs.filter((entry) => !wanted.has(entry));
  let why: string;
  try {
    const gained = removed.filter((entry) => !before.includes(entry));
    return whole(checked(mergeLines(fork, without(main, gained), source), wanted));
  } catch (error) {
    why = error instanceof Error ? error.message : String(error);
  }
  if (faults(ours, wanted).length === 0) return whole(source);

  let lines: string[] | undefined = without(main, removed).split('\n');
  for (const entry of ours) {
    // An entry put in brings the ones nested under it.
    if (!wanted.has(entry) || theirs.includes(entry) || linesOf(lines, entry)) continue;
    const from = source.split('\n');
    // The root, a `glob:` or a `url:`, or a `file:` that is not on its entry's first line.
    if (!linesOf(from, entry)) throw new Error(`${why}, and ${entry} is not a \`- file:\` entry`);
    lines = insertEntry(lines, from, entry);
    if (!lines) throw new Error(`${why}, and ${entry} has no neighbour in ${MAIN} to go beside`);
  }
  const edited = lines.join('\n');
  const wrong = mergeFaults(edited, wanted);
  if (wrong.length > 0)
    throw new Error(`${why}, and merged entry by entry, it ${wrong.join('; it ')}`);
  return { content: edited, entriesOnly: true };
}
