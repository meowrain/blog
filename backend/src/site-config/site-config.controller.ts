import { Body, Controller, Get, Patch } from '@nestjs/common';
import { SiteConfigService, SiteConfigSnapshot } from './site-config.service';

@Controller('site-config')
export class SiteConfigController {
  constructor(private readonly siteConfigService: SiteConfigService) {}

  @Get()
  async get(): Promise<SiteConfigSnapshot> {
    return this.siteConfigService.getSnapshot();
  }

  @Patch()
  async update(
    @Body() body: Record<string, unknown>,
  ): Promise<SiteConfigSnapshot> {
    return this.siteConfigService.update(body ?? {});
  }
}
