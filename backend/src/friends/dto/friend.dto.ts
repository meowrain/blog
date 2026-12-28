import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { SAFE_SEGMENT_PATTERN } from '../../common/validators';

export interface Friend {
  name: string;
  avatar: string | null;
  description: string;
  url: string;
  [key: string]: unknown;
}

export interface FriendDto {
  /** File name without `.json`; also the entry identity used in URLs. */
  id: string;
  path: string;
  data: Friend;
  mtimeMs: number;
  size: number;
}

export class CreateFriendBodyDto {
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
  @Length(0, 500)
  description?: string;

  @IsString()
  @Length(1, 500)
  url!: string;

  @IsOptional()
  overwrite?: boolean;
}

export class UpdateFriendBodyDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @IsOptional()
  @IsString()
  avatar?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  description?: string;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  url?: string;
}

export class ListFriendsQueryDto {
  @IsOptional()
  @IsString()
  search?: string;
}
