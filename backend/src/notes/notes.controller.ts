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
  CreateNoteBodyDto,
  ListNotesQueryDto,
  NoteDto,
  NoteListItemDto,
  UpdateNoteBodyDto,
} from './dto/note.dto';
import { NotesService } from './notes.service';

/** Notes live flat in NOTES_DIR; `:path` is the file name. */
@Controller('notes')
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Get()
  async findAll(@Query() query: ListNotesQueryDto): Promise<NoteListItemDto[]> {
    return this.notesService.findAll(query);
  }

  @Get('tags')
  async tags(): Promise<{ name: string; count: number }[]> {
    return this.notesService.tags();
  }

  @Post()
  async create(@Body() body: CreateNoteBodyDto): Promise<NoteDto> {
    return this.notesService.create(body);
  }

  @Get(':path')
  async findOne(@Param('path') path: string | string[]): Promise<NoteDto> {
    return this.notesService.findOne(wildcardParam(path));
  }

  @Patch(':path/toggle-pinned')
  async togglePinned(
    @Param('path') path: string | string[],
    @Body() body: { pinned?: boolean },
  ): Promise<NoteDto> {
    return this.notesService.togglePinned(wildcardParam(path), body?.pinned);
  }

  @Patch(':path/toggle-draft')
  async toggleDraft(
    @Param('path') path: string | string[],
    @Body() body: { draft?: boolean },
  ): Promise<NoteDto> {
    return this.notesService.toggleDraft(wildcardParam(path), body?.draft);
  }

  @Patch(':path')
  async update(
    @Param('path') path: string | string[],
    @Body() body: UpdateNoteBodyDto,
  ): Promise<NoteDto> {
    return this.notesService.update(wildcardParam(path), body);
  }

  @Delete(':path')
  async remove(
    @Param('path') path: string | string[],
  ): Promise<{ backupPath: string | null }> {
    return this.notesService.remove(wildcardParam(path));
  }
}
