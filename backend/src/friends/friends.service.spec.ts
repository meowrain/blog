import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ConflictException } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { JsonCollectionService } from '../common/json-collection.service';
import { BACKUP_AREAS } from '../common/constants';
import { FriendsService } from './friends.service';

describe('FriendsService', () => {
  let dir: string;
  let service: FriendsService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'friends-test-'));
    const fileService = new FileService(dir, BACKUP_AREAS.FRIENDS);
    service = new FriendsService(new JsonCollectionService(fileService, dir));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lists existing JSON entries sorted by name and normalizes missing fields', async () => {
    await fs.writeFile(
      path.join(dir, "AlexMa's_Blog.json"),
      JSON.stringify({
        name: 'AlexMa',
        avatar: 'https://a.example/a.png',
        description: 'desc',
        url: 'https://a.example',
      }),
      'utf-8',
    );
    await fs.writeFile(
      path.join(dir, '22.json'),
      JSON.stringify({ name: '22', avatar: null, url: 'https://b.example' }),
      'utf-8',
    );

    const list = await service.findAll();
    expect(list.map((f) => f.id)).toEqual(['22', "AlexMa's_Blog"]);
    expect(list.find((f) => f.id === '22')!.data).toEqual({
      name: '22',
      avatar: null,
      description: '',
      url: 'https://b.example',
    });
  });

  it('creates, updates and deletes entries using the file name as id', async () => {
    const created = await service.create({
      id: 'friend-a',
      name: '朋友 A',
      url: 'https://a.example',
      description: 'hi',
    });
    expect(created.path).toBe('friend-a.json');
    await expect(
      service.create({ id: 'friend-a', name: '重复', url: 'https://x' }),
    ).rejects.toThrow(ConflictException);

    const updated = await service.update('friend-a', {
      description: '改过了',
      avatar: 'https://a/avatar.png',
    });
    expect(updated.data).toMatchObject({
      name: '朋友 A',
      description: '改过了',
      avatar: 'https://a/avatar.png',
    });

    const { backupPath } = await service.remove('friend-a');
    expect(backupPath).toContain('@friends');
    expect((await service.findAll()).length).toBe(0);
  });

  it('rejects ids that would escape the directory', async () => {
    await expect(
      service.create({ id: '../evil', name: 'x', url: 'https://x' }),
    ).rejects.toThrow();
    await expect(service.findOne('..')).rejects.toThrow();
  });
});
