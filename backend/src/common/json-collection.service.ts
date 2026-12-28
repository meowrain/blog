import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import path from 'path';
import { FileService } from './file.service';
import { toPosix } from './path.util';
import { hasControlChars } from './validators';

export interface JsonEntry {
  /** File name including `.json`, e.g. `AlexMa's_Blog.json`. */
  path: string;
  /** Entry id: file name without extension. */
  id: string;
  /** Parsed JSON object (unknown fields preserved). */
  data: Record<string, unknown>;
  mtimeMs: number;
  size: number;
}

/**
 * Flat directory of small JSON files (friends, sponsors). The file name is the
 * entry identity; every mutation writes through the area's FileService so
 * backups and restore behave the same as for Markdown content.
 */
@Injectable()
export class JsonCollectionService {
  constructor(
    readonly fileService: FileService,
    readonly rootDir: string,
  ) {}

  /** Entry ids become file names, so path separators and reserved names are rejected. */
  normalizeId(id: string): string {
    const trimmed = (id ?? '').trim();
    if (!trimmed) {
      throw new BadRequestException('Entry id is required');
    }
    if (trimmed.length > 120) {
      throw new BadRequestException('Entry id is too long (max 120)');
    }
    if (
      hasControlChars(trimmed) ||
      /[<>:"|?*\\/]/.test(trimmed) ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.startsWith('.')
    ) {
      throw new BadRequestException(`Invalid entry id: ${id}`);
    }
    if (trimmed.endsWith('.')) {
      throw new BadRequestException(`Invalid entry id: ${id}`);
    }
    return trimmed;
  }

  fileName(id: string): string {
    return `${this.normalizeId(id)}.json`;
  }

  async exists(id: string): Promise<boolean> {
    try {
      await fs.access(this.absolutePath(this.fileName(id)));
      return true;
    } catch {
      return false;
    }
  }

  async list(): Promise<JsonEntry[]> {
    let entries;
    try {
      entries = await fs.readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const items: JsonEntry[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json'))
        continue;
      const absolute = path.join(this.rootDir, entry.name);
      try {
        const stats = await fs.stat(absolute);
        const raw = await fs.readFile(absolute, 'utf-8');
        const data = this.parseObject(raw, entry.name);
        items.push({
          path: toPosix(entry.name),
          id: path.basename(entry.name, '.json'),
          data,
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
      } catch {
        // Skip malformed or vanished files rather than failing the whole list.
      }
    }
    return items.sort((a, b) => a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<JsonEntry> {
    const fileName = this.fileName(id);
    const absolute = this.absolutePath(fileName);
    try {
      const [stats, raw] = await Promise.all([
        fs.stat(absolute),
        fs.readFile(absolute, 'utf-8'),
      ]);
      return {
        path: fileName,
        id: fileName.slice(0, -'.json'.length),
        data: this.parseObject(raw, fileName),
        mtimeMs: stats.mtimeMs,
        size: stats.size,
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new NotFoundException(`Entry not found: ${id}`);
    }
  }

  async create(
    id: string,
    data: Record<string, unknown>,
    overwrite = false,
  ): Promise<JsonEntry> {
    const fileName = this.fileName(id);
    const serialized = this.serialize(data);
    if (overwrite) {
      await this.fileService.writeFile(fileName, serialized);
      return this.get(id);
    }
    const created = await this.fileService.writeFileIfAbsent(
      fileName,
      serialized,
    );
    if (!created) {
      throw new ConflictException(`Entry already exists: ${id}`);
    }
    return this.get(id);
  }

  async update(id: string, data: Record<string, unknown>): Promise<JsonEntry> {
    const fileName = this.fileName(id);
    if (!(await this.exists(id))) {
      throw new NotFoundException(`Entry not found: ${id}`);
    }
    await this.fileService.writeFile(fileName, this.serialize(data));
    return this.get(id);
  }

  async remove(id: string): Promise<{ backupPath: string | null }> {
    const fileName = this.fileName(id);
    if (!(await this.exists(id))) {
      throw new NotFoundException(`Entry not found: ${id}`);
    }
    const backupPath = await this.fileService.deleteFile(fileName);
    return { backupPath };
  }

  private absolutePath(fileName: string): string {
    const absolute = path.resolve(this.rootDir, fileName);
    const relative = path.relative(path.resolve(this.rootDir), absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BadRequestException('Invalid path: access denied');
    }
    return absolute;
  }

  private parseObject(raw: string, label: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, unknown>;
    } catch (error) {
      throw new BadRequestException(
        `Failed to parse ${label}: ${(error as Error).message}`,
      );
    }
  }

  private serialize(data: Record<string, unknown>): string {
    return `${JSON.stringify(data, null, 2)}\n`;
  }
}
