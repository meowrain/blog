import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from './file.service';
import { BACKUP_AREAS } from './constants';

/** Cross-area restore routing (posts vs notes / projects / config). */
describe('FileService area backups', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-area-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('tags backups with the area prefix and restores them to the right directory', async () => {
    const notesDir = path.join(tmp, 'notes');
    const notesFs = new FileService(notesDir, BACKUP_AREAS.NOTES);
    await notesFs.writeFile('2026-01-01-note.md', 'version 1');
    await notesFs.writeFile('2026-01-01-note.md', 'version 2');

    const { data } = await notesFs.listBackups(1, 10);
    expect(data).toHaveLength(1);
    expect(data[0].sourcePath).toBe('@notes/2026-01-01-note.md');
    expect(data[0].area).toBe('@notes');

    // Restoring through the posts-area FileService with the area map.
    const postsFs = new FileService();
    const restored = await postsFs.restoreBackup(data[0].backupPath, {
      '@notes': notesFs,
    });
    expect(restored).toEqual({ restoredPath: '@notes/2026-01-01-note.md' });
    expect(await notesFs.readFile('2026-01-01-note.md')).toBe('version 1');
  });

  it('refuses to restore an area backup when no area handler is supplied', async () => {
    const dir = path.join(tmp, 'friends');
    const friendsFs = new FileService(dir, BACKUP_AREAS.FRIENDS);
    await friendsFs.writeFile('a.json', '{"name":"A"}');
    const backupPath = await friendsFs.deleteFile('a.json');
    const postsFs = new FileService();
    await expect(postsFs.restoreBackup(backupPath as string)).rejects.toThrow(
      /Unknown backup area/,
    );
  });
});
