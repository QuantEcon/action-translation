import {
  applyVerbatimDirectives,
  extractVerbatimBlocks,
  findVerbatimViolations,
  hasVerbatimDirectivePolicy,
} from '../verbatim-directives.js';
import { checkVerbatimDirectives, runDeterministicDiffChecks } from '../diff-checks.js';
import { MystParser } from '../parser.js';

const SOURCE = [
  '---',
  'jupytext: {}',
  '---',
  '# Functions',
  '',
  'Some prose.',
  '',
  '```{exercise-start}',
  ':label: ex1',
  '```',
  '',
  'Write a function `factorial` such that `factorial(n)` returns $n!$.',
  '',
  '```{code-cell} python3',
  '# ```{hint} inside a cell is code, not a directive',
  'x = 1',
  '```',
  '',
  '```{hint}',
  'Use a loop.',
  '```',
  '',
  '```{exercise-end}',
  '```',
  '',
  '```{solution-start} ex1',
  ':class: dropdown',
  '```',
  '',
  "Here's one solution:",
  '',
  '```{solution-end}',
  '```',
  '',
  ':::{exercise}',
  ':label: ex2',
  'Colon-fenced exercise body.',
  ':::',
  '',
  'Trailing prose.',
  '',
].join('\n');

function translated(replacements: Record<string, string>): string {
  let out = SOURCE;
  for (const [from, to] of Object.entries(replacements)) out = out.replace(from, to);
  return out;
}

describe('extractVerbatimBlocks', () => {
  it('finds gated, simple and colon-fenced blocks as outermost regions', () => {
    const blocks = extractVerbatimBlocks(SOURCE);
    expect(blocks.map((b) => b.kind)).toEqual(['exercise-start', 'solution-start', 'exercise']);
    const lines = SOURCE.split('\n');
    expect(lines[blocks[0].start]).toBe('```{exercise-start}');
    expect(lines[blocks[0].end]).toBe('```');
    expect(lines[blocks[0].end - 1]).toBe('```{exercise-end}');
    expect(lines[blocks[2].start]).toBe(':::{exercise}');
    expect(lines[blocks[2].end]).toBe(':::');
  });

  it('does not open a region on a directive-looking line inside a code cell', () => {
    const doc = ['```{code-cell}', '```{hint}', 'not a hint', '```', ''].join('\n');
    expect(extractVerbatimBlocks(doc)).toEqual([]);
  });

  it('drops an unterminated region', () => {
    const doc = ['```{exercise-start}', '```', 'never closed', ''].join('\n');
    expect(extractVerbatimBlocks(doc)).toEqual([]);
  });
});

// A fence that names a language rather than a directive (#170). Its opener was
// not seen, so its closer was read as an opener and hid the directive after it.
// One plain fence each: two would put the old walk back in step.
describe('plain fences around the exercise family (#170)', () => {
  const EXERCISE = '```{exercise}\n:label: ex1\n\nShow that X.\n```\n';
  const kinds = (doc: string) => extractVerbatimBlocks(doc).map((block) => block.kind);

  it.each(['```python', '```bash', '~~~python', '``` python title="a"'])(
    'finds an exercise below a %s block',
    (opener) => {
      const doc = `${opener}\nx = 1\n${opener.slice(0, 3)}\n\n${EXERCISE}`;
      expect(extractVerbatimBlocks(doc)).toEqual([{ kind: 'exercise', start: 4, end: 8 }]);
    }
  );

  it('finds an exercise that holds a python3 block, and the two blocks after it', () => {
    const doc = [
      '````{exercise}',
      ':label: ex1',
      '',
      '```python3',
      'x = 1',
      '```',
      '',
      'Plot it.',
      '````',
      '',
      '```{solution} ex1',
      'Done.',
      '```',
      '',
      EXERCISE,
    ].join('\n');
    expect(extractVerbatimBlocks(doc).map(({ kind, start, end }) => [kind, start, end])).toEqual([
      ['exercise', 0, 8],
      ['solution', 10, 12],
      ['exercise', 14, 18],
    ]);
  });

  it.each(['python', 'bash'])('restores and reports an exercise below a %s block', (name) => {
    const source = `\`\`\`${name}\nx = 1\n\`\`\`\n\n${EXERCISE}`;
    const output = source.replace('Show that X.', 'X എന്ന് കാണിക്കുക.');
    expect(findVerbatimViolations(source, output)).toHaveLength(1);

    const applied = applyVerbatimDirectives(source, output, 'ml');
    expect(applied).toEqual({ content: source, replaced: 1, mismatch: null });
  });

  it('does not take a marker with text after it as the closer', () => {
    const doc = ['```text', '```python', '```{exercise}', '```', '', EXERCISE].join('\n');
    expect(extractVerbatimBlocks(doc).map((block) => block.start)).toEqual([5]);
  });

  // MyST reads colons without a directive as a div and parses what is in it, to
  // the end of the page when nothing closes it.
  it.each([
    ['a named div', `::: note\n${EXERCISE}:::\n\n${EXERCISE}`, 2],
    ['a bare div', `:::\n${EXERCISE}:::\n\n${EXERCISE}`, 2],
    ['colons before text that nothing closes', `::: ordinary prose\n\n${EXERCISE}`, 1],
  ])('finds an exercise in %s', (_name, doc, count) => {
    expect(kinds(doc)).toEqual(Array(count).fill('exercise'));
  });

  // CommonMark: a backtick fence has no backtick in its info string, so this
  // line is inline code in a paragraph.
  it('does not take a line of inline code for an opener', () => {
    expect(kinds(`\`\`\`x = 1\`\`\` sets x.\n\n${EXERCISE}`)).toEqual(['exercise']);
  });
});

describe('applyVerbatimDirectives', () => {
  const drifted = translated({
    'Write a function `factorial`': '`factorial` എന്ന് പേരുള്ള ഒരു function എഴുതുക',
    'Use a loop.': 'ഒരു loop ഉപയോഗിക്കുക.',
    'Colon-fenced exercise body.': 'Colon-fenced exercise body-യുടെ വിവർത്തനം.',
    'Some prose.': 'കുറച്ച് prose.',
  });

  it('is a no-op for languages without the policy', () => {
    expect(hasVerbatimDirectivePolicy('zh-cn')).toBe(false);
    const r = applyVerbatimDirectives(SOURCE, drifted, 'zh-cn');
    expect(r.content).toBe(drifted);
    expect(r.replaced).toBe(0);
  });

  it('restores every family block from the source for ml and leaves prose alone', () => {
    expect(hasVerbatimDirectivePolicy('ml')).toBe(true);
    const r = applyVerbatimDirectives(SOURCE, drifted, 'ml');
    expect(r.mismatch).toBeNull();
    expect(r.replaced).toBe(2); // exercise-start region (hint rides inside) + colon exercise
    expect(r.content).toContain('കുറച്ച് prose.');
    expect(r.content).toContain('Write a function `factorial`');
    expect(r.content).toContain('Use a loop.');
    expect(r.content).toContain('Colon-fenced exercise body.');
    expect(findVerbatimViolations(SOURCE, r.content)).toEqual([]);
  });

  it('is idempotent and leaves a compliant document byte-identical', () => {
    const r = applyVerbatimDirectives(SOURCE, SOURCE, 'ml');
    expect(r.content).toBe(SOURCE);
    expect(r.replaced).toBe(0);
  });

  it('refuses to guess when the block sequence differs', () => {
    const missing = SOURCE.replace(
      ':::{exercise}\n:label: ex2\nColon-fenced exercise body.\n:::\n',
      ''
    );
    const r = applyVerbatimDirectives(SOURCE, missing, 'ml');
    expect(r.content).toBe(missing);
    expect(r.replaced).toBe(0);
    expect(r.mismatch).toMatch(/block sequence differs/);
  });
});

describe('findVerbatimViolations / checkVerbatimDirectives', () => {
  it('names each divergent block with its target line', () => {
    const drifted = translated({ 'Use a loop.': 'ഒരു loop ഉപയോഗിക്കുക.' });
    const v = findVerbatimViolations(SOURCE, drifted);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatch(/\{exercise-start\} block at target line 8/);
  });

  it('passes for a language without the policy, fails for ml with details', async () => {
    const drifted = translated({ 'Use a loop.': 'ഒരു loop ഉപയോഗിക്കുക.' });
    const pairs = [{ filename: 'lectures/functions.md', source: SOURCE, target: drifted }];
    expect((await checkVerbatimDirectives(pairs, 'zh-cn')).passed).toBe(true);
    expect((await checkVerbatimDirectives(pairs, undefined)).passed).toBe(true);
    const ml = await checkVerbatimDirectives(pairs, 'ml');
    expect(ml.passed).toBe(false);
    expect(ml.details[0]).toMatch(/lectures\/functions\.md: \{exercise-start\} block/);
  });

  it('is carried by runDeterministicDiffChecks only when a policy language is given', async () => {
    const parser = new MystParser();
    const pairs = [{ filename: 'a.md', source: SOURCE, target: SOURCE }];
    const plain = await runDeterministicDiffChecks(parser, pairs);
    expect(plain.verbatimDirectives).toBeUndefined();
    const ml = await runDeterministicDiffChecks(parser, pairs, 'ml');
    expect(ml.verbatimDirectives?.passed).toBe(true);
  });
});
