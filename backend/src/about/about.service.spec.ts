import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { MarkdownCollectionService } from '../common/collection.service';
import { BACKUP_AREAS } from '../common/constants';
import { AboutService } from './about.service';

describe('AboutService', () => {
  let dir: string;
  let service: AboutService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'about-test-'));
    const fileService = new FileService(dir, BACKUP_AREAS.ABOUT);
    const collection = new MarkdownCollectionService(
      fileService,
      dir,
      BACKUP_AREAS.ABOUT,
      ['.md'],
    );
    service = new AboutService(collection);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('returns an empty document when about.md does not exist yet', async () => {
    const about = await service.get();
    expect(about).toMatchObject({
      path: 'about.md',
      exists: false,
      content: '',
      frontmatter: { title: '关于我', description: '' },
    });
  });

  it('reads an existing about page and updates it in place', async () => {
    await fs.writeFile(
      path.join(dir, 'about.md'),
      `---\ntitle: 关于我\ndescription: 简介\nupdated: 2026-10-21\n---\n\n正文第一版\n`,
      'utf-8',
    );
    const before = await service.get();
    expect(before.exists).toBe(true);
    expect(before.frontmatter.updated).toContain('2026-10-21');
    expect(before.content).toContain('正文第一版');

    const updated = await service.update({
      description: '新简介',
      content: '正文第二版',
      updated: '2026-12-01T00:00:00.000Z',
    });
    expect(updated.frontmatter.description).toBe('新简介');
    expect(updated.frontmatter.title).toBe('关于我');
    expect(updated.frontmatter.updated).toContain('2026-12-01');
    expect(updated.content).toContain('正文第二版');
  });

  it('creates about.md on first save and can clear the updated date', async () => {
    const created = await service.update({ content: 'hello' });
    expect(created.exists).toBe(true);
    expect(created.frontmatter.title).toBe('关于我');

    const cleared = await service.update({ updated: null });
    expect(cleared.frontmatter.updated).toBeUndefined();
  });
});
