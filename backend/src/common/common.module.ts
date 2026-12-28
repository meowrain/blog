import { Global, Module } from '@nestjs/common';
import { FileService } from './file.service';
import { FrontmatterService } from './frontmatter.service';
import { ContentIndexService } from './content-index.service';
import { BACKUP_AREAS, PATHS } from './constants';

/**
 * Global infrastructure module: these are registered once here so every
 * feature module shares the same instance - they hold process-wide state
 * (per-file write locks, the article metadata index).
 */
@Global()
@Module({
  providers: [
    {
      // Constructed via a factory: the constructor now takes explicit root/area
      // arguments (defaults resolve to POSTS_DIR) which Nest cannot inject.
      provide: FileService,
      useFactory: () => new FileService(),
    },
    {
      // Notes / projects / about are Markdown collections outside POSTS_DIR;
      // each gets a FileService scoped to its own directory. Tokens make the
      // area instances distinguishable for injectors.
      provide: 'NOTES_FILE_SERVICE',
      useFactory: () => new FileService(PATHS.NOTES_DIR, BACKUP_AREAS.NOTES),
    },
    {
      provide: 'PROJECTS_FILE_SERVICE',
      useFactory: () =>
        new FileService(PATHS.PROJECTS_DIR, BACKUP_AREAS.PROJECTS),
    },
    {
      provide: 'ABOUT_FILE_SERVICE',
      useFactory: () => new FileService(PATHS.ABOUT_DIR, BACKUP_AREAS.ABOUT),
    },
    {
      provide: 'FRIENDS_FILE_SERVICE',
      useFactory: () =>
        new FileService(PATHS.FRIENDS_DIR, BACKUP_AREAS.FRIENDS),
    },
    {
      provide: 'SPONSORS_FILE_SERVICE',
      useFactory: () =>
        new FileService(PATHS.SPONSORS_DIR, BACKUP_AREAS.SPONSORS),
    },
    {
      provide: 'BLOG_ROOT_FILE_SERVICE',
      useFactory: () => new FileService(PATHS.ROOT, BACKUP_AREAS.CONFIG),
    },
    FrontmatterService,
    ContentIndexService,
  ],
  exports: [
    FileService,
    'NOTES_FILE_SERVICE',
    'PROJECTS_FILE_SERVICE',
    'ABOUT_FILE_SERVICE',
    'FRIENDS_FILE_SERVICE',
    'SPONSORS_FILE_SERVICE',
    'BLOG_ROOT_FILE_SERVICE',
    FrontmatterService,
    ContentIndexService,
  ],
})
export class CommonModule {}
