/**
 * Per-model request policy and response checks (models.ts) — #342, #334.
 *
 * Sonnet 5.5, Opus 5.5 and Fable reject the `thinking: {type: 'disabled'}`
 * that every call used to send, so each model ID now resolves to a request
 * policy. These pure-function tests pin the request fields per model and
 * operation, the max_tokens caps, the invariants that keep a model from being
 * sent a setting it rejects, and the stop-reason / text checks every call site
 * runs before it interprets a response.
 */

import * as vm from 'vm';
import Anthropic, {
  AnthropicError,
  APIConnectionError,
  AuthenticationError,
  BadRequestError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import {
  ALWAYS_THINKING_MAX_TOKENS,
  MAX_TOKENS,
  MODEL_REQUEST_POLICIES,
  ModelRefusalError,
  OperationClass,
  TruncatedResponseError,
  UnexpectedStopReasonError,
  VALID_MODEL_PATTERNS,
  addUsage,
  assertCompleteResponse,
  emptyApiUsage,
  extractResponseText,
  isBodyCutShort,
  isRecognizedModel,
  isRetryableAnthropicError,
  isStreamCutShort,
  maxTokensFor,
  modelRequestParams,
  requestPolicyFor,
} from '../models.js';

const OPERATIONS: OperationClass[] = ['section', 'fullDocument', 'review', 'analysis'];

/** Recognized IDs with no table entry: sent thinking disabled, exactly as before. */
const THINKING_DISABLED_MODELS = [
  'claude-sonnet-5',
  // Accepts disabled at effort high or below, its default medium included.
  'claude-haiku-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
  'claude-sonnet-4-5-20250929',
];
const ADAPTIVE_MEDIUM_MODELS = [
  'claude-opus-5-6',
  'claude-opus-5-5',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
];
const ALWAYS_THINKING_MODELS = [...ADAPTIVE_MEDIUM_MODELS, 'claude-sonnet-5-6'];
const UNRECOGNIZED_MODELS = ['test-model', 'claude-sonnet-6'];
const ALL_MODELS = [
  ...Object.keys(MODEL_REQUEST_POLICIES),
  ...THINKING_DISABLED_MODELS,
  ...UNRECOGNIZED_MODELS,
];

describe('modelRequestParams', () => {
  it.each(OPERATIONS)("claude-sonnet-5 (%s): exactly today's request — thinking disabled", (op) => {
    expect(modelRequestParams('claude-sonnet-5', op)).toStrictEqual({
      thinking: { type: 'disabled' },
    });
  });

  it.each(OPERATIONS)('claude-sonnet-5-5 (%s): between_tools at effort high', (op) => {
    const params = modelRequestParams('claude-sonnet-5-5', op);
    expect(params).toStrictEqual({
      thinking: { type: 'between_tools' },
      output_config: { effort: 'high' },
    });
    // between_tools takes no other field (display, budget_tokens, ... are a 400)
    expect(Object.keys(params.thinking ?? {})).toEqual(['type']);
  });

  // Sonnet 5.6 accepts only adaptive: disabled and between_tools are each a 400.
  it.each(OPERATIONS)('claude-sonnet-5-6 (%s): adaptive at effort low', (op) => {
    expect(modelRequestParams('claude-sonnet-5-6', op)).toStrictEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
    });
  });

  it.each(OPERATIONS)('claude-opus-5-6 (%s): the request Opus 5.5 is sent', (op) => {
    expect(modelRequestParams('claude-opus-5-6', op)).toStrictEqual(
      modelRequestParams('claude-opus-5-5', op)
    );
    expect(maxTokensFor('claude-opus-5-6', op)).toBe(maxTokensFor('claude-opus-5-5', op));
  });

  describe.each(ADAPTIVE_MEDIUM_MODELS)('%s', (model) => {
    it.each(OPERATIONS)('%s: adaptive at effort medium', (op) => {
      expect(modelRequestParams(model, op)).toStrictEqual({
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
      });
    });
  });

  // claude-sonnet-5 is pinned on its own above
  describe.each(THINKING_DISABLED_MODELS.filter((model) => model !== 'claude-sonnet-5'))(
    '%s',
    (model) => {
      it.each(OPERATIONS)('%s: thinking disabled only, no output_config', (op) => {
        expect(modelRequestParams(model, op)).toStrictEqual({ thinking: { type: 'disabled' } });
      });
    }
  );

  describe.each(UNRECOGNIZED_MODELS)('unrecognized %s', (model) => {
    it.each(OPERATIONS)('%s: neither field — the API defaults', (op) => {
      expect(modelRequestParams(model, op)).toStrictEqual({});
    });
  });

  it('returns a fresh thinking object per call — the policy objects are shared', () => {
    const first = modelRequestParams('claude-sonnet-5', 'section');
    (first.thinking as { type: string }).type = 'adaptive';
    expect(modelRequestParams('claude-sonnet-5', 'section')).toStrictEqual({
      thinking: { type: 'disabled' },
    });
  });

  it('never resolves an ID up the prototype chain', () => {
    for (const model of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(requestPolicyFor(model).label).toBe('api-defaults');
      expect(modelRequestParams(model, 'section')).toStrictEqual({});
    }
  });

  it('throws on an operation class an untyped caller misspelled', () => {
    const typo = 'fullDoc' as OperationClass;
    expect(() => modelRequestParams('claude-opus-5-5', typo)).toThrow(
      "Unknown operation class 'fullDoc' (expected section | fullDocument | review | analysis)"
    );
    expect(() => maxTokensFor('claude-sonnet-5', typo)).toThrow(
      "Unknown operation class 'fullDoc'"
    );
    expect(() => maxTokensFor('claude-sonnet-5', 'toString' as OperationClass)).toThrow(
      'Unknown operation class'
    );
  });
});

describe('requestPolicyFor', () => {
  it.each([
    ['claude-sonnet-5', 'thinking-disabled', false],
    ['claude-haiku-4-5', 'thinking-disabled', false],
    ['claude-haiku-5-5', 'thinking-disabled', false],
    ['claude-sonnet-5-5', 'between-tools/high', false],
    ['claude-sonnet-5-6', 'adaptive/low', true],
    ['claude-opus-5-5', 'adaptive/medium', true],
    ['claude-opus-5-6', 'adaptive/medium', true],
    ['claude-fable-5', 'adaptive/medium', true],
    ['claude-fable-5-1', 'adaptive/medium', true],
    ['claude-fable-5-2', 'adaptive/medium', true],
    ['test-model', 'api-defaults', false],
  ])('%s → %s (alwaysThinks: %s)', (model, label, alwaysThinks) => {
    const policy = requestPolicyFor(model);
    expect(policy.label).toBe(label);
    expect(policy.alwaysThinks).toBe(alwaysThinks);
  });
});

describe('maxTokensFor', () => {
  it.each([...THINKING_DISABLED_MODELS, 'claude-sonnet-5-5', ...UNRECOGNIZED_MODELS])(
    '%s keeps MAX_TOKENS',
    (model) => {
      for (const op of OPERATIONS) {
        expect(maxTokensFor(model, op)).toBe(MAX_TOKENS[op]);
      }
    }
  );

  it.each(ALWAYS_THINKING_MODELS)('%s gets ALWAYS_THINKING_MAX_TOKENS', (model) => {
    for (const op of OPERATIONS) {
      expect(maxTokensFor(model, op)).toBe(ALWAYS_THINKING_MAX_TOKENS[op]);
    }
  });

  it('pins the caps: today’s budgets, and room for thinking above them', () => {
    expect(MAX_TOKENS).toEqual({
      section: 64000,
      fullDocument: 64000,
      review: 8192,
      analysis: 8192,
    });
    expect(ALWAYS_THINKING_MAX_TOKENS).toEqual({
      section: 128000,
      fullDocument: 128000,
      review: 32768,
      analysis: 16384,
    });
    for (const op of OPERATIONS) {
      expect(ALWAYS_THINKING_MAX_TOKENS[op]).toBeGreaterThan(MAX_TOKENS[op]);
    }
  });

  it('a section is never capped below its whole document (#418)', () => {
    // A section is part of a document: any section of a document the
    // whole-document paths admit fits in the section cap. At 16384 the two
    // longest sections in the estate were cut off.
    expect(MAX_TOKENS.section).toBe(MAX_TOKENS.fullDocument);
    expect(ALWAYS_THINKING_MAX_TOKENS.section).toBe(ALWAYS_THINKING_MAX_TOKENS.fullDocument);
    for (const model of ALL_MODELS) {
      expect(maxTokensFor(model, 'section')).toBe(maxTokensFor(model, 'fullDocument'));
    }
  });

  it('every model: analysis <= 21,333 (non-streamed), every cap <= 128,000', () => {
    for (const model of ALL_MODELS) {
      expect(maxTokensFor(model, 'analysis')).toBeLessThanOrEqual(21333);
      for (const op of OPERATIONS) {
        expect(maxTokensFor(model, op)).toBeLessThanOrEqual(128000);
      }
    }
  });

  it('the SDK accepts every analysis cap as a non-streamed request', () => {
    // messages.create refuses client-side when a non-streamed request could
    // run past 10 minutes (max_tokens > 21,333) — the analysis calls are
    // non-streamed, so their caps must stay under the SDK's own guard.
    const client = new Anthropic({ apiKey: 'test-key' });
    for (const model of ALL_MODELS) {
      expect(() =>
        client.calculateNonstreamingTimeout(maxTokensFor(model, 'analysis'))
      ).not.toThrow();
    }
    expect(() => client.calculateNonstreamingTimeout(21334)).toThrow('Streaming is required');
  });
});

describe('policy invariants', () => {
  it('every MODEL_REQUEST_POLICIES key is a recognized model', () => {
    for (const model of Object.keys(MODEL_REQUEST_POLICIES)) {
      expect(isRecognizedModel(model)).toBe(true);
    }
  });

  it('between_tools is sent only to claude-sonnet-5-5, and only at effort low–high', () => {
    for (const model of ALL_MODELS) {
      for (const op of OPERATIONS) {
        const params = modelRequestParams(model, op);
        if (params.thinking?.type !== 'between_tools') continue;
        expect(model).toBe('claude-sonnet-5-5');
        expect(['low', 'medium', 'high']).toContain(params.output_config?.effort);
      }
    }
  });

  it('no policy whose thinking is always on sends disabled', () => {
    for (const policy of Object.values(MODEL_REQUEST_POLICIES)) {
      if (policy.alwaysThinks) {
        expect(policy.thinking?.type).not.toBe('disabled');
      }
    }
  });

  // The API returns a 400 for {type: 'disabled'} on each of these.
  it.each([
    'claude-sonnet-5-6',
    'claude-opus-5-6',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-fable-5',
    'claude-fable-5-1',
    'claude-fable-5-2',
    'claude-mythos-5',
    'claude-mythos-5-1',
  ])('%s is never sent thinking disabled', (model) => {
    for (const op of OPERATIONS) {
      expect(modelRequestParams(model, op).thinking?.type).not.toBe('disabled');
    }
  });

  it('pins VALID_MODEL_PATTERNS — a new pattern must decide its request policy first', () => {
    // A recognized ID is sent thinking disabled unless MODEL_REQUEST_POLICIES
    // has an exact entry for it. Before extending this list, check whether the
    // new model accepts {type: 'disabled'}; if it does not, add its policy
    // entry in the same change, then update this list.
    expect(VALID_MODEL_PATTERNS.map((pattern) => pattern.source)).toEqual([
      '^claude-sonnet-5-6$',
      '^claude-opus-5-6$',
      '^claude-sonnet-5-5$',
      '^claude-opus-5-5$',
      '^claude-fable-5-2$',
      '^claude-fable-5-1$',
      '^claude-haiku-5-5$',
      '^claude-fable-5$',
      '^claude-opus-5$',
      '^claude-sonnet-5$',
      '^claude-opus-4-8$',
      '^claude-opus-4-7$',
      '^claude-haiku-4-5$',
      '^claude-sonnet-4-6$',
      '^claude-opus-4-6$',
      '^claude-sonnet-4-5-\\d{8}$',
      '^claude-opus-4-5-\\d{8}$',
      '^claude-haiku-4-5-\\d{8}$',
      '^claude-3-5-sonnet-\\d{8}$',
      '^claude-3-5-haiku-\\d{8}$',
      '^claude-3-opus-\\d{8}$',
      '^claude-3-sonnet-\\d{8}$',
      '^claude-3-haiku-\\d{8}$',
    ]);
  });
});

// Typed like the SDK's own response blocks (TextBlock requires `citations`).
const text = (value: string): Anthropic.TextBlock => ({
  type: 'text',
  text: value,
  citations: null,
});
const thinking = (value: string): Anthropic.ThinkingBlock => ({
  type: 'thinking',
  thinking: value,
  signature: 'sig',
});

function response(
  content: Anthropic.ContentBlock[],
  stopReason: Anthropic.StopReason | null,
  stopDetails: Anthropic.RefusalStopDetails | null = null
): Pick<Anthropic.Message, 'content' | 'stop_reason' | 'stop_details'> {
  return { content, stop_reason: stopReason, stop_details: stopDetails };
}

/** Run the check and return what it threw (or undefined). */
function thrownBy(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('extractResponseText', () => {
  it('skips thinking blocks and joins every text block with no separator', () => {
    expect(
      extractResponseText(response([thinking(''), text('Hello, '), text('world')], 'end_turn'))
    ).toBe('Hello, world');
  });

  it('returns "" when there is no text block', () => {
    expect(extractResponseText(response([thinking('')], 'end_turn'))).toBe('');
    expect(extractResponseText(response([], 'end_turn'))).toBe('');
  });
});

describe('assertCompleteResponse', () => {
  it('returns on end_turn', () => {
    expect(() =>
      assertCompleteResponse(response([text('done')], 'end_turn'), 'op', 100)
    ).not.toThrow();
  });

  it('max_tokens → TruncatedResponseError naming the operation and the cap', () => {
    const error = thrownBy(() =>
      assertCompleteResponse(
        response([text('cut off')], 'max_tokens'),
        'translateFullDocument',
        64000
      )
    );
    expect(error).toBeInstanceOf(TruncatedResponseError);
    expect((error as Error).name).toBe('TruncatedResponseError');
    expect((error as Error).message).toBe(
      'translateFullDocument: Response truncated at max_tokens=64000; refusing to interpret incomplete output'
    );
    expect((error as Error).message).toContain('truncated at max_tokens');
  });

  it('TruncatedResponseError keeps its old message when no operation is given', () => {
    expect(new TruncatedResponseError(8192).message).toBe(
      'Response truncated at max_tokens=8192; refusing to interpret incomplete output'
    );
  });

  it('refusal with stop_details → ModelRefusalError carrying category, explanation, partial length', () => {
    const error = thrownBy(() =>
      assertCompleteResponse(
        response([thinking(''), text('Partial…')], 'refusal', {
          type: 'refusal',
          category: 'frontier_llm',
          explanation: 'Declined.',
        }),
        'translateSectionUpdate',
        16384
      )
    );
    expect(error).toBeInstanceOf(ModelRefusalError);
    const refusal = error as ModelRefusalError;
    expect(refusal.name).toBe('ModelRefusalError');
    expect(refusal.operation).toBe('translateSectionUpdate');
    expect(refusal.category).toBe('frontier_llm');
    expect(refusal.explanation).toBe('Declined.');
    expect(refusal.partialChars).toBe(8);
    expect(refusal.message).toBe(
      'translateSectionUpdate: model refusal (stop_reason=refusal, category=frontier_llm) — the model declined the request; its output was discarded (8 chars of partial output): Declined.'
    );
  });

  it('refusal without stop_details → category none, no partial output', () => {
    const error = thrownBy(() =>
      assertCompleteResponse(response([], 'refusal'), 'evaluateDiff', 8192)
    );
    expect(error).toBeInstanceOf(ModelRefusalError);
    const refusal = error as ModelRefusalError;
    expect(refusal.category).toBeNull();
    expect(refusal.explanation).toBeNull();
    expect(refusal.partialChars).toBe(0);
    expect(refusal.message).toBe(
      'evaluateDiff: model refusal (stop_reason=refusal, category=none) — the model declined the request; its output was discarded'
    );
  });

  it('caps a long refusal explanation at 200 characters in the message', () => {
    const error = thrownBy(() =>
      assertCompleteResponse(
        response([], 'refusal', { type: 'refusal', category: null, explanation: 'x'.repeat(500) }),
        'op',
        1
      )
    ) as ModelRefusalError;
    expect(error.explanation).toHaveLength(500);
    expect(error.message.endsWith(`: ${'x'.repeat(200)}`)).toBe(true);
  });

  it.each(['model_context_window_exceeded', 'stop_sequence', 'tool_use', 'pause_turn'] as const)(
    '%s → UnexpectedStopReasonError',
    (stopReason) => {
      const error = thrownBy(() =>
        assertCompleteResponse(response([text('looks fine')], stopReason), 'triageForward', 8192)
      );
      expect(error).toBeInstanceOf(UnexpectedStopReasonError);
      expect((error as UnexpectedStopReasonError).stopReason).toBe(stopReason);
      expect((error as Error).message).toBe(
        `triageForward: unexpected stop_reason=${stopReason}; refusing to interpret the response`
      );
    }
  );

  it('a missing stop_reason → UnexpectedStopReasonError', () => {
    const error = thrownBy(() => assertCompleteResponse(response([text('?')], null), 'op', 1));
    expect(error).toBeInstanceOf(UnexpectedStopReasonError);
    expect((error as UnexpectedStopReasonError).stopReason).toBeNull();
    expect((error as Error).message).toBe(
      'op: unexpected stop_reason=null; refusing to interpret the response'
    );
  });

  it('none of the stop errors is a transport retry', () => {
    expect(isRetryableAnthropicError(new ModelRefusalError('op', 'cyber', null, 0))).toBe(false);
    expect(isRetryableAnthropicError(new UnexpectedStopReasonError('op', null))).toBe(false);
    expect(isRetryableAnthropicError(new TruncatedResponseError(1, 'op'))).toBe(false);
  });
});

describe('isRetryableAnthropicError: a stream cut short below the API', () => {
  /** What the SDK's MessageStream rejects with when the socket drops mid-read. */
  function dropped(): AnthropicError {
    const socket = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    return new AnthropicError('terminated', {
      cause: new TypeError('terminated', { cause: socket }),
    });
  }

  it('retries a connection dropped mid-read, and a body that ended early', () => {
    expect(isStreamCutShort(dropped())).toBe(true);
    expect(isRetryableAnthropicError(dropped())).toBe(true);
    for (const message of [
      'stream ended without producing a Message with role=assistant',
      'request ended without sending any chunks',
    ]) {
      expect(isStreamCutShort(new AnthropicError(message))).toBe(true);
      expect(isRetryableAnthropicError(new AnthropicError(message))).toBe(true);
    }
  });

  it('does not retry any other SDK-side error', () => {
    const other = new AnthropicError(
      'Unexpected event order, got message_start before receiving "message_stop"'
    );
    expect(isStreamCutShort(other)).toBe(false);
    expect(isRetryableAnthropicError(other)).toBe(false);
    expect(isRetryableAnthropicError(new Error('terminated'))).toBe(false);
  });

  // What messages.create() rejects with when the body is cut off mid-read.
  it('retries a bare TypeError("terminated"), and no other TypeError', () => {
    expect(isBodyCutShort(new TypeError('terminated'))).toBe(true);
    expect(isRetryableAnthropicError(new TypeError('terminated'))).toBe(true);
    for (const message of ['fetch failed', "Cannot read properties of undefined (reading 'x')"]) {
      expect(isBodyCutShort(new TypeError(message))).toBe(false);
      expect(isRetryableAnthropicError(new TypeError(message))).toBe(false);
    }
    expect(isBodyCutShort(new Error('terminated'))).toBe(false);
    expect(isBodyCutShort(dropped())).toBe(false);
  });

  // Fetch's errors come from Node's own undici, another realm under Jest,
  // where they fail `instanceof TypeError`; the match is by name and message.
  it("matches a TypeError from another realm, bare or as a stream drop's cause", () => {
    const foreign = vm.runInNewContext("new TypeError('terminated')") as Error;
    expect(foreign instanceof TypeError).toBe(false);
    expect(isBodyCutShort(foreign)).toBe(true);
    expect(isRetryableAnthropicError(foreign)).toBe(true);
    expect(isStreamCutShort(new AnthropicError('terminated', { cause: foreign }))).toBe(true);
  });

  it('keeps a refusal, a truncation, an auth error and a bad request non-retryable', () => {
    const headers = new Headers();
    expect(isRetryableAnthropicError(new ModelRefusalError('op', 'cyber', null, 0))).toBe(false);
    expect(isRetryableAnthropicError(new TruncatedResponseError(1, 'op'))).toBe(false);
    expect(
      isRetryableAnthropicError(new AuthenticationError(401, undefined, 'bad key', headers))
    ).toBe(false);
    expect(
      isRetryableAnthropicError(new BadRequestError(400, undefined, 'bad request', headers))
    ).toBe(false);
    // Even one with a TypeError behind it: an API error is judged by its status.
    const badRequest = new BadRequestError(400, undefined, 'bad request', headers);
    Object.assign(badRequest, { cause: new TypeError('terminated') });
    expect(isStreamCutShort(badRequest)).toBe(false);
    expect(isRetryableAnthropicError(badRequest)).toBe(false);
  });

  it('still retries the transient API errors it retried before', () => {
    expect(
      isRetryableAnthropicError(new APIConnectionError({ message: 'Connection error.' }))
    ).toBe(true);
    expect(
      isRetryableAnthropicError(new RateLimitError(429, undefined, 'slow', new Headers()))
    ).toBe(true);
  });
});

describe('addUsage', () => {
  it('starts from an all-zero accumulator', () => {
    expect(emptyApiUsage()).toStrictEqual({
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      apiCalls: 0,
    });
  });

  it('counts thinking tokens apart, without adding them to output (they are part of it)', () => {
    const usage = emptyApiUsage();
    addUsage(usage, {
      input_tokens: 900,
      output_tokens: 700,
      output_tokens_details: { thinking_tokens: 450 },
      cache_creation_input_tokens: 5000,
      cache_read_input_tokens: null,
    });
    addUsage(usage, {
      input_tokens: 100,
      output_tokens: 300,
      output_tokens_details: { thinking_tokens: 50 },
      cache_read_input_tokens: 5000,
    });
    expect(usage).toStrictEqual({
      inputTokens: 1000,
      outputTokens: 1000,
      thinkingTokens: 500,
      cacheCreationInputTokens: 5000,
      cacheReadInputTokens: 5000,
      apiCalls: 2,
    });
  });

  it('counts no thinking when the breakdown is null or absent', () => {
    const usage = emptyApiUsage();
    addUsage(usage, { input_tokens: 10, output_tokens: 20, output_tokens_details: null });
    addUsage(usage, { input_tokens: 10, output_tokens: 20 });
    expect(usage.thinkingTokens).toBe(0);
    expect(usage.outputTokens).toBe(40);
  });
});
