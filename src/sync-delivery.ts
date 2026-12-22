/**
 * What a sync run delivers (#259): one record, computed once, of every file
 * the run set out to sync, each ending in exactly one of three states.
 *
 * - **delivered**: the PR writes or deletes it. The record lists every path
 *   the PR commits for it: its own content or deletion and its companions,
 *   the writes that go with it. A lecture's companions are its state file and
 *   the bibliography entries its citations need (#117); a rename's are also
 *   its old path and old state file, deleted; a removal's is its state file.
 * - **failed**: the run did not deliver it, held back before translation or
 *   failed in it, with the reason.
 * - **explained**: there was nothing to change, with the reason: a removal of
 *   a file the edition no longer has.
 *
 * The files the run set out to sync are the source PR's files less those the
 * lecture set (#449) or `sync-scope: existing` (#344) leave out, which the PR
 * body lists under their own headings.
 *
 * The PR's metadata declares the delivered files and nothing else, its body
 * lists the failed and explained ones, and the PR commits only the paths the
 * delivered files account for (`D-2026-08-10-partial-sync-pr-ships-annotated`).
 * A failed lecture is then not read as carried by this PR: not by the premise
 * check of a later sync (#287's class), and not by rebase, which rebuilds the
 * declared files.
 *
 * Two checks, both directions, each failing the run:
 *
 * - a file that ends in none of the three states, an unexplained empty, is
 *   recorded as failed, and the check's error says so;
 * - a path the run wrote or deleted that no delivered file accounts for is
 *   left out of the PR, and the check's error names it. A failed lecture's
 *   state file is such a path, so a regression that advanced one would be
 *   caught here.
 *
 * Companions are accounted for in the record, not declared in the metadata:
 * rebase rebuilds them from the declared lectures, and the premise check and
 * rebase read any `files[]` type they do not know as a lecture
 * (`D-2026-12-22-companions-accounted-not-declared`).
 *
 * It lives outside `src/index.ts`, which cannot be imported (#169), so its
 * logic is tested directly; `runSync` gathers the inputs.
 */

import * as path from 'path';
import * as yaml from 'js-yaml';
import { collectTocFiles } from './lecture-set.js';
import type { FileToSync, SyncProcessingResult } from './sync-orchestrator.js';
import { stateFileFor, type ClassifiedFiles } from './sync-scope.js';

/** A file a sync run set out to sync. */
export interface RunFile {
  /** Repo-relative source path: for a rename, the new path. */
  path: string;
  type: FileToSync['type'];
  /** For a rename, the old path. */
  previousPath?: string;
}

/** A file the run did not deliver, or had nothing to change for, and why. */
export interface NotDelivered {
  file: RunFile;
  /** Why, as a clause: `its state file could not be read`. */
  reason: string;
}

/** How one file of the run ended. */
export type FileDelivery =
  | {
      file: RunFile;
      state: 'delivered';
      /** Every path the PR writes for the file, its own first. */
      writes: string[];
      /** Every path the PR deletes for the file. */
      deletes: string[];
    }
  | {
      file: RunFile;
      state: 'failed';
      /** Why, as a clause. */
      reason: string;
      /** The first line of the error the file failed on, when it failed in translation. */
      detail?: string;
    }
  | { file: RunFile; state: 'explained'; reason: string };

/** What `computeDelivery` reads. */
export interface DeliveryInput {
  /** Every file the run set out to sync, in source-PR order. */
  files: RunFile[];
  /** Files held back before translation, each with its reason: failed. */
  heldBack: NotDelivered[];
  /** Files found before translation to need no change, each with its reason: explained. */
  nothingToChange: NotDelivered[];
  /** The files handed to the orchestrator. */
  sent: FileToSync[];
  /** What the orchestrator returned for them. */
  result: Pick<
    SyncProcessingResult,
    'translatedFiles' | 'filesToDelete' | 'processedFiles' | 'fileErrors' | 'citationBackfill'
  >;
  /** The run's normalised docs folder, which state paths are relative to. */
  docsFolder: string;
}

/** The run's delivery record. */
export interface DeliveryRecord {
  /** One entry per file the run set out to sync, in its order. */
  files: FileDelivery[];
  /** The paths, written or deleted, that a delivered file accounts for: what the PR commits. */
  accounted: ReadonlySet<string>;
  /** The paths the run wrote or deleted that no delivered file accounts for, in order. */
  unaccounted: string[];
  /** One error per failure of the two checks; each fails the run. */
  errors: string[];
}

/** Reasons a file is held back before translation, as `runSync` gives them. */
export const NOT_DELIVERED_REASONS = {
  lectureSetUnread: 'its place in the lecture set could not be read',
  scopeUnread: 'whether this edition takes it (`sync-scope: existing`) could not be read',
  contentUnread: 'its content could not be read',
  editionCopyUnread:
    'the edition has it (`sync-scope: existing`), but its content could not be read, so it ' +
    'was not translated from scratch',
  deletedStateUnread:
    'its state file in the edition could not be read, so whether there is one to delete is unknown',
  writtenStateUnread:
    'its state file in the edition could not be read, so the keys it holds besides the ones ' +
    'sync writes could not be kept',
  premiseStateUnread:
    "its state file in the edition could not be read, so whether its translation starts from this PR's English is unknown",
  premiseUnread:
    "a read the premise check needed failed, so whether its translation starts from this PR's English is unknown",
  premiseBehind:
    'held back: its translation is behind this change, and no open translation PR carries ' +
    'the change in between',
  premiseAhead:
    "held back: its translation is at a later source commit than this PR's, so this change " +
    'would undo the source changes made since',
  bibliographyUnread: 'the bibliography could not be read, so nothing was synced',
} as const;

/** Why a removal needs no change, by where the run found it. */
export const NOTHING_TO_CHANGE_REASONS = {
  absent: 'the edition does not have it, so there is nothing to delete',
  absentWithState: 'the edition has neither it nor its state file, so there is nothing to delete',
} as const;

/** The longest error line a failed file's entry quotes. */
const DETAIL_LIMIT = 200;

/** An error message's first non-empty line, cut to `DETAIL_LIMIT` characters. */
export function firstLine(message: string): string {
  const line =
    message
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '';
  return line.length > DETAIL_LIMIT ? `${line.slice(0, DETAIL_LIMIT - 1)}…` : line;
}

/** The run file a fetched file stands for. */
export function runFileOf(file: FileToSync): RunFile {
  return file.type === 'renamed' && file.previousFilename
    ? { path: file.filename, type: file.type, previousPath: file.previousFilename }
    : { path: file.filename, type: file.type };
}

/** The run files of a source PR's classified files, in the order the content fetch reads them. */
export function runFilesOf(classified: ClassifiedFiles): RunFile[] {
  const path = (file: { filename: string }): string => file.filename;
  return [
    ...classified.changedMarkdownFiles.map((f) => ({ path: path(f), type: 'markdown' as const })),
    ...classified.renamedMarkdownFiles.map((f) =>
      f.previous_filename
        ? { path: path(f), type: 'renamed' as const, previousPath: f.previous_filename as string }
        : { path: path(f), type: 'renamed' as const }
    ),
    ...classified.changedTocFiles.map((f) => ({ path: path(f), type: 'toc' as const })),
    ...classified.removedMarkdownFiles.map((f) => ({ path: path(f), type: 'removed' as const })),
    ...classified.removedTocFiles.map((f) => ({ path: path(f), type: 'removed' as const })),
  ];
}

/** The files of `before` that `after` lacks and `excluded` does not name, by path. */
export function filesDropped(
  before: readonly RunFile[],
  after: readonly RunFile[],
  excluded: ReadonlySet<string> = new Set()
): RunFile[] {
  const kept = new Set(after.map((f) => f.path));
  return before.filter((f) => !kept.has(f.path) && !excluded.has(f.path));
}

/**
 * The fetched files a check held back, each with its reason: those in
 * `before` that the check's `after` lacks.
 */
export function heldBackBy(
  before: readonly FileToSync[],
  after: readonly FileToSync[],
  reason: string | ((file: FileToSync) => string)
): NotDelivered[] {
  const kept = new Set(after.map((f) => f.filename));
  return before
    .filter((f) => !kept.has(f.filename))
    .map((f) => ({ file: runFileOf(f), reason: typeof reason === 'string' ? reason : reason(f) }));
}

/** The error for a file that ended in none of the three states. */
function unexplainedError(file: RunFile, why: string): string {
  return (
    `Not accounted for: ${file.path}: ${why}. Every file a sync run sets out to sync must end ` +
    'delivered, failed with a reason, or with no change required; this one is recorded as not ' +
    'delivered (QuantEcon/action-translation#259).'
  );
}

/** The error for a path the run wrote or deleted that no delivered file accounts for. */
function unaccountedError(path: string, deleted: boolean): string {
  return (
    `Not accounted for: ${path}: the run ${deleted ? 'deleted' : 'wrote'} it, but no file this ` +
    'PR delivers accounts for it, so it was left out of the PR ' +
    '(QuantEcon/action-translation#259).'
  );
}

/**
 * Compute the run's delivery record, and run its two checks: every file ends
 * delivered, failed or explained, and every path the run wrote or deleted
 * belongs to a delivered file. See the module comment.
 */
export function computeDelivery(input: DeliveryInput): DeliveryRecord {
  const { result, docsFolder } = input;
  const written = new Set(result.translatedFiles.map((f) => f.path));
  const deleted = new Set(result.filesToDelete.map((f) => f.path));
  const processed = new Set(result.processedFiles);
  const fileErrors = result.fileErrors ?? new Map<string, string>();
  const heldBack = new Map(input.heldBack.map((n) => [n.file.path, n.reason]));
  const nothingToChange = new Map(input.nothingToChange.map((n) => [n.file.path, n.reason]));
  const sent = new Map(input.sent.map((f) => [f.filename, f]));

  // The bibliography the backfill appended to, and the lectures it appended
  // for: a companion of each of them (#117).
  const backfill = result.citationBackfill;
  const bibPath =
    backfill?.mergedBib !== undefined && backfill.bibPath && written.has(backfill.bibPath)
      ? backfill.bibPath
      : undefined;
  const citing = new Set(backfill?.backfilled.keys() ?? []);

  const errors: string[] = [];
  const unexplained = (file: RunFile, why: string): FileDelivery => {
    errors.push(unexplainedError(file, why));
    return {
      file,
      state: 'failed',
      reason: 'the run produced nothing for it and recorded no reason, an engine defect',
    };
  };

  /** What the PR commits for a processed file, its own write or deletion first. */
  const pathsFor = (file: RunFile): { writes: string[]; deletes: string[] } => {
    const writes: string[] = [];
    const deletes: string[] = [];
    const write = (p: string) => written.has(p) && !writes.includes(p) && writes.push(p);
    const remove = (p: string) => deleted.has(p) && !deletes.includes(p) && deletes.push(p);
    if (file.type === 'removed') {
      remove(file.path);
      remove(stateFileFor(file.path, docsFolder));
      return { writes, deletes };
    }
    write(file.path);
    if (file.type === 'toc') return { writes, deletes };
    write(stateFileFor(file.path, docsFolder));
    if (bibPath && citing.has(file.path)) write(bibPath);
    if (file.type === 'renamed' && file.previousPath) {
      remove(file.previousPath);
      remove(stateFileFor(file.previousPath, docsFolder));
    }
    return { writes, deletes };
  };

  const files = input.files.map((file): FileDelivery => {
    const held = heldBack.get(file.path);
    if (held !== undefined) return { file, state: 'failed', reason: held };
    const none = nothingToChange.get(file.path);
    if (none !== undefined) return { file, state: 'explained', reason: none };
    const toSync = sent.get(file.path);
    if (!toSync) {
      return unexplained(file, 'it was neither sent for translation nor held back with a reason');
    }
    const error = fileErrors.get(file.path);
    if (error !== undefined) {
      return { file, state: 'failed', reason: 'its translation failed', detail: firstLine(error) };
    }
    if (processed.has(file.path)) {
      const paths = pathsFor(file);
      const own =
        file.type === 'removed' ? paths.deletes.length > 0 : paths.writes[0] === file.path;
      if (!own) {
        return unexplained(file, 'the run counted it as processed, but wrote nothing for it');
      }
      return { file, state: 'delivered', ...paths };
    }
    if (file.type === 'removed' && !toSync.existingFileSha) {
      return { file, state: 'explained', reason: NOTHING_TO_CHANGE_REASONS.absentWithState };
    }
    return unexplained(file, 'the run produced nothing for it and recorded no error');
  });

  const accounted = new Set<string>();
  for (const entry of files) {
    if (entry.state !== 'delivered') continue;
    for (const p of [...entry.writes, ...entry.deletes]) accounted.add(p);
  }
  const unaccounted: string[] = [];
  for (const [paths, isDeletion] of [
    [result.translatedFiles.map((f) => f.path), false],
    [result.filesToDelete.map((f) => f.path), true],
  ] as const) {
    for (const p of paths) {
      if (accounted.has(p) || unaccounted.includes(p)) continue;
      unaccounted.push(p);
      errors.push(unaccountedError(p, isDeletion));
    }
  }

  return { files, accounted, unaccounted, errors };
}

/** The metadata's `files`: the delivered files, and nothing else. */
export function declaredFiles(
  record: DeliveryRecord
): Array<{ path: string; type: string; previousPath?: string }> {
  return record.files
    .filter((entry) => entry.state === 'delivered')
    .map(({ file }) =>
      file.type === 'renamed' && file.previousPath
        ? { path: file.path, type: file.type, previousPath: file.previousPath }
        : { path: file.path, type: file.type }
    );
}

/** A file the PR body lists as failed. */
export interface FailedFileNotice {
  path: string;
  type: RunFile['type'];
  previousPath?: string;
  /** The edition did not have it before this run, so it is absent. */
  isNew: boolean;
  reason: string;
  detail?: string;
}

/**
 * The failed files, for the PR body and the metadata. `newFiles` names the
 * failed files new to the edition (`result.failedNewFiles`).
 */
export function failedFiles(
  record: DeliveryRecord,
  newFiles: readonly string[] = []
): FailedFileNotice[] {
  const isNew = new Set(newFiles);
  return record.files.flatMap((entry) =>
    entry.state === 'failed'
      ? [
          {
            path: entry.file.path,
            type: entry.file.type,
            ...(entry.file.previousPath ? { previousPath: entry.file.previousPath } : {}),
            isNew: isNew.has(entry.file.path),
            reason: entry.reason,
            ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
          },
        ]
      : []
  );
}

/**
 * A rename the run did not deliver whose new name the PR's `_toc.yml` lists
 * (#259). The ToC comes from the source, so it names the lecture by its new
 * name, which the edition does not have, and no longer by the old one, which
 * it does: the target build fails until the entry is changed back.
 */
export interface RenamedTocEntry {
  /** The `_toc.yml` the PR delivers. */
  toc: string;
  /** The entry it lists: the new path, relative to the ToC, without `.md`. */
  listed: string;
  /** The entry for the name the edition has the lecture under. */
  edition: string;
}

/** A path as a `_toc.yml` in `tocDir` names it: relative to the ToC, without `.md`. */
export function tocStem(file: string, tocDir: string): string {
  const relative = tocDir === '.' || tocDir === '' ? file : path.posix.relative(tocDir, file);
  return relative.replace(/\.md$/, '');
}

/**
 * The entries of the PR's `_toc.yml` files that name a failed rename by its
 * new name, for the PR body's warning and the failure issue (#259). Only a
 * rename of a lecture the edition has counts: a new one's entry is left out of
 * the ToC instead (#156). A ToC that does not parse is taken to list it.
 * Repairing the ToC itself is #259's structured merge.
 */
export function renamedTocEntries(
  failed: readonly FailedFileNotice[],
  tocs: ReadonlyArray<{ path: string; content: string }>
): RenamedTocEntry[] {
  const renames = failed.flatMap((f) =>
    f.type === 'renamed' && f.previousPath && !f.isNew
      ? [{ path: f.path, previousPath: f.previousPath }]
      : []
  );
  const entries: RenamedTocEntry[] = [];
  for (const toc of tocs) {
    if (path.posix.basename(toc.path) !== '_toc.yml') continue;
    const dir = path.posix.dirname(toc.path);
    let listed: Set<string> | undefined;
    try {
      const doc = yaml.load(toc.content) as { root?: unknown } | null | undefined;
      // `collectTocFiles` leaves out the root, which a rename can move too.
      const root = typeof doc?.root === 'string' ? [doc.root] : [];
      listed = new Set([...root, ...collectTocFiles(doc)].map((f) => f.replace(/\.md$/, '')));
    } catch {
      listed = undefined;
    }
    for (const rename of renames) {
      const stem = tocStem(rename.path, dir);
      if (listed && !listed.has(stem)) continue;
      entries.push({ toc: toc.path, listed: stem, edition: tocStem(rename.previousPath, dir) });
    }
  }
  return entries;
}

/** A file the PR body lists as needing no change. */
export interface ExplainedFileNotice {
  path: string;
  reason: string;
}

/** The files that needed no change, for the PR body. */
export function explainedFiles(record: DeliveryRecord): ExplainedFileNotice[] {
  return record.files.flatMap((entry) =>
    entry.state === 'explained' ? [{ path: entry.file.path, reason: entry.reason }] : []
  );
}
