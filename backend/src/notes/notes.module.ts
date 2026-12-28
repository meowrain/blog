import { Module } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { BACKUP_AREAS, PATHS } from '../common/constants';
import { MarkdownCollectionService } from '../common/collection.service';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

@Module({
  controllers: [NotesController],
  providers: [
    {
      provide: MarkdownCollectionService,
      useFactory: (fileService: FileService) =>
        new MarkdownCollectionService(
          fileService,
          PATHS.NOTES_DIR,
          BACKUP_AREAS.NOTES,
        ),
      inject: ['NOTES_FILE_SERVICE'],
    },
    NotesService,
  ],
})
export class NotesModule {}
