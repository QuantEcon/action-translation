/**
 * Tests for component-based document reconstruction
 *
 * These tests verify that the new component-based approach always
 * reconstructs complete documents: CONFIG + TITLE + INTRO + SECTIONS
 */

import { FileProcessor } from '../file-processor.js';
import { TranslationService } from '../translator.js';
import { extractHeadingMap } from '../heading-map.js';

describe('Component-Based Reconstruction', () => {
  let processor: FileProcessor;
  let mockTranslator: jest.Mocked<TranslationService>;

  beforeEach(() => {
    // Create mock translator
    mockTranslator = {
      translateSection: jest.fn(),
      translateFullDocument: jest.fn(),
    } as any;

    processor = new FileProcessor(mockTranslator, true);
  });

  it('should preserve all sections when only intro changes', async () => {
    const oldContent = `---
config: test
---

# Introduction to Economics

This is a comprehensive test lecture.

## Basic Concepts

Economics is the study of resources.

## Mathematical Framework

The production function is key.`;

    const newContent = `---
config: test
---

# Introduction to Economics

This is a simple test lecture.

## Basic Concepts

Economics is the study of resources.

## Mathematical Framework

The production function is key.`;

    const targetContent = `---
config: test
---

# 经济学导论

这是一个全面的测试讲座。

## 基本概念

经济学是资源的研究。

## 数学框架

生产函数是关键。`;

    // Mock translation for intro change
    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '这是一个简单的测试讲座。',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Verify structure is complete
    expect(result).toContain('---'); // CONFIG
    expect(result).toContain('# 经济学导论'); // TITLE
    expect(result).toContain('这是一个简单的测试讲座'); // INTRO (translated)
    expect(result).toContain('## 基本概念'); // SECTION 1
    expect(result).toContain('## 数学框架'); // SECTION 2

    // Count sections - should have both
    const sectionMatches = result.match(/^## /gm);
    expect(sectionMatches).toHaveLength(2);

    // Verify only intro was translated (1 call)
    expect(mockTranslator.translateSection).toHaveBeenCalledTimes(1);
  });

  it('should preserve intro when only section changes', async () => {
    const oldContent = `---
config: test
---

# Title

Introduction paragraph here.

## Section One

Old content.`;

    const newContent = `---
config: test
---

# Title

Introduction paragraph here.

## Section One

New content here with actual changes.`;

    const targetContent = `---
config: test
---

# 标题

介绍段落在这里。

## 第一部分

旧内容。`;

    // Mock translation for section change
    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '## 第一部分\n\n新内容在这里，有实际的变化。',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Verify complete structure
    expect(result).toContain('---');
    expect(result).toContain('# 标题');
    expect(result).toContain('介绍段落在这里'); // Intro preserved
    expect(result).toContain('## 第一部分');
    expect(result).toContain('新内容在这里，有实际的变化'); // Section updated

    // Only section was translated
    expect(mockTranslator.translateSection).toHaveBeenCalledTimes(1);
  });

  it('should handle documents with empty intro', async () => {
    const oldContent = `---
config: test
---

# Title

## Section

Content.`;

    const newContent = `---
config: test
---

# Title

## Section

New content.`;

    const targetContent = `---
config: test
---

# 标题

## 部分

内容。`;

    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '## 部分\n\n新内容。',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Verify structure
    expect(result).toContain('# 标题');
    expect(result).toContain('## 部分');

    // No double empty lines where intro should be
    expect(result).not.toMatch(/\n\n\n\n/);
  });

  it('should handle title changes', async () => {
    const oldContent = `---
config: test
---

# Introduction

Text.

## Section

Content.`;

    const newContent = `---
config: test
---

# Introduction to Economics

Text.

## Section

Content.`;

    const targetContent = `---
config: test
---

# 介绍

文本。

## 部分

内容。`;

    // Mock title translation
    mockTranslator.translateSection.mockResolvedValueOnce({
      success: true,
      translatedSection: '# 经济学导论',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Verify title changed
    expect(result).toContain('# 经济学导论');
    expect(result).not.toContain('# 介绍');

    // But intro and sections preserved
    expect(result).toContain('文本');
    expect(result).toContain('## 部分');
  });

  it('should handle documents with no sections (only title + intro)', async () => {
    const oldContent = `---
config: test
---

# Title

This is just intro text with no sections.

More intro.`;

    const newContent = `---
config: test
---

# Title

This is updated intro text with no sections.

More intro.`;

    const targetContent = `---
config: test
---

# 标题

这只是没有部分的介绍文本。

更多介绍。`;

    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '这是更新的没有部分的介绍文本。\n\n更多介绍。',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Verify structure
    expect(result).toContain('# 标题');
    expect(result).toContain('这是更新的没有部分的介绍文本');

    // No sections
    expect(result).not.toContain('##');
  });
});

/**
 * Element Isolation Tests
 *
 * Systematically test each document element in isolation to ensure
 * changes to one element don't affect others.
 */
describe('Element Isolation Tests', () => {
  let processor: FileProcessor;
  let mockTranslator: jest.Mocked<TranslationService>;

  beforeEach(() => {
    mockTranslator = {
      translateSection: jest.fn(),
      translateFullDocument: jest.fn(),
    } as any;

    processor = new FileProcessor(mockTranslator, false);
  });

  describe('1. YAML Frontmatter Changes Only', () => {
    it('should handle added frontmatter field without translating content', async () => {
      const oldContent = `---
config: test
---

# Title

Intro text.

## Section

Content.`;

      const newContent = `---
config: test
newfield: value
---

# Title

Intro text.

## Section

Content.`;

      const targetContent = `---
config: test
---

# 标题

介绍文本。

## 部分

内容。`;

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // New frontmatter field added
      expect(result).toContain('config: test');
      expect(result).toContain('newfield: value');

      // Content unchanged - no translation calls needed
      expect(result).toContain('# 标题');
      expect(result).toContain('介绍文本');
      expect(result).toContain('## 部分');

      // No translations should occur
      expect(mockTranslator.translateSection).not.toHaveBeenCalled();
    });

    it('should handle modified frontmatter field', async () => {
      const oldContent = `---
version: 1.0
---

# Title

Text.`;

      const newContent = `---
version: 2.0
---

# Title

Text.`;

      const targetContent = `---
version: 1.0
---

# 标题

文本。`;

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Note: YAML parser may normalize "2.0" to "2"
      expect(result).toMatch(/version:\s+2(\.0)?/);
      expect(result).toContain('# 标题');
      expect(mockTranslator.translateSection).not.toHaveBeenCalled();
    });
  });

  describe('2. Title Changes Only', () => {
    it('should translate title only when title changes', async () => {
      const oldContent = `---
config: test
---

# Introduction

Intro text here.

## Section One

Content.`;

      const newContent = `---
config: test
---

# Introduction to Economics

Intro text here.

## Section One

Content.`;

      const targetContent = `---
config: test
---

# 介绍

这里是介绍文本。

## 第一部分

内容。`;

      mockTranslator.translateSection.mockResolvedValueOnce({
        success: true,
        translatedSection: '# 经济学导论',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Title translated
      expect(result).toContain('# 经济学导论');
      expect(result).not.toContain('# 介绍');

      // Intro and sections preserved
      expect(result).toContain('这里是介绍文本');
      expect(result).toContain('## 第一部分');
      expect(result).toContain('内容');

      // Only title translated
      expect(mockTranslator.translateSection).toHaveBeenCalledTimes(1);
      expect(mockTranslator.translateSection).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'update',
          oldEnglish: '# Introduction',
          newEnglish: '# Introduction to Economics',
          currentTranslation: '# 介绍',
        })
      );
    });

    it('should update heading-map with new title', async () => {
      const oldContent = `---
config: test
heading-map:
  "Introduction": "介绍"
  "Section": "部分"
---

# Introduction

Text.

## Section

Content.`;

      const newContent = `---
config: test
heading-map:
  "Introduction": "介绍"
  "Section": "部分"
---

# Introduction to Economics

Text.

## Section

Content.`;

      const targetContent = `---
config: test
heading-map:
  "Introduction": "介绍"
  "Section": "部分"
---

# 介绍

文本。

## 部分

内容。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '# 经济学导论',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Title updated
      expect(result).toContain('# 经济学导论');

      // Translation metadata contains section heading and title
      expect(result).toContain('translation:');
      expect(result).toContain('title: 经济学导论');
      expect(result).toMatch(/Section:\s+部分/);
    });
  });

  describe('3. Intro Text Changes Only', () => {
    it('should translate intro only when intro changes', async () => {
      const oldContent = `---
config: test
---

# Title

This is the old introduction paragraph.

## Section

Content here.`;

      const newContent = `---
config: test
---

# Title

This is the new introduction paragraph with different text.

## Section

Content here.`;

      const targetContent = `---
config: test
---

# 标题

这是旧的介绍段落。

## 部分

这里是内容。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '这是新的介绍段落，内容不同。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Intro translated
      expect(result).toContain('这是新的介绍段落，内容不同');
      expect(result).not.toContain('这是旧的介绍段落');

      // Title and sections preserved
      expect(result).toContain('# 标题');
      expect(result).toContain('## 部分');
      expect(result).toContain('这里是内容');

      // Only intro translated
      expect(mockTranslator.translateSection).toHaveBeenCalledTimes(1);
    });

    it('should preserve all sections when intro changes', async () => {
      const oldContent = `---
config: test
---

# Title

Old intro.

## Section A

Content A.

## Section B

Content B.

## Section C

Content C.`;

      const newContent = `---
config: test
---

# Title

New intro.

## Section A

Content A.

## Section B

Content B.

## Section C

Content C.`;

      const targetContent = `---
config: test
---

# 标题

旧介绍。

## 部分 A

内容 A。

## 部分 B

内容 B。

## 部分 C

内容 C。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '新介绍。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // All three sections preserved
      const sectionMatches = result.match(/^## /gm);
      expect(sectionMatches).toHaveLength(3);
      expect(result).toContain('## 部分 A');
      expect(result).toContain('## 部分 B');
      expect(result).toContain('## 部分 C');
    });
  });

  describe('4. Section Heading Changes Only', () => {
    it('should translate section heading only', async () => {
      const oldContent = `---
config: test
---

# Title

Intro.

## Basic Concepts

This section covers basic concepts.`;

      const newContent = `---
config: test
---

# Title

Intro.

## Fundamental Concepts

This section covers basic concepts.`;

      const targetContent = `---
config: test
---

# 标题

介绍。

## 基本概念

本节介绍基本概念。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '## 基础概念\n\n本节介绍基本概念。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Heading changed
      expect(result).toContain('## 基础概念');

      // Content preserved
      expect(result).toContain('本节介绍基本概念');

      // Intro preserved
      expect(result).toContain('介绍');
    });
  });

  describe('5. Section Content Changes Only', () => {
    it('should translate section content only', async () => {
      const oldContent = `---
config: test
---

# Title

Intro.

## Section

Old content in this section.`;

      const newContent = `---
config: test
---

# Title

Intro.

## Section

New content in this section with updates.`;

      const targetContent = `---
config: test
---

# 标题

介绍。

## 部分

本节中的旧内容。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '## 部分\n\n本节中的新内容，包含更新。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Content updated
      expect(result).toContain('本节中的新内容，包含更新');
      expect(result).not.toContain('本节中的旧内容');

      // Heading preserved (same heading)
      expect(result).toContain('## 部分');

      // Intro preserved
      expect(result).toContain('介绍');
    });

    it('should handle code blocks in changed content', async () => {
      const oldContent = `---
config: test
---

# Title

Intro.

## Code Example

Some text before code.

\`\`\`python
x = 1
\`\`\``;

      const newContent = `---
config: test
---

# Title

Intro.

## Code Example

Some text before code with changes.

\`\`\`python
x = 2
y = 3
\`\`\``;

      const targetContent = `---
config: test
---

# 标题

介绍。

## 代码示例

代码前的一些文本。

\`\`\`python
x = 1
\`\`\``;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection:
          '## 代码示例\n\n代码前有变化的一些文本。\n\n```python\nx = 2\ny = 3\n```',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Code updated
      expect(result).toContain('x = 2');
      expect(result).toContain('y = 3');
    });
  });

  describe('6. Subsection Changes', () => {
    it('should detect and translate subsection content changes', async () => {
      const oldContent = `---
config: test
---

# Title

Intro.

## Main Section

Main content here.

### Subsection

Old subsection content here.`;

      const newContent = `---
config: test
---

# Title

Intro.

## Main Section

Main content here with changes.

### Subsection

New subsection content here.`;

      const targetContent = `---
config: test
---

# 标题

介绍。

## 主要部分

这里是主要内容。

### 子部分

这里是旧的子部分内容。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection:
          '## 主要部分\n\n这里是有变化的主要内容。\n\n### 子部分\n\n这里是新的子部分内容。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Subsection updated
      expect(result).toContain('这里是新的子部分内容');
      expect(result).not.toContain('这里是旧的子部分内容');

      // Main section also changed so it's updated
      expect(result).toContain('## 主要部分');
    });
  });

  describe('7. Section Reordering', () => {
    it('should reorder sections to match English order', async () => {
      const oldContent = `---
config: test
heading-map:
  "Section A": "部分 A"
  "Section B": "部分 B"
  "Section C": "部分 C"
---

# Title

Intro.

## Section A

Content A.

## Section B

Content B.

## Section C

Content C.`;

      const newContent = `---
config: test
heading-map:
  "Section A": "部分 A"
  "Section B": "部分 B"
  "Section C": "部分 C"
---

# Title

Intro.

## Section C

Content C.

## Section A

Content A.

## Section B

Content B.`;

      const targetContent = `---
config: test
heading-map:
  "Section A": "部分 A"
  "Section B": "部分 B"
  "Section C": "部分 C"
---

# 标题

介绍。

## 部分 A

内容 A。

## 部分 B

内容 B。

## 部分 C

内容 C。`;

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Check order: C, A, B
      const sections = result.match(/## 部分 [ABC]/g);
      expect(sections).toEqual(['## 部分 C', '## 部分 A', '## 部分 B']);

      // No translations needed
      expect(mockTranslator.translateSection).not.toHaveBeenCalled();
    });

    it('should maintain content when reordering', async () => {
      const oldContent = `---
config: test
heading-map:
  "First": "第一"
  "Second": "第二"
---

# Title

Text.

## First

First content.

## Second

Second content.`;

      const newContent = `---
config: test
heading-map:
  "First": "第一"
  "Second": "第二"
---

# Title

Text.

## Second

Second content.

## First

First content.`;

      const targetContent = `---
config: test
heading-map:
  "First": "第一"
  "Second": "第二"
---

# 标题

文本。

## 第一

第一内容。

## 第二

第二内容。`;

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Verify order and content
      const firstPos = result.indexOf('## 第二');
      const secondPos = result.indexOf('## 第一');
      expect(firstPos).toBeLessThan(secondPos); // Second now comes first

      expect(result).toContain('第一内容');
      expect(result).toContain('第二内容');
    });
  });

  describe('8. Complex Multi-Element Changes', () => {
    it('should handle title + intro changes together', async () => {
      const oldContent = `---
config: test
---

# Economics

Introduction to economics.

## Section

Content.`;

      const newContent = `---
config: test
---

# Economics 101

Advanced introduction to economics.

## Section

Content.`;

      const targetContent = `---
config: test
---

# 经济学

经济学介绍。

## 部分

内容。`;

      mockTranslator.translateSection
        .mockResolvedValueOnce({
          success: true,
          translatedSection: '# 经济学101',
        })
        .mockResolvedValueOnce({
          success: true,
          translatedSection: '经济学高级介绍。',
        });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Both title and intro translated
      expect(result).toContain('# 经济学101');
      expect(result).toContain('经济学高级介绍');

      // Section preserved
      expect(result).toContain('## 部分');

      // Two translation calls
      expect(mockTranslator.translateSection).toHaveBeenCalledTimes(2);
    });

    it('should handle section heading + content changes', async () => {
      const oldContent = `---
config: test
---

# Title

Intro.

## Old Heading

Old content.`;

      const newContent = `---
config: test
---

# Title

Intro.

## New Heading

New content.`;

      const targetContent = `---
config: test
---

# 标题

介绍。

## 旧标题

旧内容。`;

      mockTranslator.translateSection.mockResolvedValue({
        success: true,
        translatedSection: '## 新标题\n\n新内容。',
      });

      const result = await processor.processSectionBased(
        oldContent,
        newContent,
        targetContent,
        'test.md',
        'en',
        'zh-cn'
      );

      // Both heading and content changed
      expect(result).toContain('## 新标题');
      expect(result).toContain('新内容');
      expect(result).not.toContain('旧标题');
      expect(result).not.toContain('旧内容');
    });
  });
});

/**
 * Position Fallback Guard Tests
 *
 * When source has more sections than target (new section added but target
 * hasn't received it yet), position-based fallback must be disabled.
 * Otherwise the wrong target section is picked via shifted positions.
 */
describe('Position Fallback Guard', () => {
  let processor: FileProcessor;
  let mockTranslator: jest.Mocked<TranslationService>;

  beforeEach(() => {
    mockTranslator = {
      translateSection: jest.fn(),
      translateFullDocument: jest.fn(),
    } as any;

    processor = new FileProcessor(mockTranslator, true);
  });

  it('should not use position fallback when source has more sections than target', async () => {
    // Scenario: Source added "Type hints" section between existing sections.
    // oldContent === newContent (simulates resync where diff detector sees no changes).
    // Target still has only the old sections (translation PR not merged yet).
    //
    // BUG (before fix): position fallback maps "Type hints" (source pos 2)
    // to "Decorators" (target pos 2) — the wrong section!
    //
    // FIX: When section counts differ, skip position fallback. Since "Type hints"
    // is UNCHANGED in the diff and missing from target, it is skipped entirely
    // (not re-translated), keeping this sync scoped to actual source changes.

    const sourceContent = `---
config: test
---

# Advanced Features

Intro.

## Operators

Operator content.

## Type hints

Type hints content.

## Decorators

Decorator content.`;

    // Target has only 2 sections (no Type hints yet)
    const targetContent = `---
config: test
heading-map:
  Advanced Features: 高级特性
  Operators: 运算符
  Decorators: 装饰器
---

# 高级特性

介绍。

## 运算符

运算符内容。

## 装饰器

装饰器内容。`;

    const result = await processor.processSectionBased(
      sourceContent, // oldContent === newContent (no diff detected)
      sourceContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Type hints is UNCHANGED in source diff and missing from target — skipped
    expect(result).not.toContain('## Type hints');
    expect(result).not.toContain('类型提示');

    // Existing sections should be preserved from target (not grabbed by wrong position)
    expect(result).toContain('## 运算符');
    expect(result).toContain('运算符内容');
    expect(result).toContain('## 装饰器');
    expect(result).toContain('装饰器内容');

    // Should have 2 sections (Type hints skipped)
    const sectionMatches = result.match(/^## /gm);
    expect(sectionMatches).toHaveLength(2);

    // No translation calls — skipped section is not translated
    expect(mockTranslator.translateSection).not.toHaveBeenCalled();

    // Heading-map should preserve existing mappings and NOT create an entry
    // for the skipped "Type hints" section (would be index-misaligned corruption)
    expect(result).toContain('Operators: 运算符');
    expect(result).toContain('Decorators: 装饰器');
    expect(result).not.toContain('Type hints:');
  });

  it('should not use position fallback when source has fewer sections than target', async () => {
    // Scenario: Source deleted a section, target still has it.
    // Without the guard, position fallback could map wrong sections.

    const sourceContent = `---
config: test
---

# Title

Intro.

## Section B

Content B.`;

    // Target has 2 sections — Section A was deleted from source
    const targetContent = `---
config: test
heading-map:
  Section A: 部分A
  Section B: 部分B
---

# 标题

介绍。

## 部分A

内容A。

## 部分B

内容B。`;

    const result = await processor.processSectionBased(
      sourceContent, // oldContent === newContent (no diff)
      sourceContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Section B should be found by heading-map (not by position fallback)
    expect(result).toContain('## 部分B');
    expect(result).toContain('内容B');

    // Section A should be gone
    expect(result).not.toContain('## 部分A');
    expect(result).not.toContain('内容A');

    // No translation calls needed
    expect(mockTranslator.translateSection).not.toHaveBeenCalled();
  });

  it('should still use position fallback when section counts match', async () => {
    // Scenario: Initial translation with empty heading map.
    // Section counts match, so position fallback should work.

    const sourceContent = `---
config: test
---

# Title

Intro.

## Section One

Content one.

## Section Two

Content two.`;

    const targetContent = `---
config: test
---

# 标题

介绍。

## 第一部分

内容一。

## 第二部分

内容二。`;

    const result = await processor.processSectionBased(
      sourceContent, // oldContent === newContent
      sourceContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Both sections preserved via position fallback (no heading map)
    expect(result).toContain('## 第一部分');
    expect(result).toContain('内容一');
    expect(result).toContain('## 第二部分');
    expect(result).toContain('内容二');

    // No translation calls (all unchanged, found by position)
    expect(mockTranslator.translateSection).not.toHaveBeenCalled();
  });

  it('should skip unchanged sections missing from target (superset PR prevention)', async () => {
    // Scenario: source PR #491 only changed URLs in Section B.
    // Section A (Type Hints) was added by a previous source PR but its translation PR
    // hasn't been merged yet. Section A is UNCHANGED in this source diff but missing
    // from the target. It should be skipped, not re-translated.
    const oldContent = `---
config: test
---

# Document

Intro.

## Section A

Type hints content.

## Section B

Old URL content.`;

    const newContent = `---
config: test
---

# Document

Intro.

## Section A

Type hints content.

## Section B

New URL content.`;

    // Target is missing Section A (pending earlier translation PR)
    const targetContent = `---
config: test
heading-map:
  Document: 文档
  Section B: B部分
---

# 文档

介绍。

## B部分

旧链接内容。`;

    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '## B部分\n\n新链接内容。',
    });

    const skipped: string[] = [];
    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn',
      undefined,
      (heading) => skipped.push(heading)
    );

    // Section A should be absent — it was unchanged in source and missing from target
    expect(result).not.toContain('## Section A');
    expect(result).not.toContain('Type hints content');

    // Section B should be present (it was modified by the source PR)
    expect(result).toContain('B部分');

    // Callback should have been called for the skipped section
    expect(skipped).toEqual(['Section A']);

    // Translator called only once (for modified Section B), not for Section A
    expect(mockTranslator.translateSection).toHaveBeenCalledTimes(1);

    // Heading-map should map Section B correctly and NOT have Section A
    // (skipped sections must not corrupt the heading-map via index misalignment)
    expect(result).toContain('Section B: B部分');
    expect(result).not.toContain('Section A:');
  });

  it('should remove blank lines between MyST target labels and headings', async () => {
    const oldContent = `---
config: test
---

# Advanced Features

Overview paragraph.

## Iterables

Content about iterables.

(iterators)=
### Iterators

Iterator details.

(descriptors)=
## Decorators

Decorator content.`;

    const newContent = `---
config: test
---

# Advanced Features

Overview paragraph updated.

## Iterables

Content about iterables.

(iterators)=
### Iterators

Iterator details.

(descriptors)=
## Decorators

Decorator content.`;

    const targetContent = `---
config: test
---

# 高级特性

概述段落。

## 可迭代对象

关于可迭代对象的内容。

(iterators)=
### 迭代器

迭代器详情。

(descriptors)=
## 装饰器

装饰器内容。`;

    // Mock translation for intro change
    mockTranslator.translateSection.mockResolvedValue({
      success: true,
      translatedSection: '概述段落已更新。',
    });

    const result = await processor.processSectionBased(
      oldContent,
      newContent,
      targetContent,
      'test.md',
      'en',
      'zh-cn'
    );

    // Target labels should be directly above headings with no blank line
    expect(result).toContain('(iterators)=\n### 迭代器');
    expect(result).not.toContain('(iterators)=\n\n### 迭代器');
    expect(result).toContain('(descriptors)=\n## 装饰器');
    expect(result).not.toContain('(descriptors)=\n\n## 装饰器');
  });
});

/**
 * A reply that leaves out a section's subsections (#90). What the edition gets
 * is settled from the English: unchanged text keeps its translation, and
 * changed or new text is translated on its own. The merge this replaced
 * paired the edition's subsections with the English by position, and lost text
 * in every case below with no check noticing.
 */
describe('a reply without the subsections of the source', () => {
  type Sub = [heading: string, body: string, nested?: Sub[]];
  const translateSection = jest.fn();
  const processor = new FileProcessor(
    { translateSection, translateFullDocument: jest.fn() } as any,
    false
  );

  const render = (subs: Sub[], marker = '###'): string =>
    subs
      .map(([heading, body, nested = []]) =>
        [`${marker} ${heading}`, body, render(nested, `${marker}#`)].filter(Boolean).join('\n\n')
      )
      .join('\n\n');
  const english = (subs: Sub[], parent = 'Returns', text = 'Text.') =>
    `# Title\n\nIntro.\n\n## ${parent}\n\n${text}\n\n${render(subs)}\n`;
  const quote = (text: string) => `'${text.replace(/'/g, () => "''")}'`;
  const edition = (subs: Sub[], map: Record<string, string>) =>
    `---\ntranslation:\n  title: 标题\n  headings:\n    Returns: 收益\n` +
    Object.entries(map)
      .map(([key, value]) => `    ${quote(`Returns::${key}`)}: ${quote(value)}\n`)
      .join('') +
    `---\n\n# 标题\n\n介绍。\n\n## 收益\n\n正文。\n\n${render(subs)}\n`;

  /** One subsection's translation, recognisable as fresh: `译<…>` around each paragraph. */
  const fresh = (text: string) =>
    text
      .split('\n\n')
      .map((part) =>
        part.replace(/^(#+ )?([^]*)$/, (_all, marker = '', rest) => `${marker}译<${rest}>`)
      )
      .join('\n\n');

  const sync = async (o: {
    before: Sub[];
    after: Sub[];
    target: Sub[];
    map?: Record<string, string>;
    parent?: string;
    text?: string;
    reply?: string;
  }) => {
    const dropped: string[] = [];
    translateSection.mockReset();
    // The first call asks for the whole section; the others for one piece of it.
    translateSection.mockResolvedValueOnce({
      success: true,
      translatedSection: o.reply ?? '## 收益\n\n新正文。',
    });
    translateSection.mockImplementation(async ({ newEnglish, englishSection }) => ({
      success: true,
      translatedSection: fresh(newEnglish ?? englishSection),
    }));
    const out = await processor.processSectionBased(
      english(o.before, o.parent),
      english(o.after, o.parent, o.text),
      edition(o.target, o.map ?? {}),
      'lectures/returns.md',
      'en',
      'zh-cn',
      undefined,
      undefined,
      undefined,
      (heading) => dropped.push(heading)
    );
    const [own, ...rest] = out.split('\n## 收益\n\n')[1].trim().split('\n\n');
    return {
      own,
      body: rest.join('\n\n'),
      map: Object.fromEntries([...extractHeadingMap(out)].slice(1)),
      modes: translateSection.mock.calls.slice(1).map(([request]) => request.mode),
      dropped,
    };
  };

  const ONE: Sub = ['One', 'One body.'];
  const TWO: Sub = ['Two', 'Two body.'];
  const NEW: Sub = ['Zero', 'Zero body.'];
  const UN: Sub = ['一', '一的译文。'];
  const DEUX: Sub = ['二', '二的译文。'];
  const FOUR: Sub = ['Four', 'Four body.'];
  const QUATRE: Sub = ['四', '四的译文。'];
  const MAP = { One: '一', Two: '二' };
  const FRESH: Sub = ['译<Zero>', '译<Zero body.>'];

  it.each<[string, Sub[], Sub[], string[]]>([
    ['added ahead of the others', [NEW, ONE, TWO], [FRESH, UN, DEUX], ['new']],
    ['added between them', [ONE, NEW, TWO], [UN, FRESH, DEUX], ['new']],
    ['added last', [ONE, TWO, NEW], [UN, DEUX, FRESH], ['new']],
    ['put in the place of another', [NEW, TWO], [FRESH, DEUX], ['new']],
    ['rewritten', [['One', 'Rewritten.'], TWO], [['一', '译<Rewritten.>'], DEUX], ['update']],
    ['moved', [TWO, ONE], [DEUX, UN], []],
    ['deleted ahead of another', [TWO], [DEUX], []],
  ])('is right when a subsection is %s', async (_case, after, expected, modes) => {
    const out = await sync({ before: [ONE, TWO], after, target: [UN, DEUX], map: MAP });

    expect(out.own).toBe('正文。');
    expect(out.body).toBe(render(expected));
    expect(out.modes).toEqual(modes);
    expect(out.dropped).toEqual([]);
    expect(out.map).toEqual(
      Object.fromEntries(after.map(([heading], i) => [`Returns::${heading}`, expected[i][0]]))
    );
  });

  it('gives the update of a rewritten subsection its old English and its own translation', async () => {
    await sync({
      before: [ONE, TWO],
      after: [ONE, ['Two', 'Rewritten.']],
      target: [UN, DEUX],
      map: MAP,
    });

    expect(translateSection.mock.calls[1][0]).toMatchObject({
      mode: 'update',
      oldEnglish: render([TWO]),
      newEnglish: '### Two\n\nRewritten.',
      currentTranslation: render([DEUX]),
    });
  });

  // Read as the section's own text, each of these replies would replace it.
  it.each([
    ['only the rewritten subsection', '### 二\n\n二新文。'],
    [
      'every subsection as a section',
      '## 收益\n\n新正文。\n\n## 一\n\n一文。\n\n## 二\n\n二新文。',
    ],
  ])('keeps the section’s own text when the reply is %s', async (_case, reply) => {
    const out = await sync({
      before: [ONE, TWO],
      after: [ONE, ['Two', 'Rewritten.']],
      target: [UN, DEUX],
      map: MAP,
      reply,
    });

    expect(out.own).toBe('正文。');
    expect(out.body).toBe(render([UN, ['二', '译<Rewritten.>']]));
  });

  it('translates the section’s own text on its own when it changed', async () => {
    const out = await sync({
      before: [ONE, TWO],
      after: [ONE, TWO],
      target: [UN, DEUX],
      map: MAP,
      text: 'New text.',
      reply: '### 二\n\n二新文。',
    });

    expect(out.own).toBe('译<New text.>');
    expect(out.body).toBe(render([UN, DEUX]));
    expect(translateSection.mock.calls).toHaveLength(2);
    expect(translateSection.mock.calls[1][0]).toMatchObject({
      mode: 'update',
      oldEnglish: '## Returns\n\nText.',
      newEnglish: '## Returns\n\nNew text.',
      currentTranslation: '## 收益\n\n正文。',
    });
  });

  it('does the same one level down, and keeps the text above it', async () => {
    const out = await sync({
      before: [
        ['One', 'One body.', [TWO, FOUR]],
        ['Three', 'Three body.'],
      ],
      after: [
        ['One', 'One body.', [NEW, TWO, FOUR]],
        ['Three', 'Three body.', [NEW]],
      ],
      // 四 and 二 the other way round, so that position would pair them wrongly.
      target: [
        ['一', '一的译文。', [QUATRE, DEUX]],
        ['三', '三的译文。'],
      ],
      map: { One: '一', 'One::Two': '二', 'One::Four': '四', Three: '三' },
      // As many subsections as the source, with another structure under them.
      reply: '## 收益\n\n新正文。\n\n### 甲\n\n甲文。\n\n### 乙\n\n乙文。',
    });

    expect(out.body).toBe(
      render([
        ['一', '一的译文。', [FRESH, DEUX, QUATRE]],
        ['三', '三的译文。', [FRESH]],
      ])
    );
    expect(out.modes).toEqual(['new', 'new']);
    expect(out.map['Returns::One::Zero']).toBe('译<Zero>');
    expect(out.map['Returns::One::Two']).toBe('二');
  });

  it('translates a new subsection and the ones under it', async () => {
    const out = await sync({
      before: [ONE],
      after: [['Zero', 'Zero body.', [TWO]], ONE],
      target: [UN],
      map: { One: '一' },
    });

    expect(out.body).toBe(
      render([['译<Zero>', '译<Zero body.>', [['译<Two>', '译<Two body.>']]], UN])
    );
  });

  it('pairs by position only where the map and the ids say nothing', async () => {
    // 二 was given another heading by hand, and the map was not updated.
    const retitled: Sub = ['第二节', '二的译文。'];
    const out = await sync({
      before: [ONE, TWO],
      after: [NEW, ONE, TWO],
      target: [UN, retitled],
      map: MAP,
    });

    expect(out.body).toBe(render([FRESH, UN, retitled]));
    expect(out.modes).toEqual(['new']);
  });

  it.each<[string, Sub[], Sub[]]>([
    // Two is mapped to 二, so One, missing by hand, may not take its place.
    [
      'that the map gives to another',
      [DEUX, ['补充', '编者所加。']],
      [['译<One>', '译<One body.>'], DEUX],
    ],
    // The numbers differ, so position says nothing.
    [
      'when the edition holds a different number',
      [['补充', '编者所加。']],
      [
        ['译<One>', '译<One body.>'],
        ['译<Two>', '译<Two body.>'],
      ],
    ],
  ])('never takes a subsection by position %s', async (_case, target, expected) => {
    const out = await sync({
      before: [ONE, TWO],
      after: [NEW, ONE, TWO],
      target,
      map: MAP,
    });

    expect(out.body).toBe(render([FRESH, ...expected]));
    // An editor's own subsection cannot be placed, so the PR has to name it.
    expect(out.dropped).toEqual(['补充']);
  });

  // The map has one key for both, with the last one's translation.
  it.each([
    ['the same translation', '练习', '练习'],
    ['different translations', '习题', '练习'],
  ])('keeps subsections that share a heading apart, with %s', async (_case, first, second) => {
    const before: Sub[] = [
      ['Exercise', 'First.'],
      ['Exercise', 'Second.'],
    ];
    const target: Sub[] = [
      [first, '第一。'],
      [second, '第二。'],
    ];
    const out = await sync({
      before,
      after: [...before, NEW],
      target,
      map: { Exercise: second },
    });

    expect(out.body).toBe(render([...target, FRESH]));
    expect(out.modes).toEqual(['new']);
  });

  // These two headings have one id between them, since an id keeps no symbols.
  const MORE: Sub = ['Case $b > 1$', 'More.'];
  const LESS: Sub = ['Case $b < 1$', 'Less.'];
  const DUO: Sub = ['情形 $b > 1$', '大于。'];
  const SHAO: Sub = ['情形 $b < 1$', '小于。'];
  const EQUAL: Sub = ['Case $b = 1$', 'Equal.'];
  it.each<[string, Sub[], Sub[], string[]]>([
    ['the first is deleted', [LESS], [SHAO], []],
    ['they are swapped', [LESS, MORE], [SHAO, DUO], []],
    [
      'a third is added ahead of them',
      [EQUAL, MORE, LESS],
      [['译<Case $b = 1$>', '译<Equal.>'], DUO, SHAO],
      ['new'],
    ],
    // $b = 1$ takes the place of the deleted $b < 1$, not of the rewritten one.
    [
      'one is rewritten behind a new one',
      [EQUAL, ['Case $b > 1$', 'Rewritten.']],
      [
        ['译<Case $b = 1$>', '译<Equal.>'],
        ['情形 $b > 1$', '译<Rewritten.>'],
      ],
      ['update', 'update'],
    ],
  ])(
    'tells headings apart that differ only in symbols, when %s',
    async (_c, after, want, modes) => {
      const out = await sync({
        before: [MORE, LESS],
        after,
        target: [DUO, SHAO],
        map: { 'Case $b > 1$': DUO[0], 'Case $b < 1$': SHAO[0] },
      });

      expect(out.body).toBe(render(want));
      expect(out.modes).toEqual(modes);
      expect(out.map).toEqual(
        Object.fromEntries(after.map(([heading], i) => [`Returns::${heading}`, want[i][0]]))
      );
    }
  );

  it('keeps the second of two that share a heading when the first is deleted', async () => {
    const out = await sync({
      before: [
        ['Exercise', 'First.'],
        ['Exercise', 'Second.'],
      ],
      after: [['Exercise', 'Second.']],
      target: [
        ['习题', '第一。'],
        ['练习', '第二。'],
      ],
      map: { Exercise: '练习' },
    });

    expect(out.body).toBe(render([['练习', '第二。']]));
    expect(out.modes).toEqual([]);
  });

  it('takes the new heading when only the heading changed, and keeps what is under it', async () => {
    const out = await sync({
      before: [['Case $b > 1$', 'Text.', [TWO, FOUR]]],
      after: [['Case $b < 1$', 'Text.', [TWO, FOUR]]],
      // 四 and 二 the other way round, so that position would pair them wrongly.
      target: [['情形 $b > 1$', '文。', [QUATRE, DEUX]]],
      map: {
        'Case $b > 1$': '情形 $b > 1$',
        'Case $b > 1$::Two': '二',
        'Case $b > 1$::Four': '四',
      },
    });

    expect(out.body).toBe(render([['译<Case $b < 1$>', '译<Text.>', [DEUX, QUATRE]]]));
    expect(out.modes).toEqual(['update']);
  });

  it('does not report a subsection that the edition already had and is written again', async () => {
    const out = await sync({
      before: [ONE],
      after: [NEW, ONE],
      target: [['译<Zero>', '旧译文。'], UN],
      map: { Zero: '译<Zero>', One: '一' },
    });

    expect(out.body).toBe(render([FRESH, UN]));
    expect(out.dropped).toEqual([]);
  });

  // String.prototype.replace reads these in a replacement string.
  it.each(['$1', '$&', '$`', "$'", '$$'])(
    'writes a heading that contains %s as it is',
    async (p) => {
      const heading = `总回报 ${p}+r$`;
      const out = await sync({
        before: [ONE],
        after: [NEW, ['One', 'Rewritten.']],
        target: [[heading, '一的译文。']],
        map: { One: heading },
      });

      expect(out.body).toBe(render([FRESH, [heading, '译<Rewritten.>']]));
    }
  );

  // The map's keys have no roles in them, so the path must have none either (#171).
  it('finds the edition’s subsections under a parent heading that carries a role', async () => {
    const out = await sync({
      parent: '{index}`Returns <single: Returns>`',
      before: [ONE, TWO],
      after: [NEW, ONE, TWO],
      // Listed the other way round, so that position would pair them wrongly.
      target: [DEUX, UN],
      map: MAP,
    });

    expect(out.body).toBe(render([FRESH, UN, DEUX]));
  });

  it('keeps everything in a reply that adds a heading to the subsection it was asked for', async () => {
    translateSection.mockReset();
    translateSection
      .mockResolvedValueOnce({ success: true, translatedSection: '## 收益\n\n新正文。' })
      .mockResolvedValueOnce({
        success: true,
        translatedSection: '### 零\n\n甲。\n\n#### 多出的标题\n\n乙。',
      });

    const out = await processor.processSectionBased(
      english([ONE]),
      english([NEW, ONE]),
      edition([UN], { One: '一' }),
      'lectures/returns.md',
      'en',
      'zh-cn'
    );

    expect(out).toContain('### 零\n\n甲。\n\n#### 多出的标题\n\n乙。\n\n### 一\n\n一的译文。');
    expect(extractHeadingMap(out).get('Returns::One')).toBe('一');
  });

  it('moves a subsection to the level the source gave it', async () => {
    const before = english([ONE]).replace('### One', '#### One');
    const target = edition([UN], { One: '一' }).replace('### 一', '#### 一');
    translateSection.mockReset();
    translateSection
      .mockResolvedValueOnce({ success: true, translatedSection: '## 收益\n\n新正文。' })
      .mockResolvedValueOnce({ success: true, translatedSection: '### 一\n\n甲。' });

    const out = await processor.processSectionBased(
      before,
      english([ONE]),
      target,
      'lectures/returns.md',
      'en',
      'zh-cn'
    );

    expect(out).toContain('\n### 一\n\n甲。');
  });

  it('gives a new subsection the level it has in the source, whatever the reply used', async () => {
    translateSection.mockReset();
    translateSection
      .mockResolvedValueOnce({ success: true, translatedSection: '## 收益\n\n新正文。' })
      .mockResolvedValueOnce({ success: true, translatedSection: '## 零\n\n甲。' });

    const out = await processor.processSectionBased(
      english([ONE]),
      english([NEW, ONE]),
      edition([UN], { One: '一' }),
      'lectures/returns.md',
      'en',
      'zh-cn'
    );

    expect(out).toContain('\n### 零\n\n甲。\n\n### 一\n');
  });

  it.each([
    ['new', [NEW, ONE]],
    ['modified', [['One', 'Rewritten.']]],
  ] as [string, Sub[]][])(
    'fails the file when a %s subsection cannot be translated',
    async (kind, after) => {
      for (const [reply, reason] of [
        [{ success: false, error: 'overloaded' }, 'overloaded'],
        // Its first line would be taken for the heading, and lost.
        [{ success: true, translatedSection: '没有标题的正文。' }, 'the reply has no heading'],
        [{ success: true, translatedSection: '###\n\n正文。' }, 'the reply has no heading'],
      ] as const) {
        translateSection.mockReset();
        translateSection
          .mockResolvedValueOnce({ success: true, translatedSection: '## 收益\n\n新正文。' })
          .mockResolvedValueOnce(reply);

        await expect(
          processor.processSectionBased(
            english([ONE]),
            english(after),
            edition([UN], { One: '一' }),
            'lectures/returns.md',
            'en',
            'zh-cn'
          )
        ).rejects.toThrow(new RegExp(`${kind} section "### .*": ${reason}`));
      }
    }
  );

  it('makes no further call when the reply has them all', async () => {
    const out = await sync({
      before: [ONE],
      after: [NEW, ONE],
      target: [UN],
      map: { One: '一' },
      reply: '## 收益\n\n新正文。\n\n### 零\n\n零文。\n\n### 一\n\n一的译文。',
    });

    expect(out.body).toBe(render([['零', '零文。'], UN]));
    expect(out.modes).toEqual([]);
  });
});
