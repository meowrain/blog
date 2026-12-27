import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { FrontmatterService } from '../common/frontmatter.service';
import { ContentIndexService } from '../common/content-index.service';
import { PATHS } from '../common/constants';
import { LintService } from './lint.service';

describe('LintService', () => {
  let fileService: FileService;
  let frontmatterService: FrontmatterService;
  let index: ContentIndexService;
  let service: LintService;
  let tempRoot: string;
  let dirs: {
    notes: string;
    projects: string;
    friends: string;
    sponsors: string;
  };

  const write = async (relativePath: string, raw: string): Promise<void> => {
    const absolute = path.join(PATHS.POSTS_DIR, ...relativePath.split('/'));
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, raw, 'utf-8');
  };

  beforeEach(async () => {
    await fs.rm(PATHS.POSTS_DIR, { recursive: true, force: true });
    await fs.mkdir(PATHS.POSTS_DIR, { recursive: true });
    // Other collections live in their own temp directory so this suite never
    // writes into the repository or the shared fixture copy.
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lint-test-'));
    dirs = {
      notes: path.join(tempRoot, 'notes'),
      projects: path.join(tempRoot, 'projects'),
      friends: path.join(tempRoot, 'friends'),
      sponsors: path.join(tempRoot, 'sponsors'),
    };
    for (const dir of Object.values(dirs)) {
      await fs.mkdir(dir, { recursive: true });
    }
    fileService = new FileService();
    frontmatterService = new FrontmatterService();
    index = new ContentIndexService(fileService, frontmatterService);
    service = new LintService(index, dirs);
  });

  afterEach(async () => {
    index.onModuleDestroy();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('flags category/directory mismatches, empty categories and empty descriptions', async () => {
    await write(
      'Java/Spring/A.md',
      `---\ntitle: A\npublished: 2025-01-01\ndescription: 有简介\ncategory: Go\n---\n\nbody\n`,
    );
    await write(
      'Java/B.md',
      `---\ntitle: B\npublished: 2025-01-01\ndescription: ''\n---\n\nbody\n`,
    );

    const report = await service.run(['posts']);
    const rules = report.issues.map((i) => `${i.rule}:${i.path}`);

    expect(rules).toContain('category-dir-mismatch:Java/Spring/A.md');
    expect(rules).toContain('category-empty:Java/B.md');
    expect(rules).toContain('description-empty:Java/B.md');
    expect(report.counts.warn).toBeGreaterThanOrEqual(2);
  });

  it('flags tag casing duplicates across articles', async () => {
    await write(
      'A.md',
      `---\ntitle: A\npublished: 2025-01-01\ndescription: d\ntags: [MySQL]\n---\n\nbody\n`,
    );
    await write(
      'B.md',
      `---\ntitle: B\npublished: 2025-01-01\ndescription: d\ntags: [mysql]\n---\n\nbody\n`,
    );

    const report = await service.run(['posts']);
    const dupes = report.issues.filter((i) => i.rule === 'tag-case-duplicate');
    expect(dupes.map((i) => i.path).sort()).toEqual(['A.md', 'B.md']);
    expect(dupes[0].message).toContain('MySQL');
    expect(dupes[0].message).toContain('mysql');
  });

  it('detects duplicate and missing series orders', async () => {
    await write(
      'S/1.md',
      `---\ntitle: 第一章\npublished: 2025-01-01\ndescription: d\ncategory: S\nseries: 并发\nseriesOrder: 1\n---\n\nbody\n`,
    );
    await write(
      'S/2.md',
      `---\ntitle: 第二章\npublished: 2025-01-02\ndescription: d\ncategory: S\nseries: 并发\nseriesOrder: 1\n---\n\nbody\n`,
    );
    await write(
      'S/4.md',
      `---\ntitle: 第四章\npublished: 2025-01-03\ndescription: d\ncategory: S\nseries: 并发\nseriesOrder: 4\n---\n\nbody\n`,
    );

    const report = await service.run(['posts']);
    expect(
      report.issues.filter((i) => i.rule === 'series-order-duplicate').length,
    ).toBe(2);
    const gaps = report.issues.filter((i) => i.rule === 'series-order-gap');
    expect(gaps.length).toBe(2); // orders 2 and 3 missing
    expect(gaps.map((i) => i.message).join(' ')).toContain('seriesOrder 2');
    expect(gaps.map((i) => i.message).join(' ')).toContain('seriesOrder 3');
  });

  it('reports missing titles and invalid dates as errors', async () => {
    await write(
      'Broken.md',
      `---\npublished: not-a-date\ndescription: d\n---\n\nbody\n`,
    );
    const report = await service.run(['posts']);
    const errorRules = report.issues
      .filter((i) => i.level === 'error')
      .map((i) => i.rule);
    expect(errorRules).toEqual(
      expect.arrayContaining(['title-empty', 'published-invalid']),
    );
  });

  it('checks notes, projects, friends and sponsors collections too', async () => {
    await fs.writeFile(
      path.join(dirs.notes, 'a.md'),
      `---\ntags: [x]\n---\n\n`,
      'utf-8',
    );
    await fs.writeFile(
      path.join(dirs.notes, 'b.md'),
      `---\npublished: 2026-01-01\n---\n\n\n`,
      'utf-8',
    );
    await fs.writeFile(
      path.join(dirs.projects, 'p.md'),
      `---\ntitle: P\nstatus: weird\npublished: bad\n---\n\nbody\n`,
      'utf-8',
    );
    await fs.writeFile(
      path.join(dirs.friends, 'f.json'),
      JSON.stringify({ name: 'F', description: 'd' }),
      'utf-8',
    );
    await fs.writeFile(
      path.join(dirs.sponsors, 's.json'),
      JSON.stringify({ name: 'S', date: '2025-01-01' }),
      'utf-8',
    );

    const report = await service.run([
      'notes',
      'projects',
      'friends',
      'sponsors',
    ]);
    const seen = report.issues.map((i) => `${i.collection}:${i.rule}`);
    expect(seen).toEqual(
      expect.arrayContaining([
        'notes:published-invalid',
        'notes:note-empty',
        'projects:project-status-invalid',
        'projects:published-invalid',
        'friends:project-url-missing',
      ]),
    );
    expect(report.byCollection.map((c) => c.collection)).toEqual(
      expect.arrayContaining(['notes', 'projects', 'friends']),
    );
  });
});
