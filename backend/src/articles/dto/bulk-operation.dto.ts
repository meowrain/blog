import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsInt,
  Min,
} from 'class-validator';
import { IsStringOrStringArray } from '../../common/validators';

export enum BulkOperationType {
  DELETE = 'delete',
  UPDATE_CATEGORY = 'update_category',
  ADD_TAG = 'add_tag',
  REMOVE_TAG = 'remove_tag',
  SET_DRAFT = 'set_draft',
  SET_PINNED = 'set_pinned',
  SET_SERIES = 'set_series',
  SET_LANG = 'set_lang',
}

export class BulkOperationDto {
  @IsArray()
  @IsString({ each: true })
  paths!: string[];

  @IsEnum(BulkOperationType)
  operation!: BulkOperationType;

  @IsOptional()
  @IsStringOrStringArray()
  category?: string | string[]; // For UPDATE_CATEGORY

  @IsOptional()
  @IsString()
  tag?: string; // For ADD_TAG or REMOVE_TAG

  @IsOptional()
  @IsBoolean()
  draft?: boolean; // For SET_DRAFT

  @IsOptional()
  @IsBoolean()
  pinned?: boolean; // For SET_PINNED

  @IsOptional()
  @IsString()
  series?: string; // For SET_SERIES ('' clears)

  @IsOptional()
  @IsString()
  lang?: string; // For SET_LANG ('' clears)

  @IsOptional()
  @IsNumber()
  seriesOrder?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  seriesTotal?: number | null;
}

export interface BulkFailureItem {
  path: string;
  reason: string;
}

export interface BulkOperationResultDto {
  total: number;
  success: number;
  /** Items already in the requested state, so nothing was written. */
  skipped: number;
  failed: number;
  failures: BulkFailureItem[];
}
