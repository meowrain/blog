import { Controller, Get, Query } from '@nestjs/common';
import { LintReport, LintService } from './lint.service';

@Controller('lint')
export class LintController {
  constructor(private readonly lintService: LintService) {}

  /** GET /api/lint?collections=posts,notes */
  @Get()
  async run(@Query('collections') collections?: string): Promise<LintReport> {
    const list = collections
      ? collections
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined;
    return this.lintService.run(list);
  }
}
