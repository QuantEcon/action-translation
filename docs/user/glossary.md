---
title: Translation Glossary
---

# Translation Glossary

The glossary system ensures consistent translation of technical terminology across all documents. When Claude encounters a glossary term, it uses the specified translation rather than choosing its own.

## Built-in glossaries

| Language | File | Terms | Last updated |
|----------|------|-------|--------------|
| Chinese (Simplified) | `glossary/zh-cn.json` | 367 | December 2026 |
| Farsi | `glossary/fa.json` | 357 | December 2025 |
| French | `glossary/fr.json` | 369 | September 2026 |
| Malayalam | `glossary/ml.json` | 93 | October 2026 (v0.8.0) |
| Japanese | `glossary/ja.json` | 357 | October 2026 (v1.2) |

These glossaries ship in the action repository (resolved from the checked-out repo at runtime — they are not baked into the bundle) and load automatically when the `target-language` matches. No configuration needed.

> The French glossary began as a machine-drafted economics glossary; native-speaker review is incorporated incrementally — programming-domain terms were reviewed in #78 and extended from the first native-editor lecture reviews (lecture-python-programming.fr #24/#25, August 2026).

> The Japanese glossary was machine-drafted (v1.0) and then reviewed term by term on PR #69 (July–September 2026). v1.1 applies that review, and v1.2 the rulings on #337 (October 2026): personal names stay in Latin script, terms with no established Japanese form stay in English (if in doubt, English), and compound names use ・. See [Language Configuration](language-config.md#japanese--ja) for the prompt rules that carry the same policy.

## How it works

The glossary is included in every translation prompt sent to Claude. For example, when translating to `zh-cn`, Claude sees:

```
GLOSSARY:
  - "utility function" → "效用函数"
  - "Bellman equation" → "贝尔曼方程"
  - "steady state" → "稳态"
  ...
```

This applies to all translation modes: sync (UPDATE, NEW), forward RESYNC, and whole-file translation.

## Glossary format

Each glossary is a JSON file with this structure:

```json
{
  "version": "1.0",
  "description": "Technical terms for quantitative economics",
  "terms": [
    {
      "en": "utility function",
      "zh-cn": "效用函数",
      "context": "economics"
    },
    {
      "en": "Bellman equation",
      "zh-cn": "贝尔曼方程",
      "context": "dynamic programming"
    }
  ]
}
```

Each term has:
- `en` — The English term (matched in source content)
- `{lang-code}` — The target language translation (e.g., `zh-cn`, `fa`)
- `context` — Optional category for disambiguation (e.g., `economics`, `statistics`, `programming`)

### Style examples (optional)

A glossary may also carry `style_examples` — sentence pairs exactly as a native-speaker editor approved them. They are rendered after the terms under a `STYLE EXAMPLES:` heading and tell the translator to match their register, sentence rhythm, punctuation and clause order (never their content). Use them for style that is easier to show than to state as a rule, and only with a measured case: the built-in glossaries ship no set — the Malayalam set was evaluated against the prompt rules on a held-out lecture and set aside as indistinguishable from them.

```json
{
  "version": "1.0",
  "terms": [],
  "style_examples": [
    {
      "en": "We can now use the `plt.style.use()` method to set the style sheet.",
      "ml": "ഇനി, `plt.style.use()` method ഉപയോഗിച്ച് നമുക്ക് style sheet set ചെയ്യാം.",
      "source": "lecture-python-programming.ml matplotlib"
    }
  ]
}
```

Each example has `en`, the target text under its language code, and an optional `source` (provenance; not sent to the model). A pair with no text for the language being translated is skipped. Keep the set small and fixed — it sits in the prompt-cached block of every call, so it costs little after the first request but is paid on every cold one.

## Using a custom glossary

To use your own glossary instead of the built-in one, specify the `glossary-path` input:

```yaml
- uses: QuantEcon/action-translation@v0
  with:
    mode: sync
    glossary-path: 'glossary/my-custom-glossary.json'
    # ... other inputs
```

`glossary-path` is an **override**, not an addition or a fallback: when set it is the only glossary used, and a file that cannot be read or parsed **fails the run** rather than silently reverting to the built-in terminology. Set it on **every** mode the repo runs — sync, rebase *and* review — so the translation is judged against the same terminology it was produced against. A review running on a different glossary from its sync will flag deliberate terminology choices as defects and miss violations of the terms the edition actually adopted, and since `terminology` is a gating category it will block auto-merge on correct work.

For the CLI, glossaries are loaded automatically based on the language code. The `forward` and `init` commands resolve candidates in this order, and report which one they used:

| Order | Candidate | Notes |
|-------|-----------|-------|
| 1 | `--glossary <path>` | When given, this is the **only** candidate — a missing or malformed file is a hard error, never a silent fallback |
| 2 | `<cwd>/glossary/{language}.json`, `<cwd>/glossary-{language}.json` | Lets a project override the estate defaults by carrying its own glossary |
| 3 | `{action-translation}/glossary/{language}.json` | The built-in glossary, resolved relative to the installed package — **not** to the working directory |

Every run prints the glossary it loaded (`✓ Loaded built-in glossary for zh-cn — 367 terms (…)`) or warns that it found none and lists every path it tried. A malformed glossary is an error rather than a silent skip. `forward` also prints what each resync request carried (`Request carried 367 of 367 glossary terms and 3 zh-cn rules`). If a glossary has no term at all under the language code a run asks for, such as `ZH-CN` instead of `zh-cn`, the run warns once and names that code.

## Adding terms to a glossary

1. Edit the relevant glossary file (e.g., `glossary/zh-cn.json`)
2. Add new term objects to the `terms` array
3. Follow these quality guidelines:
   - Use established translations from authoritative sources
   - Include context when a term has multiple translations in different fields
   - Prefer commonly accepted academic translations
   - Keep terms concise — short phrases, not full sentences

**Example — adding a new term:**

```json
{
  "en": "Pareto efficiency",
  "zh-cn": "帕累托效率",
  "context": "welfare economics"
}
```

## Adding a new language

To add glossary support for a new language:

1. Create `glossary/{lang-code}.json` (e.g., `glossary/es.json`)
2. Use the same JSON structure as existing glossaries
3. The target language field should match the language code (e.g., `"es"` for Spanish)
4. The glossary is loaded automatically when `target-language` matches the file name

**Planned languages:** Spanish (`es`)

## Context categories

Terms use these context categories for disambiguation:

| Context | Description | Examples |
|---------|-------------|----------|
| `economics` | General economic terminology | utility function, marginal cost |
| `statistics` | Statistical and probabilistic terms | variance, likelihood, posterior |
| `dynamic programming` | DP-specific terminology | Bellman equation, value function |
| `programming` | Code and software terms | array, function, iterator |
| `finance` | Financial terminology | bond price, yield curve |
| `linear algebra` | Matrix and vector terms | eigenvalue, determinant |
