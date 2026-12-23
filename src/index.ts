import * as core from '@actions/core';
import * as github from '@actions/github';
import {
  getMode,
  getInputs,
  getRebaseInputs,
  validatePREvent,
  RESYNC_COMMAND,
  mergedIntoDefaultBranch,
} from './inputs.js';
import {
  SyncOrchestrator,
  isNewToEdition,
  classifyChangedFiles,
  findRenamesOut,
  isDocsMarkdownPath,
  loadGlossary,
  FileToSync,
  StateGenerationConfig,
  SyncProcessingResult,
} from './sync-orchestrator.js';
import {
  createTranslationPR,
  PrCreatorConfig,
  SourcePrInfo,
  parseTranslationSyncMetadata,
  TranslationSyncMetadata,
  validateSyncMetadata,
  namesAnotherSource,
} from './pr-creator.js';
import { RebaseCache } from './types.js';
import { BibliographySources, BibFile, parseBibtexBibfiles } from './bibliography.js';
import { isOwnTranslationPull, isTranslationBranch, PullHeadRef } from './branch-naming.js';
import { FAILURE_ISSUE_LABEL } from './contracts.js';
import { refreshStaleBranch } from './rebase-siblings.js';
import { writeRebasedBranch } from './git-commit.js';
import { mergeSharedBibliography } from './rebase-merge.js';
import { mergeTargetCaptions } from './toc-captions.js';
import { entriesTakenAway, rebuildToc } from './toc-merge.js';
import {
  AddedLecture,
  DeletedLecture,
  planRebaseRead,
  RebaseReadError,
  RebaseReads,
} from './rebase-plan.js';
import { stateFileRelativePath } from './cli/translate-state.js';
import {
  applySyncScope,
  buildScopeSummary,
  nothingToSync,
  refuseUnreadLectures,
  ScopedFiles,
  stateFileFor,
  writeJobSummary,
} from './sync-scope.js';
import {
  findLectureSetGaps,
  formatLectureSetSummary,
  LectureSetReport,
  placeOnLectureSet,
} from './sync-lecture-set.js';
import {
  checkSyncPremise,
  githubPremiseReader,
  StateReads,
  takesUpdateMode,
} from './sync-premise.js';
import {
  computeDelivery,
  declaredFiles,
  explainedFiles,
  failedFiles,
  filesDropped,
  heldBackBy,
  NOT_DELIVERED_REASONS,
  NOTHING_TO_CHANGE_REASONS,
  NotDelivered,
  renamedTocEntries,
  runFileOf,
  runFilesOf,
} from './sync-delivery.js';
import {
  buildFailureIssueBody,
  failureIssueTitle,
  FailureIssueInput,
  FailedRead,
  invalidMetadataComment,
  isResyncPull,
  rebaseFailureComment,
  resyncNotRebuiltComment,
  UnreadState,
} from './recovery-advice.js';
import { runReview } from './action/review.js';
import { coreLogger } from './action/core-logger.js';
import { getBuiltInGlossaryDir } from './runtime-paths.js';
import { formatUsage, isRecognizedModel } from './models.js';

/**
 * Main entry point for the GitHub Action
 * Routes to sync or review mode based on 'mode' input
 */
async function run(): Promise<void> {
  try {
    const mode = getMode();
    core.info(`🚀 Running in ${mode.toUpperCase()} mode`);

    if (mode === 'sync') {
      await runSync();
    } else if (mode === 'rebase') {
      await runRebase();
    } else {
      await runReview(getBuiltInGlossaryDir());
    }
  } catch (error) {
    // The stack is the only pointer into a 2.9 MB bundle — without it every
    // terminal failure reads as its message alone (#160). The run.cjs shim
    // enables source maps, so these frames decode to src/ locations.
    if (error instanceof Error && error.stack) {
      core.error(error.stack);
    }
    core.setFailed(`Action failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// =============================================================================
// REBASE MODE
// =============================================================================

/**
 * Run the REBASE mode - update conflicted translation sync PRs
 *
 * Triggered in the TARGET repo when a translation-sync PR is merged.
 * Finds other open translation-sync PRs, checks for conflicts, and
 * re-generates them against the updated main branch.
 *
 * Workflow:
 * 1. Validate this is a merged translation-sync PR
 * 2. List other open translation-sync PRs
 * 3. For each conflicted PR, parse metadata and re-run the sync pipeline
 * 4. Force-push the result to the existing PR branch
 * 5. Post a comment explaining the rebase
 *
 * A PR that conflicts on the bibliography alone gets `main` merged into its
 * branch instead of steps 3 and 4 (#368, rebase-merge.ts).
 */
async function runRebase(): Promise<void> {
  core.info('Getting rebase mode inputs...');
  const inputs = getRebaseInputs();

  // Validate this is a merged PR event
  const { eventName, payload } = github.context;
  if (
    eventName !== 'pull_request' ||
    payload.action !== 'closed' ||
    !payload.pull_request?.merged
  ) {
    core.info('Rebase mode requires a merged pull_request event. Exiting.');
    return;
  }

  const mergedPrNumber = payload.pull_request.number;
  const mergedBranch = payload.pull_request.head?.ref || '';

  // Only run when a translation PR is merged — sync or resync. Using the shared
  // predicate matters here: the workflow template fires for both prefixes, so a
  // narrower check would enter this function on a resync merge and return before
  // rebasing anything, which is a silent no-op rather than a visible failure.
  if (!isTranslationBranch(mergedBranch)) {
    core.info(
      `Merged PR #${mergedPrNumber} is not a translation PR (branch: ${mergedBranch}). Exiting.`
    );
    return;
  }

  core.info(
    `♻️ Translation PR #${mergedPrNumber} was merged. Checking for conflicted sibling PRs...`
  );
  if (inputs.sourceRepo === '') {
    // Optional until the editions' workflows name it (#495).
    core.warning(
      'The rebase workflow names no source-repo, so a PR whose metadata names another ' +
        "source repository is rebuilt from that repository's English. Add " +
        "`source-repo: '<owner>/<repo>'`, the edition's source repository, under the " +
        "workflow's `with:` (QuantEcon/action-translation#495)."
    );
  }

  const octokit = github.getOctokit(inputs.githubToken);
  const { owner, repo } = github.context.repo;

  // Find files touched by the merged PR (paginate — PRs can touch >30 files)
  const mergedPrFiles = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: mergedPrNumber,
    per_page: 100,
  });
  const mergedFilePaths = new Set<string>(
    mergedPrFiles.map((f: { filename: string }) => f.filename)
  );

  // List all open PRs in this repo (paginate — sibling PRs beyond 100 must still rebase)
  const openPRs = await octokit.paginate(octokit.rest.pulls.list, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  // Filter to translation PRs this tool created — both the Action's sync branches
  // and the CLI's `resync/*` branches. Matching only the former left resync waves
  // permanently unrebased (issue #115). A branch name is not enough: only a PR whose
  // head branch is in this repository, and that targets its default branch, is acted
  // on, since anyone can open a PR from a fork with a translation-like branch name
  // and a metadata block of their choosing (see `isOwnTranslationPull`).
  const repoFullName = `${owner}/${repo}`;
  const defaultBranch: string =
    payload.repository?.default_branch ??
    (await octokit.rest.repos.get({ owner, repo })).data.default_branch;
  const translationNamed = openPRs.filter(
    (pr: PullHeadRef & { number: number }) =>
      isTranslationBranch(pr.head?.ref ?? '') && pr.number !== mergedPrNumber
  );
  const siblingPRs = translationNamed.filter((pr: PullHeadRef) =>
    isOwnTranslationPull(pr, repoFullName, defaultBranch)
  );
  const ignoredPRs = translationNamed.filter(
    (pr: PullHeadRef) => !isOwnTranslationPull(pr, repoFullName, defaultBranch)
  );
  if (ignoredPRs.length > 0) {
    const why = (pr: PullHeadRef) => {
      const headRepo = pr.head?.repo?.full_name;
      if (!headRepo) return 'head in a deleted repository';
      if (headRepo.toLowerCase() !== repoFullName.toLowerCase()) return `head in ${headRepo}`;
      return `targets ${pr.base?.ref ?? 'no branch'}, not ${defaultBranch}`;
    };
    core.warning(
      `Ignoring ${ignoredPRs.length} open PR(s) on a translation branch name that are not ` +
        `${repoFullName}'s own translation PRs: ` +
        ignoredPRs
          .map((pr: PullHeadRef & { number: number }) => `#${pr.number} (${why(pr)})`)
          .join(', ') +
        `. Rebase acts only on PRs from branches in this repository that target ${defaultBranch}.`
    );
  }

  if (siblingPRs.length === 0) {
    core.info('No other open translation PRs found. Nothing to rebase.');
    return;
  }

  core.info(`Found ${siblingPRs.length} open translation PR(s). Checking for file overlaps...`);

  let rebasedCount = 0;
  let refreshedCount = 0;
  let mergedCount = 0;
  let closedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  for (const pr of siblingPRs) {
    // Read again by the failure comment below, which names the PR's source PR
    // and its overlapping lectures.
    let metadata: TranslationSyncMetadata | undefined;
    let overlapping: string[] = [];
    try {
      // Parse metadata from PR body
      metadata = parseTranslationSyncMetadata(pr.body || '');
      if (!metadata) {
        core.info(
          `PR #${pr.number}: No translation-sync metadata found — skipping (pre-metadata PR).`
        );
        skippedCount++;
        continue;
      }

      // Nothing in the block is used, not even its paths for the overlap check,
      // until it passes: a model, a source or a path the action would never write
      // fails this PR's rebase before any fetch, model call or commit.
      // The source check guards the rebuild, which reads the English of the
      // block's source. A `translate forward` PR is never rebuilt (below), and
      // its block names whatever origin the CLI's clone had, a fork or an old
      // name among them, so its source is not checked (#495).
      const checkedSource = isResyncPull(metadata, pr.head.ref) ? '' : inputs.sourceRepo;
      const problems = validateSyncMetadata(metadata, inputs.docsFolder, checkedSource);
      if (problems.length === 0 && !isRecognizedModel(metadata.claudeModel)) {
        // As sync and `translate forward` do: a newer model is used, with a warning.
        core.warning(
          `PR #${pr.number}: unrecognised Claude model '${metadata.claudeModel}' in its metadata; ` +
            "it is used, as the PR's writer used it, but check it is correct."
        );
      }
      if (problems.length > 0) {
        const workflowSource = namesAnotherSource(metadata.sourceRepo, checkedSource)
          ? checkedSource
          : undefined;
        // The failure comment below builds its advice from the metadata, so this
        // PR gets one of its own.
        metadata = undefined;
        core.error(
          `PR #${pr.number}: its translation-sync metadata fails validation — ${problems.join('; ')}`
        );
        errorCount++;
        try {
          await octokit.rest.issues.createComment({
            owner,
            repo,
            issue_number: pr.number,
            body: invalidMetadataComment(mergedPrNumber, problems, workflowSource),
          });
        } catch {
          core.warning(`Could not post invalid-metadata comment on PR #${pr.number}`);
        }
        continue;
      }

      // Check file overlap
      const prFilePaths = metadata.files.map((f) => f.path);
      overlapping = prFilePaths.filter((p) => mergedFilePaths.has(p));
      if (overlapping.length === 0) {
        // The bibliography is never declared, so two PRs that conflict on it alone
        // do not overlap here (#368). `main` is merged into the sibling instead of
        // the sibling being rebuilt, which would undo reviewers' edits to its
        // lectures. A `translate forward` PR is left to its usual treatment.
        if (!isResyncPull(metadata, pr.head.ref)) {
          const outcome = await mergeSharedBibliography(
            octokit,
            {
              owner,
              repo,
              pullNumber: pr.number,
              branch: pr.head.ref,
              baseBranch: defaultBranch,
              metadata,
              docsFolder: inputs.docsFolder,
              mergedPrNumber,
              mergedFiles: mergedFilePaths,
            },
            coreLogger
          );
          if (outcome === 'merged') mergedCount++;
          if (outcome === 'failed') errorCount++;
          if (outcome === 'closed') skippedCount++;
          if (outcome !== 'none') continue;
        }

        // No overlap means no merge conflict, so there is nothing to re-translate. The
        // branch is still behind the new base though, and its checks are now stale —
        // which is the whole complaint in #115 for a `forward` wave, where every PR
        // touches a different lecture and so no two siblings ever overlap.
        if (!inputs.rebaseStaleSiblings) {
          core.info(`PR #${pr.number}: No file overlap with merged PR — skipping.`);
          skippedCount++;
          continue;
        }

        // Errors are handled here rather than by the outer catch: its comment advises
        // resolving conflicts or re-running the resync, which is wrong for a refresh —
        // nothing was translated and there is no conflict-resolution step to redo.
        try {
          const refreshed = await refreshStaleBranch(octokit, owner, repo, pr.number);
          if (refreshed) {
            core.info(`PR #${pr.number}: No overlap — refreshed against the new base.`);
            refreshedCount++;
          } else {
            core.info(`PR #${pr.number}: No overlap and already up to date — skipping.`);
            skippedCount++;
          }
        } catch (refreshError) {
          const msg = refreshError instanceof Error ? refreshError.message : String(refreshError);
          core.error(`PR #${pr.number}: Branch refresh failed — ${msg}`);
          errorCount++;
          try {
            await octokit.rest.issues.createComment({
              owner,
              repo,
              issue_number: pr.number,
              body: `⚠️ **Automatic branch refresh failed** after #${mergedPrNumber} was merged.\n\nError: ${msg}\n\nNo content was changed — this PR's branch is simply still behind \`main\`. Use the **Update branch** button on this PR, or merge \`main\` into the branch manually.`,
            });
          } catch {
            core.warning(`Could not post refresh-failure comment on PR #${pr.number}`);
          }
        }
        continue;
      }

      if (isResyncPull(metadata, pr.head.ref)) {
        // A `translate forward` PR is a whole lecture regenerated, with no
        // source change to run through the section pipeline again: rebuilding
        // it there would replace its text and move its branch (#169 F19). Its
        // branch stays where it is, and the run fails so the conflict is seen.
        core.error(
          `PR #${pr.number}: a \`translate forward\` PR that overlaps the merged PR ` +
            `(${overlapping.join(', ')}) — not rebuilt; its branch was left as it was.`
        );
        errorCount++;
        try {
          await octokit.rest.issues.createComment({
            owner,
            repo,
            issue_number: pr.number,
            body: resyncNotRebuiltComment({
              mergedPrNumber,
              overlapping,
              docsFolder: inputs.docsFolder,
            }),
          });
        } catch {
          core.warning(`Could not post the not-rebased comment on PR #${pr.number}`);
        }
        continue;
      }

      core.info(`PR #${pr.number}: ${overlapping.length} overlapping file(s) — rebasing...`);

      // Re-run the sync pipeline for this PR
      const outcome = await rebaseSinglePR(octokit, pr, metadata, inputs, mergedPrNumber);
      if (outcome === 'skipped') {
        // Nothing was translated or pushed — a "rebased" comment here would
        // claim work that never happened.
        skippedCount++;
        continue;
      }
      if (outcome === 'closed') {
        // Its rebuilt content is already on main: writeRebasedBranch said so
        // on the PR and closed it, leaving the branch as it was (#280).
        closedCount++;
        continue;
      }
      rebasedCount++;

      // Post a comment on the rebased PR
      await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number: pr.number,
        body: `♻️ **Automatically rebased** after #${mergedPrNumber} was merged.\n\nOverlapping files: ${overlapping.map((f) => `\`${f}\``).join(', ')}\n\nThe translation content is preserved; only unchanged sections were updated to match the current \`main\` branch. Please re-review if needed.`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      core.error(`PR #${pr.number}: Rebase failed — ${msg}`);
      errorCount++;

      // Post an error comment so the PR author knows
      try {
        await octokit.rest.issues.createComment({
          owner,
          repo,
          issue_number: pr.number,
          // Built in recovery-advice.ts (#281): the CLI route, and a resync
          // of the source PR only for a sync PR, under #276's precondition.
          body: rebaseFailureComment({
            mergedPrNumber,
            error: msg,
            metadata,
            overlapping,
            docsFolder: inputs.docsFolder,
            deletedSinceOpened:
              error instanceof RebaseReadError ? error.deletedSinceOpened : undefined,
            addedOnMainSinceOpened:
              error instanceof RebaseReadError ? error.addedOnMainSinceOpened : undefined,
            unreadStates: error instanceof RebaseReadError ? error.unreadStates : undefined,
            failedReads: error instanceof RebaseReadError ? error.failedReads : undefined,
            heldBack: error instanceof RebaseReadError ? error.heldBack : undefined,
            tocConflicts: error instanceof RebaseReadError ? error.tocConflicts : undefined,
            otherErrors: error instanceof RebaseReadError ? error.otherErrors : undefined,
          }),
        });
      } catch {
        core.warning(`Could not post error comment on PR #${pr.number}`);
      }
    }
  }

  const refreshedNote = inputs.rebaseStaleSiblings ? `, ${refreshedCount} refreshed` : '';
  const mergedNote = mergedCount > 0 ? `, ${mergedCount} merged with ${defaultBranch}` : '';
  const closedNote = closedCount > 0 ? `, ${closedCount} closed (nothing left to carry)` : '';
  const summary = `♻️ Rebase complete: ${rebasedCount} rebased${mergedNote}${refreshedNote}${closedNote}, ${skippedCount} skipped, ${errorCount} errors.`;
  if (errorCount > 0) {
    // A rebase run that failed PRs must fail the workflow — every error above
    // was caught per-PR, so without this the run reports green (#160/F37).
    core.setFailed(summary);
  } else {
    core.info(summary);
  }
}

/**
 * Re-run the sync pipeline for a single translation PR and move its branch to
 * the result: one commit on the default branch, pinned when this PR's rebase
 * began, written by `writeRebasedBranch` (#280).
 *
 * Returns 'rebased' when the branch moved; 'closed' when the rebuilt content
 * was already on the default branch, so the PR was closed with a comment and
 * its branch left alone; 'skipped' when there was nothing to do. Throws, with
 * the branch where it was, when a content fetch or the translation failed
 * (#165, #160/F37: committing only the files that succeeded would drop the
 * others' translations while reporting success), when a lecture's translation
 * on `main` does not start from this PR's English (#276, #287), or when the
 * commit could not be built; and throws after the move when the PR did not
 * stay open.
 */
async function rebaseSinglePR(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pr: any,
  metadata: TranslationSyncMetadata,
  inputs: ReturnType<typeof getRebaseInputs>,
  mergedPrNumber: number
): Promise<'rebased' | 'skipped' | 'closed'> {
  const { owner, repo } = github.context.repo;
  const [sourceOwner, sourceRepoName] = metadata.sourceRepo.split('/');
  const sourceCommitSha = metadata.sourceCommitSha;

  // Pin the default branch once, before any read (#280). Every target read
  // below is made at this SHA, and the rebased commit's only parent is it. A
  // merge that lands while this PR is being rebuilt then leaves the branch
  // behind main, a visible conflict that the merge's own queued run repairs,
  // instead of a commit built from pre-merge content that silently reverts it.
  const { data: repoData } = await octokit.rest.repos.get({ owner, repo });
  const baseBranch: string = repoData.default_branch;
  const { data: baseRef } = await octokit.rest.git.getRef({
    owner,
    repo,
    ref: `heads/${baseBranch}`,
  });
  const baseSha: string = baseRef.object.sha;
  core.info(`PR #${pr.number}: rebasing onto ${baseBranch} at ${baseSha.slice(0, 7)}`);

  // Fetch content for each file and build FileToSync array
  const filesToSync: FileToSync[] = [];
  const fetchErrors: string[] = [];
  // Lectures carried unchanged from the PR's branch (#351), and lectures a PR
  // merged since this one opened deleted (#389).
  const carried: Array<{ path: string; content: string }> = [];
  const deletedSinceOpened: DeletedLecture[] = [];
  // Lectures this PR adds that a PR merged since it opened added first (#467).
  const addedOnMainSinceOpened: AddedLecture[] = [];
  // Reads the plan needed that failed, for the re-run advice (#467).
  const failedReads: FailedRead[] = [];
  // Each `_toc.yml` that could not be merged with `main`'s (#259).
  const tocConflicts: string[] = [];
  // Each lecture's read at the PR's baseline, by the path read, for the cache.
  const baselineReads = new Map<string, EditionRead>();

  /**
   * A file this PR's metadata says it carries, read from the source at the
   * PR's source commit. Any answer but the file stops the rebase before the
   * branch moves: skipping it would rebuild the PR without that file and
   * report it rebased. A failed read gets the re-run advice; a 404 does not,
   * since the metadata then names a file the source commit lacks.
   */
  const readSourceAtCommit = async (path: string): Promise<string> => {
    const read = await readEditionFile(octokit, sourceOwner, sourceRepoName, path, sourceCommitSha);
    if (read.status === 'found') return read.content;
    const name = `${path} from ${sourceOwner}/${sourceRepoName} at ${sourceCommitSha.slice(0, 7)}`;
    if (read.status === 'missing') {
      throw new Error(
        `${name} answered "not found", though this PR's metadata says it carries that file. ` +
          'Either the source commit lacks it, or the commit or the source repository cannot ' +
          'be read with this token. The PR was not rebuilt without the file'
      );
    }
    failedReads.push({ file: path, read: name, status: read.message });
    throw new Error(`Could not read ${name} (${read.message})`);
  };

  for (const file of metadata.files) {
    // Determine file type from metadata (default to 'markdown' for backward compat)
    const fileType = file.type || 'markdown';

    try {
      if (fileType === 'removed') {
        // Removed files: just need the existing target SHA for deletion. Only
        // a 404 means main no longer has the file (#396): any other answer
        // throws, and the rebase stops before the branch moves, where taking
        // it as gone would drop the deletion from the PR.
        let existingFileSha: string | undefined;
        try {
          const result = await fetchFileContent(octokit, owner, repo, file.path, baseSha);
          existingFileSha = result.sha;
        } catch (error) {
          const status = (error as { status?: number } | null | undefined)?.status;
          if (status !== 404) {
            throw new Error(
              `Could not read ${file.path} from ${owner}/${repo} at ${baseSha.slice(0, 7)} ` +
                `(status ${status ?? 'unknown'}): ${error}`
            );
          }
          core.info(`${file.path}: Already gone from target repo`);
          // A lecture already gone can leave its state file behind: the entry
          // without a SHA lets the orchestrator delete that alone.
          if (!file.path.endsWith('.md')) continue;
        }

        filesToSync.push({
          filename: file.path,
          type: 'removed',
          existingFileSha,
          isNewFile: false,
        });
        continue;
      }

      if (fileType === 'toc') {
        // TOC files: mirrored from source, with the target's localised part
        // captions carried forward (#254) — same as the sync path — and merged
        // with what main's has gained since the PR opened (#259).
        const newContent = await readSourceAtCommit(file.path);

        let existingFileSha: string | undefined;
        let targetContent: string | undefined;
        try {
          const result = await fetchFileContent(octokit, owner, repo, file.path, baseSha);
          existingFileSha = result.sha;
          targetContent = result.content;
        } catch (error) {
          // Same rule as the sync path: 404 is a first delivery; anything else
          // fails the fetch rather than silently re-copying English captions.
          const status = (error as { status?: number } | null | undefined)?.status;
          if (status !== 404) {
            throw new Error(
              `Could not read ${file.path} from ${owner}/${repo} ` +
                `(status ${status ?? 'unknown'}): ${error}`
            );
          }
        }

        // The edition's file when the PR opened, which says what main gained.
        const name = `${file.path} at this PR's baseline ${metadata.targetBaseSha?.slice(0, 7)}`;
        const atOpening =
          targetContent !== undefined && metadata.targetBaseSha
            ? await readEditionFile(octokit, owner, repo, file.path, metadata.targetBaseSha)
            : undefined;
        if (atOpening?.status === 'error') {
          failedReads.push({ file: file.path, read: name, status: atOpening.message });
          throw new Error(`Could not read ${name} (${atOpening.message})`);
        }
        // The rebase cache takes this read rather than make it again.
        if (atOpening) baselineReads.set(file.path, atOpening);
        if (targetContent !== undefined && atOpening?.status === 'found') {
          const mirrored = mergeTargetCaptions(newContent, targetContent, coreLogger);
          let merged: ReturnType<typeof rebuildToc>;
          try {
            merged = rebuildToc(
              atOpening.content,
              targetContent,
              mirrored,
              entriesTakenAway(metadata.files, file.path)
            );
          } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            tocConflicts.push(file.path);
            throw new Error(
              `${baseBranch} and this PR have both changed it, and the two could not be merged: ${why}`
            );
          }
          if (merged.content !== mirrored) {
            core.info(
              `${file.path}: merged with what ${baseBranch} changed since this PR opened` +
                (merged.entriesOnly
                  ? `, by its entries alone: a title or a move in this PR's change is not in it`
                  : '')
            );
          }
          // No `targetContent`: the captions are carried already.
          filesToSync.push({
            filename: file.path,
            type: 'toc',
            newContent: merged.content,
            existingFileSha,
            isNewFile: false,
          });
          continue;
        }
        if (targetContent !== undefined) {
          core.warning(
            `${file.path}: the edition's file when this PR opened is not known, so it is taken ` +
              `from the source as it is. Check that it lists every lecture ${baseBranch} does`
          );
        }

        filesToSync.push({
          filename: file.path,
          type: 'toc',
          newContent,
          targetContent,
          existingFileSha,
          isNewFile: !existingFileSha,
        });
        continue;
      }

      // markdown and renamed: fetch source content
      const newContent = await readSourceAtCommit(file.path);

      // The English before the PR's source commit, which an update diffs
      // against. A renamed lecture is at its old path there (#478): the new
      // path always answers 404 at the parent, and an update against an empty
      // document fails for a missing title. A failed read stops the rebase
      // only where an update needs the English (`oldEnglish` below); a 404
      // means the source change adds the lecture.
      const parentPath = file.previousPath ?? file.path;
      const parentRead = await readEditionFile(
        octokit,
        sourceOwner,
        sourceRepoName,
        parentPath,
        `${sourceCommitSha}^`
      );
      const oldContent = parentRead.status === 'found' ? parentRead.content : '';
      if (parentRead.status === 'error') {
        core.info(
          `${parentPath}: could not read the parent commit's English (${parentRead.message})`
        );
      } else if (oldContent === '') {
        core.info(`${file.path}: New file (no parent commit content)`);
      }
      const parentName =
        `${parentPath} from ${sourceOwner}/${sourceRepoName} at ` +
        `${sourceCommitSha.slice(0, 7)}^`;
      /** The old English for an update of a lecture the edition has. */
      const oldEnglish = (): string => {
        if (parentRead.status === 'error') {
          failedReads.push({ file: file.path, read: parentName, status: parentRead.message });
          throw new Error(
            `Could not read ${parentName}, the English this PR's update is diffed against ` +
              `(${parentRead.message})`
          );
        }
        // A 404 leaves it empty, as before. A file with no `# title` is then
        // updated whole and never needs it; a titled lecture fails in the
        // update for a missing title.
        return oldContent;
      };

      // Where the edition holds the lecture until this PR moves it: the old
      // path for a rename. A PR opened before #307's fix can record an old
      // path outside the docs folder; that one is rebuilt as a plain lecture,
      // so the edition's own file there is neither read as a translation nor
      // deleted.
      const renamed =
        fileType === 'renamed' &&
        file.previousPath !== undefined &&
        isDocsMarkdownPath(file.previousPath, inputs.docsFolder);
      const editionPath = renamed && file.previousPath ? file.previousPath : file.path;

      // What the edition has decides what the rebase does with the lecture
      // (#389, #351, #467; see rebase-plan.ts). When `main` has it, the
      // baseline is read too; if that answers 404 or fails, the source parent
      // decides, and the branch is read only when the PR's source change adds
      // the lecture. The other reads are made only when `main` answers 404.
      const onMain = await readEditionFile(octokit, owner, repo, editionPath, baseSha);
      const reads: RebaseReads = { onMain: onMain.status };
      let newOnMain: EditionRead | undefined;
      let atBaseline: EditionRead | undefined;
      let onBranch: EditionRead | undefined;
      if (onMain.status === 'missing' && renamed) {
        newOnMain = await readEditionFile(octokit, owner, repo, file.path, baseSha);
        reads.newPathOnMain = newOnMain.status;
      }
      const newPathSettles = newOnMain?.status === 'found' || newOnMain?.status === 'error';
      if (onMain.status === 'found' && metadata.targetBaseSha) {
        atBaseline = await readEditionFile(
          octokit,
          owner,
          repo,
          editionPath,
          metadata.targetBaseSha
        );
        reads.atBaseline = atBaseline.status;
        if (atBaseline.status !== 'found') {
          // A failed baseline read decides nothing when the source change
          // edits the lecture: that is an update either way, with no cache.
          // The parent was read at a rename's old path (#478), so a rename is
          // not taken for an addition. An empty parent leaves nothing to diff
          // against, as a 404 does.
          reads.sourceParent =
            parentRead.status === 'error'
              ? 'error'
              : parentRead.status === 'found' && parentRead.content !== ''
                ? 'found'
                : 'missing';
          if (reads.sourceParent === 'missing' && atBaseline.status === 'missing') {
            onBranch = await readEditionFile(octokit, owner, repo, file.path, pr.head.ref);
            reads.onBranch = onBranch.status;
          }
        }
      } else if (onMain.status === 'missing' && !newPathSettles && metadata.targetBaseSha) {
        atBaseline = await readEditionFile(
          octokit,
          owner,
          repo,
          editionPath,
          metadata.targetBaseSha
        );
        reads.atBaseline = atBaseline.status;
        if (atBaseline.status !== 'error') {
          onBranch = await readEditionFile(octokit, owner, repo, file.path, pr.head.ref);
          reads.onBranch = onBranch.status;
        }
      }
      // The rebase cache reads each lecture at the baseline: it reuses this
      // read rather than make it again.
      if (atBaseline) baselineReads.set(editionPath, atBaseline);
      const plan = planRebaseRead(reads);
      const failure = (read: EditionRead | undefined) =>
        read?.status === 'error' ? read.message : 'unknown';

      if (plan.action === 'error') {
        // A failed read gets the re-run advice (#467), named by what was read.
        const failedRead = (read: string, result: EditionRead | undefined, detail = '') => {
          failedReads.push({ file: file.path, read, status: failure(result) });
          return new Error(`Could not read ${read}${detail} (${failure(result)})`);
        };
        switch (plan.reason) {
          case 'main-read': {
            const [path, read] =
              onMain.status === 'error' ? [editionPath, onMain] : [file.path, newOnMain];
            throw failedRead(`${path} from ${owner}/${repo} at ${baseSha.slice(0, 7)}`, read);
          }
          case 'baseline-read':
            throw failedRead(
              `${editionPath} at this PR's baseline ${metadata.targetBaseSha?.slice(0, 7)}`,
              atBaseline
            );
          case 'branch-read':
            throw failedRead(`${file.path} on ${pr.head.ref}`, onBranch);
          case 'source-parent-read':
            throw failedRead(
              parentName,
              parentRead,
              ", which says whether this PR's source change adds the lecture"
            );
          case 'no-baseline':
            throw new Error(
              `${editionPath} is not on ${baseBranch}, and this PR records no baseline (it ` +
                'predates the rebase cache), so a lecture deleted since it opened cannot be ' +
                'told from one it adds. It was not translated from scratch'
            );
        }
      }
      if (plan.action === 'deleted-since-opened') {
        deletedSinceOpened.push({ editionPath, path: file.path });
        throw new Error(
          `${editionPath} was on ${baseBranch} when this PR opened ` +
            `(${metadata.targetBaseSha?.slice(0, 7)}) and is not there now ` +
            `(${baseSha.slice(0, 7)}): a PR merged since deleted it, so this PR's change to it ` +
            'was not carried'
        );
      }
      if (plan.action === 'added-on-main-since-opened') {
        addedOnMainSinceOpened.push({ editionPath, path: file.path });
        throw new Error(
          `${editionPath} was not on ${baseBranch} when this PR opened ` +
            `(${metadata.targetBaseSha?.slice(0, 7)}) and is there now ` +
            `(${baseSha.slice(0, 7)}): a PR merged since added it, and this PR's source change ` +
            'adds it too, so neither translation was replaced'
        );
      }
      if (plan.action === 'drop') {
        // Deleted from main since the PR opened, and off its branch too:
        // nothing to bring back, so the rebuilt PR goes without it.
        core.info(
          `${editionPath}: deleted from ${baseBranch} since this PR opened, and ${file.path} is ` +
            `no longer on ${pr.head.ref}: nothing to carry`
        );
        continue;
      }
      if (plan.action === 'carry' && onBranch?.status === 'found') {
        // The PR adds the lecture, and its branch has the translation: carry
        // it and its state file as they are, with no model call (#351).
        const statePath = stateFileFor(file.path, inputs.docsFolder);
        const state = await readEditionFile(octokit, owner, repo, statePath, pr.head.ref);
        if (state.status === 'error') {
          failedReads.push({
            file: file.path,
            read: `${statePath} on ${pr.head.ref}`,
            status: state.message,
          });
          throw new Error(`Could not read ${statePath} on ${pr.head.ref} (${state.message})`);
        }
        carried.push({ path: file.path, content: onBranch.content });
        if (state.status === 'found') carried.push({ path: statePath, content: state.content });
        core.info(
          `${file.path}: new to the edition and on ${pr.head.ref}: carried unchanged` +
            (state.status === 'found' ? ', with its state file' : '')
        );
        continue;
      }

      if (plan.action === 'update-at-new-path' && newOnMain?.status === 'found') {
        // Another PR already made this move: the edition has the lecture at
        // its new path, so the rebuild updates that file and deletes nothing.
        core.info(
          `${file.path}: on ${baseBranch} already, and ${editionPath} is not: rebuilt as an ` +
            `update of ${file.path}`
        );
        filesToSync.push({
          filename: file.path,
          type: 'markdown',
          newContent,
          oldContent: oldEnglish(),
          targetContent: newOnMain.content,
          existingFileSha: newOnMain.sha,
          isNewFile: false,
          sourceCommitSha,
        });
        continue;
      }

      // 'update', or 'translate-new' for a lecture the PR never delivered.
      const target = onMain.status === 'found' ? onMain : undefined;
      if (!target) {
        core.info(
          `${editionPath}: not in the edition, at this PR's baseline or on its branch: ` +
            'translating as new'
        );
      }
      if (renamed) {
        filesToSync.push({
          filename: file.path,
          type: 'renamed',
          newContent,
          oldContent: target ? oldEnglish() : oldContent,
          targetContent: target?.content ?? '',
          previousFilename: file.previousPath,
          oldFileSha: target?.sha,
          isNewFile: !target?.content,
          sourceCommitSha,
        });
      } else {
        filesToSync.push({
          filename: file.path,
          type: 'markdown',
          newContent,
          oldContent: target ? oldEnglish() : oldContent,
          targetContent: target?.content ?? '',
          existingFileSha: target?.sha,
          isNewFile: !target,
          sourceCommitSha,
        });
      }
    } catch (error) {
      core.error(`Error fetching content for ${file.path}: ${error}`);
      fetchErrors.push(`${file.path}: ${error}`);
    }
  }

  // Same rule as translation errors (#160): throw BEFORE any branch reset —
  // rebasing without a file the metadata says the PR carries would drop it.
  if (fetchErrors.length > 0) {
    throw new RebaseReadError(
      `${tocConflicts.length === fetchErrors.length ? 'merge' : 'content fetch'} failed for ` +
        `${fetchErrors.length} file(s); branch left untouched: ${fetchErrors.join('; ')}`,
      deletedSinceOpened,
      addedOnMainSinceOpened,
      [],
      // A lecture deleted or added on `main` since the PR opened has advice
      // of its own, so it is not one of the other errors.
      fetchErrors.length >
        failedReads.length +
          deletedSinceOpened.length +
          addedOnMainSinceOpened.length +
          tocConflicts.length,
      failedReads,
      [],
      tocConflicts
    );
  }

  if (filesToSync.length === 0 && carried.length === 0) {
    core.info(`PR #${pr.number}: No files to process after content fetch. Skipping.`);
    return 'skipped';
  }

  // Load glossary
  const builtInGlossaryDir = getBuiltInGlossaryDir();
  const glossary = await loadGlossary(
    metadata.targetLanguage,
    builtInGlossaryDir,
    inputs.glossaryPath || undefined,
    coreLogger
  );

  // Build rebase cache: read existing translations from PR branch and old target
  // baseline to skip redundant Claude API calls during re-translation
  let rebaseCache: RebaseCache | undefined;
  const targetBaseSha = metadata.targetBaseSha;
  if (targetBaseSha) {
    rebaseCache = new Map();
    const prBranch = pr.head.ref;

    for (const file of filesToSync) {
      try {
        // The plan above read most lectures at the baseline already (#467):
        // one it did not find there has no cache, so skip the branch read.
        const planned = baselineReads.get(file.filename);
        if (planned && planned.status !== 'found') {
          throw new Error(`${file.filename} was not read at ${targetBaseSha}`);
        }

        // Read the previously translated file from the PR branch
        const { content: previousTranslation } = await fetchFileContent(
          octokit,
          owner,
          repo,
          file.filename,
          prBranch
        );

        // Read the old target baseline (what target main looked like when PR
        // was created), unless the plan above already read it.
        const { content: oldTargetContent } =
          planned ?? (await fetchFileContent(octokit, owner, repo, file.filename, targetBaseSha));

        rebaseCache.set(file.filename, { previousTranslation, oldTargetContent });
        core.info(`${file.filename}: Loaded rebase cache (previous translation + old baseline)`);
      } catch {
        core.info(`${file.filename}: Could not load rebase cache — will re-translate`);
      }
    }

    if (rebaseCache.size > 0) {
      core.info(
        `Rebase cache loaded for ${rebaseCache.size} file(s) — unchanged sections will skip Claude API calls`
      );
    } else {
      rebaseCache = undefined;
    }
  } else {
    core.info('No targetBaseSha in metadata — rebase cache unavailable (pre-cache PR)');
  }

  // The state files main holds at the pinned SHA. The orchestrator deletes a
  // removed or renamed lecture's state file only when main has one, and the
  // rebased commit is built on that same SHA, so the two agree. A read that
  // failed leaves that unknown, so it stops the rebase before the branch
  // moves (#396), as a failed content read does.
  const { shas: existingStateShas, reads: stateReads } = await fetchExistingStateShas(
    octokit,
    owner,
    repo,
    filesToSync,
    inputs.docsFolder,
    baseSha
  );
  const unreadStates = holdUnreadDeletionStates(
    filesToSync,
    stateReads,
    inputs.docsFolder,
    `${owner}/${repo}`
  );
  // A lecture whose own state file could not be read stops it too: the
  // rebuilt state file would lose that file's other keys (#290).
  const unreadWritten = holdUnreadWrittenStates(
    unreadStates.files,
    stateReads,
    inputs.docsFolder,
    `${owner}/${repo}`,
    'It was not rebased.'
  );
  const stateErrors = [...unreadStates.errors, ...unreadWritten.errors];
  if (stateErrors.length > 0) {
    throw new RebaseReadError(
      `state read failed for ${stateErrors.length} file(s); branch left untouched: ` +
        stateErrors.join('; '),
      [],
      [],
      unreadWritten.unread,
      unreadStates.errors.length > 0
    );
  }

  // The premise of the rebuild (#276's rebase path, #287), checked as sync
  // checks it before it translates (#420), against `main`'s state files: each
  // lecture rebuilt as an update must start from the English this PR's change
  // was written against. One whose state file on `main` is at a later commit
  // than this PR's source commit, whatever its English, would have its state
  // file moved back to the older commit and any later source change undone;
  // one behind it, with no open translation PR to carry the gap,
  // would be stamped as synced past a change it never got. Either stops the
  // whole rebuild before the branch moves, as every other stop here does. One
  // behind an open PR that carries the lecture is rebuilt as before, a stacked
  // PR; a failed read that would decide a case stops it, with the re-run
  // advice. The state files come from the read above.
  const premise = await checkSyncPremise(
    {
      files: filesToSync,
      stateReads,
      docsFolder: inputs.docsFolder,
      sourceSha: sourceCommitSha,
      source: { owner: sourceOwner, repo: sourceRepoName },
      prNumber: metadata.sourcePR,
      edition: { owner, repo },
      targetLanguage: metadata.targetLanguage,
      caller: 'rebase',
    },
    githubPremiseReader(octokit, { owner: sourceOwner, repo: sourceRepoName }, { owner, repo }),
    coreLogger
  );
  if (premise.errors.length > 0) {
    throw new RebaseReadError(
      `premise check stopped ${premise.errors.length} lecture(s); branch left untouched: ` +
        premise.errors.join('; '),
      [],
      [],
      premise.unreadStates ?? [],
      false,
      premise.failedReads ?? [],
      premise.heldBack
    );
  }

  const stateConfig: StateGenerationConfig = {
    sourceCommitSha,
    existingStateShas,
    existingStates: stateReads,
    docsFolder: inputs.docsFolder,
  };

  // Run the sync orchestrator
  const orchestrator = new SyncOrchestrator(
    {
      sourceLanguage: metadata.sourceLanguage,
      targetLanguage: metadata.targetLanguage,
      claudeModel: metadata.claudeModel,
      anthropicApiKey: inputs.anthropicApiKey,
      debugMode: true,
      bibliographyMode: inputs.bibliographyMode,
    },
    coreLogger,
    stateConfig
  );

  const bibliography =
    inputs.bibliographyMode === 'off'
      ? undefined
      : await fetchBibliographies(
          octokit,
          // The source at the commit this PR translates, as sync mode reads it.
          { owner: sourceOwner, repo: sourceRepoName, ref: sourceCommitSha },
          { owner, repo, ref: baseSha },
          inputs.docsFolder,
          // The lectures the PR adds are committed as its branch has them, so
          // the entries they cite go with them, in the branch's own text (#368).
          { branch: pr.head.ref, carried }
        );

  // A new lecture the PR did not deliver (#259) is not in its `files`, so the
  // rebuild does not retry it: the failure issue on the source PR has its
  // recovery. Sync left its entry out of the PR's ToC (#156), and a rebuilt
  // ToC, mirrored from the source again, leaves it out too while `main` still
  // lacks the lecture. Only a 404 means `main` lacks it; a failed read stops
  // the rebuild, with the re-run advice.
  const undeliveredNew: string[] = [];
  if (filesToSync.some((file) => file.type === 'toc')) {
    for (const entry of metadata.failed ?? []) {
      if (entry.isNew !== true || !isDocsMarkdownPath(entry.path, inputs.docsFolder)) continue;
      const read = await readEditionFile(octokit, owner, repo, entry.path, baseSha);
      if (read.status === 'error') {
        const what = `${entry.path} from ${owner}/${repo} at ${baseSha.slice(0, 7)}`;
        throw new RebaseReadError(
          `Could not read ${what}, which says whether the rebuilt ToC lists it ` +
            `(${read.message}); branch left untouched`,
          [],
          [],
          [],
          false,
          [{ file: entry.path, read: what, status: read.message }]
        );
      }
      if (read.status === 'missing') undeliveredNew.push(entry.path);
    }
  }

  const result = await orchestrator.processFiles(
    filesToSync,
    glossary,
    rebaseCache,
    bibliography,
    undeliveredNew
  );

  // Throw before the branch is touched: a commit of only the successful files
  // drops the errored files' previous translations from the PR, then the
  // caller comments "content is preserved" on it.
  if (result.errors.length > 0) {
    throw new Error(
      `translation produced ${result.errors.length} error(s); branch left untouched: ${result.errors.join('; ')}`
    );
  }

  if (
    result.translatedFiles.length === 0 &&
    result.filesToDelete.length === 0 &&
    carried.length === 0
  ) {
    core.info(`PR #${pr.number}: No translated files produced. Branch left as it was.`);
    return 'skipped';
  }

  // One commit on the pinned base, then one ref move from the branch's old
  // head straight to it: the branch never equals main, the state GitHub
  // closes a PR on (#280).
  const written = await writeRebasedBranch(
    octokit,
    {
      owner,
      repo,
      pullNumber: pr.number,
      branch: pr.head.ref,
      baseBranch,
      baseSha,
      files: [
        ...result.translatedFiles.map((file) => ({ path: file.path, content: file.content })),
        ...carried,
      ],
      deletions: result.filesToDelete.map((file) => file.path),
      declaredFiles: metadata.files.map((file) => file.path),
      mergedPrNumber,
    },
    coreLogger
  );
  if (written.outcome === 'closed') return 'closed';

  core.info(
    `PR #${pr.number}: rebased in one commit (${written.commitSha.slice(0, 7)}) with ` +
      `${result.translatedFiles.length} file(s) written, ${carried.length} carried unchanged ` +
      `and ${result.filesToDelete.length} marked for deletion.`
  );
  return 'rebased';
}

/**
 * Run the SYNC mode - create translation PRs
 *
 * Workflow:
 * 1. Validate inputs and PR event
 * 2. List and classify changed files, keep the `.md` files in the source's
 *    lecture set (#449), then, under `sync-scope: existing`, those in scope
 * 3. Fetch content from GitHub API (source + target repos)
 * 4. Process files via SyncOrchestrator (translation + validation)
 * 5. Create PR in target repo via PrCreator
 */
async function runSync(): Promise<void> {
  // Get and validate inputs
  core.info('Getting action inputs...');
  const inputs = getInputs();

  // Validate this is a merged PR event, test mode, or resync comment
  core.info('Validating PR event...');
  const { merged, prNumber, isTestMode, isResync, resyncLanguage, refusedCommand } =
    validatePREvent(github.context, inputs.testMode);

  if (refusedCommand) {
    await refuseResync(
      github.getOctokit(inputs.githubToken),
      prNumber,
      inputs.targetLanguage,
      refusedCommand
    );
    return;
  }

  if (!merged) {
    core.info('PR was not merged. Exiting.');
    return;
  }

  // If resync targets a specific language, skip if this workflow doesn't match
  if (isResync && resyncLanguage && resyncLanguage !== inputs.targetLanguage) {
    core.info(
      `Resync requested for '${resyncLanguage}', skipping (this workflow targets '${inputs.targetLanguage}').`
    );
    return;
  }

  const octokit = github.getOctokit(inputs.githubToken);

  // Determine effective SHA for fetching file content.
  // For issue_comment events (resync), github.context.sha is HEAD of default branch,
  // NOT the PR's merge commit. Use the PR's merge_commit_sha instead so that
  // oldContent (sha^) and newContent (sha) reflect the actual PR changes.
  let effectiveSha = github.context.sha;

  // For resync: verify PR is actually merged (issue_comment payload doesn't include merged status)
  if (isResync) {
    const { data: pr } = await octokit.rest.pulls.get({
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      pull_number: prNumber,
    });
    if (!pr.merged) {
      core.info(`PR #${prNumber} is not merged. Resync only works on merged PRs.`);
      return;
    }
    // The workflow's `branches:` filter does not apply to issue_comment events,
    // so this is the only base-branch check on the resync path.
    if (!mergedIntoDefaultBranch(pr.base?.ref, pr.base?.repo?.default_branch, prNumber)) {
      return;
    }
    if (pr.merge_commit_sha) {
      effectiveSha = pr.merge_commit_sha;
      core.info(`🔄 RESYNC: PR #${prNumber} is merged — using merge commit ${effectiveSha}`);
    } else {
      core.warning(`PR #${prNumber} has no merge_commit_sha, falling back to context.sha`);
      core.info(`🔄 RESYNC: PR #${prNumber} is merged — proceeding with translation sync`);
    }
  }

  if (isTestMode) {
    core.info(`🧪 TEST MODE: Processing PR #${prNumber} (using head commit)`);
  } else if (!isResync) {
    core.info(`Processing merged PR #${prNumber}`);
  }

  // Get changed files from PR (paginate — PRs can touch >30 files)
  const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner: github.context.repo.owner,
    repo: github.context.repo.repo,
    pull_number: prNumber,
  });

  // Classify files into categories
  const classified = classifyChangedFiles(files, inputs.docsFolder);

  // Renames sync does not carry out (#398). A lecture renamed to a name that
  // is not `.md` keeps its translation, no longer synced. The docs folder's
  // `_toc.yml` moved out of it means the source moved its book, which a sync
  // cannot follow: each lecture's move would read as a removal.
  const renamesOut = findRenamesOut(files, inputs.docsFolder);
  for (const { from, to } of renamesOut.notMarkdown) {
    core.warning(
      `${from} was renamed to ${to}, which is not a .md file: ${inputs.targetRepo} keeps its ` +
        `translation of ${from}, which sync no longer updates`
    );
  }
  if (renamesOut.tocMovedOut) {
    const { from, to } = renamesOut.tocMovedOut;
    const error =
      `Sync refused: ${from} was moved to ${to}, out of docs-folder '${inputs.docsFolder}', ` +
      'so the source has moved its book. Nothing was synced.';
    core.setFailed(error);
    if (!isTestMode) {
      await createFailureIssue(
        octokit,
        prNumber,
        inputs.targetLanguage,
        inputs.targetRepo,
        [error],
        { docsFolder: inputs.docsFolder, mergeSha: effectiveSha, folderMoved: { from, to } }
      );
    }
    return;
  }
  for (const file of classified.removedMarkdownFiles) {
    if (file.renamedTo) {
      core.info(
        `${file.filename} was moved to ${file.renamedTo}, out of docs-folder: its translation ` +
          'and state file are deleted'
      );
    }
  }

  if (
    classified.changedMarkdownFiles.length === 0 &&
    classified.changedTocFiles.length === 0 &&
    classified.removedMarkdownFiles.length === 0 &&
    classified.removedTocFiles.length === 0 &&
    classified.renamedMarkdownFiles.length === 0
  ) {
    core.info('No markdown or TOC files changed in docs folder. Exiting.');
    return;
  }

  core.info(`Found ${classified.changedMarkdownFiles.length} changed markdown files`);
  core.info(`Found ${classified.renamedMarkdownFiles.length} renamed markdown files`);
  core.info(`Found ${classified.changedTocFiles.length} changed TOC files`);
  core.info(`Found ${classified.removedMarkdownFiles.length} removed markdown files`);
  core.info(`Found ${classified.removedTocFiles.length} removed TOC files`);

  // The lecture set (#449): a changed or renamed `.md` syncs only when the
  // source's `_toc.yml` lists it, or a lecture it lists includes it, at the
  // commit being synced. One outside the set is left alone and listed. A set
  // that cannot be read holds the whole run; a lecture the include scan cannot
  // read is an error for the file it decides. Under `existing` this comes
  // before scope, so a file outside the set is never checked for a state
  // file. Removals are not narrowed (see sync-lecture-set.ts).
  const source = { owner: github.context.repo.owner, repo: github.context.repo.repo };
  const placement = await placeOnLectureSet(
    octokit,
    source,
    async (filePath, ref) =>
      (await fetchFileContent(octokit, source.owner, source.repo, filePath, ref)).content,
    classified,
    inputs.docsFolder,
    effectiveSha,
    inputs.targetRepo,
    coreLogger
  );

  // The job summary: every run under `existing`, as before, and a run under
  // `all` with something from the lecture set to list (#449). The gaps are
  // known only once the run knows what it delivers.
  type Gaps = Awaited<ReturnType<typeof findLectureSetGaps>>;
  const noGaps: Gaps = { tocAdded: [], missingIncludes: [], errors: [] };
  const reportOf = (gaps: Gaps): LectureSetReport => ({
    docsFolder: inputs.docsFolder,
    outside: placement.outside,
    tocRemoved: placement.tocRemoved,
    tocAdded: gaps.tocAdded,
    missingIncludes: gaps.missingIncludes,
  });
  const writeSummary = (run: {
    scope?: ScopedFiles;
    prUrl?: string;
    errorCount: number;
    gaps?: Gaps;
  }): Promise<void> => {
    const gaps = run.gaps ?? noGaps;
    const lectureSet = formatLectureSetSummary(reportOf(gaps), [
      ...placement.errors,
      ...gaps.errors,
    ]);
    if (inputs.syncScope !== 'existing' && lectureSet === '') return Promise.resolve();
    return writeJobSummary(
      core.summary,
      buildScopeSummary({
        targetLanguage: inputs.targetLanguage,
        targetRepo: inputs.targetRepo,
        sourceRepo: `${source.owner}/${source.repo}`,
        prNumber,
        syncScope: inputs.syncScope,
        scoped: run.scope,
        remaining: placement.classified,
        lectureSet,
        prUrl: run.prUrl,
        errorCount: run.errorCount,
      }),
      coreLogger
    );
  };

  if (placement.refused) {
    core.setFailed(placement.refused);
    await writeSummary({ errorCount: 1 });
    if (!isTestMode) {
      await createFailureIssue(
        octokit,
        prNumber,
        inputs.targetLanguage,
        inputs.targetRepo,
        [placement.refused],
        {
          docsFolder: inputs.docsFolder,
          mergeSha: effectiveSha,
          lectureSetUnread: true,
          heldRemovals: [
            ...classified.removedMarkdownFiles.map((file) => file.filename),
            ...classified.renamedMarkdownFiles.flatMap((file) =>
              file.previous_filename ? [file.previous_filename] : []
            ),
          ],
        }
      );
    }
    return;
  }

  // sync-scope (#344): under `existing`, a changed or renamed lecture syncs
  // only when the edition has its state file, checked before any content is
  // fetched. Removals and `_toc.yml` are not scoped. `all` returns undefined
  // and makes no request, so every `scope` branch below is skipped.
  const [targetOwner, targetRepo] = inputs.targetRepo.split('/');
  const scope = await applySyncScope(
    inputs.syncScope,
    octokit,
    placement.classified,
    { owner: targetOwner, repo: targetRepo },
    inputs.docsFolder,
    coreLogger
  );
  const remaining = scope ? scope.classified : placement.classified;
  // The lecture set's errors come first, as its test comes first.
  const placeErrors = [...placement.errors, ...(scope?.errors ?? [])];

  // Nothing left to sync. Without an error the run passes: no PR, no failure
  // issue and no comment on the source PR. Besides the job summary, the run
  // closes the failure issues earlier runs opened for this PR (#387): on a
  // partial edition, passing with nothing in scope is an ordinary recovery,
  // such as a rerun after a transient read error left a lecture's scope
  // unknown. Under `all` this is reached only when every changed `.md` is
  // outside the lecture set (#449), and closes them the same way. With an
  // error, some changed file's place is unknown, so the run fails here,
  // before it reads the edition again.
  if (nothingToSync(remaining)) {
    if (placeErrors.length === 0) {
      core.info(
        scope
          ? 'sync-scope: existing — nothing this PR changed is in scope. No translation PR.'
          : 'Nothing this PR changed is in the lecture set. No translation PR.'
      );
      await writeSummary({ scope, errorCount: 0 });
      if (!isTestMode) {
        await closeFailureIssues(
          octokit,
          prNumber,
          inputs.targetLanguage,
          nothingToDeliverResolution(prNumber, inputs.targetLanguage, scope !== undefined)
        );
      }
      return;
    }
    core.setFailed(`Translation completed with ${placeErrors.length} errors`);
    await writeSummary({ scope, errorCount: placeErrors.length });
    if (!isTestMode) {
      await createFailureIssue(
        octokit,
        prNumber,
        inputs.targetLanguage,
        inputs.targetRepo,
        placeErrors,
        { docsFolder: inputs.docsFolder, mergeSha: effectiveSha }
      );
    }
    return;
  }

  // Load glossary
  const builtInGlossaryDir = getBuiltInGlossaryDir();
  const glossary = await loadGlossary(
    inputs.targetLanguage,
    builtInGlossaryDir,
    inputs.glossaryPath || undefined,
    coreLogger
  );

  // The delivery record (#259): every file the run sets out to sync ends
  // delivered, failed with a reason, or with no change required. Those the
  // lecture set or the scope check left out are listed under their own
  // headings, so they are not among them. Each check below that holds a file
  // back records why.
  const listedElsewhere = new Set([
    ...placement.outside.map((file) => file.path),
    ...placement.tocRemoved,
    ...(scope?.skipped ?? []).map((skip) => skip.path),
  ]);
  const runFiles = runFilesOf(classified).filter((file) => !listedElsewhere.has(file.path));
  const notDelivered: NotDelivered[] = [
    ...filesDropped(runFiles, runFilesOf(placement.classified), listedElsewhere).map((file) => ({
      file,
      reason: NOT_DELIVERED_REASONS.lectureSetUnread,
    })),
    ...filesDropped(runFilesOf(placement.classified), runFilesOf(remaining), listedElsewhere).map(
      (file) => ({ file, reason: NOT_DELIVERED_REASONS.scopeUnread })
    ),
  ];
  const nothingToChange: NotDelivered[] = [];

  // Fetch content and build FileToSync array
  const {
    files: fetchedFiles,
    errors: fetchErrors,
    fetchFailedNewFiles,
    absent,
    newPathNotAbsent,
  } = await fetchAllFileContents(
    octokit,
    remaining,
    inputs,
    targetOwner,
    targetRepo,
    effectiveSha,
    placement.toc
  );
  const absentPaths = new Set(absent);
  for (const file of filesDropped(runFilesOf(remaining), fetchedFiles.map(runFileOf))) {
    if (absentPaths.has(file.path)) {
      nothingToChange.push({ file, reason: NOTHING_TO_CHANGE_REASONS.absent });
    } else {
      notDelivered.push({ file, reason: NOT_DELIVERED_REASONS.contentUnread });
    }
  }

  // A changed file whose place in the lecture set could not be read fails the
  // run. Under scope, so does a lecture whose scope could not be read, and an
  // in-scope lecture the fetch could not read: none is translated, and an
  // in-scope lecture is never translated from scratch (see sync-scope.ts).
  let filesToSync = fetchedFiles;
  const heldErrors: string[] = [];
  if (scope) {
    const held = refuseUnreadLectures(fetchedFiles);
    for (const error of held.errors) core.error(error);
    notDelivered.push(
      ...heldBackBy(fetchedFiles, held.files, NOT_DELIVERED_REASONS.editionCopyUnread)
    );
    filesToSync = held.files;
    heldErrors.push(...held.errors);
  }
  fetchErrors.unshift(...placeErrors, ...heldErrors);
  // The files the checks below may hold back. One the scope check refused is
  // not among them: the scope check saw it in the edition (see sync-scope.ts).
  const checkedFiles = filesToSync;

  // Fetch existing state file SHAs from target repo for state generation
  const { shas: existingStateShas, reads: stateReads } = await fetchExistingStateShas(
    octokit,
    targetOwner,
    targetRepo,
    filesToSync,
    inputs.docsFolder
  );

  // A removed lecture's state file, and a renamed lecture's at its old path,
  // go only when the read found one, so a lecture whose read failed is held
  // back (#396). The premise check reports the renamed lectures it checks.
  const unreadStates = holdUnreadDeletionStates(
    filesToSync,
    stateReads,
    inputs.docsFolder,
    `${targetOwner}/${targetRepo}`,
    takesUpdateMode
  );
  for (const error of unreadStates.errors) core.error(error);
  notDelivered.push(
    ...heldBackBy(filesToSync, unreadStates.files, NOT_DELIVERED_REASONS.deletedStateUnread)
  );
  filesToSync = unreadStates.files;
  fetchErrors.push(...unreadStates.errors);

  // A lecture whose own state file could not be read is held back too, as
  // the write would lose that file's other keys (#290). The premise check
  // reports a changed lecture's, which is the same read.
  const unreadWritten = holdUnreadWrittenStates(
    filesToSync,
    stateReads,
    inputs.docsFolder,
    `${targetOwner}/${targetRepo}`,
    'It was not synced.',
    (file) => file.type === 'markdown' && takesUpdateMode(file)
  );
  for (const error of unreadWritten.errors) core.error(error);
  notDelivered.push(
    ...heldBackBy(filesToSync, unreadWritten.files, NOT_DELIVERED_REASONS.writtenStateUnread)
  );
  filesToSync = unreadWritten.files;
  fetchErrors.push(...unreadWritten.errors);

  // The premise of update mode (#420): a lecture whose translation does not
  // start from the English this PR changed is held back before any model
  // call, and its error says which case it is, unless an open translation PR
  // in the edition carries it: that one syncs as before, as a stacked PR, and
  // its diagnosis goes to the PR body or, if it fails, the failure issue. The
  // state files' content comes from the read above; a lecture new to the
  // edition costs nothing here.
  const premise = await checkSyncPremise(
    {
      files: filesToSync,
      stateReads,
      docsFolder: inputs.docsFolder,
      sourceSha: effectiveSha,
      source: { owner: github.context.repo.owner, repo: github.context.repo.repo },
      prNumber,
      edition: { owner: targetOwner, repo: targetRepo },
      targetLanguage: inputs.targetLanguage,
    },
    githubPremiseReader(
      octokit,
      { owner: github.context.repo.owner, repo: github.context.repo.repo },
      { owner: targetOwner, repo: targetRepo }
    ),
    coreLogger
  );
  notDelivered.push(
    ...heldBackBy(filesToSync, premise.files, (file) => {
      const held = premise.heldBack.find((lecture) => lecture.file === file.filename);
      if (held) {
        return held.case === 'ahead'
          ? NOT_DELIVERED_REASONS.premiseAhead
          : NOT_DELIVERED_REASONS.premiseBehind;
      }
      return (premise.unreadStates ?? []).some((unread) => unread.file === file.filename)
        ? NOT_DELIVERED_REASONS.premiseStateUnread
        : NOT_DELIVERED_REASONS.premiseUnread;
    })
  );
  filesToSync = premise.files;
  fetchErrors.push(...premise.errors);

  // A new lecture a check held back is as absent from the edition as one
  // whose fetch failed, whichever check held it, so it goes the same way
  // (#156, #259): its ToC entry is left out, and the body and the metadata
  // mark it new.
  const sentPaths = new Set(filesToSync.map((file) => file.filename));
  const undeliveredNew = [
    ...fetchFailedNewFiles,
    ...checkedFiles
      .filter((file) => isNewToEdition(file) && !sentPaths.has(file.filename))
      .map((file) => file.filename),
  ];

  const stateConfig: StateGenerationConfig = {
    sourceCommitSha: effectiveSha,
    existingStateShas,
    existingStates: stateReads,
    docsFolder: inputs.docsFolder,
  };

  // Process files through the orchestrator
  const orchestrator = new SyncOrchestrator(
    {
      sourceLanguage: inputs.sourceLanguage,
      targetLanguage: inputs.targetLanguage,
      claudeModel: inputs.claudeModel,
      anthropicApiKey: inputs.anthropicApiKey,
      debugMode: true,
      bibliographyMode: inputs.bibliographyMode,
    },
    coreLogger,
    stateConfig
  );

  // Citations this sync introduces need their bibliography entries to cross
  // with them, or the target stops building under -W (#117). A bibliography
  // that cannot be read holds the whole sync (#386): no lecture, ToC or
  // removal goes ahead without it, and the run fails with a failure issue.
  let bibliography: BibliographySources | undefined;
  let bibliographyError: string | undefined;
  if (inputs.bibliographyMode !== 'off') {
    try {
      bibliography = await fetchBibliographies(
        octokit,
        { owner: github.context.repo.owner, repo: github.context.repo.repo, ref: effectiveSha },
        { owner: targetOwner, repo: targetRepo },
        inputs.docsFolder
      );
    } catch (error) {
      bibliographyError =
        `Fetch failed (bibliography): ${error instanceof Error ? error.message : String(error)}. ` +
        'Nothing was synced.';
      core.error(bibliographyError);
    }
  }

  const result: SyncProcessingResult = bibliographyError
    ? {
        translatedFiles: [],
        filesToDelete: [],
        processedFiles: [],
        errors: [bibliographyError],
        fileErrors: new Map(),
        skippedSections: new Map(),
        droppedTargetSections: new Map(),
      }
    : await orchestrator.processFiles(
        filesToSync,
        glossary,
        undefined,
        bibliography,
        undeliveredNew
      );

  // Fetch failures count as processing errors: they fail the run and open a
  // failure issue instead of shipping a PR that silently misses files.
  result.errors.unshift(...fetchErrors);

  // The lecture set's gaps (#449), listed and never translated: a lecture the
  // PR added to the ToC without changing it, and a file a delivered lecture
  // includes that the edition lacks. Each costs one edition read, after the
  // scope check's read of the edition; a read that fails is an error.
  const gaps = await findLectureSetGaps(
    octokit,
    { owner: targetOwner, repo: targetRepo },
    inputs.docsFolder,
    {
      tocAdded: placement.tocAdded,
      delivered: filesToSync
        .filter(
          (f) =>
            (f.type === 'markdown' || f.type === 'renamed') &&
            result.processedFiles.includes(f.filename)
        )
        .map((f) => ({ path: f.filename, content: f.newContent ?? '' })),
      sourceFiles: placement.sourceFiles,
    },
    coreLogger
  );
  result.errors.push(...gaps.errors);

  // The delivery record (#259) and its two checks: a file that ends in no
  // state, and a path the run wrote or deleted that no delivered file
  // accounts for, each fail the run. A bibliography hold sent nothing.
  const delivery = computeDelivery({
    files: runFiles,
    heldBack: bibliographyError
      ? [
          ...notDelivered,
          ...filesToSync.map((file) => ({
            file: runFileOf(file),
            reason: NOT_DELIVERED_REASONS.bibliographyUnread,
          })),
        ]
      : notDelivered,
    nothingToChange,
    sent: bibliographyError ? [] : filesToSync,
    result,
    docsFolder: inputs.docsFolder,
  });
  for (const error of delivery.errors) core.error(error);
  result.errors.push(...delivery.errors);

  // Report results
  const hasErrors = result.errors.length > 0;
  if (hasErrors) {
    core.setFailed(`Translation completed with ${result.errors.length} errors`);
  } else {
    core.info(`Successfully processed ${result.processedFiles.length} files`);
  }

  // Cost accounting — retries included, which per-file token counts miss (#164).
  const usage = orchestrator.getUsage();
  core.setOutput('input-tokens', String(usage.inputTokens));
  core.setOutput('output-tokens', String(usage.outputTokens));
  core.setOutput('cache-creation-input-tokens', String(usage.cacheCreationInputTokens));
  core.setOutput('cache-read-input-tokens', String(usage.cacheReadInputTokens));
  core.setOutput('api-calls', String(usage.apiCalls));
  core.info(`API usage: ${formatUsage(usage)}`);

  // Create PR in target repo with translated content. It commits the paths
  // the delivery record accounts for and nothing else (#259).
  let prUrl: string | undefined;
  const commitFiles = result.translatedFiles.filter((file) => delivery.accounted.has(file.path));
  const commitDeletes = result.filesToDelete.filter((file) => delivery.accounted.has(file.path));
  // The failed files, and the ToC entries the PR leaves for them: a new
  // lecture's, left out (#156), and a failed rename's, which the PR's ToC
  // lists under the new name the edition does not have (#259).
  const failedNotice = failedFiles(delivery, result.failedNewFiles ?? []);
  const renamedEntries = renamedTocEntries(
    failedNotice.filter((file) => !newPathNotAbsent.includes(file.path)),
    commitFiles
  );
  if (commitFiles.length > 0 || commitDeletes.length > 0) {
    try {
      core.info('Creating PR in target repository...');

      // Fetch source PR details
      const sourcePrInfo = await fetchSourcePrInfo(octokit, prNumber);

      const prConfig: PrCreatorConfig = {
        targetOwner,
        targetRepo,
        sourceLanguage: inputs.sourceLanguage,
        targetLanguage: inputs.targetLanguage,
        claudeModel: inputs.claudeModel,
        sourceRepoOwner: github.context.repo.owner,
        sourceRepoName: github.context.repo.repo,
        prNumber,
        sourceCommitSha: effectiveSha,
        prLabels: inputs.prLabels,
        prReviewers: inputs.prReviewers,
        prTeamReviewers: inputs.prTeamReviewers,
      };

      // The metadata declares the files the PR delivers and nothing else
      // (#259): rebase rebuilds them, and a later sync's premise check reads
      // them as carried. A failed file goes in the body's Files Failed, with
      // its reason; a removal of a file already gone, under No Change Required.
      const prResult = await createTranslationPR(
        octokit,
        commitFiles,
        commitDeletes,
        prConfig,
        coreLogger,
        sourcePrInfo,
        result.skippedSections,
        declaredFiles(delivery),
        result.droppedTargetSections,
        {
          failed: failedNotice,
          explained: explainedFiles(delivery),
          filteredTocPaths: result.filteredTocPaths ?? [],
          renamedTocEntries: renamedEntries,
          failureIssue: isTestMode ? undefined : failureIssueTitle(prNumber, inputs.targetLanguage),
        },
        scope?.skipped,
        // Only the lectures this PR delivers: one that failed is in the
        // failure issue instead.
        premise.stillOpen.filter((lecture) => result.processedFiles.includes(lecture.file)),
        reportOf(gaps),
        result.overwrittenStateFiles
      );

      prUrl = prResult.prUrl;
      core.setOutput('pr-url', prResult.prUrl);
      core.setOutput('files-synced', declaredFiles(delivery).length.toString());
    } catch (prError) {
      core.setFailed(
        `Failed to create PR: ${prError instanceof Error ? prError.message : String(prError)}`
      );
      result.errors.push(
        `PR creation failed: ${prError instanceof Error ? prError.message : String(prError)}`
      );
    }
  }

  await writeSummary({ scope, prUrl, errorCount: result.errors.length, gaps });

  // Post-sync notifications (skip in test mode)
  if (!isTestMode) {
    if (result.errors.length > 0) {
      // On failure: open an Issue linked to the source PR. The lectures the
      // orchestrator could not translate get one recovery line each:
      // `forward` for one the edition has, `init` for a new one (#281), and,
      // for one the premise check found behind an open translation PR, its
      // diagnosis and the advice to merge that PR first (#420).
      const failedLectures = filesToSync
        .filter(
          (f) =>
            (f.type === 'markdown' || f.type === 'renamed') &&
            !result.processedFiles.includes(f.filename)
        )
        .map((f) => ({
          file: f.filename,
          // A rename the edition has under its new name is recovered there. When
          // that read failed, the old copy is moved only if there is one.
          ...(f.type === 'renamed' &&
          f.previousFilename &&
          (!f.newPathInEdition || (f.newPathInEdition === 'unread' && !f.isNewFile))
            ? { previousPath: f.previousFilename }
            : {}),
          inEdition: !isNewToEdition(f),
        }));
      await createFailureIssue(
        octokit,
        prNumber,
        inputs.targetLanguage,
        inputs.targetRepo,
        result.errors,
        {
          docsFolder: inputs.docsFolder,
          mergeSha: effectiveSha,
          heldBack: premise.heldBack,
          failedLectures,
          unreadStates: [...unreadWritten.unread, ...(premise.unreadStates ?? [])],
          bibliographyUnread: bibliographyError !== undefined,
          // A bibliography hold synced nothing, so no lecture behind an open
          // PR failed: its diagnosis would read as an error of its own.
          stillOpen: bibliographyError
            ? []
            : premise.stillOpen.filter((lecture) => !result.processedFiles.includes(lecture.file)),
          // The ToC entries the translation PR leaves, when there is one.
          tocEntries: prUrl
            ? {
                removed: result.droppedTocEntries ?? [],
                renamed: renamedEntries,
              }
            : undefined,
        }
      );
    } else if (prUrl) {
      // On success: comment on the source PR
      await postSuccessComment(
        octokit,
        prNumber,
        inputs.targetLanguage,
        inputs.targetRepo,
        prUrl,
        result.processedFiles
      );
      // ...and close any failure issues earlier runs opened for this PR.
      await closeFailureIssues(
        octokit,
        prNumber,
        inputs.targetLanguage,
        `✅ A later sync for PR #${prNumber} (${inputs.targetLanguage}) succeeded: ${prUrl}`
      );
    } else {
      // #387: a run that passes with nothing to deliver, such as one whose
      // only change removes a lecture the edition no longer has, closes the
      // PR's failure issues too, under either scope.
      await closeFailureIssues(
        octokit,
        prNumber,
        inputs.targetLanguage,
        nothingToDeliverResolution(prNumber, inputs.targetLanguage, scope !== undefined)
      );
    }
  }
}

// =============================================================================
// HELPERS - GitHub API content fetching
// =============================================================================

/**
 * Fetch file content from a GitHub repo at a specific ref.
 * Returns empty string if file doesn't exist.
 */
async function fetchFileContent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  owner: string,
  repo: string,
  filepath: string,
  ref?: string
): Promise<{ content: string; sha?: string }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const params: any = { owner, repo, path: filepath };
  if (ref) params.ref = ref;

  const { data } = await octokit.rest.repos.getContent(params);
  if (!('content' in data)) {
    throw new Error(`Could not get content for ${filepath}`);
  }
  return {
    content: Buffer.from(data.content, 'base64').toString('utf-8'),
    sha: data.sha,
  };
}

/** One read of the edition at a ref, for rebase-plan.ts: the file, a 404, or the failure. */
type EditionRead =
  | { status: 'found'; content: string; sha?: string }
  | { status: 'missing' }
  | { status: 'error'; message: string };

async function readEditionFile(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  owner: string,
  repo: string,
  filepath: string,
  ref: string
): Promise<EditionRead> {
  try {
    const { content, sha } = await fetchFileContent(octokit, owner, repo, filepath, ref);
    return { status: 'found', content, sha };
  } catch (error) {
    const status = (error as { status?: number } | null | undefined)?.status;
    if (status === 404) return { status: 'missing' };
    return {
      status: 'error',
      message: `status ${status ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Build FileToSync[] by fetching content from GitHub API for all classified files.
 * `sourceToc` is the docs folder's `_toc.yml` as the lecture set already read
 * it at `commitSha` (#449), so a changed ToC is not read twice.
 */
async function fetchAllFileContents(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  classified: ReturnType<typeof classifyChangedFiles>,
  inputs: ReturnType<typeof getInputs>,
  targetOwner: string,
  targetRepo: string,
  commitSha?: string,
  sourceToc?: { path: string; content: string }
): Promise<{
  files: FileToSync[];
  errors: string[];
  fetchFailedNewFiles: string[];
  absent: string[];
  newPathNotAbsent: string[];
}> {
  const filesToSync: FileToSync[] = [];
  // Removed files the target does not have, and with nothing left to delete
  // under their name: nothing to change, for the delivery record (#259).
  const absent: string[] = [];
  // Fetch failures are returned, not swallowed: a transient 5xx on one file
  // used to yield a PR missing that file plus a success comment and a green
  // check (#165/F121 — #90 defect 3).
  const fetchErrors: string[] = [];
  // Markdown files whose source fetch failed AND which the target does not
  // have: nothing will be delivered under that name, so their `_toc.yml`
  // entries must go the same way as a translation failure's (#156).  Renamed
  // files are not classified here — dropping the new stem would orphan the
  // old file from the toctree, which fails the strict build just the same.
  const fetchFailedNewFiles: string[] = [];
  // Renames whose new path the edition has, or whose read of it failed: the
  // PR's ToC may be right to list the new name, so no warning says to change
  // it back (#259).
  const newPathNotAbsent: string[] = [];
  const sourceOwner = github.context.repo.owner;
  const sourceRepo = github.context.repo.repo;
  const sha = commitSha || github.context.sha;

  // Changed markdown files
  for (const file of classified.changedMarkdownFiles) {
    try {
      const { content: newContent } = await fetchFileContent(
        octokit,
        sourceOwner,
        sourceRepo,
        file.filename,
        sha
      );

      let oldContent = '';
      try {
        const result = await fetchFileContent(
          octokit,
          sourceOwner,
          sourceRepo,
          file.filename,
          `${sha}^`
        );
        oldContent = result.content;
      } catch {
        core.info(`${file.filename} is a new file`);
      }

      let targetContent = '';
      let existingFileSha: string | undefined;
      let isNewFile = false;

      try {
        const result = await fetchFileContent(octokit, targetOwner, targetRepo, file.filename);
        targetContent = result.content;
        existingFileSha = result.sha;
      } catch (error) {
        // Only a 404 means the edition lacks this lecture (#466). Any other
        // status fails the file: reading it as new would translate a reviewed
        // lecture from scratch over its translation.
        const status = (error as { status?: number } | null | undefined)?.status;
        if (status !== 404) {
          throw new Error(
            `Could not read ${file.filename} from ${targetOwner}/${targetRepo} ` +
              `(status ${status ?? 'unknown'}): ${error}`
          );
        }
        isNewFile = true;
        core.info(`${file.filename} does not exist in target repo - will create it`);
      }

      filesToSync.push({
        filename: file.filename,
        type: 'markdown',
        newContent,
        oldContent,
        targetContent,
        existingFileSha,
        isNewFile,
        sourceCommitSha: sha,
      });
    } catch (error) {
      core.error(`Error fetching content for ${file.filename}: ${error}`);
      fetchErrors.push(`Fetch failed (markdown): ${file.filename}: ${error}`);
      if ((await editionRead(octokit, targetOwner, targetRepo, file.filename)) === 'absent') {
        fetchFailedNewFiles.push(file.filename);
      }
    }
  }

  // Renamed markdown files
  for (const file of classified.renamedMarkdownFiles) {
    try {
      const { content: newContent } = await fetchFileContent(
        octokit,
        sourceOwner,
        sourceRepo,
        file.filename,
        sha
      );
      const previousFilename = file.previous_filename;

      let oldContent = '';
      if (previousFilename) {
        try {
          const result = await fetchFileContent(
            octokit,
            sourceOwner,
            sourceRepo,
            previousFilename,
            `${sha}^`
          );
          oldContent = result.content;
        } catch {
          core.info(`Could not get old content from ${previousFilename}`);
        }
      }

      let targetContent = '';
      let oldFileSha: string | undefined;

      if (previousFilename) {
        try {
          const result = await fetchFileContent(octokit, targetOwner, targetRepo, previousFilename);
          targetContent = result.content;
          oldFileSha = result.sha;
          core.info(
            `Found existing translation at ${previousFilename} - will transfer to ${file.filename}`
          );
        } catch (error) {
          // Only a 404 means the edition lacks the old path (#466). Any other
          // status fails the rename: reading it as absent would translate the
          // new path from scratch and leave the old file in the edition.
          const status = (error as { status?: number } | null | undefined)?.status;
          if (status !== 404) {
            throw new Error(
              `Could not read ${previousFilename} from ${targetOwner}/${targetRepo} ` +
                `(status ${status ?? 'unknown'}): ${error}`
            );
          }
          core.info(`${previousFilename} does not exist in target repo`);
        }
      }

      // The edition can have the new path too, with or without the old one: a
      // rename is new to it only if both answer 404, and its ToC entry is wrong
      // only if the new path does (#259). This decides its ToC entry and how
      // the run reports it, not how it is translated.
      const newPath = await editionRead(octokit, targetOwner, targetRepo, file.filename);
      if (newPath !== 'absent') newPathNotAbsent.push(file.filename);

      filesToSync.push({
        filename: file.filename,
        type: 'renamed',
        newContent,
        oldContent,
        targetContent,
        previousFilename,
        oldFileSha,
        isNewFile: !targetContent,
        ...(newPath !== 'absent' ? { newPathInEdition: newPath } : {}),
        sourceCommitSha: sha,
      });
    } catch (error) {
      core.error(`Error fetching content for renamed file ${file.filename}: ${error}`);
      fetchErrors.push(`Fetch failed (renamed): ${file.filename}: ${error}`);
      if ((await editionRead(octokit, targetOwner, targetRepo, file.filename)) !== 'absent') {
        newPathNotAbsent.push(file.filename);
      } else if (
        !file.previous_filename ||
        (await editionRead(octokit, targetOwner, targetRepo, file.previous_filename)) === 'absent'
      ) {
        // Under neither name: new to the edition, as a new file that failed is.
        fetchFailedNewFiles.push(file.filename);
      }
    }
  }

  // TOC files
  for (const file of classified.changedTocFiles) {
    try {
      const newContent =
        sourceToc && sourceToc.path === file.filename
          ? sourceToc.content
          : (await fetchFileContent(octokit, sourceOwner, sourceRepo, file.filename, sha)).content;

      let existingFileSha: string | undefined;
      let targetContent: string | undefined;
      try {
        const result = await fetchFileContent(octokit, targetOwner, targetRepo, file.filename);
        existingFileSha = result.sha;
        targetContent = result.content;
      } catch (error) {
        // Only a genuine 404 means "first delivery of this TOC". Any other
        // status must fail the fetch: swallowing it would drop the target's
        // localised captions on a transient error (#254) — the outer catch
        // records it as a fetch error and the run fails loudly.
        const status = (error as { status?: number } | null | undefined)?.status;
        if (status !== 404) {
          throw new Error(
            `Could not read ${file.filename} from ${targetOwner}/${targetRepo} ` +
              `(status ${status ?? 'unknown'}): ${error}`
          );
        }
        core.info(`${file.filename} does not exist in target repo - will create it`);
      }

      filesToSync.push({
        filename: file.filename,
        type: 'toc',
        newContent,
        targetContent,
        existingFileSha,
        isNewFile: !existingFileSha,
      });
    } catch (error) {
      core.error(`Error fetching content for TOC file ${file.filename}: ${error}`);
      fetchErrors.push(`Fetch failed (toc): ${file.filename}: ${error}`);
    }
  }

  // Removed files (markdown + TOC). Only a 404 means the target no longer has
  // one (#396): any other answer leaves that unknown, and reading it as
  // "already gone" passed the run with the file still in the target. GitHub
  // also answers 404 for a repository the token cannot see, so a 404 counts
  // only once the target repo itself reads, as in the scope check.
  let targetRepoRead: Promise<unknown> | undefined;
  const removals = [
    ...classified.removedMarkdownFiles.map((file) => ({ file, lecture: true })),
    ...classified.removedTocFiles.map((file) => ({ file, lecture: false })),
  ];
  for (const { file, lecture } of removals) {
    try {
      let existingFileSha: string | undefined;
      try {
        const result = await fetchFileContent(octokit, targetOwner, targetRepo, file.filename);
        existingFileSha = result.sha;
      } catch (error) {
        const status = (error as { status?: number } | null | undefined)?.status;
        if (status !== 404) {
          throw new Error(
            `Could not read ${file.filename} from ${targetOwner}/${targetRepo} ` +
              `(status ${status ?? 'unknown'}): ${error}`
          );
        }
        targetRepoRead ??= octokit.rest.repos.get({ owner: targetOwner, repo: targetRepo });
        try {
          await targetRepoRead;
        } catch (repoError) {
          const repoStatus = (repoError as { status?: number } | null | undefined)?.status;
          throw new Error(
            `could not read the target repo ${targetOwner}/${targetRepo} ` +
              `(status ${repoStatus ?? 'unknown'}), so its 404 for this file cannot be trusted: ` +
              `${repoError}`
          );
        }
        core.info(`${file.filename} does not exist in target repo`);
      }

      // A lecture already gone can leave its state file behind: the entry
      // without a SHA lets the orchestrator delete that alone.
      if (existingFileSha || lecture) {
        filesToSync.push({
          filename: file.filename,
          type: 'removed',
          existingFileSha,
          isNewFile: false,
        });
      } else {
        absent.push(file.filename);
      }
    } catch (error) {
      core.error(`Error checking removal of ${file.filename}: ${error}`);
      fetchErrors.push(`Fetch failed (removed): ${file.filename}: ${error}`);
    }
  }

  return { files: filesToSync, errors: fetchErrors, fetchFailedNewFiles, absent, newPathNotAbsent };
}

/**
 * Whether the target repo has `filePath`: 'absent' only when it answers 404.
 * Any other failure (rate limit, network, 5xx) is 'unread' — an outage must
 * never remove a live TOC entry, so the caller keeps the entry.
 */
async function editionRead(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  owner: string,
  repo: string,
  filePath: string
): Promise<'found' | 'absent' | 'unread'> {
  try {
    await fetchFileContent(octokit, owner, repo, filePath);
    return 'found';
  } catch (error) {
    return (error as { status?: number } | null)?.status === 404 ? 'absent' : 'unread';
  }
}

/**
 * Fetch source PR title and labels for the translation PR body.
 */
async function fetchSourcePrInfo(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  prNumber: number
): Promise<SourcePrInfo | undefined> {
  try {
    const { data: sourcePr } = await octokit.rest.pulls.get({
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      pull_number: prNumber,
    });
    return {
      title: sourcePr.title,
      labels: sourcePr.labels
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((label: any) => (typeof label === 'string' ? label : label.name || ''))
        .filter((name: string) => name && name !== 'test-translation'),
    };
  } catch (error) {
    core.warning(`Could not fetch source PR details: ${error}`);
    return undefined;
  }
}

/**
 * Fetch existing .translate/state/ file SHAs from the target repo, at `ref`
 * when one is given (rebase mode pins it, #280) and on the default branch
 * otherwise. Sync mode needs them so Octokit can update (rather than create)
 * state files; both modes use them to decide whether a removed or renamed
 * lecture has a state file to delete. Missing state files are silently
 * skipped — they'll be created as new files. The reads carry each file's
 * content, which the orchestrator writes over keeping the keys it does not
 * own (#290), so the state write makes no read of its own.
 */
async function fetchExistingStateShas(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  targetOwner: string,
  targetRepo: string,
  filesToSync: FileToSync[],
  docsFolder: string,
  ref?: string
): Promise<{ shas: Map<string, string>; reads: StateReads }> {
  const shas = new Map<string, string>();
  // What each read returned, for sync's premise check (#420), which needs a
  // state file's content and must tell a missing file from a failed read.
  // The SHAs above keep their old rule: anything but a file is "no SHA".
  const reads: StateReads = new Map();
  const at = ref ? { ref } : {};

  const readState = async (statePath: string): Promise<void> => {
    try {
      const { data } = await octokit.rest.repos.getContent({
        owner: targetOwner,
        repo: targetRepo,
        path: statePath,
        ...at,
      });
      if ('sha' in data) {
        shas.set(statePath, data.sha);
      }
      reads.set(
        statePath,
        'content' in data
          ? { status: 'found', content: Buffer.from(data.content, 'base64').toString('utf-8') }
          : { status: 'error', message: 'not a file' }
      );
    } catch (error) {
      // A 404 means the state file doesn't exist yet: it will be created, or
      // for an old path there is nothing to delete.
      const status = (error as { status?: number } | null | undefined)?.status;
      reads.set(
        statePath,
        status === 404
          ? { status: 'missing' }
          : {
              status: 'error',
              message: `status ${status ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`,
            }
      );
    }
  };

  // Markdown and renamed files write state; a removed file's state is deleted
  const markdownFiles = filesToSync.filter(
    (f) => f.type === 'markdown' || f.type === 'renamed' || f.type === 'removed'
  );

  // Compute docs-folder-relative filenames for state paths (CLI uses docs-relative)
  for (const file of markdownFiles) {
    const docsRelName =
      docsFolder && file.filename.startsWith(docsFolder)
        ? file.filename.slice(docsFolder.length)
        : file.filename;
    await readState(stateFileRelativePath(docsRelName));

    // For renamed files, also fetch the old state file SHA (for deletion)
    if (file.type === 'renamed' && file.previousFilename) {
      const oldDocsRelName =
        docsFolder && file.previousFilename.startsWith(docsFolder)
          ? file.previousFilename.slice(docsFolder.length)
          : file.previousFilename;
      await readState(stateFileRelativePath(oldDocsRelName));
    }
  }

  if (shas.size > 0) {
    core.info(`Found ${shas.size} existing state file(s) in target repo`);
  }

  return { shas, reads };
}

/**
 * Hold back each removed lecture, and each renamed one, whose state file the
 * run would delete but could not read (#396): a removed lecture's, and a
 * renamed lecture's at its old path. The orchestrator deletes one only when
 * its read found it, so going ahead would leave a state file that claims a
 * translation the target no longer has. `reported` names the files whose read
 * another check already reports as an error.
 */
function holdUnreadDeletionStates(
  files: FileToSync[],
  reads: StateReads,
  docsFolder: string,
  targetRepo: string,
  reported: (file: FileToSync) => boolean = () => false
): { files: FileToSync[]; errors: string[] } {
  const kept: FileToSync[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const deletedPath =
      file.type === 'removed' && file.filename.endsWith('.md')
        ? file.filename
        : file.type === 'renamed'
          ? file.previousFilename
          : undefined;
    const statePath = deletedPath ? stateFileFor(deletedPath, docsFolder) : undefined;
    const read = statePath ? reads.get(statePath) : undefined;
    if (statePath && read?.status === 'error' && !reported(file)) {
      errors.push(
        `Fetch failed (state): ${file.filename}: could not read ${statePath} from ${targetRepo} ` +
          `(${read.message}), so whether to delete it is unknown. ` +
          `It was not ${file.type === 'removed' ? 'removed' : 'synced'}.`
      );
      continue;
    }
    kept.push(file);
  }
  return { files: kept, errors };
}

/**
 * Hold back each lecture whose own state file the run would write but could
 * not read (#290): a changed or renamed lecture's, at the path it is written
 * to. The write keeps the keys the existing file holds that the engine does
 * not own, such as an editor's sign-off, so a failed read must not be taken
 * for no file (`D-2026-11-15-only-a-404-means-absent`). `reported` names the
 * files whose read another check already reports as an error. `outcome`
 * ends each error: what became of the lecture. Each held lecture is also
 * returned in `unread`, for its recovery advice.
 */
function holdUnreadWrittenStates(
  files: FileToSync[],
  reads: StateReads,
  docsFolder: string,
  targetRepo: string,
  outcome: string,
  reported: (file: FileToSync) => boolean = () => false
): { files: FileToSync[]; errors: string[]; unread: UnreadState[] } {
  const kept: FileToSync[] = [];
  const errors: string[] = [];
  const unread: UnreadState[] = [];
  for (const file of files) {
    const writes = file.type === 'markdown' || file.type === 'renamed';
    const statePath = writes ? stateFileFor(file.filename, docsFolder) : undefined;
    const read = statePath ? reads.get(statePath) : undefined;
    if (statePath && read?.status === 'error' && !reported(file)) {
      errors.push(
        `Fetch failed (state): ${file.filename}: could not read ${statePath} from ${targetRepo} ` +
          `(${read.message}), so the keys it holds besides the ones sync writes could not be ` +
          `kept. ${outcome}`
      );
      unread.push({ file: file.filename, statePath, status: read.message });
      continue;
    }
    kept.push(file);
  }
  return { files: kept, errors, unread };
}

// =============================================================================
// HELPERS - Post-sync notifications
// =============================================================================

/**
 * Post a success comment on the source PR after sync completes.
 */
async function postSuccessComment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  prNumber: number,
  targetLanguage: string,
  targetRepo: string,
  prUrl: string,
  processedFiles: string[]
): Promise<void> {
  try {
    const fileList = processedFiles.map((f) => `- \`${f}\``).join('\n');
    const body = [
      `### ✅ Translation sync completed (${targetLanguage})`,
      '',
      `**Target repo**: ${targetRepo}`,
      `**Translation PR**: ${prUrl}`,
      `**Files synced** (${processedFiles.length}):`,
      fileList,
    ].join('\n');

    await octokit.rest.issues.createComment({
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      issue_number: prNumber,
      body,
    });
    core.info(`Posted success comment on PR #${prNumber}`);
  } catch (error) {
    core.warning(`Could not post success comment on PR #${prNumber}: ${error}`);
  }
}

/**
 * Tell the author of a `\translate-resync` comment that its command was refused
 * (`validatePREvent`). Each language's run sees the comment and answers for
 * itself, as `postSuccessComment` does. The run passes, since nothing went
 * wrong in it, unless the reply cannot be posted: then its failure is all the
 * commenter can see.
 */
async function refuseResync(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  prNumber: number,
  targetLanguage: string,
  refusedCommand: string
): Promise<void> {
  // The comment's own text: cut to a length, by whole characters, and kept
  // inside its code span.
  const characters = Array.from(refusedCommand.replace(/`/g, "'"));
  const command = characters.slice(0, 60).join('') + (characters.length > 60 ? '…' : '');
  const reason =
    `\`${command}\` is not a command this action knows, so nothing was translated. ` +
    `Comment \`${RESYNC_COMMAND} ${targetLanguage}\` to resync this language, ` +
    `or \`${RESYNC_COMMAND}\` alone to resync every language.`;
  try {
    await octokit.rest.issues.createComment({
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      issue_number: prNumber,
      body: `### Translation resync not run (${targetLanguage})\n\n${reason}`,
    });
    core.warning(`Resync not run: ${reason}`);
  } catch (error) {
    core.setFailed(`Resync not run: ${reason} Could not say so on PR #${prNumber}: ${error}`);
  }
}

/**
 * Close open failure issues for this PR once a sync succeeds.
 *
 * Close-on-recovery is the deliberate half of the issue lifecycle: every failed
 * run opens a fresh issue (deduping at creation is check-then-act, which races
 * under this repo's concurrency — refused in D-2026-07-16), so a recovered PR
 * is where the pile gets cleaned up. Issues are matched by their exact
 * deterministic title, not by label — the label is applied best-effort and may
 * be missing.
 *
 * `resolution` opens the closing comment and says how the PR recovered: with
 * the translation PR a later run opened, or with a later run that passed with
 * nothing to deliver (`nothingToDeliverResolution`, #387).
 */
async function closeFailureIssues(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  prNumber: number,
  targetLanguage: string,
  resolution: string
): Promise<void> {
  try {
    const title = failureIssueTitle(prNumber, targetLanguage);
    const openIssues = await octokit.paginate(octokit.rest.issues.listForRepo, {
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      state: 'open',
      per_page: 100,
    });
    const stale = openIssues.filter(
      (issue: { title: string; pull_request?: unknown }) =>
        issue.title === title && !issue.pull_request
    );

    for (const issue of stale) {
      await octokit.rest.issues.createComment({
        owner: github.context.repo.owner,
        repo: github.context.repo.repo,
        issue_number: issue.number,
        body: `${resolution}\n\nClosing this failure report.`,
      });
      await octokit.rest.issues.update({
        owner: github.context.repo.owner,
        repo: github.context.repo.repo,
        issue_number: issue.number,
        state: 'closed',
        state_reason: 'completed',
      });
      core.info(`Closed recovered failure issue #${issue.number}`);
    }
  } catch (error) {
    core.warning(`Could not close failure issues for PR #${prNumber}: ${error}`);
  }
}

/**
 * How a run that passed with nothing to deliver resolves the PR's failure
 * issues (#387). With no translation PR to cite, it cites this run. It names
 * `sync-scope: existing` only for a scoped run. Outside Actions GITHUB_RUN_ID
 * is unset, `runId` is NaN, and the sentence ends without a link.
 */
function nothingToDeliverResolution(
  prNumber: number,
  targetLanguage: string,
  scoped: boolean
): string {
  const resolution =
    `✅ A later sync for PR #${prNumber} (${targetLanguage}) passed with nothing to deliver ` +
    `to this edition${scoped ? ' (sync-scope: existing)' : ''}`;
  const { serverUrl, runId } = github.context;
  if (!Number.isFinite(runId) || runId <= 0) return `${resolution}.`;
  const { owner, repo } = github.context.repo;
  return `${resolution}: ${serverUrl}/${owner}/${repo}/actions/runs/${runId}`;
}

/**
 * Create a GitHub Issue when sync fails, linked to the source PR.
 */
async function createFailureIssue(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  prNumber: number,
  targetLanguage: string,
  targetRepo: string,
  errors: string[],
  advice: Pick<
    FailureIssueInput,
    | 'docsFolder'
    | 'mergeSha'
    | 'heldBack'
    | 'failedLectures'
    | 'unreadStates'
    | 'stillOpen'
    | 'bibliographyUnread'
    | 'lectureSetUnread'
    | 'heldRemovals'
    | 'folderMoved'
    | 'tocEntries'
  > = { docsFolder: '' }
): Promise<void> {
  try {
    const title = failureIssueTitle(prNumber, targetLanguage);
    // The Recovery section is built in recovery-advice.ts (#281): the CLI
    // route, and a resync only under #276's precondition. Lectures held back
    // by the premise check (#420), and failed lectures it found behind an
    // open translation PR, get their own advice.
    const body = buildFailureIssueBody({
      prNumber,
      targetRepo,
      targetLanguage,
      errors,
      ...advice,
    });

    const { data: issue } = await octokit.rest.issues.create({
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      title,
      body,
    });

    // Best-effort label — may fail if label doesn't exist in the repo
    try {
      await octokit.rest.issues.addLabels({
        owner: github.context.repo.owner,
        repo: github.context.repo.repo,
        issue_number: issue.number,
        labels: [FAILURE_ISSUE_LABEL],
      });
    } catch (labelError) {
      core.warning(
        `Could not add label to failure issue #${issue.number}: ${labelError instanceof Error ? labelError.message : String(labelError)}`
      );
    }

    core.info(`Created failure issue #${issue.number}: ${issue.html_url}`);
  } catch (error) {
    core.warning(`Could not create failure issue: ${error}`);
  }
}

// Run the action
run();

/**
 * Fetch the bibliographies a citation backfill needs (#117).
 *
 * The target's `_config.yml` names them via `bibtex_bibfiles`; the source is
 * read at the same docs-relative paths. Each side is read at its `ref` when one
 * is given: the source at the commit being translated, the target at the base
 * rebase mode pinned (#280). Returns undefined when the target
 * configures no bibliography — correct for editions that have none. (The E2E
 * harness targets DO carry a minimal `_config.yml` + `references.bib` since
 * scenario 27, precisely so this path is exercisable end-to-end.)
 *
 * `rebase` adds what a rebuilt PR brings with it: the bibliographies as its
 * branch has them, and the lectures it carries from there.
 *
 * Fails closed on a configured-but-unreadable bibliography: silently skipping
 * would restore the exact silence this guard exists to remove.
 */
export async function fetchBibliographies(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  source: { owner: string; repo: string; ref?: string },
  target: { owner: string; repo: string; ref?: string },
  docsFolder: string,
  rebase?: { branch: string; carried: Array<{ path: string; content: string }> }
): Promise<BibliographySources | undefined> {
  const configPath = `${docsFolder}_config.yml`;

  let configYaml: string;
  try {
    const { data } = await octokit.rest.repos.getContent({
      owner: target.owner,
      repo: target.repo,
      path: configPath,
      ...(target.ref ? { ref: target.ref } : {}),
    });
    if (!('content' in data)) return undefined;
    configYaml = Buffer.from(data.content, 'base64').toString('utf8');
  } catch (error) {
    // Only a genuine 404 means "this edition has no jupyter-book config", which
    // is a legitimate skip. Any other status — rate limit, 5xx, permissions —
    // must fail the run: swallowing it would disable the guard silently on a
    // transient error, which is the exact failure mode this module removes.
    const status = (error as { status?: number } | null | undefined)?.status;
    if (status !== 404) {
      throw new Error(
        `Could not read ${configPath} from ${target.owner}/${target.repo} ` +
          `(status ${status ?? 'unknown'}): ${error}`
      );
    }
    core.info(`No ${configPath} in target repo — bibliography backfill not applicable`);
    return undefined;
  }

  const bibPaths = parseBibtexBibfiles(configYaml);
  if (bibPaths.length === 0) {
    core.info(`No bibtex_bibfiles in ${configPath} — bibliography backfill not applicable`);
    return undefined;
  }

  const targets: BibFile[] = [];
  const sources: BibFile[] = [];
  const branch: BibFile[] = [];

  for (const rel of bibPaths) {
    const repoPath = `${docsFolder}${rel}`;

    if (rebase) {
      // Without the file the branch has no entry of its own. A failed read
      // cannot say that, and could cost a reviewer's edit, so it stops the rebase.
      const read = await readEditionFile(
        octokit,
        target.owner,
        target.repo,
        repoPath,
        rebase.branch
      );
      if (read.status === 'error') {
        const what = `${repoPath} on ${rebase.branch}`;
        throw new RebaseReadError(
          `Could not read ${what} (${read.message}); branch left untouched`,
          [],
          [],
          [],
          false,
          [{ file: repoPath, read: what, status: read.message }]
        );
      }
      if (read.status === 'found') branch.push({ path: repoPath, content: read.content });
    }

    try {
      const { data } = await octokit.rest.repos.getContent({
        owner: target.owner,
        repo: target.repo,
        path: repoPath,
        ...(target.ref ? { ref: target.ref } : {}),
      });
      if (!('content' in data)) throw new Error('not a file');
      targets.push({
        path: repoPath,
        content: Buffer.from(data.content, 'base64').toString('utf8'),
        sha: data.sha,
      });
    } catch (error) {
      throw new Error(
        `Target ${configPath} configures bibtex_bibfiles '${rel}' but ${repoPath} could not be read: ${error}`
      );
    }

    try {
      const { data } = await octokit.rest.repos.getContent({
        owner: source.owner,
        repo: source.repo,
        path: repoPath,
        ...(source.ref ? { ref: source.ref } : {}),
      });
      if ('content' in data) {
        sources.push({
          path: repoPath,
          content: Buffer.from(data.content, 'base64').toString('utf8'),
        });
      }
    } catch (error) {
      // A source that genuinely lacks this bibliography is not an error:
      // nothing to copy from, and any unresolved key is reported by the
      // planner. A transient failure is a different thing entirely — treating
      // it as "no entries available" would turn it into a misleading
      // "resolves in neither bibliography" error against the wrong cause.
      const status = (error as { status?: number } | null | undefined)?.status;
      if (status !== 404) {
        throw new Error(
          `Could not read ${repoPath} from source ${source.owner}/${source.repo} ` +
            `(status ${status ?? 'unknown'}): ${error}`
        );
      }
      core.info(`Source has no ${repoPath} — nothing to backfill from`);
    }
  }

  core.info(
    `Bibliography: ${targets.length} target file(s), ${sources.length} source file(s) available for backfill`
  );
  return {
    targets,
    sources,
    branch,
    // A carried lecture is new to the edition, so every key it cites is one
    // the PR introduces. State files are carried beside them; they cite nothing.
    carried: rebase?.carried
      .filter((file) => file.path.endsWith('.md'))
      .map((file) => ({ file: file.path, before: '', after: file.content })),
  };
}
