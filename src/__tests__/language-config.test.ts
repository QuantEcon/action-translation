/**
 * Tests for language-specific configuration
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  getLanguageConfig,
  formatAdditionalRules,
  getSupportedLanguages,
  isLanguageSupported,
  validateLanguageCode,
  languageLabel,
} from '../language-config.js';

describe('Language Configuration', () => {
  describe('getLanguageConfig', () => {
    it('should return Chinese config for zh-cn', () => {
      const config = getLanguageConfig('zh-cn');
      expect(config.code).toBe('zh-cn');
      expect(config.name).toBe('Chinese (Simplified)');
      expect(config.additionalRules).toHaveLength(3);
      expect(config.additionalRules[0]).toContain('full-width Chinese punctuation');
      // Ruled 2026-12-22 (D-2026-12-22-zh-cn-parentheses-and-role-spacing)
      expect(config.additionalRules[1]).toContain('space on both sides of an inline MyST role');
      expect(config.additionalRules[1]).toContain('no space next to full-width punctuation');
      expect(config.additionalRules[1]).toContain('"请参阅 {doc}`介绍 <intro>` 中的例子"');
      expect(config.additionalRules[2]).toContain('full-width parentheses （）');
      expect(config.additionalRules[2]).toContain('常相对风险厌恶（CRRA）');
      expect(config.additionalRules[2]).toContain('keep ASCII parentheses in function and model');
      expect(config.additionalRules[2]).toContain('AR(1), f(x)');
      expect(config.additionalRules[2]).toContain('Weil (1967)');
    });

    it('formats both rules ruled on 2026-12-22 into the zh-cn prompt text', () => {
      const rules = formatAdditionalRules('zh-cn');
      expect(rules).toContain('space on both sides of an inline MyST role');
      expect(rules).toContain('full-width parentheses （）');
    });

    it('should handle case insensitive language codes', () => {
      const config1 = getLanguageConfig('zh-cn');
      const config2 = getLanguageConfig('ZH-CN');
      const config3 = getLanguageConfig('Zh-Cn');

      expect(config1).toEqual(config2);
      expect(config2).toEqual(config3);
    });

    it('should return Malayalam config with keep-English-dominant rules', () => {
      const config = getLanguageConfig('ml');
      expect(config.code).toBe('ml');
      expect(config.name).toBe('Malayalam');
      expect(config.additionalRules.length).toBeGreaterThan(0);
      // The policy core: technical terms stay English, morphology attaches to
      // English roots, headings stay English (issue #70 native-speaker review)
      expect(config.additionalRules.join('\n')).toContain(
        'do NOT translate or transliterate them into Malayalam script'
      );
      expect(config.additionalRules.join('\n')).toContain('economy-യിലെ');
      expect(config.additionalRules.join('\n')).toContain('Keep section headings');
    });

    it('should return French config with typography and register rules', () => {
      const config = getLanguageConfig('fr');
      expect(config.code).toBe('fr');
      expect(config.name).toBe('French');
      expect(config.additionalRules).toHaveLength(6);
      // Two typography rules plus the native-editor register/anti-calque
      // rulings encoded from lecture-python-programming.fr PRs #24/#25
      expect(config.additionalRules.join('\n')).toContain('non-breaking space');
      expect(config.additionalRules.join('\n')).toContain('On pose $T = 200$');
      expect(config.additionalRules.join('\n')).toContain('Nous verrons plus loin');
      expect(config.additionalRules.join('\n')).toContain(
        'never rename identifiers that executable code defines or uses'
      );
    });

    it('should return Japanese config for ja', () => {
      const config = getLanguageConfig('ja');
      expect(config.code).toBe('ja');
      expect(config.name).toBe('Japanese');
      expect(config.additionalRules).toHaveLength(9);
      expect(config.additionalRules[0]).toContain('full-width Japanese punctuation');
      const rules = config.additionalRules.join('\n');
      // The terminology policy from the PR #69 glossary review
      expect(rules).toContain('if in doubt, keep English');
      expect(rules).toContain('Keep ALL personal names in Latin script');
      expect(rules).toContain('never with ＝');
      // The house style ruled on #337 (2026-10-02 and 2026-10-22)
      expect(rules).toContain('never ，．');
      expect(rules).toContain('half-width space between Japanese characters and Latin words');
      expect(rules).toContain('unless the glossary gives a Japanese one');
      expect(config.additionalRules[7]).toContain('plain である style');
      expect(config.additionalRules[8]).toContain('full-width parentheses around Latin text');
    });

    it('should return empty rules for unconfigured languages', () => {
      const config = getLanguageConfig('ko');
      expect(config.code).toBe('ko');
      expect(config.additionalRules).toHaveLength(0);
    });

    it('should return empty rules for unknown languages', () => {
      const config = getLanguageConfig('unknown-lang');
      expect(config.code).toBe('unknown-lang');
      expect(config.additionalRules).toHaveLength(0);
    });
  });

  describe('formatAdditionalRules', () => {
    it('should format Chinese rules as string', () => {
      const rules = formatAdditionalRules('zh-cn');
      expect(rules).toContain('full-width Chinese punctuation');
    });

    it('should return empty string for unconfigured languages', () => {
      const rules = formatAdditionalRules('ko');
      expect(rules).toBe('');
    });

    it('should return empty string for unknown languages', () => {
      const rules = formatAdditionalRules('unknown-lang');
      expect(rules).toBe('');
    });
  });

  describe('getSupportedLanguages', () => {
    it('should return array of supported language codes', () => {
      const languages = getSupportedLanguages();
      expect(Array.isArray(languages)).toBe(true);
      expect(languages).toContain('zh-cn');
    });

    it('should not be empty', () => {
      const languages = getSupportedLanguages();
      expect(languages.length).toBeGreaterThan(0);
    });
  });

  describe('isLanguageSupported', () => {
    it('should return true for configured languages', () => {
      expect(isLanguageSupported('zh-cn')).toBe(true);
      expect(isLanguageSupported('ZH-CN')).toBe(true);
      expect(isLanguageSupported('ja')).toBe(true);
    });

    it('should return false for unconfigured languages', () => {
      expect(isLanguageSupported('ko')).toBe(false);
      expect(isLanguageSupported('es')).toBe(false);
      expect(isLanguageSupported('unknown')).toBe(false);
    });
  });

  describe('validateLanguageCode', () => {
    it('should not throw for supported languages', () => {
      expect(() => validateLanguageCode('zh-cn')).not.toThrow();
      expect(() => validateLanguageCode('ZH-CN')).not.toThrow();
    });

    it('should not throw for ja', () => {
      expect(() => validateLanguageCode('ja')).not.toThrow();
    });

    it('should throw for unsupported languages', () => {
      expect(() => validateLanguageCode('ko')).toThrow(/Unsupported target language/);
      expect(() => validateLanguageCode('unknown')).toThrow(/Unsupported target language/);
    });

    it('should include supported languages in error message', () => {
      expect(() => validateLanguageCode('ko')).toThrow(/zh-cn/);
    });

    it('should suggest updating LANGUAGE_CONFIGS in error', () => {
      expect(() => validateLanguageCode('es')).toThrow(/LANGUAGE_CONFIGS/);
    });
  });

  describe('languageLabel', () => {
    it('should format known language as Name (code)', () => {
      expect(languageLabel('en')).toBe('English (en)');
      expect(languageLabel('zh-cn')).toBe('Chinese (Simplified) (zh-cn)');
      expect(languageLabel('fa')).toBe('Persian (Farsi) (fa)');
      expect(languageLabel('ja')).toBe('Japanese (ja)');
    });

    it('should handle case insensitive codes', () => {
      expect(languageLabel('EN')).toBe('English (en)');
      expect(languageLabel('ZH-CN')).toBe('Chinese (Simplified) (zh-cn)');
    });

    it('should fall back to code for unknown languages', () => {
      expect(languageLabel('ko')).toBe('ko (ko)');
      expect(languageLabel('es')).toBe('es (es)');
    });
  });

  describe('Chinese glossary (glossary/zh-cn.json)', () => {
    type ZhGlossaryTerm = { en: string; 'zh-cn': string; context?: string };
    const zh: { terms: ZhGlossaryTerm[] } = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', 'glossary', 'zh-cn.json'), 'utf-8')
    );

    it('every term has en and zh-cn string values, and no en key repeats', () => {
      for (const term of zh.terms) {
        expect(typeof term.en).toBe('string');
        expect(typeof term['zh-cn']).toBe('string');
      }
      const keys = zh.terms.map((t) => t.en);
      expect(new Set(keys).size).toBe(keys.length);
    });

    // Batch 1 (2026-12-22): the splits the review of lecture-python.zh-cn#308 found, proposed
    // for a native reader's approval. Agent and pass-through carry one entry per sense.
    it.each([
      ['Mean field', '平均场'],
      ['Mean field game', '平均场博弈'],
      ['Continuum', '连续统'],
      ['Strategic complementarity', '策略互补'],
      ['Agent', '主体'],
      ['Agent (principal–agent)', '代理人'],
      ['Riccati equation', '黎卡提方程'],
      ['Interaction', '相互作用'],
      ['Pass-through (cost, tax)', '转嫁'],
      ['Pass-through (exchange rate, monetary)', '传导'],
    ])('batch 1: %s → %s', (en, zhCn) => {
      expect(zh.terms.find((t) => t.en === en)?.['zh-cn']).toBe(zhCn);
    });
  });

  describe('Japanese glossary (glossary/ja.json)', () => {
    const glossaryPath = path.join(__dirname, '..', '..', 'glossary', 'ja.json');
    type JaGlossaryTerm = { en: string; ja: string; context?: string };
    const glossary: { terms: JaGlossaryTerm[] } = JSON.parse(
      fs.readFileSync(glossaryPath, 'utf-8')
    );

    it('every term has en and ja string values', () => {
      expect(glossary.terms.length).toBeGreaterThan(0);
      for (const term of glossary.terms) {
        expect(typeof term.en).toBe('string');
        expect(typeof term.ja).toBe('string');
      }
    });

    it('has no duplicate en keys', () => {
      const keys = glossary.terms.map((t) => t.en);
      expect(new Set(keys).size).toBe(keys.length);
    });

    // ja.json was built from zh-cn.json's 357 terms (#69). zh-cn's later additions reach ja
    // only through ja's own reviewers (zh-cn batch 1, 2026-12-22), so ja's terms are an
    // ordered subset of zh-cn's rather than a mirror.
    it('takes its en terms, in order, from zh-cn.json', () => {
      const zh: { terms: { en: string }[] } = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', '..', 'glossary', 'zh-cn.json'), 'utf-8')
      );
      const zhKeys = zh.terms.map((t) => t.en);
      let from = 0;
      for (const term of glossary.terms) {
        const at = zhKeys.indexOf(term.en, from);
        expect({ term: term.en, inZhCnInOrder: at !== -1 }).toEqual({
          term: term.en,
          inZhCnInOrder: true,
        });
        from = at + 1;
      }
      expect(glossary.terms.length).toBeGreaterThanOrEqual(357);
    });

    // PR #69 review, unanimous (2026-07-29/30): every personal name stays in
    // Latin script — no katakana transliteration, no guessed kanji.
    it('keeps every personal name in Latin script (ja == en)', () => {
      const names = glossary.terms.filter((t) => /name$/.test(t.context ?? ''));
      expect(names.length).toBeGreaterThan(30);
      for (const t of names) {
        expect(t.ja).toBe(t.en);
      }
    });

    it('joins compound names with ・, never ＝', () => {
      for (const t of glossary.terms) {
        expect(t.ja).not.toContain('＝');
      }
    });

    // #337 rulings (2026-10-02): T1–T4.
    it('carries the #337 glossary rulings', () => {
      const ja = (en: string) => glossary.terms.find((t) => t.en === en)?.ja;
      expect(ja('Authority centrality')).toBe('オーソリティ中心性');
      expect(ja('Marginal product of capital')).toBe('資本の限界生産力');
      expect(ja('Federal Reserve Economic Data')).toBe('連邦準備制度経済データ（FRED）');
      expect(ja('Survey of Consumer Finances')).toBe('Survey of Consumer Finances（SCF）');
    });

    // #337 H4: a half-width space between Japanese and a Latin word (AR(1) 過程).
    it('separates Japanese from a Latin word with a space', () => {
      const abutting =
        /[A-Za-z0-9)][\u3040-\u30ff\u3400-\u9fff]|[\u3040-\u30ff\u3400-\u9fff][A-Za-z0-9(]/;
      for (const t of glossary.terms) {
        expect(t.ja).not.toMatch(abutting);
      }
    });
  });

  describe('Malayalam glossary (glossary/ml.json)', () => {
    const glossaryPath = path.join(__dirname, '..', '..', 'glossary', 'ml.json');
    type MlGlossaryTerm = { en: string; ml: string; context?: string };
    const glossary: { terms: MlGlossaryTerm[] } = JSON.parse(
      fs.readFileSync(glossaryPath, 'utf-8')
    );

    it('every term has en and ml string values', () => {
      expect(glossary.terms.length).toBeGreaterThan(0);
      for (const term of glossary.terms) {
        expect(typeof term.en).toBe('string');
        expect(typeof term.ml).toBe('string');
      }
    });

    it('has no duplicate en keys', () => {
      const keys = glossary.terms.map((t) => t.en);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('is keep-English-dominant: technical terms pin ml == en, only everyday words translate', () => {
      const kept = glossary.terms.filter((t) => t.en === t.ml);
      const translated = glossary.terms.filter((t) => t.en !== t.ml);
      expect(kept.length).toBeGreaterThan(translated.length);
      // Translated entries are the reviewer-approved everyday words — function
      // words (we, two, each, ...) are deliberately absent because they inflect
      // with Malayalam grammar and must not be pinned term-level
      expect(translated.map((t) => t.en).sort()).toEqual([
        'contrived',
        'country',
        'explicit',
        'facilitate',
        'increase',
        'limited',
        'multiple',
        'over time',
        'provide',
        'relationship',
        'store',
        'straightforward',
        'work',
        'year',
      ]);
      for (const t of translated) {
        expect(t.context).toContain('everyday');
      }
    });

    // Round 2 (lecture-python-programming.ml#7, 118 suggestion blocks): the
    // ordinary words the editor moved back to English are pinned ml == en so
    // the model stops reaching for the dictionary equivalent (rule 2 alone did
    // not hold them), and the #273 line/lines variance regression is pinned.
    it('pins the round-2 keep-English words and line/lines', () => {
      const byEn = new Map(glossary.terms.map((t) => [t.en, t]));
      // 'already', 'name' and 'example(s)' were held for the editor's answers on
      // ml#12; 'work' moved to an unpinned light-verb entry in v0.8.0 (round 5).
      for (const en of ['useful', 'line', 'lines', 'automatically', 'improve']) {
        const term = byEn.get(en);
        expect(term).toBeDefined();
        expect(term!.ml).toBe(en);
      }
      expect(byEn.get('useful')!.context).toContain('ഉപയോഗപ്രദമായ');
    });
  });

  // Round 3 (lecture-python-programming.ml#13, 44 suggestion blocks): few new
  // terms. The residue was style; style examples were built, tested on a
  // held-out lecture with a blind pairwise judge, and set aside — see below.
  describe('Malayalam round-3 glossary (v0.6.0, answers in v0.7.0): terms, no style examples', () => {
    const glossaryPath = path.join(__dirname, '..', '..', 'glossary', 'ml.json');
    const glossary: {
      terms: { en: string; ml: string }[];
      style_examples?: { en: string; ml: string; source?: string }[];
    } = JSON.parse(fs.readFileSync(glossaryPath, 'utf-8'));
    const byEn = new Map(glossary.terms.map((t) => [t.en, t]));

    it('moves multiple / explicit to Malayalam and keeps remove / label as light verbs', () => {
      expect(byEn.get('multiple')!.ml).toBe('ഒന്നിലധികം');
      expect(byEn.get('explicit')!.ml).toBe('വ്യക്തമായ');
      expect(byEn.get('remove')!.ml).toBe('remove');
      expect(byEn.get('label')!.ml).toBe('label');
    });

    // v0.7.0: the editor answered the held words on ml#22 (2026-09-19).
    it('encodes the ml#22 answers: prefer stays English, provide moves to Malayalam', () => {
      expect(byEn.get('prefer')!.ml).toBe('prefer');
      // He calls both forms of `provide` acceptable and leans നൽകുന്നു; the
      // round-2 pin (provide ചെയ്യുന്ന) is superseded, not banned.
      expect(byEn.get('provide')!.ml).toBe('നൽകുക');
    });

    it('leaves draw and available unpinned — either form is the editor’s', () => {
      // `draw`: he calls വരയ്ക്കാം natural and chose draw ചെയ്യുക elsewhere in
      // the same lecture, so a flip is preference. `available`: a singleton.
      for (const en of ['draw', 'available']) {
        expect(byEn.has(en)).toBe(false);
      }
    });

    it('ships no style examples — evaluated and set aside (arm 2026-09-18)', () => {
      // The mechanism is live (translator-prompts.test.ts); the ml set is not.
      // On a held-out lecture a blind pairwise judge found small, large,
      // contrastive and rules-replacing example sets all indistinguishable
      // from the rules alone, so no set is carried. Reinstate only with a
      // measured case — and re-add the banned-rendering / open-question guard
      // that protected the set when it existed.
      expect(glossary.style_examples).toBeUndefined();
    });
  });

  describe('Malayalam round-3 rules (lecture-python-programming.ml#13)', () => {
    const rules = getLanguageConfig('ml').additionalRules;
    const joined = rules.join('\n');

    it('round 3 added four rules (23 → 27; 28 since the ml#22 answers): commas, verb form, idiom, further-reading scope', () => {
      // 28 since the ml#22 answers added the plural rule (block below)
      expect(rules).toHaveLength(28);
      expect(joined).toContain('Mark clause boundaries with commas');
      expect(joined).toContain('Choose the verb form by what the English means');
      expect(joined).toContain(
        'Render English idiom, metaphor and coined jargon by its plain meaning'
      );
      expect(joined).toContain('D-2026-09-18-ml-further-reading-lists-stay-english');
    });

    it('extends the existing rules rather than restating them', () => {
      expect(joined).toContain('കരുതാം');
      expect(joined).toContain('ഒന്നിലധികം');
      expect(joined).toContain('dictionary പോലെയുള്ള');
      expect(joined).toContain('remove ചെയ്യാൻ');
      expect(joined).toContain('മറ്റൊരു');
    });

    it('no rule ends on a dangling colon (#301)', () => {
      for (const rule of rules) expect(rule.trimEnd().endsWith(':')).toBe(false);
    });
  });

  // The editor's answers to the round-3 questions (2026-09-19). Two of them
  // overturned the guess v0.29.0 had shipped, so these pin the corrected text.
  describe('Malayalam round-3 answers (lecture-python-programming.ml#22)', () => {
    const rules = getLanguageConfig('ml').additionalRules;
    const joined = rules.join('\n');

    it('puts the comma between -ഉം items always, single words included', () => {
      expect(joined).toContain('simple-ഉം, convenient-ഉം');
      expect(joined).not.toContain('when each side is a phrase rather than a single word');
      // the suffix rule's own example must not contradict the comma rule
      expect(joined).not.toContain('a green border-ഉം a blinking cursor-ഉം');
    });

    it('states the plural of a retained noun as its own rule (27 → 28)', () => {
      const plural = rules.find((r) => r.startsWith('The plural of an English noun'));
      expect(plural).toBeDefined();
      expect(plural).toContain('function calls-ൽ');
      expect(plural).toContain('not object-ുകൾ');
    });

    it('does not force draw into the light-verb pattern', () => {
      expect(joined).not.toContain('draw ചെയ്യ');
    });
  });

  // v0.29.1's §4a gate (2026-09-21): scenario 17 on the .ml lane failed twice
  // — the model wrapped the fixture's plain "## Exercises" list in
  // {exercise-start}, and structural parity refused the file. Measured on that
  // fixture: 5/12 refusals at v0.29.0, 11/12 at v0.29.1, 0/24 with this scope
  // sentence. The verbatim rule must speak only of directives the source has.
  describe('Malayalam exercise rule is scoped to existing directives', () => {
    const rules = getLanguageConfig('ml').additionalRules;
    const exerciseRule = rules.find((r) => r.startsWith('Every exercise-related directive'));

    it('forbids adding a directive the source does not have', () => {
      expect(exerciseRule).toBeDefined();
      expect(exerciseRule).toContain('directives the source ALREADY contains');
      expect(exerciseRule).toContain('never add an {exercise}, {exercise-start}, {solution}');
      expect(exerciseRule).toContain('with no directive wrapped around it');
    });

    it('stays one rule — the scope is part of the verbatim rule, not a 29th', () => {
      expect(rules).toHaveLength(28);
    });
  });

  // Round 5 (lecture-python-programming.ml#26, pandas): his ml#25 answer 3 on
  // "now", measured 2026-10-21 (arm 2026-10-21-held-rule-edits). The ml#57 Q1
  // rule-12 edit measured with it raised parity refusals on functions and was
  // withdrawn, so rule 12 must stay as it was. Rule 8 is edited in place, so
  // the count stays 28.
  describe('Malayalam round-5 rule 8 (ml#25 answer 3); rule 12 unchanged', () => {
    const rules = getLanguageConfig('ml').additionalRules;
    const register = rules.find((r) => r.startsWith('Write short sentences in a classroom'));
    const formulas = rules.find((r) => r.startsWith('Render English discourse formulas'));

    it('rule 12 keeps its bullet clause (the label-bullet edit was withdrawn)', () => {
      expect(register).toBeDefined();
      expect(register).toContain(
        'when a bullet that is a bare noun-phrase fragment in English is translated, make it a full Malayalam sentence'
      );
      expect(register).not.toContain('copied byte-for-byte');
    });

    it('rule 8 takes "now" by the two senses the editor confirmed', () => {
      expect(formulas).toBeDefined();
      expect(formulas).toContain('"now" meaning "next, let\'s move on" → ഇനി');
      expect(formulas).toContain('in the middle of one ("we can now plot …"');
      expect(formulas).toContain('ഇപ്പോൾ only where "now" means "at this moment"');
      // "at this point" also reads as "at this moment" (pandas 487, kept ഇപ്പോൾ)
      expect(formulas).not.toContain('at this point');
    });

    it('rule 8 keeps "In essence" and "In practice" English', () => {
      expect(formulas).toContain('"In essence, …", "In practice, …"');
      expect(formulas).toContain('not Practice-ൽ or പ്രായോഗികമായി');
    });

    it('edits rule 8 in place — still 28', () => {
      expect(rules).toHaveLength(28);
    });
  });

  describe('Malayalam round-2 rules (lecture-python-programming.ml#7)', () => {
    const rules = getLanguageConfig('ml').additionalRules.join('\n');

    it('carries the deterministic classes: terminal punctuation and sentence-initial capitalisation', () => {
      expect(rules).toContain(
        'Terminal punctuation is required on every Malayalam prose paragraph'
      );
      expect(rules).toContain('never begin a sentence with a lowercase Latin word');
    });

    it('carries the hortative teacher voice and the fixed renderings', () => {
      expect(rules).toContain('നമുക്ക് … -ആം');
      expect(rules).toContain('never as the plain future നമ്മൾ … -ും');
      expect(rules).toContain('തന്നിരിക്കുന്ന N');
      expect(rules).toContain('NEVER ഒരു നൽകിയ N');
      expect(rules).toContain('NEVER കണക്കിലെടുക്കുക');
      expect(rules).toContain('കുറച്ചുകൂടി, not കുറച്ചുകൂടെ');
    });

    it('reinforces pointer sentences with the round-2 worked examples', () => {
      expect(rules).toContain(
        "Here\\'s a function for the first random device.".replace("\\'", "'")
      );
    });

    // The editor's ml#12 answers (2026-09-01), encoded 2026-09-03.
    it('keeps every exercise-family block byte-identical to the source (D-2026-09-03), replacing the 09-01 scope rule', () => {
      expect(rules).toContain('D-2026-09-03-ml-all-exercise-content-stays-english');
      expect(rules).toContain('{exercise-start} … {exercise-end}, {hint}, {solution}');
      expect(rules).toContain('including pure programming instructions');
      expect(rules).not.toContain('D-2026-09-01-ml-exercise-statements-stay-english');
      expect(rules).not.toContain('MUST NOT be left in English');
      expect(rules).not.toContain('a mixed sentence keeps its mathematical clause in English');
      // The 08-17 math-heavy Hint/Solution rule is subsumed while the ruling stands.
      expect(rules).not.toContain('native-editor ruling, 2026-08-17');
      expect(rules).toContain('subsumes the earlier math-heavy Hint/Solution ruling');
    });

    it('answers ml#12: "For example" joins the discourse rule, the refer calque is named, headings keep possessives', () => {
      expect(rules).toContain('"For example, …", "In fact, …"');
      expect(rules).toContain('not ഉദാഹരണത്തിന്');
      expect(rules).toContain('never സൂചിപ്പിക്കുന്നു');
      expect(rules).toContain('never "Matplotlib-യുടെ Split Personality"');
    });
  });
});

// ============================================================================
// Docs drift guard (#167 — F126)
// ============================================================================

describe('the documented supported-language list matches the code', () => {
  // Three user docs used to promise that any language code works while the
  // Action throws on anything outside LANGUAGE_CONFIGS. The docs now state
  // the real contract, and this guard fails when the sets drift — update the
  // `supported-languages:` marker in docs/user/language-config.md (and the
  // prose around it) when adding a language.
  it('language-config.md marker names exactly the configured languages', () => {
    const doc = fs.readFileSync(
      path.join(__dirname, '..', '..', 'docs', 'user', 'language-config.md'),
      'utf8'
    );
    const marker = doc.match(/<!-- supported-languages: ([^>]+) -->/);
    expect(marker).not.toBeNull();
    const documented = marker![1]
      .split(',')
      .map((s) => s.trim())
      .sort();
    expect(documented).toEqual([...getSupportedLanguages()].sort());
  });

  // The marker is a hidden HTML comment, so it can be correct while the
  // human-readable table above it is stale — which is exactly what happened
  // when ml shipped in v0.24.0: the marker listed it, the table did not, and
  // the guard passed. Readers see the table, so the table is what must agree.
  it('language-config.md supported-languages TABLE names every configured language', () => {
    const doc = fs.readFileSync(
      path.join(__dirname, '..', '..', 'docs', 'user', 'language-config.md'),
      'utf8'
    );
    const section = doc.slice(doc.indexOf('## Supported languages'));
    const table = section.slice(0, section.indexOf('\n## '));
    const rows = [...table.matchAll(/^\|\s*`([a-z-]+)`\s*\|/gm)].map((m) => m[1]);

    // `en` is the source language and has no row; every other configured
    // language must appear.
    const expected = [...getSupportedLanguages()].filter((c) => c !== 'en').sort();
    const missing = expected.filter((c) => !rows.includes(c));
    expect(missing).toEqual([]);
  });
});
