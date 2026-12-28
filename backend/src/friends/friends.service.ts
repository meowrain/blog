import { BadRequestException, Injectable } from '@nestjs/common';
import { JsonCollectionService } from '../common/json-collection.service';
import { asDisplayString } from '../common/validators';
import {
  CreateFriendBodyDto,
  Friend,
  FriendDto,
  ListFriendsQueryDto,
  UpdateFriendBodyDto,
} from './dto/friend.dto';

const asString = asDisplayString;

/**
 * Friends are one JSON file per entry under DATA/friends; the file name (minus
 * `.json`) is the entry id, matching how the Astro page globs the directory.
 */
@Injectable()
export class FriendsService {
  constructor(private readonly collection: JsonCollectionService) {}

  async findAll(query: ListFriendsQueryDto = {}): Promise<FriendDto[]> {
    const search = query.search?.trim().toLowerCase();
    const items = await this.collection.list();
    return items
      .map((item) => this.toDto(item))
      .filter((item) => {
        if (!search) return true;
        const haystack = [
          item.id,
          item.data.name,
          item.data.description,
          item.data.url,
        ]
          .join('\n')
          .toLowerCase();
        return haystack.includes(search);
      })
      .sort((a, b) => a.data.name.localeCompare(b.data.name, 'zh-CN'));
  }

  async findOne(id: string): Promise<FriendDto> {
    const item = await this.collection.get(id);
    return this.toDto(item);
  }

  async create(dto: CreateFriendBodyDto): Promise<FriendDto> {
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException('name is required');
    }
    const id = dto.id?.trim() || name;
    const data: Friend = {
      name,
      avatar: dto.avatar === undefined || dto.avatar === '' ? null : dto.avatar,
      description: dto.description ?? '',
      url: (dto.url ?? '').trim(),
    };
    const created = await this.collection.create(
      id,
      data,
      dto.overwrite === true,
    );
    return this.toDto(created);
  }

  async update(id: string, dto: UpdateFriendBodyDto): Promise<FriendDto> {
    const current = await this.collection.get(id);
    const merged: Friend = {
      ...current.data,
      name:
        dto.name !== undefined ? dto.name.trim() : asString(current.data.name),
      avatar:
        dto.avatar !== undefined
          ? dto.avatar === ''
            ? null
            : dto.avatar
          : typeof current.data.avatar === 'string' && current.data.avatar
            ? current.data.avatar
            : null,
      description:
        dto.description !== undefined
          ? dto.description
          : asString(current.data.description),
      url: dto.url !== undefined ? dto.url.trim() : asString(current.data.url),
    };
    const updated = await this.collection.update(id, merged);
    return this.toDto(updated);
  }

  async remove(id: string): Promise<{ backupPath: string | null }> {
    return this.collection.remove(id);
  }

  private toDto(item: {
    id: string;
    path: string;
    data: Record<string, unknown>;
    mtimeMs: number;
    size: number;
  }): FriendDto {
    return {
      id: item.id,
      path: item.path,
      data: {
        ...item.data,
        name: asString(item.data.name),
        avatar: typeof item.data.avatar === 'string' ? item.data.avatar : null,
        description: asString(item.data.description),
        url: asString(item.data.url),
      },
      mtimeMs: item.mtimeMs,
      size: item.size,
    };
  }
}
