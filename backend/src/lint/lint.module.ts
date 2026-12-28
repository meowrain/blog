import { Module } from '@nestjs/common';
import { LintController } from './lint.controller';
import { LintService } from './lint.service';

@Module({
  controllers: [LintController],
  providers: [LintService],
})
export class LintModule {}
