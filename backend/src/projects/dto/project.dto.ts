import {
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { SAFE_SEGMENT_PATTERN } from '../../common/validators';

export type ProjectStatus = 'active' | 'wip' | 'archived';

export interface ProjectFrontmatter {
  title: string;
  description: string;
  url: string;
  repo: string;
  cnb: string;
  icon: string;
  logo: string;
  image: string;
  tags: string[];
  status: ProjectStatus;
  featured: boolean;
  order?: number;
  published: string;
  draft: boolean;
  [key: string]: unknown;
}

export interface ProjectDto {
  path: string;
  slug: string;
  frontmatter: ProjectFrontmatter;
  content: string;
}

export interface ProjectListItemDto {
  path: string;
  slug: string;
  frontmatter: ProjectFrontmatter;
  mtimeMs: number;
}

export const DEFAULT_PROJECT_ICON =
  'material-symbols:rocket-launch-outline-rounded';

export class CreateProjectBodyDto {
  @IsString()
  @Length(1, 200)
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  url?: string;

  @IsOptional()
  @IsString()
  repo?: string;

  @IsOptional()
  @IsString()
  cnb?: string;

  @IsOptional()
  @IsString()
  icon?: string;

  @IsOptional()
  @IsString()
  logo?: string;

  @IsOptional()
  @IsString()
  image?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsIn(['active', 'wip', 'archived'])
  status?: ProjectStatus;

  @IsOptional()
  @IsBoolean()
  featured?: boolean;

  @IsOptional()
  @IsNumber()
  order?: number | null;

  @IsOptional()
  @IsISO8601()
  published?: string;

  @IsOptional()
  @IsBoolean()
  draft?: boolean;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Matches(SAFE_SEGMENT_PATTERN, {
    message: 'slug contains invalid characters',
  })
  slug?: string;

  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}

export class UpdateProjectBodyDto extends PartialType(CreateProjectBodyDto) {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Matches(SAFE_SEGMENT_PATTERN, {
    message: 'newSlug contains invalid characters',
  })
  newSlug?: string;

  @IsOptional()
  @IsBoolean()
  clearOrder?: boolean;
}

export class ListProjectsQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  tag?: string;

  @IsOptional()
  @IsString()
  featured?: string;

  @IsOptional()
  @IsString()
  draft?: string;
}
