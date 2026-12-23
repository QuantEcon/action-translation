import {
  cleanHeadingText,
  extractHeadingMap,
  extractTranslationTitle,
  updateHeadingMap,
  serializeHeadingMap,
  lookupTargetHeading,
  injectHeadingMap,
  normalizeHeadingForMatch,
} from '../heading-map.js';
import { Section } from '../types.js';

describe('Heading Map System', () => {
  describe('extractHeadingMap', () => {
    it('should extract heading map from frontmatter', () => {
      const content = `---
title: Test
heading-map:
  Introduction: 简介
  Overview: 概述
  Key Concepts: 关键概念
---

Content here`;

      const map = extractHeadingMap(content);

      expect(map.size).toBe(3);
      expect(map.get('Introduction')).toBe('简介');
      expect(map.get('Overview')).toBe('概述');
      expect(map.get('Key Concepts')).toBe('关键概念');
    });

    it('should return empty map when no frontmatter', () => {
      const content = `## Introduction

Some content`;

      const map = extractHeadingMap(content);

      expect(map.size).toBe(0);
    });

    it('should return empty map when no heading-map in frontmatter', () => {
      const content = `---
title: Test
author: Someone
---

Content`;

      const map = extractHeadingMap(content);

      expect(map.size).toBe(0);
    });

    it('should handle empty heading-map', () => {
      const content = `---
title: Test
heading-map: {}
---

Content`;

      const map = extractHeadingMap(content);

      expect(map.size).toBe(0);
    });

    it('should handle heading-map with subsections', () => {
      const content = `---
heading-map:
  Introduction: 简介
  Setup: 设置
  Basic Usage: 基本用法
  Advanced Topics: 高级主题
  Configuration: 配置
---

Content`;

      const map = extractHeadingMap(content);

      expect(map.size).toBe(5);
      expect(map.get('Advanced Topics')).toBe('高级主题');
    });
  });

  describe('legacy heading-map deprecation warning (#53)', () => {
    // The warning fires once per process, so these tests need a fresh module
    // instance — isolateModules gives each one its own warned-flag.
    const LEGACY = `---\nheading-map:\n  Introduction: 简介\n---\n\nContent`;
    const CURRENT = `---\ntranslation:\n  headings:\n    Introduction: 简介\n---\n\nContent`;

    let warnSpy: jest.SpyInstance;
    beforeEach(() => {
      warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      warnSpy.mockRestore();
    });

    function freshExtract(): typeof extractHeadingMap {
      let fn: typeof extractHeadingMap | undefined;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires -- fresh module instance for the once-per-process flag
        fn = require('../heading-map.js').extractHeadingMap;
      });
      return fn!;
    }

    it('warns once per process when reading the legacy format', () => {
      const extract = freshExtract();
      extract(LEGACY);
      extract(LEGACY); // second read must not warn again

      const deprecations = warnSpy.mock.calls.filter((c) =>
        String(c[0]).includes('translate headingmap')
      );
      expect(deprecations).toHaveLength(1);
      expect(String(deprecations[0][0])).toContain('#53');
    });

    it('still reads the legacy map correctly while warning', () => {
      const map = freshExtract()(LEGACY);
      expect(map.get('Introduction')).toBe('简介');
    });

    it('does not warn on the current translation: format', () => {
      freshExtract()(CURRENT);
      expect(
        warnSpy.mock.calls.filter((c) => String(c[0]).includes('translate headingmap'))
      ).toHaveLength(0);
    });
  });

  describe('updateHeadingMap', () => {
    const createSection = (heading: string, subsections: Section[] = []): Section => ({
      heading,
      level: heading.startsWith('###') ? 3 : 2,
      id: heading
        .replace(/^#+\s+/, '')
        .toLowerCase()
        .replace(/\s+/g, '-'),
      content: 'Test content',
      subsections,
      startLine: 1,
      endLine: 10,
    });

    it('should add new mappings for new sections', () => {
      const existingMap = new Map<string, string>();
      const sourceSections = [createSection('## Introduction'), createSection('## Overview')];
      const targetSections = [createSection('## 简介'), createSection('## 概述')];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.size).toBe(2);
      expect(updated.get('Introduction')).toBe('简介');
      expect(updated.get('Overview')).toBe('概述');
    });

    it('should preserve existing mappings', () => {
      const existingMap = new Map([
        ['Introduction', '简介'],
        ['Overview', '概述'],
      ]);
      const sourceSections = [
        createSection('## Introduction'),
        createSection('## Overview'),
        createSection('## New Section'),
      ];
      const targetSections = [
        createSection('## 简介'),
        createSection('## 概述'),
        createSection('## 新章节'),
      ];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.size).toBe(3);
      expect(updated.get('Introduction')).toBe('简介');
      expect(updated.get('Overview')).toBe('概述');
      expect(updated.get('New Section')).toBe('新章节');
    });

    it('should remove deleted sections from map', () => {
      const existingMap = new Map([
        ['Introduction', '简介'],
        ['Overview', '概述'],
        ['Old Section', '旧章节'],
      ]);
      const sourceSections = [createSection('## Introduction'), createSection('## Overview')];
      const targetSections = [createSection('## 简介'), createSection('## 概述')];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.size).toBe(2);
      expect(updated.has('Old Section')).toBe(false);
      expect(updated.get('Introduction')).toBe('简介');
      expect(updated.get('Overview')).toBe('概述');
    });

    it('should handle subsections', () => {
      const existingMap = new Map<string, string>();
      const sourceSections = [
        createSection('## Introduction', [createSection('### Setup'), createSection('### Usage')]),
      ];
      const targetSections = [
        createSection('## 简介', [createSection('### 设置'), createSection('### 用法')]),
      ];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.size).toBe(3);
      expect(updated.get('Introduction')).toBe('简介');
      // Subsections use path-based keys
      expect(updated.get('Introduction::Setup')).toBe('设置');
      expect(updated.get('Introduction::Usage')).toBe('用法');
    });

    it('should match by position when adding new sections', () => {
      const existingMap = new Map<string, string>();
      const sourceSections = [
        createSection('## First'),
        createSection('## Second'),
        createSection('## Third'),
      ];
      const targetSections = [
        createSection('## 第一'),
        createSection('## 第二'),
        createSection('## 第三'),
      ];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.get('First')).toBe('第一');
      expect(updated.get('Second')).toBe('第二');
      expect(updated.get('Third')).toBe('第三');
    });

    it('should handle mismatched section counts gracefully', () => {
      const existingMap = new Map<string, string>();
      const sourceSections = [
        createSection('## First'),
        createSection('## Second'),
        createSection('## Third'),
      ];
      const targetSections = [createSection('## 第一'), createSection('## 第二')];

      const updated = updateHeadingMap(existingMap, sourceSections, targetSections);

      expect(updated.size).toBe(2);
      expect(updated.get('First')).toBe('第一');
      expect(updated.get('Second')).toBe('第二');
      expect(updated.has('Third')).toBe(false);
    });

    it('should preserve title in heading-map when provided', () => {
      const existingMap = new Map([
        ['Introduction to Economics', '经济学导论'],
        ['Supply and Demand', '供给与需求'],
        ['Economic Models', '经济模型'],
      ]);
      const sourceSections = [
        createSection('## Supply and Demand'),
        createSection('## Economic Models'),
      ];
      const targetSections = [createSection('## 供给与需求'), createSection('## 经济模型')];
      const titleHeading = 'Comprehensive Introduction to Economic Principles';

      // Without title parameter, title would be deleted
      const updatedWithoutTitle = updateHeadingMap(existingMap, sourceSections, targetSections);
      expect(updatedWithoutTitle.has('Introduction to Economics')).toBe(false);
      expect(updatedWithoutTitle.has('Comprehensive Introduction to Economic Principles')).toBe(
        false
      );

      // With title parameter, title should be preserved
      existingMap.set(titleHeading, '经济学原理综合导论');
      const updatedWithTitle = updateHeadingMap(
        existingMap,
        sourceSections,
        targetSections,
        titleHeading
      );

      expect(updatedWithTitle.size).toBe(3);
      expect(updatedWithTitle.get('Comprehensive Introduction to Economic Principles')).toBe(
        '经济学原理综合导论'
      );
      expect(updatedWithTitle.get('Supply and Demand')).toBe('供给与需求');
      expect(updatedWithTitle.get('Economic Models')).toBe('经济模型');
      expect(updatedWithTitle.has('Introduction to Economics')).toBe(false); // Old title removed
    });

    it('should handle title changes correctly', () => {
      const existingMap = new Map([
        ['Old Title', '旧标题'],
        ['Section One', '第一节'],
      ]);
      const sourceSections = [createSection('## Section One')];
      const targetSections = [createSection('## 第一节')];
      const newTitle = 'New Title';

      existingMap.set(newTitle, '新标题');
      const updated = updateHeadingMap(existingMap, sourceSections, targetSections, newTitle);

      expect(updated.size).toBe(2);
      expect(updated.get('New Title')).toBe('新标题');
      expect(updated.get('Section One')).toBe('第一节');
      expect(updated.has('Old Title')).toBe(false); // Old title removed
    });
  });

  describe('serializeHeadingMap', () => {
    it('should serialize map to YAML format', () => {
      const map = new Map([
        ['Introduction', '简介'],
        ['Overview', '概述'],
      ]);

      const yaml = serializeHeadingMap(map);

      expect(yaml).toContain('Introduction: 简介');
      expect(yaml).toContain('Overview: 概述');
    });

    it('should return empty string for empty map', () => {
      const map = new Map<string, string>();

      const yaml = serializeHeadingMap(map);

      expect(yaml).toBe('');
    });

    it('should handle special characters in headings', () => {
      const map = new Map([
        ['Section: Advanced', '章节：高级'],
        ['Q&A', '问答'],
      ]);

      const yaml = serializeHeadingMap(map);

      expect(yaml).toContain('Section: Advanced');
      expect(yaml).toContain('章节：高级');
      expect(yaml).toContain('Q&A');
      expect(yaml).toContain('问答');
    });
  });

  describe('lookupTargetHeading', () => {
    it('should find exact match in map', () => {
      const map = new Map([
        ['Introduction', '简介'],
        ['Overview', '概述'],
      ]);

      const result = lookupTargetHeading('Introduction', map);

      expect(result).toBe('简介');
    });

    it('should return undefined for missing heading', () => {
      const map = new Map([['Introduction', '简介']]);

      const result = lookupTargetHeading('Overview', map);

      expect(result).toBeUndefined();
    });

    it('should handle headings with ## markers', () => {
      const map = new Map([['Introduction', '简介']]);

      const result = lookupTargetHeading('## Introduction', map);

      expect(result).toBe('简介');
    });

    it('should handle headings with ### markers', () => {
      const map = new Map([['Setup', '设置']]);

      const result = lookupTargetHeading('### Setup', map);

      expect(result).toBe('设置');
    });

    it('should handle whitespace variations', () => {
      const map = new Map([['Introduction', '简介']]);

      const result = lookupTargetHeading('##  Introduction  ', map);

      expect(result).toBe('简介');
    });

    it('should return undefined for empty map', () => {
      const map = new Map<string, string>();

      const result = lookupTargetHeading('Introduction', map);

      expect(result).toBeUndefined();
    });

    it('should find match with different case (case-insensitive fallback)', () => {
      const map = new Map([
        ['Iterables and Iterators', '可迭代对象和迭代器'],
        ['Overview', '概述'],
      ]);

      // Source heading changed case: "Iterators" → "iterators"
      const result = lookupTargetHeading('## Iterables and iterators', map);

      expect(result).toBe('可迭代对象和迭代器');
    });

    it('should prefer exact match over case-insensitive match', () => {
      const map = new Map([
        ['Setup', '设置-exact'],
        ['setup', '设置-lower'],
      ]);

      const result = lookupTargetHeading('## Setup', map);

      expect(result).toBe('设置-exact');
    });

    it('should find case-insensitive match with path-based keys', () => {
      const map = new Map([['Vector Spaces::Basic Properties', '向量空间::基本性质']]);

      const result = lookupTargetHeading('### Basic properties', map, 'Vector spaces');

      expect(result).toBe('向量空间::基本性质');
    });
  });

  describe('injectHeadingMap', () => {
    it('should add translation metadata to existing frontmatter', () => {
      const content = `---
title: Test
author: Someone
---

## Introduction

Content here`;

      const map = new Map([
        ['Introduction', '简介'],
        ['Overview', '概述'],
      ]);

      const result = injectHeadingMap(content, map);

      expect(result).toContain('title: Test');
      expect(result).toContain('author: Someone');
      expect(result).toContain('translation:');
      expect(result).toContain('headings:');
      expect(result).toContain('Introduction: 简介');
      expect(result).toContain('Overview: 概述');
      expect(result).toContain('## Introduction');
      expect(result).toContain('Content here');
    });

    it('should replace existing heading-map', () => {
      const content = `---
title: Test
heading-map:
  Old: 旧的
---

Content`;

      const map = new Map([['New', '新的']]);

      const result = injectHeadingMap(content, map);

      expect(result).not.toContain('Old: 旧的');
      expect(result).toContain('New: 新的');
    });

    it('should create frontmatter if none exists', () => {
      const content = `## Introduction

Content here`;

      const map = new Map([['Introduction', '简介']]);

      const result = injectHeadingMap(content, map);

      expect(result).toContain('---');
      expect(result).toContain('translation:');
      expect(result).toContain('headings:');
      expect(result).toContain('Introduction: 简介');
      expect(result).toContain('## Introduction');
    });

    it('should handle empty map by removing heading-map', () => {
      const content = `---
title: Test
heading-map:
  Something: 某事
---

Content`;

      const map = new Map<string, string>();

      const result = injectHeadingMap(content, map);

      expect(result).toContain('title: Test');
      expect(result).not.toContain('heading-map:');
      expect(result).not.toContain('Something: 某事');
    });

    it('should preserve content order', () => {
      const content = `---
kernelspec:
  display_name: Python 3
title: Test Document
---

Preamble content

## Section 1

Content 1

## Section 2

Content 2`;

      const map = new Map([
        ['Section 1', '章节 1'],
        ['Section 2', '章节 2'],
      ]);

      const result = injectHeadingMap(content, map);

      expect(result.indexOf('kernelspec:')).toBeLessThan(result.indexOf('title:'));
      expect(result.indexOf('title:')).toBeLessThan(result.indexOf('translation:'));
      expect(result.indexOf('translation:')).toBeLessThan(result.indexOf('Preamble content'));
      expect(result.indexOf('Preamble content')).toBeLessThan(result.indexOf('## Section 1'));
    });

    it('should handle complex nested frontmatter', () => {
      const content = `---
kernelspec:
  display_name: Python 3
  language: python
  name: python3
jupytext:
  text_representation:
    extension: .md
    format_name: myst
---

Content`;

      const map = new Map([['Introduction', '简介']]);

      const result = injectHeadingMap(content, map);

      expect(result).toContain('kernelspec:');
      expect(result).toContain('display_name: Python 3');
      expect(result).toContain('jupytext:');
      expect(result).toContain('translation:');
      expect(result).toContain('headings:');
      expect(result).toContain('Introduction: 简介');
    });

    // #90 defect 5: a yaml.load / yaml.dump round trip types every value and
    // writes the typed form back, so a lecture's own frontmatter changed on its
    // next sync.
    describe('leaves the rest of the frontmatter as it was written (#90)', () => {
      const MAP = new Map([['Overview', '概述']]);
      const BLOCK = 'translation:\n  title: 标题\n  headings:\n    Overview: 概述';
      const doc = (yamlText: string) => `---\n${yamlText}\n---\n\n# 标题\n\n## 概述\n`;
      const inject = (yamlText: string) => injectHeadingMap(doc(yamlText), MAP, '标题');

      it.each([
        ['a date', 'date: 2026-07-15'],
        ['a decimal with a trailing zero', 'version: 1.10'],
        ['an octal-looking number', 'code: 0o17'],
        ['a hexadecimal number', 'mask: 0xFF'],
        ['an exponent', 'tol: 1e-06'],
        ['a tilde', 'orphan: ~'],
        ['single and double quotes', `a: 'x'\nb: "y"`],
        [
          'a comment',
          '# build settings\njupytext:\n  text_representation: # myst\n    extension: .md',
        ],
        ['a list at zero indent', 'tags:\n- a\n- b'],
        ['a flow list', 'tags: [a, b]'],
        ['a folded scalar', 'note: >-\n  one\n  two'],
        ['a block scalar holding the key', 'note: |\n  translation:\n    title: x'],
      ])('%s', (_what, yamlText) => {
        expect(inject(yamlText)).toBe(doc(`${yamlText}\n${BLOCK}`));
      });

      it('replaces the block where it stands, and is stable on a second pass', () => {
        const before = 'date: 2026-07-15\ntranslation:\n  title: 旧\n  headings:\n    Old: 旧';
        const after = 'kernelspec:\n  name: python3 # default';
        const once = inject(`${before}\n${after}`);
        expect(once).toBe(doc(`date: 2026-07-15\n${BLOCK}\n${after}`));
        expect(injectHeadingMap(once, MAP, '标题')).toBe(once);
      });

      it('replaces a legacy heading-map with a translation block at the end', () => {
        expect(inject('heading-map:\n  Old: 旧\nversion: 1.10')).toBe(
          doc(`version: 1.10\n${BLOCK}`)
        );
      });

      it('removes both blocks for an empty map and no title', () => {
        const yamlText = 'version: 1.10\nheading-map:\n  Old: 旧\ntranslation:\n  title: 旧';
        expect(injectHeadingMap(doc(yamlText), new Map())).toBe(doc('version: 1.10'));
      });

      // Text the line-based edit cannot place: the result is checked by
      // parsing it, and anything that does not match goes through yaml.dump.
      it.each([
        ['a flow-style document', '{title: Test, translation: {title: 旧}}'],
        ['a quoted key', 'title: Test\n"translation":\n  title: 旧'],
        ['a comment at column 0 inside the block', 'title: Test\ntranslation:\n# c\n  title: 旧'],
      ])('still writes the right frontmatter for %s', (_what, yamlText) => {
        expect(inject(yamlText)).toBe(doc(`title: Test\n${BLOCK}`));
      });

      // Here the edited text parses, with the old entry left under `jupytext`:
      // only the comparison with the intended frontmatter refuses it.
      it('does not leave an old entry under the key above when the edit still parses', () => {
        expect(inject('jupytext:\n  a: 1.10\nheading-map:\n# note\n  Old: 旧')).toBe(
          doc(`jupytext:\n  a: 1.1\n${BLOCK}`)
        );
      });
    });
  });

  describe('Integration: Full workflow', () => {
    it('should handle complete workflow: extract → update → inject', () => {
      // Initial Chinese document with no heading-map
      const targetContent = `---
title: Test
---

## 简介

中文内容

## 概述

更多内容`;

      // Extract (should be empty)
      const existingMap = extractHeadingMap(targetContent);
      expect(existingMap.size).toBe(0);

      // Simulate English sections from PR
      const sourceSections: Section[] = [
        {
          heading: '## Introduction',
          level: 2,
          id: 'introduction',
          content: 'English content',
          subsections: [],
          startLine: 1,
          endLine: 5,
        },
        {
          heading: '## Overview',
          level: 2,
          id: 'overview',
          content: 'More content',
          subsections: [],
          startLine: 6,
          endLine: 10,
        },
      ];

      // Simulate Chinese sections (same structure)
      const targetSections: Section[] = [
        {
          heading: '## 简介',
          level: 2,
          id: 'introduction',
          content: '中文内容',
          subsections: [],
          startLine: 1,
          endLine: 5,
        },
        {
          heading: '## 概述',
          level: 2,
          id: 'overview',
          content: '更多内容',
          subsections: [],
          startLine: 6,
          endLine: 10,
        },
      ];

      // Update (should create map by position matching)
      const updatedMap = updateHeadingMap(existingMap, sourceSections, targetSections);
      expect(updatedMap.size).toBe(2);
      expect(updatedMap.get('Introduction')).toBe('简介');
      expect(updatedMap.get('Overview')).toBe('概述');

      // Inject (should add translation metadata to frontmatter)
      const result = injectHeadingMap(targetContent, updatedMap);
      expect(result).toContain('translation:');
      expect(result).toContain('headings:');
      expect(result).toContain('Introduction: 简介');
      expect(result).toContain('Overview: 概述');

      // Verify we can extract it back
      const reExtracted = extractHeadingMap(result);
      expect(reExtracted.size).toBe(2);
      expect(reExtracted.get('Introduction')).toBe('简介');
    });

    it('should handle workflow with existing heading-map', () => {
      // Chinese document with existing heading-map
      const targetContent = `---
title: Test
heading-map:
  Introduction: 简介
  Overview: 概述
---

## 简介

中文内容

## 概述

更多内容`;

      // Extract existing map
      const existingMap = extractHeadingMap(targetContent);
      expect(existingMap.size).toBe(2);

      // English added a new section
      const sourceSections: Section[] = [
        {
          heading: '## Introduction',
          level: 2,
          id: 'introduction',
          content: 'English content',
          subsections: [],
          startLine: 1,
          endLine: 5,
        },
        {
          heading: '## Overview',
          level: 2,
          id: 'overview',
          content: 'More content',
          subsections: [],
          startLine: 6,
          endLine: 10,
        },
        {
          heading: '## New Section',
          level: 2,
          id: 'new-section',
          content: 'New content',
          subsections: [],
          startLine: 11,
          endLine: 15,
        },
      ];

      const targetSections: Section[] = [
        {
          heading: '## 简介',
          level: 2,
          id: 'introduction',
          content: '中文内容',
          subsections: [],
          startLine: 1,
          endLine: 5,
        },
        {
          heading: '## 概述',
          level: 2,
          id: 'overview',
          content: '更多内容',
          subsections: [],
          startLine: 6,
          endLine: 10,
        },
        {
          heading: '## 新章节',
          level: 2,
          id: 'new-section',
          content: '新内容',
          subsections: [],
          startLine: 11,
          endLine: 15,
        },
      ];

      // Update (should preserve existing + add new)
      const updatedMap = updateHeadingMap(existingMap, sourceSections, targetSections);
      expect(updatedMap.size).toBe(3);
      expect(updatedMap.get('Introduction')).toBe('简介');
      expect(updatedMap.get('Overview')).toBe('概述');
      expect(updatedMap.get('New Section')).toBe('新章节');

      // Inject (should update heading-map)
      const result = injectHeadingMap(targetContent, updatedMap);
      expect(result).toContain('New Section: 新章节');
    });
  });

  // ========================================================================
  // REGRESSION TESTS FOR v0.4.3
  // ========================================================================

  describe('Subsection Support - v0.4.3 Regression Tests', () => {
    const createSection = (
      heading: string,
      level: number,
      subsections: Section[] = []
    ): Section => ({
      heading,
      level,
      id: heading
        .replace(/^#+\s+/, '')
        .toLowerCase()
        .replace(/\s+/g, '-'),
      content: 'Test content',
      subsections,
      startLine: 1,
      endLine: 10,
    });

    it('should include subsections in heading-map', () => {
      const sourceSections: Section[] = [
        createSection('## Overview', 2, [createSection('### Core Principles', 3)]),
      ];

      const targetSections: Section[] = [
        createSection('## 概述', 2, [createSection('### 核心原则', 3)]),
      ];

      const existingMap = new Map<string, string>();
      const updatedMap = updateHeadingMap(existingMap, sourceSections, targetSections);

      // Should have entries for BOTH section and subsection (with path-based keys)
      expect(updatedMap.size).toBe(2);
      expect(updatedMap.get('Overview')).toBe('概述');
      expect(updatedMap.get('Overview::Core Principles')).toBe('核心原则');
    });

    it('should handle multiple subsections per section', () => {
      const sourceSections: Section[] = [
        createSection('## Basic Concepts', 2, [
          createSection('### Key Terms', 3),
          createSection('### Examples', 3),
        ]),
      ];

      const targetSections: Section[] = [
        createSection('## 基本概念', 2, [
          createSection('### 关键术语', 3),
          createSection('### 示例', 3),
        ]),
      ];

      const updatedMap = updateHeadingMap(new Map(), sourceSections, targetSections);

      // Should have 3 entries: 1 section + 2 subsections (with path-based keys)
      expect(updatedMap.size).toBe(3);
      expect(updatedMap.get('Basic Concepts')).toBe('基本概念');
      expect(updatedMap.get('Basic Concepts::Key Terms')).toBe('关键术语');
      expect(updatedMap.get('Basic Concepts::Examples')).toBe('示例');
    });

    it('should handle nested subsections (level 4)', () => {
      const sourceSections: Section[] = [
        createSection('## Policy Implications', 2, [
          createSection('### Policy Trade-offs', 3, [
            createSection('#### Short-term Effects', 4),
            createSection('#### Long-term Effects', 4),
          ]),
        ]),
      ];

      const targetSections: Section[] = [
        createSection('## 政策含义', 2, [
          createSection('### 政策权衡', 3, [
            createSection('#### 短期影响', 4),
            createSection('#### 长期影响', 4),
          ]),
        ]),
      ];

      const updatedMap = updateHeadingMap(new Map(), sourceSections, targetSections);

      // Should have 4 entries: 1 level-2 + 1 level-3 + 2 level-4 (with path-based keys)
      expect(updatedMap.size).toBe(4);
      expect(updatedMap.get('Policy Implications')).toBe('政策含义');
      expect(updatedMap.get('Policy Implications::Policy Trade-offs')).toBe('政策权衡');
      expect(updatedMap.get('Policy Implications::Policy Trade-offs::Short-term Effects')).toBe(
        '短期影响'
      );
      expect(updatedMap.get('Policy Implications::Policy Trade-offs::Long-term Effects')).toBe(
        '长期影响'
      );
    });

    it('should handle sections with and without subsections', () => {
      const sourceSections: Section[] = [
        createSection('## Overview', 2, [createSection('### Core Principles', 3)]),
        createSection('## Mathematical Example', 2), // No subsections
        createSection('## Exercises', 2, [createSection('### Exercise Solutions', 3)]),
      ];

      const targetSections: Section[] = [
        createSection('## 概述', 2, [createSection('### 核心原则', 3)]),
        createSection('## 数学示例', 2), // No subsections
        createSection('## 练习', 2, [createSection('### 练习答案', 3)]),
      ];

      const updatedMap = updateHeadingMap(new Map(), sourceSections, targetSections);

      // Should have 5 entries: 3 sections + 2 subsections (with path-based keys)
      expect(updatedMap.size).toBe(5);
      expect(updatedMap.get('Overview')).toBe('概述');
      expect(updatedMap.get('Overview::Core Principles')).toBe('核心原则');
      expect(updatedMap.get('Mathematical Example')).toBe('数学示例');
      expect(updatedMap.get('Exercises')).toBe('练习');
      expect(updatedMap.get('Exercises::Exercise Solutions')).toBe('练习答案');
    });

    it('BUG #10: demonstrates v0.4.1 behavior (missing subsections)', () => {
      // Simulate the buggy v0.4.1 behavior: only process sections, not subsections
      function updateHeadingMapBuggy(
        sourceSections: Section[],
        targetSections: Section[]
      ): Map<string, string> {
        const map = new Map<string, string>();

        // BUG: Only processes sections, not subsections recursively
        sourceSections.forEach((source, i) => {
          const target = targetSections[i];
          if (target) {
            map.set(source.heading.replace(/^#+\s+/, ''), target.heading.replace(/^#+\s+/, ''));
          }
          // Missing: No recursive processing of subsections!
        });

        return map;
      }

      const sourceSections: Section[] = [
        createSection('## Section', 2, [createSection('### Subsection', 3)]),
      ];

      const targetSections: Section[] = [
        createSection('## 部分', 2, [createSection('### 子部分', 3)]),
      ];

      const buggyMap = updateHeadingMapBuggy(sourceSections, targetSections);

      // Buggy version only has section, not subsection
      expect(buggyMap.size).toBe(1); // Should be 2!
      expect(buggyMap.get('Section')).toBe('部分');
      expect(buggyMap.get('Subsection')).toBeUndefined(); // Missing!

      // Correct version has both (with path-based keys)
      const correctMap = updateHeadingMap(new Map(), sourceSections, targetSections);
      expect(correctMap.size).toBe(2);
      expect(correctMap.get('Section')).toBe('部分');
      expect(correctMap.get('Section::Subsection')).toBe('子部分'); // Present!
    });
  });

  describe('MyST role stripping in heading-map', () => {
    it('should strip {index} roles from section headings in updateHeadingMap', () => {
      const sourceSections = [
        {
          heading: '## {index}`Pandas <single: Pandas>`',
          level: 2,
          id: 'pandas',
          content: '',
          startLine: 1,
          endLine: 2,
          subsections: [],
        },
        {
          heading: '## Plain Section',
          level: 2,
          id: 'plain-section',
          content: '',
          startLine: 3,
          endLine: 4,
          subsections: [],
        },
      ];
      const targetSections = [
        {
          heading: '## Pandas',
          level: 2,
          id: 'pandas',
          content: '',
          startLine: 1,
          endLine: 2,
          subsections: [],
        },
        {
          heading: '## 普通部分',
          level: 2,
          id: 'plain-section',
          content: '',
          startLine: 3,
          endLine: 4,
          subsections: [],
        },
      ];
      const result = updateHeadingMap(new Map(), sourceSections, targetSections);
      expect(result.get('Pandas')).toBe('Pandas');
      expect(result.get('Plain Section')).toBe('普通部分');
      // Should NOT have the raw role syntax as a key
      expect(result.has('{index}`Pandas <single: Pandas>`')).toBe(false);
    });

    it('should strip {index} roles from subsection headings', () => {
      const sourceSections = [
        {
          heading: '## Overview',
          level: 2,
          id: 'overview',
          content: '',
          startLine: 1,
          endLine: 4,
          subsections: [
            {
              heading: '### {index}`DataFrames <single: DataFrames>`',
              level: 3,
              id: 'dataframes',
              content: '',
              startLine: 3,
              endLine: 4,
              subsections: [],
            },
          ],
        },
      ];
      const targetSections = [
        {
          heading: '## 概述',
          level: 2,
          id: 'overview',
          content: '',
          startLine: 1,
          endLine: 4,
          subsections: [
            {
              heading: '### DataFrames',
              level: 3,
              id: 'dataframes',
              content: '',
              startLine: 3,
              endLine: 4,
              subsections: [],
            },
          ],
        },
      ];
      const result = updateHeadingMap(new Map(), sourceSections, targetSections);
      expect(result.get('Overview::DataFrames')).toBe('DataFrames');
    });

    it('should strip MyST roles in lookupTargetHeading', () => {
      const map = new Map([['Pandas', 'Pandas数据分析']]);
      // Lookup with raw role syntax should find the clean key
      const result = lookupTargetHeading('## {index}`Pandas <single: Pandas>`', map);
      expect(result).toBe('Pandas数据分析');
    });

    it('should strip simple MyST roles in lookupTargetHeading', () => {
      const map = new Map([['SymPy', 'SymPy符号计算']]);
      const result = lookupTargetHeading('## {index}`SymPy`', map);
      expect(result).toBe('SymPy符号计算');
    });
  });

  describe('extractTranslationTitle', () => {
    it('should extract title from translation frontmatter', () => {
      const content = `---
translation:
  title: 经济学导论
  headings:
    Section One: 第一节
---

# 经济学导论`;

      const title = extractTranslationTitle(content);
      expect(title).toBe('经济学导论');
    });

    it('should return undefined when no translation block', () => {
      const content = `---
title: Test
---

# Test`;

      const title = extractTranslationTitle(content);
      expect(title).toBeUndefined();
    });

    it('should return undefined when no frontmatter', () => {
      const content = `# Test\n\nContent`;

      const title = extractTranslationTitle(content);
      expect(title).toBeUndefined();
    });

    it('should return undefined when translation has no title', () => {
      const content = `---
translation:
  headings:
    Section: 部分
---

Content`;

      const title = extractTranslationTitle(content);
      expect(title).toBeUndefined();
    });

    it('should not read from legacy heading-map format', () => {
      const content = `---
heading-map:
  Title: 标题
---

Content`;

      const title = extractTranslationTitle(content);
      expect(title).toBeUndefined();
    });
  });

  describe('title-only serialization', () => {
    it('should serialize title-only translation block', () => {
      const map = new Map<string, string>();
      const yaml = serializeHeadingMap(map, '经济学导论');

      expect(yaml).toContain('translation:');
      expect(yaml).toContain('title: 经济学导论');
      expect(yaml).not.toContain('headings:');
    });

    it('should inject title-only translation into existing frontmatter', () => {
      const content = `---
title: Test
---

# 经济学导论

Content`;

      const map = new Map<string, string>();
      const result = injectHeadingMap(content, map, '经济学导论');

      expect(result).toContain('translation:');
      expect(result).toContain('title: 经济学导论');
      expect(result).not.toContain('headings:');
      expect(result).toContain('# 经济学导论');
    });

    it('should inject title-only translation when no frontmatter exists', () => {
      const content = `# 经济学导论\n\nContent`;

      const map = new Map<string, string>();
      const result = injectHeadingMap(content, map, '经济学导论');

      expect(result).toContain('---');
      expect(result).toContain('translation:');
      expect(result).toContain('title: 经济学导论');
    });
  });
});

describe('normalizeHeadingForMatch', () => {
  const NBSP = '\u00A0';
  const NNBSP = '\u202F';

  it('folds non-breaking spaces into the canonical form', () => {
    // Canonical form also drops the space before high punctuation, so every
    // typography variant (plain, NBSP, narrow-NBSP, zero-gap) collides.
    expect(normalizeHeadingForMatch(`Exemple${NBSP}: le chaos`)).toBe('Exemple: le chaos');
    expect(normalizeHeadingForMatch(`Vraiment${NNBSP}?`)).toBe('Vraiment?');
  });

  it('makes a typeset map value match a plain-spaced body heading', () => {
    const mapValue = `Pourquoi s'emb\u00eater${NBSP}?`;
    const bodyHeading = "## Pourquoi s'emb\u00eater ?";
    expect(normalizeHeadingForMatch(mapValue)).toBe(normalizeHeadingForMatch(bodyHeading));
  });

  it('strips markers and MyST roles, so a role-wrapped body heading matches its map value', () => {
    // The map stores the role-stripped display text; the body keeps the role.
    // applyTypography masks role spans, so only the map side can gain an NBSP.
    const bodyHeading =
      '## {index}`POO II : Construire des classes <single: POO II: Building Classes>`';
    const mapValue = `POO II${NBSP}: Construire des classes`;
    expect(normalizeHeadingForMatch(bodyHeading)).toBe(normalizeHeadingForMatch(mapValue));
  });

  it('is stable on already-plain headings', () => {
    expect(normalizeHeadingForMatch('## Overview')).toBe('Overview');
    expect(normalizeHeadingForMatch('Overview')).toBe('Overview');
  });
});

describe('normalizeHeadingForMatch — typography-variant canonicalization', () => {
  const NBSP = '\u00A0';
  const NNBSP = '\u202F';

  it('matches a zero-gap heading against its typeset form', () => {
    // applyTypography inserts an NBSP where the model emitted no space at all.
    expect(normalizeHeadingForMatch('Quoi?!')).toBe(normalizeHeadingForMatch(`Quoi${NBSP}?!`));
    expect(normalizeHeadingForMatch("Pourquoi s'emb\u00eater?")).toBe(
      normalizeHeadingForMatch(`Pourquoi s'emb\u00eater${NBSP}?`)
    );
  });

  it('collapses whitespace runs the transform would collapse', () => {
    expect(normalizeHeadingForMatch('Alpha  : x')).toBe(
      normalizeHeadingForMatch(`Alpha${NBSP}: x`)
    );
  });

  it('treats all three space variants before high punctuation as one heading', () => {
    const variants = [
      'Exemple : chaos',
      `Exemple${NBSP}: chaos`,
      `Exemple${NNBSP}: chaos`,
      'Exemple: chaos',
    ];
    const normalized = variants.map(normalizeHeadingForMatch);
    expect(new Set(normalized).size).toBe(1);
  });

  it('does not conflate genuinely different headings', () => {
    expect(normalizeHeadingForMatch('Exemple : chaos')).not.toBe(
      normalizeHeadingForMatch('Exemple : ordre')
    );
  });

  // #324: French typography curls an elision before markup in the body, but the
  // role-stripped map value has no markup after the apostrophe and stays straight.
  describe('curly single quotes fold to a straight apostrophe (#324)', () => {
    const R = '’';

    it('matches a curled body heading against a straight map value', () => {
      const bodyHeading = `## L${R}{doc}\`essentiel <intro>\``;
      const mapValue = "L'essentiel";
      expect(normalizeHeadingForMatch(bodyHeading)).toBe(normalizeHeadingForMatch(mapValue));
    });

    it('matches a straight body heading against a curled map value', () => {
      expect(normalizeHeadingForMatch("## L'*essentiel*")).toBe(
        normalizeHeadingForMatch(`L${R}*essentiel*`)
      );
    });

    it('folds U+2018 as well', () => {
      expect(normalizeHeadingForMatch('‘x’')).toBe("'x'");
    });

    it('still tells different headings apart', () => {
      expect(normalizeHeadingForMatch(`L${R}essentiel`)).not.toBe(
        normalizeHeadingForMatch("L'accessoire")
      );
    });
  });
});

describe('cleanHeadingText', () => {
  it('strips markers and roles, preserves interior whitespace exactly', () => {
    const NBSP = '\u00A0';
    expect(cleanHeadingText('## {index}`Overview <single: Overview>`')).toBe('Overview');
    // Unlike normalizeHeadingForMatch, typeset spacing survives — keys/values
    // in the map are stored this way.
    expect(cleanHeadingText(`## Exemple${NBSP}: chaos`)).toBe(`Exemple${NBSP}: chaos`);
  });
});
