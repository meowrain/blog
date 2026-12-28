import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import path from 'path';
import { FileService } from './file.service';
import { GenericFrontmatter } from './generic-frontmatter.service';
import { BACKUP_AREAS } from './constants';
import { toPosix } from './path.util';

export interface CollectionItem<T> {
  /** File name relative to the collection directory, e.g. `2026-08-30-summer.md`. */
  path: string;
  slug: string;
  frontmatter: T;
  content: string;
  mtimeMs: number;
  size: number;
}

export interface CollectionListItem<T> {
  path: string;
  slug: string;
  frontmatter: T;
  mtimeMs: number;
  size: number;
}

export interface CollectionListQuery {
  page?: number;
  limit?: number;
}

const DEFAULT_EXTENSIONS = ['.md', '.mdx'];

/**
 * Shared file-backed collection for flat directories of Markdown documents
 * (notes, projects, about). All paths are validated to stay inside the root,
 * and every write goes through the area's FileService so backups use the same
 * restore machinery as posts.
 */
@Injectable()
export class MarkdownCollectionService {
  readonly frontmatter = new GenericFrontmatter();

  constructor(
    readonly fileService: FileService,
    readonly rootDir: string,
    readonly area: string = BACKUP_AREAS.POSTS,
    readonly extensions: string[] = DEFAULT_EXTENSIONS,
  ) {}

  /** Resolve a relative file path, rejecting traversal and absolute paths. */
  resolvePath(relativePath: string): string {
    const normalized = toPosix(relativePath ?? '').replace(/^\/+/, '');
    if (!normalized || normalized === '.') {
      throw new BadRequestException('File path is required');
    }
    const parts = normalized.split('/');
    if (parts.some((part) => part === '..' || part === '.' || part === '')) {
      throw new BadRequestException('Invalid path: access denied');
    }
    const absolute = path.resolve(this.rootDir, normalized);
    const relative = path.relative(path.resolve(this.rootDir), absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BadRequestException('Invalid path: access denied');
    }
    return absolute;
  }

  /** Normalize and validate a file path including its allowed extension. */
  normalizeFilePath(relativePath: string): string {
    const normalized = toPosix(relativePath ?? '').replace(/^\/+/, '');
    const absolute = this.resolvePath(normalized);
    const ext = path.extname(absolute).toLowerCase();
    if (!this.extensions.includes(ext)) {
      throw new BadRequestException(
        `Unsupported file extension: ${ext || '(none)'} (allowed: ${this.extensions.join(', ')})`,
      );
    }
    return normalized;
  }

  slugOf(relativePath: string): string {
    return path.posix.basename(
      toPosix(relativePath),
      path.posix.extname(relativePath),
    );
  }

  async exists(relativePath: string): Promise<boolean> {
    try {
      await fs.access(this.resolvePath(relativePath));
      return true;
    } catch {
      return false;
    }
  }

  async read(
    relativePath: string,
  ): Promise<CollectionItem<Record<string, unknown>>> {
    const normalized = this.normalizeFilePath(relativePath);
    const absolute = this.resolvePath(normalized);
    let raw: string;
    let stats;
    try {
      stats = await fs.stat(absolute);
      raw = await fs.readFile(absolute, 'utf-8');
    } catch {
      throw new NotFoundException(`File not found: ${normalized}`);
    }
    const parsed = this.frontmatter.parse(raw);
    return {
      path: normalized,
      slug: this.slugOf(normalized),
      frontmatter: parsed.frontmatter,
      content: parsed.content,
      mtimeMs: stats.mtimeMs,
      size: stats.size,
    };
  }

  /** Read only the frontmatter block of a document at an absolute path. */
  async readMeta(
    relativePath: string,
    absolutePath?: string,
  ): Promise<CollectionListItem<Record<string, unknown>>> {
    const absolute = absolutePath ?? this.resolvePath(relativePath);
    const stats = await fs.stat(absolute);
    const handle = await fs.open(absolute, 'r');
    let head = '';
    try {
      const buffer = Buffer.allocUnsafe(16 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      head = buffer.toString('utf-8', 0, bytesRead);
    } finally {
      await handle.close();
    }
    let raw = head;
    if (
      this.frontmatter.hasFrontmatter(head) &&
      this.frontmatter.extractFrontmatterBlock(head) === null
    ) {
      raw = await fs.readFile(absolute, 'utf-8');
    }
    return {
      path: toPosix(relativePath),
      slug: this.slugOf(relativePath),
      frontmatter: this.frontmatter.parseOnly(raw),
      mtimeMs: stats.mtimeMs,
      size: stats.size,
    };
  }

  /** List every document in the collection directory (flat, no recursion). */
  async list(): Promise<CollectionListItem<Record<string, unknown>>[]> {
    let entries;
    try {
      entries = await fs.readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const files: CollectionListItem<Record<string, unknown>>[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!this.extensions.includes(ext)) continue;
      try {
        files.push(
          await this.readMeta(entry.name, path.join(this.rootDir, entry.name)),
        );
      } catch {
        // File vanished between readdir and read
      }
    }
    return files;
  }

  async listRawFiles(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.rootDir, { withFileTypes: true });
      return entries
        .filter(
          (entry) =>
            entry.isFile() &&
            this.extensions.includes(path.extname(entry.name).toLowerCase()),
        )
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  async write(relativePath: string, content: string): Promise<void> {
    const normalized = this.normalizeFilePath(relativePath);
    await this.fileService.writeFile(normalized, content);
  }

  /** Create only when absent; throws 409 otherwise. */
  async create(
    relativePath: string,
    content: string,
    overwrite = false,
  ): Promise<void> {
    const normalized = this.normalizeFilePath(relativePath);
    if (overwrite) {
      await this.fileService.writeFile(normalized, content);
      return;
    }
    const created = await this.fileService.writeFileIfAbsent(
      normalized,
      content,
    );
    if (!created) {
      throw new ConflictException(`File already exists: ${normalized}`);
    }
  }

  /** Read-modify-write under the file lock. */
  async update(
    relativePath: string,
    mutator: (current: string) => string,
  ): Promise<void> {
    const normalized = this.normalizeFilePath(relativePath);
    await this.fileService.updateFile(normalized, mutator);
  }

  /** Move (rename) a file, refusing to overwrite an existing target. */
  async rename(
    oldPath: string,
    newPath: string,
    transform?: (markdown: string) => string,
  ): Promise<void> {
    const from = this.normalizeFilePath(oldPath);
    const to = this.normalizeFilePath(newPath);
    const mutator = transform ?? ((current: string) => current);
    if (from === to) {
      await this.fileService.updateFile(from, mutator);
      return;
    }
    if (await this.exists(to)) {
      throw new ConflictException(`Target file already exists: ${to}`);
    }
    await this.fileService.moveAndUpdate(from, to, mutator);
  }

  async remove(relativePath: string): Promise<{ backupPath: string | null }> {
    const normalized = this.normalizeFilePath(relativePath);
    if (!(await this.exists(normalized))) {
      throw new NotFoundException(`File not found: ${normalized}`);
    }
    const backupPath = await this.fileService.deleteFile(normalized);
    return { backupPath };
  }
}
