import { promises as fs } from 'fs';
import * as path from 'path';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ArticlesService } from './articles.service';
import { FileService } from '../common/file.service';
import {
  FrontmatterService,
  ParsedArticle,
} from '../common/frontmatter.service';
import { ContentIndexService } from '../common/content-index.service';
import { BulkOperationType } from './dto/bulk-operation.dto';
import { PATHS } from '../common/constants';

interface Seed {
  title: string;
  published: string;
  tags?: string[];
  category?: string;
  draft?: boolean;
}

describe('ArticlesService', () => {
  let fileService: FileService;
  let frontmatterService: FrontmatterService;
  let index: ContentIndexService;
  let service: ArticlesService;

  /** Writes through FileService so the shared index is invalidated like on any real edit. */
  const seed = async (relativePath: string, meta: Seed): Promise<void> => {
    const parsed: ParsedArticle = {
      frontmatter: {
        title: meta.title,
        published: meta.published,
        description: '',
        image: '',
        thumb: '',
        pinned: false,
        series: '',
        tags: meta.tags ?? [],
        category: meta.category ?? '',
        draft: meta.draft ?? false,
        lang: 'zh',
      },
      content: `# ${meta.title}\n`,
    };
    await fileService.writeFile(
      relativePath,
      frontmatterService.writeFrontmatter(parsed),
    );
  };

  const readRaw = (relativePath: string): Promise<string> =>
    fs.readFile(
      path.join(PATHS.POSTS_DIR, ...relativePath.split('/')),
      'utf-8',
    );

  beforeEach(async () => {
    await fs.rm(PATHS.POSTS_DIR, { recursive: true, force: true });
    await fs.rm(PATHS.BACKUPS_DIR, { recursive: true, force: true });
    await fs.mkdir(PATHS.POSTS_DIR, { recursive: true });
    await fs.mkdir(PATHS.BACKUPS_DIR, { recursive: true });

    fileService = new FileService();
    frontmatterService = new FrontmatterService();
    index = new ContentIndexService(fileService, frontmatterService);
    service = new ArticlesService(fileService, frontmatterService, index);
  });

  afterEach(() => index.onModuleDestroy());

  describe('create', () => {
    it('derives the file name from the title and stores the display category', async () => {
      const article = await service.create({
        title: 'Hello World',
        category: 'java/spring',
        content: '# hello',
      });

      expect(article.path).toBe('java/spring/Hello-World.md');
      expect(article.frontmatter.category).toBe('java > spring');
      expect(await readRaw(article.path)).toContain('# hello');
    });

    it('places a category-less article at the root', async () => {
      const article = await service.create({ title: 'Loose', content: 'body' });

      expect(article.path).toBe('Loose.md');
    });

    it('refuses to overwrite an existing article unless asked to', async () => {
      await service.create({
        title: 'Same',
        category: 'Java',
        content: 'first',
      });

      await expect(
        service.create({ title: 'Same', category: 'Java', content: 'second' }),
      ).rejects.toThrow(ConflictException);
      expect(await readRaw('Java/Same.md')).toContain('first');

      await service.create({
        title: 'Same',
        category: 'Java',
        content: 'second',
        overwrite: true,
      });
      expect(await readRaw('Java/Same.md')).toContain('second');
    });

    it('rejects a title that validates to nothing', async () => {
      await expect(
        service.create({ title: '   ', content: 'body' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('update', () => {
    beforeEach(async () => {
      await seed('Java/Spring/Hello.md', {
        title: 'Hello',
        published: '2024-05-01T00:00:00.000Z',
        category: 'Java > Spring',
        tags: ['java'],
      });
      await seed('Java/Spring/Gone.md', {
        title: 'Gone',
        published: '2024-05-02T00:00:00.000Z',
        category: 'Java > Spring',
      });
    });

    it('moves the file and keeps the frontmatter title in sync', async () => {
      const article = await service.update('Java/Spring/Hello.md', {
        newTitle: 'Renamed',
      });

      expect(article.path).toBe('Java/Spring/Renamed.md');
      expect(article.frontmatter.title).toBe('Renamed');
      // The other fields of the document survive the rewrite.
      expect(article.frontmatter.tags).toEqual(['java']);
      await expect(
        fs.access(path.join(PATHS.POSTS_DIR, 'Java', 'Spring', 'Hello.md')),
      ).rejects.toThrow();
    });

    it('moves the article and rewrites the category when newCategory is given', async () => {
      const article = await service.update('Java/Spring/Hello.md', {
        newCategory: 'Kotlin/Ktor',
      });

      expect(article.path).toBe('Kotlin/Ktor/Hello.md');
      expect(article.frontmatter.category).toBe('Kotlin > Ktor');
      expect(article.frontmatter.title).toBe('Hello');
    });

    it('leaves the path alone when only the body changes', async () => {
      const article = await service.update('Java/Spring/Hello.md', {
        content: 'edited body',
      });

      expect(article.path).toBe('Java/Spring/Hello.md');
      expect(article.content).toContain('edited body');
    });

    it('refuses a rename that would land on another article', async () => {
      await expect(
        service.update('Java/Spring/Hello.md', { newTitle: 'Gone' }),
      ).rejects.toThrow(ConflictException);

      expect(
        (await service.findOne('Java/Spring/Hello.md')).frontmatter.title,
      ).toBe('Hello');
    });

    it('reports a missing article as not found', async () => {
      await expect(
        service.update('Java/Spring/Nope.md', { content: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('toggleDraft', () => {
    it('flips the flag in both the file and the response', async () => {
      await seed('Draft.md', {
        title: 'Draft',
        published: '2024-01-01T00:00:00.000Z',
      });

      expect((await service.toggleDraft('Draft.md')).frontmatter.draft).toBe(
        true,
      );
      expect((await service.toggleDraft('Draft.md')).frontmatter.draft).toBe(
        false,
      );
    });
  });

  describe('findAll', () => {
    beforeEach(async () => {
      await seed('Java/Spring/A.md', {
        title: 'Spring Data',
        published: '2024-01-03T00:00:00.000Z',
        tags: ['Java'],
      });
      await seed('Java/Spring/B.md', {
        title: 'Spring Boot',
        published: '2024-01-01T00:00:00.000Z',
        tags: ['java', 'boot'],
        draft: true,
      });
      await seed('Go/Gin.md', {
        title: 'Gin notes',
        published: '2024-01-02T00:00:00.000Z',
        tags: ['go'],
      });
    });

    it('returns newest first with paging metadata', async () => {
      const result = await service.findAll({ page: 1, limit: 2 });

      expect(result.total).toBe(3);
      expect(result.totalPages).toBe(2);
      expect(result.data.map((item) => item.title)).toEqual([
        'Spring Data',
        'Gin notes',
      ]);
    });

    it('matches a category subtree, not just the exact directory', async () => {
      const result = await service.findAll({
        category: 'Java',
        page: 1,
        limit: 10,
      });

      expect(result.total).toBe(2);
    });

    it('matches tags case-insensitively', async () => {
      const result = await service.findAll({ tag: 'JAVA', page: 1, limit: 10 });

      expect(result.total).toBe(2);
    });

    it('keeps drafts out unless they are asked for', async () => {
      expect(
        (await service.findAll({ draft: false, page: 1, limit: 10 })).total,
      ).toBe(2);
      expect(
        (await service.findAll({ draft: true, page: 1, limit: 10 })).total,
      ).toBe(1);
    });

    it('searches the title only', async () => {
      const result = await service.findAll({
        search: 'gin',
        page: 1,
        limit: 10,
      });

      expect(result.data.map((item) => item.path)).toEqual(['Go/Gin.md']);
    });
  });

  describe('bulkOperation', () => {
    beforeEach(async () => {
      await seed('Java/Tagged.md', {
        title: 'Tagged',
        published: '2024-01-01T00:00:00.000Z',
        tags: ['keep'],
      });
      await seed('Java/Plain.md', {
        title: 'Plain',
        published: '2024-01-02T00:00:00.000Z',
      });
    });

    it('counts already-tagged articles as skipped rather than as changes', async () => {
      const result = await service.bulkOperation({
        operation: BulkOperationType.ADD_TAG,
        tag: 'keep',
        paths: ['Java/Tagged.md', 'Java/Plain.md'],
      });

      expect(result).toMatchObject({
        total: 2,
        success: 1,
        skipped: 1,
        failed: 0,
      });
      expect((await service.findOne('Java/Plain.md')).frontmatter.tags).toEqual(
        ['keep'],
      );
    });

    it('reports per-path failures without aborting the batch', async () => {
      const result = await service.bulkOperation({
        operation: BulkOperationType.SET_DRAFT,
        draft: true,
        paths: ['Java/Plain.md', 'Java/Missing.md'],
      });

      expect(result.total).toBe(2);
      expect(result.success).toBe(1);
      expect(result.failed).toBe(1);
      expect(result.failures[0].path).toBe('Java/Missing.md');
    });

    it('requires the operand each operation needs', async () => {
      await expect(
        service.bulkOperation({
          operation: BulkOperationType.ADD_TAG,
          paths: ['Java/Plain.md'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('moves articles for update_category and skips ones already there', async () => {
      const result = await service.bulkOperation({
        operation: BulkOperationType.UPDATE_CATEGORY,
        category: 'Kotlin',
        paths: ['Java/Plain.md', 'Java/Tagged.md'],
      });

      expect(result).toMatchObject({ total: 2, success: 2, failed: 0 });
      expect(
        (await service.findOne('Kotlin/Plain.md')).frontmatter.category,
      ).toBe('Kotlin');
    });
  });
});

describe('ArticlesService metadata fields and sorting', () => {
  let fileService: FileService;
  let frontmatterService: FrontmatterService;
  let index: ContentIndexService;
  let service: ArticlesService;

  const writeRaw = async (relativePath: string, raw: string): Promise<void> => {
    const absolute = path.join(PATHS.POSTS_DIR, ...relativePath.split('/'));
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, raw, 'utf-8');
    index.invalidate();
  };
  const readRaw = (relativePath: string): Promise<string> =>
    fs.readFile(
      path.join(PATHS.POSTS_DIR, ...relativePath.split('/')),
      'utf-8',
    );

  beforeEach(async () => {
    await fs.rm(PATHS.POSTS_DIR, { recursive: true, force: true });
    await fs.rm(PATHS.BACKUPS_DIR, { recursive: true, force: true });
    await fs.mkdir(PATHS.POSTS_DIR, { recursive: true });
    await fs.mkdir(PATHS.BACKUPS_DIR, { recursive: true });
    fileService = new FileService();
    frontmatterService = new FrontmatterService();
    index = new ContentIndexService(fileService, frontmatterService);
    service = new ArticlesService(fileService, frontmatterService, index);
  });

  afterEach(() => index.onModuleDestroy());

  it('preserves schema fields and custom keys across edits and tag rewrites', async () => {
    await writeRaw(
      'Java/Series.md',
      `---\ntitle: 系列第一章\npublished: 2025-01-01T00:00:00\nupdated: 2025-02-02T00:00:00\ndescription: d\nimage: /a.png\nthumb: /covers/a.webp\ntags: [JUC]\ncategory: Java\ndraft: false\nlang: zh_CN\npinned: true\nseries: 并发\nseriesOrder: 1\nseriesTotal: 5\nprevTitle: 上章\nnextSlug: next\n---\n\n正文\n`,
    );

    const updated = await service.update('Java/Series.md', {
      description: '新简介',
    });
    const fm: Record<string, unknown> = { ...updated.frontmatter };
    expect(fm).toMatchObject({
      thumb: '/covers/a.webp',
      updated: '2025-02-02T00:00:00.000Z',
      pinned: true,
      series: '并发',
      seriesOrder: 1,
      seriesTotal: 5,
      extra: { prevTitle: '上章', nextSlug: 'next' },
    });
    const raw = await readRaw('Java/Series.md');
    expect(raw).toContain('thumb: /covers/a.webp');
    expect(raw).toContain('seriesOrder: 1');
    expect(raw).toContain('prevTitle: 上章');
  });

  it('creates and updates the new metadata fields including clearing optional ones', async () => {
    const created = await service.create({
      title: 'In Series',
      category: 'Java',
      content: 'x',
      pinned: true,
      series: 'JUC',
      seriesOrder: 2,
      seriesTotal: 4,
      thumb: '/covers/x.webp',
      published: '2025-05-01T00:00:00.000Z',
    });
    expect(created.frontmatter).toMatchObject({
      pinned: true,
      series: 'JUC',
      seriesOrder: 2,
      seriesTotal: 4,
      thumb: '/covers/x.webp',
      published: '2025-05-01T00:00:00.000Z',
    });

    const cleared = await service.update(created.path, {
      seriesOrder: null,
      seriesTotal: null,
      pinned: false,
    });
    expect(cleared.frontmatter.seriesOrder).toBeUndefined();
    expect(cleared.frontmatter.seriesTotal).toBeUndefined();
    expect(cleared.frontmatter.pinned).toBe(false);
  });

  it('searches title, description, tags and category', async () => {
    await writeRaw(
      'A.md',
      `---\ntitle: 标题甲\npublished: 2025-01-01\ndescription: 描述里有独特词\ntags: [Kotlin]\n---\n\nbody\n`,
    );
    await writeRaw(
      'B.md',
      `---\ntitle: 标题乙\npublished: 2025-01-02\ndescription: other\ntags: [Rust]\n---\n\nbody\n`,
    );

    expect(
      (await service.findAll({ search: '独特词' })).data.map((a) => a.path),
    ).toEqual(['A.md']);
    expect(
      (await service.findAll({ search: 'rust' })).data.map((a) => a.path),
    ).toEqual(['B.md']);
    expect(
      (await service.findAll({ search: '标题甲' })).data.map((a) => a.path),
    ).toEqual(['A.md']);
  });

  it('filters by series, pinned, lang and sorts by title/updated/seriesOrder', async () => {
    await writeRaw('Z.md', `---\ntitle: 乙\ntitle2: x\n---\n`);
    await fs.rm(path.join(PATHS.POSTS_DIR, 'Z.md'));
    await writeRaw(
      'Z.md',
      `---\ntitle: 乙\npublished: 2025-01-01\nupdated: 2025-06-01\nseries: S\nseriesOrder: 2\npinned: true\nlang: en\n---\n\nbody\n`,
    );
    await writeRaw(
      'A.md',
      `---\ntitle: 甲\npublished: 2025-01-02\nupdated: 2025-01-03\nseries: S\nseriesOrder: 1\n---\n\nbody\n`,
    );
    await writeRaw(
      'M.md',
      `---\ntitle: 丙\npublished: 2025-01-03\n---\n\nbody\n`,
    );

    expect((await service.findAll({ series: 'S' })).total).toBe(2);
    expect(
      (await service.findAll({ series: '__none__' })).data.map((a) => a.path),
    ).toEqual(['M.md']);
    expect(
      (await service.findAll({ pinned: true })).data.map((a) => a.path),
    ).toEqual(['Z.md']);
    expect((await service.findAll({ lang: 'en' })).total).toBe(1);

    const byTitle = await service.findAll({ sortBy: 'title', order: 'asc' });
    expect(byTitle.data.map((a) => a.title)).toEqual(
      ['丙', '乙', '甲'].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    );
    const byUpdated = await service.findAll({
      sortBy: 'updated',
      order: 'desc',
    });
    expect(byUpdated.data[0].path).toBe('Z.md');
    const byOrder = await service.findAll({
      series: 'S',
      sortBy: 'seriesOrder',
      order: 'asc',
    });
    expect(byOrder.data.map((a) => a.path)).toEqual(['A.md', 'Z.md']);
  });

  it('bulk set_pinned / set_series / set_lang keeps counts consistent', async () => {
    await service.create({ title: 'One', content: 'a' });
    await service.create({ title: 'Two', content: 'b' });

    const pinned = await service.bulkOperation({
      operation: BulkOperationType.SET_PINNED,
      pinned: true,
      paths: ['One.md', 'Two.md', 'Missing.md'],
    });
    expect(pinned).toMatchObject({
      total: 3,
      success: 2,
      skipped: 0,
      failed: 1,
    });

    const series = await service.bulkOperation({
      operation: BulkOperationType.SET_SERIES,
      series: 'JUC',
      paths: ['One.md', 'Two.md'],
    });
    expect(series).toMatchObject({ total: 2, success: 2 });
    const again = await service.bulkOperation({
      operation: BulkOperationType.SET_SERIES,
      series: 'JUC',
      paths: ['One.md'],
    });
    expect(again).toMatchObject({ total: 1, success: 0, skipped: 1 });
    expect((await service.findOne('One.md')).frontmatter.series).toBe('JUC');
  });
});
