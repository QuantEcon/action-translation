/**
 * Tests for the flags several commands share (#175).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runBackwardSingleFile } from '../commands/backward.js';
import { resyncSingleFile } from '../commands/forward.js';
import { runHeadingmap } from '../commands/headingmap.js';
import { InitOptions, translateLecture } from '../commands/init.js';
import { runStatus } from '../commands/status.js';
import { docsFilePath, resolveTargetLanguage } from '../shared-flags.js';
import { TranslationService } from '../../translator.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-flags-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('resolveTargetLanguage', () => {
  function writeConfig(content: string): string {
    fs.mkdirSync(path.join(tmpDir, '.translate'), { recursive: true });
    const configPath = path.join(tmpDir, '.translate', 'config.yml');
    fs.writeFileSync(configPath, content, 'utf-8');
    return configPath;
  }
  const FRENCH = 'source-language: en\ntarget-language: fr\ndocs-folder: lectures\n';

  /** The language a flag resolves to, and the warnings on the way. */
  function resolve(flag?: string): { language: string; warnings: string[] } {
    const warnings: string[] = [];
    const language = resolveTargetLanguage(flag, tmpDir, (message) => warnings.push(message));
    return { language, warnings };
  }

  it("takes the edition's config when there is no flag", () => {
    writeConfig(FRENCH);
    expect(resolve()).toEqual({ language: 'fr', warnings: [] });
    // `-l "$LANG"` with LANG unset is no flag
    expect(resolve('')).toEqual({ language: 'fr', warnings: [] });
  });

  it('takes the flag over the config, and warns only when they differ', () => {
    const configPath = writeConfig(FRENCH);
    expect(resolve('fr')).toEqual({ language: 'fr', warnings: [] });
    expect(resolve('zh-cn')).toEqual({
      language: 'zh-cn',
      warnings: [
        `-l zh-cn is not this edition's language: ${configPath} has target-language: fr. ` +
          'Running as zh-cn, as the flag says.',
      ],
    });
  });

  it('takes the flag, with no warning, when there is no config to compare', () => {
    expect(resolve('fr')).toEqual({ language: 'fr', warnings: [] });
  });

  it('refuses a run with neither, saying how to give the language', () => {
    const configPath = path.join(tmpDir, '.translate', 'config.yml');
    expect(() => resolve()).toThrow(
      `No target language. Pass -l <code> (such as -l fr), or set target-language in ` +
        `${configPath}, which does not exist.`
    );
  });

  it.each([
    ['is not YAML', 'target-language: [fr\n'],
    ['lacks a core key', 'target-language: fr\n'],
    ['names an empty language', "source-language: en\ntarget-language: ''\ndocs-folder: .\n"],
  ])('refuses to guess from a config that %s', (_what, content) => {
    const configPath = writeConfig(content);
    expect(() => resolve()).toThrow(`${configPath}, which exists but `);
  });
});

describe('docsFilePath', () => {
  let docs: string;

  beforeEach(() => {
    docs = path.join(tmpDir, 'lectures');
    fs.mkdirSync(path.join(docs, '_admonition'), { recursive: true });
    fs.writeFileSync(path.join(docs, 'intro.md'), 'intro', 'utf-8');
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), 'outside', 'utf-8');
    fs.mkdirSync(path.join(tmpDir, 'lectures-old'));
    fs.writeFileSync(path.join(tmpDir, 'lectures-old', 'intro.md'), 'old', 'utf-8');
  });

  const inside = (file: string) => docsFilePath(tmpDir, 'lectures', file);

  it('gives the path of a file in the docs folder, there or not', () => {
    expect(inside('intro.md')).toBe(path.join(docs, 'intro.md'));
    expect(inside('./_admonition/../intro.md')).toBe(path.join(docs, 'intro.md'));
    expect(inside('_admonition/gpu.md')).toBe(path.join(docs, '_admonition', 'gpu.md'));
    expect(inside('new/a_typo.md')).toBe(path.join(docs, 'new', 'a_typo.md'));
    // At the repository's root, and in a docs folder that is not there
    expect(docsFilePath(tmpDir, '.', 'outside.md')).toBe(path.join(tmpDir, 'outside.md'));
    expect(docsFilePath(tmpDir, 'book', 'a.md')).toBe(path.join(tmpDir, 'book', 'a.md'));
  });

  it.each(['../outside.md', '_admonition/../../outside.md', '../lectures-old/intro.md', '..', '.'])(
    'refuses %s',
    (file) => {
      expect(() => inside(file)).toThrow(`${file} is not inside the docs folder ${docs}`);
    }
  );

  it('refuses an absolute path, one into the docs folder too', () => {
    expect(() => inside(path.join(tmpDir, 'outside.md'))).toThrow('is not inside the docs folder');
    expect(() => inside(path.join(docs, 'intro.md'))).toThrow('name a file by its path there');
  });

  it('follows a link that stays in the docs folder, and refuses one that leaves it', () => {
    fs.symlinkSync(path.join(docs, 'intro.md'), path.join(docs, 'alias.md'));
    expect(inside('alias.md')).toBe(path.join(docs, 'alias.md'));

    fs.symlinkSync(path.join(tmpDir, 'outside.md'), path.join(docs, 'leak.md'));
    fs.symlinkSync(path.join(tmpDir, 'lectures-old'), path.join(docs, 'old'));
    fs.symlinkSync(path.join(tmpDir, 'nowhere.md'), path.join(docs, 'dangling.md'));
    for (const file of ['leak.md', 'old/intro.md', 'old/new.md', 'dangling.md']) {
      expect(() => inside(file)).toThrow(`${file} is not inside the docs folder ${docs}: `);
    }
  });

  it('takes a docs folder that is reached through a link, as under /tmp on macOS', () => {
    const linked = path.join(tmpDir, 'linked');
    fs.symlinkSync(docs, linked);
    expect(docsFilePath(tmpDir, 'linked', 'intro.md')).toBe(path.join(linked, 'intro.md'));
    expect(() => docsFilePath(tmpDir, 'linked', '../outside.md')).toThrow('is not inside');
  });
});

describe('-f stays in the docs folder, in every command that takes it', () => {
  const PAGE = '# Title\n\n## One\n\nText.\n';
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const translateFullDocument = jest.fn();
  let source: string;
  let target: string;

  beforeEach(() => {
    [source, target] = ['source', 'target'].map((name) => path.join(tmpDir, name));
    for (const repo of [source, target]) {
      fs.mkdirSync(path.join(repo, 'lectures'), { recursive: true });
      // Outside the docs folder, where -f ../outside.md and a link lead
      fs.writeFileSync(path.join(repo, 'outside.md'), PAGE, 'utf-8');
    }
    fs.writeFileSync(path.join(source, 'lectures', 'leak.md'), PAGE, 'utf-8');
    fs.symlinkSync(path.join(target, 'outside.md'), path.join(target, 'lectures', 'leak.md'));
    translateFullDocument.mockReset();
  });

  const repos = () => ({ source, target, docsFolder: 'lectures' });
  const model = () => ({
    language: 'fr',
    sourceLanguage: 'en',
    model: 'claude-sonnet-5',
    test: true,
    apiKey: 'test-key',
  });
  const commands: Array<[string, (file: string) => Promise<unknown>]> = [
    ['status', (file) => runStatus({ ...repos(), language: 'fr', exclude: [], file })],
    ['headingmap', (file) => runHeadingmap({ ...repos(), exclude: [], dryRun: false, file })],
    [
      'backward',
      (file) =>
        runBackwardSingleFile(
          {
            ...repos(),
            ...model(),
            file,
            output: path.join(tmpDir, 'reports'),
            json: false,
            minConfidence: 0.6,
            parallel: 1,
          },
          quiet
        ),
    ],
    [
      'forward',
      (file) =>
        resyncSingleFile(file, source, target, 'lectures', { ...repos(), ...model() }, quiet),
    ],
    [
      'init',
      (file) =>
        translateLecture(
          file,
          source,
          target,
          'lectures',
          { translateFullDocument } as unknown as TranslationService,
          { targetLanguage: 'fr', sourceLanguage: 'en', localize: [] } as unknown as InitOptions,
          undefined
        ),
    ],
  ];

  it.each(commands)('%s refuses a path and a link out of it', async (_command, run) => {
    await expect(run('../outside.md')).rejects.toThrow(
      `../outside.md is not inside the docs folder ${path.join(source, 'lectures')}`
    );
    await expect(run('leak.md')).rejects.toThrow(
      `leak.md is not inside the docs folder ${path.join(target, 'lectures')}`
    );
    expect(fs.readFileSync(path.join(target, 'outside.md'), 'utf-8')).toBe(PAGE);
    expect(fs.existsSync(path.join(target, '.translate'))).toBe(false);
    expect(translateFullDocument).not.toHaveBeenCalled();
  });
});
