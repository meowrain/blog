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
  CreateFriendBodyDto,
  FriendDto,
  ListFriendsQueryDto,
  UpdateFriendBodyDto,
} from './dto/friend.dto';
import { FriendsService } from './friends.service';

@Controller('friends')
export class FriendsController {
  constructor(private readonly friendsService: FriendsService) {}

  @Get()
  async findAll(@Query() query: ListFriendsQueryDto): Promise<FriendDto[]> {
    return this.friendsService.findAll(query);
  }

  @Post()
  async create(@Body() body: CreateFriendBodyDto): Promise<FriendDto> {
    return this.friendsService.create(body);
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<FriendDto> {
    return this.friendsService.findOne(id);
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateFriendBodyDto,
  ): Promise<FriendDto> {
    return this.friendsService.update(id, body);
  }

  @Delete(':id')
  async remove(
    @Param('id') id: string,
  ): Promise<{ backupPath: string | null }> {
    return this.friendsService.remove(id);
  }
}
