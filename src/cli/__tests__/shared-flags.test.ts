/**
 * Tests for the flags several commands share (#175).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveTargetLanguage } from '../shared-flags.js';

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
