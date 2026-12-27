import { Module } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { MarkdownCollectionService } from '../common/collection.service';
import { BACKUP_AREAS, PATHS } from '../common/constants';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({
  controllers: [ProjectsController],
  providers: [
    {
      provide: MarkdownCollectionService,
      useFactory: (fileService: FileService) =>
        new MarkdownCollectionService(
          fileService,
          PATHS.PROJECTS_DIR,
          BACKUP_AREAS.PROJECTS,
          ['.md'],
        ),
      inject: ['PROJECTS_FILE_SERVICE'],
    },
    ProjectsService,
  ],
})
export class ProjectsModule {}
