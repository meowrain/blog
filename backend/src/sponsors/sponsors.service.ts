import { BadRequestException, Injectable } from '@nestjs/common';
import { JsonCollectionService } from '../common/json-collection.service';
import { asDisplayString } from '../common/validators';
import {
  CreateSponsorBodyDto,
  ListSponsorsQueryDto,
  Sponsor,
  SponsorDto,
  UpdateSponsorBodyDto,
} from './dto/sponsor.dto';

const asString = asDisplayString;

@Injectable()
export class SponsorsService {
  constructor(private readonly collection: JsonCollectionService) {}

  async findAll(query: ListSponsorsQueryDto = {}): Promise<SponsorDto[]> {
    const search = query.search?.trim().toLowerCase();
    const items = await this.collection.list();
    return items
      .map((item) => this.toDto(item))
      .filter((item) => {
        if (!search) return true;
        return [item.id, item.data.name, item.data.amount, item.data.date]
          .join('\n')
          .toLowerCase()
          .includes(search);
      })
      .sort((a, b) => {
        const dateDelta = (b.data.date || '').localeCompare(a.data.date || '');
        return dateDelta || a.data.name.localeCompare(b.data.name, 'zh-CN');
      });
  }

  async findOne(id: string): Promise<SponsorDto> {
    return this.toDto(await this.collection.get(id));
  }

  async create(dto: CreateSponsorBodyDto): Promise<SponsorDto> {
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException('name is required');
    }
    const id = dto.id?.trim() || name;
    const data: Sponsor = {
      name,
      avatar: dto.avatar === undefined || dto.avatar === '' ? null : dto.avatar,
      date: dto.date ?? new Date().toISOString().slice(0, 10),
      amount: dto.amount ?? '',
    };
    return this.toDto(
      await this.collection.create(id, data, dto.overwrite === true),
    );
  }

  async update(id: string, dto: UpdateSponsorBodyDto): Promise<SponsorDto> {
    const current = await this.collection.get(id);
    const merged: Sponsor = {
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
      date: dto.date !== undefined ? dto.date : asString(current.data.date),
      amount:
        dto.amount !== undefined ? dto.amount : asString(current.data.amount),
    };
    return this.toDto(await this.collection.update(id, merged));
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
  }): SponsorDto {
    return {
      id: item.id,
      path: item.path,
      data: {
        ...item.data,
        name: asString(item.data.name),
        avatar: typeof item.data.avatar === 'string' ? item.data.avatar : null,
        date: asString(item.data.date),
        amount: asString(item.data.amount),
      },
      mtimeMs: item.mtimeMs,
      size: item.size,
    };
  }
}
