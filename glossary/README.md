# Translation Glossaries

This folder contains built-in translation glossaries for the Translation Sync Action.

## Structure

Each language has its own glossary file:

```
glossary/
├── README.md          # This file
├── zh-cn.json         # Simplified Chinese glossary
├── fa.json            # Persian/Farsi glossary
└── fr.json            # French glossary
```

Planned languages (`es`, `zh-tw`) are listed under
[File Naming Convention](#file-naming-convention) below.

## File Naming Convention

Glossary files are named using **language codes**:

- `zh-cn.json` - Simplified Chinese (中文简体)
- `fa.json` - Persian/Farsi (فارسی)
- `fr.json` - French (Français)
- `ml.json` - Malayalam (മലയാളം)
- `ja.json` - Japanese (日本語)
- `zh-tw.json` - Traditional Chinese (中文繁體) - future
- `es.json` - Spanish (Español) - future

The filename **must match** the `target-language` input in the workflow configuration.

## How It Works

When the action runs with `target-language: 'zh-cn'`:

1. Loads `glossary/zh-cn.json` automatically
2. Includes terms in translation prompts to Claude
3. Ensures consistent terminology across all translations

## Current Glossaries

### Simplified Chinese (`zh-cn.json`)

**Status**: ✅ Complete (367 terms)

**Contents**:
- ~160 economic terms (GDP, equilibrium, fiscal policy, etc.)
- ~100 mathematical terms (eigenvalue, matrix, derivative, etc.)
- ~35 statistical terms (distribution, regression, variance, etc.)
- ~45 economist names (Robert Solow, Kenneth Arrow, etc.)
- ~17 miscellaneous terms

**Maintained by**: QuantEcon team

**Last updated**: December 2026 (batch 1: ten terms from the review of QuantEcon/lecture-python.zh-cn#308, approved by a native reader)

### Persian/Farsi (`fa.json`)

**Status**: ✅ Complete (357 terms)

**Contents**:
- ~160 economic terms (تولید ناخالص داخلی, تعادل, سیاست مالی, etc.)
- ~100 mathematical terms (مقدار ویژه, ماتریس, مشتق, etc.)
- ~35 statistical terms (توزیع, رگرسیون, واریانس, etc.)
- ~45 economist names (رابرت سولو, کنت آرو, etc.)
- ~17 miscellaneous terms

**Maintained by**: QuantEcon team

**Last updated**: December 2025

### French (`fr.json`)

**Status**: ✅ Complete (369 terms, v1.2)

**Contents**:
- ~160 economic terms (PIB, équilibre, politique budgétaire, etc.)
- ~100 mathematical terms (valeur propre, matrice, dérivée, etc.)
- ~35 statistical terms (loi, régression, variance, etc.)
- ~45 economist names (Robert Solow, Kenneth Arrow, etc.)
- ~17 miscellaneous terms

**Notes**: Mirrors the English term set of the `zh-cn` / `fa` glossaries.
Personal names keep Latin script with French diacritics/exonyms where standard
(e.g. *Léon Walras*, *Gérard Debreu*, *Pythagore*). Native-speaker review is
recommended before promoting to ✅ Complete.

### Japanese (`ja.json`)

**Status**: ✅ Complete (357 terms, v1.2)

**Contents**: Mirrors the English term set of the `zh-cn` / `fa` glossaries
(economics, macro/micro, finance, linear algebra, probability/statistics, time
series, network science, economist and mathematician names).

**Notes**: Machine-drafted as v1.0, then reviewed term by term on PR #69
(July–September 2026: Chihiro2000GitHub, sayaikegawa, xuanguang-li; policy rulings
by jstac). v1.1 applies that review under one rule — *Japanese where a
well-known, standard Japanese counterpart exists, English otherwise; if in doubt,
English*: all personal names stay in Latin script (no katakana, no guessed kanji);
terms with no established Japanese form stay in English (`Forcing variable`,
`Survey of Consumer Finances`) or keep the proper-name part English (`lake モデル`,
`cost-to-go 関数`); compound names use ・ (コブ・ダグラス), never ＝; abbreviations
expand with the English acronym in full-width parentheses (国内総生産（GDP）).
v1.2 (October 2026) applies the rulings on #337: オーソリティ中心性, 資本の限界生産力,
連邦準備制度経済データ（FRED）, `Survey of Consumer Finances（SCF）`, and a half-width
space between Japanese and a Latin word (AR(1) 過程). Decision records
`.qe/dev/decisions/D-2026-09-01-ja-terminology-policy.md` and
`.qe/dev/decisions/D-2026-10-22-ja-house-style.md`.

**Maintained by**: QuantEcon team

**Last updated**: October 2026

### Spanish (`es.json`)

**Status**: 🚧 Planned

Will include translations for all terms in the existing glossaries.

## Glossary Format

Each glossary file follows this JSON structure:

```json
{
  "version": "1.0",
  "description": "Translation glossary for QuantEcon lectures (English to {language})",
  "terms": [
    {
      "en": "dynamic programming",
      "zh-cn": "动态规划",
      "context": "optimization"
    },
    {
      "en": "Robert Solow",
      "zh-cn": "罗伯特·索洛",
      "context": "economist name"
    }
  ]
}
```

### Required Fields

- `en` (string): English term
- `{language-code}` (string): Translation in target language
- `context` (string, optional): Usage context to help AI understand when to use this translation

### Optional: `style_examples`

A top-level `style_examples` array carries sentence pairs exactly as a native-speaker editor approved them — `{ "en": …, "{language-code}": …, "source": … }`. They render after the terms as `STYLE EXAMPLES:` and teach style that resists rule statement (comma rhythm, verb aspect, clause order). No built-in glossary ships a set yet: the Malayalam set was built from reviewed lectures and set aside when a held-out test found it indistinguishable from the prompt rules alone (`experiments/ml-benchmark/arms/2026-09-18-round3-rules-exemplars-sonnet5/`). Add a pair only from editor-approved text, never from unreviewed machine output, and never one that contradicts a rule or an open question with the editor. See `docs/user/glossary.md`.

### Context Examples

- `"economics"` - General economics term
- `"macroeconomics"` - Macroeconomics specific
- `"mathematics"` - Mathematical term
- `"statistics"` - Statistical term
- `"economist name"` - Person's name
- `"institution"` - Organization or institution name
- `"technical term"` - General technical terminology

## Adding Terms

### To Existing Glossary

1. Open the appropriate `{language}.json` file
2. Add new term(s) to the `terms` array:
   ```json
   {
     "en": "new term",
     "zh-cn": "新术语",
     "context": "category"
   }
   ```
3. Maintain alphabetical order by English term (optional but recommended)
4. Run `npm run build` to verify JSON is valid
5. Submit PR with clear description of added terms

### For a New Lecture Series

Glossaries are **corpus-specific**. A glossary built for the economics lectures can be
almost blind to a different series — the French glossary had 1 of 24 sampled programming
terms. When pointing an existing language at a new series, don't hand-guess the additions:
use the **`glossary-review`** skill (`.claude/skills/glossary-review/`), which translates a
sample with two different models and proposes only the terms they disagree on.

The tooling lives in [`scripts/glossary/`](../scripts/glossary/); a worked example is
[`experiments/fr-glossary-programming/REPORT.md`](../experiments/fr-glossary-programming/REPORT.md).

### New Language Glossary

1. Create `glossary/{language-code}.json`
2. Copy structure from `zh-cn.json`
3. Translate all terms to target language
4. Add description and version fields
5. Test with sample translation
6. Update this README to list the new language
7. Update the glossary documentation at [`docs/user/glossary.md`](../docs/user/glossary.md)
8. Submit PR

## Quality Guidelines

When adding or updating terms:

### ✅ Do

- Verify translations with native speakers
- Use standard/academic terminology
- Add context to disambiguate
- Keep translations concise
- Maintain consistency with existing terms
- Test with Claude to verify usage

### ❌ Don't

- Use colloquial or slang translations
- Translate proper names (unless culturally adapted)
- Add overly specific terms used in only one lecture
- Duplicate terms with different translations
- Use machine translations without verification
- **Pin a term the models already render consistently** — see below

### Every Term Has a Running Cost

The whole glossary is injected into **every** translation prompt. At 364 terms the French
glossary is ~15K input tokens per lecture — roughly $0.06 of the ~$0.24 it costs to
translate one. So a term earns its place only if it changes an output: if two different
models already render it the same way in every lecture, pinning it costs tokens forever
and changes nothing. Prefer specialist terms that vary; skip the obvious ones.

## Maintenance

### Version History

- **v1.0** (October 2025): Initial Chinese glossary (342 terms)
- **v1.1** (2026): French, Malayalam and Japanese glossaries added
- **v2.0** (Future): Multi-language support with 5+ languages

### Updating Glossaries

When releasing new versions:

1. Update `version` field in affected glossary files
2. Document changes in release notes
3. Notify users of significant term additions/changes
4. Consider backward compatibility for term modifications

### Review Process

Pull requests adding/modifying glossary terms should:

1. Include rationale for changes
2. Provide source/reference for translations
3. List affected lectures or contexts
4. Get review from native speaker (when possible)

## Usage in Action

The action automatically selects the glossary based on `target-language`:

```yaml
# Workflow configuration
with:
  target-language: 'zh-cn'  # Loads glossary/zh-cn.json
  # No glossary-path needed - automatic!
```

### Custom Override

Users can override with a custom glossary:

```yaml
with:
  target-language: 'zh-cn'
  glossary-path: '.github/custom-glossary.json'  # Optional override
```

## Contributing

We welcome contributions! To add or improve glossaries:

1. Fork the repository
2. Create a feature branch
3. Make your changes to the glossary
4. Test thoroughly
5. Submit a pull request

See [CONTRIBUTING.md](../CONTRIBUTING.md) for detailed guidelines.

## Support

- Questions: Open an issue
- Suggestions: Open an issue or discussion
- Bug reports: Open an issue with example
- Translation help: Tag with `translation` label

## License

These glossaries are part of the Translation Sync Action and inherit its license.

---

**Maintained by**: QuantEcon Team  
**Last updated**: October 22, 2026
