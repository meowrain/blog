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
import { wildcardParam } from '../common/path.util';
import {
  CreateProjectBodyDto,
  ListProjectsQueryDto,
  ProjectDto,
  ProjectListItemDto,
  UpdateProjectBodyDto,
} from './dto/project.dto';
import { ProjectsService } from './projects.service';

@Controller('projects')
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  async findAll(
    @Query() query: ListProjectsQueryDto,
  ): Promise<ProjectListItemDto[]> {
    return this.projectsService.findAll(query);
  }

  @Get('tags')
  async tags(): Promise<{ name: string; count: number }[]> {
    return this.projectsService.tags();
  }

  @Post()
  async create(@Body() body: CreateProjectBodyDto): Promise<ProjectDto> {
    return this.projectsService.create(body);
  }

  @Get(':path')
  async findOne(@Param('path') path: string | string[]): Promise<ProjectDto> {
    return this.projectsService.findOne(wildcardParam(path));
  }

  @Patch(':path/toggle-draft')
  async toggleDraft(
    @Param('path') path: string | string[],
    @Body() body: { draft?: boolean },
  ): Promise<ProjectDto> {
    return this.projectsService.toggleDraft(wildcardParam(path), body?.draft);
  }

  @Patch(':path/toggle-featured')
  async toggleFeatured(
    @Param('path') path: string | string[],
    @Body() body: { featured?: boolean },
  ): Promise<ProjectDto> {
    return this.projectsService.toggleFeatured(
      wildcardParam(path),
      body?.featured,
    );
  }

  @Patch(':path')
  async update(
    @Param('path') path: string | string[],
    @Body() body: UpdateProjectBodyDto,
  ): Promise<ProjectDto> {
    return this.projectsService.update(wildcardParam(path), body);
  }

  @Delete(':path')
  async remove(
    @Param('path') path: string | string[],
  ): Promise<{ backupPath: string | null }> {
    return this.projectsService.remove(wildcardParam(path));
  }
}
