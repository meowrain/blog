import { BadRequestException } from '@nestjs/common';
import matter from 'gray-matter';

const FRONTMATTER_DELIMITER = '---';
const BOM = String.fromCharCode(0xfeff);

export interface GenericDocument<T = Record<string, unknown>> {
  frontmatter: T;
  content: string;
}

export interface SerializeOptions {
  /** Order of fields that should appear first when present. */
  fieldOrder?: readonly string[];
}

/**
 * Minimal gray-matter wrapper for the simple collections (notes, projects,
 * about): keeps unknown keys as-is, normalizes Dates to ISO strings, and
 * serializes with a stable key order.
 */
export class GenericFrontmatter {
  parse<T = Record<string, unknown>>(markdown: string): GenericDocument<T> {
    try {
      const { data, content } = matter(markdown);
      return {
        frontmatter: this.normalize(data) as T,
        content,
      };
    } catch (error) {
      throw new BadRequestException(
        `Failed to parse frontmatter: ${(error as Error).message}`,
      );
    }
  }

  /** Parse only the frontmatter block (cheap list reads). */
  parseOnly<T = Record<string, unknown>>(markdown: string): T {
    const block = this.extractFrontmatterBlock(markdown);
    if (block === null) {
      return {} as T;
    }
    try {
      const { data } = matter(block);
      return this.normalize(data) as T;
    } catch (error) {
      throw new BadRequestException(
        `Failed to parse frontmatter: ${(error as Error).message}`,
      );
    }
  }

  serialize<T extends Record<string, unknown>>(
    content: string,
    frontmatter: T,
    options: SerializeOptions = {},
  ): string {
    const ordered: Record<string, unknown> = {};
    for (const key of options.fieldOrder ?? []) {
      const value = frontmatter[key];
      if (value !== undefined && value !== null && value !== '') {
        ordered[key] = value;
      }
    }
    for (const [key, value] of Object.entries(frontmatter)) {
      if (!(key in ordered) && value !== undefined) {
        ordered[key] = value;
      }
    }
    return matter.stringify(
      content,
      this.toYamlSafe(ordered) as Record<string, unknown>,
    );
  }

  /** True when the document starts with a frontmatter block. */
  hasFrontmatter(markdown: string): boolean {
    const start = markdown.startsWith(BOM) ? 1 : 0;
    return markdown.startsWith(FRONTMATTER_DELIMITER, start);
  }

  extractFrontmatterBlock(markdown: string): string | null {
    const start = markdown.startsWith(BOM) ? 1 : 0;
    if (!markdown.startsWith(FRONTMATTER_DELIMITER, start)) {
      return null;
    }
    const openingLineEnd = markdown.indexOf(
      '\n',
      start + FRONTMATTER_DELIMITER.length,
    );
    if (openingLineEnd === -1) {
      return null;
    }
    let lineStart = openingLineEnd + 1;
    while (lineStart < markdown.length) {
      const lineEnd = markdown.indexOf('\n', lineStart);
      const line =
        lineEnd === -1
          ? markdown.slice(lineStart)
          : markdown.slice(lineStart, lineEnd);
      if (line.trimEnd() === FRONTMATTER_DELIMITER) {
        return markdown.slice(start, lineStart + FRONTMATTER_DELIMITER.length);
      }
      if (lineEnd === -1) {
        return null;
      }
      lineStart = lineEnd + 1;
    }
    return null;
  }

  /** Convert YAML Dates to ISO strings so JSON responses are stable. */
  private normalize(value: unknown): unknown {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? value : value.toISOString();
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.normalize(item));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(
        value as Record<string, unknown>,
      )) {
        if (inner !== undefined) {
          out[key] = this.normalize(inner);
        }
      }
      return out;
    }
    return value;
  }

  /** Dates must be real Date objects for gray-matter's YAML dumper. */
  private toYamlSafe(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.toYamlSafe(item));
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(
        value as Record<string, unknown>,
      )) {
        out[key] = this.toYamlSafe(inner);
      }
      return out;
    }
    return value;
  }
}
