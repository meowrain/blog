import { Body, Controller, Get, Put } from '@nestjs/common';
import { AboutService } from './about.service';
import { AboutDto, UpdateAboutBodyDto } from './dto/about.dto';

@Controller('about')
export class AboutController {
  constructor(private readonly aboutService: AboutService) {}

  @Get()
  async get(): Promise<AboutDto> {
    return this.aboutService.get();
  }

  @Put()
  async update(@Body() body: UpdateAboutBodyDto): Promise<AboutDto> {
    return this.aboutService.update(body);
  }
}
