import { isDeepStrictEqual } from 'util';
import * as yaml from 'js-yaml';
import { Section } from './types.js';
import { MystParser } from './parser.js';

/**
 * Path separator for hierarchical heading keys
 * Example: "Vector Spaces::Basic Properties::Applications in Economics"
 */
export const PATH_SEPARATOR = '::';

/**
 * Heading map for matching sections across languages
 * Maps English heading path → Translated heading text
 *
 * Path format:
 * - Top-level sections: "Section Name"
 * - Nested sections: "Parent::Child::Grandchild"
 *
 * This ensures uniqueness even when multiple sections share the same heading text.
 */
export type HeadingMap = Map<string, string>;

/**
 * Normalize a heading for matching — never for what gets written out.
 * A frontmatter map value and its body heading can legitimately disagree on
 * whitespace and role markup: applyTypography masks role spans while
 * stripMystRoles later exposes their display text, scripts/typography/apply.mjs
 * typesets map values independently of the body, and human edits touch only one
 * side. Matching is how sync locates existing translations, and a mismatch
 * silently drops unchanged sections or retranslates modified ones from source.
 *
 * Comparisons therefore strip `#` markers and MyST roles, fold NBSP and
 * narrow-NBSP to plain spaces, collapse whitespace runs, and drop spaces
 * before the high punctuation `; : ! ?` — every shape French typography can
 * produce or consume (`Quoi\u00A0?!` gains an NBSP where the model emitted no
 * space at all, `Alpha  :` has its run collapsed), so all typography-variants
 * of one heading normalize identically. Curly single quotes fold to `'` too:
 * French typography curls an elision before markup (`L'{doc}`x`` →
 * `L’{doc}`x``), but the role-stripped map value `L'x` has no markup after the
 * apostrophe and stays straight (#324). Written map values stay as typeset.
 *
 * Known asymmetry, accepted: display text beginning with `# ` (a role wrapping
 * `# Comments`) loses that prefix when a bare map value is normalized but keeps
 * it when a `##`-marked body heading is — the marker strip runs before
 * role-stripping exposes the text. Callers needing those to match compare
 * exactly first.
 */
export function normalizeHeadingForMatch(heading: string): string {
  return MystParser.stripMystRoles(heading.replace(/^#+\s+/, ''))
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ([;:!?])/g, '$1')
    .trim();
}

/**
 * Clean a heading exactly the way heading-map KEYS and VALUES are written:
 * strip the `#` marker and MyST roles, trim — nothing else. Use this (not
 * normalizeHeadingForMatch) when building a key for `headingMap.get()`: stored
 * keys are not whitespace-normalized, so a folded key would miss them.
 */
export function cleanHeadingText(heading: string): string {
  return MystParser.stripMystRoles(heading.replace(/^#+\s+/, '').trim());
}

/**
 * Extract heading map from target document frontmatter.
 * Reads from `translation.headings` (new format) with `heading-map` fallback (legacy).
 */
/** One warning per process for the legacy format — see the #53 note below. */
let legacyHeadingMapWarned = false;

export function extractHeadingMap(content: string): HeadingMap {
  const map = new Map<string, string>();

  // Extract frontmatter (between --- markers)
  const frontmatterMatch = content.match(/^---\n(.*?)\n---/s);
  if (!frontmatterMatch) {
    return map;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- yaml.load is untyped; fields are runtime-checked
    const frontmatter = yaml.load(frontmatterMatch[1]) as any;

    // New format: translation.headings
    const headingMapData = frontmatter?.translation?.headings ?? frontmatter?.['heading-map'];

    // Deprecation warning on the legacy fallback (#53): every writer emits
    // `translation:` since v0.13.0, so a legacy read means the file predates
    // the migration. The fallback itself is scheduled for removal (W6) — warn
    // now so remaining files get migrated before reads start failing. Once
    // per process, not per read: the caller has no filename to report, so N
    // repeats add noise without adding information.
    if (
      !legacyHeadingMapWarned &&
      frontmatter?.translation?.headings === undefined &&
      frontmatter?.['heading-map']
    ) {
      legacyHeadingMapWarned = true;
      console.warn(
        `⚠️  Legacy 'heading-map:' frontmatter format detected. ` +
          `Run 'npx translate headingmap' to migrate to the 'translation:' format — ` +
          `the legacy fallback will be removed in a future release (#53).`
      );
    }

    if (headingMapData && typeof headingMapData === 'object') {
      // Convert YAML object to Map
      Object.entries(headingMapData).forEach(([key, value]) => {
        if (typeof value === 'string') {
          map.set(key, value);
        }
      });
    }
  } catch (error) {
    console.warn('Failed to parse heading-map from frontmatter:', error);
  }

  return map;
}

/**
 * Extract translated title from target document frontmatter.
 * Reads from `translation.title` (new format only).
 */
export function extractTranslationTitle(content: string): string | undefined {
  const frontmatterMatch = content.match(/^---\n(.*?)\n---/s);
  if (!frontmatterMatch) return undefined;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- yaml.load is untyped; fields are runtime-checked
    const frontmatter = yaml.load(frontmatterMatch[1]) as any;
    const title = frontmatter?.translation?.title;
    return typeof title === 'string' ? title : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Update heading map with new translations
 * - Adds new English→Translation pairs for ALL headings (sections and subsections)
 * - Uses path-based keys (Parent::Child::Grandchild) for uniqueness
 * - Removes deleted sections
 * - Preserves existing mappings
 */
export function updateHeadingMap(
  existingMap: HeadingMap,
  sourceSections: Section[],
  targetSections: Section[],
  titleHeading?: string // Optional: preserve this heading even if not in sections
): HeadingMap {
  // Build new map in document order (title first, then sections)
  const updated = new Map<string, string>();

  // Helper to extract clean heading text (without ## markers or MyST roles)
  const cleanHeading = (heading: string): string => {
    return MystParser.stripMystRoles(heading.replace(/^#+\s+/, '').trim());
  };

  // Build set of current source paths (for cleanup)
  const currentSourcePaths = new Set<string>();

  // Add title to current paths if provided (so it won't be deleted)
  if (titleHeading) {
    currentSourcePaths.add(titleHeading);
    // Add title to map first (if it exists in old map)
    const titleTranslation = existingMap.get(titleHeading);
    if (titleTranslation) {
      updated.set(titleHeading, titleTranslation);
    }
  }

  // Process all sections and subsections recursively with path tracking
  const processSections = (
    sourceSecs: Section[],
    targetSecs: Section[],
    parentPath: string = '', // NEW: Track parent path
    level: number = 0
  ) => {
    sourceSecs.forEach((sourceSection, i) => {
      const sourceHeading = cleanHeading(sourceSection.heading);

      // Build path: either "Section" or "Parent::Child"
      const path = parentPath ? `${parentPath}${PATH_SEPARATOR}${sourceHeading}` : sourceHeading;
      currentSourcePaths.add(path);

      // Find matching target section (same position or by ID)
      const targetSection = targetSecs[i];

      // Add to map if we have a matching target
      if (targetSection) {
        const targetHeading = cleanHeading(targetSection.heading);
        // Store with path-based key
        updated.set(path, targetHeading);

        // Process subsections recursively with current path as parent
        if (sourceSection.subsections.length > 0 && targetSection.subsections.length > 0) {
          processSections(sourceSection.subsections, targetSection.subsections, path, level + 1);
        } else if (sourceSection.subsections.length > 0) {
          // Source has subsections but target doesn't - add subsection paths to tracking
          // (they'll be removed later if truly missing)
          addSourceSubsections(sourceSection.subsections, path);
        }
      }
    });
  };

  // Helper to add all subsection paths to the tracking set
  const addSourceSubsections = (subsections: Section[], parentPath: string) => {
    for (const sub of subsections) {
      const subHeading = cleanHeading(sub.heading);
      const path = `${parentPath}${PATH_SEPARATOR}${subHeading}`;
      currentSourcePaths.add(path);
      if (sub.subsections.length > 0) {
        addSourceSubsections(sub.subsections, path);
      }
    }
  };

  processSections(sourceSections, targetSections);

  // Remove deleted headings from map (paths that existed before but not in current source)
  for (const [sourcePath] of updated) {
    if (!currentSourcePaths.has(sourcePath)) {
      updated.delete(sourcePath);
    }
  }

  return updated;
}

/**
 * Serialize heading map to YAML string for frontmatter
 */
export function serializeHeadingMap(map: HeadingMap, title?: string): string {
  if (map.size === 0 && !title) {
    return '';
  }

  // Build translation object
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- yaml.load is untyped; fields are runtime-checked
  const translation: Record<string, any> = {};

  if (title) {
    translation.title = title;
  }

  if (map.size > 0) {
    const headings: Record<string, string> = {};
    map.forEach((value, key) => {
      headings[key] = value;
    });
    translation.headings = headings;
  }

  return yaml.dump(
    { translation },
    {
      indent: 2,
      lineWidth: -1, // No line wrapping
      noRefs: true,
    }
  );
}

/**
 * Find target section by looking up heading path in map
 * Returns the target heading to search for, or undefined if not in map
 *
 * @param sourceHeading - The source heading text (e.g., "## Applications in Economics")
 * @param headingMap - The heading map
 * @param parentPath - The path of parent sections (e.g., "Vector Spaces::Basic Properties")
 */
export function lookupTargetHeading(
  sourceHeading: string,
  headingMap: HeadingMap,
  parentPath?: string
): string | undefined {
  // Clean the source heading (remove ## markers and MyST roles)
  const clean = MystParser.stripMystRoles(sourceHeading.replace(/^#+\s+/, '').trim());

  // Build full path: either "Section" or "Parent::Child"
  const path = parentPath ? `${parentPath}${PATH_SEPARATOR}${clean}` : clean;

  // Try path-based lookup first (new format)
  const translation = headingMap.get(path);
  if (translation) {
    return translation;
  }

  // Fallback: Try simple heading lookup (for backwards compatibility with old maps)
  const simple = headingMap.get(clean);
  if (simple) {
    return simple;
  }

  // Fallback: Case-insensitive lookup — handles heading case changes
  // (e.g., "Iterables and Iterators" → "Iterables and iterators")
  const pathLower = path.toLowerCase();
  const cleanLower = clean.toLowerCase();
  for (const [key, value] of headingMap) {
    const keyLower = key.toLowerCase();
    if (keyLower === pathLower || keyLower === cleanLower) {
      return value;
    }
  }

  return undefined;
}

/**
 * Cut the top-level `heading-map:` and `translation:` blocks out of frontmatter
 * text, line by line. `at` is the index in `kept` where `translation:` stood,
 * undefined when there was none.
 */
function cutTranslationBlocks(yamlText: string): { kept: string[]; at: number | undefined } {
  const kept: string[] = [];
  let at: number | undefined;
  let inBlock = false;
  for (const line of yamlText.split('\n')) {
    const key = line.match(/^(heading-map|translation):/)?.[1];
    if (key) {
      inBlock = true;
      if (key === 'translation') at = kept.length;
      continue;
    }
    if (inBlock && (/^[ \t]/.test(line) || line.trim() === '')) {
      continue;
    }
    inBlock = false;
    kept.push(line);
  }
  return { kept, at };
}

/**
 * Inject or update translation metadata in frontmatter.
 * Writes new `translation:` format with `title` and `headings` fields.
 * Removes legacy `heading-map:` key if present.
 *
 * Every other line stays as it was written (#90): a yaml.load / yaml.dump round
 * trip types each value and writes the typed form back, so `date: 2026-07-15`
 * became `2026-07-15T00:00:00.000Z`, `1.10` became `1.1`, and comments were
 * lost. The edited text is parsed and compared with the intended frontmatter,
 * and only when they differ is the whole block re-serialised.
 */
export function injectHeadingMap(content: string, headingMap: HeadingMap, title?: string): string {
  // Extract existing frontmatter
  const frontmatterMatch = content.match(/^---\n(.*?)\n---\n(.*)/s);

  if (!frontmatterMatch) {
    // No frontmatter exists - add it
    if (headingMap.size === 0 && !title) {
      return content;
    }

    const mapYaml = serializeHeadingMap(headingMap, title).trim();
    return `---\n${mapYaml}\n---\n\n${content}`;
  }

  const [, existingYaml, bodyContent] = frontmatterMatch;

  try {
    // Parse existing frontmatter
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- yaml.load is untyped; fields are runtime-checked
    const frontmatter = (yaml.load(existingYaml) as any) || {};

    // Remove legacy heading-map key
    delete frontmatter['heading-map'];

    // Build translation object
    if (headingMap.size > 0 || title) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- yaml.load is untyped; fields are runtime-checked
      const translationObj: Record<string, any> = {};
      if (title) {
        translationObj.title = title;
      }
      if (headingMap.size > 0) {
        const headings: Record<string, string> = {};
        headingMap.forEach((value, key) => {
          headings[key] = value;
        });
        translationObj.headings = headings;
      }
      frontmatter.translation = translationObj;
    } else {
      delete frontmatter.translation;
    }

    const { kept, at } = cutTranslationBlocks(existingYaml);
    const mapYaml = serializeHeadingMap(headingMap, title).trimEnd();
    kept.splice(at ?? kept.length, 0, ...(mapYaml ? [mapYaml] : []));
    const edited = kept.join('\n').trimEnd();
    if (parsesTo(edited, frontmatter)) {
      return `---\n${edited}\n---\n${bodyContent}`;
    }

    // Serialize back to YAML
    const newYaml = yaml
      .dump(frontmatter, {
        indent: 2,
        lineWidth: -1,
        noRefs: true,
      })
      .trim();

    return `---\n${newYaml}\n---\n${bodyContent}`;
  } catch (error) {
    // Existing frontmatter has malformed YAML.
    // Strip old heading-map and translation blocks via regex and rebuild.
    if (headingMap.size > 0 || title) {
      try {
        const strippedYaml = cutTranslationBlocks(existingYaml).kept.join('\n').trim();

        const mapYaml = serializeHeadingMap(headingMap, title).trim();

        const newYaml = strippedYaml ? `${strippedYaml}\n${mapYaml}` : mapYaml;
        return `---\n${newYaml}\n---\n${bodyContent}`;
      } catch (fallbackError) {
        console.error('Failed to update frontmatter with translation:', fallbackError);
        return content;
      }
    }
    console.error('Failed to update frontmatter with translation:', error);
    return content;
  }
}

/** Whether YAML text parses, and to exactly `intended`. */
function parsesTo(yamlText: string, intended: unknown): boolean {
  try {
    return isDeepStrictEqual(yaml.load(yamlText), intended);
  } catch {
    return false;
  }
}

/**
 * Build a heading-map from matched source and target sections.
 * Uses position-based matching (same as section-matcher.ts).
 * Handles subsections recursively with path-based keys.
 */
export function buildHeadingMap(
  sourceSections: Section[],
  targetSections: Section[]
): { map: HeadingMap; warnings: string[] } {
  const map: HeadingMap = new Map();
  const warnings: string[] = [];

  const cleanHeading = (heading: string): string => {
    return MystParser.stripMystRoles(heading.replace(/^#+\s+/, '').trim());
  };

  function processLevel(sourceSecs: Section[], targetSecs: Section[], parentPath: string): void {
    const maxLen = Math.max(sourceSecs.length, targetSecs.length);

    for (let i = 0; i < maxLen; i++) {
      const source = i < sourceSecs.length ? sourceSecs[i] : null;
      const target = i < targetSecs.length ? targetSecs[i] : null;

      if (source && target) {
        const sourceText = cleanHeading(source.heading);
        const targetText = cleanHeading(target.heading);
        const key = parentPath ? `${parentPath}${PATH_SEPARATOR}${sourceText}` : sourceText;

        map.set(key, targetText);

        // Recurse into subsections
        if (source.subsections.length > 0 || target.subsections.length > 0) {
          processLevel(source.subsections, target.subsections, key);
        }
      } else if (source && !target) {
        const sourceText = cleanHeading(source.heading);
        warnings.push(
          `SOURCE_ONLY: "${sourceText}" (position ${i + 1}) has no matching target section`
        );
      } else if (!source && target) {
        const targetText = cleanHeading(target.heading);
        warnings.push(
          `TARGET_ONLY: "${targetText}" (position ${i + 1}) has no matching source section`
        );
      }
    }
  }

  processLevel(sourceSections, targetSections, '');
  return { map, warnings };
}
