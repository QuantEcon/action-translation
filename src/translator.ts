/**
 * Section-Based Translation Service
 *
 * Uses Claude Sonnet 4.5 to translate sections of MyST Markdown documents.
 *
 * Two modes:
 * 1. UPDATE: Claude sees old English, new English, current translation → produces updated translation
 * 2. NEW: Claude sees new English → produces new translation
 *
 * For full documents (new files), translates the entire content in one pass.
 */

import Anthropic from '@anthropic-ai/sdk';
import {
  APIError,
  AuthenticationError,
  RateLimitError,
  APIConnectionError,
  BadRequestError,
} from '@anthropic-ai/sdk';
import {
  Glossary,
  GlossaryTerm,
  SectionTranslationRequest,
  SectionTranslationResult,
  FullDocumentTranslationRequest,
  DocumentResyncRequest,
} from './types.js';
import * as core from '@actions/core';
import { getLanguageConfig } from './language-config.js';
import {
  DEFAULT_CLAUDE_MODEL,
  MAX_TOKENS,
  OperationClass,
  maxTokensFor,
  modelRequestParams,
  assertCompleteResponse,
  extractResponseText,
  isRetryableAnthropicError,
  ApiUsage,
  emptyApiUsage,
  addUsage,
} from './models.js';
import { unwrapDocumentFence } from './whole-document.js';

/**
 * Constants
 */
const INCOMPLETE_DOCUMENT_MARKER = '-----> INCOMPLETE DOCUMENT <------';

/**
 * The start of a whole-document failure whose response holds the incomplete-
 * document marker. Such a response ended normally: one that reaches its
 * output limit stops with `max_tokens` and is refused earlier as truncated
 * (TruncatedResponseError), so the marker always means the model chose to stop
 * (#428). The run report classifies a failure as `incomplete` by this text.
 */
export const INCOMPLETE_DOCUMENT_STOP =
  'The model stopped and printed the incomplete-document marker';

/** The whole-document failure for a response that holds the incomplete-document marker. */
export function incompleteDocumentError(outputTokens: number, maxTokens: number): string {
  return (
    `${INCOMPLETE_DOCUMENT_STOP} after ${outputTokens} output tokens, ` +
    `short of its limit of ${maxTokens}: the response was not truncated.`
  );
}

/** Retry configuration for API calls */
export const RETRY_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 1000, // 1s, 2s, 4s with exponential backoff
};

/**
 * Estimate the output tokens of a whole-document translation from the length of
 * its source. Used only to refuse a document before the call; nothing here is
 * sent to the model. The zh-cn factor is measured; the others are not.
 */
export function estimateOutputTokens(sourceLength: number, targetLanguage: string): number {
  // Base estimation: ~4 chars per token for most languages
  const baseTokens = Math.ceil(sourceLength / 4);

  // Language-specific expansion factors
  // Translation typically expands text, plus we preserve English code/math
  let expansionFactor = 1.5; // Default: 50% expansion

  // RTL languages (Arabic, Persian, Hebrew) need more margin due to verbose translations
  if (['ar', 'fa', 'he'].includes(targetLanguage)) {
    expansionFactor = 1.8;
  }

  // CJK languages (Chinese, Japanese, Korean) are more compact
  if (['zh', 'zh-tw', 'ja', 'ko'].includes(targetLanguage)) {
    expansionFactor = 1.3;
  }

  // 0.49 tokens per source character. 29 whole lectures in lecture-python.myst's
  // sync runs of 2026-10-24 to 2026-12-15 (claude-sonnet-5) took 0.44 to 0.53,
  // and with the buffer this is at or above every one of them.
  if (targetLanguage === 'zh-cn') {
    expansionFactor = 1.96;
  }

  const estimatedTokens = Math.ceil(baseTokens * expansionFactor);

  // Add buffer for prompts, formatting, etc.
  const buffer = 2000;

  return estimatedTokens + buffer;
}

/**
 * Check if a document is likely to exceed the whole-document output budget.
 * Returns null if document is translatable, otherwise returns an error message.
 *
 * The budget is `MAX_TOKENS.fullDocument` for every model. A model that always
 * thinks is sent a larger `max_tokens` (`maxTokensFor`), but that headroom is
 * for its thinking, not for admitting larger documents.
 */
function checkDocumentSize(sourceLength: number, targetLanguage: string): string | null {
  const estimated = estimateOutputTokens(sourceLength, targetLanguage);
  const OUTPUT_BUDGET_TOKENS = MAX_TOKENS.fullDocument;

  if (estimated > OUTPUT_BUDGET_TOKENS) {
    return (
      `Document too large: estimated ${estimated} tokens exceeds the output budget of ${OUTPUT_BUDGET_TOKENS} tokens. ` +
      `This document needs section-by-section translation rather than bulk translation.`
    );
  }

  // Log estimation for monitoring (debug-level, not shown unless TRANSLATE_DEBUG is set)
  if (process.env.TRANSLATE_DEBUG) {
    console.log(
      `Pre-flight check: source=${sourceLength} chars, estimated output=${estimated} tokens, output budget=${OUTPUT_BUDGET_TOKENS}`
    );
  }

  return null;
}

/**
 * Whether a glossary term has a translation for `language`. Only those terms
 * are rendered into a prompt; the rest would read `"term" → "undefined"`.
 */
function hasTranslation(term: GlossaryTerm, language: string): boolean {
  return typeof term[language] === 'string' && term[language] !== '';
}

/**
 * Format API error for user-friendly output
 */
function formatApiError(error: unknown): string {
  if (error instanceof AuthenticationError) {
    return 'Authentication failed: Invalid or expired API key. Check your anthropic-api-key secret.';
  }
  if (error instanceof RateLimitError) {
    return 'Rate limit exceeded: Too many requests. The action will retry automatically, or try again later.';
  }
  if (error instanceof APIConnectionError) {
    return 'Connection error: Unable to reach Anthropic API. Check network connectivity.';
  }
  if (error instanceof BadRequestError) {
    return `Bad request: ${error.message}. This may indicate an issue with the prompt or content.`;
  }
  if (error instanceof APIError) {
    if (error.message?.includes('overloaded')) {
      return 'Anthropic API is temporarily overloaded. Retries exhausted — please try again later.';
    }
    return `API error (${error.status}): ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Unknown translation error';
}

export class TranslationService {
  private client: Anthropic;
  private model: string;
  private debug: boolean;
  // Counted at the chokepoint so retried/discarded attempts are included —
  // the per-result tokensUsed fields miss them (#164/F53).
  private usage: ApiUsage = emptyApiUsage();
  // The model named on every final message. With server-side fallbacks off it
  // is the requested model; a run report records it so that a measurement can
  // show which model served it.
  private servedModels = new Set<string>();
  // Attempts retried after a transient error (429, 5xx, overload, connection).
  private retries = 0;
  // Whole-document responses that came back wrapped in a code fence (#363).
  private fenceUnwraps = 0;
  // Language keys already warned about matching no glossary term, so a
  // section-by-section run warns once rather than once per section (#348).
  private glossaryKeysWarned = new Set<string>();

  constructor(apiKey: string, model: string = DEFAULT_CLAUDE_MODEL, debug: boolean = false) {
    // maxRetries: 0 — callWithRetry owns the whole retry budget. The SDK's
    // default 2 silently multiplied the hand-rolled 3 into up to 9 HTTP
    // attempts while the log said `attempt N/3` (#164).
    this.client = new Anthropic({ apiKey, maxRetries: 0 });
    this.model = model;
    this.debug = debug;
  }

  private log(message: string): void {
    if (this.debug) {
      core.info(`[Translator] ${message}`);
    }
  }

  /** Total API usage this instance has accumulated, retries included. */
  getUsage(): ApiUsage {
    return { ...this.usage };
  }

  /** Every model that served a final message on this instance, sorted. */
  getServedModels(): string[] {
    return [...this.servedModels].sort();
  }

  /** How many attempts this instance retried after a transient error. */
  getRetryCount(): number {
    return this.retries;
  }

  /**
   * How many whole-document responses on this instance came back wrapped in a
   * code fence and were unwrapped (#363).
   */
  getFenceUnwrapCount(): number {
    return this.fenceUnwraps;
  }

  /**
   * A whole-document response with a code fence wrapping it removed, when
   * `unwrapDocumentFence` finds one (#363). Each unwrap is logged with or
   * without debug, and counted: how often the model wraps is a measurement.
   */
  private unwrapDocument(
    text: string,
    references: readonly string[],
    operationName: string
  ): string {
    const result = unwrapDocumentFence(text, references);
    if (result.unwrapped) {
      this.fenceUnwraps++;
      core.info(
        `[Translator] ${operationName}: removed a code fence wrapping the whole document (#363)`
      );
    }
    return result.text;
  }

  /**
   * Sleep for a given number of milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Call Claude API with retry logic and exponential backoff.
   *
   * The request carries the model's thinking / effort fields for the operation
   * class (`modelRequestParams`), and only a response that ended naturally is
   * returned: a max_tokens stop, a refusal or any other stop reason throws a
   * typed error once the attempt's usage has been counted.
   *
   * Retries on transient errors:
   * - RateLimitError (429)
   * - APIConnectionError (network issues)
   * - APIError with 5xx status (server errors)
   * - APIError with overloaded_error (status undefined)
   * - a stream cut short: the connection dropped mid-read ('terminated'), or
   *   the body ended before the message did (`isStreamCutShort`). The
   *   abandoned attempt has no final usage, so none is counted for it; the
   *   retry is counted as any other.
   *
   * Does NOT retry on:
   * - AuthenticationError (invalid API key)
   * - BadRequestError (prompt issues)
   * - TruncatedResponseError, ModelRefusalError, UnexpectedStopReasonError
   *   (a rerun at the same cap cannot fit; a refusal is not transient)
   * - Other non-transient errors
   */
  private async callWithRetry(
    createParams: {
      model: string;
      max_tokens: number;
      messages: Anthropic.MessageParam[];
    },
    operationName: string,
    operationClass: OperationClass
  ): Promise<Anthropic.Message> {
    const { maxRetries, baseDelayMs } = RETRY_CONFIG;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const stream = this.client.messages.stream({
          ...createParams,
          ...modelRequestParams(createParams.model, operationClass),
        });
        const message = await stream.finalMessage();
        addUsage(this.usage, message.usage);
        // Before the stop check: a refused or truncated message was served too.
        if (message.model) {
          this.servedModels.add(message.model);
        }
        this.log(
          `${operationName}: tokens in=${message.usage.input_tokens} out=${message.usage.output_tokens} cacheRead=${message.usage.cache_read_input_tokens ?? 0} cacheWrite=${message.usage.cache_creation_input_tokens ?? 0}`
        );
        // Only an end_turn is usable. A max_tokens stop means the output was
        // cut off mid-document, and the model never got to emit its
        // incomplete-document marker; a mid-stream refusal keeps partial text.
        // Committing either would silently ship a broken translation, so fail
        // the operation loudly — after addUsage above, since both are billed.
        // The typed errors are not retryable below.
        assertCompleteResponse(message, operationName, createParams.max_tokens);
        return message;
      } catch (error) {
        // Don't retry on non-transient errors
        if (error instanceof AuthenticationError || error instanceof BadRequestError) {
          throw error;
        }

        // Check for transient errors worth retrying
        const isRetryable = isRetryableAnthropicError(error);

        if (!isRetryable || attempt === maxRetries) {
          throw error;
        }

        const delay = baseDelayMs * Math.pow(2, attempt - 1); // 1s, 2s, 4s
        this.retries++;
        this.log(
          `${operationName}: retryable error on attempt ${attempt}/${maxRetries}: ${error instanceof Error ? error.message : error}. Retrying in ${delay}ms...`
        );
        await this.sleep(delay);
      }
    }

    // Should never reach here
    throw new Error('Unexpected: retry loop completed without result');
  }

  /**
   * One user message split at the stable / per-call boundary, with a
   * cache_control breakpoint on the stable block (#292).
   *
   * The stable block (operation rules + language rules + glossary) must be
   * byte-identical across calls to the SAME prompt builder — each builder's
   * rules differ, so each writes its own cache entry rather than sharing one
   * across all translator operations (a typical run is dominated by a single
   * builder, so this costs little). Anything per-call (customInstructions,
   * document content) belongs in the volatile block. Repeat calls then read
   * the stable block at ~0.1× the input rate (5-minute TTL, refreshed by
   * every read). Below the model's minimum cacheable prefix the marker is
   * silently ignored, which is harmless.
   */
  private cachedPromptMessages(
    stablePrefix: string,
    volatileSuffix: string
  ): Anthropic.MessageParam[] {
    return [
      {
        role: 'user',
        content: [
          { type: 'text', text: stablePrefix, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: volatileSuffix },
        ],
      },
    ];
  }

  /**
   * Translate a section (update, new, or resync)
   */
  async translateSection(request: SectionTranslationRequest): Promise<SectionTranslationResult> {
    try {
      if (request.mode === 'update') {
        return await this.translateSectionUpdate(request);
      } else if (request.mode === 'resync') {
        return await this.translateSectionResync(request);
      } else {
        return await this.translateNewSection(request);
      }
    } catch (error) {
      return {
        success: false,
        error: formatApiError(error),
      };
    }
  }

  /**
   * Update existing section (mode='update')
   * Claude sees: old English, new English, current translation → produces updated translation
   */
  private async translateSectionUpdate(
    request: SectionTranslationRequest
  ): Promise<SectionTranslationResult> {
    const { oldEnglish, newEnglish, currentTranslation, sourceLanguage, targetLanguage, glossary } =
      request;

    if (!oldEnglish || !newEnglish || !currentTranslation) {
      return {
        success: false,
        error: 'Update mode requires oldEnglish, newEnglish, and currentTranslation',
      };
    }

    const glossarySection = glossary ? this.formatGlossary(glossary, targetLanguage) : '';
    const languageConfig = getLanguageConfig(targetLanguage);
    const additionalRules =
      languageConfig.additionalRules.length > 0
        ? languageConfig.additionalRules.map((rule, i) => `${9 + i}. ${rule}`).join('\n')
        : '';

    const stablePrefix = `You are updating a translation of a technical document section from ${sourceLanguage} to ${targetLanguage}.

TASK: The ${sourceLanguage} section has been modified. Update the existing ${targetLanguage} translation to reflect these changes.

CRITICAL RULES:
1. Compare the OLD and NEW ${sourceLanguage} versions to understand what changed
2. Update the CURRENT ${targetLanguage} translation to reflect these changes
3. Maintain consistency with the existing ${targetLanguage} style and terminology
4. Preserve all MyST Markdown formatting, code blocks, math equations, and directives
5. DO NOT translate code, math, URLs, or technical identifiers
6. **NEVER remove i18n/localization code from code cells.** The translation may contain extra code inside code cells that does NOT exist in the source — this is intentional localization (e.g., font configuration like \`from matplotlib import font_manager\`, \`fontP.set_family('SimHei')\`, \`plt.rcParams\` settings, or lines marked \`# i18n\`). Always preserve these.
7. Use the glossary for consistent terminology
8. MARKDOWN SYNTAX: Ensure proper markdown syntax in your output:
   - Headings MUST have a space after # (e.g., "## Title" not "##Title")
   - Code blocks must have matching \`\`\` delimiters
   - Math blocks must have matching $$ delimiters
   - CRITICAL: Do NOT mix fence markers - use $$...$$ for math OR \`\`\`{math}...\`\`\` for directive math, but NEVER $$...\`\`\` or \`\`\`...$$
${additionalRules}
${additionalRules ? '' : '9. '}Return ONLY the updated ${targetLanguage} section, no explanations
${glossarySection}`;

    // customInstructions is per-file, so it sits below the glossary in the
    // volatile block to keep the cacheable prefix byte-identical (#292).
    const volatileSuffix = `${request.customInstructions || ''}

[OLD ${sourceLanguage} VERSION]
${oldEnglish}
[/OLD ${sourceLanguage} VERSION]

[NEW ${sourceLanguage} VERSION]
${newEnglish}
[/NEW ${sourceLanguage} VERSION]

[CURRENT ${targetLanguage} TRANSLATION]
${currentTranslation}
[/CURRENT ${targetLanguage} TRANSLATION]

Provide ONLY the updated ${targetLanguage} translation. Do not include any markers, explanations, or comments.`;

    this.log(`Translating section update, mode=update`);
    this.log(`Old ${sourceLanguage} length: ${oldEnglish.length}`);
    this.log(`New ${sourceLanguage} length: ${newEnglish.length}`);
    this.log(`Current ${targetLanguage} length: ${currentTranslation.length}`);

    const response = await this.callWithRetry(
      {
        model: this.model,
        max_tokens: maxTokensFor(this.model, 'section'),
        messages: this.cachedPromptMessages(stablePrefix, volatileSuffix),
      },
      'translateSectionUpdate',
      'section'
    );

    // Every text block (a thinking block can come first). No text is a failure,
    // not an empty success: on '' file-processor silently keeps the stale
    // title / intro.
    const text = extractResponseText(response).trim();
    if (!text) {
      return {
        success: false,
        error: 'translateSectionUpdate: response contained no text',
      };
    }

    this.log(`Translated section length: ${text.length}`);

    return {
      success: true,
      translatedSection: text,
      tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
    };
  }

  /**
   * Resync existing section (mode='resync')
   * Claude sees: current English + current translation → produces resynced translation
   *
   * Used for drift recovery when no baseline (old English) is available.
   * Preserves existing translation style, terminology, and localization
   * wherever the meaning hasn't changed.
   */
  private async translateSectionResync(
    request: SectionTranslationRequest
  ): Promise<SectionTranslationResult> {
    const { newEnglish, currentTranslation, sourceLanguage, targetLanguage, glossary } = request;

    if (!newEnglish || !currentTranslation) {
      return {
        success: false,
        error: 'Resync mode requires newEnglish (current source) and currentTranslation',
      };
    }

    const glossarySection = glossary ? this.formatGlossary(glossary, targetLanguage) : '';
    const languageConfig = getLanguageConfig(targetLanguage);
    const additionalRules =
      languageConfig.additionalRules.length > 0
        ? languageConfig.additionalRules.map((rule, i) => `${8 + i}. ${rule}`).join('\n')
        : '';

    const stablePrefix = `You are resyncing a ${targetLanguage} translation to match the current ${sourceLanguage} source.

TASK: The ${sourceLanguage} source may have changed since the translation was made. Update the ${targetLanguage} translation to accurately reflect the current source content.

CRITICAL RULES:
1. Preserve the existing ${targetLanguage} translation style, terminology choices, and localization decisions wherever the meaning hasn't changed
2. Only modify parts of the translation where the ${sourceLanguage} source has different content
3. Preserve all MyST Markdown formatting, code blocks, math equations, and directives
4. DO NOT translate code, math, URLs, or technical identifiers
5. **NEVER remove i18n/localization code from code cells.** The translation may contain extra code inside code cells that does NOT exist in the source — this is intentional localization (e.g., font configuration like \`from matplotlib import font_manager\`, \`fontP.set_family('SimHei')\`, \`plt.rcParams\` settings, or lines marked \`# i18n\`). Always preserve these.
6. Use the glossary for consistent terminology
7. MARKDOWN SYNTAX: Ensure proper markdown syntax:
   - Headings MUST have a space after # (e.g., "## Title" not "##Title")
   - Code blocks must have matching \`\`\` delimiters
   - Math blocks must have matching $$ delimiters
   - CRITICAL: Do NOT mix fence markers - use $$...$$ for math OR \`\`\`{math}...\`\`\` for directive math, but NEVER $$...\`\`\` or \`\`\`...$$
${additionalRules}
${additionalRules ? '' : '8. '}Return ONLY the updated ${targetLanguage} section, no explanations
${glossarySection}`;

    const volatileSuffix = `${request.customInstructions || ''}

[CURRENT ${sourceLanguage} SOURCE]
${newEnglish}
[/CURRENT ${sourceLanguage} SOURCE]

[EXISTING ${targetLanguage} TRANSLATION]
${currentTranslation}
[/EXISTING ${targetLanguage} TRANSLATION]

Provide ONLY the resynced ${targetLanguage} translation. Preserve the existing translation's style and only change what's needed to match the current source. Do not include any markers, explanations, or comments.`;

    this.log(`Translating section resync, mode=resync`);
    this.log(`Current ${sourceLanguage} length: ${newEnglish.length}`);
    this.log(`Existing ${targetLanguage} length: ${currentTranslation.length}`);

    const response = await this.callWithRetry(
      {
        model: this.model,
        max_tokens: maxTokensFor(this.model, 'section'),
        messages: this.cachedPromptMessages(stablePrefix, volatileSuffix),
      },
      'translateSectionResync',
      'section'
    );

    const text = extractResponseText(response).trim();
    if (!text) {
      return {
        success: false,
        error: 'translateSectionResync: response contained no text',
      };
    }

    this.log(`Resynced section length: ${text.length}`);

    return {
      success: true,
      translatedSection: text,
      tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
    };
  }

  /**
   * Translate new section (mode='new')
   * Claude sees: English section → produces translation
   */
  private async translateNewSection(
    request: SectionTranslationRequest
  ): Promise<SectionTranslationResult> {
    const { englishSection, sourceLanguage, targetLanguage, glossary } = request;

    if (!englishSection) {
      return {
        success: false,
        error: 'New mode requires englishSection',
      };
    }

    const glossarySection = glossary ? this.formatGlossary(glossary, targetLanguage) : '';
    const languageConfig = getLanguageConfig(targetLanguage);
    const additionalRules =
      languageConfig.additionalRules.length > 0
        ? languageConfig.additionalRules.map((rule, i) => `${9 + i}. ${rule}`).join('\n')
        : '';

    const stablePrefix = `You are translating a new section of technical documentation from ${sourceLanguage} to ${targetLanguage}.

RULES:
1. Translate all prose content accurately
2. Preserve all MyST Markdown formatting, structure, and directives
3. DO NOT translate code blocks (keep code as-is)
4. DO NOT translate mathematical equations (keep LaTeX as-is)
5. DO NOT translate URLs, file paths, or technical identifiers
6. Use the glossary for consistent terminology
7. Maintain heading structure and levels
8. MARKDOWN SYNTAX: Ensure proper markdown syntax in your output:
   - Headings MUST have a space after # (e.g., "## Title" not "##Title")
   - Code blocks must have matching \`\`\` delimiters
   - Math blocks must have matching $$ delimiters
   - CRITICAL: Do NOT mix fence markers - use $$...$$ for math OR \`\`\`{math}...\`\`\` for directive math, but NEVER $$...\`\`\` or \`\`\`...$$
${additionalRules}
${additionalRules ? '' : '9. '}Return ONLY the translated section, no explanations
${glossarySection}`;

    const volatileSuffix = `${request.customInstructions || ''}

[${sourceLanguage} SECTION TO TRANSLATE]
${englishSection}
[/END SECTION]

Provide ONLY the ${targetLanguage} translation. Do not include any markers, explanations, or comments.`;

    this.log(`Translating new section, mode=new`);
    this.log(`${sourceLanguage} section length: ${englishSection.length}`);

    const response = await this.callWithRetry(
      {
        model: this.model,
        max_tokens: maxTokensFor(this.model, 'section'),
        messages: this.cachedPromptMessages(stablePrefix, volatileSuffix),
      },
      'translateNewSection',
      'section'
    );

    const text = extractResponseText(response).trim();
    if (!text) {
      return {
        success: false,
        error: 'translateNewSection: response contained no text',
      };
    }

    this.log(`Translated section length: ${text.length}`);

    return {
      success: true,
      translatedSection: text,
      tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
    };
  }

  /**
   * Translate full document (for new files)
   */
  async translateFullDocument(
    request: FullDocumentTranslationRequest
  ): Promise<SectionTranslationResult> {
    const { content, sourceLanguage, targetLanguage, glossary } = request;

    const glossarySection = glossary ? this.formatGlossary(glossary, targetLanguage) : '';
    const languageConfig = getLanguageConfig(targetLanguage);
    const additionalRules =
      languageConfig.additionalRules.length > 0
        ? languageConfig.additionalRules.map((rule, i) => `${10 + i}. ${rule}`).join('\n')
        : '';

    const stablePrefix = `You are translating a complete technical lecture from ${sourceLanguage} to ${targetLanguage}.

RULES:
1. Translate all prose content
2. Preserve all MyST Markdown directives and structure exactly
3. DO NOT translate code blocks (keep code as-is)
4. DO NOT translate mathematical equations (keep LaTeX as-is)
5. DO NOT translate URLs, file paths, or technical identifiers
6. Use the provided glossary for consistent terminology
7. Maintain the exact same heading structure and anchors
8. MARKDOWN SYNTAX: Ensure proper markdown syntax in your output:
   - Headings MUST have a space after # (e.g., "## Title" not "##Title")
   - Code blocks must have matching \`\`\` delimiters  
   - Math blocks must have matching $$ delimiters
   - CRITICAL: Do NOT mix fence markers - use $$...$$ for math OR \`\`\`{math}...\`\`\` for directive math, but NEVER $$...\`\`\` or \`\`\`...$$
9. DIRECTIVE BLOCKS: MyST directive blocks MUST be balanced:
   - Every \`\`\`{exercise-start} MUST have matching \`\`\`{exercise-end}
   - Every \`\`\`{solution-start} MUST have matching \`\`\`{solution-end}
   - Every \`\`\`{code-cell} MUST have closing \`\`\`
${additionalRules}
${glossarySection}

IMPORTANT: You MUST translate the ENTIRE document. Do not stop mid-sentence or mid-code.
If you are approaching token limits and cannot complete the translation, print:
"${INCOMPLETE_DOCUMENT_MARKER}"
`;

    const volatileSuffix = `${request.customInstructions || ''}

CONTENT:
${content}

Provide the complete translated document maintaining exact MyST structure.`;

    // Pre-flight check: verify document is within API limits
    const sizeError = checkDocumentSize(content.length, targetLanguage);
    if (sizeError) {
      throw new Error(sizeError);
    }

    // Use maximum tokens for all translatable documents (more for a model that
    // always thinks: its thinking shares the cap)
    const maxTokens = maxTokensFor(this.model, 'fullDocument');

    this.log(`Translating full document`);
    this.log(`Content length: ${content.length} chars`);

    const response = await this.callWithRetry(
      {
        model: this.model,
        max_tokens: maxTokens,
        messages: this.cachedPromptMessages(stablePrefix, volatileSuffix),
      },
      'translateFullDocument',
      'fullDocument'
    );

    const translatedText = this.unwrapDocument(
      extractResponseText(response).trim(),
      [content],
      'translateFullDocument'
    );
    if (!translatedText) {
      return {
        success: false,
        error: 'translateFullDocument: response contained no text',
      };
    }

    // Check for incomplete translation marker
    if (translatedText.includes(INCOMPLETE_DOCUMENT_MARKER)) {
      return {
        success: false,
        error: incompleteDocumentError(response.usage.output_tokens, maxTokens),
      };
    }

    this.log(
      `Translation complete: ${response.usage.input_tokens} input tokens, ${response.usage.output_tokens} output tokens`
    );

    return {
      success: true,
      translatedSection: translatedText,
      tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
    };
  }

  /**
   * Resync a full document (whole-file RESYNC for forward command).
   *
   * Claude sees the complete SOURCE document and the complete existing TARGET
   * translation, and produces an updated translation that faithfully reflects
   * the current source while preserving the existing translation's style,
   * terminology choices, and localization additions.
   *
   * This is the recommended approach over section-by-section RESYNC because:
   * - Preserves cross-section context (localized plot labels, font config)
   * - 2-3× cheaper (glossary sent once, not per-section)
   * - Fewer diff lines (more surgical changes)
   */
  async translateDocumentResync(request: DocumentResyncRequest): Promise<SectionTranslationResult> {
    const { sourceContent, targetContent, sourceLanguage, targetLanguage, glossary } = request;

    const glossarySection = glossary ? this.formatGlossary(glossary, targetLanguage) : '';
    const languageConfig = getLanguageConfig(targetLanguage);
    const additionalRules =
      languageConfig.additionalRules.length > 0
        ? languageConfig.additionalRules.map((rule, i) => `${9 + i}. ${rule}`).join('\n')
        : '';
    // What the request carries, for the caller to report beside what it
    // loaded: until #348, a key that matched nothing sent nothing unannounced.
    const sent = {
      glossaryTermsSent: (glossary?.terms ?? []).filter((term) =>
        hasTranslation(term, targetLanguage)
      ).length,
      languageRulesSent: languageConfig.additionalRules.length,
    };

    const stablePrefix = `You are a professional translator specialising in quantitative economics.

You are given:
1. The **current ${sourceLanguage} source** document (authoritative)
2. The **current ${targetLanguage} translation** (may be outdated or have errors)

Your task: produce an **updated ${targetLanguage} translation** that accurately reflects the current ${sourceLanguage} source.

## Critical rules

1. **Preserve the existing translation's style, terminology, and localization choices** wherever the meaning hasn't changed. Do NOT re-translate sections that are already correct — keep them exactly as-is.
2. **Fix any errors** in the translation — missing content, incorrect formulas, wrong code, structural differences.
3. **Add any missing content** that exists in the source but not in the translation.
4. **Remove any content** that exists in the translation but not in the source — EXCEPT for i18n/localization additions (see rule 6).
5. **Preserve all MyST Markdown syntax** exactly — directives, roles, code blocks, math blocks, cross-references, frontmatter.
6. **The existing translation's in-code localization is ground truth — NEVER revert it to ${sourceLanguage}.** Code cells in the translation often deliberately differ from the source: every line containing ${targetLanguage} text or other localization was added on purpose, usually by hand. Apply these rules line by line:
   - If the source code around a localized line is unchanged: keep that line EXACTLY as it is in the translation.
   - If the source changed the surrounding code: carry the localization into the updated code — keep the label/mapping machinery and translate any new user-visible strings to match.
   - Drop a localized line only when the source removed the code it belongs to entirely.
   - NEVER replace a localized string with its ${sourceLanguage} source equivalent.
   Common localization patterns that MUST be preserved:
   - Font configuration: \`from matplotlib import font_manager\`, \`fontP = font_manager.FontProperties()\`, \`fontP.set_family('SimHei')\`, \`fontP.set_size(14)\`
   - rcParams: \`plt.rcParams['font.sans-serif'] = ['SimHei']\`, \`plt.rcParams['axes.unicode_minus'] = False\`
   - Translated plot strings: \`set_xlabel\`/\`set_ylabel\`/\`set_title\`/\`legend\`/\`annotate\`/\`ax.text\` labels, legend-label lists, plotly trace names
   - Label-translation dicts and column mappings: \`DataFrame.rename\` maps, CSV column-name mappings, country/category name lists, date formatters
   - Data-source substitutions that load localized data: a read of a file that exists only in the translation repo (e.g. \`pd.read_csv("datasets/country_code_cn.csv")\` or a localized JSON/CSV mapping) and the localized column names selected from it. The file is invisible to you because it lives only in the translation repo — that is exactly why the substitution was made by hand. Keep the translation's read and its column choices even when the source derives the same data differently, and apply source-side data updates (new rows, categories, entities) THROUGH the localized mechanism rather than reverting to the source's derivation.
   - Translated \`print()\` strings and docstrings
   - Any imports, variable assignments, or configuration lines that appear in the translation's code cells but not in the source's code cells
   - Locale-appropriate reference links
   - Full-width punctuation where conventionally used
   - Lines marked with \`# i18n\` comments
   Keep localized label text as plain strings — NEVER wrap ${targetLanguage} text in math delimiters (\`$...$\`).
   When in doubt about whether a code line in the translation is localization, **keep the translation's version**.
7. **Preserve the frontmatter (YAML between --- markers) from the TARGET translation** — do not replace it with the source frontmatter. Only update the heading-map if section headings changed.
8. **Use the glossary below for consistent terminology** — when a term from the glossary appears, use the specified translation.
${additionalRules}
${glossarySection}

## Output format

Return ONLY the complete updated ${targetLanguage} document. No explanations, no commentary, no code fences wrapping the document. Start directly with the document's first line: the frontmatter \`---\` marker if the ${targetLanguage} translation has frontmatter, otherwise its first content line. NEVER add a \`---\` marker to a document that does not have frontmatter.
`;

    const volatileSuffix = `${request.customInstructions || ''}

## Current ${sourceLanguage} Source

${sourceContent}

## Current ${targetLanguage} Translation

${targetContent}`;

    // Pre-flight check: verify document is within API limits
    const sizeError = checkDocumentSize(sourceContent.length, targetLanguage);
    if (sizeError) {
      throw new Error(sizeError);
    }

    const maxTokens = maxTokensFor(this.model, 'fullDocument');

    this.log(`Resyncing full document`);
    this.log(`Source length: ${sourceContent.length} chars`);
    this.log(`Target length: ${targetContent.length} chars`);

    try {
      const response = await this.callWithRetry(
        {
          model: this.model,
          max_tokens: maxTokens,
          messages: this.cachedPromptMessages(stablePrefix, volatileSuffix),
        },
        'translateDocumentResync',
        'fullDocument'
      );

      const translatedText = this.unwrapDocument(
        extractResponseText(response).trim(),
        [sourceContent, targetContent],
        'translateDocumentResync'
      );
      if (!translatedText) {
        return {
          success: false,
          error: 'translateDocumentResync: response contained no text',
          ...sent,
        };
      }

      // Check for incomplete translation marker
      if (translatedText.includes(INCOMPLETE_DOCUMENT_MARKER)) {
        return {
          success: false,
          error: incompleteDocumentError(response.usage.output_tokens, maxTokens),
          ...sent,
        };
      }

      this.log(
        `Resync complete: ${response.usage.input_tokens} input tokens, ${response.usage.output_tokens} output tokens`
      );

      return {
        success: true,
        translatedSection: translatedText,
        tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
        ...sent,
      };
    } catch (error) {
      return {
        success: false,
        error: formatApiError(error),
        ...sent,
      };
    }
  }

  /**
   * Format glossary for inclusion in prompt
   */
  private formatGlossary(glossary: Glossary, targetLanguage: string): string {
    if (!glossary.terms || glossary.terms.length === 0) {
      return '';
    }

    const kept = glossary.terms.filter((term) => {
      // A term without a translation for this language would render as
      // `"term" → "undefined"` in the prompt — skip it and say so.
      if (hasTranslation(term, targetLanguage)) {
        return true;
      }
      this.log(`Glossary term "${term.en}" has no ${targetLanguage} translation — skipped`);
      return false;
    });

    // No term at all means the key matched nothing, not a sparse glossary: a
    // display label or a case drift (`ZH-CN`). The per-term lines above print
    // only in debug mode, so warn where a normal run shows it (#348).
    if (kept.length === 0 && !this.glossaryKeysWarned.has(targetLanguage)) {
      this.glossaryKeysWarned.add(targetLanguage);
      core.warning(
        `Glossary has ${glossary.terms.length} terms but none for "${targetLanguage}", so the ` +
          `request carries no glossary terms. Glossary entries are keyed by language code (e.g. "zh-cn").`
      );
    }

    const terms = kept
      .map((term) => {
        const translation = term[targetLanguage];
        const context = term.context ? ` (${term.context})` : '';
        return `  - "${term.en}" → "${translation}"${context}`;
      })
      .join('\n');

    return `GLOSSARY:
${terms}
${this.formatStyleExamples(glossary, targetLanguage)}`;
  }

  /**
   * Format the glossary's editor-approved sentence pairs as style exemplars.
   *
   * Rendered inside the glossary section, so it sits in the prompt-cached
   * stable block of every builder and reaches every write path with no extra
   * plumbing. The set is fixed per glossary version (no per-call retrieval) —
   * the stable block must be byte-identical across calls to stay cacheable.
   */
  private formatStyleExamples(glossary: Glossary, targetLanguage: string): string {
    const examples = (glossary.style_examples ?? []).filter(
      (example) => typeof example[targetLanguage] === 'string' && example[targetLanguage] !== ''
    );
    if (examples.length === 0) {
      return '';
    }

    const pairs = examples
      .map(
        (example) =>
          `  EN: ${example.en}\n  ${targetLanguage.toUpperCase()}: ${example[targetLanguage]}`
      )
      .join('\n\n');

    return `
STYLE EXAMPLES:
Sentences from earlier lectures, exactly as the native-speaker editor approved them. Match their register, sentence rhythm, comma placement, verb forms and clause order in your own translation. They illustrate style only — never copy their content, and where an example and a numbered rule seem to differ, follow the rule.
${pairs}
`;
  }
}
