import { Injectable } from '@nestjs/common';
import { MarkdownCollectionService } from '../common/collection.service';
import { GenericFrontmatter } from '../common/generic-frontmatter.service';
import {
  AboutDto,
  AboutFrontmatter,
  UpdateAboutBodyDto,
} from './dto/about.dto';

const ABOUT_FILE = 'about.md';
const ABOUT_FIELD_ORDER = ['title', 'description', 'updated'] as const;

/**
 * The about page is a single Markdown document (`about.md`). It may legitimately
 * not exist yet; updating then creates it.
 */
@Injectable()
export class AboutService {
  constructor(private readonly collection: MarkdownCollectionService) {}

  async get(): Promise<AboutDto> {
    if (!(await this.collection.exists(ABOUT_FILE))) {
      return {
        path: ABOUT_FILE,
        frontmatter: { title: '关于我', description: '' },
        content: '',
        exists: false,
      };
    }
    const item = await this.collection.read(ABOUT_FILE);
    return {
      path: item.path,
      frontmatter: this.normalize(item.frontmatter),
      content: item.content,
      exists: true,
      mtimeMs: item.mtimeMs,
    };
  }

  async update(dto: UpdateAboutBodyDto): Promise<AboutDto> {
    const current = await this.get();
    const fm: AboutFrontmatter = {
      ...current.frontmatter,
      title: dto.title ?? current.frontmatter.title,
      description: dto.description ?? current.frontmatter.description,
    };
    if (dto.updated === null) {
      delete fm.updated;
    } else if (dto.updated !== undefined) {
      fm.updated = dto.updated;
    }
    const content = dto.content ?? current.content;

    const ordered: Record<string, unknown> = {};
    for (const key of ABOUT_FIELD_ORDER) {
      const value = fm[key];
      if (value === undefined) continue;
      ordered[key] = value;
    }
    for (const [key, value] of Object.entries(fm)) {
      if (!(key in ordered) && value !== undefined) {
        ordered[key] = value;
      }
    }
    const markdown = new GenericFrontmatter().serialize(content, ordered);
    await this.collection.write(ABOUT_FILE, markdown);
    return this.get();
  }

  private normalize(raw: Record<string, unknown>): AboutFrontmatter {
    const fm: AboutFrontmatter = {
      ...raw,
      title: typeof raw.title === 'string' ? raw.title : '关于我',
      description: typeof raw.description === 'string' ? raw.description : '',
    };
    const updated: unknown = fm.updated;
    if (updated instanceof Date) {
      fm.updated = updated.toISOString();
    } else if (typeof updated === 'string' && updated.trim()) {
      fm.updated = updated.trim();
    } else {
      delete fm.updated;
    }
    return fm;
  }
}
