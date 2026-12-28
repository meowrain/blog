import { Injectable, Optional } from '@nestjs/common';
import { asDisplayString } from '../common/validators';
import { promises as fs } from 'fs';
import path from 'path';
import { ContentIndexService } from '../common/content-index.service';
import { GenericFrontmatter } from '../common/generic-frontmatter.service';
import { PATHS } from '../common/constants';
import { categoryOf, toDisplayCategory } from '../common/path.util';

export type LintLevel = 'error' | 'warn' | 'info';

export interface LintIssue {
  /** Machine-readable rule id. */
  rule: LintRule;
  level: LintLevel;
  /** Collection the issue belongs to: posts | notes | projects | about | friends | sponsors | config. */
  collection: string;
  /** File path relative to the collection root. */
  path: string;
  title: string;
  message: string;
  /** Optional extra context for the UI (e.g. duplicate value). */
  detail?: string;
}

export type LintRule =
  | 'category-dir-mismatch'
  | 'category-empty'
  | 'tag-case-duplicate'
  | 'series-order-duplicate'
  | 'series-order-gap'
  | 'series-order-invalid'
  | 'description-empty'
  | 'title-empty'
  | 'published-invalid'
  | 'frontmatter-invalid'
  | 'series-total-small'
  | 'note-empty'
  | 'project-url-missing'
  | 'project-status-invalid'
  | 'json-invalid';

export interface LintReport {
  generatedAt: string;
  total: number;
  counts: { error: number; warn: number; info: number };
  issues: LintIssue[];
  byRule: { rule: LintRule; count: number; level: LintLevel }[];
  byCollection: { collection: string; count: number }[];
}

/**
 * Read-only content health checks. Nothing here writes files: issues are
 * hints shown in the admin panel so the author can decide what to fix.
 */
@Injectable()
export class LintService {
  constructor(
    private readonly contentIndexService: ContentIndexService,
    // Collection directories default to PATHS; tests can override per instance.
    @Optional()
    dirs?: {
      notes: string;
      projects: string;
      friends: string;
      sponsors: string;
    },
  ) {
    this.dirs = dirs ?? {
      notes: PATHS.NOTES_DIR,
      projects: PATHS.PROJECTS_DIR,
      friends: PATHS.FRIENDS_DIR,
      sponsors: PATHS.SPONSORS_DIR,
    };
  }

  private readonly dirs: {
    notes: string;
    projects: string;
    friends: string;
    sponsors: string;
  };

  async run(collections?: string[]): Promise<LintReport> {
    const wanted =
      collections && collections.length > 0 ? new Set(collections) : null;
    const issues: LintIssue[] = [];
    const frontmatterReader = new GenericFrontmatter();

    if (!wanted || wanted.has('posts')) {
      issues.push(...(await this.lintPosts()));
    }
    if (!wanted || wanted.has('notes')) {
      issues.push(...(await this.lintNotes(frontmatterReader)));
    }
    if (!wanted || wanted.has('projects')) {
      issues.push(...(await this.lintProjects(frontmatterReader)));
    }
    if (!wanted || wanted.has('friends')) {
      issues.push(
        ...(await this.lintJson(this.dirs.friends, 'friends', 'url')),
      );
    }
    if (!wanted || wanted.has('sponsors')) {
      issues.push(
        ...(await this.lintJson(this.dirs.sponsors, 'sponsors', 'date')),
      );
    }

    const ruleSort: Record<LintLevel, number> = { error: 0, warn: 1, info: 2 };
    issues.sort(
      (a, b) =>
        ruleSort[a.level] - ruleSort[b.level] ||
        a.collection.localeCompare(b.collection) ||
        a.path.localeCompare(b.path),
    );

    const ruleCounts = new Map<
      LintRule,
      { rule: LintRule; count: number; level: LintLevel }
    >();
    const collectionCounts = new Map<string, number>();
    for (const issue of issues) {
      const existing = ruleCounts.get(issue.rule);
      if (existing) existing.count += 1;
      else
        ruleCounts.set(issue.rule, {
          rule: issue.rule,
          count: 1,
          level: issue.level,
        });
      collectionCounts.set(
        issue.collection,
        (collectionCounts.get(issue.collection) ?? 0) + 1,
      );
    }

    return {
      generatedAt: new Date().toISOString(),
      total: issues.length,
      counts: {
        error: issues.filter((i) => i.level === 'error').length,
        warn: issues.filter((i) => i.level === 'warn').length,
        info: issues.filter((i) => i.level === 'info').length,
      },
      issues,
      byRule: Array.from(ruleCounts.values()).sort((a, b) => b.count - a.count),
      byCollection: Array.from(collectionCounts, ([collection, count]) => ({
        collection,
        count,
      })).sort((a, b) => b.count - a.count),
    };
  }

  private async lintPosts(): Promise<LintIssue[]> {
    const items = await this.contentIndexService.getItems();
    const issues: LintIssue[] = [];

    // 1. Tag casing duplicates across the whole blog.
    const tagGroups = new Map<string, Map<string, number>>();
    for (const item of items) {
      for (const tag of item.frontmatter.tags) {
        const key = tag.toLowerCase();
        if (!tagGroups.has(key)) tagGroups.set(key, new Map());
        const group = tagGroups.get(key)!;
        group.set(tag, (group.get(tag) ?? 0) + 1);
      }
    }
    const duplicateTags = new Map<string, string[]>();
    for (const [, group] of tagGroups) {
      if (group.size > 1) {
        const variants = Array.from(group.keys()).sort();
        for (const variant of variants) {
          duplicateTags.set(variant, variants);
        }
      }
    }

    // 2. Series order bookkeeping.
    const series = new Map<
      string,
      { path: string; title: string; order?: number; total?: number }[]
    >();
    for (const item of items) {
      const fm = item.frontmatter;
      const title = fm.title || path.posix.basename(item.relativePath);
      const category = fm.category;

      // Category vs directory.
      const dirCategory = toDisplayCategory(categoryOf(item.relativePath));
      const declared = Array.isArray(category)
        ? category.map((c) => toDisplayCategory(c)).filter(Boolean)
        : category
          ? [toDisplayCategory(category)]
          : [];
      if (declared.length === 0 && dirCategory) {
        issues.push({
          rule: 'category-empty',
          level: 'warn',
          collection: 'posts',
          path: item.relativePath,
          title,
          message: `frontmatter 没有写 category，但文章位于分类目录「${toDisplayCategory(dirCategory)}」下`,
        });
      } else if (
        dirCategory &&
        declared.length > 0 &&
        !declared.some((c) => c === dirCategory)
      ) {
        issues.push({
          rule: 'category-dir-mismatch',
          level: 'warn',
          collection: 'posts',
          path: item.relativePath,
          title,
          message: `category 是「${declared.join(' / ')}」，与所在目录「${dirCategory}」不一致`,
        });
      }

      // Tag casing duplicates on this article.
      const seenTags = new Set<string>();
      for (const tag of fm.tags) {
        const variants = duplicateTags.get(tag);
        if (variants && !seenTags.has(tag)) {
          seenTags.add(tag);
          issues.push({
            rule: 'tag-case-duplicate',
            level: 'info',
            collection: 'posts',
            path: item.relativePath,
            title,
            message: `标签「${tag}」存在大小写/写法不同的重复版本：${variants.join('、')}`,
            detail: variants.join(', '),
          });
        }
      }

      if (!fm.description || !fm.description.trim()) {
        issues.push({
          rule: 'description-empty',
          level: 'info',
          collection: 'posts',
          path: item.relativePath,
          title,
          message: 'description 为空，文章列表和 SEO 摘要会缺少简介',
        });
      }

      if (!fm.title || !fm.title.trim()) {
        issues.push({
          rule: 'title-empty',
          level: 'error',
          collection: 'posts',
          path: item.relativePath,
          title: item.relativePath,
          message: '缺少 title，Astro 构建会失败',
        });
      }

      if (fm.published && Number.isNaN(new Date(fm.published).getTime())) {
        issues.push({
          rule: 'published-invalid',
          level: 'error',
          collection: 'posts',
          path: item.relativePath,
          title,
          message: `published 不是有效日期：${fm.published}`,
        });
      }

      if (fm.series) {
        if (!series.has(fm.series)) series.set(fm.series, []);
        series.get(fm.series)!.push({
          path: item.relativePath,
          title,
          order: fm.seriesOrder,
          total: fm.seriesTotal,
        });
      }
    }

    for (const [seriesName, entries] of series) {
      const byOrder = new Map<number, typeof entries>();
      for (const entry of entries) {
        if (entry.order === undefined) continue;
        if (
          !Number.isFinite(entry.order) ||
          entry.order < 1 ||
          !Number.isInteger(entry.order)
        ) {
          issues.push({
            rule: 'series-order-invalid',
            level: 'warn',
            collection: 'posts',
            path: entry.path,
            title: entry.title,
            message: `系列「${seriesName}」的 seriesOrder=${entry.order} 不是正整数`,
          });
          continue;
        }
        if (!byOrder.has(entry.order)) byOrder.set(entry.order, []);
        byOrder.get(entry.order)!.push(entry);
      }

      for (const [order, dupes] of byOrder) {
        if (dupes.length > 1) {
          for (const entry of dupes) {
            issues.push({
              rule: 'series-order-duplicate',
              level: 'warn',
              collection: 'posts',
              path: entry.path,
              title: entry.title,
              message: `系列「${seriesName}」里 seriesOrder ${order} 重复：${dupes.map((d) => d.title).join('、')}`,
              detail: dupes.map((d) => d.path).join(', '),
            });
          }
        }
      }

      const declaredOrders = Array.from(byOrder.keys()).sort((a, b) => a - b);
      if (declaredOrders.length > 0) {
        const max = declaredOrders[declaredOrders.length - 1];
        const total = Math.max(...entries.map((e) => e.total ?? 0), max) || max;
        for (let n = 1; n <= total; n += 1) {
          if (!byOrder.has(n)) {
            // Point at the first chapter sorted to keep the report actionable.
            const anchor = entries[0];
            issues.push({
              rule: 'series-order-gap',
              level: 'info',
              collection: 'posts',
              path: anchor.path,
              title: anchor.title,
              message: `系列「${seriesName}」缺少 seriesOrder ${n}（已有 ${declaredOrders.join(', ')}）`,
              detail: seriesName,
            });
          }
        }
      }

      for (const entry of entries) {
        if (entry.total !== undefined) {
          if (
            entry.total <
            Math.max(1, declaredOrders[declaredOrders.length - 1] ?? 0)
          ) {
            issues.push({
              rule: 'series-total-small',
              level: 'warn',
              collection: 'posts',
              path: entry.path,
              title: entry.title,
              message: `seriesTotal=${entry.total} 小于已出现的最大章节号 ${declaredOrders[declaredOrders.length - 1]}`,
            });
          }
        }
      }
    }

    return issues;
  }

  private async lintNotes(reader: GenericFrontmatter): Promise<LintIssue[]> {
    return this.scanMarkdownDir(
      this.dirs.notes,
      'notes',
      reader,
      (fm, issue) => {
        const title =
          typeof fm.title === 'string' && fm.title.trim()
            ? fm.title
            : issue.path;
        if (
          !fm.published ||
          Number.isNaN(new Date(asDateString(fm.published)).getTime())
        ) {
          issue({
            rule: 'published-invalid',
            level: 'error',
            path: issue.path,
            title,
            message: '碎碎念缺少有效的 published 日期',
          });
        }
        if (
          fm.unlockAt &&
          Number.isNaN(new Date(asDateString(fm.unlockAt)).getTime())
        ) {
          issue({
            rule: 'published-invalid',
            level: 'warn',
            path: issue.path,
            title,
            message: `unlockAt 不是有效日期：${asDateString(fm.unlockAt)}`,
          });
        }
        if (!issue.content.trim()) {
          issue({
            rule: 'note-empty',
            level: 'info',
            path: issue.path,
            title,
            message: '碎碎念正文为空',
          });
        }
      },
    );
  }

  private async lintProjects(reader: GenericFrontmatter): Promise<LintIssue[]> {
    return this.scanMarkdownDir(
      this.dirs.projects,
      'projects',
      reader,
      (fm, issue) => {
        const title =
          typeof fm.title === 'string' && fm.title ? fm.title : issue.path;
        if (!fm.title || !asDisplayString(fm.title).trim()) {
          issue({
            rule: 'title-empty',
            level: 'error',
            path: issue.path,
            title,
            message: '项目缺少 title',
          });
        }
        if (
          fm.published &&
          Number.isNaN(new Date(asDateString(fm.published)).getTime())
        ) {
          issue({
            rule: 'published-invalid',
            level: 'warn',
            path: issue.path,
            title,
            message: `published 不是有效日期：${asDateString(fm.published)}`,
          });
        }
        const status: string | undefined =
          fm.status === undefined ? undefined : asDisplayString(fm.status);
        if (
          status !== undefined &&
          !['active', 'wip', 'archived'].includes(status)
        ) {
          issue({
            rule: 'project-status-invalid',
            level: 'warn',
            path: issue.path,
            title,
            message: `status 只能是 active / wip / archived（当前 ${status}）`,
          });
        }
      },
    );
  }

  private async lintJson(
    dir: string,
    collection: string,
    requiredKey: string,
  ): Promise<LintIssue[]> {
    const issues: LintIssue[] = [];
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return issues;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const raw = await fs.readFile(path.join(dir, entry.name), 'utf-8');
        const data = JSON.parse(raw) as Record<string, unknown>;
        const name = typeof data.name === 'string' ? data.name : entry.name;
        if (!data.name || typeof data.name !== 'string' || !data.name.trim()) {
          issues.push({
            rule: 'title-empty',
            level: 'error',
            collection,
            path: entry.name,
            title: name,
            message: '缺少 name',
          });
        }
        const required = data[requiredKey];
        if (typeof required !== 'string' || !required.trim()) {
          issues.push({
            rule:
              requiredKey === 'url'
                ? 'project-url-missing'
                : 'published-invalid',
            level: 'warn',
            collection,
            path: entry.name,
            title: name,
            message: `缺少 ${requiredKey}`,
          });
        }
      } catch (error) {
        issues.push({
          rule: 'json-invalid',
          level: 'error',
          collection,
          path: entry.name,
          title: entry.name,
          message: `JSON 解析失败：${(error as Error).message}`,
        });
      }
    }
    return issues;
  }

  private async scanMarkdownDir(
    dir: string,
    collection: string,
    reader: GenericFrontmatter,
    check: (
      fm: Record<string, unknown>,
      issue: ((
        issue: Omit<LintIssue, 'collection'> & {
          path?: string;
          content?: string;
        },
      ) => void) & {
        path: string;
        content: string;
      },
    ) => void,
  ): Promise<LintIssue[]> {
    const issues: LintIssue[] = [];
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return issues;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md'))
        continue;
      try {
        const raw = await fs.readFile(path.join(dir, entry.name), 'utf-8');
        const parsed = reader.parse(raw);
        const reporter = Object.assign(
          (issue: Omit<LintIssue, 'collection'>) => {
            issues.push({
              collection,
              ...issue,
              path: issue.path || entry.name,
            });
          },
          { path: entry.name, content: parsed.content },
        );
        check(parsed.frontmatter, reporter);
      } catch (error) {
        issues.push({
          rule: 'frontmatter-invalid',
          level: 'error',
          collection,
          path: entry.name,
          title: entry.name,
          message: `frontmatter 解析失败：${(error as Error).message}`,
        });
      }
    }
    return issues;
  }
}

function asDateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value : '';
}
