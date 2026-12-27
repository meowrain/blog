import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ConflictException } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { MarkdownCollectionService } from '../common/collection.service';
import { BACKUP_AREAS } from '../common/constants';
import { NotesService } from './notes.service';

describe('NotesService', () => {
  let dir: string;
  let service: NotesService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-test-'));
    const fileService = new FileService(dir, BACKUP_AREAS.NOTES);
    const collection = new MarkdownCollectionService(
      fileService,
      dir,
      BACKUP_AREAS.NOTES,
    );
    service = new NotesService(collection);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('parses existing notes with optional fields and derives excerpts', async () => {
    await fs.writeFile(
      path.join(dir, '2026-08-30-summer.md'),
      `---\npublished: 2026-08-30T16:40:00\ntags: [生活]\nlocation: 家\nmood: 满足\n---\n\n今年的夏天好像特别短。\n第二行\n`,
      'utf-8',
    );
    await fs.writeFile(
      path.join(dir, '2026-11-09-capsule.md'),
      `---\npublished: 2026-11-09T22:00:00\nunlockAt: 2027-01-01T00:00:00\ntags: [时间胶囊]\n---\n\n写给 2027 年的自己\n`,
      'utf-8',
    );

    const list = await service.findAll();
    expect(list).toHaveLength(2);
    const summer = list.find((n) => n.slug === '2026-08-30-summer')!;
    expect(summer).toMatchObject({
      title: '',
      mood: '满足',
      location: '家',
      tags: ['生活'],
      draft: false,
      pinned: false,
      excerpt: '今年的夏天好像特别短。',
    });
    const capsule = list.find((n) => n.slug === '2026-11-09-capsule')!;
    expect(capsule.unlockAt).toContain('2027-01-01');

    // Pinned notes sort first.
    await fs.writeFile(
      path.join(dir, '2026-10-20-blog.md'),
      `---\npublished: 2026-10-20T23:40:00\npinned: true\ntags: [站务]\n---\n\n置顶说明\n`,
      'utf-8',
    );
    expect((await service.findAll())[0].slug).toBe('2026-10-20-blog');
  });

  it('filters by tag, draft, mood and full-text search', async () => {
    await service.create({
      content: '不写标题也可以',
      published: '2026-03-01T00:00:00',
      tags: ['生活'],
      mood: '开心',
    });
    await service.create({
      content: '草稿内容',
      published: '2026-03-02T00:00:00',
      draft: true,
      tags: ['技术'],
    });

    expect(
      (await service.findAll({ tag: '生活' })).map((n) => n.published),
    ).toEqual(['2026-03-01T00:00:00']);
    expect(
      (await service.findAll({ draft: 'true' })).map((n) => n.published),
    ).toEqual(['2026-03-02T00:00:00']);
    expect((await service.findAll({ mood: '开心' })).length).toBe(1);
    expect((await service.findAll({ search: '标题' })).length).toBe(1);
    expect((await service.findAll({ search: '不存在' })).length).toBe(0);
  });

  it('creates a note with a date-based slug and updates only supplied fields', async () => {
    const created = await service.create({
      content: '第一版',
      published: '2026-05-01T08:00:00',
      tags: ['站务'],
      mood: '平静',
    });
    expect(created.path).toBe('2026-05-01-note.md');
    expect(created.frontmatter.published).toBe('2026-05-01T08:00:00');

    await expect(
      service.create({ content: '重复', published: '2026-05-01T08:00:00' }),
    ).rejects.toThrow(ConflictException);

    const updated = await service.update(created.path, {
      pinned: true,
      title: '我的标题',
    });
    expect(updated.frontmatter.pinned).toBe(true);
    expect(updated.frontmatter.title).toBe('我的标题');
    expect(updated.frontmatter.mood).toBe('平静');
    expect(updated.content).toContain('第一版');
  });

  it('clears unlockAt with null and renames the file when newSlug is given', async () => {
    const created = await service.create({
      content: '时间胶囊',
      published: '2026-11-09T22:00:00',
      unlockAt: '2027-01-01T00:00:00',
      slug: '2026-11-09-capsule',
    });
    expect(created.frontmatter.unlockAt).toContain('2027-01-01');

    const renamed = await service.update(created.path, {
      newSlug: '2026-11-10-capsule',
      unlockAt: null,
    });
    expect(renamed.path).toBe('2026-11-10-capsule.md');
    expect(renamed.frontmatter.unlockAt).toBeUndefined();
  });

  it('writes a backup before deleting and rejects traversal paths', async () => {
    const created = await service.create({
      content: '要删的',
      slug: 'to-delete',
    });
    const { backupPath } = await service.remove(created.path);
    expect(backupPath).toContain('@notes');
    expect((await service.findAll()).length).toBe(0);

    await expect(
      service.update('../outside.md', { content: 'x' }),
    ).rejects.toThrow();
  });
});
