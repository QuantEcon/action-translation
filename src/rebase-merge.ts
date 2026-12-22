/**
 * Rebase mode's treatment of a sibling PR that conflicts with the merged one
 * on the bibliography alone (#368).
 *
 * Two sync PRs that each add citations both append to the edition's `.bib`, so
 * the second conflicts as soon as the first merges. Their metadata never says
 * so: it declares the lectures, and the bibliography is a companion of theirs.
 * Rebase mode compared declared files, found none in common, and left the
 * second PR in conflict, to be merged by hand after every merge.
 *
 * Such a sibling is not rebuilt. A rebuild runs its source change through the
 * section pipeline again, and takes from `main` whatever that change does not
 * touch: a reviewer's edit to the title, the intro or another section of an
 * updated lecture is lost, a corrected heading costs a model call and is lost
 * too, and so is any file on the branch that the metadata does not declare.
 * That is the price of a conflict in a lecture. For one in the bibliography it
 * is not worth paying, so `main` is merged into the branch, as a person would
 * do it: both sides' entries are kept, everything else on the branch stays as
 * it is, and no model is called.
 *
 * The merge is made file by file from the three trees (`main`, the branch, and
 * the commit where they parted) with the Git Data API: a file one side changed
 * is taken from that side. A `.bib` file both changed is merged by entry, and a
 * `_toc.yml` line by line, as git does (`toc-merge.ts`). Any other file both
 * changed, a lecture or a state file above all, is a conflict for a person, and
 * the branch stays where it was.
 */

import { mergeBibliographies } from './bibliography.js';
import {
  buildCommit,
  DEFAULT_RETRY,
  GitWriteLogger,
  GitWriteOctokit,
  RetryPolicy,
  TreeEntry,
  withRetry,
} from './git-commit.js';
import type { TranslationSyncMetadata } from './pr-creator.js';
import { mergeFailureComment, undeliveredLines, UndeliveredLecture } from './recovery-advice.js';
import { stateFileFor } from './sync-scope.js';
import { mergeTocs } from './toc-merge.js';

/** One file of a commit's tree, as GitHub lists it. */
export interface TreeFile {
  path: string;
  mode: string;
  type: string;
  sha: string;
}
type Tree = ReadonlyMap<string, TreeFile>;

/** The subset of Octokit this module calls, beside the commit's. */
export interface MergeOctokit extends GitWriteOctokit {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  paginate(endpoint: any, params: object): Promise<any[]>;
  rest: Omit<GitWriteOctokit['rest'], 'pulls'> & {
    git: {
      getRef(params: {
        owner: string;
        repo: string;
        ref: string;
      }): Promise<{ data: { object: { sha: string } } }>;
      getTree(params: {
        owner: string;
        repo: string;
        tree_sha: string;
        recursive: string;
      }): Promise<{ data: { tree: TreeFile[]; truncated?: boolean } }>;
      getBlob(params: {
        owner: string;
        repo: string;
        file_sha: string;
      }): Promise<{ data: { content: string } }>;
    };
    pulls: Omit<GitWriteOctokit['rest']['pulls'], 'get'> & {
      listFiles: unknown;
      get(params: {
        owner: string;
        repo: string;
        pull_number: number;
      }): Promise<{ data: { state: string; head: { ref: string } } }>;
    };
    repos: {
      compareCommitsWithBasehead(params: {
        owner: string;
        repo: string;
        basehead: string;
        per_page: number;
      }): Promise<{ data: { merge_base_commit: { sha: string } } }>;
    };
  };
}

export interface SiblingMergeParams {
  owner: string;
  repo: string;
  pullNumber: number;
  /** The sibling's head branch, without `refs/heads/`. */
  branch: string;
  /** The default branch's name. */
  baseBranch: string;
  /** The sibling's metadata, which has passed `validateSyncMetadata`. */
  metadata: TranslationSyncMetadata;
  docsFolder: string;
  /** The merge that started the rebase, and the files it changed. */
  mergedPrNumber: number;
  mergedFiles: ReadonlySet<string>;
}

/** A file of a PR's diff, as GitHub lists it. */
export interface ChangedFile {
  filename: string;
  status?: string;
  previous_filename?: string;
}

/** What the merge has read, for the comment on one that fails half way too. */
interface Seen {
  changed?: ChangedFile[];
  trees?: { fork: Tree; main: Tree };
}

/** The sibling was merged or closed after the run listed the open PRs. */
class NoLongerOpen extends Error {}

const isBibliography = (path: string): boolean => path.endsWith('.bib');
const isToc = (path: string): boolean => path.split('/').pop() === '_toc.yml';
/** The mode of a plain file: a link's text is a path, and is not merged. */
const PLAIN = '100644';
const short = (sha: string): string => sha.slice(0, 7);
const named = (paths: readonly string[]): string => paths.map((path) => `\`${path}\``).join(', ');

/**
 * What merging `main` into the branch takes from the branch, file by file.
 * Only a file the branch changed is looked at, so the rest is `main`'s.
 */
export function planBranchMerge(
  fork: Tree,
  main: Tree,
  branch: Tree
): { entries: TreeEntry[]; mergeable: string[]; conflicts: string[] } {
  const same = (a?: TreeFile, b?: TreeFile) => a?.sha === b?.sha && a?.mode === b?.mode;
  const entries: TreeEntry[] = [];
  const mergeable: string[] = [];
  const conflicts: string[] = [];
  for (const path of new Set([...fork.keys(), ...branch.keys()])) {
    const [before, theirs, ours] = [fork.get(path), main.get(path), branch.get(path)];
    if (same(ours, before) || same(ours, theirs)) continue;
    if (same(theirs, before)) {
      entries.push(
        ours
          ? { path, mode: ours.mode, type: ours.type, sha: ours.sha }
          : { path, mode: '100644', type: 'blob', sha: null }
      );
    } else if (
      (isBibliography(path) || isToc(path)) &&
      theirs?.mode === PLAIN &&
      ours?.mode === PLAIN
    ) {
      mergeable.push(path);
    } else {
      conflicts.push(path);
    }
  }
  return { entries, mergeable, conflicts };
}

/**
 * The lectures a PR's metadata declares and its diff does not change, so that
 * merging it does not deliver them. A sync can declare a lecture it refused
 * (#259), and the conflict `mergeMain` clears is then the only sign on the PR.
 *
 * Not named, as nothing of theirs is missing:
 * - a lecture whose state file the PR changes: it was synced, and came out as
 *   the edition has it;
 * - an entry with no `type`, from an engine that declared what it wrote;
 * - with the trees read, a lecture deleted from `main` since the PR parted from
 *   it, and a removal of one `main` does not have. A removal is named only when
 *   `main` is seen to have the lecture, since a sync also declared the removal
 *   of one the edition never had.
 *
 * A path the diff renames counts as changed under both names. A declared rename
 * is delivered by its new path.
 */
export function undeliveredLectures(
  declared: TranslationSyncMetadata['files'],
  changed: readonly ChangedFile[],
  docsFolder: string,
  trees?: { fork: ReadonlyMap<string, unknown>; main: ReadonlyMap<string, unknown> }
): UndeliveredLecture[] {
  const touched = new Set(changed.map((file) => file.filename));
  for (const { status, previous_filename: old } of changed) {
    if (status === 'renamed' && old) touched.add(old);
  }
  return declared.flatMap(({ path, type, previousPath }): UndeliveredLecture[] => {
    if (type === undefined || !path.endsWith('.md')) return [];
    if (touched.has(path) || touched.has(stateFileFor(path, docsFolder))) return [];
    const onMain = trees?.main.has(path);
    if (type === 'removed') return onMain ? [{ path, type, onMain }] : [];
    if (onMain === false && trees?.fork.has(path)) return [];
    return [{ path, type, previousPath, onMain }];
  });
}

/**
 * Merge the default branch into the sibling's, in one commit and one ref move.
 * The move is not forced, so a commit pushed to the branch meanwhile stops it.
 * Returns the files merged. With no bibliography in conflict (a person has
 * merged `main` already, say) nothing is written. Throws, with the branch where it was,
 * on a failed request, a conflict a person has to settle, or a PR `checkOpen`
 * refuses: it is asked last thing before the move.
 */
async function mergeMain(
  octokit: MergeOctokit,
  params: SiblingMergeParams,
  checkOpen: () => Promise<void>,
  seen: Seen,
  logger: GitWriteLogger,
  policy: RetryPolicy
): Promise<string[]> {
  const { owner, repo, branch, baseBranch } = params;
  const { git, repos } = octokit.rest;
  const read = <T>(what: string, call: () => Promise<{ data: T }>): Promise<T> =>
    withRetry(`reading ${what}`, call, logger, policy).then(({ data }) => data);
  const headOf = async (name: string) =>
    (await read(name, () => git.getRef({ owner, repo, ref: `heads/${name}` }))).object.sha;
  const treeOf = async (sha: string): Promise<Tree> => {
    const { tree, truncated } = await read(`the files at ${short(sha)}`, () =>
      git.getTree({ owner, repo, tree_sha: sha, recursive: '1' })
    );
    if (truncated) throw new Error(`GitHub did not list every file at ${short(sha)}`);
    return new Map(tree.filter((file) => file.type !== 'tree').map((file) => [file.path, file]));
  };
  const textOf = async (file: TreeFile | undefined): Promise<string> => {
    if (!file) return '';
    const blob = await read(file.path, () => git.getBlob({ owner, repo, file_sha: file.sha }));
    return Buffer.from(blob.content, 'base64').toString('utf8');
  };

  const mainSha = await headOf(baseBranch);
  const headSha = await headOf(branch);
  const { merge_base_commit: forked } = await read(`where ${branch} left ${baseBranch}`, () =>
    repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${mainSha}...${headSha}`,
      per_page: 1,
    })
  );

  const fork = await treeOf(forked.sha);
  const main = await treeOf(mainSha);
  seen.trees = { fork, main };
  const head = await treeOf(headSha);
  const { entries, mergeable, conflicts } = planBranchMerge(fork, main, head);
  if (![...mergeable, ...conflicts].some(isBibliography)) return [];
  if (conflicts.length > 0) {
    throw new Error(`${baseBranch} and this PR have both changed ${named(conflicts)}`);
  }
  const files = [];
  for (const path of mergeable) {
    const texts = [
      await textOf(fork.get(path)),
      await textOf(main.get(path)),
      await textOf(head.get(path)),
    ] as const;
    if (isToc(path)) {
      try {
        files.push({ path, content: mergeTocs(...texts) });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(`${baseBranch} and this PR have both changed \`${path}\`: ${why}`);
      }
      continue;
    }
    const merge = mergeBibliographies(...texts);
    if (merge.conflicts.length > 0) {
      throw new Error(
        `\`${path}\` cannot be merged entry by entry with ${baseBranch}'s; to be settled by ` +
          `hand: ${merge.conflicts.join(', ')}`
      );
    }
    files.push({ path, content: merge.merged });
  }

  const built = await buildCommit(
    octokit,
    {
      owner,
      repo,
      baseSha: mainSha,
      parents: [headSha, mainSha],
      files,
      entries,
      deletions: [],
      message:
        `Merge ${baseBranch} (${short(mainSha)}) into ${branch} after #${params.mergedPrNumber}\n\n` +
        `Both sides' changes are kept: ${mergeable.join(', ')}`,
    },
    logger,
    policy
  );
  if (built.unchanged) throw new Error(`${baseBranch} already holds everything this PR changes`);
  await checkOpen();
  await git.updateRef({ owner, repo, ref: `heads/${branch}`, sha: built.sha, force: false });
  return mergeable;
}

/**
 * Bring a sibling whose declared files the merged PR did not touch up to date
 * with it, when the two changed the same bibliography. Its files are read from
 * GitHub, since its metadata does not declare the bibliography, and a read that
 * fails is a failure, never taken for "nothing in common".
 *
 * 'merged' when the branch now holds `main`, 'failed' when it should and could
 * not; either way the PR has a comment. 'none' when there was nothing to merge,
 * which leaves the PR to its usual treatment. 'closed' when it was merged or
 * closed since the run listed the open PRs: a run can take minutes, and the
 * branch may be gone. A file other than a bibliography
 * that both changed, such as one pushed to the branch by hand, is only warned
 * about: rebase mode has no way to merge it, and GitHub may merge it cleanly.
 */
export async function mergeSharedBibliography(
  octokit: MergeOctokit,
  params: SiblingMergeParams,
  logger: GitWriteLogger & { error(message: string): void },
  policy: RetryPolicy = DEFAULT_RETRY
): Promise<'merged' | 'failed' | 'closed' | 'none'> {
  const { owner, repo, pullNumber, baseBranch, mergedPrNumber } = params;
  const comment = async (body: string): Promise<void> => {
    try {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: pullNumber, body });
    } catch {
      logger.warning(`Could not post a comment on PR #${pullNumber}`);
    }
  };

  const checkOpen = async (): Promise<void> => {
    const { data } = await withRetry(
      `reading PR #${pullNumber}`,
      () => octokit.rest.pulls.get({ owner, repo, pull_number: pullNumber }),
      logger,
      policy
    );
    if (data.state !== 'open') throw new NoLongerOpen();
    if (data.head.ref !== params.branch) {
      throw new Error(
        `its head branch was ${params.branch} when the run began and is now ${data.head.ref}, ` +
          'which a re-run of the workflow will use'
      );
    }
  };

  const seen: Seen = {};
  const undelivered = (): string[] => {
    if (!seen.changed) return [];
    const { metadata, docsFolder } = params;
    const lectures = undeliveredLectures(metadata.files, seen.changed, docsFolder, seen.trees);
    if (lectures.length === 0) return [];
    logger.warning(
      `PR #${pullNumber}: declares ${lectures.length} lecture(s) that its diff does not change, ` +
        `so merging it does not deliver them: ${lectures.map(({ path }) => path).join(', ')}`
    );
    return ['', ...undeliveredLines(lectures, metadata, baseBranch)];
  };

  let merged: string[];
  try {
    await checkOpen();
    const changed: ChangedFile[] = await withRetry(
      `listing the files of PR #${pullNumber}`,
      () =>
        octokit.paginate(octokit.rest.pulls.listFiles, {
          owner,
          repo,
          pull_number: pullNumber,
          per_page: 100,
        }),
      logger,
      policy
    );
    seen.changed = changed;
    const shared = changed.map((f) => f.filename).filter((path) => params.mergedFiles.has(path));
    if (!shared.some(isBibliography)) {
      if (shared.length > 0) {
        logger.warning(
          `PR #${pullNumber}: also changes ${shared.join(', ')}, which its metadata does not ` +
            `declare, so the rebase leaves it alone. If GitHub shows a conflict there, merge ` +
            `${baseBranch} into the branch by hand.`
        );
      }
      return 'none';
    }
    merged = await mergeMain(octokit, params, checkOpen, seen, logger, policy);
  } catch (error) {
    // A PR merged while the run was at work may have lost its branch, and a read
    // of it then fails: ask once more before calling that a failure.
    const closed =
      error instanceof NoLongerOpen ||
      (await checkOpen().then(
        () => false,
        (now) => now instanceof NoLongerOpen
      ));
    if (closed) {
      logger.info(`PR #${pullNumber}: merged or closed since the run began; left alone.`);
      return 'closed';
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`PR #${pullNumber}: could not merge ${baseBranch} into it — ${message}`);
    // A merge by hand clears the conflict as this one would have, so the PR is
    // told here too.
    const failure = mergeFailureComment({ mergedPrNumber, baseBranch, error: message });
    await comment([failure, ...undelivered()].join('\n'));
    return 'failed';
  }
  if (merged.length === 0) {
    logger.info(`PR #${pullNumber}: its bibliography does not conflict with ${baseBranch}.`);
    return 'none';
  }

  logger.info(
    `PR #${pullNumber}: merged ${baseBranch} into it, keeping both sides' changes to ` +
      `${merged.join(', ')}. No lecture was rebuilt.`
  );
  const tocs = merged.filter(isToc);
  const done =
    `♻️ **Merged \`${baseBranch}\` into this branch** after #${mergedPrNumber} was merged.\n\n` +
    `Both PRs change ${named(merged.filter(isBibliography))}. Both sides' entries are kept. ` +
    (tocs.length > 0
      ? `\`${baseBranch}\` and this PR had both changed ${named(tocs)} too; it now has the ` +
        'changes of both. '
      : '') +
    `The rest of what this PR ` +
    `changes is as it was, with no lecture rebuilt or translated, and \`${baseBranch}\`'s ` +
    'other changes since the branch last had it came in too.';
  await comment([done, ...undelivered()].join('\n'));
  return 'merged';
}
