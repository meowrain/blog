import {
  Body,
  Controller,
  Get,
  Inject,
  Optional,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileService } from './common/file.service';
import { AppService } from './app.service';
import { HTTP, LIMITS, PATHS, SITE, UPLOAD } from './common/constants';
import { CATEGORY_DISPLAY_SEPARATOR } from './common/path.util';
import { resolvePage } from './common/pagination.util';
import { ListBackupsDto, PruneBackupsDto, RestoreBackupDto } from './app.dto';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly fileService: FileService,
    @Optional()
    @Inject('NOTES_FILE_SERVICE')
    private readonly notesFileService?: FileService,
    @Optional()
    @Inject('PROJECTS_FILE_SERVICE')
    private readonly projectsFileService?: FileService,
    @Optional()
    @Inject('ABOUT_FILE_SERVICE')
    private readonly aboutFileService?: FileService,
    @Optional()
    @Inject('FRIENDS_FILE_SERVICE')
    private readonly friendsFileService?: FileService,
    @Optional()
    @Inject('SPONSORS_FILE_SERVICE')
    private readonly sponsorsFileService?: FileService,
    @Optional()
    @Inject('BLOG_ROOT_FILE_SERVICE')
    private readonly rootFileService?: FileService,
  ) {}

  @Get()
  getInfo() {
    return this.appService.getInfo();
  }

  /** Empty inline favicon so the browser does not hit a 404 (or the auth gate). */
  @Get('favicon.ico')
  favicon(@Res() res: Response): void {
    res.status(204).end();
  }

  @Get('health')
  async health() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      postsReadable: await this.fileService.isPostsDirReadable(),
      backupsDir: PATHS.BACKUPS_DIR,
      authRequired: Boolean(HTTP.API_TOKEN),
      uploadEnabled: Boolean(UPLOAD.ENDPOINT),
    };
  }

  @Get('meta')
  getMeta() {
    return {
      version: this.appService.getVersion(),
      categoryDisplaySeparator: CATEGORY_DISPLAY_SEPARATOR,
      categoryPathSeparator: '/',
      backupRetentionDays: LIMITS.BACKUP_RETENTION_DAYS,
      authRequired: Boolean(HTTP.API_TOKEN),
      siteUrl: SITE.URL,
      upload: {
        enabled: Boolean(UPLOAD.ENDPOINT),
        maxBytes: UPLOAD.MAX_BYTES,
      },
    };
  }

  @Get('backups')
  async listBackups(@Query() query: ListBackupsDto) {
    const { page, limit } = resolvePage(query);
    return this.fileService.listBackups(page, limit);
  }

  @Post('backups/restore')
  async restoreBackup(@Body() body: RestoreBackupDto) {
    const areas: Record<string, FileService> = {};
    if (this.notesFileService) areas['@notes'] = this.notesFileService;
    if (this.projectsFileService) areas['@projects'] = this.projectsFileService;
    if (this.aboutFileService) areas['@about'] = this.aboutFileService;
    if (this.friendsFileService) areas['@friends'] = this.friendsFileService;
    if (this.sponsorsFileService) areas['@sponsors'] = this.sponsorsFileService;
    if (this.rootFileService) areas['@config'] = this.rootFileService;
    return this.fileService.restoreBackup(body.backupPath, areas);
  }

  @Post('backups/prune')
  async pruneBackups(@Body() body: PruneBackupsDto) {
    return this.fileService.pruneBackups(body?.retentionDays);
  }
}
