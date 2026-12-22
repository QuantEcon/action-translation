import * as core from '@actions/core';
import { ActionInputs, ReviewInputs, RebaseInputs } from './types.js';
import { validateLanguageCode, getSupportedLanguages } from './language-config.js';
import { DEFAULT_CLAUDE_MODEL, VALID_MODEL_PATTERNS } from './models.js';
import { parseBibliographyMode } from './bibliography.js';
import { isRepoFullName } from './pr-creator.js';
import {
  AUTO_MERGE_MODES,
  AutoMergeMode,
  REVIEW_TRIGGER_LABEL,
  SYNC_PR_LABELS,
  SYNC_SCOPES,
  SyncScope,
} from './contracts.js';

/**
 * Validate Claude model name (warning only — the model is still used).
 * Recognized patterns live in ./models.ts alongside DEFAULT_CLAUDE_MODEL.
 */
function validateClaudeModel(model: string): void {
  const isValid = VALID_MODEL_PATTERNS.some((pattern) => pattern.test(model));
  if (!isValid) {
    core.warning(
      `Unrecognized Claude model: '${model}'. ` +
        `Expected patterns like 'claude-sonnet-5' or 'claude-sonnet-4-5-YYYYMMDD'. ` +
        `The model will still be used, but verify it's correct.`
    );
  }
}

/**
 * Get the action mode (sync, review, or rebase)
 */
export function getMode(): 'sync' | 'review' | 'rebase' {
  const mode = core.getInput('mode', { required: true });
  if (!mode) {
    throw new Error(`Missing required input: 'mode'. Expected 'sync', 'review', or 'rebase'.`);
  }
  if (mode !== 'sync' && mode !== 'review' && mode !== 'rebase') {
    throw new Error(`Invalid mode: '${mode}'. Expected 'sync', 'review', or 'rebase'.`);
  }
  return mode;
}

/**
 * Get and validate action inputs for SYNC mode
 */
export function getInputs(): ActionInputs {
  const targetRepo = core.getInput('target-repo', { required: true });
  const targetLanguage = core.getInput('target-language', { required: true });
  // Handle docs-folder: '.' means root level (empty string for no prefix filter)
  const docsFolderInput = core.getInput('docs-folder', { required: false });
  const docsFolder = docsFolderInput === '.' || docsFolderInput === '/' ? '' : docsFolderInput;
  const sourceLanguage = core.getInput('source-language', { required: false }) || 'en';
  const glossaryPath = core.getInput('glossary-path', { required: false }) || ''; // Empty by default - uses built-in
  const anthropicApiKey = core.getInput('anthropic-api-key', { required: true });
  const claudeModel = core.getInput('claude-model', { required: false }) || DEFAULT_CLAUDE_MODEL;
  const githubToken = core.getInput('github-token', { required: true });

  // Citations a sync introduces need their bibliography entries (#117). An
  // unrecognised value throws rather than defaulting — a disabled guard looks
  // exactly like a passing one until a target repo stops building.
  const bibliographyMode = parseBibliographyMode(
    core.getInput('bibliography', { required: false })
  );

  // Which changed lectures the sync may touch (#344). An unrecognised value
  // throws rather than defaulting: a typo that fell back to `all` would
  // translate in full every lecture a partial edition has not reviewed yet.
  const syncScopeRaw = core.getInput('sync-scope', { required: false }) || SYNC_SCOPES[0];
  if (!SYNC_SCOPES.includes(syncScopeRaw as SyncScope)) {
    throw new Error(
      `Invalid sync-scope: '${syncScopeRaw}'. Expected ${SYNC_SCOPES.map((s) => `'${s}'`).join(' or ')}.`
    );
  }
  const syncScope = syncScopeRaw as SyncScope;

  const prLabelsRaw = core.getInput('pr-labels', { required: false }) || SYNC_PR_LABELS.join(',');
  const prLabels = prLabelsRaw
    .split(',')
    .map((l: string) => l.trim())
    .filter((l: string) => l.length > 0);

  // A custom label set that drops the trigger label produces PRs no review
  // workflow ever fires on — the same silent no-review outcome as a missing
  // `labeled` trigger, from the other side of the contract.
  if (!prLabels.includes(REVIEW_TRIGGER_LABEL)) {
    core.warning(
      `pr-labels omits '${REVIEW_TRIGGER_LABEL}' — review workflows gate on that label, so translation PRs will not be reviewed`
    );
  }

  const prReviewersRaw = core.getInput('pr-reviewers', { required: false }) || '';
  const prReviewers = prReviewersRaw
    .split(',')
    .map((r: string) => r.trim())
    .filter((r: string) => r.length > 0);

  const prTeamReviewersRaw = core.getInput('pr-team-reviewers', { required: false }) || '';
  const prTeamReviewers = prTeamReviewersRaw
    .split(',')
    .map((t: string) => t.trim())
    .filter((t: string) => t.length > 0);

  // Test mode: use PR head instead of merge commit
  const testModeRaw = core.getInput('test-mode', { required: false }) || 'false';
  const testMode = testModeRaw.toLowerCase() === 'true';

  // Validate target repo format
  if (!targetRepo.includes('/')) {
    throw new Error(`Invalid target-repo format: ${targetRepo}. Expected format: owner/repo`);
  }

  // Validate target language is supported
  validateLanguageCode(targetLanguage);

  // Validate Claude model (warning only, doesn't throw)
  validateClaudeModel(claudeModel);

  // Ensure docs folder ends with / (unless it's empty string for root level)
  const normalizedDocsFolder =
    docsFolder === '' ? '' : docsFolder.endsWith('/') ? docsFolder : `${docsFolder}/`;

  return {
    targetRepo,
    targetLanguage,
    docsFolder: normalizedDocsFolder,
    sourceLanguage,
    glossaryPath,
    anthropicApiKey,
    claudeModel,
    githubToken,
    prLabels,
    prReviewers,
    prTeamReviewers,
    testMode,
    bibliographyMode,
    syncScope,
  };
}

/**
 * Get and validate action inputs for REBASE mode
 */
export function getRebaseInputs(): RebaseInputs {
  // Handle docs-folder: '.' means root level (empty string for no prefix filter)
  const docsFolderInput = core.getInput('docs-folder', { required: false });
  const docsFolder = docsFolderInput === '.' || docsFolderInput === '/' ? '' : docsFolderInput;

  const glossaryPath = core.getInput('glossary-path', { required: false }) || '';
  const anthropicApiKey = core.getInput('anthropic-api-key', { required: true });
  const githubToken = core.getInput('github-token', { required: true });

  // Ensure docs folder ends with / (unless it's empty string for root level)
  const normalizedDocsFolder =
    docsFolder === '' ? '' : docsFolder.endsWith('/') ? docsFolder : `${docsFolder}/`;

  // Optional for now, so that no edition's rebase workflow fails before it names
  // one; runRebase warns when it is absent (#495).
  const sourceRepo = core.getInput('source-repo', { required: false }).trim();
  if (sourceRepo !== '' && !isRepoFullName(sourceRepo)) {
    throw new Error(`Invalid source-repo format: ${sourceRepo}. Expected format: owner/repo`);
  }

  return {
    docsFolder: normalizedDocsFolder,
    glossaryPath,
    anthropicApiKey,
    githubToken,
    rebaseStaleSiblings:
      core.getInput('rebase-stale-siblings', { required: false }).toLowerCase() === 'true',
    bibliographyMode: parseBibliographyMode(core.getInput('bibliography', { required: false })),
    sourceRepo,
  };
}

/**
 * Get and validate action inputs for REVIEW mode
 */
export function getReviewInputs(): ReviewInputs {
  const sourceRepo = core.getInput('source-repo', { required: true });
  const maxSuggestionsRaw = core.getInput('max-suggestions', { required: false }) || '5';
  const maxSuggestions = parseInt(maxSuggestionsRaw, 10);

  if (isNaN(maxSuggestions) || maxSuggestions < 0) {
    throw new Error(
      `Invalid max-suggestions: '${maxSuggestionsRaw}'. Expected a non-negative integer.`
    );
  }

  // Handle docs-folder: '.' means root level (empty string for no prefix filter)
  const docsFolderInput = core.getInput('docs-folder', { required: false });
  const docsFolder = docsFolderInput === '.' || docsFolderInput === '/' ? '' : docsFolderInput;

  const sourceLanguage = core.getInput('source-language', { required: false }) || 'en';
  const glossaryPath = core.getInput('glossary-path', { required: false }) || '';
  const anthropicApiKey = core.getInput('anthropic-api-key', { required: true });
  const claudeModel = core.getInput('claude-model', { required: false }) || DEFAULT_CLAUDE_MODEL;
  const githubToken = core.getInput('github-token', { required: true });
  const autoMergeModeRaw =
    core.getInput('auto-merge-mode', { required: false }) || AUTO_MERGE_MODES[0];

  // Validate source repo format
  if (!sourceRepo.includes('/')) {
    throw new Error(`Invalid source-repo format: ${sourceRepo}. Expected format: owner/repo`);
  }

  // Shadow is the only gate mode that exists; `active` ships with Stage 5 of
  // the human-review plan (#103) and must fail loudly, not silently no-op.
  if (autoMergeModeRaw === 'active') {
    throw new Error(
      "auto-merge-mode 'active' is not implemented — the active gate ships with a later release (#103); use 'shadow'"
    );
  }
  if (!AUTO_MERGE_MODES.includes(autoMergeModeRaw as AutoMergeMode)) {
    throw new Error(
      `Invalid auto-merge-mode: '${autoMergeModeRaw}'. Expected ${AUTO_MERGE_MODES.map((m) => `'${m}'`).join(' or ')}.`
    );
  }
  const autoMergeMode = autoMergeModeRaw as AutoMergeMode;

  // Validate Claude model (warning only, doesn't throw)
  validateClaudeModel(claudeModel);

  // Ensure docs folder ends with / (unless it's empty string for root level)
  const normalizedDocsFolder =
    docsFolder === '' ? '' : docsFolder.endsWith('/') ? docsFolder : `${docsFolder}/`;

  return {
    sourceRepo,
    maxSuggestions,
    docsFolder: normalizedDocsFolder,
    sourceLanguage,
    glossaryPath,
    anthropicApiKey,
    claudeModel,
    githubToken,
    autoMergeMode,
  };
}

/** Result of PR event validation */
export interface PREventResult {
  merged: boolean;
  prNumber: number;
  isTestMode: boolean;
  isResync: boolean;
  resyncLanguage?: string;
  /** The line of a resync command that is refused, as the comment wrote it. Nothing runs. */
  refusedCommand?: string;
}

/** The magic comment that triggers a resync */
export const RESYNC_COMMAND = '\\translate-resync';

/**
 * True when a merged PR landed on the repository's default branch.
 *
 * Sync mode translates what reaches the published edition, and only the
 * default branch is published. A PR merged into a long-lived work branch (a
 * theme migration on `jb2`, QuantEcon/lecture-python-programming#629) carries
 * changes the edition does not yet show, and forwarding it opened translation
 * PRs in every target repo. The workflow template filters `branches: [main]`
 * at the trigger, but the `issue_comment` path has no such filter and deployed
 * copies predate it, so the action checks as well.
 *
 * Compared against the repository's default branch rather than a hard-coded
 * `main` so a `master` edition is unaffected. An unknown default branch or
 * base ref cannot be checked and passes with a warning: blocking production
 * on a payload shape this code has not seen would be the worse failure.
 */
export function mergedIntoDefaultBranch(
  baseRef: string | undefined,
  defaultBranch: string | undefined,
  prNumber: number
): boolean {
  if (!defaultBranch) {
    core.warning(
      `Could not determine the repository default branch; assuming PR #${prNumber} landed on it.`
    );
    return true;
  }
  if (!baseRef) {
    core.warning(
      `Could not determine the base branch of PR #${prNumber}; assuming it landed on '${defaultBranch}'.`
    );
    return true;
  }
  if (baseRef !== defaultBranch) {
    core.info(
      `PR #${prNumber} was merged into '${baseRef}', not the default branch '${defaultBranch}'. ` +
        `Skipping sync — only merges into the default branch are translated.`
    );
    return false;
  }
  return true;
}

/**
 * Validate that the event is a merged PR, test mode label, or resync comment (SYNC mode)
 *
 * Supported triggers:
 * - pull_request[closed] + merged — normal sync
 * - pull_request[labeled] with test-translation — test mode
 * - issue_comment[created] with \translate-resync — resync on merged PR
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function validatePREvent(context: any, testMode: boolean): PREventResult {
  const { eventName, payload } = context;

  // Handle issue_comment events (resync trigger)
  if (eventName === 'issue_comment') {
    return validateResyncComment(payload);
  }

  // Handle pull_request events only
  if (eventName !== 'pull_request') {
    throw new Error(
      `This action only works on pull_request or issue_comment events. Got: ${eventName}. ` +
        `For manual testing, add the 'test-translation' label to a PR instead of using workflow_dispatch.`
    );
  }

  // Test mode: triggered by label, use PR head (not merged)
  if (testMode || (payload.action === 'labeled' && payload.label?.name === 'test-translation')) {
    const prNumber = payload.pull_request?.number;
    if (!prNumber) {
      throw new Error('Could not determine PR number from event payload');
    }
    core.info(`🧪 Running in TEST mode for PR #${prNumber} (using PR head commit, not merge)`);
    return { merged: true, prNumber, isTestMode: true, isResync: false }; // merged=true to continue processing
  }

  // Production mode: must be closed and merged
  if (payload.action !== 'closed') {
    throw new Error(
      `This action only runs when PRs are closed or labeled with test-translation. Got action: ${payload.action}`
    );
  }

  const merged = payload.pull_request?.merged === true;
  const prNumber = payload.pull_request?.number;

  if (!prNumber) {
    throw new Error('Could not determine PR number from event payload');
  }

  if (!merged) {
    core.info('PR was closed but not merged. Skipping sync.');
    return { merged: false, prNumber, isTestMode: false, isResync: false };
  }

  // A merge into any other branch is not a publication event — see
  // mergedIntoDefaultBranch for the incident that put this here.
  if (
    !mergedIntoDefaultBranch(
      payload.pull_request?.base?.ref,
      payload.repository?.default_branch,
      prNumber
    )
  ) {
    return { merged: false, prNumber, isTestMode: false, isResync: false };
  }

  core.info(`🚀 Running in PRODUCTION mode for merged PR #${prNumber}`);
  return { merged, prNumber, isTestMode: false, isResync: false };
}

/** Trusted author associations that can trigger resync */
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * Validate an issue_comment event as a \translate-resync trigger.
 * Returns merged=false (no-op) for non-matching comments so the workflow exits cleanly.
 * Only throws for truly unexpected states (missing PR number).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function validateResyncComment(payload: any): PREventResult {
  const noOp: PREventResult = { merged: false, prNumber: 0, isTestMode: false, isResync: false };

  // Only respond to newly created comments
  if (payload.action !== 'created') {
    core.info(
      `Ignoring issue_comment action: ${payload.action}. Only 'created' is supported for resync.`
    );
    return noOp;
  }

  // Must be a PR (issues have no pull_request key)
  if (!payload.issue?.pull_request) {
    core.info('Ignoring issue_comment on an issue (not a pull request). Resync only works on PRs.');
    return noOp;
  }

  const commentBody = (payload.comment?.body || '').trim();
  if (!commentBody.startsWith(RESYNC_COMMAND)) {
    core.info('Ignoring issue_comment without resync command.');
    return noOp;
  }

  // Parse optional language argument: \translate-resync fa
  // Only the first line is the command. A note below it is prose, and may well
  // start with a language's code. (`trim` also takes the carriage return of a
  // comment with CRLF line breaks.)
  const commandLine = commentBody.split('\n', 1)[0].trim();
  const [command, argument, ...rest] = commandLine.split(/\s+/);
  const requestedLang = rest.length === 0 ? argument?.toLowerCase() : undefined;
  const resyncLanguage =
    requestedLang && getSupportedLanguages().includes(requestedLang) ? requestedLang : undefined;

  // Authorization: only trusted actors can trigger resync
  const association = payload.comment?.author_association || '';
  if (!TRUSTED_ASSOCIATIONS.has(association)) {
    core.warning(
      `Ignoring \\translate-resync from user with association '${association}'. ` +
        `Only OWNER, MEMBER, and COLLABORATOR can trigger resync.`
    );
    return noOp;
  }

  const prNumber = payload.issue?.number;
  if (!prNumber) {
    throw new Error('Could not determine PR number from issue_comment payload');
  }

  // The command takes one supported language, or nothing. Anything else on its
  // line asks for something other than what would run: a mistyped language would
  // resync, and bill, every one, and of two languages only the first. Refuse it.
  if (commandLine !== RESYNC_COMMAND && !(command === RESYNC_COMMAND && resyncLanguage)) {
    return {
      merged: false,
      prNumber,
      isTestMode: false,
      isResync: true,
      refusedCommand: commandLine,
    };
  }

  // Note: issue_comment payload doesn't include merged status directly.
  // The caller (runSync) will verify the PR is merged via API.
  if (resyncLanguage) {
    core.info(`🔄 RESYNC triggered by comment on PR #${prNumber} for language '${resyncLanguage}'`);
  } else {
    core.info(`🔄 RESYNC triggered by comment on PR #${prNumber} (all languages)`);
  }
  return { merged: true, prNumber, isTestMode: false, isResync: true, resyncLanguage };
}

/**
 * Validate that the event is a PR event (REVIEW mode)
 * Returns PR number for open PRs, or throws if not a PR event
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function validateReviewPREvent(context: any): { prNumber: number } {
  const { eventName, payload } = context;

  if (eventName !== 'pull_request') {
    throw new Error(`Review mode only works on pull_request events. Got: ${eventName}`);
  }

  const prNumber = payload.pull_request?.number;
  if (!prNumber) {
    throw new Error('Could not determine PR number from event payload');
  }

  core.info(`📝 Running REVIEW mode for PR #${prNumber}`);
  return { prNumber };
}
