import {
  IsString,
  IsArray,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsInt,
  Min,
  IsISO8601,
} from 'class-validator';
import { IsStringOrStringArray } from '../../common/validators';

export class CreateArticleDto {
  @IsString()
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  image?: string;

  @IsOptional()
  @IsString()
  thumb?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  /**
   * A single category path (`Java/Spring` / `Java > Spring`) or several.
   * The directory the file lands in always uses the first one.
   */
  @IsOptional()
  @IsStringOrStringArray()
  category?: string | string[];

  @IsOptional()
  @IsBoolean()
  draft?: boolean;

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  lang?: string;

  @IsOptional()
  @IsString()
  series?: string;

  @IsOptional()
  @IsNumber()
  seriesOrder?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  seriesTotal?: number | null;

  /** Custom ISO timestamp, so importing an old draft keeps its original date. */
  @IsOptional()
  @IsISO8601()
  published?: string;

  @IsOptional()
  @IsISO8601()
  updated?: string;

  /** Replace the file when the generated path already exists (default: 409). */
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;

  @IsString()
  content!: string;
}
