---
title: Language Configuration
---

# Language Configuration

Each target language can have specific translation rules that are automatically included in Claude's prompts. These rules handle language-specific typography, punctuation conventions, and stylistic guidelines.

## Supported languages

| Code | Language | Status |
|------|----------|--------|
| `zh-cn` | Chinese (Simplified) | ✅ Configured |
| `fa` | Farsi (Persian) | ✅ Configured |
| `fr` | French | ✅ Configured (draft glossary) |
| `ml` | Malayalam | ✅ Configured (keep-English policy; glossary in review) |
| `ja` | Japanese | ✅ Configured (glossary reviewed on #69, July–September 2026; house style ruled on #337, October 2026) |
| `es` | Spanish | Planned |

## Current rules

### Chinese (Simplified) — `zh-cn`

- Use proper full-width Chinese punctuation marks (，：。！？) not ASCII punctuation (,.!?) in prose text
- Put a space on both sides of an inline MyST role ({doc}, {ref}, {cite}, {eq}, etc.) or Markdown link where it meets a Chinese character, but no space next to full-width punctuation (请参阅 {doc}`介绍 <intro>` 中的例子; 见 {cite:t}`x`。)
- In prose, use full-width parentheses （） around Chinese asides and around Latin glosses or abbreviations that follow a Chinese term (正常增长（normal growth）, 常相对风险厌恶（CRRA）); keep ASCII parentheses in function and model notation (AR(1), f(x)), enumerators ((i)), citation years (Weil (1967)), and inside code, math and Markdown or MyST syntax

The spacing and parentheses rules were ruled on 2026-12-22 (decision record `D-2026-12-22-zh-cn-parentheses-and-role-spacing`). Both mostly encode what the edition's model-written text already does; they guard it against drift.

### Farsi — `fa`

- Use proper Persian punctuation marks (، ؛ ؟) without any RTL directionality markup
- Keep technical terms and code examples in English/Latin script
- Use formal/academic Persian style appropriate for educational content

### French — `fr`

- Use French guillemets « » (with a non-breaking space inside each) for quotations rather than straight or curly double quotes
- Insert a non-breaking space before the high punctuation marks ; : ! ? as required by French typography
- Use the impersonal academic register of French course materials rather than calquing the English direct address ("On pose $T = 200$", "L'objectif de cet exercice est de…")
- Do not calque English discourse formulas word-for-word — render the function, not the words ("We can and will examine…" → "Nous verrons plus loin…")
- In display math and exercise hints, translate ordinary English words used as descriptive symbols ($aire = \pi * rayon^2$); never rename identifiers that executable code defines or uses. Where code comments are being localized (the `code-comments` localization rule), the same descriptive-symbol translation applies there
- Prefer natural French sentence structure over mirroring the English — fidelity is owed to meaning and technical content, not to English syntax

The register and anti-calque rules encode the first native-editor review of machine output (August 2026); each generalises a correction made at least twice across the reviewed lectures.

**Enforced in code.** Two French rules are applied deterministically after every translation (`src/typography.ts`), on every write path (`init`, `forward`, sync), rather than left to the model:

- the non-breaking space before `; : ! ?` (the model does not reliably follow the prompt rule above), and
- an elision apostrophe directly before inline markup — `l'[Exercice 1](x)`, `d'*arguments*`, ``d'{ref}`appels` ``, `d'« apprendre »` — is written as U+2019 (`l’[Exercice 1](x)`). Docutils smartquotes cannot tell that a straight `'` ending a text node is an elision, and for French renders it as a closing quote (`de l”Exercice 1`). Only the closed list of elision prefixes (`c d j l m n s t qu jusqu lorsqu puisqu quoiqu quelqu presqu`) at a word start is converted; in-word apostrophes such as `aujourd'hui` are left straight, since smartquotes already renders those correctly.

The pass touches prose only: it leaves frontmatter, code, math, inline code and roles, links and URLs, HTML tags, MyST anchors and directive options alone, and also raw `<style>`, `<script>`, `<pre>` and `<textarea>` blocks, `+++` cell breaks and table delimiter rows (`| :-: | ---: |`). A raw block runs to its closing tag, whose whole line it includes; one left unclosed runs to the end of the file, or, inside a directive such as `{note}`, to the directive's closing fence, as MyST reads it. A line that starts with one of those tags opens a raw block even when it is a sentence: a paragraph beginning `<pre> est une balise...` is raw HTML to a Markdown renderer too, and nothing after it is typeset. Write the tag in backticks (`` `<pre>` ``) to mention it in prose. A delimiter row that an earlier version damaged with a non-breaking space is repaired on the next sync of the file.

### Japanese — `ja`

- Use full-width Japanese punctuation (、。「」) in prose, never ASCII punctuation (,.) and never ，．
- Insert a half-width space between Japanese characters and Latin words, inline code, inline MyST directives or Markdown links (NumPy の配列, `x` の値, AR(1) 過程)
- Use the Japanese term only where a well-known, standard Japanese counterpart exists (予算制約, 行列, 均衡, 世代重複モデル); otherwise keep the English term in Latin script — if in doubt, keep English
- Where only the generic head noun has a Japanese equivalent, keep the proper-name part in English and translate the head noun (lake モデル, cost-to-go 関数); never invent a katakana rendering
- Keep all personal names in Latin script (Robert Solow, not ロバート・ソロー) — no katakana transliteration, no guessed kanji
- Join compound names with ・ (ソロー・スワン, コブ・ダグラス), never ＝
- Render an abbreviation on first use as the full Japanese term with the English abbreviation in full-width parentheses (国内総生産（GDP）); named datasets and surveys keep their English name unless the glossary gives a Japanese one (Survey of Consumer Finances（SCF）, but 連邦準備制度経済データ（FRED）)
- Write prose in the plain である style throughout (この関数はリストを返す。), never です・ます; exercise instructions end in 〜なさい
- In prose, use full-width parentheses around Latin text, abbreviations and asides (名前空間（namespace）); parentheses in code, math and Markdown or MyST syntax stay as they are

The terminology rules encode the review of the glossary draft on PR #69 (July–September 2026): a whole-glossary pass by Chihiro2000GitHub with confirmations by sayaikegawa and xuanguang-li, and the policy rulings by jstac — Japanese where a standard term exists, English otherwise, if in doubt English. The house style — the register and parentheses rules, and the amended punctuation, spacing and dataset rules — follows the rulings on #337 (October 2026). Comments in code cells are translated into Japanese, and figure labels stay in English until Japanese font support lands (#260). Decision records `D-2026-09-01-ja-terminology-policy` and `D-2026-10-22-ja-house-style`.

## How rules are applied

Language rules are appended to every translation prompt as numbered rules after the standard instructions. For example, when translating to `zh-cn`, Claude's prompt includes:

```
CRITICAL RULES:
1. Preserve all MyST Markdown formatting...
2. DO NOT translate code, math, URLs...
...
9. Use proper full-width Chinese punctuation marks (，：。！？) not ASCII punctuation
```

Rules apply to all translation modes: UPDATE (incremental sync), NEW (full file), and RESYNC (drift recovery).

## Supported languages

<!-- supported-languages: en, zh-cn, fa, fr, ml, ja -->

The **GitHub Action** validates `target-language` against its configured language list — currently `en`, `zh-cn`, `fa`, `fr`, `ml`, and `ja` — and fails immediately, before any work happens, on anything else. Adding a language means adding a `LANGUAGE_CONFIGS` entry in `src/language-config.ts` (a glossary alone does not enable a language); the drift test in `language-config.test.ts` keeps this page's list in sync with the code.

The **CLI** (`translate init`, `forward`, `backward`) never validates the language code: any code works there, with no language-specific rules applied for unconfigured codes.

### Malayalam — `ml`

Malayalam is **keep-English-dominant**, unlike every other configured language. Technical and domain terms stay in their original English/Latin form rather than being translated or transliterated; only the connective prose is Malayalam, with case-suffixes and sandhi attached to the English roots (`economy-യിലെ`, `bond-ന്റെ`, `supply-യും`). Section headings stay in English.

The reason is register, not convenience: Kerala has no Malayalam-medium STEM university or active classroom term bank, and learners meet these terms in English from first exposure — so translating them reads archaic rather than accessible. This is native-speaker guidance recorded in issue #70 and implemented in #71, and it inverts the full-translation pattern `zh-cn` and `fa` follow. The glossary's role flips accordingly: rather than a technical dictionary, it is a small consistency list (77 terms) — mostly keep-English pins (`ml == en`) for the technical and instructional terms machine output most often over-translates or transliterates, plus a handful of reviewer-approved everyday-word translations.

The rule set has been extended three times from native-reviewer evidence, in the same pattern as French: the reviewer's packet reply of 2026-08-03 (register and morphology confirmations, glossary v0.2.0); the first inline review round (August 2026), which added the below-deixis pattern (`താഴെ കാണാം` for "here is X" pointing at content below), discourse-formula and calque rules, ordinal and case-allomorph morphology, a classroom sentence-splitting register rule, glossary v0.3.0, and the ruling that exercise Hint/Solution sections which are predominantly mathematical reasoning stay wholly in English (decision record `D-2026-08-17-ml-math-heavy-sections-stay-english`); and the second inline round (September 2026), which added terminal punctuation (a colon before the cell or list a paragraph introduces), sentence-initial capitalisation of retained-English words, the hortative teacher's voice (നമുക്ക് … -ആം, never നമ്മൾ … -ും), fixed renderings ("a given" → തന്നിരിക്കുന്ന, "consider" → നോക്കാം), the sandwich-sentence rule for prose interrupted by code cells, glossary v0.4.0, and the extension of the scope ruling to exercise statements with mathematical content (decision record `D-2026-09-01-ml-exercise-statements-stay-english`).

## Adding a new language

To add rules for a new language, edit `src/language-config.ts`:

```typescript
export const LANGUAGE_CONFIGS: Record<string, LanguageConfig> = {
  'zh-cn': { /* ... */ },
  'fa': { /* ... */ },

  // Add new language:
  'es': {
    code: 'es',
    name: 'Spanish',
    additionalRules: [
      'Use inverted punctuation marks (¿?) for questions and (¡!) for exclamations',
    ],
  },
};
```

Each language configuration has:
- `code` — Language code (matches the `target-language` input)
- `name` — Human-readable language name
- `additionalRules` — Array of rules appended to translation prompts

After adding a language configuration, you should also:
1. Create a glossary file at `glossary/{code}.json` (see [Glossary](glossary.md))
2. Add test cases for the new language
3. Rebuild the action (`npm run build`)
