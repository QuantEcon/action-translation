# Sonnet 5.6 runs adaptive at effort low; Opus 5.6 takes Opus 5.5's settings

**Context**: Claude Sonnet 5.6 and Claude Opus 5.6 were released on 2026-12-21. On 2026-12-22
@mmcky asked to test them and upgrade the engine ("There is a new version of Sonnet and Opus
released today. We should test it and upgrade the backend for it"). He chose to support both
now, build `model-eval`, and move the default only on its report ("Support, build, you run").

The two models differ in what the engine must send:
- **Sonnet 5.6 accepts only adaptive thinking.** `disabled`, sent to Sonnet 5, and
  `between_tools`, sent to Sonnet 5.5, each return a 400. Its default effort is `medium`.
  Anthropic's migration guide gives adaptive at `low` for code that ran with thinking off, as
  the engine does on Sonnet 5 (D-2026-07-14-thinking-off-sonnet5). It adds about 16,000 tokens
  to `max_tokens` for documents and about 1,024 for classifiers.
- **Opus 5.6 carries Opus 5.5's thinking and tool-choice settings over**, at the same prices. It
  requires 30-day data retention unless the organization is eligible for zero data retention.

Both have a 1M-token context and 128K-token output. Both guides were read on 2026-12-22.

**Decision**: Two entries join the table in `models.ts`
(D-2026-10-19-per-model-request-policy):
- **`claude-sonnet-5-6`**: adaptive thinking at effort `low` for every operation, with the
  always-thinking output caps (128,000 for sections and documents, 32,768 for review, 16,384
  for analysis). `low` is the nearest this model allows to the thinking-off request the default
  sends. An evaluation against `claude-sonnet-5` then compares the models, not two thinking
  settings. The caps already hold the guide's extra room.
- **`claude-opus-5-6`**: Opus 5.5's policy, adaptive at effort `medium`, with the same caps.

Both are priced from their model cards. Sonnet 5.6 reads the prompt cache at $0.10 per million
tokens, as Sonnet 5.5 has since Anthropic lowered it on 2026-10-07. The table still carried
5.5's earlier $0.20, and this change corrects it.

**The default stays `claude-sonnet-5`.** Sonnet 5.6 replaces Sonnet 5.5 as the candidate for
the next default (#416). The switch cites a `model-eval` report from
QuantEcon/test-action-translation (D-2026-10-20-model-upgrades-measured-against-goldens).

**Not decided**:
- **Whether `low` is the right effort for quality.** The evaluation runs Sonnet 5.6 under this
  policy. A higher level would be a later change, measured the same way.
- **Server-side refusal fallbacks**, which stay off as D-2026-10-19-per-model-request-policy
  set. Sonnet 5.6 adds a refusal category, `cryptanalysis`. Like any refusal, it fails the file
  and names its category.
- **`claude-fable-5-2`**, released before these two, which is still unrecognized: it is sent the
  API's defaults and has no price.

**Consequences**:
- An edition can choose either model through `claude-model`. Sonnet 5.6's calls think, and
  thinking is billed as output, so a call costs more than Sonnet 5's at the same price per
  token. The evaluation measures by how much.
- Cost reports for `claude-sonnet-5-5` no longer overstate cache reads.

**Refs**: #416, #334, D-2026-10-19-per-model-request-policy, D-2026-07-14-thinking-off-sonnet5,
D-2026-10-20-model-upgrades-measured-against-goldens; log `2026-12-22-claude-5-6-models`.
