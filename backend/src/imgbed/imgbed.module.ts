import { Module } from '@nestjs/common';
import { ImgBedController } from './imgbed.controller';
import { ImgBedService } from './imgbed.service';

@Module({
  controllers: [ImgBedController],
  providers: [ImgBedService],
  exports: [ImgBedService],
})
export class ImgBedModule {}
