import { Injectable, Optional } from '@nestjs/common';
import { promises as fs } from 'fs';
import path from 'path';
import { ContentIndexService } from '../common/content-index.service';
import { FileService, BackupItem } from '../common/file.service';
import { PATHS, LIMITS } from '../common/constants';
import { GenericFrontmatter } from '../common/generic-frontmatter.service';

export interface SeriesSummary {
  name: string;
  count: number;
  published: number;
  drafts: number;
  latestPublished: string;
  orders: {
    path: string;
    title: string;
    seriesOrder?: number;
    published: string;
    draft: boolean;
  }[];
}

export interface DashboardStats {
  articles: {
    total: number;
    published: number;
    drafts: number;
    pinned: number;
    inSeries: number;
    withThumb: number;
    totalWords: number;
    recent: {
      path: string;
      title: string;
      published: string;
      updated?: string;
      draft: boolean;
      category: string | string[];
      series: string;
    }[];
  };
  notes: {
    total: number;
    published: number;
    drafts: number;
    pinned: number;
  };
  projects: {
    total: number;
    active: number;
    wip: number;
    archived: number;
    drafts: number;
  };
  friends: number;
  sponsors: number;
  categories: number;
  tags: number;
  series: SeriesSummary[];
  recentBackups: BackupItem[];
  health: {
    status: string;
    postsReadable: boolean;
    contentDirs: Record<string, boolean>;
    configFilePresent: boolean;
    backupRetentionDays: number;
    indexTtlMs: number;
  };
  generatedAt: string;
  lastContentUpdate: string | null;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly contentIndexService: ContentIndexService,
    private readonly fileService: FileService,
    /** Content directories; injectable so tests can point at temp folders. */
    @Optional()
    paths?: {
      NOTES_DIR: string;
      PROJECTS_DIR: string;
      FRIENDS_DIR: string;
      SPONSORS_DIR: string;
    },
  ) {
    this.paths = paths ?? {
      NOTES_DIR: PATHS.NOTES_DIR,
      PROJECTS_DIR: PATHS.PROJECTS_DIR,
      FRIENDS_DIR: PATHS.FRIENDS_DIR,
      SPONSORS_DIR: PATHS.SPONSORS_DIR,
    };
  }

  private readonly paths: {
    NOTES_DIR: string;
    PROJECTS_DIR: string;
    FRIENDS_DIR: string;
    SPONSORS_DIR: string;
  };

  async getStats(): Promise<DashboardStats> {
    const items = await this.contentIndexService.getItems();
    const { tags, categories } = await this.contentIndexService.aggregate();

    const published = items.filter((i) => !i.frontmatter.draft);
    const drafts = items.length - published.length;
    const pinned = items.filter((i) => i.frontmatter.pinned).length;
    const withThumb = items.filter((i) => i.frontmatter.thumb).length;

    const seriesMap = new Map<string, SeriesSummary>();
    for (const item of items) {
      const name = item.frontmatter.series;
      if (!name) continue;
      if (!seriesMap.has(name)) {
        seriesMap.set(name, {
          name,
          count: 0,
          published: 0,
          drafts: 0,
          latestPublished: '',
          orders: [],
        });
      }
      const entry = seriesMap.get(name)!;
      entry.count += 1;
      if (item.frontmatter.draft) entry.drafts += 1;
      else entry.published += 1;
      if (item.frontmatter.published > entry.latestPublished) {
        entry.latestPublished = item.frontmatter.published;
      }
      entry.orders.push({
        path: item.relativePath,
        title: item.frontmatter.title,
        seriesOrder: item.frontmatter.seriesOrder,
        published: item.frontmatter.published,
        draft: item.frontmatter.draft,
      });
    }
    const series = Array.from(seriesMap.values())
      .map((s) => ({
        ...s,
        orders: s.orders.sort((a, b) => {
          const ao = a.seriesOrder ?? Number.MAX_SAFE_INTEGER;
          const bo = b.seriesOrder ?? Number.MAX_SAFE_INTEGER;
          if (ao !== bo) return ao - bo;
          return a.published.localeCompare(b.published);
        }),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const notes = await this.countMarkdown(
      this.paths.NOTES_DIR,
      ['.md'],
      (fm) => ({
        draft: fm.draft === true,
        pinned: fm.pinned === true,
      }),
    );
    const projects = await this.countMarkdown(
      this.paths.PROJECTS_DIR,
      ['.md'],
      (fm) => ({
        draft: fm.draft === true,
        status: typeof fm.status === 'string' ? fm.status : 'active',
      }),
    );

    const friends = await this.countFiles(this.paths.FRIENDS_DIR);
    const sponsors = await this.countFiles(this.paths.SPONSORS_DIR);

    let recentBackups: BackupItem[] = [];
    try {
      recentBackups = (await this.fileService.listBackups(1, 8)).data;
    } catch {
      recentBackups = [];
    }

    const recent = [...items]
      .sort((a, b) => {
        const at =
          new Date(
            a.frontmatter.updated ?? a.frontmatter.published,
          ).getTime() || 0;
        const bt =
          new Date(
            b.frontmatter.updated ?? b.frontmatter.published,
          ).getTime() || 0;
        return bt - at;
      })
      .slice(0, 8)
      .map((item) => ({
        path: item.relativePath,
        title: item.frontmatter.title,
        published: item.frontmatter.published,
        updated: item.frontmatter.updated,
        draft: item.frontmatter.draft,
        category: item.frontmatter.category,
        series: item.frontmatter.series,
      }));

    const dirs: Record<string, string> = {
      posts: PATHS.POSTS_DIR,
      notes: this.paths.NOTES_DIR,
      projects: this.paths.PROJECTS_DIR,
      about: PATHS.ABOUT_DIR,
      friends: this.paths.FRIENDS_DIR,
      sponsors: this.paths.SPONSORS_DIR,
    };
    const contentDirs: Record<string, boolean> = {};
    for (const [key, dir] of Object.entries(dirs)) {
      contentDirs[key] = await this.isReadable(dir);
    }

    const latest = items.reduce<string | null>((acc, item) => {
      const stamp = item.frontmatter.updated ?? item.frontmatter.published;
      return !acc || stamp > acc ? stamp : acc;
    }, null);

    return {
      articles: {
        total: items.length,
        published: published.length,
        drafts,
        pinned,
        inSeries: items.filter((i) => i.frontmatter.series).length,
        withThumb,
        totalWords: items.reduce((sum, i) => sum + (i.size || 0), 0),
        recent,
      },
      notes,
      projects: {
        total: projects.total,
        active: projects.active,
        wip: projects.wip,
        archived: projects.archived,
        drafts: projects.drafts,
      },
      friends,
      sponsors,
      categories: categories.size,
      tags: tags.size,
      series,
      recentBackups,
      health: {
        status: 'ok',
        postsReadable: contentDirs.posts,
        contentDirs,
        configFilePresent: await this.isReadable(PATHS.CONFIG_FILE).then(
          async (ok) => ok && (await this.existsFile(PATHS.CONFIG_FILE)),
        ),
        backupRetentionDays: LIMITS.BACKUP_RETENTION_DAYS,
        indexTtlMs: LIMITS.INDEX_TTL_MS,
      },
      generatedAt: new Date().toISOString(),
      lastContentUpdate: latest,
    };
  }

  private async countMarkdown(
    dir: string,
    extensions: string[],
    classify: (fm: Record<string, unknown>) => {
      draft: boolean;
      pinned?: boolean;
      status?: string;
    },
  ): Promise<{
    total: number;
    published: number;
    drafts: number;
    pinned: number;
    active: number;
    wip: number;
    archived: number;
  }> {
    const result = {
      total: 0,
      published: 0,
      drafts: 0,
      pinned: 0,
      active: 0,
      wip: 0,
      archived: 0,
    };
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return result;
    }
    for (const entry of entries) {
      if (
        !entry.isFile() ||
        !extensions.includes(path.extname(entry.name).toLowerCase())
      )
        continue;
      if (entry.name.startsWith('.')) continue;
      result.total += 1;
      try {
        const raw = await fs.readFile(path.join(dir, entry.name), 'utf-8');
        const fm = readFrontmatterHead(raw);
        const kind = classify(fm);
        if (kind.draft) result.drafts += 1;
        else result.published += 1;
        if (kind.pinned) result.pinned += 1;
        if (kind.status === 'active') result.active += 1;
        if (kind.status === 'wip') result.wip += 1;
        if (kind.status === 'archived') result.archived += 1;
      } catch {
        result.published += 1;
      }
    }
    return result;
  }

  private async countFiles(dir: string): Promise<number> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      return entries.filter(
        (entry) => entry.isFile() && entry.name.endsWith('.json'),
      ).length;
    } catch {
      return 0;
    }
  }

  private async isReadable(target: string): Promise<boolean> {
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  private async existsFile(target: string): Promise<boolean> {
    try {
      const stats = await fs.stat(target);
      return stats.isFile();
    } catch {
      return false;
    }
  }
}

/** Parse only the leading frontmatter block of a document (robust YAML, cheap head read). */
function readFrontmatterHead(markdown: string): Record<string, unknown> {
  const reader = new GenericFrontmatter();
  const block = reader.extractFrontmatterBlock(markdown);
  if (block === null) return {};
  try {
    const parsed = reader.parseOnly(block);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}
