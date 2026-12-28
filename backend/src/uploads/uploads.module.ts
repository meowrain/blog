import { Module } from '@nestjs/common';
import { UploadsController } from './uploads.controller';
import { ImgBedModule } from '../imgbed/imgbed.module';

@Module({
  imports: [ImgBedModule],
  controllers: [UploadsController],
})
export class UploadsModule {}
