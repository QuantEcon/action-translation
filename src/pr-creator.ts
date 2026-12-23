/**
 * PR Creator - creates translation PRs in the target repository
 *
 * Handles:
 * - Branch creation from default branch
 * - File commits (create/update)
 * - File deletions
 * - PR creation with descriptive body
 * - Label assignment (input labels + source PR labels)
 * - Reviewer assignment
 *
 * Extracted from index.ts for separation of concerns.
 */

import { TranslatedFile } from './types.js';
import { Logger } from './sync-orchestrator.js';
import { SYNC_BRANCH_PREFIX } from './branch-naming.js';
import { getSupportedLanguages } from './language-config.js';
import { ScopeSkip, formatScopeNotice } from './sync-scope.js';
import { LectureSetReport, formatLectureSetNotice } from './sync-lecture-set.js';
import type { ExplainedFileNotice, FailedFileNotice, RenamedTocEntry } from './sync-delivery.js';

// =============================================================================
// INTERFACES
// =============================================================================

/**
 * Configuration for PR creation
 */
export interface PrCreatorConfig {
  targetOwner: string;
  targetRepo: string;
  sourceLanguage: string;
  targetLanguage: string;
  claudeModel: string;
  sourceRepoOwner: string;
  sourceRepoName: string;
  prNumber: number;
  sourceCommitSha: string;
  prLabels: string[];
  prReviewers: string[];
  prTeamReviewers: string[];
}

/**
 * Schema version of the translation-sync-metadata block (#66). Field
 * additions are non-breaking; renames/removals/type changes bump this.
 */
export const SYNC_METADATA_SCHEMA_VERSION = 1;

/**
 * How the "Sections Pending Earlier Translation PR" notice says to recover
 * when the earlier PR is abandoned (#281). Not a resync: resyncing this PR's
 * source PR replays the same diff against the same target and skips the
 * sections again, and resyncing the earlier source PR fails #276's
 * precondition by construction, since a later merge changed the same file.
 */
export const PENDING_SECTIONS_RECOVERY =
  'If that PR is abandoned, recover the lecture with `translate forward -f <file>`, run from ' +
  "a checkout of the source's default branch, where `<file>` is the lecture's path inside the " +
  'docs folder. That regenerates the whole lecture, so on a lecture that has been natively ' +
  'reviewed, add the missing sections by hand instead.';

/**
 * Machine-readable metadata embedded in translation sync PR bodies.
 * Used by rebase mode to reconstruct pipeline inputs, and documented as a
 * public contract for downstream tooling (#66, docs/user/metadata-contract.md).
 */
export interface TranslationSyncMetadata {
  /** Absent on PRs created before v0.22.0; treat absence as version 1. */
  schemaVersion?: number;
  sourceRepo: string;
  /** 0 for CLI forward resync PRs, which have no source PR */
  sourcePR: number;
  /** How the PR was produced. Absent on sync PRs created before this field existed. */
  mode?: 'sync' | 'resync';
  sourceCommitSha: string;
  targetBaseSha: string;
  sourceLanguage: string;
  targetLanguage: string;
  claudeModel: string;
  /**
   * The files the PR delivers, and nothing else (#259): a file the run failed
   * is in `failed`, and a lecture's companions (its state file, bibliography
   * entries) are not listed.
   */
  files: Array<{
    path: string;
    type?: 'markdown' | 'renamed' | 'removed' | 'toc';
    previousPath?: string;
  }>;
  /**
   * The files the run set out to sync and did not deliver, each with its
   * reason (#259), a clause: the error a file failed on is in the PR body and
   * the failure issue, not here, so that the body stays within GitHub's size
   * limit however many files fail. Absent when every file was delivered, and
   * on PRs created before this field existed. Rebase reads only its new files'
   * paths, to keep their entries out of a rebuilt ToC.
   */
  failed?: Array<{
    path: string;
    type?: 'markdown' | 'renamed' | 'removed' | 'toc';
    previousPath?: string;
    /**
     * The edition did not have the file, so the PR's ToC left its entry out
     * (#156). Rebase keeps it out of a rebuilt ToC while the edition still
     * lacks the file. Absent for a file the edition has.
     */
    isNew?: boolean;
    reason: string;
  }>;
}

/**
 * Source PR metadata for PR body and title
 */
export interface SourcePrInfo {
  title: string;
  labels: string[];
}

/**
 * The files a sync run did not deliver, and those it had nothing to change
 * for, from its delivery record (#259), for the PR body's "Files Failed" and
 * "Files With No Change Required" notices and the metadata's `failed`.
 */
export interface DeliveryNotice {
  /** Every file the run set out to sync and did not deliver, existing and new. */
  failed: FailedFileNotice[];
  /** The files that needed no change. */
  explained?: ExplainedFileNotice[];
  /**
   * `_toc.yml` paths the failed new files' entries were removed from (#156).
   * Empty when no TOC was in the run's changeset, so nothing was removed.
   */
  filteredTocPaths: string[];
  /**
   * Entries of the PR's `_toc.yml` that name a failed rename by its new name,
   * which the edition does not have (#259): the body warns that each must be
   * changed back before merging.
   */
  renamedTocEntries?: RenamedTocEntry[];
  /**
   * The title of the failure issue the run opens on the source PR, or
   * undefined when it opens none (test mode).
   */
  failureIssue?: string;
}

/** GitHub refuses a longer PR body, and with it the PR. */
export const MAX_PR_BODY_LENGTH = 65_536;

/** The PR-body heading for the files a sync run did not deliver (#259). */
export const FILES_FAILED_HEADING = '### ⚠️ Files Failed';

/** The PR-body heading for the files a sync run had nothing to change for (#259). */
export const NO_CHANGE_HEADING = '### Files With No Change Required';

/** A file's label in a notice: its path, and for a rename the old one too. */
function fileLabel(file: { path: string; previousPath?: string }): string {
  return file.previousPath
    ? `\`${file.path}\` (renamed from \`${file.previousPath}\`)`
    : `\`${file.path}\``;
}

/**
 * The PR-body notice for the files the run did not deliver, or '' when it
 * delivered every one (#259, `D-2026-08-10-partial-sync-pr-ships-annotated`).
 * Each file gets its reason, and a file that failed in translation the first
 * line of its error, as code so that nothing in it renders or mentions anyone.
 * When a new file failed, it says what became of its `_toc.yml` entry (#156).
 */
export function formatFailedFilesNotice(notice: DeliveryNotice | undefined): string {
  const failed = notice?.failed ?? [];
  if (!notice || failed.length === 0) return '';
  const lines = failed.map((f) => {
    const detail = f.detail ? `: \`${f.detail.replace(/`/g, "'")}\`` : '';
    return `- ❌ ${fileLabel(f)}${f.isNew ? ' (new to the edition)' : ''}: ${f.reason}${detail}`;
  });
  const newOnes = failed.filter((f) => f.isNew).length;
  const single = newOnes === 1;
  let tocSentence = '';
  if (newOnes > 0) {
    const tocs = notice.filteredTocPaths.map((p) => `\`${p}\``).join(', ');
    tocSentence =
      notice.filteredTocPaths.length > 0
        ? `${single ? "The new file's entry has" : "The new files' entries have"} been removed from ${tocs} so the target build stays green. A later sync puts ${single ? 'it' : 'them'} back only if it changes that ToC again, so once ${single ? 'the file is' : 'a file is'} in the edition, add its entry back by hand, where the source's ToC lists it. `
        : `No \`_toc.yml\` was part of this sync, so nothing was removed from it — if the target's TOC already lists ${single ? 'the new file' : 'the new files'}, its build will fail until ${single ? 'it is' : 'they are'} delivered. `;
  }
  const issue = notice.failureIssue
    ? `The error details and recovery steps are in the failure issue this run opens on the source PR, \`${notice.failureIssue}\`: read it before merging.`
    : 'This run is in test mode, so it opens no failure issue: its log has the error details.';
  const one = failed.length === 1;
  const renamed = formatRenamedTocWarning(notice.renamedTocEntries ?? []);
  return `\n\n${FILES_FAILED_HEADING}\n\nThis PR is partial: ${one ? 'the file below was' : 'the files below were'} **not delivered**. It leaves ${one ? 'that file' : 'each'} as the edition has it, and does not advance ${one ? 'its state file' : 'their state files'}. ${tocSentence}${issue}\n\n${lines.join('\n')}${renamed}`;
}

/** `a`, `a and b`, `a, b and c`. */
function andList(items: string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The warning, one paragraph per ToC, that the PR's `_toc.yml` names a failed
 * rename by its new name, or '' when it names none (#259). The ToC comes from
 * the source, so the target build fails on it until the entry is changed back.
 * Repairing the ToC itself is #259's structured merge.
 */
function formatRenamedTocWarning(entries: RenamedTocEntry[]): string {
  const tocs = [...new Set(entries.map((e) => e.toc))];
  return tocs
    .map((toc) => {
      const at = entries.filter((e) => e.toc === toc);
      const one = at.length === 1;
      const listed = andList(at.map((e) => `\`${e.listed}\``));
      const edition = andList(at.map((e) => `\`${e.edition}\``));
      const back = at.map((e) => `\`${e.listed}\` to \`${e.edition}\``).join(', ');
      return (
        `\n\n⚠️ **Change this PR's ToC before merging.** \`${toc}\` comes from the source, so it ` +
        `lists ${listed}, the new ${one ? 'name of a rename' : 'names of renames'} this PR did ` +
        `not deliver, and not ${edition}, the ${one ? 'name' : 'names'} the edition has ` +
        `${one ? 'the lecture' : 'the lectures'} under. The target build fails until ` +
        `${one ? 'the entry is' : 'the entries are'} changed back: ${back}. Do it just before ` +
        "merging: a rebase of this PR takes the source's ToC again and undoes the change. Once " +
        `${one ? 'the rename is' : 'a rename is'} delivered, change ${one ? 'it' : 'its entry'} ` +
        'to the new name again.'
      );
    })
    .join('');
}

/**
 * The PR-body notice for the files the run had nothing to change for, or ''
 * when there are none (#259).
 */
export function formatNoChangeNotice(notice: DeliveryNotice | undefined): string {
  const explained = notice?.explained ?? [];
  if (explained.length === 0) return '';
  const lines = explained.map((f) => `- ${fileLabel(f)}: ${f.reason}`);
  return `\n\n${NO_CHANGE_HEADING}\n\n${lines.join('\n')}`;
}

/**
 * A lecture this PR syncs whose translation was behind an open translation PR
 * in the edition (#420): the "Earlier Translation PR Still Open" notice.
 */
export interface StillOpenNotice {
  /** Source path; for a rename, the new path. */
  file: string;
  /** The source commit the lecture's state file records. */
  stateSha: string;
  /** The open PRs that carry earlier changes to it, as `owner/repo#N`. */
  openPulls: string[];
}

/**
 * The PR-body notice for lectures synced on top of an open translation PR,
 * or '' when there are none.
 */
export function formatStillOpenNotice(lectures: StillOpenNotice[]): string {
  if (lectures.length === 0) return '';
  const lines = lectures.map(
    (l) =>
      `- \`${l.file}\`: translation at source \`${l.stateSha.slice(0, 7)}\`; ` +
      `${l.openPulls.join(', ')} ${l.openPulls.length === 1 ? 'carries' : 'carry'} earlier ` +
      'changes to it'
  );
  return `\n\n### ⚠️ Earlier Translation PR Still Open\n\nThe translation of each lecture below is at an earlier source commit than the English this source PR changed, and an open translation PR carries the changes in between. This PR was built on the translation without them. **Merge the earlier PR first**: once it merges, rebase mode rebuilds this PR on top of it.\n\n${lines.join('\n')}`;
}

/** A state file this PR writes over a file that did not load as a YAML mapping (#290). */
export interface OverwrittenState {
  path: string;
  /** Why, as a clause: `it uses the YAML tag !!timestamp, which state files do not support`. */
  reason: string;
}

/**
 * The PR-body notice for state files this PR writes over a file that did not
 * load as a YAML mapping (#290), or '' when there are none. Each says why,
 * since a file that uses an unsupported tag looks well-formed.
 */
export function formatOverwrittenStatesNotice(states: OverwrittenState[]): string {
  if (states.length === 0) return '';
  const lines = states.map((s) => `- \`${s.path}\`: ${s.reason}`);
  return `\n\n### \u{26a0}\u{fe0f} State Files Overwritten\n\nEach state file below could not be read as a YAML mapping, so this PR writes it afresh: any keys it held besides the ones sync writes, such as a sign-off, are gone. Restore them from the file's history if they matter.\n\n${lines.join('\n')}`;
}

/** Result of PR creation */
export interface PrCreationResult {
  prUrl: string;
  branchName: string;
  prNumber: number;
}

// =============================================================================
// PR CREATOR
// =============================================================================

/**
 * Create a translation PR in the target repository.
 *
 * Creates a branch, commits translated files, deletes removed files,
 * creates a PR with descriptive body, and assigns labels/reviewers.
 *
 * @param octokit - Authenticated Octokit instance with access to target repo
 * @param translatedFiles - Files to create/update in target repo
 * @param filesToDelete - Files to delete from target repo
 * @param config - PR configuration
 * @param logger - Logger instance
 * @param sourcePrInfo - Optional source PR metadata
 * @param delivery - The files the run did not deliver, or had nothing to change for (#259)
 * @param scopeSkipped - Lectures `sync-scope: existing` left out of the run (#344)
 * @param stillOpen - Lectures synced on top of an open translation PR (#420)
 * @param lectureSet - What the lecture set left out or found missing (#449)
 * @param overwrittenStates - State files written over a file that was not a YAML mapping (#290)
 * @returns PR creation result with URL and branch name
 */
export async function createTranslationPR(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  translatedFiles: TranslatedFile[],
  filesToDelete: Array<{ path: string; sha: string }>,
  config: PrCreatorConfig,
  logger: Logger,
  sourcePrInfo?: SourcePrInfo,
  skippedSections?: Map<string, string[]>,
  fileMetadata?: Array<{ path: string; type: string; previousPath?: string }>,
  droppedTargetSections?: Map<string, string[]>,
  delivery?: DeliveryNotice,
  scopeSkipped?: ScopeSkip[],
  stillOpen?: StillOpenNotice[],
  lectureSet?: LectureSetReport,
  overwrittenStates?: OverwrittenState[]
): Promise<PrCreationResult> {
  const { targetOwner, targetRepo } = config;

  // Get default branch of target repo
  const { data: targetRepoData } = await octokit.rest.repos.get({
    owner: targetOwner,
    repo: targetRepo,
  });
  const defaultBranch = targetRepoData.default_branch;

  // Get the SHA of the default branch
  const { data: refData } = await octokit.rest.git.getRef({
    owner: targetOwner,
    repo: targetRepo,
    ref: `heads/${defaultBranch}`,
  });
  const baseSha = refData.object.sha;

  // Create a new branch
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const branchName = `${SYNC_BRANCH_PREFIX}${timestamp}-pr-${config.prNumber}`;

  await octokit.rest.git.createRef({
    owner: targetOwner,
    repo: targetRepo,
    ref: `refs/heads/${branchName}`,
    sha: baseSha,
  });

  logger.info(`Created branch: ${branchName}`);

  // Commit each translated file
  for (const file of translatedFiles) {
    await octokit.rest.repos.createOrUpdateFileContents({
      owner: targetOwner,
      repo: targetRepo,
      path: file.path,
      message: `Update translation: ${file.path}`,
      content: Buffer.from(file.content).toString('base64'),
      branch: branchName,
      sha: file.sha, // Include SHA if updating existing file
    });
    logger.info(`Committed: ${file.path}`);
  }

  // Delete removed files
  for (const file of filesToDelete) {
    await octokit.rest.repos.deleteFile({
      owner: targetOwner,
      repo: targetRepo,
      path: file.path,
      message: `Delete removed file: ${file.path}`,
      branch: branchName,
      sha: file.sha,
    });
    logger.info(`Deleted: ${file.path}`);
  }

  // Build PR body (includes targetBaseSha for rebase cache support)
  const prBody = buildPrBody(
    translatedFiles,
    filesToDelete,
    config,
    sourcePrInfo,
    skippedSections,
    baseSha,
    fileMetadata,
    droppedTargetSections,
    delivery,
    scopeSkipped,
    stillOpen,
    lectureSet,
    overwrittenStates
  );

  // Build PR title
  const prTitle = buildPrTitle(translatedFiles, filesToDelete, config, sourcePrInfo);

  // Create pull request. GitHub can create it and still answer with an error,
  // as when it times out returning the response (#92), so an error here means
  // "unknown", not "not created": the branch name is unique to this run, so a
  // PR whose head is that branch is this run's PR, and is adopted. Only when
  // none turns up is the create's own error thrown.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pr: any;
  try {
    ({ data: pr } = await octokit.rest.pulls.create({
      owner: targetOwner,
      repo: targetRepo,
      title: prTitle,
      body: prBody,
      head: branchName,
      base: defaultBranch,
    }));
    logger.info(`Created PR: ${pr.html_url}`);
  } catch (createError) {
    pr = await findPullForBranch(octokit, targetOwner, targetRepo, branchName, logger);
    if (!pr) throw createError;
    logger.warning(
      `Creating the PR reported an error (${createError instanceof Error ? createError.message : String(createError)}), ` +
        `but PR #${pr.number} exists for branch ${branchName}: adopting it: ${pr.html_url}`
    );
  }

  // Add labels (non-fatal — PR is already created)
  // Retry up to 3 times with delay to handle GitHub API propagation delays
  // (newly-created PRs may temporarily return 404/validation errors when adding labels)
  const labelsToAdd = buildLabelSet(config.prLabels, sourcePrInfo?.labels);
  if (labelsToAdd.length > 0) {
    const maxAttempts = 3;
    const delayMs = 2000;
    let labeled = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await octokit.rest.issues.addLabels({
          owner: targetOwner,
          repo: targetRepo,
          issue_number: pr.number,
          labels: labelsToAdd,
        });
        logger.info(`Added labels: ${labelsToAdd.join(', ')}`);
        labeled = true;
        break;
      } catch (labelError) {
        if (attempt < maxAttempts) {
          logger.info(
            `Label attempt ${attempt}/${maxAttempts} failed, retrying in ${delayMs}ms...`
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        } else {
          logger.warning(
            `Could not add labels to PR #${pr.number} after ${maxAttempts} attempts: ${labelError instanceof Error ? labelError.message : String(labelError)}`
          );
        }
      }
    }
    if (!labeled) {
      logger.warning(
        `PR #${pr.number} created successfully but labels could not be applied. Downstream workflows that filter by label may not trigger.`
      );
    }
  }

  // Request reviewers
  await requestReviewers(octokit, targetOwner, targetRepo, pr.number, config, logger);

  return {
    prUrl: pr.html_url,
    branchName,
    prNumber: pr.number,
  };
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * The PR whose head is `branchName` in the target repo, after `pulls.create`
 * failed (#92), or undefined when none turns up. Up to three lookups, two
 * seconds apart, since a PR GitHub just created may not list at once; a lookup
 * that itself fails counts as one that found nothing.
 */
async function findPullForBranch(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  targetOwner: string,
  targetRepo: string,
  branchName: string,
  logger: Logger
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | undefined> {
  const maxAttempts = 3;
  const delayMs = 2000;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { data } = await octokit.rest.pulls.list({
        owner: targetOwner,
        repo: targetRepo,
        head: `${targetOwner}:${branchName}`,
        state: 'all',
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const found = (data ?? []).find((p: any) => p?.head?.ref === branchName);
      if (found) return found;
      logger.info(`No PR found for branch ${branchName} (lookup ${attempt}/${maxAttempts})`);
    } catch (lookupError) {
      logger.info(
        `Lookup ${attempt}/${maxAttempts} of the PR for branch ${branchName} failed: ` +
          `${lookupError instanceof Error ? lookupError.message : String(lookupError)}`
      );
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return undefined;
}

/**
 * Build the PR body with file change details.
 */
export function buildPrBody(
  translatedFiles: TranslatedFile[],
  filesToDelete: Array<{ path: string; sha: string }>,
  config: PrCreatorConfig,
  sourcePrInfo?: SourcePrInfo,
  skippedSections?: Map<string, string[]>,
  targetBaseSha?: string,
  fileMetadata?: Array<{ path: string; type: string; previousPath?: string }>,
  droppedTargetSections?: Map<string, string[]>,
  delivery?: DeliveryNotice,
  scopeSkipped?: ScopeSkip[],
  stillOpen?: StillOpenNotice[],
  lectureSet?: LectureSetReport,
  overwrittenStates?: OverwrittenState[]
): string {
  const newFiles = translatedFiles.filter((f) => !f.sha);
  const updatedFiles = translatedFiles.filter((f) => f.sha);

  let filesChangedSection = '';
  if (newFiles.length > 0) {
    filesChangedSection +=
      '### Files Added\n' + newFiles.map((f) => `- ✅ \`${f.path}\``).join('\n');
  }
  if (updatedFiles.length > 0) {
    if (filesChangedSection) filesChangedSection += '\n\n';
    filesChangedSection +=
      '### Files Updated\n' + updatedFiles.map((f) => `- ✏️ \`${f.path}\``).join('\n');
  }
  if (filesToDelete.length > 0) {
    if (filesChangedSection) filesChangedSection += '\n\n';
    filesChangedSection +=
      '### Files Deleted\n' + filesToDelete.map((f) => `- ❌ \`${f.path}\``).join('\n');
  }

  const sourcePrTitle = sourcePrInfo?.title || '';
  const { sourceRepoOwner, sourceRepoName, prNumber } = config;

  // Build skipped sections notice (present when earlier translation PRs are unmerged)
  let skippedNotice = '';
  if (skippedSections && skippedSections.size > 0) {
    const lines: string[] = [];
    for (const [file, headings] of skippedSections) {
      // Wrap each heading in backticks (escaped) to neutralize any Markdown syntax
      lines.push(
        `- \`${file}\`: ${headings.map((h) => `\`${h.replace(/`/g, '\\`')}\``).join(', ')}`
      );
    }
    skippedNotice = `\n\n### ⚠️ Sections Pending Earlier Translation PR\n\nThe following sections were **not modified by this source PR** and are missing from the target. They have been omitted from this PR to keep it scoped to the source PR's actual changes. An earlier translation PR should add them. ${PENDING_SECTIONS_RECOVERY}\n\n${lines.join('\n')}`;
  }

  // Build removed target-only sections notice (#90 defect 2): the sync mirrors
  // the source's structure, so a target section with no source counterpart is
  // removed. Correct when upstream deleted it; destructive when a human added
  // it — the reviewer decides, so the removal must be stated, not left as red
  // lines in the diff.
  let droppedNotice = '';
  if (droppedTargetSections && droppedTargetSections.size > 0) {
    const lines: string[] = [];
    for (const [file, headings] of droppedTargetSections) {
      lines.push(
        `- \`${file}\`: ${headings.map((h) => `\`${h.replace(/`/g, '\\`')}\``).join(', ')}`
      );
    }
    droppedNotice = `\n\n### ⚠️ Target-Only Sections Removed\n\nThe following sections exist in the current translation but have **no counterpart in the source document**, so this sync removes them (the translation mirrors the source's structure). If the source deleted these sections, this removal is correct — merge as usual. If they are human-authored additions you want to keep, move them into a target-only file before merging (see [adding content to a translated edition](https://github.com/QuantEcon/action-translation/blob/main/docs/user/faq.md#how-do-i-add-content-to-a-translated-edition-that-isnt-in-the-source)).\n\n${lines.join('\n')}`;
  }

  // Every file the run did not deliver, existing lectures as well as new ones,
  // each with its reason, from the delivery record (#259, #156), and the files
  // it had nothing to change for. Absent when there are none.
  const failedFilesNotice = formatFailedFilesNotice(delivery);
  // The same without the error details, which the failure issue and the run
  // log have, for a body that would be longer than GitHub takes.
  const briefFailedFilesNotice = formatFailedFilesNotice(
    delivery && {
      ...delivery,
      failed: delivery.failed.map((file) => ({ ...file, detail: undefined })),
    }
  );
  const noChangeNotice = formatNoChangeNotice(delivery);

  // Lectures `sync-scope: existing` left out (#344). Absent under `all`, so
  // that body is unchanged; never part of the metadata's `files` below.
  const scopeNotice = formatScopeNotice(scopeSkipped ?? []);

  // Lectures synced on top of an open translation PR (#420). Absent when there
  // are none, so that body is unchanged.
  const stillOpenNotice = formatStillOpenNotice(stillOpen ?? []);

  // Changed files outside the lecture set, lectures taken out of the ToC or
  // added to it with nothing delivered, and includes the edition lacks (#449).
  // Absent when there are none; never part of the metadata's `files` below.
  const lectureSetNotice = lectureSet ? formatLectureSetNotice(lectureSet) : '';

  // State files written over one that was not a YAML mapping (#290): the run
  // log warns, and the editor, who may have kept keys of their own in it,
  // reads it here. Absent when there are none; never part of the metadata.
  const overwrittenNotice = formatOverwrittenStatesNotice(overwrittenStates ?? []);

  // Build machine-readable metadata for rebase mode
  // Use fileMetadata (with type info) if available, otherwise fall back to path-only
  const metadataFiles: TranslationSyncMetadata['files'] = fileMetadata
    ? fileMetadata.map((f) => {
        const entry: TranslationSyncMetadata['files'][0] = {
          path: f.path,
          type: f.type as TranslationSyncMetadata['files'][0]['type'],
        };
        if (f.previousPath) entry.previousPath = f.previousPath;
        return entry;
      })
    : [
        ...translatedFiles.map((f) => ({ path: f.path })),
        ...filesToDelete.map((f) => ({ path: f.path })),
      ];

  const metadata: TranslationSyncMetadata = {
    schemaVersion: SYNC_METADATA_SCHEMA_VERSION,
    sourceRepo: `${sourceRepoOwner}/${sourceRepoName}`,
    sourcePR: prNumber,
    mode: 'sync',
    sourceCommitSha: config.sourceCommitSha,
    targetBaseSha: targetBaseSha || '',
    sourceLanguage: config.sourceLanguage,
    targetLanguage: config.targetLanguage,
    claudeModel: config.claudeModel,
    files: metadataFiles,
  };
  // The files not delivered, for a reader of the metadata (#259); absent when
  // every file was delivered, so that body is unchanged.
  if (delivery && delivery.failed.length > 0) {
    metadata.failed = delivery.failed.map((f) => ({
      path: f.path,
      type: f.type,
      ...(f.previousPath ? { previousPath: f.previousPath } : {}),
      ...(f.isNew ? { isNew: true } : {}),
      reason: f.reason,
    }));
  }

  // `<` and `>` are written as JSON escapes, so that no text the block holds,
  // such as a quoted `-->`, ends the HTML comment early. The fields hold
  // paths, SHAs and fixed clauses, which have neither, so their text is as it was.
  const metadataJson = JSON.stringify(metadata, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
  const metadataBlock = `<!-- translation-sync-metadata\n${metadataJson}\n-->`;

  const withFailedFiles = (notice: string) => `## Automated Translation Sync

This PR contains automated translations from [${sourceRepoOwner}/${sourceRepoName}](https://github.com/${sourceRepoOwner}/${sourceRepoName}).

### Source PR
**[#${prNumber}${sourcePrTitle ? ` - ${sourcePrTitle}` : ''}](https://github.com/${sourceRepoOwner}/${sourceRepoName}/pull/${prNumber})**

${filesChangedSection}${notice}${noChangeNotice}${stillOpenNotice}${skippedNotice}${droppedNotice}${scopeNotice}${lectureSetNotice}${overwrittenNotice}

### Details
- **Source Language**: ${config.sourceLanguage}
- **Target Language**: ${config.targetLanguage}
- **Model**: ${config.claudeModel}

---
*This PR was created automatically by the [translation action](https://github.com/quantecon/action-translation).*

${metadataBlock}`;

  const body = withFailedFiles(failedFilesNotice);
  return body.length <= MAX_PR_BODY_LENGTH ? body : withFailedFiles(briefFailedFilesNotice);
}

/**
 * Build the PR title.
 */
export function buildPrTitle(
  translatedFiles: TranslatedFile[],
  filesToDelete: Array<{ path: string; sha: string }>,
  config: PrCreatorConfig,
  sourcePrInfo?: SourcePrInfo
): string {
  if (sourcePrInfo?.title) {
    return `🌐 [translation-sync] ${sourcePrInfo.title}`;
  }

  // Fallback: list files changed
  const allFiles = [...translatedFiles.map((f) => f.path), ...filesToDelete.map((f) => f.path)];
  let titleFileList: string;
  if (allFiles.length === 1) {
    titleFileList = allFiles[0];
  } else if (allFiles.length === 2) {
    titleFileList = `${allFiles[0]} + 1 more`;
  } else {
    titleFileList = `${allFiles.length} files`;
  }
  return `🌐 [translation-sync] ${titleFileList}`;
}

/**
 * Build the set of labels to add to the PR.
 * Combines input labels with source PR labels (excluding source-specific ones).
 */
export function buildLabelSet(inputLabels: string[], sourcePrLabels?: string[]): string[] {
  const labelsToAdd = new Set<string>();

  for (const label of inputLabels) {
    labelsToAdd.add(label);
  }

  if (sourcePrLabels) {
    for (const label of sourcePrLabels) {
      labelsToAdd.add(label);
    }
  }

  return Array.from(labelsToAdd);
}

/**
 * Request reviewers on the PR.
 */
async function requestReviewers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  octokit: any,
  targetOwner: string,
  targetRepo: string,
  prNumber: number,
  config: PrCreatorConfig,
  logger: Logger
): Promise<void> {
  if (config.prReviewers.length === 0 && config.prTeamReviewers.length === 0) {
    return;
  }

  try {
    const reviewRequest: { reviewers?: string[]; team_reviewers?: string[] } = {};
    if (config.prReviewers.length > 0) {
      reviewRequest.reviewers = config.prReviewers;
    }
    if (config.prTeamReviewers.length > 0) {
      reviewRequest.team_reviewers = config.prTeamReviewers;
    }

    await octokit.rest.pulls.requestReviewers({
      owner: targetOwner,
      repo: targetRepo,
      pull_number: prNumber,
      ...reviewRequest,
    });

    const reviewersList = [];
    if (config.prReviewers.length > 0) {
      reviewersList.push(`users: ${config.prReviewers.join(', ')}`);
    }
    if (config.prTeamReviewers.length > 0) {
      reviewersList.push(`teams: ${config.prTeamReviewers.join(', ')}`);
    }
    logger.info(`Requested reviewers: ${reviewersList.join('; ')}`);
  } catch (reviewerError) {
    // Don't fail the entire action if reviewer request fails
    logger.warning(
      `Could not request reviewers: ${reviewerError instanceof Error ? reviewerError.message : String(reviewerError)}`
    );
  }
}

// =============================================================================
// METADATA PARSER
// =============================================================================

/**
 * Parse machine-readable translation sync metadata from a PR body.
 * Returns undefined if no metadata block is found or parsing fails.
 *
 * Used by rebase mode to reconstruct pipeline inputs from existing PRs.
 */
export function parseTranslationSyncMetadata(prBody: string): TranslationSyncMetadata | undefined {
  const match = prBody.match(/<!-- translation-sync-metadata\r?\n([\s\S]*?)\r?\n-->/);
  if (!match) return undefined;

  try {
    const parsed = JSON.parse(match[1]);

    // Validate required fields
    if (
      typeof parsed.sourceRepo !== 'string' ||
      typeof parsed.sourcePR !== 'number' ||
      typeof parsed.sourceCommitSha !== 'string' ||
      typeof parsed.sourceLanguage !== 'string' ||
      typeof parsed.targetLanguage !== 'string' ||
      typeof parsed.claudeModel !== 'string' ||
      !Array.isArray(parsed.files)
    ) {
      return undefined;
    }

    // targetBaseSha is optional for backward compatibility with pre-cache PRs
    if (!parsed.targetBaseSha) {
      parsed.targetBaseSha = '';
    }

    return parsed as TranslationSyncMetadata;
  } catch {
    return undefined;
  }
}

/** The file types `files[].type` may name (docs/user/metadata-contract.md). */
const SYNC_METADATA_FILE_TYPES: ReadonlySet<string> = new Set([
  'markdown',
  'renamed',
  'removed',
  'toc',
]);

/** Where the per-lecture state files live, which a PR may carry beside its lectures. */
const STATE_FOLDER = '.translate/state/';

const FULL_SHA = /^[0-9a-f]{40}$/i;
const REPO_FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

/** Whether `name` is a repository's `owner/repo`, as GitHub allows them. */
export function isRepoFullName(name: string): boolean {
  const repoName = name.split('/')[1];
  return REPO_FULL_NAME.test(name) && repoName !== '.' && repoName !== '..';
}

/**
 * Whether a block's well-formed `sourceRepo` is not `sourceRepo`, the
 * workflow's source repository (#495). GitHub's names are compared
 * case-insensitively; `''` (the workflow names none) matches anything.
 */
export function namesAnotherSource(blockSourceRepo: string, sourceRepo: string): boolean {
  return (
    sourceRepo !== '' &&
    isRepoFullName(blockSourceRepo) &&
    blockSourceRepo.toLowerCase() !== sourceRepo.toLowerCase()
  );
}
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
/**
 * The form of a Claude model ID. Sync and `translate forward` only warn on a
 * model `VALID_MODEL_PATTERNS` does not list, so a block may carry a newer one;
 * rebase warns too (`isRecognizedModel`), and refuses only what is not an ID.
 */
const CLAUDE_MODEL_ID = /^claude-[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
/**
 * What `translate forward` records as the source commit when the source file
 * has no git history (`forward.ts`); a resync block may carry it.
 */
const UNKNOWN_SOURCE_SHA = 'unknown';

/**
 * The problems with one metadata path, or none: the canonical repo-relative form
 * the contract promises (no leading `/`, no backslash, no empty, `.` or `..`
 * segment, no control character), inside `docsFolder` or the state folder, and
 * never under `.github/`.
 */
function metadataPathProblems(field: string, path: unknown, docsFolder: string): string[] {
  if (typeof path !== 'string' || path === '') return [`${field} is not a non-empty string`];
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) {
    return [`${field} ${JSON.stringify(path)} contains a control character or a backslash`];
  }
  if (path.startsWith('/')) return [`${field} ${JSON.stringify(path)} is absolute`];
  if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return [`${field} ${JSON.stringify(path)} is not in canonical form`];
  }
  if (path.toLowerCase().startsWith('.github/')) {
    return [`${field} ${JSON.stringify(path)} is under .github/`];
  }
  if (docsFolder !== '' && !path.startsWith(docsFolder) && !path.startsWith(STATE_FOLDER)) {
    return [
      `${field} ${JSON.stringify(path)} is outside the docs folder (${docsFolder}) and ${STATE_FOLDER}`,
    ];
  }
  return [];
}

/**
 * Check a parsed `translation-sync-metadata` block before rebase mode acts on
 * it, and return every problem found (empty when it may be used).
 *
 * The block comes from a PR body, which whoever opened the PR wrote. Rebase
 * acts only on PRs whose head branch is in the edition itself and that target
 * its default branch (see `isOwnTranslationPull`); this is the second check, so
 * that a block naming a path outside the lectures, a malformed commit or source,
 * or something that is not a model ID never reaches a fetch, a model call or a
 * commit. The blocks the writers produce (sync's `createTranslationPR`, the
 * CLI's `buildForwardSyncMetadata`) pass, given a Claude model ID.
 *
 * @param docsFolder - The rebase run's normalised docs folder (`lectures/`,
 *   or `''` for an edition whose lectures sit at the root).
 * @param sourceRepo - The edition's source repository, from the workflow's
 *   `source-repo` input, or `''` to check no repository: the workflow names
 *   none, or the PR is never rebuilt from its block's source (a `translate
 *   forward` PR). A block naming another repository fails (#495); GitHub's
 *   names are compared case-insensitively.
 */
export function validateSyncMetadata(
  metadata: TranslationSyncMetadata,
  docsFolder: string,
  sourceRepo = ''
): string[] {
  const problems: string[] = [];
  if (!isRepoFullName(metadata.sourceRepo)) {
    problems.push(`sourceRepo ${JSON.stringify(metadata.sourceRepo)} is not owner/repo`);
  } else if (namesAnotherSource(metadata.sourceRepo, sourceRepo)) {
    problems.push(
      `sourceRepo ${JSON.stringify(metadata.sourceRepo)} is not this edition's source ` +
        `repository, ${sourceRepo} (the rebase workflow's source-repo)`
    );
  }
  if (!Number.isInteger(metadata.sourcePR) || metadata.sourcePR < 0) {
    problems.push(`sourcePR ${JSON.stringify(metadata.sourcePR)} is not a whole number`);
  }
  if (metadata.mode !== undefined && metadata.mode !== 'sync' && metadata.mode !== 'resync') {
    problems.push(`mode ${JSON.stringify(metadata.mode)} is not "sync" or "resync"`);
  }
  const unknownResyncSource =
    metadata.mode === 'resync' && metadata.sourceCommitSha === UNKNOWN_SOURCE_SHA;
  if (!FULL_SHA.test(metadata.sourceCommitSha) && !unknownResyncSource) {
    problems.push(
      `sourceCommitSha ${JSON.stringify(metadata.sourceCommitSha)} is not a full commit SHA`
    );
  }
  if (
    metadata.targetBaseSha !== '' &&
    !(typeof metadata.targetBaseSha === 'string' && FULL_SHA.test(metadata.targetBaseSha))
  ) {
    problems.push(
      `targetBaseSha ${JSON.stringify(metadata.targetBaseSha)} is not a full commit SHA`
    );
  }
  if (!LANGUAGE_CODE.test(metadata.sourceLanguage)) {
    problems.push(
      `sourceLanguage ${JSON.stringify(metadata.sourceLanguage)} is not a language code`
    );
  }
  if (!getSupportedLanguages().includes(metadata.targetLanguage.toLowerCase())) {
    problems.push(
      `targetLanguage ${JSON.stringify(metadata.targetLanguage)} is not a supported language`
    );
  }
  if (!CLAUDE_MODEL_ID.test(metadata.claudeModel)) {
    problems.push(`claudeModel ${JSON.stringify(metadata.claudeModel)} is not a Claude model ID`);
  }
  if (metadata.files.length === 0) {
    problems.push('files is empty');
  }
  metadata.files.forEach((entry, index) => {
    const at = `files[${index}]`;
    if (entry === null || typeof entry !== 'object') {
      problems.push(`${at} is not an object`);
      return;
    }
    problems.push(...metadataPathProblems(`${at}.path`, entry.path, docsFolder));
    if (entry.type !== undefined && !SYNC_METADATA_FILE_TYPES.has(entry.type as string)) {
      problems.push(`${at}.type ${JSON.stringify(entry.type)} is not one of the contract's types`);
    }
    if (
      entry.type === 'toc' &&
      typeof entry.path === 'string' &&
      entry.path.split('/').pop() !== '_toc.yml'
    ) {
      problems.push(`${at} is a toc entry for ${JSON.stringify(entry.path)}, not a _toc.yml`);
    }
    if (entry.previousPath !== undefined) {
      problems.push(...metadataPathProblems(`${at}.previousPath`, entry.previousPath, docsFolder));
    }
  });
  // Rebase reads a failed new lecture's path, to keep it out of a rebuilt ToC
  // (#259), so the same checks apply to it.
  if (metadata.failed !== undefined) {
    if (!Array.isArray(metadata.failed)) {
      problems.push('failed is not an array');
    } else {
      metadata.failed.forEach((entry, index) => {
        const at = `failed[${index}]`;
        if (entry === null || typeof entry !== 'object') {
          problems.push(`${at} is not an object`);
          return;
        }
        problems.push(...metadataPathProblems(`${at}.path`, entry.path, docsFolder));
        if (entry.isNew !== undefined && typeof entry.isNew !== 'boolean') {
          problems.push(`${at}.isNew ${JSON.stringify(entry.isNew)} is not true or false`);
        }
      });
    }
  }
  return problems;
}
