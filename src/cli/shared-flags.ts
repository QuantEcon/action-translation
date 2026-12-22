/**
 * What the flags several commands share resolve to: `-l`, the target
 * language, and `-f`, a file in the docs folder (#175).
 *
 * The entry point cannot be loaded by the Jest CJS registry (`import.meta`),
 * so the rules live here, where they can be tested.
 */

import * as fs from 'fs';
import * as path from 'path';
import { normalizeDocsPath } from '../lecture-set.js';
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
        ? ', which exists but cannot be read, or does not set source-language, target-language and docs-folder.'
        : ', which does not exist.')
  );
}

/** Whether anything is at `p`, a dangling symlink included. */
export function pathExists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The path of a file in a repository's docs folder, for the file `-f` names.
 * An absolute path, a `..` past the folder's top and a symbolic link that
 * leads out of the folder are refused, as the lecture set refuses them
 * (`fileSystemSource`), so that a command neither reads nor writes elsewhere.
 * The file need not exist: the caller says so in its own way, and the part of
 * the path that does exist is still checked.
 */
export function docsFilePath(repoPath: string, docsFolder: string, file: string): string {
  const root = path.join(repoPath, docsFolder);
  const filePath = path.join(root, file);
  if (!normalizeDocsPath(file)) {
    throw new Error(`${file} is not inside the docs folder ${root}: name a file by its path there`);
  }
  if (!fs.existsSync(root)) return filePath;

  let existing = filePath;
  while (!pathExists(existing)) existing = path.dirname(existing);
  // Real paths on both sides, since the way to the docs folder can hold a
  // link of its own, as /tmp does on macOS
  const realRoot = fs.realpathSync(root);
  const real = fs.existsSync(existing) ? fs.realpathSync(existing) : undefined;
  if (real !== realRoot && !real?.startsWith(realRoot + path.sep)) {
    throw new Error(
      `${file} is not inside the docs folder ${root}: ${existing} leads to ` +
        (real ?? 'a file that does not exist')
    );
  }
  return filePath;
}
