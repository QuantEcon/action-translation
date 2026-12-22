# 2026-12-22 — Claude Sonnet 5.6 and Opus 5.6 in the engine

**Ask.** @mmcky: "There is a new version of Sonnet and Opus released today. We should test it
and upgrade the backend for it." He then chose "Support, build, you run": this PR supports both
models with no change of default. Next, `model-eval` is built in QuantEcon/test-action-translation,
and he runs it, `claude-sonnet-5` against `claude-sonnet-5-6`.

**What the models need** (Anthropic's release notes of 2026-12-21, both migration guides, the
model cards and the pricing page, read 2026-12-22):
- **Sonnet 5.6** (`claude-sonnet-5-6`, $2 / $10, cache reads $0.10) accepts only adaptive
  thinking. `disabled` and `between_tools` are each a 400. Its default effort is `medium`. The
  guide gives `low` for code that ran with thinking off, with about 16,000 more `max_tokens` for
  documents. It adds a refusal category to the Sonnet line, `cryptanalysis`, which Opus 5.5
  already returns.
- **Opus 5.6** (`claude-opus-5-6`, $4 / $20, cache reads $0.20) carries Opus 5.5's thinking and
  tool-choice settings over. It requires 30-day data retention unless the organization is eligible for it under zero
  data retention.
- **Both** have a 1M-token context and 128K-token output. The engine sends single-turn requests
  with no tools, so preserved thinking's history check, forced tool choice and the
  structured-output stop reason do not reach it. A `model_context_window_exceeded` stop falls
  into `UnexpectedStopReasonError`, as any stop other than `end_turn` does.

**Built** (`feat/claude-5-6-models`):
- `models.ts`: `ADAPTIVE_LOW` for Sonnet 5.6 and `ADAPTIVE_MEDIUM` for Opus 5.6, both at the
  always-thinking caps. Both patterns are added, and the 5.5 models are now "previous
  generation".
- `model-pricing.ts`: both prices. Sonnet 5.5's cache read is corrected from $0.20 to $0.10:
  Anthropic lowered it on 2026-10-07, and the table, checked 2026-10-19, missed it. Every
  entry was checked against the pricing page today.
- The model table and request-settings paragraph in `docs/user/action-reference.md`.
- Decision `D-2026-12-22-sonnet-5-6-adaptive-low`.

**Tests**: 3,306 across 92 suites (3,279 at `48e7dd2`; 27 new). They pin Sonnet 5.6's request
(adaptive, `low`, never `between_tools` or `disabled`), Opus 5.6's (identical to Opus 5.5's),
the caps on the streamed and non-streamed paths, both prices, and a Sonnet 5.6 cost.

**Not done**: `claude-fable-5-2` is still unrecognized (in the decision's *Not decided*). Nothing
here is billed, and no model call was made.
