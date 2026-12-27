import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsInt,
  Min,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

/** Query strings arrive as 'true' / 'false' / 'all'; 'all' means "no filter". */
const toDraftFilter = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === 'true' || value === true) {
    return true;
  }
  return value === 'false' || value === false ? false : undefined;
};

export type ArticleSortBy =
  | 'published'
  | 'updated'
  | 'title'
  | 'path'
  | 'seriesOrder'
  | 'created';

export type SortOrder = 'asc' | 'desc';

export class ListArticlesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  tag?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(toDraftFilter)
  @IsBoolean()
  draft?: boolean;

  /** Exact series name, or `__none__` to list articles outside any series. */
  @IsOptional()
  @IsString()
  series?: string;

  @IsOptional()
  @Transform(toDraftFilter)
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  lang?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsIn(['published', 'updated', 'title', 'path', 'seriesOrder', 'created'])
  sortBy?: ArticleSortBy;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn(['asc', 'desc'])
  order?: SortOrder;
}
