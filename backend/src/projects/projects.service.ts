import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { MarkdownCollectionService } from '../common/collection.service';
import { asDisplayString } from '../common/validators';
import { GenericFrontmatter } from '../common/generic-frontmatter.service';
import {
  CreateProjectBodyDto,
  DEFAULT_PROJECT_ICON,
  ListProjectsQueryDto,
  ProjectDto,
  ProjectFrontmatter,
  ProjectListItemDto,
  ProjectStatus,
  UpdateProjectBodyDto,
} from './dto/project.dto';

const PROJECT_FIELD_ORDER = [
  'title',
  'description',
  'url',
  'repo',
  'cnb',
  'icon',
  'logo',
  'image',
  'tags',
  'status',
  'featured',
  'order',
  'published',
  'draft',
] as const;

const STATUSES: ProjectStatus[] = ['active', 'wip', 'archived'];

const asString = asDisplayString;

function normalizeDate(
  value: unknown,
  fallback = new Date().toISOString(),
): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return fallback;
}

function normalizeTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    );
  }
  return [];
}

function normalizeStatus(value: unknown): ProjectStatus {
  return STATUSES.includes(value as ProjectStatus)
    ? (value as ProjectStatus)
    : 'active';
}

function normalizeOrder(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

@Injectable()
export class ProjectsService {
  constructor(private readonly collection: MarkdownCollectionService) {}

  normalizeFrontmatter(raw: Record<string, unknown>): ProjectFrontmatter {
    const fm: ProjectFrontmatter = {
      ...raw,
      title: asString(raw.title),
      description: asString(raw.description),
      url: asString(raw.url),
      repo: asString(raw.repo),
      cnb: asString(raw.cnb),
      icon: asString(raw.icon) || DEFAULT_PROJECT_ICON,
      logo: asString(raw.logo),
      image: asString(raw.image),
      tags: normalizeTags(raw.tags),
      status: normalizeStatus(raw.status),
      featured: raw.featured === true || raw.featured === 'true',
      published: normalizeDate(raw.published),
      draft: raw.draft === true || raw.draft === 'true',
    };
    const order = normalizeOrder(raw.order);
    if (order !== undefined) {
      fm.order = order;
    } else {
      delete fm.order;
    }
    return fm;
  }

  async findAll(
    query: ListProjectsQueryDto = {},
  ): Promise<ProjectListItemDto[]> {
    const items = await this.collection.list();
    const search = query.search?.trim().toLowerCase();
    const tag = query.tag?.trim().toLowerCase();
    const featured =
      query.featured === 'true'
        ? true
        : query.featured === 'false'
          ? false
          : undefined;
    const draft =
      query.draft === 'true'
        ? true
        : query.draft === 'false'
          ? false
          : undefined;
    const status = query.status?.trim();

    const rows: ProjectListItemDto[] = items
      .map((item) => ({
        path: item.path,
        slug: item.slug,
        frontmatter: this.normalizeFrontmatter(item.frontmatter),
        mtimeMs: item.mtimeMs,
      }))
      .filter((item) => {
        const fm = item.frontmatter;
        if (status && fm.status !== status) return false;
        if (featured !== undefined && fm.featured !== featured) return false;
        if (draft !== undefined && fm.draft !== draft) return false;
        if (tag && !fm.tags.some((t) => t.toLowerCase() === tag)) return false;
        if (search) {
          const haystack = [
            fm.title,
            fm.description,
            fm.tags.join(' '),
            fm.url,
            fm.repo,
            fm.cnb,
          ]
            .join('\n')
            .toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      });

    // Display order: featured first, then explicit order ascending, then published desc.
    rows.sort((a, b) => {
      if (a.frontmatter.featured !== b.frontmatter.featured) {
        return a.frontmatter.featured ? -1 : 1;
      }
      const ao = a.frontmatter.order ?? Number.POSITIVE_INFINITY;
      const bo = b.frontmatter.order ?? Number.POSITIVE_INFINITY;
      if (ao !== bo) return ao - bo;
      const delta =
        (new Date(b.frontmatter.published).getTime() || 0) -
        (new Date(a.frontmatter.published).getTime() || 0);
      return delta || a.slug.localeCompare(b.slug, 'zh-CN');
    });
    return rows;
  }

  async findOne(relativePath: string): Promise<ProjectDto> {
    const item = await this.collection.read(relativePath);
    return {
      path: item.path,
      slug: item.slug,
      frontmatter: this.normalizeFrontmatter(item.frontmatter),
      content: item.content,
    };
  }

  async create(dto: CreateProjectBodyDto): Promise<ProjectDto> {
    const title = dto.title.trim();
    if (!title) {
      throw new BadRequestException('Title is required');
    }
    const slug = dto.slug?.trim() || this.slugify(title);
    const fileName = `${slug}.md`;
    if (await this.collection.exists(fileName)) {
      throw new ConflictException(`Project already exists: ${fileName}`);
    }
    const fm = this.normalizeFrontmatter({
      title,
      description: dto.description ?? '',
      url: dto.url ?? '',
      repo: dto.repo ?? '',
      cnb: dto.cnb ?? '',
      icon: dto.icon ?? DEFAULT_PROJECT_ICON,
      logo: dto.logo ?? '',
      image: dto.image ?? '',
      tags: dto.tags ?? [],
      status: dto.status ?? 'active',
      featured: dto.featured ?? false,
      order: dto.order ?? undefined,
      published: dto.published ?? new Date().toISOString(),
      draft: dto.draft ?? false,
    });
    const markdown = this.serialize(fm, dto.content ?? '');
    await this.collection.create(fileName, markdown);
    return this.findOne(fileName);
  }

  async update(
    relativePath: string,
    dto: UpdateProjectBodyDto,
  ): Promise<ProjectDto> {
    const normalized = this.collection.normalizeFilePath(relativePath);
    const current = await this.collection.read(normalized);
    const existing = this.normalizeFrontmatter(current.frontmatter);

    const next = this.normalizeFrontmatter({
      ...existing,
      title: dto.title ?? existing.title,
      description: dto.description ?? existing.description,
      url: dto.url ?? existing.url,
      repo: dto.repo ?? existing.repo,
      cnb: dto.cnb ?? existing.cnb,
      icon: dto.icon ?? existing.icon,
      logo: dto.logo ?? existing.logo,
      image: dto.image ?? existing.image,
      tags: dto.tags ?? existing.tags,
      status: dto.status ?? existing.status,
      featured: dto.featured ?? existing.featured,
      order: dto.clearOrder
        ? undefined
        : dto.order === null
          ? undefined
          : (dto.order ?? existing.order),
      published: dto.published ?? existing.published,
      draft: dto.draft ?? existing.draft,
    });
    if (!next.title.trim()) {
      throw new BadRequestException('Title is required');
    }

    const content = dto.content ?? current.content;
    const markdown = this.serialize(next, content);

    if (
      dto.newSlug &&
      dto.newSlug.trim() &&
      `${dto.newSlug.trim()}.md` !== normalized
    ) {
      const target = `${dto.newSlug.trim()}.md`;
      if ((await this.collection.exists(target)) && !dto.overwrite) {
        throw new ConflictException(`Target project already exists: ${target}`);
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

  async toggleDraft(
    relativePath: string,
    draft?: boolean,
  ): Promise<ProjectDto> {
    const project = await this.findOne(relativePath);
    return this.update(relativePath, {
      draft: draft ?? !project.frontmatter.draft,
    });
  }

  async toggleFeatured(
    relativePath: string,
    featured?: boolean,
  ): Promise<ProjectDto> {
    const project = await this.findOne(relativePath);
    return this.update(relativePath, {
      featured: featured ?? !project.frontmatter.featured,
    });
  }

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

  private slugify(title: string): string {
    const slug = title
      .normalize('NFKC')
      .replace(/[<>:"|?*\\/]+/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+|[-.\s]+$/g, '');
    return slug || `project-${Date.now()}`;
  }

  private serialize(fm: ProjectFrontmatter, content: string): string {
    const ordered: Record<string, unknown> = {};
    for (const key of PROJECT_FIELD_ORDER) {
      const value = fm[key];
      if (value === undefined) continue;
      // Drop empty optional fields except the ones the schema defaults.
      if (
        typeof value === 'string' &&
        value === '' &&
        !['description', 'url', 'repo', 'cnb', 'logo', 'image'].includes(key)
      ) {
        continue;
      }
      ordered[key] = value;
    }
    // Empty strings for optional fields can be omitted to keep files tidy, but
    // an empty tags array is fine to omit as the schema defaults to [].
    if (
      Array.isArray(ordered.tags) &&
      (ordered.tags as string[]).length === 0
    ) {
      delete ordered.tags;
    }
    for (const [key, value] of Object.entries(fm)) {
      if (!(key in ordered) && value !== undefined) {
        ordered[key] = value;
      }
    }
    return new GenericFrontmatter().serialize(content, ordered);
  }
}
