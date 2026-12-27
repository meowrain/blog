import { Module } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { JsonCollectionService } from '../common/json-collection.service';
import { PATHS } from '../common/constants';
import { SponsorsController } from './sponsors.controller';
import { SponsorsService } from './sponsors.service';

@Module({
  controllers: [SponsorsController],
  providers: [
    {
      provide: JsonCollectionService,
      useFactory: (fileService: FileService) =>
        new JsonCollectionService(fileService, PATHS.SPONSORS_DIR),
      inject: ['SPONSORS_FILE_SERVICE'],
    },
    SponsorsService,
  ],
})
export class SponsorsModule {}
