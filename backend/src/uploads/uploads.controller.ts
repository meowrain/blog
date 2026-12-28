import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Optional,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { IMGBED, UPLOAD } from '../common/constants';
import { ImgBedService } from '../imgbed/imgbed.service';

export interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
]);

/**
 * Image-bed proxy. The upstream endpoint and token are configured only through
 * environment variables (UPLOAD_ENDPOINT / UPLOAD_TOKEN), so the browser never
 * receives the secret. Without configuration the endpoint reports 503 and the
 * admin UI disables upload buttons.
 */
@Controller('uploads')
export class UploadsController {
  constructor(@Optional() private readonly imgBed?: ImgBedService) {}

  @Get('config')
  async getConfig(): Promise<{
    enabled: boolean;
    maxBytes: number;
    field: string;
    imgBed: {
      running: boolean;
      managed: boolean;
      url: string;
      message: string;
      autoStart: boolean;
    } | null;
  }> {
    const status = this.imgBed ? await this.imgBed.getStatus() : null;
    return {
      enabled: Boolean(UPLOAD.ENDPOINT),
      maxBytes: UPLOAD.MAX_BYTES,
      field: UPLOAD.FILE_FIELD,
      imgBed: status
        ? {
            running: status.running,
            managed: status.managed,
            url: status.url,
            message: status.message,
            autoStart: IMGBED.AUTOSTART,
          }
        : null,
    };
  }

  @Post('image')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: UPLOAD.MAX_BYTES } }),
  )
  async uploadImage(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!UPLOAD.ENDPOINT) {
      throw new ServiceUnavailableException(
        '图片上传未配置：请在服务端设置 UPLOAD_ENDPOINT（以及按需设置 UPLOAD_TOKEN）',
      );
    }
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('未收到图片文件（表单字段名应为 image）');
    }
    if (!ALLOWED_MIME.has(file.mimetype)) {
      throw new BadRequestException(`不支持的图片类型：${file.mimetype}`);
    }
    if (file.size > UPLOAD.MAX_BYTES) {
      throw new BadRequestException(
        `图片超过上限 ${(UPLOAD.MAX_BYTES / (1024 * 1024)).toFixed(1)} MB`,
      );
    }

    const form = new FormData();
    const fileName =
      sanitizeFileName(file.originalname) || `upload-${randomUUID()}.png`;
    const bytes = new Uint8Array(file.buffer);
    form.append(
      UPLOAD.FILE_FIELD,
      new Blob([bytes], { type: file.mimetype }),
      fileName,
    );
    if (UPLOAD.TOKEN) {
      form.append(UPLOAD.TOKEN_FIELD, UPLOAD.TOKEN);
    }
    // Forward any extra fields the admin sent (e.g. album / format hints),
    // except ones that could collide with the file or token.
    for (const [key, value] of Object.entries(body ?? {})) {
      if (key === UPLOAD.FILE_FIELD || key === UPLOAD.TOKEN_FIELD) continue;
      if (typeof value === 'string' && value.length < 500) {
        form.append(key, value);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD.TIMEOUT_MS);
    try {
      const upstream = await fetch(UPLOAD.ENDPOINT, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      // Image beds often answer HTTP 200 with `{ url }` or `{ code, message }`.
      const payload = (await upstream.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const url = extractUrl(payload);
      if (!url) {
        const rawMessage = payload
          ? (payload.message ?? payload.msg ?? payload.error)
          : undefined;
        const message =
          typeof rawMessage === 'string' && rawMessage
            ? rawMessage
            : `上游返回异常（HTTP ${upstream.status}）`;
        res.status(502).json({
          code: 'UPSTREAM_ERROR',
          message,
          requestId: req.requestId ?? null,
          timestamp: new Date().toISOString(),
          path: req.originalUrl,
        });
        return;
      }
      res.status(200).json({
        url,
        name: fileName,
        size: file.size,
      });
    } catch (error) {
      const aborted = (error as Error).name === 'AbortError';
      if (aborted) {
        res.status(504).json({
          code: 'UPSTREAM_TIMEOUT',
          message: '图片上传超时，请稍后重试',
          requestId: req.requestId ?? null,
          timestamp: new Date().toISOString(),
          path: req.originalUrl,
        });
        return;
      }
      throw new BadRequestException(
        `无法连接图床：${(error as Error).message}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = Array.from(name ?? '')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code < 0x20 || /[\\/:*?"<>|]/.test(char)) return '_';
      return char;
    })
    .join('');
  return cleaned.replace(/\s+/g, '-').slice(0, 120);
}

function pickPath(payload: unknown, path: string): unknown {
  let cursor: unknown = payload;
  for (const segment of path.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function extractUrl(
  payload: Record<string, unknown> | null,
): string | undefined {
  if (!payload) return undefined;
  if (UPLOAD.URL_FIELD) {
    const custom = pickPath(payload, UPLOAD.URL_FIELD);
    if (typeof custom === 'string' && custom) return custom;
  }
  for (const key of ['url', 'src', 'image', 'link']) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  for (const nested of ['data', 'result', 'image']) {
    const inner = payload[nested];
    if (inner && typeof inner === 'object') {
      const candidate = inner as Record<string, unknown>;
      for (const key of ['url', 'src', 'link']) {
        const value = candidate[key];
        if (typeof value === 'string' && value.length > 0) return value;
      }
    }
  }
  return undefined;
}
