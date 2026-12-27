import {
  IsISO8601,
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  Min,
} from 'class-validator';
import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateArticleDto } from './create-article.dto';

/**
 * `category` (inherited) only rewrites the frontmatter; `newCategory` is what moves
 * the file. Send both to relabel a moved article, which is what the admin editor does.
 *
 * Optional fields may be sent as `null` to clear them (updated, seriesOrder,
 * seriesTotal); `@IsOptional()` skips validation for null and the service
 * treats it as "remove the key from frontmatter".
 */
export class UpdateArticleDto extends PartialType(
  OmitType(CreateArticleDto, [
    'updated',
    'seriesOrder',
    'seriesTotal',
  ] as const),
) {
  @IsOptional()
  @IsString()
  newTitle?: string; // Renames the file to the slug of this title

  @IsOptional()
  @IsString()
  newCategory?: string; // Moves the file under this category directory

  @IsOptional()
  @IsISO8601()
  updated?: string | null;

  @IsOptional()
  @IsNumber()
  seriesOrder?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  seriesTotal?: number | null;
}
