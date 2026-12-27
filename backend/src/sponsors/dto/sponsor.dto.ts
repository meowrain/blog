import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { SAFE_SEGMENT_PATTERN } from '../../common/validators';

export interface Sponsor {
  name: string;
  avatar: string | null;
  date: string;
  amount: string;
  [key: string]: unknown;
}

export interface SponsorDto {
  id: string;
  path: string;
  data: Sponsor;
  mtimeMs: number;
  size: number;
}

export class CreateSponsorBodyDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Matches(SAFE_SEGMENT_PATTERN, { message: 'contains invalid characters' })
  id?: string;

  @IsString()
  @Length(1, 120)
  name!: string;

  @IsOptional()
  @IsString()
  avatar?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 40)
  date?: string;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  amount?: string;

  @IsOptional()
  overwrite?: boolean;
}

export class UpdateSponsorBodyDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @IsOptional()
  @IsString()
  avatar?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 40)
  date?: string;

  @IsOptional()
  @IsString()
  @Length(0, 100)
  amount?: string;
}

export class ListSponsorsQueryDto {
  @IsOptional()
  @IsString()
  search?: string;
}
