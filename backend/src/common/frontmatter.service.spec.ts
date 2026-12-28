import { BadRequestException } from '@nestjs/common';
import { FrontmatterService } from './frontmatter.service';

describe('FrontmatterService field preservation', () => {
  const service = new FrontmatterService();

  const sample = `---
title: 系列文章
published: 2025-09-18T00:00:00
updated: 2026-01-02T10:00:00
description: 简介
image: https://example.com/a.png
thumb: /covers/a.webp
tags: [Java, JUC]
category: Java/JUC
draft: false
lang: zh_CN
pinned: true
series: 并发
seriesOrder: 2
seriesTotal: 10
prevTitle: 上一章
prevSlug: prev
nextTitle: 下一章
nextSlug: next
customField: keep-me
nested:
  a: 1
---

正文内容
`;

  it('parses every schema field including series/pinned/thumb/updated', () => {
    const parsed = service.parseFrontmatter(sample);

    expect(parsed.frontmatter.title).toBe('系列文章');
    expect(parsed.frontmatter.updated).toContain('2026-01-02');
    expect(parsed.frontmatter.thumb).toBe('/covers/a.webp');
    expect(parsed.frontmatter.pinned).toBe(true);
    expect(parsed.frontmatter.series).toBe('并发');
    expect(parsed.frontmatter.seriesOrder).toBe(2);
    expect(parsed.frontmatter.seriesTotal).toBe(10);
    expect(parsed.frontmatter.extra).toMatchObject({
      prevTitle: '上一章',
      prevSlug: 'prev',
      nextTitle: '下一章',
      nextSlug: 'next',
      customField: 'keep-me',
      nested: { a: 1 },
    });
    expect(parsed.content).toContain('正文内容');
  });

  it('keeps unknown and schema fields when rewriting only one field', () => {
    const parsed = service.parseFrontmatter(sample);
    const merged = service.mergeFrontmatter(parsed.frontmatter, {
      title: '新标题',
    });
    const output = service.writeFrontmatter({
      frontmatter: merged,
      content: parsed.content,
    });
    const reparsed = service.parseFrontmatter(output);

    expect(reparsed.frontmatter.title).toBe('新标题');
    expect(reparsed.frontmatter.thumb).toBe('/covers/a.webp');
    expect(reparsed.frontmatter.pinned).toBe(true);
    expect(reparsed.frontmatter.series).toBe('并发');
    expect(reparsed.frontmatter.seriesOrder).toBe(2);
    expect(reparsed.frontmatter.seriesTotal).toBe(10);
    expect(reparsed.frontmatter.updated).toContain('2026-01-02');
    expect(reparsed.frontmatter.extra).toEqual(parsed.frontmatter.extra);
  });

  it('supports array categories and preserves the array form', () => {
    const markdown = `---
title: 多分类
published: 2024-01-01
category: [Java, Go]
tags: []
---

body
`;
    const parsed = service.parseFrontmatter(markdown);
    expect(parsed.frontmatter.category).toEqual(['Java', 'Go']);

    const output = service.writeFrontmatter({
      frontmatter: service.mergeFrontmatter(parsed.frontmatter, {
        draft: true,
      }),
      content: parsed.content,
    });
    expect(service.parseFrontmatter(output).frontmatter.category).toEqual([
      'Java',
      'Go',
    ]);
  });

  it('clears optional fields with null and keeps them when undefined', () => {
    const parsed = service.parseFrontmatter(sample);

    const cleared = service.mergeFrontmatter(parsed.frontmatter, {
      updated: null,
      seriesOrder: null,
      seriesTotal: null,
    });
    expect(cleared.updated).toBeUndefined();
    expect(cleared.seriesOrder).toBeUndefined();
    expect(cleared.seriesTotal).toBeUndefined();

    const output = service.writeFrontmatter({
      frontmatter: cleared,
      content: parsed.content,
    });
    const reparsed = service.parseFrontmatter(output);
    expect(reparsed.frontmatter.updated).toBeUndefined();
    expect(reparsed.frontmatter.seriesOrder).toBeUndefined();
    expect(reparsed.frontmatter.seriesTotal).toBeUndefined();
    expect(reparsed.frontmatter.thumb).toBe('/covers/a.webp');
  });

  it('parseFrontmatterOnly reads the same fields without the body', () => {
    const fm = service.parseFrontmatterOnly(sample);
    expect(fm.series).toBe('并发');
    expect(fm.thumb).toBe('/covers/a.webp');
    expect(fm.extra?.customField).toBe('keep-me');
  });

  it('rejects invalid series order / total values', () => {
    const parsed = service.parseFrontmatter(sample);
    expect(() =>
      service.writeFrontmatter({
        frontmatter: { ...parsed.frontmatter, seriesTotal: 0 },
        content: '',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      service.writeFrontmatter({
        frontmatter: { ...parsed.frontmatter, seriesOrder: Number.NaN },
        content: '',
      }),
    ).toThrow(BadRequestException);
  });

  it('defaults missing optional fields on files written before these fields existed', () => {
    const fm = service.parseFrontmatterOnly(`---
title: 老文章
published: 2023-01-01
---

body`);
    expect(fm.thumb).toBe('');
    expect(fm.pinned).toBe(false);
    expect(fm.series).toBe('');
    expect(fm.seriesOrder).toBeUndefined();
  });
});
