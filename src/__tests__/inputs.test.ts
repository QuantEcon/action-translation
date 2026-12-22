/**
 * Tests for Action Inputs module
 *
 * Tests input validation for both SYNC and REVIEW modes including:
 * - Mode validation
 * - Repo format validation
 * - Language code validation
 * - Claude model validation
 * - PR event validation
 * - Docs folder normalization
 */

import * as core from '@actions/core';
import {
  getMode,
  getInputs,
  getReviewInputs,
  getRebaseInputs,
  validatePREvent,
  validateReviewPREvent,
  mergedIntoDefaultBranch,
} from '../inputs.js';

// Mock @actions/core
jest.mock('@actions/core');
const mockedCore = core as jest.Mocked<typeof core>;

// Helper to set up mock inputs
function setMockInputs(inputs: Record<string, string>) {
  mockedCore.getInput.mockImplementation((name: string) => inputs[name] || '');
}

// =============================================================================
// MODE VALIDATION TESTS
// =============================================================================

describe('getMode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should accept sync mode', () => {
    setMockInputs({ mode: 'sync' });
    expect(getMode()).toBe('sync');
  });

  it('should accept review mode', () => {
    setMockInputs({ mode: 'review' });
    expect(getMode()).toBe('review');
  });

  it('should accept rebase mode', () => {
    setMockInputs({ mode: 'rebase' });
    expect(getMode()).toBe('rebase');
  });

  it('should reject invalid modes', () => {
    setMockInputs({ mode: 'invalid' });
    expect(() => getMode()).toThrow(/Invalid mode/);
  });

  it('should reject empty mode', () => {
    setMockInputs({ mode: '' });
    expect(() => getMode()).toThrow(/Missing required input.*mode/);
  });
});

// =============================================================================
// SYNC MODE INPUT TESTS
// =============================================================================

describe('getInputs (sync mode)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const validInputs = {
    'target-repo': 'owner/repo',
    'target-language': 'zh-cn',
    'docs-folder': 'lectures',
    'anthropic-api-key': 'sk-test-key',
    'github-token': 'ghp-test-token',
  };

  it('should accept valid inputs', () => {
    setMockInputs(validInputs);
    const result = getInputs();

    expect(result.targetRepo).toBe('owner/repo');
    expect(result.targetLanguage).toBe('zh-cn');
    expect(result.docsFolder).toBe('lectures/');
  });

  it('should reject invalid target-repo format (missing slash)', () => {
    setMockInputs({ ...validInputs, 'target-repo': 'invalid-repo' });
    expect(() => getInputs()).toThrow(/Invalid target-repo format/);
  });

  it('should validate target language code', () => {
    setMockInputs({ ...validInputs, 'target-language': 'invalid-lang' });
    expect(() => getInputs()).toThrow(/Unsupported target language/);
  });

  describe('docs-folder normalization', () => {
    it('should handle root level with "."', () => {
      setMockInputs({ ...validInputs, 'docs-folder': '.' });
      const result = getInputs();
      expect(result.docsFolder).toBe('');
    });

    it('should handle root level with "/"', () => {
      setMockInputs({ ...validInputs, 'docs-folder': '/' });
      const result = getInputs();
      expect(result.docsFolder).toBe('');
    });

    it('should add trailing slash to folder', () => {
      setMockInputs({ ...validInputs, 'docs-folder': 'docs' });
      const result = getInputs();
      expect(result.docsFolder).toBe('docs/');
    });

    it('should not duplicate trailing slash', () => {
      setMockInputs({ ...validInputs, 'docs-folder': 'docs/' });
      const result = getInputs();
      expect(result.docsFolder).toBe('docs/');
    });
  });

  describe('default values', () => {
    it('should use default claude model', () => {
      setMockInputs(validInputs);
      const result = getInputs();
      expect(result.claudeModel).toBe('claude-sonnet-5');
    });

    it('should use default source language', () => {
      setMockInputs(validInputs);
      const result = getInputs();
      expect(result.sourceLanguage).toBe('en');
    });

    it('should use default pr labels', () => {
      setMockInputs(validInputs);
      const result = getInputs();
      expect(result.prLabels).toEqual(['action-translation', 'automated']);
    });
  });

  describe('pr-labels parsing', () => {
    it('should parse comma-separated labels', () => {
      setMockInputs({ ...validInputs, 'pr-labels': 'label1,label2,label3' });
      const result = getInputs();
      expect(result.prLabels).toEqual(['label1', 'label2', 'label3']);
    });

    it('should trim whitespace from labels', () => {
      setMockInputs({ ...validInputs, 'pr-labels': ' label1 , label2 , label3 ' });
      const result = getInputs();
      expect(result.prLabels).toEqual(['label1', 'label2', 'label3']);
    });

    it('should filter empty labels', () => {
      setMockInputs({ ...validInputs, 'pr-labels': 'label1,,label2,' });
      const result = getInputs();
      expect(result.prLabels).toEqual(['label1', 'label2']);
    });
  });

  describe('test-mode parsing', () => {
    it('should parse test-mode true', () => {
      setMockInputs({ ...validInputs, 'test-mode': 'true' });
      const result = getInputs();
      expect(result.testMode).toBe(true);
    });

    it('should parse test-mode false', () => {
      setMockInputs({ ...validInputs, 'test-mode': 'false' });
      const result = getInputs();
      expect(result.testMode).toBe(false);
    });

    it('should default test-mode to false', () => {
      setMockInputs(validInputs);
      const result = getInputs();
      expect(result.testMode).toBe(false);
    });

    it('should be case-insensitive', () => {
      setMockInputs({ ...validInputs, 'test-mode': 'TRUE' });
      const result = getInputs();
      expect(result.testMode).toBe(true);
    });
  });

  describe('sync-scope validation (#344)', () => {
    // getInput reads an unset input as '', and so does the mock. A workflow
    // that leaves the input out gets action.yml's default instead, which
    // contracts.test.ts pins to the same value.
    it("should default to 'all' when empty", () => {
      setMockInputs({ ...validInputs, 'sync-scope': '' });
      const result = getInputs();
      expect(result.syncScope).toBe('all');
    });

    ['all', 'existing'].forEach((scope) => {
      it(`should accept sync-scope: ${scope}`, () => {
        setMockInputs({ ...validInputs, 'sync-scope': scope });
        const result = getInputs();
        expect(result.syncScope).toBe(scope);
      });
    });

    // An unknown value throws: falling back to 'all' would translate in full
    // every lecture a partial edition has not reviewed yet.
    ['Existing', 'none', 'true', 'existing-only'].forEach((scope) => {
      it(`should reject sync-scope: ${scope}`, () => {
        setMockInputs({ ...validInputs, 'sync-scope': scope });
        expect(() => getInputs()).toThrow(
          `Invalid sync-scope: '${scope}'. Expected 'all' or 'existing'.`
        );
      });
    });
  });
});

// =============================================================================
// REVIEW MODE INPUT TESTS
// =============================================================================

describe('getReviewInputs (review mode)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const validReviewInputs = {
    'source-repo': 'owner/repo',
    'anthropic-api-key': 'sk-test-key',
    'github-token': 'ghp-test-token',
  };

  it('should accept valid review inputs', () => {
    setMockInputs(validReviewInputs);
    const result = getReviewInputs();

    expect(result.sourceRepo).toBe('owner/repo');
  });

  it('should reject invalid source-repo format', () => {
    setMockInputs({ ...validReviewInputs, 'source-repo': 'invalid-repo' });
    expect(() => getReviewInputs()).toThrow(/Invalid source-repo format/);
  });

  describe('max-suggestions validation', () => {
    it('should accept positive integers', () => {
      setMockInputs({ ...validReviewInputs, 'max-suggestions': '10' });
      const result = getReviewInputs();
      expect(result.maxSuggestions).toBe(10);
    });

    it('should accept zero', () => {
      setMockInputs({ ...validReviewInputs, 'max-suggestions': '0' });
      const result = getReviewInputs();
      expect(result.maxSuggestions).toBe(0);
    });

    it('should use default of 5', () => {
      setMockInputs(validReviewInputs);
      const result = getReviewInputs();
      expect(result.maxSuggestions).toBe(5);
    });

    it('should reject negative numbers', () => {
      setMockInputs({ ...validReviewInputs, 'max-suggestions': '-1' });
      expect(() => getReviewInputs()).toThrow(/Invalid max-suggestions/);
    });

    it('should reject non-numeric values', () => {
      setMockInputs({ ...validReviewInputs, 'max-suggestions': 'abc' });
      expect(() => getReviewInputs()).toThrow(/Invalid max-suggestions/);
    });
  });
});

// =============================================================================
// CLAUDE MODEL VALIDATION TESTS
// =============================================================================

describe('Claude Model Validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const baseInputs = {
    'target-repo': 'owner/repo',
    'target-language': 'zh-cn',
    'anthropic-api-key': 'sk-test-key',
    'github-token': 'ghp-test-token',
  };

  const validModels = [
    'claude-sonnet-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-haiku-4-5',
    'claude-3-5-sonnet-20241022',
    'claude-fable-5',
    'claude-opus-5',
    'claude-sonnet-5-6',
    'claude-opus-5-6',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-fable-5-1',
    'claude-fable-5-2',
    'claude-haiku-5-5',
    'claude-sonnet-4-6',
    'claude-3-5-haiku-20241022',
    'claude-3-opus-20240229',
    'claude-opus-4-5-20251101',
    'claude-3-sonnet-20240229',
    'claude-3-haiku-20240307',
  ];

  validModels.forEach((model) => {
    it(`should accept valid model: ${model}`, () => {
      setMockInputs({ ...baseInputs, 'claude-model': model });
      const result = getInputs();
      expect(result.claudeModel).toBe(model);
      // Should not produce warning for valid model
      expect(mockedCore.warning).not.toHaveBeenCalled();
    });
  });

  it('should warn about unrecognized model but still use it', () => {
    setMockInputs({ ...baseInputs, 'claude-model': 'claude-unknown-model' });
    const result = getInputs();
    expect(result.claudeModel).toBe('claude-unknown-model');
    expect(mockedCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('Unrecognized Claude model')
    );
  });
});

// =============================================================================
// PR EVENT VALIDATION TESTS (SYNC MODE)
// =============================================================================

describe('validatePREvent (sync mode)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should accept merged PR', () => {
    const context = {
      eventName: 'pull_request',
      payload: {
        action: 'closed',
        pull_request: {
          merged: true,
          number: 123,
          base: { ref: 'main' },
        },
        repository: { default_branch: 'main' },
      },
    };

    const result = validatePREvent(context, false);
    expect(result.merged).toBe(true);
    expect(result.prNumber).toBe(123);
    expect(result.isTestMode).toBe(false);
    expect(result.isResync).toBe(false);
  });

  describe('base branch guard', () => {
    // lecture-python-programming#629: a theme migration merged into the
    // long-lived `jb2` branch fired every sync workflow and opened
    // translation PRs in three target repos for unpublished content.
    it('should skip a PR merged into a branch other than the default branch', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'closed',
          pull_request: {
            merged: true,
            number: 629,
            base: { ref: 'jb2' },
          },
          repository: { default_branch: 'main' },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(false);
      expect(result.prNumber).toBe(629);
      expect(result.isResync).toBe(false);
      expect(mockedCore.info).toHaveBeenCalledWith(
        expect.stringContaining("merged into 'jb2', not the default branch 'main'")
      );
    });

    it('should follow the repository setting, not a hard-coded main', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'closed',
          pull_request: {
            merged: true,
            number: 7,
            base: { ref: 'master' },
          },
          repository: { default_branch: 'master' },
        },
      };

      expect(validatePREvent(context, false).merged).toBe(true);
    });

    it('should proceed with a warning when the payload has no default branch', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'closed',
          pull_request: {
            merged: true,
            number: 8,
            base: { ref: 'jb2' },
          },
        },
      };

      expect(validatePREvent(context, false).merged).toBe(true);
      expect(mockedCore.warning).toHaveBeenCalledWith(
        expect.stringContaining('Could not determine the repository default branch')
      );
    });

    it('should not consult the base branch for a closed-unmerged PR', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'closed',
          pull_request: {
            merged: false,
            number: 9,
            base: { ref: 'jb2' },
          },
          repository: { default_branch: 'main' },
        },
      };

      expect(validatePREvent(context, false).merged).toBe(false);
      expect(mockedCore.warning).not.toHaveBeenCalled();
    });
  });

  it('should handle closed but not merged PR', () => {
    const context = {
      eventName: 'pull_request',
      payload: {
        action: 'closed',
        pull_request: {
          merged: false,
          number: 123,
        },
      },
    };

    const result = validatePREvent(context, false);
    expect(result.merged).toBe(false);
    expect(result.prNumber).toBe(123);
  });

  it('should reject non-pull_request events (except issue_comment)', () => {
    const context = {
      eventName: 'push',
      payload: {},
    };

    expect(() => validatePREvent(context, false)).toThrow(
      /only works on pull_request or issue_comment events/
    );
  });

  it('should reject non-closed actions without test mode', () => {
    const context = {
      eventName: 'pull_request',
      payload: {
        action: 'opened',
        pull_request: {
          number: 123,
        },
      },
    };

    expect(() => validatePREvent(context, false)).toThrow(/only runs when PRs are closed/);
  });

  describe('test mode', () => {
    it('should accept labeled event with test-translation label', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'labeled',
          label: { name: 'test-translation' },
          pull_request: {
            number: 123,
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(true); // treated as merged for processing
      expect(result.isTestMode).toBe(true);
      expect(result.isResync).toBe(false);
    });

    it('should accept testMode=true parameter', () => {
      const context = {
        eventName: 'pull_request',
        payload: {
          action: 'opened',
          pull_request: {
            number: 123,
          },
        },
      };

      const result = validatePREvent(context, true);
      expect(result.merged).toBe(true);
      expect(result.isTestMode).toBe(true);
      expect(result.isResync).toBe(false);
    });
  });

  describe('resync via issue_comment', () => {
    it('should accept \\translate-resync comment on a PR', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(true);
      expect(result.prNumber).toBe(42);
      expect(result.isTestMode).toBe(false);
      expect(result.isResync).toBe(true);
      expect(result.resyncLanguage).toBeUndefined();
    });

    const resyncComment = (body: string, author_association = 'MEMBER') =>
      validatePREvent(
        {
          eventName: 'issue_comment',
          payload: {
            action: 'created',
            issue: {
              number: 42,
              pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
            },
            comment: { body, author_association },
          },
        },
        false
      );

    // Most of these used to resync, and bill, all languages. The ones that name
    // a language and something after it ran that language and dropped the rest.
    it.each([
      ['\\translate-resync frr', '\\translate-resync frr'],
      ['\\translate-resync zh_CN and nothing else', '\\translate-resync zh_CN and nothing else'],
      ['\\translate-resync please retry this', '\\translate-resync please retry this'],
      ['\\translate-resync fa zh-cn', '\\translate-resync fa zh-cn'],
      ['\\translate-resync fa, zh-cn', '\\translate-resync fa, zh-cn'],
      ['\\translate-resync fa please\r\nThanks.', '\\translate-resync fa please'],
      ['\\translate-resync fa # Farsi only', '\\translate-resync fa # Farsi only'],
      ['\\translate-resync constructor', '\\translate-resync constructor'],
      ['\\translate-resyncfa', '\\translate-resyncfa'],
      ['\\translate-resync-fa', '\\translate-resync-fa'],
      ['\\translate-resync-fa fr', '\\translate-resync-fa fr'],
      ['\\translate-resync frr\n\nfa and zh-cn both need this', '\\translate-resync frr'],
      ['\\translate-resync frr\r\nfa', '\\translate-resync frr'],
    ])('refuses a command it does not know: %s', (body, refusedCommand) => {
      expect(resyncComment(body)).toEqual({
        merged: false,
        prNumber: 42,
        isTestMode: false,
        isResync: true,
        refusedCommand,
      });
    });

    // Only the first line is the command. A note below it is prose, and its
    // first word was read as the language: the third comment here ran `fa`
    // alone, and the fourth, in a repository with no `en` edition, ran nothing
    // and said so nowhere.
    it.each([
      ['\\translate-resync', undefined],
      ['\\translate-resync  \r\n\r\nThe last run hit a rate limit.', undefined],
      ['\\translate-resync\n\nfa and zh-cn both need this', undefined],
      ['\\translate-resync\n\nen français, la dernière exécution a échoué', undefined],
      ['\\translate-resync\r\n\r\nfa and zh-cn both need this', undefined],
      ['\\translate-resync\r\nen', undefined],
      ['\\translate-resync\nfa', undefined],
      ['\\translate-resync\rfa', undefined],
      ['\\translate-resync fa\n\nzh-cn is fine as it is.', 'fa'],
      ['\\translate-resync zh-cn\r\n\r\nfa is fine as it is.', 'zh-cn'],
      ['\\translate-resync\tfa \r\nplease', 'fa'],
    ])('reads the command from the first line only: %j', (body, resyncLanguage) => {
      const result = resyncComment(body);
      expect(result).toMatchObject({ merged: true, isResync: true });
      expect(result.resyncLanguage).toBe(resyncLanguage);
      expect(result.refusedCommand).toBeUndefined();
    });

    it('gives an untrusted commenter no answer to a mistyped language', () => {
      const result = resyncComment('\\translate-resync frr', 'CONTRIBUTOR');
      expect(result).toMatchObject({ merged: false, isResync: false });
      expect(result.refusedCommand).toBeUndefined();
    });

    it('should parse language target from \translate-resync fa', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync fa',
            author_association: 'COLLABORATOR',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.isResync).toBe(true);
      expect(result.prNumber).toBe(42);
      expect(result.resyncLanguage).toBe('fa');
    });

    it('should parse language target from \translate-resync zh-cn', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync zh-cn',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.isResync).toBe(true);
      expect(result.resyncLanguage).toBe('zh-cn');
    });

    it('should lowercase the language argument', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync FA',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.isResync).toBe(true);
      expect(result.resyncLanguage).toBe('fa');
    });

    it('should ignore comments not starting with \\translate-resync (no-op)', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: 'Please resync this translation',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(false);
      expect(result.isResync).toBe(false);
    });

    it('should ignore comments on issues (not PRs) (no-op)', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            // no pull_request key — this is a plain issue
          },
          comment: {
            body: '\\translate-resync',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(false);
      expect(result.isResync).toBe(false);
    });

    it('should ignore non-created comment actions (no-op)', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'edited',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync',
            author_association: 'MEMBER',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(false);
      expect(result.isResync).toBe(false);
    });

    it('should ignore resync from untrusted users (no-op)', () => {
      const context = {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          issue: {
            number: 42,
            pull_request: { url: 'https://api.github.com/repos/owner/repo/pulls/42' },
          },
          comment: {
            body: '\\translate-resync',
            author_association: 'NONE',
          },
        },
      };

      const result = validatePREvent(context, false);
      expect(result.merged).toBe(false);
      expect(result.isResync).toBe(false);
    });
  });
});

// =============================================================================
// PR EVENT VALIDATION TESTS (REVIEW MODE)
// =============================================================================

describe('mergedIntoDefaultBranch', () => {
  // Shared by the pull_request path (validatePREvent) and the resync path in
  // runSync, which reads the base from pulls.get because an issue_comment
  // payload carries neither the base nor the merge state.
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('accepts a base that matches the default branch', () => {
    expect(mergedIntoDefaultBranch('main', 'main', 1)).toBe(true);
    expect(mockedCore.warning).not.toHaveBeenCalled();
  });

  it('rejects a base that differs from the default branch', () => {
    expect(mergedIntoDefaultBranch('jb2', 'main', 629)).toBe(false);
    expect(mockedCore.info).toHaveBeenCalledWith(expect.stringContaining('PR #629'));
  });

  it('passes with a warning when either side is unknown', () => {
    expect(mergedIntoDefaultBranch(undefined, 'main', 2)).toBe(true);
    expect(mergedIntoDefaultBranch('jb2', undefined, 3)).toBe(true);
    expect(mockedCore.warning).toHaveBeenCalledTimes(2);
  });
});

describe('validateReviewPREvent (review mode)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should accept pull_request event', () => {
    const context = {
      eventName: 'pull_request',
      payload: {
        pull_request: {
          number: 456,
        },
      },
    };

    const result = validateReviewPREvent(context);
    expect(result.prNumber).toBe(456);
  });

  it('should reject non-pull_request events', () => {
    const context = {
      eventName: 'push',
      payload: {},
    };

    expect(() => validateReviewPREvent(context)).toThrow(/only works on pull_request events/);
  });

  it('should reject missing PR number', () => {
    const context = {
      eventName: 'pull_request',
      payload: {
        pull_request: {},
      },
    };

    expect(() => validateReviewPREvent(context)).toThrow(/Could not determine PR number/);
  });
});

// =============================================================================
// LANGUAGE CODE VALIDATION
// =============================================================================

describe('Language Code Validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const baseInputs = {
    'target-repo': 'owner/repo',
    'anthropic-api-key': 'sk-test-key',
    'github-token': 'ghp-test-token',
  };

  // Only test languages that are actually configured in LANGUAGE_CONFIGS
  const supportedLanguages = [
    'zh-cn', // Simplified Chinese
    'fa', // Persian (Farsi)
    'ja', // Japanese
    'fr', // French (draft glossary)
  ];

  supportedLanguages.forEach((lang) => {
    it(`should accept supported language: ${lang}`, () => {
      setMockInputs({ ...baseInputs, 'target-language': lang });
      const result = getInputs();
      expect(result.targetLanguage).toBe(lang);
    });
  });

  it('should reject unsupported language codes', () => {
    setMockInputs({ ...baseInputs, 'target-language': 'xx' });
    expect(() => getInputs()).toThrow(/Unsupported target language/);
  });

  // These languages are NOT YET configured - tests document future expansion
  const futureLanguages = ['zh-tw', 'ko', 'es', 'de'];

  futureLanguages.forEach((lang) => {
    it(`should reject not-yet-configured language: ${lang}`, () => {
      setMockInputs({ ...baseInputs, 'target-language': lang });
      expect(() => getInputs()).toThrow(/Unsupported target language/);
    });
  });
});

// =============================================================================
// REBASE MODE INPUT TESTS
// =============================================================================

describe('getRebaseInputs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should return rebase inputs with defaults', () => {
    setMockInputs({
      'anthropic-api-key': 'sk-test',
      'github-token': 'ghp-test',
    });

    const inputs = getRebaseInputs();
    expect(inputs.anthropicApiKey).toBe('sk-test');
    expect(inputs.githubToken).toBe('ghp-test');
    expect(inputs.docsFolder).toBe('');
    expect(inputs.glossaryPath).toBe('');
  });

  it('should normalize docs-folder with trailing slash', () => {
    setMockInputs({
      'docs-folder': 'lectures',
      'anthropic-api-key': 'sk-test',
      'github-token': 'ghp-test',
    });

    const inputs = getRebaseInputs();
    expect(inputs.docsFolder).toBe('lectures/');
  });

  it('should treat dot docs-folder as empty string', () => {
    setMockInputs({
      'docs-folder': '.',
      'anthropic-api-key': 'sk-test',
      'github-token': 'ghp-test',
    });

    const inputs = getRebaseInputs();
    expect(inputs.docsFolder).toBe('');
  });

  describe('source-repo (#495)', () => {
    const base = { 'anthropic-api-key': 'sk-test', 'github-token': 'ghp-test' };

    it('is empty when the workflow names none', () => {
      setMockInputs(base);
      expect(getRebaseInputs().sourceRepo).toBe('');
    });

    it('reads the edition source repository, trimmed', () => {
      setMockInputs({ ...base, 'source-repo': ' QuantEcon/lecture-python.myst ' });
      expect(getRebaseInputs().sourceRepo).toBe('QuantEcon/lecture-python.myst');
    });

    it.each(['lecture-python', 'QuantEcon/', 'QuantEcon/a/b', 'QuantEcon/..', '-x/repo'])(
      'refuses %j, which is not owner/repo',
      (value) => {
        setMockInputs({ ...base, 'source-repo': value });
        expect(() => getRebaseInputs()).toThrow(`Invalid source-repo format: ${value}`);
      }
    );
  });
});
