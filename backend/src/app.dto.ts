import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class ListBackupsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;
}

export class RestoreBackupDto {
  @IsString()
  @Length(1, 512)
  backupPath: string;

  /**
   * Optional sub-path inside the backup's area. By default the source path is
   * taken from the backup file name (which may itself start with `@area/`).
   */
  @IsOptional()
  @IsString()
  @Length(1, 512)
  sourcePath?: string;
}

export class PruneBackupsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;
}
