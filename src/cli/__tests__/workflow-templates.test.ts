/**
 * Drift guards for the workflow templates this repo publishes (#161 — audit
 * F7/F136; #192 for the sync half).
 *
 * The review workflow existed in six divergent copies, five of which could
 * never fire on Action sync PRs: the `action-translation` label is applied
 * after the PR opens, so `types: [opened, synchronize]` never sees it. That
 * is the shape behind the v0.21.0 incident where six PRs of real translated
 * content merged unreviewed. examples/review-translations.yml is now the one
 * canonical template — the scaffolder renders it and the docs quote it — and
 * this test fails loudly when any copy drifts. Same mold as
 * branch-naming.test.ts's guard over examples/rebase-translations.yml.
 *
 * The sync workflow has no single canonical file (the scaffolder generates it
 * and the docs quote it), so its guard works the other way round: it sweeps
 * every publishable surface, parses each workflow it finds, and requires the
 * `\translate-resync` gate on every job that carries one. That shape is what
 * #192 needed — the trust condition was missing from all twelve documented
 * copies at once, and an enumerated whitelist would not have covered the
 * thirteenth.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as yaml from 'js-yaml';
import { generateSourceWorkflowYaml } from '../commands/setup.js';
import { MystParser } from '../../parser.js';
import { NOT_SYNCED_HEADING } from '../../sync-scope.js';
import { mergeFileState, readFileState } from '../translate-state.js';

const ROOT = path.join(__dirname, '..', '..', '..');
const CANONICAL = fs.readFileSync(path.join(ROOT, 'examples', 'review-translations.yml'), 'utf8');

/**
 * The lines that make the workflow fireable and safe. A copy missing any of
 * them regresses to the unfireable (or multi-billed, or unauthorized) shape.
 */
const STRUCTURAL_LINES = [
  'types: [opened, synchronize, labeled, reopened]',
  "contains(github.event.pull_request.labels.*.name, 'action-translation')",
  "github.event.action != 'labeled' || github.event.label.name == 'action-translation'",
  'pull-requests: write',
  'group: review-translations-${{ github.event.pull_request.number }}',
  'cancel-in-progress: true',
  'actions/checkout@v7',
  'QuantEcon/action-translation@v0',
];

/** The floating tag, not a pinned @v0.x — the old scaffold shipped @v0.9.0. */
const PINNED_TAG = /action-translation@v0\.\d/;

/**
 * The E2E harness renders every workflow it deploys from a template carrying a
 * substituted ref, so no version is ever hand-maintained. One template now
 * serves all languages; its predecessors were per-language copies that pinned a
 * hard-coded `ref: v0.16.1` for eight releases while two doc pages claimed the
 * harness tracked `main` — so a "full E2E run" silently validated stale code.
 */
const HARNESS_SYNC_TEMPLATE =
  'tool-test-action-on-github/test-action-on-github-data/sync-workflow-template.yml';
const HARNESS_SCRIPT = 'tool-test-action-on-github/test-action-on-github.sh';

/** Languages the harness drives; each needs three base fixtures. */
const HARNESS_LANGUAGES = ['zh-cn', 'fa', 'ml'];

/** Doc pages that quote the review workflow. */
const DOC_PAGES = [
  'docs/user/quickstart.md',
  'docs/user/action-reference.md',
  'docs/user/tutorials/fresh-setup.md',
  'docs/user/tutorials/add-language.md',
  'docs/user/tutorials/connect-existing.md',
];

describe('the canonical review workflow template', () => {
  it('carries every structural line', () => {
    for (const line of STRUCTURAL_LINES) {
      expect(CANONICAL).toContain(line);
    }
  });

  it('has no target-language input — review mode detects it from the repo suffix', () => {
    expect(CANONICAL).not.toContain('target-language');
  });

  it('uses the floating @v0 tag, not a pinned version', () => {
    expect(CANONICAL).not.toMatch(PINNED_TAG);
  });
});

describe('the rebase workflow template', () => {
  it('queues every pending rebase run instead of cancelling one (#280)', () => {
    // A concurrency group holds one running and one pending run unless it
    // says `queue: max`. A third merge then cancels the run waiting for the
    // second, and a sibling PR that overlaps only the second merge is never
    // rebased. GitHub rejects `queue: max` with `cancel-in-progress: true`.
    const rebase = yaml.load(
      fs.readFileSync(path.join(ROOT, 'examples', 'rebase-translations.yml'), 'utf8')
    ) as { jobs: Record<string, { concurrency?: unknown }> };

    expect(rebase.jobs.rebase.concurrency).toEqual({
      group: 'rebase-translations',
      'cancel-in-progress': false,
      queue: 'max',
    });
  });
});

describe('every documented copy of the review workflow', () => {
  it.each(DOC_PAGES)('%s carries every structural line', (page) => {
    const content = fs.readFileSync(path.join(ROOT, page), 'utf8');
    const missing = STRUCTURAL_LINES.filter((line) => !content.includes(line));
    expect(missing).toEqual([]);
    expect(content).not.toMatch(PINNED_TAG);
  });

  it.each(DOC_PAGES)('%s does not re-teach the dead review target-language knob', (page) => {
    const content = fs.readFileSync(path.join(ROOT, page), 'utf8');
    // target-language legitimately appears in sync-mode blocks; the review
    // block is identified by its mode line and scanned to the fence close.
    for (const match of content.matchAll(/^\s*mode: review$/gm)) {
      const rest = content.slice(match.index);
      const block = rest.slice(0, rest.indexOf('```'));
      expect(block).not.toContain('target-language');
    }
  });
});

describe('the E2E harness workflow rendering', () => {
  const template = fs.readFileSync(path.join(ROOT, HARNESS_SYNC_TEMPLATE), 'utf8');
  const script = fs.readFileSync(path.join(ROOT, HARNESS_SCRIPT), 'utf8');

  it('takes its action ref from the placeholder, and hard-codes no version', () => {
    expect(template).toContain('uses: QuantEcon/action-translation@__ACTION_REF__');
    // Comments explain the v0.16.1 history, so scan the `uses:` lines only.
    const pins = [...template.matchAll(/^\s*(?:- )?uses:\s*QuantEcon\/action-translation@(\S+)/gm)];
    expect(pins.map((m) => m[1])).toEqual(['__ACTION_REF__']);
    expect(template).not.toMatch(/^\s*ref:\s*v\d/m);
  });

  it('is language-parameterised rather than copied per language', () => {
    expect(template).toContain('__LANG__');
    expect(template).toContain('__LANG_NAME__');
    // The per-language copies this replaced drifted three separate ways.
    expect(
      fs.existsSync(
        path.join(
          ROOT,
          'tool-test-action-on-github/test-action-on-github-data/workflow-template-fa.yml'
        )
      )
    ).toBe(false);
  });

  it('substitutes the ref into the source and target workflows alike', () => {
    expect(script).toContain('s|__ACTION_REF__|$ACTION_REF|g');
    // Target-repo workflows are rendered from examples/, so one knob reaches
    // all of them rather than leaving five permanently on the floating tag.
    expect(script).toContain(
      'QuantEcon/action-translation@v0|QuantEcon/action-translation@$ACTION_REF'
    );
    expect(script).toContain('assert_no_placeholders');
  });

  it('defaults to main, not the package.json version', () => {
    // package.json holds the LAST RELEASED version between releases, so that
    // default tested the previous release instead of the code under change.
    expect(script).toMatch(/ACTION_REF="main"/);
    expect(script).not.toContain("require('$REPO_ROOT/package.json').version");
  });

  it('enters the source clone before running git in the main shell', () => {
    // Steps 1-2 subshell their work, so the main shell's cwd is still the
    // caller's directory. Steps 3-4 then run `git branch -D`, `git commit` and
    // `git push -f` — against the CALLER'S repo unless something cd's first.
    // The code this replaced relied on a trailing `cd ..; cd "$SOURCE_REPO"`
    // from the last reset block, which the subshells removed.
    // Scope to Step 3 onward: the helper functions defined above it also run
    // git, but each is invoked inside a subshell that cd's for itself.
    const mainShell = script.slice(script.indexOf('# STEP 3'));
    const guardIdx = mainShell.indexOf('cd "$WORK_DIR/$SOURCE_REPO"');
    expect(guardIdx).toBeGreaterThan(-1);

    const destructive = /^\s*git (branch .*-D|commit|push|checkout|mv|rm) /gm;
    const before = [...mainShell.matchAll(destructive)].filter((m) => m.index! < guardIdx);
    expect(before.map((m) => m[0].trim())).toEqual([]);
  });

  it('AGENTS.md documents exactly the harness languages', () => {
    // Doubles as a corruption tripwire. A scripted edit to this file's
    // predecessor (.github/copilot-instructions.md, since merged into AGENTS.md)
    // once produced an empty match and `str.replace('', new)`, which inserts
    // between every character — 232 lines became 46,677 and no test noticed,
    // because nothing read that file at all.
    const doc = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
    expect(doc.split('\n').length).toBeLessThan(1000);

    // Exact set, not a subset: a documented target repo the harness does not
    // drive is misleading guidance in the same way a missing one is, and the
    // test name promises "exactly".
    const documented = [
      ...new Set(
        [...doc.matchAll(/`QuantEcon\/test-translation-sync\.([a-z-]+)`/g)].map((m) => m[1])
      ),
    ].sort();
    expect(documented).toEqual([...HARNESS_LANGUAGES].sort());
  });

  /** The command in the harness that renders the rebase workflow. */
  const rebaseSed = (): string => {
    const render = script.slice(
      script.indexOf('render_target_workflows() {'),
      script.indexOf('assert_rendered_target_workflows\n')
    );
    return render.slice(render.indexOf('    sed', render.indexOf('review-translations.yml"')));
  };

  it('gives the rendered rebase workflow a root docs-folder', () => {
    // examples/rebase-translations.yml names `lectures`, while the harness
    // repos keep lectures at the root. Unless the harness replaces it, every
    // PR's files are outside the docs folder and rebase refuses them all.
    const rebaseTemplate = fs.readFileSync(
      path.join(ROOT, 'examples', 'rebase-translations.yml'),
      'utf8'
    );
    expect(rebaseTemplate).toMatch(/^\s*docs-folder: 'lectures'$/m); // the premise
    expect(rebaseSed()).toContain(`-e "s|docs-folder: 'lectures'|docs-folder: '.'|g"`);
  });

  it('names the test source repository in the rendered rebase workflow (#495)', () => {
    // The rebase template names an example source repository, which the
    // harness must replace with the test source, or rebase refuses every PR.
    const rebaseTemplate = fs.readFileSync(
      path.join(ROOT, 'examples', 'rebase-translations.yml'),
      'utf8'
    );
    expect(rebaseTemplate).toMatch(/^\s*source-repo: 'QuantEcon\/lecture-python-intro'$/m);
    expect(rebaseSed()).toContain('rebase-translations.yml');
    expect(rebaseSed()).toContain('-e "s|QuantEcon/lecture-python-intro|$OWNER/$SOURCE_REPO|g"');
    // ...and the post-condition checks it for both target workflows.
    expect(script).not.toMatch(/if \[ "\$wf" = review \]; then\s+grep -q "source-repo/);
    expect(script).toContain(`grep -q "source-repo: '$OWNER/$SOURCE_REPO'" "$f"`);
  });

  it('refuses to run git if the source clone is missing', () => {
    // Without this, a failed clone would silently hand the scenario loop the
    // caller's working tree.
    expect(script).toContain('is not a git clone — refusing to run git here');
  });

  it('deletes .github/ only where it also re-renders it', () => {
    // The fa reset used to delete .github/ without rewriting it, which
    // destroyed that target's review and rebase workflows on every run.
    const deletions = [...script.matchAll(/^\s*rm -rf .*\.github\/.*$/gm)];
    expect(deletions.length).toBeGreaterThan(0);
    for (const del of deletions) {
      const after = script.slice(del.index!);
      const block = after.slice(0, after.indexOf('commit_and_push'));
      expect(block).toMatch(/render_(sync|target)_workflows?|render_sync_workflow/);
    }
  });

  it.each(HARNESS_LANGUAGES)('%s has all three base fixtures', (lang) => {
    const dir = 'tool-test-action-on-github/test-action-on-github-data';
    for (const f of [
      `base-minimal-${lang}.md`,
      `base-lecture-${lang}.md`,
      `base-toc-${lang}.yml`,
    ]) {
      expect(fs.existsSync(path.join(ROOT, dir, f))).toBe(true);
    }
  });

  it.each(HARNESS_LANGUAGES)('%s fixtures use the current translation: format', (lang) => {
    const dir = 'tool-test-action-on-github/test-action-on-github-data';
    for (const f of [`base-minimal-${lang}.md`, `base-lecture-${lang}.md`]) {
      const content = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
      // `heading-map:` is the legacy key; the writer deletes it on rewrite, so
      // a fixture using it mutates the harness baseline on the first sync.
      expect(content).not.toMatch(/^heading-map:/m);
      expect(content).toMatch(/^translation:/m);
      expect(content).toMatch(/^ {2}headings:/m);
      expect(content.endsWith('\n')).toBe(true);
    }
  });

  it.each(HARNESS_LANGUAGES)('%s lecture fixture matches source structure', (lang) => {
    const dir = path.join(ROOT, 'tool-test-action-on-github/test-action-on-github-data');
    const src = fs.readFileSync(path.join(dir, 'base-lecture.md'), 'utf8');
    const tgt = fs.readFileSync(path.join(dir, `base-lecture-${lang}.md`), 'utf8');
    const count = (s: string, rx: RegExp) => (s.match(rx) ?? []).length;
    // A structurally divergent baseline is the corruption the #159 guard
    // exists to prevent, and it would poison every later sync comparison.
    expect(count(tgt, /^#{1,6} /gm)).toBe(count(src, /^#{1,6} /gm));
    expect(count(tgt, /^```/gm)).toBe(count(src, /^```/gm));
    expect(count(tgt, /^\$\$/gm)).toBe(count(src, /^\$\$/gm));
    expect(count(tgt, /^```\{[a-z-]+\}/gm)).toBe(count(src, /^```\{[a-z-]+\}/gm));
  });

  describe('the --sync-scope existing switch (#344)', () => {
    // A scope run replays the scenarios on a partial edition: the reset gives
    // each target a state file for lecture.md and none for lecture-minimal.md,
    // and every PR carries a label the sync workflow turns into the input.
    const EVALUATOR_SCOPE = 'tool-test-action-on-github/evaluate/src/scope-expectations.ts';
    const EVALUATOR_GITHUB = 'tool-test-action-on-github/evaluate/src/github.ts';

    function renderedSteps(): Array<Record<string, unknown>> {
      const doc = yaml.load(render(template)) as {
        jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
      };
      return Object.values(doc.jobs).flatMap((job) => job.steps);
    }

    it('passes sync-scope from the mode step, not a literal', () => {
      const action = renderedSteps().find(
        (s) => typeof s.uses === 'string' && s.uses.startsWith('QuantEcon/action-translation@')
      );
      expect((action?.with as Record<string, unknown>)['sync-scope']).toBe(
        '${{ steps.mode.outputs.sync-scope }}'
      );
    });

    it('sets the scope from the test-sync-scope-existing label in the mode step', () => {
      // The event payload already carries the label: the harness adds it
      // before test-translation, whose labeled event fires the run.
      const run = renderedSteps().find((s) => s.id === 'mode')?.run as string;
      expect(run).toContain(
        "contains(github.event.pull_request.labels.*.name, 'test-sync-scope-existing')"
      );
      expect(run).toContain('echo "sync-scope=existing" >> $GITHUB_OUTPUT');
      expect(run).toContain('echo "sync-scope=all" >> $GITHUB_OUTPUT');
    });

    it('spells the label one way in the script, the template and the evaluator', () => {
      const label = script.match(/^SCOPE_LABEL="([^"]+)"$/m)?.[1];
      expect(label).toBe('test-sync-scope-existing');
      expect(template).toContain(`'${label}'`);
      const evaluator = fs.readFileSync(path.join(ROOT, EVALUATOR_SCOPE), 'utf8');
      expect(evaluator).toContain(`export const SCOPE_LABEL = '${label}';`);
      // The evaluator cannot import src/, so its copy of the heading is held here.
      expect(evaluator).toContain(`export const NOT_SYNCED_HEADING = '${NOT_SYNCED_HEADING}';`);
    });

    it('rejects a --sync-scope other than all or existing before doing anything', () => {
      expect(script).toMatch(/^SYNC_SCOPE="all"$/m);
      // This runs the real script, which resets four repositories and opens
      // billed PRs. It must stop at argument parsing, and if a change ever
      // lets it go further, the run still cannot reach GitHub: --dry-run comes
      // first, the environment holds no token, PATH and the working directory
      // are one empty scratch directory, so neither gh nor git can run, and
      // the timeout ends a hang.
      const bash = (process.env.PATH ?? '')
        .split(path.delimiter)
        .map((dir) => path.join(dir, 'bash'))
        .find((candidate) => path.isAbsolute(candidate) && fs.existsSync(candidate));
      expect(bash).toBeDefined();
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-no-gh-'));
      try {
        for (const args of [
          ['--dry-run', '--sync-scope', 'everything'],
          ['--dry-run', '--sync-scope'],
        ]) {
          const run = spawnSync(bash!, [path.join(ROOT, HARNESS_SCRIPT), ...args], {
            encoding: 'utf8',
            cwd: scratch,
            env: { PATH: scratch },
            timeout: 10_000,
          });
          expect(run.error).toBeUndefined();
          expect(run.status).toBe(1);
          expect(run.stderr).toContain("--sync-scope must be 'all' or 'existing'");
        }
      } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    });

    it('expects no translation PR for exactly the scenarios that change only lecture-minimal.md', () => {
      // lecture-minimal.md has no state file under scope, so these scenarios
      // sync nothing, and the evaluator fails a translation PR for any of them.
      // A minimal scenario added to the script without joining the evaluator's
      // list would be judged as a sync instead.
      const minimalOnly = [...script.matchAll(/^\s*"(\d+)-[^:"]*:[^"]*:minimal"$/gm)].map(
        (m) => m[1]
      );
      expect(minimalOnly.length).toBeGreaterThan(0);
      const evaluator = fs.readFileSync(path.join(ROOT, EVALUATOR_SCOPE), 'utf8');
      const listed = /MINIMAL_ONLY_SCENARIOS = \[([^\]]*)\]/.exec(evaluator)?.[1] ?? '';
      expect([...listed.matchAll(/'(\d+)'/g)].map((m) => m[1])).toEqual(minimalOnly);
    });

    it('expects a translation PR for exactly the scenarios that change only lecture.md', () => {
      // lecture.md has its state file under scope, so these scenarios sync it,
      // and the evaluator fails a source PR among them that has no translation
      // PR. A lecture scenario added to the script without joining the
      // evaluator's list would get no expectation.
      const lectureOnly = [...script.matchAll(/^\s*"(\d+)-[^:"]*:[^"]*:lecture"$/gm)].map(
        (m) => m[1]
      );
      expect(lectureOnly.length).toBeGreaterThan(0);
      const evaluator = fs.readFileSync(path.join(ROOT, EVALUATOR_SCOPE), 'utf8');
      const listed = /LECTURE_ONLY_SCENARIOS = \[([^\]]*)\]/.exec(evaluator)?.[1] ?? '';
      expect([...listed.matchAll(/'(\d+)'/g)].map((m) => m[1])).toEqual(lectureOnly);
    });

    it('gives every scenario in the script exactly one expectation', () => {
      // Under the label, the evaluator reports a source PR with no translation
      // PR through its scenario's expectation. A scenario without one would
      // drop out of the report.
      const block = /declare -a scenarios=\(\n([\s\S]*?)\n\)/.exec(script)?.[1] ?? '';
      const scenarios = [...block.matchAll(/^\s*"(\d+)-/gm)].map((m) => m[1]);
      expect(scenarios.length).toBeGreaterThan(0);
      const evaluator = fs.readFileSync(path.join(ROOT, EVALUATOR_SCOPE), 'utf8');
      const listed = (name: string): string[] => {
        const list = new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(evaluator)?.[1] ?? '';
        return [...list.matchAll(/'(\d+)'/g)].map((m) => m[1]);
      };
      const expected = [
        ...listed('MINIMAL_ONLY_SCENARIOS'),
        ...listed('LECTURE_ONLY_SCENARIOS'),
        ...[...evaluator.matchAll(/^\s*scenario: '(\d+)',$/gm)].map((m) => m[1]),
      ];
      expect([...expected].sort()).toEqual([...scenarios].sort());
    });

    it('reads the sync run under the check name of the sync job for its target', () => {
      // A scenario that expects no translation PR is verified by the check run
      // of the sync job for the target the evaluator reads. A job without
      // `name:` reports its id as the check run's name.
      const evaluator = fs.readFileSync(path.join(ROOT, EVALUATOR_SCOPE), 'utf8');
      const checkName = /export const SYNC_CHECK_NAME = '([^']+)';/.exec(evaluator)?.[1];
      const github = fs.readFileSync(path.join(ROOT, EVALUATOR_GITHUB), 'utf8');
      const lang = /const TARGET_REPO = 'test-translation-sync\.([a-z-]+)';/.exec(github)?.[1];
      expect(HARNESS_LANGUAGES).toContain(lang);
      const doc = yaml.load(
        template
          .replace(/__ACTION_REF__/g, 'main')
          .replace(/__LANG_NAME__/g, 'Target')
          .replace(/__LANG__/g, lang!)
      ) as { jobs: Record<string, Record<string, unknown>> };
      expect(Object.keys(doc.jobs)).toEqual([checkName]);
      expect(doc.jobs[checkName!]).not.toHaveProperty('name');
    });

    it('writes a state file for lecture.md only, in every run, carrying a sign-off block (#290)', async () => {
      const write =
        /cat > "\.translate\/state\/\$TEST_FILE_LECTURE\.yml" <<EOF\n([\s\S]*?)\nEOF\n/.exec(
          script
        );
      expect(write).not.toBeNull();
      // Outside any `existing` branch, so the default reset, the release
      // gate's, writes it too: every `if [ "$SYNC_SCOPE" = existing ]` before
      // the write has closed again.
      const before = script.slice(0, write!.index);
      const guard = before.lastIndexOf('if [ "$SYNC_SCOPE" = existing ]; then');
      expect(guard === -1 || /^\s*fi\s*$/m.test(before.slice(guard))).toBe(true);
      // Its values are derived in every real run, not only under existing.
      expect(script).toMatch(/if \[ "\$DRY_RUN" = false \]; then\n\s*STATE_SOURCE_SHA="\$\(git -C/);
      // The only state file the harness writes. lecture-minimal.md stays
      // without one: it plays the English copy on a partial edition's main.
      expect(script.match(/>\s*"?\.translate\/state\//g)).toHaveLength(1);
      expect(script).not.toMatch(/\bcp\b[^\n]*\.translate\/state\//);
      expect(script).not.toMatch(/state\/(?:\$TEST_FILE_MINIMAL|lecture-minimal\.md)\.yml/);

      // section-count is derived from the fixture, and agrees with the parser.
      expect(script).toContain(`grep -c '^## ' "$DATA_DIR/base-lecture.md"`);
      const fixture = fs.readFileSync(
        path.join(ROOT, 'tool-test-action-on-github/test-action-on-github-data/base-lecture.md'),
        'utf8'
      );
      const sections = (fixture.match(/^## /gm) ?? []).length;
      const parsed = await new MystParser().parseSections(fixture, 'lecture.md');
      expect(sections).toBe(parsed.sections.length);

      // What the reset writes is a state file the tools accept.
      const content = write![1]
        .replace('$STATE_SOURCE_SHA', 'a'.repeat(40))
        .replace('$STATE_SYNCED_AT', '2026-10-19')
        .replace('$STATE_SECTION_COUNT', String(sections));
      expect(content).not.toContain('$');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-scope-state-'));
      try {
        fs.mkdirSync(path.join(tmp, '.translate', 'state'), { recursive: true });
        fs.writeFileSync(path.join(tmp, '.translate', 'state', 'lecture.md.yml'), `${content}\n`);
        expect(readFileState(tmp, 'lecture.md')).toMatchObject({
          'source-sha': 'a'.repeat(40),
          'synced-at': '2026-10-19',
          model: 'claude-sonnet-5',
          mode: 'NEW',
          'section-count': sections,
          reviewed: expect.objectContaining({ by: 'mmcky', role: 'editor' }),
        });
        // And what sync writes over it keeps the sign-off block as written,
        // the property check-state-keys.mjs checks on the lanes (#290).
        const block = content.slice(content.indexOf('\n\n# Editor sign-off') + 1);
        expect(block).toContain('reviewed:\n');
        expect(block).toContain('  target-sha: 1234e56\n');
        expect(block).toContain('  source-sha: 0123456\n');
        const merged = mergeFileState(
          `${content}\n`,
          {
            'source-sha': 'b'.repeat(40),
            'synced-at': '2026-10-20',
            model: 'claude-sonnet-5',
            mode: 'UPDATE',
            'section-count': sections,
            'tool-version': '0.0.0-test',
          },
          'lecture.md.yml'
        );
        expect(merged.overwritten).toBeFalsy();
        expect(merged.content.endsWith(`${block}\n`)).toBe(true);
        expect(merged.content.startsWith(`source-sha: ${'b'.repeat(40)}\n`)).toBe(true);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('creates each PR with the scope label before adding test-translation', () => {
      // The labeled event that fires the sync carries the labels the PR has
      // at that moment, so the scope label must be on it first.
      const step4 = script.slice(script.indexOf('# STEP 4'));
      expect(step4).toContain('gh label create "$SCOPE_LABEL"');
      const scopeArgs = step4.indexOf('scope_args=(--label "$SCOPE_LABEL")');
      const create = step4.indexOf('PR_URL=$(gh pr create');
      const passed = step4.indexOf('"${scope_args[@]}")', create);
      const trigger = step4.indexOf('gh pr edit "$PR_NUMBER" --add-label "test-translation"');
      expect(scopeArgs).toBeGreaterThan(-1);
      expect(scopeArgs).toBeLessThan(create);
      expect(passed).toBeGreaterThan(create);
      expect(passed).toBeLessThan(trigger);
    });
  });
});

// ============================================================================
// THE SYNC WORKFLOW'S RESYNC GATE (#192)
// ============================================================================

/**
 * The roots that can hold a workflow a user might copy. Directories are swept
 * recursively, so a new doc page is covered the day it lands — the #192
 * exposure was twelve copies deep precisely because each new page copied the
 * shape from an older one and no test knew the set had grown. Deliberately
 * NOT a repo-wide walk: the `test-translation-sync*` clones are gitignored but
 * present in a working tree, and a test that reads them passes or fails by
 * what happens to be on disk.
 */
const SYNC_WORKFLOW_ROOTS = [
  'README.md',
  'examples',
  'docs',
  'tool-test-action-on-github',
  '.github',
];

/** Every copy of the gate lived at a different indent, so match on content. */
const RESYNC_GATE = {
  'requires a comment on a PR, not a bare issue': 'github.event.issue.pull_request',
  'requires the resync command': "startsWith(github.event.comment.body, '\\translate-resync')",
  'requires a trusted commenter': `contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association)`,
};

/** The pre-#192 shape, in the form every copy carried it. */
const UNGATED = "github.event_name == 'issue_comment' && contains(github.event.comment.body,";

interface SyncJob {
  where: string;
  condition: string;
  permissions: unknown;
  /** `on.pull_request.branches` of the workflow the job belongs to. */
  branches: unknown;
  /** `on.pull_request.paths` of the workflow; undefined when it has no filter. */
  paths: string[] | undefined;
  /** The `docs-folder` input of the job's action step. */
  docsFolder: string | undefined;
}

function walk(target: string): string[] {
  const abs = path.join(ROOT, target);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [target];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((e) => !(e.isDirectory() && e.name.startsWith('test-translation-sync')))
    .flatMap((e) => walk(path.join(target, e.name)));
}

/** Workflow YAML as published: whole `.yml` files, fenced blocks in `.md`. */
function workflowSources(relPath: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const blocks = relPath.endsWith('.md')
    ? [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1])
    : /\.ya?ml$/.test(relPath)
      ? [text]
      : [];
  // Frontmatter samples are also fenced `yaml` and are multi-document, which
  // js-yaml rejects — discriminate on content rather than swallowing errors,
  // so a genuinely broken workflow block still fails loudly below.
  return blocks.filter((b) => /^jobs:/m.test(b));
}

/** Placeholders the harness substitutes at render time; `on` is unaffected. */
function render(source: string): string {
  return source
    .replace(/__ACTION_REF__/g, 'main')
    .replace(/__LANG_NAME__/g, 'Farsi')
    .replace(/__LANG__/g, 'fa');
}

/** What a sync job that omits `docs-folder` runs with: the input's default in action.yml. */
const ACTION_DOCS_FOLDER_DEFAULT = (
  yaml.load(fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
    inputs: Record<string, { default: string }>;
  }
).inputs['docs-folder'].default;

/** The `with:` inputs of the job's `action-translation` step. */
function actionStepInputs(job: Record<string, unknown>): Record<string, string | undefined> {
  const steps = (job.steps ?? []) as Array<{ uses?: string; with?: Record<string, string> }>;
  const step = steps.find((st) => st.uses?.includes('action-translation'));
  return step?.with ?? {};
}

/** A GitHub `paths` glob as a regular expression: `**` crosses folders, `*` does not. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .split('**')
    .map((part) =>
      part
        .split('*')
        .map((lit) => lit.replace(/[.+^${}()|[\]\\?]/g, '\\$&'))
        .join('[^/]*')
    )
    .join('.*');
  return new RegExp(`^${body}$`);
}

function syncJobsIn(where: string, source: string): SyncJob[] {
  // A parse error here is the failure, not something to skip: the #192 fix
  // rewrote a folded `if:` in fourteen places and a mis-folded one would
  // silently stop the workflow firing on merges at all.
  const doc = yaml.load(render(source)) as {
    on?: { pull_request?: { branches?: unknown; paths?: unknown } };
    jobs?: Record<string, Record<string, unknown>>;
  };
  return Object.entries(doc?.jobs ?? {})
    .filter(([, job]) => typeof job?.if === 'string' && job.if.includes('issue_comment'))
    .map(([name, job]) => ({
      where: `${where} :: ${name}`,
      condition: job.if as string,
      permissions: job.permissions,
      branches: doc.on?.pull_request?.branches,
      paths: doc.on?.pull_request?.paths as string[] | undefined,
      docsFolder: actionStepInputs(job)['docs-folder'],
    }));
}

const DOCUMENTED_SYNC_JOBS: SyncJob[] = SYNC_WORKFLOW_ROOTS.flatMap(walk).flatMap((f) =>
  workflowSources(f).flatMap((src) => syncJobsIn(f, src))
);

/** The scaffolder's output is a fifteenth copy that lives in TypeScript. */
const SCAFFOLDED_SYNC_JOBS = syncJobsIn(
  'src/cli/commands/setup.ts (generated)',
  generateSourceWorkflowYaml('QuantEcon/lecture-python-intro.zh-cn', 'zh-cn', 'lectures')
);

const ALL_SYNC_JOBS = [...DOCUMENTED_SYNC_JOBS, ...SCAFFOLDED_SYNC_JOBS];

describe('the \\translate-resync trigger gate', () => {
  it('finds the sync jobs at all', () => {
    // Without this the suite passes vacuously the day the extractor breaks or
    // a fence is renamed — every assertion below is per-job.
    expect(DOCUMENTED_SYNC_JOBS.length).toBeGreaterThanOrEqual(13);
    expect(SCAFFOLDED_SYNC_JOBS).toHaveLength(1);
  });

  describe.each(Object.entries(RESYNC_GATE))('%s', (_label, clause) => {
    it.each(ALL_SYNC_JOBS.map((j) => [j.where, j] as const))('%s', (_where, job) => {
      // Folding collapses the newlines a reader sees into single spaces, so
      // compare against what GitHub actually evaluates.
      expect(job.condition.replace(/\s+/g, ' ')).toContain(clause);
    });
  });

  it.each(ALL_SYNC_JOBS.map((j) => [j.where, j] as const))(
    '%s keeps the ambient GITHUB_TOKEN read-only',
    (_where, job) => {
      // The action authenticates with the PAT input; checkout is the only
      // consumer of the job token, so nothing needs write.
      expect(job.permissions).toEqual({ contents: 'read' });
    }
  );

  it('never sweeps the harness clones, which exist only in some working trees (#465)', () => {
    // The clones are gitignored, so plant one: the sweep must not depend on
    // whether the harness has run in this checkout.
    const clone = path.join(ROOT, 'tool-test-action-on-github', 'test-translation-sync-walk-probe');
    fs.mkdirSync(path.join(clone, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(clone, '.github', 'workflows', 'probe.yml'), 'jobs: {}\n');
    try {
      const swept = SYNC_WORKFLOW_ROOTS.flatMap(walk);
      expect(swept.length).toBeGreaterThan(0);
      expect(
        swept.filter((f) => f.split(path.sep).some((s) => s.startsWith('test-translation-sync')))
      ).toEqual([]);
    } finally {
      fs.rmSync(clone, { recursive: true, force: true });
    }
  });

  it.each(ALL_SYNC_JOBS.map((j) => [j.where, j] as const))(
    '%s fires on a PR that changes only the docs folder _toc.yml (#382)',
    (_where, job) => {
      // The action syncs `<docs-folder>/_toc.yml` and ignores a root one, so a
      // filter that lists a bare `_toc.yml` for `lectures` never fires on the
      // file that matters. A workflow with no `paths` filter fires on any file.
      if (job.paths === undefined) return;
      const folder = (job.docsFolder ?? ACTION_DOCS_FOLDER_DEFAULT).replace(/^\.?\/+|\/+$/g, '');
      const toc = folder === '' || folder === '.' ? '_toc.yml' : `${folder}/_toc.yml`;
      expect(job.paths.some((glob) => globToRegExp(glob).test(toc))).toBe(true);
    }
  );

  it('matches paths globs the way GitHub does (#382)', () => {
    expect(globToRegExp('lectures/_toc.yml').test('lectures/_toc.yml')).toBe(true);
    expect(globToRegExp('_toc.yml').test('lectures/_toc.yml')).toBe(false);
    expect(globToRegExp('lectures/**/*.md').test('lectures/_toc.yml')).toBe(false);
    expect(globToRegExp('lectures/**').test('lectures/_toc.yml')).toBe(true);
    expect(globToRegExp('**/*.md').test('lectures/intro.md')).toBe(true);
    expect(globToRegExp('lectures/*.md').test('lectures/a/b.md')).toBe(false);
  });

  it('leaves no copy of the pre-#192 ungated form anywhere', () => {
    const offenders = SYNC_WORKFLOW_ROOTS.flatMap(walk).filter((f) =>
      fs.readFileSync(path.join(ROOT, f), 'utf8').includes(UNGATED)
    );
    expect(offenders).toEqual([]);
  });

  it.each(ALL_SYNC_JOBS.map((j) => [j.where, j] as const))(
    '%s fires only for PRs against main',
    (_where, job) => {
      // `types: [closed]` matches a PR closed against ANY base, and the job's
      // `merged == true` guard does not look at the base either. A theme
      // migration merged into a long-lived `jb2` branch fired every deployed
      // sync workflow and opened translation PRs in three target repos
      // (QuantEcon/lecture-python-programming#629). The action now checks the
      // base too, but the filter is what keeps the run from starting at all.
      expect(job.branches).toEqual(['main']);
    }
  );

  it('matches the association set the action enforces internally', () => {
    // A workflow that admitted CONTRIBUTOR would start a billed run that
    // inputs.ts then no-ops — the two gates have to agree, and the tighter
    // one has to be the outer one.
    const inputs = fs.readFileSync(path.join(ROOT, 'src', 'inputs.ts'), 'utf8');
    const declared = inputs.match(/TRUSTED_ASSOCIATIONS = new Set\(\[([^\]]*)\]\)/);
    expect(declared).not.toBeNull();
    const enforced = [...declared![1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    expect(enforced).toEqual(['OWNER', 'MEMBER', 'COLLABORATOR']);
    for (const job of ALL_SYNC_JOBS) {
      for (const association of enforced) {
        expect(job.condition).toContain(`"${association}"`);
      }
    }
  });
});
