import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { MarkdownCollectionService } from '../common/collection.service';
import { BACKUP_AREAS } from '../common/constants';
import { ProjectsService } from './projects.service';

describe('ProjectsService', () => {
  let dir: string;
  let service: ProjectsService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'projects-test-'));
    const fileService = new FileService(dir, BACKUP_AREAS.PROJECTS);
    const collection = new MarkdownCollectionService(
      fileService,
      dir,
      BACKUP_AREAS.PROJECTS,
      ['.md'],
    );
    service = new ProjectsService(collection);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('normalizes frontmatter defaults and sorts by featured / order / published', async () => {
    await service.create({
      title: '低优先级',
      order: 5,
      published: '2026-01-01T00:00:00',
    });
    await service.create({
      title: '精选',
      featured: true,
      order: 2,
      published: '2025-01-01T00:00:00',
    });
    await service.create({ title: '无排序', published: '2026-02-01T00:00:00' });

    const list = await service.findAll();
    expect(list.map((p) => p.frontmatter.title)).toEqual([
      '精选',
      '低优先级',
      '无排序',
    ]);
    expect(list[2].frontmatter).toMatchObject({
      status: 'active',
      icon: 'material-symbols:rocket-launch-outline-rounded',
      featured: false,
      draft: false,
      tags: [],
    });
  });

  it('filters by status, featured, tag, draft and search', async () => {
    await service.create({ title: '正在做', status: 'wip', tags: ['Astro'] });
    await service.create({ title: '归档', status: 'archived', draft: true });
    await service.create({
      title: '在跑',
      featured: true,
      description: '描述关键词',
    });

    expect((await service.findAll({ status: 'wip' })).length).toBe(1);
    expect((await service.findAll({ featured: 'true' })).length).toBe(1);
    expect((await service.findAll({ tag: 'astro' })).length).toBe(1);
    expect((await service.findAll({ draft: 'true' })).length).toBe(1);
    expect((await service.findAll({ search: '关键词' })).length).toBe(1);
  });

  it('updates fields while keeping unknown frontmatter keys', async () => {
    await fs.writeFile(
      path.join(dir, 'edge-agents.md'),
      `---\ntitle: Edge Agents\ndescription: old\nstatus: wip\nfeatured: true\norder: 3\npublished: 2026-01-01\ncustomField: keep-me\n---\n\n正文\n`,
      'utf-8',
    );
    const before = await service.findOne('edge-agents.md');
    expect(before.frontmatter).toMatchObject({
      title: 'Edge Agents',
      status: 'wip',
      featured: true,
      order: 3,
      customField: 'keep-me',
      url: '',
    });

    const updated = await service.update('edge-agents.md', {
      status: 'active',
      order: null,
    });
    expect(updated.frontmatter.status).toBe('active');
    expect(updated.frontmatter.order).toBeUndefined();
    expect({ ...updated.frontmatter }.customField).toBe('keep-me');
    expect(updated.content).toContain('正文');
  });

  it('toggles draft and featured, and renames the file on newSlug', async () => {
    const created = await service.create({
      title: 'My Project',
      content: 'body',
    });
    expect(created.path).toBe('My-Project.md');

    expect((await service.toggleDraft(created.path)).frontmatter.draft).toBe(
      true,
    );
    expect(
      (await service.toggleFeatured(created.path)).frontmatter.featured,
    ).toBe(true);

    const renamed = await service.update(created.path, {
      newSlug: 'my-project',
      draft: false,
    });
    expect(renamed.path).toBe('my-project.md');
    expect(renamed.frontmatter.draft).toBe(false);
    expect((await service.findAll()).length).toBe(1);
  });

  it('removes through the area backup store', async () => {
    const created = await service.create({ title: 'Gone' });
    const { backupPath } = await service.remove(created.path);
    expect(backupPath).toContain('@projects');
    expect((await service.findAll()).length).toBe(0);
  });
});
