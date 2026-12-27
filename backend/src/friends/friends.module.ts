import { Module } from '@nestjs/common';
import { FileService } from '../common/file.service';
import { JsonCollectionService } from '../common/json-collection.service';
import { PATHS } from '../common/constants';
import { FriendsController } from './friends.controller';
import { FriendsService } from './friends.service';

@Module({
  controllers: [FriendsController],
  providers: [
    {
      provide: JsonCollectionService,
      useFactory: (fileService: FileService) =>
        new JsonCollectionService(fileService, PATHS.FRIENDS_DIR),
      inject: ['FRIENDS_FILE_SERVICE'],
    },
    FriendsService,
  ],
})
export class FriendsModule {}
