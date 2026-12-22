# Chinese: full-width parentheses in prose, and a space on both sides of an inline role

**Context**: QuantEcon/project-translation's organiser plans a sweep of the Chinese edition's
parentheses and role spacing. It asked for the same two points as engine rules, so that new
translations don't reintroduce what the sweep corrects. Matt approved this in that session on
2026-12-22 ("Now, scoped, + rule" and "Both sides, + rewording"), and confirmed it in this
repository's session the same day ("Yes, open it now (Recommended)"). An Opus reviewer in that
session drafted the wording. It counted the engine-written text at
QuantEcon/lecture-python.zh-cn `d16fb11`:
- 888 full-width parenthesis pairs against 51 ASCII, 45 of them in one lecture
  (`survival_recursive_preferences`);
- the space after an inline role in 1,911 of 1,920 cases.

It also read #49, which added the spacing rule, as having no parsing cause: myst-parser 3.0.1
parses the role with or without the space. Those counts and that reading are relayed from that
session, not re-measured here.

**Decision**: zh-cn gets a third rule, and its second rule is reworded.
- **Parentheses (new).** In prose, full-width （） around Chinese asides and around Latin glosses
  or abbreviations that follow a Chinese term (正常增长（normal growth）, 常相对风险厌恶（CRRA）).
  ASCII parentheses stay in:
  - function and model notation (AR(1), f(x));
  - enumerators ((i));
  - citation years (Weil (1967));
  - code, math, and Markdown or MyST syntax.

  The model for it is ja's parentheses rule (`D-2026-10-22-ja-house-style`, H3). zh-cn names
  its exceptions, because Chinese economics prose writes more inline notation than ja's rule
  anticipates.
- **Spacing (reworded).** A space on both sides of an inline MyST role or Markdown link where
  it meets a Chinese character, and none next to full-width punctuation
  (请参阅 {doc}`介绍 <intro>` 中的例子; 见 {cite:t}`x`。). The old rule asked only for the space
  before the role.

**Why**: Both rules mostly describe what the model already writes, so they cost little. They
pin the convention the edition sweep applies, so later syncs keep to it.

**Not decided**:
- **The risk to watch:** whether the model puts full-width parentheses around notation the
  rule exempts, such as AR（1）. The first release's harness gate and §4b rate-check draw zh-cn
  translations, so read zh-cn output for it there.
- How the edition's existing text is brought into line. That is the sweep, which is
  project-translation's.

**Consequences**:
- Every zh-cn translation request changes. The release that carries this needs the full
  harness gate and §4b's rate-check. The rate-check needs an API key, and the key never comes
  to qe-mini1, so it runs on Matt's machine.
- The 5.6 model evaluation's zh-cn goldens are scored under whichever zh-cn prompt is on the
  engine it runs.

**Refs**: #49 (the original spacing rule); `D-2026-10-22-ja-house-style`;
`src/language-config.ts` (`LANGUAGE_CONFIGS['zh-cn']`); `docs/user/language-config.md`.
