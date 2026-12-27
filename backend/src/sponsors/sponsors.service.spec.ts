import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { JsonCollectionService } from '../common/json-collection.service';
import { BACKUP_AREAS } from '../common/constants';
import { SponsorsService } from './sponsors.service';

describe('SponsorsService', () => {
  let dir: string;
  let service: SponsorsService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sponsors-test-'));
    const fileService = new FileService(dir, BACKUP_AREAS.SPONSORS);
    service = new SponsorsService(new JsonCollectionService(fileService, dir));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lists sponsors newest first by date', async () => {
    await service.create({
      name: '旧支持者',
      date: '2025-01-01',
      amount: '5￥',
    });
    await service.create({
      name: '新支持者',
      date: '2025-12-01',
      amount: '10￥',
    });

    const list = await service.findAll();
    expect(list.map((s) => s.data.name)).toEqual(['新支持者', '旧支持者']);
  });

  it('creates, updates, searches and deletes sponsors', async () => {
    const created = await service.create({
      name: '匿名用户',
      amount: '19.80￥',
      date: '2025-07-15',
    });
    expect(created.path).toBe('匿名用户.json');
    expect(created.data.avatar).toBeNull();

    const updated = await service.update('匿名用户', { amount: '20￥' });
    expect(updated.data.amount).toBe('20￥');

    expect((await service.findAll({ search: '匿名' })).length).toBe(1);

    const { backupPath } = await service.remove('匿名用户');
    expect(backupPath).toContain('@sponsors');
    expect((await service.findAll()).length).toBe(0);
  });
});
