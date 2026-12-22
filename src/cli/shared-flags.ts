/**
 * What the flags several commands share resolve to: `-l`, the target
 * language (#175).
 *
 * The entry point cannot be loaded by the Jest CJS registry (`import.meta`),
 * so the rules live here, where they can be tested.
 */

import * as fs from 'fs';
import * as path from 'path';
import { readConfig } from './translate-state.js';

/**
 * The target language of a run: the `-l` flag, else `target-language` in the
 * edition's `.translate/config.yml`, else an error. There is no default: one
 * ran `translate forward` on the French edition as Chinese. A flag that
 * differs from the config wins, with a warning. Any code is accepted, as
 * languages without rules of their own are (`docs/user/language-config.md`).
 */
export function resolveTargetLanguage(
  cliValue: string | undefined,
  targetPath: string,
  warn: (message: string) => void
): string {
  const configPath = path.join(targetPath, '.translate', 'config.yml');
  const configured = readConfig(targetPath)?.['target-language'];
  if (cliValue) {
    if (configured && configured !== cliValue) {
      warn(
        `-l ${cliValue} is not this edition's language: ${configPath} has ` +
          `target-language: ${configured}. Running as ${cliValue}, as the flag says.`
      );
    }
    return cliValue;
  }
  if (configured) return configured;
  throw new Error(
    `No target language. Pass -l <code> (such as -l fr), or set target-language in ${configPath}` +
      (fs.existsSync(configPath)
        ? ', which exists but does not load as a config with source-language, target-language and docs-folder.'
        : ', which does not exist.')
  );
}
