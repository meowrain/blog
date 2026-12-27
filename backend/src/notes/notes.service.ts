import { ConflictException, Injectable } from '@nestjs/common';
import { MarkdownCollectionService } from '../common/collection.service';
import { asDisplayString } from '../common/validators';
import { GenericFrontmatter } from '../common/generic-frontmatter.service';
import {
  CreateNoteBodyDto,
  NoteDto,
  NoteFrontmatter,
  NoteListItemDto,
  UpdateNoteBodyDto,
} from './dto/note.dto';

const NOTE_FIELD_ORDER = [
  'published',
  'title',
  'tags',
  'draft',
  'pinned',
  'mood',
  'location',
  'unlockAt',
] as const;

function toBoolean(value: unknown): boolean {
  return value === true || value === 'true';
}

const asString = asDisplayString;

function normalizeTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    );
  }
  return [];
}

function normalizeDate(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

/** First meaningful line of a Markdown body, stripped of common syntax. */
export function noteExcerpt(content: string, maxLength = 120): string {
  const lines = (content ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 && !line.startsWith('```') && !line.startsWith('!['),
    );
  const first = lines[0] ?? '';
  const stripped = first
    .replace(/^#{1,6}\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`>~]/g, '')
    .trim();
  return stripped.length > maxLength
    ? `${stripped.slice(0, maxLength)}…`
    : stripped;
}

@Injectable()
export class NotesService {
  constructor(private readonly collection: MarkdownCollectionService) {}

  normalizeFrontmatter(raw: Record<string, unknown>): NoteFrontmatter {
    const fm: NoteFrontmatter = {
      ...raw,
      published: normalizeDate(raw.published),
      title: asString(raw.title),
      tags: normalizeTags(raw.tags),
      draft: toBoolean(raw.draft),
      pinned: toBoolean(raw.pinned),
      mood: asString(raw.mood),
      location: asString(raw.location),
    };
    if (raw.unlockAt instanceof Date) {
      fm.unlockAt = raw.unlockAt.toISOString();
    } else if (typeof raw.unlockAt === 'string' && raw.unlockAt.trim()) {
      fm.unlockAt = raw.unlockAt;
    } else {
      delete fm.unlockAt;
    }
    return fm;
  }

  async findAll(
    query: {
      search?: string;
      tag?: string;
      mood?: string;
      draft?: string;
      pinned?: string;
      sortBy?: string;
      order?: string;
    } = {},
  ): Promise<NoteListItemDto[]> {
    const items = await this.collection.list();
    const search = query.search?.trim().toLowerCase();
    const tag = query.tag?.trim().toLowerCase();
    const mood = query.mood?.trim().toLowerCase();
    const draftFilter =
      query.draft === 'true'
        ? true
        : query.draft === 'false'
          ? false
          : undefined;
    const pinnedFilter =
      query.pinned === 'true'
        ? true
        : query.pinned === 'false'
          ? false
          : undefined;

    const rows: NoteListItemDto[] = [];
    for (const item of items) {
      const fm = this.normalizeFrontmatter(item.frontmatter);
      if (draftFilter !== undefined && fm.draft !== draftFilter) continue;
      if (pinnedFilter !== undefined && fm.pinned !== pinnedFilter) continue;
      if (tag && !fm.tags.some((t) => t.toLowerCase() === tag)) continue;
      if (mood && fm.mood.toLowerCase() !== mood) continue;

      // The list needs the body for excerpts; reading is cheap for note-sized files.
      const full = await this.collection.read(item.path);
      const content = full.content;
      const excerpt = noteExcerpt(content);
      if (search) {
        const haystack = [
          fm.title,
          excerpt,
          fm.mood,
          fm.location,
          fm.tags.join(' '),
        ]
          .join('\n')
          .toLowerCase();
        if (
          !haystack.includes(search) &&
          !content.toLowerCase().includes(search)
        )
          continue;
      }
      rows.push({
        path: item.path,
        slug: item.slug,
        published: fm.published,
        title: fm.title,
        excerpt,
        tags: fm.tags,
        draft: fm.draft,
        pinned: fm.pinned,
        mood: fm.mood,
        location: fm.location,
        unlockAt: fm.unlockAt,
        mtimeMs: item.mtimeMs,
      });
    }

    const sortBy = query.sortBy ?? 'published';
    const ascending = query.order === 'asc';
    const direction = ascending ? 1 : -1;
    rows.sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      let delta = 0;
      if (sortBy === 'title') {
        delta = (a.title || a.excerpt).localeCompare(
          b.title || b.excerpt,
          'zh-CN',
        );
      } else if (sortBy === 'slug') {
        delta = a.slug.localeCompare(b.slug, 'zh-CN');
      } else {
        delta =
          (new Date(a.published).getTime() || 0) -
          (new Date(b.published).getTime() || 0);
      }
      delta *= direction;
      return delta || a.path.localeCompare(b.path);
    });
    return rows;
  }

  async findOne(relativePath: string): Promise<NoteDto> {
    const item = await this.collection.read(relativePath);
    return {
      path: item.path,
      slug: item.slug,
      frontmatter: this.normalizeFrontmatter(item.frontmatter),
      content: item.content,
    };
  }

  async create(dto: CreateNoteBodyDto): Promise<NoteDto> {
    const published = dto.published ?? new Date().toISOString();
    const slug = dto.slug?.trim() || this.defaultSlug(published);
    const fileName = `${slug}.md`;
    const fm = this.buildFrontmatter({
      published,
      title: dto.title ?? '',
      tags: dto.tags ?? [],
      draft: dto.draft ?? false,
      pinned: dto.pinned ?? false,
      mood: dto.mood ?? '',
      location: dto.location ?? '',
      unlockAt: dto.unlockAt ?? undefined,
    });
    const markdown = this.serialize(fm, dto.content ?? '');
    const exists = await this.collection.exists(fileName);
    if (exists) {
      throw new ConflictException(`Note already exists: ${fileName}`);
    }
    await this.collection.create(fileName, markdown);
    return this.findOne(fileName);
  }

  async update(relativePath: string, dto: UpdateNoteBodyDto): Promise<NoteDto> {
    const normalized = this.collection.normalizeFilePath(relativePath);
    const current = await this.collection.read(normalized);
    const fm = this.normalizeFrontmatter(current.frontmatter);

    const nextFm = this.buildFrontmatter({
      ...fm,
      published: dto.published ?? fm.published,
      title: dto.title ?? fm.title,
      tags: dto.tags ?? fm.tags,
      draft: dto.draft ?? fm.draft,
      pinned: dto.pinned ?? fm.pinned,
      mood: dto.mood ?? fm.mood,
      location: dto.location ?? fm.location,
      unlockAt:
        dto.unlockAt === undefined ? fm.unlockAt : (dto.unlockAt ?? undefined),
    });
    const content = dto.content ?? current.content;
    const markdown = this.serialize(nextFm, content);

    if (
      dto.newSlug &&
      dto.newSlug.trim() &&
      `${dto.newSlug.trim()}.md` !== normalized
    ) {
      const target = `${dto.newSlug.trim()}.md`;
      if ((await this.collection.exists(target)) && !dto.overwrite) {
        throw new ConflictException(`Target note already exists: ${target}`);
      }
      if (
        dto.overwrite &&
        (await this.collection.exists(target)) &&
        target !== normalized
      ) {
        await this.collection.remove(target);
      }
      await this.collection.rename(normalized, target, () => markdown);
      return this.findOne(target);
    }

    await this.collection.write(normalized, markdown);
    return this.findOne(normalized);
  }

  async remove(relativePath: string): Promise<{ backupPath: string | null }> {
    return this.collection.remove(relativePath);
  }

  async togglePinned(relativePath: string, pinned?: boolean): Promise<NoteDto> {
    const note = await this.findOne(relativePath);
    const next = pinned ?? !note.frontmatter.pinned;
    return this.update(relativePath, { pinned: next });
  }

  async toggleDraft(relativePath: string, draft?: boolean): Promise<NoteDto> {
    const note = await this.findOne(relativePath);
    const next = draft ?? !note.frontmatter.draft;
    return this.update(relativePath, { draft: next });
  }

  /** All tags used by notes with counts. */
  async tags(): Promise<{ name: string; count: number }[]> {
    const items = await this.collection.list();
    const counts = new Map<string, number>();
    for (const item of items) {
      for (const tag of normalizeTags(item.frontmatter.tags)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts, ([name, count]) => ({ name, count })).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }

  private defaultSlug(isoDate: string): string {
    const date = new Date(isoDate);
    const valid = Number.isNaN(date.getTime()) ? new Date() : date;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${valid.getFullYear()}-${pad(valid.getMonth() + 1)}-${pad(valid.getDate())}-note`;
  }

  private buildFrontmatter(input: {
    published: string;
    title: string;
    tags: string[];
    draft: boolean;
    pinned: boolean;
    mood: string;
    location: string;
    unlockAt?: string;
  }): NoteFrontmatter {
    const fm: NoteFrontmatter = {
      published: input.published,
      title: input.title,
      tags: input.tags,
      draft: input.draft,
      pinned: input.pinned,
      mood: input.mood,
      location: input.location,
    };
    if (input.unlockAt) {
      fm.unlockAt = input.unlockAt;
    }
    return fm;
  }

  private serialize(fm: NoteFrontmatter, content: string): string {
    const ordered: Record<string, unknown> = {};
    for (const key of NOTE_FIELD_ORDER) {
      const value = fm[key];
      if (value === undefined) continue;
      if (typeof value === 'string' && value === '' && key !== 'title')
        continue;
      if (Array.isArray(value) && value.length === 0) {
        ordered[key] = value;
        continue;
      }
      if (
        typeof value === 'boolean' &&
        !value &&
        (key === 'pinned' || key === 'draft')
      ) {
        ordered[key] = value;
        continue;
      }
      if (typeof value === 'string' && value === '' && key === 'title')
        continue;
      ordered[key] = value;
    }
    // preserve unknown frontmatter fields
    for (const [key, value] of Object.entries(fm)) {
      if (
        !(key in ordered) &&
        !NOTE_FIELD_ORDER.includes(key as (typeof NOTE_FIELD_ORDER)[number])
      ) {
        ordered[key] = value;
      }
    }
    return new GenericFrontmatter().serialize(content, ordered);
  }
}
