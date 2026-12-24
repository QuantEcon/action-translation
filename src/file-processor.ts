/**
 * Section-Based File Processor
 *
 * Orchestrates the translation process for a single file using section-based approach.
 *
 * Key operations:
 * 1. Detect section-level changes between old and new English documents
 * 2. Match sections to target document (by position)
 * 3. Translate changed sections (update mode for modified, new mode for added)
 * 4. Reconstruct target document with translated sections
 *
 * This is much simpler than the old block-based approach!
 */

import { MystParser } from './parser.js';
import { DiffDetector } from './diff-detector.js';
import { TranslationService } from './translator.js';
import { Section, Glossary, RebaseCacheData } from './types.js';
import { applyTypography } from './typography.js';
import { restoreHead } from './whole-document.js';
import * as core from '@actions/core';
import {
  extractHeadingMap,
  updateHeadingMap,
  lookupTargetHeading,
  injectHeadingMap,
  buildHeadingMap,
  normalizeHeadingForMatch,
  cleanHeadingText,
  HeadingMap,
  PATH_SEPARATOR,
} from './heading-map.js';

/** A section's heading as written, without its `#` marker. */
function headingText(section: Section): string {
  return section.heading.replace(/^#+\s+/, '').trim();
}

/** Whether two subsection lists have the same shape, at every depth. */
function sameSubsectionStructure(expected: Section[], parsed: Section[]): boolean {
  return (
    expected.length === parsed.length &&
    expected.every((sub, i) => sameSubsectionStructure(sub.subsections, parsed[i].subsections))
  );
}

/** A translated section's text with `heading` in place of its first line, its own heading. */
function withHeading(translated: string, heading: string): string {
  return [heading, ...translated.split('\n').slice(1)].join('\n');
}

export class FileProcessor {
  private parser: MystParser;
  private diffDetector: DiffDetector;
  private translator: TranslationService;
  private debug: boolean;

  constructor(translationService: TranslationService, debug: boolean = false) {
    this.parser = new MystParser();
    this.diffDetector = new DiffDetector(debug);
    this.translator = translationService;
    this.debug = debug;
  }

  private log(message: string): void {
    if (this.debug) {
      core.info(`[FileProcessor] ${message}`);
    }
  }

  /**
   * Process a file using component-based approach
   * Always reconstructs complete document: CONFIG + TITLE + INTRO + SECTIONS
   * This ensures no components get lost during translation updates
   */
  async processSectionBased(
    oldContent: string,
    newContent: string,
    targetContent: string,
    filepath: string,
    sourceLanguage: string,
    targetLanguage: string,
    glossary?: Glossary,
    onSkippedSection?: (heading: string) => void,
    rebaseCache?: RebaseCacheData,
    onDroppedTargetSection?: (heading: string) => void
  ): Promise<string> {
    this.log(`Processing file using component-based approach: ${filepath}`);

    // 1. Parse all documents into components
    const oldSource = await this.parser.parseDocumentComponents(oldContent, filepath);
    const newSource = await this.parser.parseDocumentComponents(newContent, filepath);
    const target = await this.parser.parseDocumentComponents(targetContent, filepath);

    this.log(`Old source: ${oldSource.sections.length} sections`);
    this.log(`New source: ${newSource.sections.length} sections`);
    this.log(`Target: ${target.sections.length} sections`);

    // 2. Extract heading map from target document
    const headingMap = extractHeadingMap(targetContent);
    this.log(`Loaded heading map with ${headingMap.size} entries`);

    // 2b. Parse rebase cache if provided (for skipping redundant Claude calls)
    let cachedParsed: Awaited<ReturnType<typeof this.parser.parseDocumentComponents>> | undefined;
    let oldTargetParsed:
      | Awaited<ReturnType<typeof this.parser.parseDocumentComponents>>
      | undefined;
    let oldTargetSectionById: Map<string, Section> | undefined;
    let cachedSectionById: Map<string, Section> | undefined;
    let cachedHeadingMap: Map<string, string> | undefined;

    if (rebaseCache) {
      try {
        cachedParsed = await this.parser.parseDocumentComponents(
          rebaseCache.previousTranslation,
          filepath
        );
        oldTargetParsed = await this.parser.parseDocumentComponents(
          rebaseCache.oldTargetContent,
          filepath
        );
        oldTargetSectionById = new Map(oldTargetParsed.sections.map((s) => [s.id, s]));
        cachedSectionById = new Map(cachedParsed.sections.map((s) => [s.id, s]));
        cachedHeadingMap = extractHeadingMap(rebaseCache.previousTranslation);
        this.log(
          `Rebase cache loaded: ${cachedParsed.sections.length} cached sections, ${oldTargetParsed.sections.length} old target sections`
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.log(`Rebase cache parse failed — will re-translate: ${msg}`);
        cachedParsed = undefined;
        oldTargetParsed = undefined;
      }
    }

    // 3. Process each component - translate if changed, copy if unchanged

    // CONFIG: Always use new source config (doesn't get translated)
    const resultConfig = newSource.config;

    // PRE-TITLE: Always use new source pre-title content (cross-ref targets, raw blocks - not translated)
    const resultPreTitle = newSource.preTitle;

    // TITLE: Translate if changed, otherwise keep target
    let resultTitle = target.title;
    if (oldSource.title !== newSource.title) {
      this.log(`TITLE changed: "${oldSource.titleText}" -> "${newSource.titleText}"`);

      // Rebase cache: if target title is unchanged since PR creation, reuse cached translation
      if (cachedParsed && oldTargetParsed && oldTargetParsed.title === target.title) {
        resultTitle = cachedParsed.title;
        this.log(`Cache hit for title — skipping Claude call`);
      } else {
        resultTitle = await this.translateChangedPreamblePart(
          'title',
          oldSource.title,
          newSource.title,
          target.title,
          sourceLanguage,
          targetLanguage,
          glossary
        );
        this.log(`Translated title to: "${resultTitle}"`);
      }
    } else {
      this.log(`TITLE unchanged, keeping target: "${target.title}"`);
    }

    // INTRO: Translate if changed, otherwise keep target
    let resultIntro = target.intro;
    if (oldSource.intro !== newSource.intro) {
      this.log(`INTRO changed (${oldSource.intro.length} -> ${newSource.intro.length} chars)`);

      // Rebase cache: if target intro is unchanged since PR creation, reuse cached translation
      if (cachedParsed && oldTargetParsed && oldTargetParsed.intro === target.intro) {
        resultIntro = cachedParsed.intro;
        this.log(`Cache hit for intro — skipping Claude call`);
      } else {
        resultIntro = await this.translateChangedPreamblePart(
          'intro',
          oldSource.intro,
          newSource.intro,
          target.intro,
          sourceLanguage,
          targetLanguage,
          glossary
        );
        this.log(`Translated intro (${resultIntro.length} chars)`);
      }
    } else {
      this.log(`INTRO unchanged, keeping target`);
    }

    // SECTIONS: Detect changes and process each section
    const changes = await this.diffDetector.detectSectionChanges(oldContent, newContent, filepath);
    this.log(`Detected ${changes.length} section-level changes`);

    const resultSections: Section[] = [];
    const includedSourceSections: Section[] = []; // Tracks which source sections map to resultSections (keeps heading-map aligned)
    // Target sections consumed by the loop below. Anything left over is
    // target-only — no source counterpart — and is necessarily absent from the
    // reconstruction, which iterates newSource.sections. That removal is
    // correct when upstream deleted the section, and destructive when a human
    // added it; only a reviewer can tell which, so it must be reported, not
    // inferred from red lines in the diff (#90 defect 2).
    const usedTargetSections = new Set<Section>();

    // Process each section from new source (ensures proper order)
    for (let i = 0; i < newSource.sections.length; i++) {
      const newSection = newSource.sections[i];

      // Find if this section has changes
      const change = changes.find((c) => c.newSection?.id === newSection.id);

      if (!change) {
        // Section unchanged - copy from target
        // Only use position fallback when section counts match (positions are aligned).
        // When counts differ (section added/deleted in source), positions are shifted
        // and fallback would grab the wrong target section.
        const positionHint = newSource.sections.length === target.sections.length ? i : undefined;
        const targetSection = this.findTargetSectionByHeadingMap(
          newSection,
          target.sections,
          headingMap,
          positionHint
        );

        if (targetSection) {
          usedTargetSections.add(targetSection);
          resultSections.push(targetSection);
          includedSourceSections.push(newSection);
          this.log(`Keeping unchanged section: ${newSection.heading}`);
        } else {
          // Section is unchanged in source diff but missing from target.
          // This happens when an earlier translation PR hasn't been merged yet.
          // Skip rather than re-translate: keeps this PR scoped to the actual
          // changes in the source PR. Git's 3-way merge will combine this PR
          // with earlier translation PRs that introduce the missing sections.
          // If the earlier PR is abandoned, `translate forward -f <file>` from
          // the source's default branch recovers the lecture; a resync of this
          // PR would skip the same sections again (#281).
          const headingText = newSection.heading.replace(/^#+\s+/, '');
          this.log(
            `Section "${headingText}" unchanged in source but missing from target — skipping (pending earlier translation PR)`
          );
          onSkippedSection?.(headingText);
        }
        continue;
      }

      // Section has changes - translate based on change type
      if (change.type === 'added') {
        this.log(`Processing ADDED section: ${newSection.heading}`);

        // Rebase cache: for added sections, use heading map from cached translation
        // to find the corresponding cached section (IDs differ across languages)
        if (cachedParsed && cachedHeadingMap) {
          const sourceHeading = MystParser.stripMystRoles(
            newSection.heading.replace(/^#+\s+/, '').trim()
          );
          const translatedHeading = cachedHeadingMap.get(sourceHeading);
          if (translatedHeading) {
            // Exact (pre-normalization semantics) first, then normalized only
            // when unambiguous: reusing the wrong cached section would commit a
            // wrong translation, while a miss merely costs one Claude call.
            const wantedCached = normalizeHeadingForMatch(translatedHeading);
            let cachedSection = cachedParsed.sections.find(
              (s) => cleanHeadingText(s.heading) === translatedHeading
            );
            if (!cachedSection) {
              const normalizedCached = cachedParsed.sections.filter(
                (s) => normalizeHeadingForMatch(s.heading) === wantedCached
              );
              if (normalizedCached.length === 1) {
                cachedSection = normalizedCached[0];
              }
            }
            if (cachedSection) {
              resultSections.push(cachedSection);
              includedSourceSections.push(newSection);
              this.log(
                `Cache hit for added section: ${newSection.heading} → ${cachedSection.heading} — skipping Claude call`
              );
              continue;
            }
          }
        }

        const translatedSection = await this.translateNewSection(
          newSection,
          sourceLanguage,
          targetLanguage,
          glossary
        );
        resultSections.push(translatedSection);
        includedSourceSections.push(newSection);
      } else if (change.type === 'modified') {
        this.log(`Processing MODIFIED section: ${newSection.heading}`);

        // Find matching target section
        const positionHint = newSource.sections.length === target.sections.length ? i : undefined;
        const targetSection = this.findTargetSectionByHeadingMap(
          change.oldSection!,
          target.sections,
          headingMap,
          positionHint
        );

        if (targetSection) {
          usedTargetSections.add(targetSection);
        } else {
          this.log(`Warning: Could not find target for modified section, treating as new`);
          const translatedSection = await this.translateNewSection(
            newSection,
            sourceLanguage,
            targetLanguage,
            glossary
          );
          resultSections.push(translatedSection);
          includedSourceSections.push(newSection);
          continue;
        }

        // Rebase cache: if this section's target content is unchanged since PR creation,
        // the translation inputs are identical — reuse the cached result
        if (oldTargetSectionById && cachedSectionById) {
          const oldTargetMatch = oldTargetSectionById.get(targetSection.id);
          const cachedMatch = cachedSectionById.get(targetSection.id);
          if (oldTargetMatch && cachedMatch) {
            const oldTargetSerialized = this.serializeSection(oldTargetMatch);
            const currentTargetSerialized = this.serializeSection(targetSection);
            if (oldTargetSerialized === currentTargetSerialized) {
              resultSections.push(cachedMatch);
              includedSourceSections.push(newSection);
              this.log(
                `Cache hit for modified section: ${newSection.heading} — skipping Claude call`
              );
              continue;
            }
          }
        }

        // Translate the update
        const oldFullContent = this.serializeSection(change.oldSection!);
        const newFullContent = this.serializeSection(newSection);
        const currentFullContent = this.serializeSection(targetSection);

        const result = await this.translator.translateSection({
          mode: 'update',
          sourceLanguage,
          targetLanguage,
          glossary,
          oldEnglish: oldFullContent,
          newEnglish: newFullContent,
          currentTranslation: currentFullContent,
        });

        if (!result.success) {
          throw new Error(`Translation failed for modified section: ${result.error}`);
        }

        // Parse subsections from translated content and strip them from content
        const { subsections, contentWithoutSubsections } = await this.parseTranslatedSubsections(
          result.translatedSection || '',
          newSection
        );

        if (
          newSection.subsections.length > 0 &&
          !sameSubsectionStructure(newSection.subsections, subsections)
        ) {
          // Always logged, not only in debug: how often a reply comes back like
          // this can then be counted from the run logs.
          core.info(
            `The reply for "${newSection.heading}" does not have the subsections of the source ` +
              `(${newSection.subsections.length} expected, ${subsections.length} returned): keeping ` +
              `the translation of unchanged text and translating the rest one by one`
          );
          resultSections.push(
            await this.recoverSection(
              newSection,
              { old: change.oldSection!, target: targetSection },
              '',
              { headingMap, sourceLanguage, targetLanguage, glossary, onDroppedTargetSection }
            )
          );
          includedSourceSections.push(newSection);
          continue;
        }

        if (newSection.subsections.length === 0 && subsections.length > 0) {
          this.log(
            `Source has no subsections (deletion), using empty array (ignoring ${subsections.length} parsed subsections)`
          );
        }

        resultSections.push({
          ...targetSection,
          // The edition's heading stays, over the newly translated body
          content: contentWithoutSubsections
            ? withHeading(contentWithoutSubsections, targetSection.heading)
            : targetSection.content,
          subsections: newSection.subsections.length === 0 ? [] : subsections,
        });
        includedSourceSections.push(newSection);

        this.log(`Updated section at position ${i}`);
      }
    }

    // 3b. Report target-only sections the reconstruction drops. Every live
    // occurrence to date has been upstream drift (2026-07-22 estate scan:
    // 211 pairs, zero human-authored additions; ifp_egm reclassified), so
    // removal is the correct default — but the removal must be visible to the
    // reviewer who confirms that. Human-added content belongs in target-only
    // files, which sync never touches (see FAQ).
    //
    // Identity tracking alone under-counts on cache paths: the rebase-cache
    // fast path for added sections pushes a section parsed from the cached
    // PR content, never touching target.sections — so an equivalent section
    // already on the target would be reported as removed while its content is
    // in the output. Ids are same-language heading slugs, so an id match in
    // resultSections means the section survives.
    const resultSectionIds = new Set(resultSections.map((s) => s.id));
    for (const targetSection of target.sections) {
      if (!usedTargetSections.has(targetSection) && !resultSectionIds.has(targetSection.id)) {
        const headingText = cleanHeadingText(targetSection.heading);
        this.log(`Removing target-only section (no source counterpart): ${headingText}`);
        onDroppedTargetSection?.(headingText);
      }
    }

    // 4. Update heading map with sections (title tracked separately)
    this.log(`Updating heading map`);

    const resultTitleText = MystParser.stripMystRoles(resultTitle.replace(/^#\s+/, '').trim());

    // Use includedSourceSections (not newSource.sections) so indices stay aligned
    // with resultSections — skipped sections are excluded from both arrays.
    const finalHeadingMap = updateHeadingMap(
      new Map(headingMap),
      includedSourceSections,
      resultSections
    );
    this.log(`Updated heading map to ${finalHeadingMap.size} entries`);

    // 5. Reconstruct complete document from all components
    this.log(`Reconstructing complete document`);
    const reconstructed = this.reconstructFromComponents(
      resultConfig,
      resultPreTitle,
      resultTitle,
      resultIntro,
      resultSections
    );

    // 6. Typeset the body and the heading map together — never the body alone.
    // applyTypography skips frontmatter, so a body-only pass would leave map
    // values plain-spaced while body headings gained non-breaking spaces. Heading
    // lookup is an exact string compare, so that mismatch silently drops unchanged
    // sections and retranslates modified ones from English, discarding human
    // edits. Same pairing as scripts/typography/apply.mjs.
    const typeset = applyTypography(reconstructed, targetLanguage);
    const typesetHeadingMap: HeadingMap = new Map(
      [...finalHeadingMap].map(([source, translated]) => [
        source,
        applyTypography(translated, targetLanguage),
      ])
    );
    const typesetTitleText = applyTypography(resultTitleText, targetLanguage);

    // 7. Inject updated translation metadata (title + headings) into frontmatter
    return injectHeadingMap(typeset, typesetHeadingMap, typesetTitleText);
  }

  /**
   * Helper: Translate a title or intro that changed upstream, routed by
   * emptiness. Update mode needs all three of old English, new English and the
   * current translation, so a part that appears (no old English, or no
   * translation yet) is translated as new, and a part that disappears is
   * written empty with no Claude call (#362).
   */
  private async translateChangedPreamblePart(
    part: 'title' | 'intro',
    oldEnglish: string,
    newEnglish: string,
    currentTranslation: string,
    sourceLanguage: string,
    targetLanguage: string,
    glossary?: Glossary
  ): Promise<string> {
    if (newEnglish.trim() === '') {
      this.log(`${part} removed upstream — writing it empty`);
      return newEnglish;
    }

    const isNew = oldEnglish.trim() === '' || currentTranslation.trim() === '';
    const result = await this.translator.translateSection(
      isNew
        ? { mode: 'new', sourceLanguage, targetLanguage, glossary, englishSection: newEnglish }
        : {
            mode: 'update',
            sourceLanguage,
            targetLanguage,
            glossary,
            oldEnglish,
            newEnglish,
            currentTranslation,
          }
    );

    if (!result.success) {
      throw new Error(`Translation failed for ${part}: ${result.error}`);
    }

    return result.translatedSection || currentTranslation;
  }

  /**
   * A modified section whose reply came back without the source's structure
   * (#90). Nothing in such a reply says which text belongs where, so none of it
   * is used. The section and each subsection under it are settled from the
   * English instead: text that did not change keeps the edition's translation,
   * and text that changed, or is new to the edition, is translated on its own.
   *
   * `known` is the old English of this section and the edition's translation of
   * it; without it the section is new.
   */
  private async recoverSection(
    newSection: Section,
    known: { old: Section; target: Section } | undefined,
    oldParentPath: string,
    context: {
      headingMap: HeadingMap;
      sourceLanguage: string;
      targetLanguage: string;
      glossary?: Glossary;
      onDroppedTargetSection?: (heading: string) => void;
    }
  ): Promise<Section> {
    let own: Section;
    if (known && known.old.content === newSection.content) {
      own = known.target;
    } else {
      const { sourceLanguage, targetLanguage, glossary } = context;
      const what = `${known ? 'modified' : 'new'} section "${newSection.heading}"`;
      const result = await this.translator.translateSection({
        sourceLanguage,
        targetLanguage,
        glossary,
        ...(known
          ? {
              mode: 'update',
              oldEnglish: known.old.content,
              newEnglish: newSection.content,
              currentTranslation: known.target.content,
            }
          : { mode: 'new', englishSection: newSection.content }),
      });
      if (!result.success) {
        throw new Error(`Translation failed for ${what}: ${result.error}`);
      }
      const translated = result.translatedSection || '';
      const title = translated.match(/^#+[ \t]+(\S.*)/)?.[1];
      if (!title) {
        throw new Error(`Translation failed for ${what}: the reply has no heading`);
      }
      // The edition's heading stays unless the English one changed. The level is
      // the source's, whatever the reply or the edition has.
      const sameHeading = known && headingText(known.old) === headingText(newSection);
      const text = sameHeading ? headingText(known.target) : title;
      const heading = `${'#'.repeat(newSection.level)} ${text}`;
      own = {
        ...(known?.target ?? newSection),
        heading,
        content: withHeading(translated, heading),
      };
    }

    const oldPath = [oldParentPath, cleanHeadingText((known?.old ?? newSection).heading)]
      .filter(Boolean)
      .join(PATH_SEPARATOR);
    const oldOf = this.matchOldSubsections(known?.old.subsections ?? [], newSection.subsections);
    const targetSubs = known?.target.subsections ?? [];
    const targetOf = this.pairSubsections(
      known?.old.subsections ?? [],
      targetSubs,
      context.headingMap,
      oldPath
    );
    const subsections: Section[] = [];
    for (const newSub of newSection.subsections) {
      const old = oldOf.get(newSub);
      const target = old && targetOf.get(old);
      subsections.push(
        await this.recoverSection(newSub, old && target && { old, target }, oldPath, context)
      );
    }

    // A subsection that only the edition has is dropped, and the PR names it.
    const paired = new Set(targetOf.values());
    const written = new Set(subsections.map(headingText));
    for (const targetSub of targetSubs) {
      if (!paired.has(targetSub) && !written.has(headingText(targetSub))) {
        context.onDroppedTargetSection?.(cleanHeadingText(targetSub.heading));
      }
    }

    return { ...own, subsections };
  }

  /**
   * Which old English subsection each new one was. The same text is the surest
   * sign, then the same heading; an id is only a hint, since headings that differ
   * in their symbols alone (`$\beta > 1$`, `$\beta < 1$`) share one.
   */
  private matchOldSubsections(oldSubs: Section[], newSubs: Section[]): Map<Section, Section> {
    const oldOf = new Map<Section, Section>();
    const unclaimed = new Set(oldSubs);
    for (const key of [(s: Section) => s.content, headingText, (s: Section) => s.id]) {
      for (const newSub of newSubs) {
        if (oldOf.has(newSub)) continue;
        const oldSub = [...unclaimed].find((other) => key(other) === key(newSub));
        if (!oldSub) continue;
        oldOf.set(newSub, oldSub);
        unclaimed.delete(oldSub);
      }
    }
    return oldOf;
  }

  /**
   * Which of the edition's subsections translates which old English one. The
   * heading map and the ids come first. Position only fills the gaps, when both
   * sides hold the same number and the subsection standing there is not paired
   * already. It also settles subsections that share a heading: they have one
   * key in the map between them, holding the last one's translation.
   */
  private pairSubsections(
    oldSubs: Section[],
    targetSubs: Section[],
    headingMap: HeadingMap,
    parentPath: string
  ): Map<Section, Section> {
    const targetOf = new Map<Section, Section>();
    let free = targetSubs;
    const pair = (oldSub: Section, targetSub: Section): void => {
      targetOf.set(oldSub, targetSub);
      free = free.filter((other) => other !== targetSub);
    };

    const keys = oldSubs.map((oldSub) => cleanHeadingText(oldSub.heading));
    oldSubs.forEach((oldSub, i) => {
      if (keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i])) return;
      const found = this.findTargetSectionByHeadingMap(
        oldSub,
        free,
        headingMap,
        undefined,
        parentPath
      );
      if (found) pair(oldSub, found);
    });

    if (oldSubs.length === targetSubs.length) {
      oldSubs.forEach((oldSub, i) => {
        if (!targetOf.has(oldSub) && free.includes(targetSubs[i])) pair(oldSub, targetSubs[i]);
      });
    }

    return targetOf;
  }

  /**
   * Helper: Translate a new section
   */
  private async translateNewSection(
    section: Section,
    sourceLanguage: string,
    targetLanguage: string,
    glossary?: Glossary
  ): Promise<Section> {
    const fullSectionContent = this.serializeSection(section);

    const result = await this.translator.translateSection({
      mode: 'new',
      sourceLanguage,
      targetLanguage,
      glossary,
      englishSection: fullSectionContent,
    });

    if (!result.success) {
      throw new Error(`Translation failed for new section: ${result.error}`);
    }

    const translatedLines = (result.translatedSection || '').split('\n');
    const translatedHeading = translatedLines[0] || '';

    const { subsections, contentWithoutSubsections } = await this.parseTranslatedSubsections(
      result.translatedSection || '',
      section
    );

    return {
      heading: translatedHeading,
      level: section.level,
      id: section.id,
      content: contentWithoutSubsections || '',
      startLine: 0,
      endLine: 0,
      subsections: subsections,
    };
  }

  /**
   * Reconstruct document from components: CONFIG + TITLE + INTRO + SECTIONS
   * This ensures we always produce a complete, valid document
   */
  private reconstructFromComponents(
    config: string,
    preTitle: string,
    title: string,
    intro: string,
    sections: Section[]
  ): string {
    const parts: string[] = [];

    // 1. CONFIG (frontmatter)
    if (config) {
      parts.push(config);
      parts.push(''); // Empty line after frontmatter
    }

    // 2. PRE-TITLE (cross-ref targets, raw blocks before title)
    if (preTitle) {
      parts.push(preTitle);
      parts.push(''); // Empty line after pre-title content
    }

    // 3. TITLE
    parts.push(title);
    parts.push(''); // Empty line after title

    // 4. INTRO (can be empty)
    if (intro) {
      parts.push(intro);
      parts.push(''); // Empty line after intro
    }

    // 5. SECTIONS (can be empty array) - includes subsections
    for (const section of sections) {
      // Use serializeSection to include subsections
      parts.push(this.serializeSection(section));
      parts.push(''); // Empty line between sections
    }

    const joined = parts.join('\n').trim() + '\n';

    // Post-process: remove blank lines between MyST target labels and headings.
    // Target labels like (some_id)= must be directly above their heading with no
    // intervening blank line, otherwise MyST won't attach the target to the heading.
    return joined.replace(/(\([a-zA-Z0-9_.:-]+\)=)\n\n(#+\s)/g, '$1\n$2');
  }

  /**
   * Update a translation whole, from the current source and the existing
   * translation (the RESYNC prompt `translate forward` uses). For a document
   * the section-based update cannot split because it has no `# title`, such
   * as an included fragment (`_admonition/gpu.md`). No heading map is built:
   * it is keyed by the title and its sections, and a fragment gets no front
   * matter, which an `{include}` would render as text.
   */
  async processWholeFile(
    newContent: string,
    targetContent: string,
    filepath: string,
    sourceLanguage: string,
    targetLanguage: string,
    glossary?: Glossary
  ): Promise<string> {
    this.log(`Processing whole file (no title): ${filepath}`);

    const result = await this.translator.translateDocumentResync({
      sourceLanguage,
      targetLanguage,
      glossary,
      sourceContent: newContent,
      targetContent,
    });

    if (!result.success || !result.translatedSection) {
      throw new Error(
        `Whole-file update failed: ${result.error ?? 'the response carried no text'}`
      );
    }

    let text = applyTypography(result.translatedSection, targetLanguage);
    // No head region to restore: `restoreHead` keys on the title. The write
    // check every sync path runs after this (`checkWrittenDocument`, #288)
    // still fails a file whose front matter the model dropped or changed. A
    // front-matter fence the model invented, when neither file has front
    // matter, is dropped, as `translate forward` drops one: an `{include}`
    // would render it as text.
    if (!newContent.startsWith('---') && !targetContent.startsWith('---')) {
      const lines = text.split('\n');
      if (/^---[ \t]*\r?$/.test(lines[0] ?? '')) {
        // A block with keys cannot be told from the body by its fences alone:
        // fail the file rather than guess where it ends.
        if (/^[A-Za-z_][\w-]*:(\s|$)/.test(lines[1] ?? '')) {
          throw new Error(
            `Whole-file update failed: ${filepath}: the response begins with front matter that ` +
              'neither the source nor the edition has'
          );
        }
        const drop = /^---[ \t]*\r?$/.test(lines[1] ?? '') ? 2 : 1;
        text = lines.slice(drop).join('\n').replace(/^\n+/, '');
      }
    }
    // The response is trimmed; the file ends with a newline, as on every
    // other write path (#116).
    return text.endsWith('\n') ? text : `${text}\n`;
  }

  /**
   * Process a full document (for new files)
   */
  async processFull(
    content: string,
    filepath: string,
    sourceLanguage: string,
    targetLanguage: string,
    glossary?: Glossary
  ): Promise<string> {
    this.log(`Processing full document: ${filepath}`);

    const result = await this.translator.translateFullDocument({
      sourceLanguage,
      targetLanguage,
      glossary,
      content,
    });

    if (!result.success) {
      throw new Error(`Full translation failed: ${result.error}`);
    }

    // Apply deterministic typography before anything derives from the text, so the
    // heading map is built from the same strings that land in the body.
    const typeset = applyTypography(result.translatedSection || '', targetLanguage);

    // The head region is the source's, byte for byte, as in UPDATE mode, which
    // takes CONFIG and PRE-TITLE from the new source: the front matter and the
    // pre-title lines above the H1 (#326). A draw that dropped `jupytext` and
    // `kernelspec` would otherwise publish a page with every code cell missing.
    const head = restoreHead(typeset, content);
    if (head?.replaced) {
      core.info(
        `${filepath}: kept the source's front matter and pre-title in place of the model's ` +
          `lines above the title (#326)`
      );
    }
    const translatedContent = head ? head.text : typeset;

    // Build heading-map from source and translated sections.
    // Wrapped in try/catch so a malformed translation (e.g. missing # title)
    // doesn't fail the entire sync — we fall back to the raw translated content.
    try {
      const sourceParsed = await this.parser.parseDocumentComponents(content, filepath);
      const translatedParsed = await this.parser.parseDocumentComponents(
        translatedContent,
        filepath
      );

      const { map: headingMap } = buildHeadingMap(sourceParsed.sections, translatedParsed.sections);

      const translatedTitle = translatedParsed.titleText || '';

      // Inject heading-map into translated content
      if (headingMap.size > 0 || translatedTitle) {
        this.log(
          `Injecting heading-map with ${headingMap.size} entries and title "${translatedTitle}"`
        );
        return injectHeadingMap(translatedContent, headingMap, translatedTitle);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      core.warning(
        `Failed to build heading-map for ${filepath}: ${msg}. Returning translated content without heading-map.`
      );
    }

    return translatedContent;
  }

  /**
   * Parse translated content to extract subsections and strip them from parent content
   * This ensures subsections are properly populated in the heading-map and not duplicated
   * Returns both the subsections and the content without subsections
   */
  private async parseTranslatedSubsections(
    translatedContent: string,
    _sourceSection: Section
  ): Promise<{ subsections: Section[]; contentWithoutSubsections: string }> {
    try {
      // Wrap in minimal MyST document for parsing
      const wrappedContent = `---
jupytext:
  text_representation:
    extension: .md
    format_name: myst
---

${translatedContent}`;

      const parsed = await this.parser.parseSections(wrappedContent, 'temp.md');

      // Extract subsections from the first section
      if (parsed.sections.length > 0 && parsed.sections[0].subsections.length > 0) {
        const section = parsed.sections[0];
        this.log(`Extracted ${section.subsections.length} subsections from translated content`);

        // Calculate wrapper length by counting lines up to and including the closing ---
        // This handles variable-length YAML headers correctly
        const wrapperLines = wrappedContent.split('\n');
        let wrapperLineCount = 0;
        let foundClosingFence = false;

        for (let i = 0; i < wrapperLines.length; i++) {
          wrapperLineCount++;
          if (i > 0 && wrapperLines[i] === '---') {
            // Found closing fence, count one more line for the empty line after
            wrapperLineCount++;
            foundClosingFence = true;
            break;
          }
        }

        if (!foundClosingFence) {
          this.log('Warning: Could not find closing YAML fence in wrapper');
          return { subsections: [], contentWithoutSubsections: translatedContent };
        }

        // Convert parser's 1-indexed line number to position in original content
        // Parser line numbers are 1-indexed, array indices are 0-indexed
        const firstSubsectionLine1Indexed = section.subsections[0].startLine;
        const firstSubsectionLine0Indexed = firstSubsectionLine1Indexed - 1;
        const positionInOriginalContent = firstSubsectionLine0Indexed - wrapperLineCount;

        // Extract content before first subsection
        const lines = translatedContent.split('\n');
        const contentLines = lines.slice(0, positionInOriginalContent);
        const contentWithoutSubsections = contentLines.join('\n').trim();

        return {
          subsections: section.subsections,
          contentWithoutSubsections,
        };
      }
    } catch (error) {
      this.log(`Warning: Failed to parse subsections from translated content: ${error}`);
    }

    return {
      subsections: [],
      contentWithoutSubsections: translatedContent,
    };
  }

  /**
   * Find target section using heading map (preferred) or ID fallback
   * Returns the actual section object or undefined if not found
   */
  private findTargetSectionByHeadingMap(
    sourceSection: Section,
    targetSections: Section[],
    headingMap: HeadingMap,
    positionHint?: number, // Optional position for fallback matching
    parentPath: string = '' // Heading-map path of the parent; empty for a top-level section
  ): Section | undefined {
    this.log(
      `Finding target for source section: "${sourceSection.heading}" (id: ${sourceSection.id})`
    );

    // Strategy 1: Use heading map to find translated heading
    const translatedHeading = lookupTargetHeading(sourceSection.heading, headingMap, parentPath);
    if (translatedHeading) {
      this.log(`  Strategy 1: Looking for translated heading: "${translatedHeading}"`);

      // Exact match first: raw-distinct headings that normalization would
      // conflate (duplicated display text under different roles, NBSP-vs-plain
      // pairs) keep their old, correct pairing.
      for (const targetSection of targetSections) {
        const cleanTargetHeading = targetSection.heading.replace(/^#+\s+/, '').trim();
        if (cleanTargetHeading === translatedHeading) {
          this.log(`  ✓ Found by heading map (exact): "${translatedHeading}"`);
          return targetSection;
        }
      }

      // Normalized match second: the map value is role-stripped and may be
      // typeset with non-breaking spaces the role-masked body heading can never
      // carry. Only accepted when unambiguous — matching the wrong section
      // overwrites a different section's translation, which is strictly worse
      // than falling through to the ID/position strategies.
      const wantedHeading = normalizeHeadingForMatch(translatedHeading);
      const normalizedMatches = targetSections.filter(
        (t) => normalizeHeadingForMatch(t.heading) === wantedHeading
      );
      if (normalizedMatches.length === 1) {
        this.log(`  ✓ Found by heading map (normalized): "${translatedHeading}"`);
        return normalizedMatches[0];
      }
      if (normalizedMatches.length > 1) {
        this.log(
          `  ✗ ${normalizedMatches.length} sections normalize to "${wantedHeading}" — ambiguous, falling through`
        );
      } else {
        this.log(`  ✗ Not found by heading map`);
      }
    } else {
      this.log(
        `  Strategy 1: No heading map entry for "${sourceSection.heading.replace(/^#+\s+/, '').trim()}"`
      );
    }

    // Strategy 2: Fall back to ID-based matching
    this.log(`  Strategy 2: Looking for ID: "${sourceSection.id}"`);
    for (const targetSection of targetSections) {
      if (targetSection.id === sourceSection.id) {
        this.log(`  ✓ Found by ID: ${sourceSection.id}`);
        return targetSection;
      }
    }
    this.log(`  ✗ Not found by ID`);

    // Log target section IDs for debugging
    if (targetSections.length <= 10) {
      this.log(`  Available target IDs: ${targetSections.map((s) => s.id).join(', ')}`);
    }

    // Strategy 3: Fall back to position-based matching when heading map and ID both fail.
    // This handles initial translations (empty heading-map) AND cases where
    // heading text changed (e.g., case changes) and translated IDs don't match.
    if (positionHint !== undefined) {
      if (positionHint >= 0 && positionHint < targetSections.length) {
        this.log(`  Strategy 3: Using position-based fallback`);
        this.log(`  ✓ Found by position: index ${positionHint}`);
        return targetSections[positionHint];
      }
      this.log(
        `  ✗ Position ${positionHint} out of bounds (target has ${targetSections.length} sections)`
      );
    }

    return undefined;
  }

  /**
   * Serialize a section with all its subsections into markdown text
   * This ensures subsections are included when translating
   */
  private serializeSection(section: Section): string {
    const parts: string[] = [];

    // Add section content (heading and direct content)
    parts.push(section.content);

    // Add subsections recursively if present
    for (const subsection of section.subsections) {
      parts.push(''); // Empty line before subsection
      // Recursively serialize subsection to handle nested subsections
      parts.push(this.serializeSection(subsection));
    }

    return parts.join('\n');
  }
}
