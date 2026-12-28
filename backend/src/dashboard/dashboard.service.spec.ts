import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { FrontmatterService } from '../common/frontmatter.service';
import { ContentIndexService } from '../common/content-index.service';
import { PATHS } from '../common/constants';
import { DashboardService } from './dashboard.service';

describe('DashboardService', () => {
  let fileService: FileService;
  let frontmatterService: FrontmatterService;
  let index: ContentIndexService;
  let service: DashboardService;
  let tempRoot: string;

  const write = async (
    dir: string,
    relativePath: string,
    raw: string,
  ): Promise<void> => {
    const absolute = path.join(dir, ...relativePath.split('/'));
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, raw, 'utf-8');
  };

  beforeEach(async () => {
    await fs.rm(PATHS.POSTS_DIR, { recursive: true, force: true });
    await fs.mkdir(PATHS.POSTS_DIR, { recursive: true });
    // Non-post collections go into their own temp dirs, never the repo.
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dashboard-test-'));
    const dirs = {
      NOTES_DIR: path.join(tempRoot, 'notes'),
      PROJECTS_DIR: path.join(tempRoot, 'projects'),
      FRIENDS_DIR: path.join(tempRoot, 'friends'),
      SPONSORS_DIR: path.join(tempRoot, 'sponsors'),
    };
    for (const dir of Object.values(dirs)) {
      await fs.mkdir(dir, { recursive: true });
    }
    fileService = new FileService();
    frontmatterService = new FrontmatterService();
    index = new ContentIndexService(fileService, frontmatterService);
    service = new DashboardService(index, fileService, dirs);
  });

  afterEach(async () => {
    index.onModuleDestroy();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('aggregates article, series and collection counts', async () => {
    await write(
      PATHS.POSTS_DIR,
      'Java/A.md',
      `---\ntitle: A\npublished: 2025-01-01\ndescription: d\ncategory: Java\ntags: [java]\nseries: 系列X\nseriesOrder: 1\npinned: true\n---\n\nbody\n`,
    );
    await write(
      PATHS.POSTS_DIR,
      'Java/B.md',
      `---\ntitle: B\npublished: 2025-02-01\ndraft: true\ncategory: Java\ntags: [java, go]\nseries: 系列X\nseriesOrder: 2\n---\n\nbody\n`,
    );
    await write(
      PATHS.POSTS_DIR,
      'Go/C.md',
      `---\ntitle: C\npublished: 2025-03-01\ncategory: Go\n---\n\nbody\n`,
    );

    await fs.rm(PATHS.NOTES_DIR, { recursive: true, force: true });
    const notesDir = path.join(tempRoot, 'notes');
    const projectsDir = path.join(tempRoot, 'projects');
    const friendsDir = path.join(tempRoot, 'friends');
    const sponsorsDir = path.join(tempRoot, 'sponsors');
    await write(
      notesDir,
      'n1.md',
      `---\npublished: 2026-01-01\npinned: true\n---\n\nx\n`,
    );
    await write(
      notesDir,
      'n2.md',
      `---\npublished: 2026-01-02\ndraft: true\n---\n\nx\n`,
    );
    await write(
      projectsDir,
      'p1.md',
      `---\ntitle: P\nstatus: wip\npublished: 2026-01-01\n---\n\nx\n`,
    );
    await write(friendsDir, 'a.json', '{"name":"A"}');
    await write(friendsDir, 'b.json', '{"name":"B"}');
    await write(sponsorsDir, 's.json', '{"name":"S"}');

    const stats = await service.getStats();
    expect(stats.articles).toMatchObject({
      total: 3,
      published: 2,
      drafts: 1,
      pinned: 1,
      inSeries: 2,
    });
    expect(stats.series).toHaveLength(1);
    expect(stats.series[0]).toMatchObject({
      name: '系列X',
      count: 2,
      published: 1,
      drafts: 1,
    });
    expect(stats.series[0].orders.map((o) => o.seriesOrder)).toEqual([1, 2]);
    expect(stats.notes).toMatchObject({
      total: 2,
      published: 1,
      drafts: 1,
      pinned: 1,
    });
    expect(stats.projects).toMatchObject({
      total: 1,
      wip: 1,
      active: 0,
      drafts: 0,
    });
    expect(stats.friends).toBe(2);
    expect(stats.sponsors).toBe(1);
    expect(stats.health.postsReadable).toBe(true);
    expect(stats.health.contentDirs.notes).toBe(true);
  });
});
