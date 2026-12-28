import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  CreateSponsorBodyDto,
  ListSponsorsQueryDto,
  SponsorDto,
  UpdateSponsorBodyDto,
} from './dto/sponsor.dto';
import { SponsorsService } from './sponsors.service';

@Controller('sponsors')
export class SponsorsController {
  constructor(private readonly sponsorsService: SponsorsService) {}

  @Get()
  async findAll(@Query() query: ListSponsorsQueryDto): Promise<SponsorDto[]> {
    return this.sponsorsService.findAll(query);
  }

  @Post()
  async create(@Body() body: CreateSponsorBodyDto): Promise<SponsorDto> {
    return this.sponsorsService.create(body);
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<SponsorDto> {
    return this.sponsorsService.findOne(id);
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateSponsorBodyDto,
  ): Promise<SponsorDto> {
    return this.sponsorsService.update(id, body);
  }

  @Delete(':id')
  async remove(
    @Param('id') id: string,
  ): Promise<{ backupPath: string | null }> {
    return this.sponsorsService.remove(id);
  }
}
