import { Module } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { MarkdownCollectionService } from '../common/collection.service';
import { BACKUP_AREAS, PATHS } from '../common/constants';
import { AboutController } from './about.controller';
import { AboutService } from './about.service';

@Module({
  controllers: [AboutController],
  providers: [
    {
      provide: MarkdownCollectionService,
      useFactory: (fileService: FileService) =>
        new MarkdownCollectionService(
          fileService,
          PATHS.ABOUT_DIR,
          BACKUP_AREAS.ABOUT,
          ['.md'],
        ),
      inject: ['ABOUT_FILE_SERVICE'],
    },
    AboutService,
  ],
})
export class AboutModule {}
