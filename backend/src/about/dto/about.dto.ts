import { IsISO8601, IsOptional, IsString, Length } from 'class-validator';

export interface AboutFrontmatter {
  title: string;
  description: string;
  updated?: string;
  [key: string]: unknown;
}

export interface AboutDto {
  path: string;
  frontmatter: AboutFrontmatter;
  content: string;
  exists: boolean;
  mtimeMs?: number;
}

export class UpdateAboutBodyDto {
  @IsOptional()
  @IsString()
  @Length(0, 200)
  title?: string;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  description?: string;

  @IsOptional()
  @IsISO8601()
  updated?: string | null;

  @IsOptional()
  @IsString()
  content?: string;
}
