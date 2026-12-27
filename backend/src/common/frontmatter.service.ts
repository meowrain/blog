import { Injectable, BadRequestException } from '@nestjs/common';
import matter from 'gray-matter';
import { FRONTMATTER_FIELDS, FRONTMATTER_DEFAULTS } from './constants';

const FRONTMATTER_DELIMITER = '---';

/** Built via fromCharCode: a literal U+FEFF in source is invisible and gets eaten by BOM-stripping tooling. */
const BOM = String.fromCharCode(0xfeff);

/** Characters that cannot appear in a file name: path separators plus the Windows-illegal set. */
const SLUG_ILLEGAL_CHARS = /[<>:"|?*\\/]+/g;

/** Control and format characters (zero-width, bidi marks, ...) carry no meaning in a slug. */
const SLUG_INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/gu;

const SLUG_MAX_LENGTH = 100;
const SLUG_FALLBACK = 'untitled';

/** Frontmatter keys owned by the posts schema (kept explicit so ordering stays readable). */
const KNOWN_ARTICLE_KEYS = new Set<string>([
  'title',
  'published',
  'updated',
  'description',
  'image',
  'thumb',
  'tags',
  'category',
  'draft',
  'lang',
  'pinned',
  'series',
  'seriesOrder',
  'seriesTotal',
]);

/**
 * Build-generated keys (`prevTitle` / `prevSlug` / `nextTitle` / `nextSlug`)
 * belong to the schema but are not edited from the admin; they travel through
 * `extra` so a rewrite keeps them verbatim.
 */

export interface ArticleFrontmatter {
  title: string;
  /** Always an ISO-8601 string; YAML date scalars are normalized on parse. */
  published: string;
  /** Optional ISO-8601 string. */
  updated?: string;
  description: string;
  image: string;
  thumb: string;
  tags: string[];
  /** Post category: usually a string, but the Astro schema also allows string[]. */
  category: string | string[];
  draft: boolean;
  lang: string;
  pinned: boolean;
  series: string;
  seriesOrder?: number;
  seriesTotal?: number;
  /**
   * Every other frontmatter key that is not part of the known schema above
   * (including the build-generated prev/next links and any user-added field).
   * Kept verbatim on write so editing an article never silently drops data.
   */
  extra?: Record<string, unknown>;
}

export interface ParsedArticle {
  frontmatter: ArticleFrontmatter;
  content: string;
}

/**
 * Partial update accepted by mergeFrontmatter / ArticlesService.update.
 * `undefined` means "leave alone"; `null` clears an optional field.
 */
export interface ArticleFrontmatterUpdate {
  title?: string;
  published?: string;
  updated?: string | null;
  description?: string;
  image?: string;
  thumb?: string;
  tags?: string[];
  category?: string | string[];
  draft?: boolean;
  lang?: string;
  pinned?: boolean;
  series?: string;
  seriesOrder?: number | null;
  seriesTotal?: number | null;
  extra?: Record<string, unknown>;
}

@Injectable()
export class FrontmatterService {
  /**
   * Parse frontmatter + body from a full markdown document.
   *
   * `rawData` is the untouched YAML mapping (safe defaults applied only for
   * the known fields); every unknown key is carried in `frontmatter.extra`.
   */
  parseFrontmatter(markdown: string): ParsedArticle {
    try {
      const { data, content } = matter(markdown);
      return {
        frontmatter: this.normalizeFrontmatter(data),
        content,
      };
    } catch (error) {
      throw new BadRequestException(
        `Failed to parse frontmatter: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Parse only the frontmatter block of a markdown document.
   *
   * The body is located but never copied or handed to the YAML parser, which
   * makes this considerably cheaper than `parseFrontmatter` when only the
   * metadata matters (article lists, tag/category checks).
   */
  parseFrontmatterOnly(markdown: string): ArticleFrontmatter {
    const block = this.extractFrontmatterBlock(markdown);
    if (block === null) {
      // No (or unterminated) frontmatter block: fall back to the defaults.
      return this.normalizeFrontmatter({});
    }

    try {
      const { data } = matter(block);
      return this.normalizeFrontmatter(data);
    } catch (error) {
      throw new BadRequestException(
        `Failed to parse frontmatter: ${(error as Error).message}`,
      );
    }
  }

  /**
   * True when the document opens a frontmatter block.
   */
  startsFrontmatter(markdown: string): boolean {
    const start = markdown.startsWith(BOM) ? 1 : 0;
    return markdown.startsWith(FRONTMATTER_DELIMITER, start);
  }

  /**
   * Return the leading `--- ... ---` block, or null when the document has none.
   */
  extractFrontmatterBlock(markdown: string): string | null {
    const start = markdown.startsWith(BOM) ? 1 : 0;
    if (!this.startsFrontmatter(markdown)) {
      return null;
    }

    const openingLineEnd = markdown.indexOf(
      '\n',
      start + FRONTMATTER_DELIMITER.length,
    );
    if (openingLineEnd === -1) {
      return null;
    }

    const closingStart = this.findClosingDelimiter(
      markdown,
      openingLineEnd + 1,
    );
    if (closingStart === -1) {
      return null;
    }

    return markdown.slice(start, closingStart + FRONTMATTER_DELIMITER.length);
  }

  /**
   * Write frontmatter and content to markdown format.
   *
   * Known fields are serialized in a stable order and every unknown key in
   * `extra` is appended unchanged. `undefined` optional values are omitted.
   */
  writeFrontmatter(parsedArticle: ParsedArticle): string {
    const { frontmatter, content } = parsedArticle;
    this.validateFrontmatter(frontmatter);
    return matter.stringify(content, this.serializeFrontmatter(frontmatter));
  }

  /**
   * Validate frontmatter fields.
   */
  validateFrontmatter(frontmatter: Partial<ArticleFrontmatter>): void {
    if (!frontmatter.title || frontmatter.title.trim().length === 0) {
      throw new BadRequestException('Title is required');
    }

    if (frontmatter.tags && !Array.isArray(frontmatter.tags)) {
      throw new BadRequestException('Tags must be an array');
    }

    if (
      frontmatter.draft !== undefined &&
      typeof frontmatter.draft !== 'boolean'
    ) {
      throw new BadRequestException('Draft must be a boolean');
    }

    if (
      frontmatter.pinned !== undefined &&
      typeof frontmatter.pinned !== 'boolean'
    ) {
      throw new BadRequestException('Pinned must be a boolean');
    }

    if (
      frontmatter.published &&
      frontmatter.published !== '' &&
      isNaN(new Date(frontmatter.published).getTime())
    ) {
      throw new BadRequestException('Invalid published date');
    }

    if (
      frontmatter.updated !== undefined &&
      frontmatter.updated !== '' &&
      isNaN(new Date(frontmatter.updated).getTime())
    ) {
      throw new BadRequestException('Invalid updated date');
    }

    if (
      frontmatter.category !== undefined &&
      typeof frontmatter.category !== 'string' &&
      !(
        Array.isArray(frontmatter.category) &&
        frontmatter.category.every((c) => typeof c === 'string')
      )
    ) {
      throw new BadRequestException(
        'Category must be a string or an array of strings',
      );
    }

    if (
      frontmatter.seriesOrder !== undefined &&
      (typeof frontmatter.seriesOrder !== 'number' ||
        !Number.isFinite(frontmatter.seriesOrder))
    ) {
      throw new BadRequestException('seriesOrder must be a finite number');
    }

    if (
      frontmatter.seriesTotal !== undefined &&
      (typeof frontmatter.seriesTotal !== 'number' ||
        !Number.isInteger(frontmatter.seriesTotal) ||
        frontmatter.seriesTotal < 1)
    ) {
      throw new BadRequestException('seriesTotal must be a positive integer');
    }
  }

  /**
   * Merge frontmatter updates (partial update).
   *
   * A `null` value clears an optional field; `undefined` leaves it unchanged.
   * `extra` is shallow-merged on top of existing unknown keys so a caller that
   * only edits one custom field does not wipe the rest.
   */
  mergeFrontmatter(
    existing: ArticleFrontmatter,
    updates: ArticleFrontmatterUpdate,
  ): ArticleFrontmatter {
    const merged: ArticleFrontmatter = {
      title: updates.title ?? existing.title,
      published: updates.published ?? existing.published,
      description: updates.description ?? existing.description,
      image: updates.image ?? existing.image,
      thumb: updates.thumb ?? existing.thumb,
      tags: updates.tags ?? existing.tags,
      category: updates.category ?? existing.category,
      draft: updates.draft ?? existing.draft,
      lang: updates.lang ?? existing.lang,
      pinned: updates.pinned ?? existing.pinned,
      series: updates.series ?? existing.series,
    };

    if (updates.updated === null) {
      // explicit clear
    } else if (updates.updated !== undefined) {
      merged.updated = updates.updated;
    } else if (existing.updated !== undefined) {
      merged.updated = existing.updated;
    }

    if (updates.seriesOrder === null) {
      // explicit clear
    } else if (updates.seriesOrder !== undefined) {
      merged.seriesOrder = updates.seriesOrder;
    } else if (existing.seriesOrder !== undefined) {
      merged.seriesOrder = existing.seriesOrder;
    }

    if (updates.seriesTotal === null) {
      // explicit clear
    } else if (updates.seriesTotal !== undefined) {
      merged.seriesTotal = updates.seriesTotal;
    } else if (existing.seriesTotal !== undefined) {
      merged.seriesTotal = existing.seriesTotal;
    }

    if (updates.extra !== undefined) {
      merged.extra = { ...(existing.extra ?? {}), ...updates.extra };
    } else if (existing.extra !== undefined) {
      merged.extra = { ...existing.extra };
    }

    return merged;
  }

  /**
   * Generate slug from title.
   */
  generateSlug(title: string): string {
    const slug = title
      .normalize('NFKC')
      .replace(SLUG_ILLEGAL_CHARS, ' ')
      .replace(SLUG_INVISIBLE_CHARS, ' ')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+|[-.\s]+$/g, '');

    if (slug.length === 0) {
      return SLUG_FALLBACK;
    }

    const codePoints = Array.from(slug);
    if (codePoints.length <= SLUG_MAX_LENGTH) {
      return slug;
    }

    return (
      codePoints
        .slice(0, SLUG_MAX_LENGTH)
        .join('')
        .replace(/[-.\s]+$/, '') || SLUG_FALLBACK
    );
  }

  /**
   * Normalize parsed YAML data into the typed frontmatter shape.
   * Unknown keys are preserved verbatim under `extra`.
   */
  private normalizeFrontmatter(
    data: Record<string, unknown>,
  ): ArticleFrontmatter {
    const normalized: ArticleFrontmatter = {
      title: this.asString(data[FRONTMATTER_FIELDS.TITLE]),
      published:
        this.normalizeDate(data[FRONTMATTER_FIELDS.PUBLISHED]) ??
        new Date().toISOString(),
      description:
        this.asString(data[FRONTMATTER_FIELDS.DESCRIPTION]) ||
        FRONTMATTER_DEFAULTS.description,
      image:
        this.asString(data[FRONTMATTER_FIELDS.IMAGE]) ||
        FRONTMATTER_DEFAULTS.image,
      thumb:
        this.asString(data[FRONTMATTER_FIELDS.THUMB]) ||
        FRONTMATTER_DEFAULTS.thumb,
      tags: this.normalizeTags(data[FRONTMATTER_FIELDS.TAGS]),
      category: this.normalizeCategory(data[FRONTMATTER_FIELDS.CATEGORY]),
      draft:
        this.toBoolean(data[FRONTMATTER_FIELDS.DRAFT]) ??
        FRONTMATTER_DEFAULTS.draft,
      lang:
        this.asString(data[FRONTMATTER_FIELDS.LANG]) ||
        FRONTMATTER_DEFAULTS.lang,
      pinned:
        this.toBoolean(data[FRONTMATTER_FIELDS.PINNED]) ??
        FRONTMATTER_DEFAULTS.pinned,
      series:
        this.asString(data[FRONTMATTER_FIELDS.SERIES]) ||
        FRONTMATTER_DEFAULTS.series,
    };

    const updated = this.normalizeDate(data[FRONTMATTER_FIELDS.UPDATED]);
    if (updated !== undefined) {
      normalized.updated = updated;
    }

    const seriesOrder = this.normalizeOptionalNumber(
      data[FRONTMATTER_FIELDS.SERIES_ORDER],
    );
    if (seriesOrder !== undefined) {
      normalized.seriesOrder = seriesOrder;
    }

    const seriesTotal = this.normalizeOptionalNumber(
      data[FRONTMATTER_FIELDS.SERIES_TOTAL],
    );
    if (seriesTotal !== undefined) {
      normalized.seriesTotal = seriesTotal;
    }

    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (!KNOWN_ARTICLE_KEYS.has(key)) {
        extra[key] = this.sanitizeExtraValue(value);
      }
    }
    if (Object.keys(extra).length > 0) {
      normalized.extra = extra;
    }

    return normalized;
  }

  /**
   * Convert Dates produced by the YAML parser back into stable values so
   * unknown fields serialize cleanly. Values that already round-trip stay as-is.
   */
  private sanitizeExtraValue(value: unknown): unknown {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? value : value.toISOString();
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeExtraValue(item));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(
        value as Record<string, unknown>,
      )) {
        out[key] = this.sanitizeExtraValue(inner);
      }
      return out;
    }
    return value;
  }

  private asString(value: unknown): string {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? '' : value.toISOString();
    }
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    return '';
  }

  private toBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const lowered = value.trim().toLowerCase();
      if (lowered === 'true') return true;
      if (lowered === 'false') return false;
    }
    return undefined;
  }

  private normalizeOptionalNumber(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return undefined;
  }

  private normalizeCategory(value: unknown): string | string[] {
    if (Array.isArray(value)) {
      return value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
    return this.asString(value);
  }

  /**
   * Collapse every way a date can arrive from YAML into a single ISO string.
   */
  private normalizeDate(value: unknown): string | undefined {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? undefined : value.toISOString();
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      const date = new Date(value);
      return isNaN(date.getTime()) ? undefined : date.toISOString();
    }

    return undefined;
  }

  /**
   * Normalize tags to always be an array.
   */
  private normalizeTags(tags: unknown): string[] {
    if (!tags) {
      return [];
    }

    if (Array.isArray(tags)) {
      return tags.filter(
        (t): t is string => typeof t === 'string' && t.trim().length > 0,
      );
    }

    if (typeof tags === 'string') {
      return tags
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    }

    return [];
  }

  /**
   * Serialize frontmatter for YAML output: stable known-field order followed by
   * every unknown key. Optional undefined/null fields are omitted.
   */
  private serializeFrontmatter(
    frontmatter: ArticleFrontmatter,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {
      [FRONTMATTER_FIELDS.TITLE]: frontmatter.title,
      [FRONTMATTER_FIELDS.PUBLISHED]: frontmatter.published,
    };

    if (frontmatter.updated !== undefined) {
      out[FRONTMATTER_FIELDS.UPDATED] = frontmatter.updated;
    }

    out[FRONTMATTER_FIELDS.DESCRIPTION] = frontmatter.description;
    out[FRONTMATTER_FIELDS.IMAGE] = frontmatter.image;
    if (frontmatter.thumb !== undefined && frontmatter.thumb !== '') {
      out[FRONTMATTER_FIELDS.THUMB] = frontmatter.thumb;
    }
    out[FRONTMATTER_FIELDS.TAGS] = frontmatter.tags;
    out[FRONTMATTER_FIELDS.CATEGORY] = frontmatter.category;
    out[FRONTMATTER_FIELDS.DRAFT] = frontmatter.draft;
    out[FRONTMATTER_FIELDS.LANG] = frontmatter.lang;
    if (frontmatter.pinned) {
      out[FRONTMATTER_FIELDS.PINNED] = frontmatter.pinned;
    }
    if (frontmatter.series !== undefined && frontmatter.series !== '') {
      out[FRONTMATTER_FIELDS.SERIES] = frontmatter.series;
    }
    if (frontmatter.seriesOrder !== undefined) {
      out[FRONTMATTER_FIELDS.SERIES_ORDER] = frontmatter.seriesOrder;
    }
    if (frontmatter.seriesTotal !== undefined) {
      out[FRONTMATTER_FIELDS.SERIES_TOTAL] = frontmatter.seriesTotal;
    }

    if (frontmatter.extra) {
      for (const [key, value] of Object.entries(frontmatter.extra)) {
        // Never let an unknown key shadow a known field managed above.
        if (!(key in out)) {
          out[key] = value;
        }
      }
    }

    return out;
  }

  /**
   * Find the offset of the line that closes the frontmatter block, or -1.
   */
  private findClosingDelimiter(markdown: string, from: number): number {
    let lineStart = from;

    while (lineStart < markdown.length) {
      const lineEnd = markdown.indexOf('\n', lineStart);

      if (markdown.startsWith(FRONTMATTER_DELIMITER, lineStart)) {
        const line =
          lineEnd === -1
            ? markdown.slice(lineStart)
            : markdown.slice(lineStart, lineEnd);
        if (line.trimEnd() === FRONTMATTER_DELIMITER) {
          return lineStart;
        }
      }

      if (lineEnd === -1) {
        return -1;
      }
      lineStart = lineEnd + 1;
    }

    return -1;
  }
}
