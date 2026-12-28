import {
  IsArray,
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import { SAFE_SEGMENT_PATTERN } from '../../common/validators';

export interface NoteFrontmatter {
  published: string;
  title: string;
  tags: string[];
  draft: boolean;
  pinned: boolean;
  mood: string;
  location: string;
  unlockAt?: string;
  [key: string]: unknown;
}

export interface NoteDto {
  path: string;
  slug: string;
  frontmatter: NoteFrontmatter;
  content: string;
}

export interface NoteListItemDto {
  path: string;
  slug: string;
  published: string;
  title: string;
  /** First non-empty line of the body, used when title is empty. */
  excerpt: string;
  tags: string[];
  draft: boolean;
  pinned: boolean;
  mood: string;
  location: string;
  unlockAt?: string;
  mtimeMs: number;
}

export interface CreateNoteDto {
  content: string;
  published?: string;
  title?: string;
  tags?: string[];
  draft?: boolean;
  pinned?: boolean;
  mood?: string;
  location?: string;
  unlockAt?: string | null;
  /** Optional explicit file name (without .md). */
  slug?: string;
}

export class CreateNoteBodyDto implements CreateNoteDto {
  @IsString()
  content!: string;

  @IsOptional()
  @IsISO8601()
  published?: string;

  @IsOptional()
  @IsString()
  @Length(0, 200)
  title?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsBoolean()
  draft?: boolean;

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  mood?: string;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  location?: string;

  @IsOptional()
  @IsISO8601()
  unlockAt?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Matches(SAFE_SEGMENT_PATTERN, { message: 'contains invalid characters' })
  slug?: string;
}

export class UpdateNoteBodyDto {
  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsISO8601()
  published?: string;

  @IsOptional()
  @IsString()
  @Length(0, 200)
  title?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsBoolean()
  draft?: boolean;

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  mood?: string;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  location?: string;

  @IsOptional()
  @IsISO8601()
  unlockAt?: string | null;

  /** Rename the file (the anchor / URL changes with it). */
  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Matches(SAFE_SEGMENT_PATTERN, { message: 'contains invalid characters' })
  newSlug?: string;

  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}

export class ListNotesQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  tag?: string;

  @IsOptional()
  @IsString()
  mood?: string;

  @IsOptional()
  @IsString()
  draft?: string;

  @IsOptional()
  @IsString()
  pinned?: string;

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsString()
  order?: string;
}
