import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import path from 'path';
import { FileService } from '../common/file.service';
import {
  FrontmatterService,
  ArticleFrontmatter,
  ArticleFrontmatterUpdate,
} from '../common/frontmatter.service';
import {
  ContentIndexService,
  IndexedArticle,
} from '../common/content-index.service';
import {
  ArticleDto,
  PaginatedArticlesDto,
  toArticleListItem,
} from './dto/article.dto';
import { CreateArticleDto } from './dto/create-article.dto';
import { UpdateArticleDto } from './dto/update-article.dto';
import { ListArticlesDto } from './dto/list-articles.dto';
import {
  BulkFailureItem,
  BulkOperationDto,
  BulkOperationResultDto,
  BulkOperationType,
} from './dto/bulk-operation.dto';
import { LIMITS } from '../common/constants';
import { mapWithConcurrency } from '../common/async.util';
import { paginate, resolvePage } from '../common/pagination.util';
import {
  categoryOf,
  isInCategory,
  normalizeCategoryPath,
  toDisplayCategory,
  toPosix,
} from '../common/path.util';

/** `__none__` is the sentinel used by `?series=` to list articles outside any series. */
export const NO_SERIES_SENTINEL = '__none__';

/** Normalize a category value (string or string[]) into display form. */
export function normalizeCategoryDisplay(
  category: string | string[] | undefined,
): string | string[] {
  if (Array.isArray(category)) {
    return category
      .map((item) => toDisplayCategory(item))
      .filter((item) => item.length > 0);
  }
  return toDisplayCategory(category ?? '');
}

/** First category path that determines the article's directory. */
export function primaryCategoryPath(
  category: string | string[] | undefined,
): string {
  if (Array.isArray(category)) {
    return normalizeCategoryPath(category[0]);
  }
  return normalizeCategoryPath(category);
}

/** Every category of an article in display form, for search. */
function categoryText(category: string | string[] | undefined): string {
  if (Array.isArray(category)) {
    return category.join(' ');
  }
  return category ?? '';
}

function timestamp(value: string | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

@Injectable()
export class ArticlesService {
  private readonly logger = new Logger(ArticlesService.name);

  constructor(
    private readonly fileService: FileService,
    private readonly frontmatterService: FrontmatterService,
    private readonly contentIndexService: ContentIndexService,
  ) {}

  /**
   * Create a new article.
   */
  async create(createArticleDto: CreateArticleDto): Promise<ArticleDto> {
    const { title, content } = createArticleDto;
    const category = createArticleDto.category;

    const relativePath = this.articlePath(
      primaryCategoryPath(category),
      `${this.frontmatterService.generateSlug(title)}.md`,
    );

    const frontmatter: ArticleFrontmatter = {
      title,
      published: createArticleDto.published ?? new Date().toISOString(),
      description: createArticleDto.description ?? '',
      image: createArticleDto.image ?? '',
      thumb: createArticleDto.thumb ?? '',
      tags: createArticleDto.tags ?? [],
      category: normalizeCategoryDisplay(category),
      draft: createArticleDto.draft ?? false,
      lang: createArticleDto.lang ?? '',
      pinned: createArticleDto.pinned ?? false,
      series: createArticleDto.series ?? '',
    };

    if (createArticleDto.updated) {
      frontmatter.updated = createArticleDto.updated;
    }
    if (typeof createArticleDto.seriesOrder === 'number') {
      frontmatter.seriesOrder = createArticleDto.seriesOrder;
    }
    if (typeof createArticleDto.seriesTotal === 'number') {
      frontmatter.seriesTotal = createArticleDto.seriesTotal;
    }

    const markdown = this.frontmatterService.writeFrontmatter({
      frontmatter,
      content,
    });

    // The existence check runs inside the file lock, so two concurrent creates
    // of the same title cannot both decide the slot is free.
    const created = createArticleDto.overwrite
      ? (await this.fileService.writeFile(relativePath, markdown), true)
      : await this.fileService.writeFileIfAbsent(relativePath, markdown);

    if (!created) {
      throw new ConflictException(
        `Article already exists: ${relativePath}. Retry with overwrite=true to replace it.`,
      );
    }

    return this.getArticle(relativePath);
  }

  /**
   * Find all articles with pagination, filtering and sorting.
   *
   * One pass over the shared metadata index: filters, sort and pagination all
   * work on the in-memory snapshot instead of re-reading files per criterion.
   */
  async findAll(query: ListArticlesDto): Promise<PaginatedArticlesDto> {
    const items = await this.contentIndexService.getItems();

    const category = normalizeCategoryPath(query.category);
    const tag = query.tag?.toLowerCase();
    const search = query.search?.trim().toLowerCase();
    const series = query.series;

    const filtered = items.filter((item) => {
      const fm = item.frontmatter;
      if (query.draft !== undefined && fm.draft !== query.draft) {
        return false;
      }
      if (query.pinned !== undefined && fm.pinned !== query.pinned) {
        return false;
      }
      if (query.lang !== undefined && fm.lang !== query.lang) {
        return false;
      }
      if (category && !isInCategory(item.relativePath, category)) {
        return false;
      }
      if (tag && !fm.tags.some((t) => t.toLowerCase() === tag)) {
        return false;
      }
      if (series !== undefined) {
        if (series === NO_SERIES_SENTINEL) {
          if (fm.series) return false;
        } else if (fm.series !== series) {
          return false;
        }
      }
      if (search) {
        const fields = [
          fm.title,
          fm.description,
          fm.series,
          categoryText(fm.category),
          fm.tags.join(' '),
        ]
          .join('\n')
          .toLowerCase();
        if (!fields.includes(search)) {
          return false;
        }
      }
      return true;
    });

    const sorted = this.sortItems(filtered, query);
    const { page, limit } = resolvePage(query);
    const result = paginate(sorted, page, limit);

    return { ...result, data: result.data.map(toArticleListItem) };
  }

  /**
   * Find one article by path.
   */
  async findOne(relativePath: string): Promise<ArticleDto> {
    return this.getArticle(relativePath);
  }

  /**
   * Update an article, moving the file when the title or category changes.
   */
  async update(
    relativePath: string,
    updateArticleDto: UpdateArticleDto,
  ): Promise<ArticleDto> {
    const sourcePath = toPosix(relativePath);
    const targetPath = this.resolveTargetPath(sourcePath, updateArticleDto);
    const categoryDisplay =
      updateArticleDto.newCategory !== undefined
        ? normalizeCategoryDisplay(updateArticleDto.newCategory)
        : updateArticleDto.category !== undefined
          ? normalizeCategoryDisplay(updateArticleDto.category)
          : undefined;

    const mutate = (markdown: string): string =>
      this.applyUpdates(markdown, updateArticleDto, categoryDisplay);

    if (targetPath === sourcePath) {
      await this.fileService.updateFile(sourcePath, mutate);
    } else {
      // moveAndUpdate also refuses to land on an existing article.
      await this.fileService.moveAndUpdate(sourcePath, targetPath, mutate);
    }

    return this.getArticle(targetPath);
  }

  /**
   * Delete an article.
   */
  async remove(relativePath: string): Promise<{ backupPath: string | null }> {
    const sourcePath = toPosix(relativePath);
    if (!(await this.fileService.fileExists(sourcePath))) {
      throw new NotFoundException(`Article not found: ${sourcePath}`);
    }
    const backupPath = await this.fileService.deleteFile(sourcePath);
    return { backupPath };
  }

  /**
   * Toggle draft status.
   */
  async toggleDraft(relativePath: string): Promise<ArticleDto> {
    const sourcePath = toPosix(relativePath);

    await this.fileService.updateFile(sourcePath, (markdown) => {
      const parsed = this.frontmatterService.parseFrontmatter(markdown);
      return this.frontmatterService.writeFrontmatter({
        frontmatter: {
          ...parsed.frontmatter,
          draft: !parsed.frontmatter.draft,
        },
        content: parsed.content,
      });
    });

    return this.getArticle(sourcePath);
  }

  /**
   * Bulk operations on articles.
   */
  async bulkOperation(
    bulkDto: BulkOperationDto,
  ): Promise<BulkOperationResultDto> {
    this.validateBulkRequest(bulkDto);

    let success = 0;
    let skipped = 0;
    const failures: BulkFailureItem[] = [];

    await mapWithConcurrency(
      bulkDto.paths,
      LIMITS.BULK_CONCURRENCY,
      async (rawPath) => {
        const relativePath = toPosix(rawPath);
        try {
          const outcome = await this.applyBulkOperation(relativePath, bulkDto);
          if (outcome === 'skipped') {
            skipped++;
          } else {
            success++;
          }
        } catch (error) {
          // A single bad file must not abort the rest of the batch.
          this.logger.warn(
            `Bulk ${bulkDto.operation} failed for ${relativePath}`,
          );
          failures.push({
            path: relativePath,
            reason: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      },
    );

    // Every item lands in exactly one bucket, so total === success + skipped + failed.
    return {
      total: bulkDto.paths.length,
      success,
      skipped,
      failed: failures.length,
      failures,
    };
  }

  /** Returns 'applied' or 'skipped' when the item needed no change. */
  private async applyBulkOperation(
    relativePath: string,
    bulkDto: BulkOperationDto,
  ): Promise<'applied' | 'skipped'> {
    switch (bulkDto.operation) {
      case BulkOperationType.DELETE:
        await this.remove(relativePath);
        return 'applied';

      case BulkOperationType.UPDATE_CATEGORY: {
        const nextCategory = normalizeCategoryPath(
          Array.isArray(bulkDto.category)
            ? bulkDto.category[0]
            : bulkDto.category,
        );
        if (categoryOf(relativePath) === nextCategory) {
          return 'skipped';
        }
        await this.update(relativePath, { newCategory: nextCategory });
        return 'applied';
      }

      case BulkOperationType.ADD_TAG: {
        const tag = bulkDto.tag!;
        const article = await this.getArticle(relativePath);
        const hasTag = article.frontmatter.tags.some(
          (t) => t.toLowerCase() === tag.toLowerCase(),
        );
        if (hasTag) {
          return 'skipped';
        }
        await this.update(relativePath, {
          tags: [...article.frontmatter.tags, tag],
        });
        return 'applied';
      }

      case BulkOperationType.REMOVE_TAG: {
        const tag = bulkDto.tag!;
        const article = await this.getArticle(relativePath);
        const tags = article.frontmatter.tags.filter(
          (t) => t.toLowerCase() !== tag.toLowerCase(),
        );
        if (tags.length === article.frontmatter.tags.length) {
          return 'skipped';
        }
        await this.update(relativePath, { tags });
        return 'applied';
      }

      case BulkOperationType.SET_DRAFT: {
        const article = await this.getArticle(relativePath);
        if (article.frontmatter.draft === bulkDto.draft) {
          return 'skipped';
        }
        await this.update(relativePath, { draft: bulkDto.draft });
        return 'applied';
      }

      case BulkOperationType.SET_PINNED: {
        const article = await this.getArticle(relativePath);
        if (article.frontmatter.pinned === bulkDto.pinned) {
          return 'skipped';
        }
        await this.update(relativePath, { pinned: bulkDto.pinned });
        return 'applied';
      }

      case BulkOperationType.SET_SERIES: {
        const article = await this.getArticle(relativePath);
        const nextSeries = bulkDto.series ?? '';
        if (article.frontmatter.series === nextSeries) {
          return 'skipped';
        }
        await this.update(relativePath, { series: nextSeries });
        return 'applied';
      }

      case BulkOperationType.SET_LANG: {
        const article = await this.getArticle(relativePath);
        const nextLang = bulkDto.lang ?? '';
        if (article.frontmatter.lang === nextLang) {
          return 'skipped';
        }
        await this.update(relativePath, { lang: nextLang });
        return 'applied';
      }
    }
  }

  private validateBulkRequest(bulkDto: BulkOperationDto): void {
    const requires = (condition: boolean, field: string) => {
      if (!condition) {
        throw new BadRequestException(
          `${field} is required for operation "${bulkDto.operation}"`,
        );
      }
    };

    switch (bulkDto.operation) {
      case BulkOperationType.UPDATE_CATEGORY:
        requires(bulkDto.category !== undefined, 'category');
        break;
      case BulkOperationType.ADD_TAG:
      case BulkOperationType.REMOVE_TAG:
        requires(!!bulkDto.tag, 'tag');
        break;
      case BulkOperationType.SET_DRAFT:
        requires(bulkDto.draft !== undefined, 'draft');
        break;
      case BulkOperationType.SET_PINNED:
        requires(bulkDto.pinned !== undefined, 'pinned');
        break;
      case BulkOperationType.SET_SERIES:
        requires(bulkDto.series !== undefined, 'series');
        break;
      case BulkOperationType.SET_LANG:
        requires(bulkDto.lang !== undefined, 'lang');
        break;
    }
  }

  /**
   * Where this article lives after the update. Computed from the request alone
   * (the current directory and extension), so no file read is needed to know it.
   */
  private resolveTargetPath(sourcePath: string, dto: UpdateArticleDto): string {
    const ext = path.extname(sourcePath);
    const directory =
      dto.newCategory !== undefined
        ? normalizeCategoryPath(dto.newCategory)
        : categoryOf(sourcePath);
    const baseName = dto.newTitle
      ? this.frontmatterService.generateSlug(dto.newTitle)
      : path.basename(sourcePath, ext);

    return this.articlePath(directory, `${baseName}${ext || '.md'}`);
  }

  private applyUpdates(
    markdown: string,
    dto: UpdateArticleDto,
    categoryDisplay?: string | string[],
  ): string {
    const parsed = this.frontmatterService.parseFrontmatter(markdown);

    const updates: ArticleFrontmatterUpdate = {};
    if (dto.title !== undefined) updates.title = dto.title;
    if (dto.newTitle !== undefined) updates.title = dto.newTitle;
    if (dto.description !== undefined) updates.description = dto.description;
    if (dto.image !== undefined) updates.image = dto.image;
    if (dto.thumb !== undefined) updates.thumb = dto.thumb;
    if (dto.tags !== undefined) updates.tags = dto.tags;
    if (dto.draft !== undefined) updates.draft = dto.draft;
    if (dto.pinned !== undefined) updates.pinned = dto.pinned;
    if (dto.lang !== undefined) updates.lang = dto.lang;
    if (dto.series !== undefined) updates.series = dto.series;
    if (dto.published !== undefined) updates.published = dto.published;
    if (dto.updated !== undefined) updates.updated = dto.updated;
    if (dto.seriesOrder !== undefined)
      updates.seriesOrder = dto.seriesOrder ?? null;
    if (dto.seriesTotal !== undefined)
      updates.seriesTotal = dto.seriesTotal ?? null;
    // Kept in sync with the directory, otherwise the category and tag pages keep
    // listing the article under the name it was moved away from.
    if (categoryDisplay !== undefined) updates.category = categoryDisplay;

    return this.frontmatterService.writeFrontmatter({
      frontmatter: this.frontmatterService.mergeFrontmatter(
        parsed.frontmatter,
        updates,
      ),
      content: dto.content ?? parsed.content,
    });
  }

  private articlePath(directory: string, fileName: string): string {
    return directory ? `${directory}/${fileName}` : fileName;
  }

  /** Sort indexed items according to the list query. */
  private sortItems(
    items: IndexedArticle[],
    query: ListArticlesDto,
  ): IndexedArticle[] {
    const sortBy = query.sortBy ?? 'published';
    const ascending = query.order === 'asc';
    const direction = ascending ? 1 : -1;

    const valueOf = (item: IndexedArticle): number | string => {
      const fm = item.frontmatter;
      switch (sortBy) {
        case 'title':
          return fm.title.toLowerCase();
        case 'path':
          return item.relativePath.toLowerCase();
        case 'updated':
          return timestamp(fm.updated ?? fm.published);
        case 'seriesOrder':
          return fm.seriesOrder ?? Number.MAX_SAFE_INTEGER;
        case 'created':
        case 'published':
        default:
          return timestamp(fm.published);
      }
    };

    const ranks = new Map<string, number | string>();
    for (const item of items) {
      ranks.set(item.relativePath, valueOf(item));
    }

    return [...items].sort((a, b) => {
      const va = ranks.get(a.relativePath)!;
      const vb = ranks.get(b.relativePath)!;
      let delta: number;
      if (typeof va === 'string' || typeof vb === 'string') {
        delta = String(va).localeCompare(String(vb), 'zh-CN');
      } else {
        delta = va - vb;
      }
      delta *= direction;
      if (delta !== 0) return delta;
      return a.relativePath.localeCompare(b.relativePath);
    });
  }

  private async getArticle(relativePath: string): Promise<ArticleDto> {
    const posixPath = toPosix(relativePath);
    const markdown = await this.fileService.readFile(posixPath);
    const parsed = this.frontmatterService.parseFrontmatter(markdown);

    return {
      path: posixPath,
      frontmatter: parsed.frontmatter,
      content: parsed.content,
    };
  }
}
